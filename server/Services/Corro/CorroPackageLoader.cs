using System.Buffers.Binary;
using System.IO.Compression;
using System.Text.Json;
using CorroServer.Models.Corro;
using CorroServer.Services.Corro.Families;

namespace CorroServer.Services.Corro;

/// <summary>
/// Loads a .corro package (a folder, or later a zip) into a validated <see cref="GameDefinition"/>.
/// The package is the only place game content lives; the engine stays content-agnostic. Validation
/// fails fast with a clear message so a broken board never reaches the game loop.
/// </summary>
public sealed class CorroPackageLoader
{
	public const long MaxUploadBytes = PackageLimits.MaxUploadBytes;
	public const int MaxZipEntries = PackageLimits.MaxZipEntries;
	public const long MaxEntryUncompressedBytes = PackageLimits.MaxEntryUncompressedBytes;
	public const long MaxTotalUncompressedBytes = PackageLimits.MaxTotalUncompressedBytes;
	/// <summary>Card illustrations ride in the catalogue that is stored once and told once per
	/// match, so keep each sanitised drawing and their package total well below Cosmos' item
	/// limit.</summary>
	public const int MaxCardSvgChars = 48 * 1024;
	public const int MaxCardSvgTotalChars = 768 * 1024;
	/// <summary>Token icons travel with every player list, so each one stays small.</summary>
	public const int MaxTokenSvgChars = 16 * 1024;
	public const int CardPngWidth = 256;
	public const int CardPngHeight = 256;
	public const int MaxCardPngBytes = 512 * 1024;
	public const int MaxCardPngTotalBytes = 8 * 1024 * 1024;

	/// <summary>Load and validate the package whose manifest/board/cards live in <paramref name="packageDir"/>.</summary>
	public async Task<GameDefinition> LoadAsync(string packageDir)
	{
		if (!Directory.Exists(packageDir))
		{
			throw new DirectoryNotFoundException($"Package folder not found: {packageDir}");
		}

		PackageLayout.RejectRootAssetDirectories(packageDir);
		var manifest = await PackageJson.ReadAsync<Manifest>(packageDir, "manifest.json");
		// A locale names files (i18n/<locale>.json, help.<locale>.md, questions.<locale>.json…), so
		// the declared tags are checked before anything is read by one.
		PackageLimits.RequireLocales(manifest.Locales);
		if (manifest.Tokens.Count > PackageLimits.MaxTokens)
		{
			throw new InvalidOperationException(
				$"manifest.tokens is {manifest.Tokens.Count}; the maximum is {PackageLimits.MaxTokens}.");
		}
		manifest = manifest with { Tokens = ResolveTokenSvgs(manifest.Tokens, packageDir) };
		var i18n = await LoadI18nAsync(packageDir, manifest.Locales);
		RejectOversizedHelp(packageDir, manifest.Locales);
		await RejectInlineCardArtAsync(packageDir);

		// board.json's shape depends on the game family (an array of squares for "property", a
		// circuit for "race", a linear track for "track"…): the family reads its own topology.
		var definition = await GameFamilies.For(manifest.GameType).LoadDefinitionAsync(packageDir, manifest, i18n);
		definition = ResolveCardArt(definition, packageDir);
		Validate(definition);
		return definition;
	}

	/// <summary>
	/// Extract an uploaded .corro zip into <paramref name="destDir"/> (created if needed) and load
	/// it. Extraction is guarded against zip-slip (entries escaping the destination). The package
	/// files may sit at the zip root or one folder down.
	/// </summary>
	public async Task<GameDefinition> LoadFromZipAsync(Stream zipStream, string destDir)
	{
		try
		{
			Directory.CreateDirectory(destDir);
			ExtractSafely(zipStream, destDir);
			return await LoadAsync(FindPackageRoot(destDir));
		}
		catch
		{
			// Invalid and hostile packages must not leave a partially-extracted tree behind.
			DeleteExtracted(destDir);
			throw;
		}
	}

	/// <summary>Delete an extracted package folder when the game ends. Best-effort (swallows errors).</summary>
	public static void DeleteExtracted(string destDir)
	{
		try
		{
			if (Directory.Exists(destDir))
			{
				Directory.Delete(destDir, recursive: true);
			}
		}
		catch
		{
			// Best effort: a leftover temp folder is harmless and the OS reclaims it.
		}
	}

