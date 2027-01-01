using System.Text.Json;

namespace CorroServer.Services.Corro;

/// <summary>
/// Package-file JSON reading, shared by the loader and the family board readers. Every read goes
/// through the same three guards: the file name must resolve INSIDE the package
/// (<see cref="PackagePaths"/>), the file must be small enough to hold in memory, and its shape
/// must pass <see cref="PackageLimits.RequireJsonShape"/> before a single object is built from it.
/// </summary>
internal static class PackageJson
{
	internal static readonly JsonSerializerOptions Options = new()
	{
		PropertyNameCaseInsensitive = true,
		ReadCommentHandling = JsonCommentHandling.Skip,
		AllowTrailingCommas = true,
		MaxDepth = PackageLimits.MaxJsonDepth,
	};

	private static ReadOnlySpan<byte> Utf8Bom => [0xEF, 0xBB, 0xBF];

	internal static async Task<T> ReadAsync<T>(string dir, string file) where T : class
		=> await ReadOptionalAsync<T>(dir, file)
			?? throw new FileNotFoundException($"Package is missing {file}", Path.Combine(dir, file));

	/// <summary>Like <see cref="ReadAsync{T}"/> but returns null when the file doesn't exist
	/// (e.g. cards.json in a family without card decks).</summary>
	internal static async Task<T?> ReadOptionalAsync<T>(string dir, string file) where T : class
	{
		var json = await ReadBoundedAsync(dir, PackageLimits.MaxJsonFileBytes, file);
		if (json is null)
		{
			return null;
		}

		return JsonSerializer.Deserialize<T>(json.Value.Span, Options)
			?? throw new InvalidOperationException($"{file} deserialized to null.");
	}

	/// <summary>
	/// The UTF-8 JSON of the package file at <paramref name="segments"/> (its BOM removed), already
	/// checked for size and shape, or null when the file doesn't exist. Throws when the path would
	/// leave the package, the file is larger than <paramref name="maxBytes"/>, or its shape is refused.
	/// </summary>
	internal static async Task<ReadOnlyMemory<byte>?> ReadBoundedAsync(string dir, int maxBytes, params string[] segments)
	{
		var display = string.Join('/', segments);
		var path = PackagePaths.ResolveInside(dir, segments);
		if (!File.Exists(path))
		{
			return null;
		}

		if (new FileInfo(path).Length > maxBytes)
		{
			throw new InvalidOperationException($"{display} is larger than the {maxBytes}-byte limit.");
		}

		ReadOnlyMemory<byte> bytes = await File.ReadAllBytesAsync(path);
		if (bytes.Span.StartsWith(Utf8Bom))
		{
			bytes = bytes[Utf8Bom.Length..];
		}

		PackageLimits.RequireJsonShape(bytes.Span, display);
		return bytes;
	}
}