	private static void ExtractSafely(Stream zipStream, string destDir)
	{
		using var archive = new ZipArchive(zipStream, ZipArchiveMode.Read, leaveOpen: true);
		if (archive.Entries.Count > MaxZipEntries)
		{
			throw new InvalidOperationException($"Package contains too many zip entries (maximum {MaxZipEntries}).");
		}

		long totalUncompressedBytes = 0;
		foreach (var entry in archive.Entries)
		{
			if (entry.Length > MaxEntryUncompressedBytes)
			{
				throw new InvalidOperationException(
					$"Zip entry '{entry.FullName}' is too large (maximum {MaxEntryUncompressedBytes} bytes).");
			}

			checked
			{
				totalUncompressedBytes += entry.Length;
			}
			if (totalUncompressedBytes > MaxTotalUncompressedBytes)
			{
				throw new InvalidOperationException(
					$"Package expands beyond the {MaxTotalUncompressedBytes}-byte limit.");
			}
		}

		var root = Path.GetFullPath(destDir);
		foreach (var entry in archive.Entries)
		{
			if (string.IsNullOrEmpty(entry.Name))
			{
				continue; // directory entry
			}

			var target = Path.GetFullPath(Path.Combine(destDir, entry.FullName));
			// Zip-slip guard: the resolved path must stay inside destDir.
			if (target != root && !target.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal))
			{
				throw new InvalidOperationException($"Unsafe zip entry path: '{entry.FullName}'.");
			}

			Directory.CreateDirectory(Path.GetDirectoryName(target)!);
			entry.ExtractToFile(target, overwrite: true);
		}
	}

	/// <summary>The folder holding manifest.json: destDir itself, or a single content subfolder.</summary>
	private static string FindPackageRoot(string destDir)
	{
		if (File.Exists(Path.Combine(destDir, "manifest.json")))
		{
			return destDir;
		}

		foreach (var sub in Directory.GetDirectories(destDir))
		{
			if (File.Exists(Path.Combine(sub, "manifest.json")))
			{
				return sub;
			}
		}

		throw new FileNotFoundException("Package is missing manifest.json (at the zip root or one folder down).");
	}

	/// <summary>
	/// Fill each token's icon: the manifest keeps tokens lean (id + nameKey), so the art lives as
	/// files under assets/tokens/&lt;id&gt;.svg. The file goes through <see cref="SvgArtSanitizer"/>, so
	/// an uploaded package can only contribute the closed drawing subset it allows. An inline `svg`
	/// on the token (legacy path data) still wins if present.
	/// </summary>
	private static List<TokenDef> ResolveTokenSvgs(List<TokenDef> tokens, string packageDir)
		=> tokens.Select(t =>
		{
			var svg = !string.IsNullOrEmpty(t.Svg)
				? SvgArtSanitizer.FromPathData(t.Svg, $"token '{t.Id}' (manifest svg)")
				: ReadTokenSvgFile(packageDir, t.Id);
			if (svg is not null && svg.Length > MaxTokenSvgChars)
			{
				throw new InvalidOperationException(
					$"token icon 'assets/tokens/{t.Id}.svg' exceeds the {MaxTokenSvgChars}-character limit.");
			}
			return t with { Svg = svg };
		}).ToList();

	/// <summary>Read assets/tokens/&lt;id&gt;.svg and return its sanitised drawing, or null when absent.</summary>
	private static string? ReadTokenSvgFile(string packageDir, string id)
	{
		var safeId = PackagePaths.SafeSegment(id); // never let a token id escape the asset folder
		if (safeId.Length == 0
			|| PackagePaths.TryResolveInside(PackageLayout.TokenArtDirectory(packageDir), safeId + ".svg") is not { } path
			|| !File.Exists(path))
		{
			return null;
		}
		return SvgArtSanitizer.SanitizeFile(path, SvgArtSanitizer.Profile.Token, $"assets/tokens/{safeId}.svg");
	}

	/// <summary>
	/// Resolve optional card illustrations for EVERY deck shape in one place, so adding a family
	/// cannot accidentally bypass package content. A package owns one assets/cards/&lt;id&gt;.svg or
	/// .png; JSON stays rules-only. Missing art uses the neutral client fallback. SVG drawings are
	/// sanitised into state; PNG remains staged on disk and contributes only a marker to state.
	/// </summary>
	private static GameDefinition ResolveCardArt(GameDefinition definition, string packageDir)
	{
		var ids = definition.Cards.Select(c => c.Id)
			.Concat(definition.AllFamilyCards.Select(c => c.Id))
			.ToHashSet(StringComparer.Ordinal);
		var art = ReadCardArtFiles(packageDir, ids);

		return definition.WithResolvedCardArt(id =>
		{
			var resolved = art.GetValueOrDefault(id);
			return (resolved?.Svg, resolved?.HasPng ?? false);
		});
	}

	private sealed record CardArt(string? Svg, bool HasPng);

	private static Dictionary<string, CardArt> ReadCardArtFiles(string packageDir, HashSet<string> cardIds)
	{
		var result = new Dictionary<string, CardArt>(StringComparer.Ordinal);
		var cardsDir = PackageLayout.CardArtDirectory(packageDir);
		if (!Directory.Exists(cardsDir))
		{
			return result;
		}

		var svgTotal = 0;
		var pngTotal = 0;
		foreach (var file in Directory.EnumerateFiles(cardsDir, "*", SearchOption.TopDirectoryOnly))
		{
			var id = Path.GetFileNameWithoutExtension(file);
			var extension = Path.GetExtension(file).ToLowerInvariant();
			if (extension is not (".svg" or ".png"))
			{
				throw new InvalidOperationException(
					$"card asset 'assets/cards/{Path.GetFileName(file)}' must be an .svg or .png file.");
			}
			if (id.Length == 0 || PackagePaths.SafeSegment(id) != id || !cardIds.Contains(id))
			{
				throw new InvalidOperationException(
					$"card illustration '{Path.GetFileName(file)}' has no matching card id in cards.json.");
			}

			if (result.ContainsKey(id))
			{
				throw new InvalidOperationException(
					$"card '{id}' has more than one illustration; provide either .svg or .png, not both.");
			}

			if (extension == ".png")
			{
				var bytes = checked((int)new FileInfo(file).Length);
				if (bytes > MaxCardPngBytes)
				{
					throw new InvalidOperationException(
						$"card illustration 'assets/cards/{id}.png' exceeds the {MaxCardPngBytes}-byte limit.");
				}
				ValidateCardPng(file);
				pngTotal = checked(pngTotal + bytes);
				if (pngTotal > MaxCardPngTotalBytes)
				{
					throw new InvalidOperationException(
						$"PNG card illustrations exceed the {MaxCardPngTotalBytes}-byte package limit.");
				}
				result.Add(id, new CardArt(null, true));
				continue;
			}

			var svg = SvgArtSanitizer.SanitizeFile(file, SvgArtSanitizer.Profile.Card, $"assets/cards/{id}.svg");
			if (svg.Length > MaxCardSvgChars)
			{
				throw new InvalidOperationException(
					$"card illustration 'assets/cards/{id}.svg' exceeds the {MaxCardSvgChars}-character limit.");
			}
			svgTotal = checked(svgTotal + svg.Length);
			if (svgTotal > MaxCardSvgTotalChars)
			{
				throw new InvalidOperationException(
					$"SVG card illustrations exceed the {MaxCardSvgTotalChars}-character package limit.");
			}
			result.Add(id, new CardArt(svg, false));
		}
		return result;
	}

	private static readonly byte[] PngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

	/// <summary>
	/// Validate a deliberately narrow, static PNG profile: exact 256×256 RGB/RGBA at 8 bits,
	/// no animation, interlace, palette, text, executable references or trailing payload. Chunk
	/// CRCs and the complete zlib stream are checked so a renamed/corrupt file cannot pass by
	/// presenting only a plausible signature and IHDR.
	/// </summary>
	private static void ValidateCardPng(string file)
	{
		var bytes = File.ReadAllBytes(file);
		var display = $"assets/cards/{Path.GetFileName(file)}";
		if (bytes.Length < PngSignature.Length || !bytes.AsSpan(0, PngSignature.Length).SequenceEqual(PngSignature))
		{
			throw new InvalidOperationException($"card illustration '{display}' is not a PNG file.");
		}

		var offset = PngSignature.Length;
		var sawHeader = false;
		var sawData = false;
		var sawEnd = false;
		var bytesPerPixel = 0;
		using var compressed = new MemoryStream();

		while (offset < bytes.Length)
		{
			if (sawEnd || bytes.Length - offset < 12)
			{
				throw new InvalidOperationException($"card illustration '{display}' has trailing or truncated PNG data.");
			}

			var lengthValue = BinaryPrimitives.ReadUInt32BigEndian(bytes.AsSpan(offset, 4));
			if (lengthValue > int.MaxValue)
			{
				throw new InvalidOperationException($"card illustration '{display}' has an invalid PNG chunk length.");
			}
			var length = (int)lengthValue;
			var typeOffset = offset + 4;
			var dataOffset = typeOffset + 4;
			var crcOffset = checked(dataOffset + length);
			if (crcOffset > bytes.Length - 4)
			{
				throw new InvalidOperationException($"card illustration '{display}' has a truncated PNG chunk.");
			}

			var typeBytes = bytes.AsSpan(typeOffset, 4);
			var data = bytes.AsSpan(dataOffset, length);
			var expectedCrc = BinaryPrimitives.ReadUInt32BigEndian(bytes.AsSpan(crcOffset, 4));
			if (PngCrc(typeBytes, data) != expectedCrc)
			{
				throw new InvalidOperationException($"card illustration '{display}' has an invalid PNG chunk checksum.");
			}

			var type = string.Create(4, typeBytes.ToArray(), static (chars, source) =>
			{
				for (var i = 0; i < 4; i++)
				{
					chars[i] = (char)source[i];
				}
			});
			if (!sawHeader && type != "IHDR")
			{
				throw new InvalidOperationException($"card illustration '{display}' must begin with IHDR.");
			}
			if (sawData && type is not ("IDAT" or "IEND"))
			{
				throw new InvalidOperationException($"card illustration '{display}' has metadata after its image data.");
			}

			switch (type)
			{
				case "IHDR":
					if (sawHeader || length != 13)
					{
						throw new InvalidOperationException($"card illustration '{display}' has an invalid IHDR chunk.");
					}
					var width = BinaryPrimitives.ReadUInt32BigEndian(data[..4]);
					var height = BinaryPrimitives.ReadUInt32BigEndian(data.Slice(4, 4));
					if (width != CardPngWidth || height != CardPngHeight)
					{
						throw new InvalidOperationException(
							$"card illustration '{display}' must be exactly {CardPngWidth}×{CardPngHeight} pixels.");
					}
					var bitDepth = data[8];
					var colorType = data[9];
					if (bitDepth != 8 || colorType is not (2 or 6)
						|| data[10] != 0 || data[11] != 0 || data[12] != 0)
					{
						throw new InvalidOperationException(
							$"card illustration '{display}' must be non-interlaced 8-bit RGB or RGBA PNG.");
					}
					bytesPerPixel = colorType == 6 ? 4 : 3;
					sawHeader = true;
					break;

				case "sRGB" when !sawData && length == 1 && data[0] <= 3:
				case "gAMA" when !sawData && length == 4:
				case "cHRM" when !sawData && length == 32:
				case "pHYs" when !sawData && length == 9:
					break; // bounded colour/size metadata emitted by common image editors

				case "IDAT":
					if (!sawHeader || sawEnd)
					{
						throw new InvalidOperationException($"card illustration '{display}' has IDAT in an invalid position.");
					}
					compressed.Write(data);
					sawData = true;
					break;

				case "IEND":
					if (!sawData || length != 0)
					{
						throw new InvalidOperationException($"card illustration '{display}' has an invalid IEND chunk.");
					}
					sawEnd = true;
					break;

				default:
					throw new InvalidOperationException(
						$"card illustration '{display}' contains unsupported PNG chunk '{type}'.");
			}

			offset = crcOffset + 4;
		}

		if (!sawEnd)
		{
			throw new InvalidOperationException($"card illustration '{display}' is missing IEND.");
		}

		var expectedDecoded = checked(CardPngHeight * (1 + CardPngWidth * bytesPerPixel));
		compressed.Position = 0;
		var decoded = new byte[expectedDecoded + 1];
		var decodedLength = 0;
		try
		{
			using var inflater = new ZLibStream(compressed, CompressionMode.Decompress, leaveOpen: true);
			while (decodedLength < decoded.Length)
			{
				var read = inflater.Read(decoded, decodedLength, decoded.Length - decodedLength);
				if (read == 0)
				{
					break;
				}
				decodedLength += read;
			}
		}
		catch (InvalidDataException ex)
		{
			throw new InvalidOperationException($"card illustration '{display}' has invalid compressed image data.", ex);
		}
		if (decodedLength != expectedDecoded)
		{
			throw new InvalidOperationException($"card illustration '{display}' has an invalid decoded image size.");
		}
		var rowBytes = 1 + CardPngWidth * bytesPerPixel;
		for (var row = 0; row < CardPngHeight; row++)
		{
			if (decoded[row * rowBytes] > 4)
			{
				throw new InvalidOperationException($"card illustration '{display}' uses an invalid PNG row filter.");
			}
		}
	}

	private static uint PngCrc(ReadOnlySpan<byte> type, ReadOnlySpan<byte> data)
	{
		var crc = 0xffffffffu;
		foreach (var value in type)
		{
			crc = UpdatePngCrc(crc, value);
		}
		foreach (var value in data)
		{
			crc = UpdatePngCrc(crc, value);
		}
		return ~crc;
	}

	private static uint UpdatePngCrc(uint crc, byte value)
	{
		crc ^= value;
		for (var bit = 0; bit < 8; bit++)
		{
			crc = (crc & 1) != 0 ? 0xedb88320u ^ (crc >> 1) : crc >> 1;
		}
		return crc;
	}

	private static async Task RejectInlineCardArtAsync(string packageDir)
	{
		if (await PackageJson.ReadBoundedAsync(packageDir, PackageLimits.MaxJsonFileBytes, "cards.json") is not { } json)
		{
			return;
		}
		using var document = JsonDocument.Parse(json, JsonOptions);
		if (document.RootElement.ValueKind != JsonValueKind.Array)
		{
			return;
		}
		foreach (var card in document.RootElement.EnumerateArray())
		{
			if (card.ValueKind != JsonValueKind.Object)
			{
				continue;
			}
			JsonProperty? inline = null;
			foreach (var property in card.EnumerateObject())
			{
				if (property.Name.Equals("svg", StringComparison.OrdinalIgnoreCase)
					|| property.Name.Equals("png", StringComparison.OrdinalIgnoreCase))
				{
					inline = property;
					break;
				}
			}
			if (inline is null)
			{
				continue;
			}
			var id = PackageLimits.Clip(card.TryGetProperty("id", out var cardId) && cardId.ValueKind == JsonValueKind.String
				? cardId.GetString()
				: "?");
			throw new InvalidOperationException(
				$"card '{id}' puts art in cards.json; remove the {PackageLimits.Clip(inline.Value.Name)} field and add "
				+ $"assets/cards/{id}.svg or .png instead.");
		}
	}

	private static readonly JsonDocumentOptions JsonOptions = new()
	{
		AllowTrailingCommas = true,
		CommentHandling = JsonCommentHandling.Skip,
		MaxDepth = PackageLimits.MaxJsonDepth,
	};

	/// <summary>
	/// Loads the package's own translations (i18n/{lang}.json), flattened to dotted keys, for each
	/// declared locale that ships a file. Used server-side to resolve square names; the same files
	/// are served to the client to merge for everything it resolves itself.
	/// </summary>
	private static async Task<Dictionary<string, Dictionary<string, string>>> LoadI18nAsync(string dir, List<string> locales)
	{
		var result = new Dictionary<string, Dictionary<string, string>>();
		foreach (var lang in locales)
		{
			if (await PackageJson.ReadBoundedAsync(dir, PackageLimits.MaxI18nFileBytes, "i18n", lang + ".json") is not { } json)
			{
				continue;
			}

			using var doc = JsonDocument.Parse(json, JsonOptions);
			var flat = new Dictionary<string, string>();
			Flatten(doc.RootElement, "", flat);
			result[lang] = flat;
		}
		return result;
	}

	/// <summary>The help document is served verbatim to every client of the table, so a declared
	/// locale's <c>help.&lt;locale&gt;.md</c> is size-checked when the package loads.</summary>
	private static void RejectOversizedHelp(string dir, List<string> locales)
	{
		foreach (var lang in locales)
		{
			var file = $"help.{lang}.md";
			var path = PackagePaths.ResolveInside(dir, file);
			if (File.Exists(path) && new FileInfo(path).Length > PackageLimits.MaxHelpFileBytes)
			{
				throw new InvalidOperationException(
					$"{file} is larger than the {PackageLimits.MaxHelpFileBytes}-byte limit.");
			}
		}
	}

	/// <summary>Flattens nested JSON ({a:{b:"x"}}) into dotted keys ("a.b" -> "x").</summary>
	private static void Flatten(JsonElement element, string prefix, Dictionary<string, string> into)
	{
		if (element.ValueKind == JsonValueKind.Object)
		{
			foreach (var prop in element.EnumerateObject())
			{
				Flatten(prop.Value, prefix.Length == 0 ? prop.Name : $"{prefix}.{prop.Name}", into);
			}
		}
		else if (element.ValueKind == JsonValueKind.String)
		{
			into[prefix] = element.GetString() ?? string.Empty;
		}
	}

	/// <summary>Cross-checks the package: the shared manifest requirements, then the family's own
	/// structural rules (contiguous ring, coherent circuit/track, referenced groups/decks exist…).</summary>
	public static void Validate(GameDefinition d)
	{
		if (string.IsNullOrWhiteSpace(d.Manifest.Id))
		{
			throw new InvalidOperationException("manifest.id is required.");
		}

		PackageLimits.Require(d);

		GameFamilies.For(d.Manifest.GameType).ValidateDefinition(d);
	}
}
