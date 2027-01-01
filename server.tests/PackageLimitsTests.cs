using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using CorroServer.Models.Corro;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Corro.Validation;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// A package is uploaded by anybody. These tests hold the loader to the two things that keep an
/// upload from reaching outside itself or starving the server: a name from the package can only
/// become a path INSIDE the package, and every number and size it declares is bounded by
/// <see cref="PackageLimits"/> — the same numbers the SDK's JSON schemas state.
/// </summary>
public class PackageLimitsTests
{
	private static string TempDir(string prefix)
		=> Path.Combine(Path.GetTempPath(), prefix + Guid.NewGuid().ToString("N"));

	private static string CopyPackage(string id)
	{
		var source = CorroTestPaths.PackageDir(id);
		var dest = TempDir("corro_limits_");
		foreach (var dir in Directory.GetDirectories(source, "*", SearchOption.AllDirectories))
		{
			Directory.CreateDirectory(dir.Replace(source, dest));
		}

		Directory.CreateDirectory(dest);
		foreach (var file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
		{
			File.Copy(file, file.Replace(source, dest), overwrite: true);
		}

		return dest;
	}

	private static void EditJson(string dir, string file, Action<JsonNode> edit)
	{
		var path = Path.Combine(dir, file);
		var node = JsonNode.Parse(File.ReadAllText(path))!;
		edit(node);
		File.WriteAllText(path, node.ToJsonString());
	}

	private static void SetLocales(string dir, params string[] locales)
		=> EditJson(dir, "manifest.json", manifest =>
			manifest["locales"] = new JsonArray(locales.Select(locale => (JsonNode)JsonValue.Create(locale)!).ToArray()));

	private static async Task<InvalidOperationException> LoadFails(string dir)
		=> await Assert.ThrowsAsync<InvalidOperationException>(() => new CorroPackageLoader().LoadAsync(dir));

	/// <summary>The four readers that turn a declared locale into a file name: the shared
	/// translation loader (any family) and the three per-locale content decks.</summary>
	private static readonly string[] LocaleReadingPackages =
		["galactic-empire", "wheel-of-wits", "letter-rush", "forbidden-words"];

	/// <summary>What a hostile manifest puts in <c>locales</c>. <c>{victim}</c> is replaced by the
	/// absolute path (without its extension) of a JSON file OUTSIDE the package.</summary>
	private static readonly string[] HostileLocales =
	[
		"{victim}",                       // rooted: Path.Combine drops everything before it
		"../victim",
		"..\\victim",
		"en/../../victim",
		"en\0",
		"e",
		"EN",
		"en_US",
		"en-",
		"en.json",
		" en",
		"abcdefgh-abcdefgh-abcdefgh-abcdefgh-abcdefgh", // a well-formed tag, but overlong
	];

	public static TheoryData<string, string> HostileLocaleCases()
	{
		var cases = new TheoryData<string, string>();
		foreach (var package in LocaleReadingPackages)
		{
			foreach (var locale in HostileLocales)
			{
				cases.Add(package, locale);
			}
		}

		return cases;
	}

	[Theory]
	[MemberData(nameof(HostileLocaleCases))]
	public async Task A_manifest_locale_that_is_not_a_locale_tag_rejects_the_package_before_any_file_is_read(
		string package, string locale)
	{
		var dir = CopyPackage(package);
		var outside = TempDir("corro_victim_");
		Directory.CreateDirectory(outside);
		try
		{
			// The file an attacker is after: any JSON on the server, read key by key as "translations".
			var victim = Path.Combine(outside, "victim");
			File.WriteAllText(victim + ".json", "{\"unlockCode\":\"LEAKED-SECRET\"}");
			foreach (var prefix in new[] { "", "questions.", "words.", "categories.", "help." })
			{
				File.WriteAllText(Path.Combine(outside, prefix + "victim.json"), "{\"unlockCode\":\"LEAKED-SECRET\"}");
			}

			SetLocales(dir, "en", locale.Replace("{victim}", victim));

			var error = await LoadFails(dir);

			Assert.Contains("manifest.locales", error.Message);
			Assert.DoesNotContain("LEAKED-SECRET", error.Message);
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(dir);
			CorroPackageLoader.DeleteExtracted(outside);
		}
	}

	public static TheoryData<string, string> EscapingLocaleCases()
	{
		var cases = new TheoryData<string, string>();
		foreach (var package in new[] { "wheel-of-wits", "letter-rush", "forbidden-words" })
		{
			foreach (var locale in new[] { "{victim}", "../victim", "..\\victim", "en/../../victim", "en\0", new string('a', 300) })
			{
				cases.Add(package, locale);
			}
		}

		return cases;
	}

	[Theory]
	[MemberData(nameof(EscapingLocaleCases))]
	public async Task A_family_deck_reader_cannot_be_pointed_outside_the_package_even_past_the_locale_check(
		string package, string locale)
	{
		// The second barrier, on its own: the family readers are handed a manifest whose locales were
		// never validated (as if the grammar check above were missing or wrong). Containment alone
		// must still refuse the read.
		var dir = CopyPackage(package);
		var outside = TempDir("corro_victim_");
		Directory.CreateDirectory(outside);
		try
		{
			var victim = Path.Combine(outside, "victim");
			foreach (var prefix in new[] { "questions.", "words.", "categories." })
			{
				File.WriteAllText(Path.Combine(outside, prefix + "victim.json"), "[]");
			}
			File.WriteAllText(victim + ".json", "[]");

			var manifest = JsonSerializer.Deserialize<Manifest>(
				File.ReadAllText(Path.Combine(dir, "manifest.json")),
				new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;
			manifest = manifest with { Locales = [locale.Replace("{victim}", victim)] };

			var error = await Assert.ThrowsAsync<InvalidOperationException>(
				() => GameFamilies.For(manifest.GameType).LoadDefinitionAsync(dir, manifest, new()));

			Assert.Contains("not a file inside the package", error.Message);
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(dir);
			CorroPackageLoader.DeleteExtracted(outside);
		}
	}

	[Fact]
	public async Task A_regional_locale_tag_still_loads_its_translations_and_its_content_deck()
	{
		var dir = CopyPackage("wheel-of-wits");
		try
		{
			File.Copy(Path.Combine(dir, "i18n", "en.json"), Path.Combine(dir, "i18n", "pt-BR.json"));
			File.Copy(Path.Combine(dir, "questions.en.json"), Path.Combine(dir, "questions.pt-BR.json"));
			SetLocales(dir, "en", "es", "pt-BR");

			var definition = await new CorroPackageLoader().LoadAsync(dir);

			Assert.True(definition.I18n.ContainsKey("pt-BR"));
			Assert.True(definition.TriviaQuestions!.ContainsKey("pt-BR"));
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(dir);
		}
	}

	[Theory]
	[InlineData("en", true)]
	[InlineData("es", true)]
	[InlineData("fil", true)]
	[InlineData("pt-BR", true)]
	[InlineData("zh-Hant-TW", true)]
	[InlineData("es-419", true)]
	[InlineData("", false)]
	[InlineData("e", false)]
	[InlineData("engl", false)]
	[InlineData("en-", false)]
	[InlineData("en--US", false)]
	[InlineData("../en", false)]
	[InlineData("/etc/passwd", false)]
	[InlineData("en\n", false)]
	[InlineData("en\0", false)]
	[InlineData("\u0435n", false)] // a Cyrillic "е"
	public void IsLocale_accepts_only_the_locale_grammar(string tag, bool expected)
		=> Assert.Equal(expected, PackageLimits.IsLocale(tag));

	// ── JSON shape ─────────────────────────────────────────────────────────────

	private static void Shape(string json) => PackageLimits.RequireJsonShape(Encoding.UTF8.GetBytes(json), "cards.json");

	[Fact]
	public void RequireJsonShape_accepts_an_ordinary_package_file()
		=> Shape("""
			// comments and trailing commas are part of the format
			[ { "id": "a", "count": 14, "scale": [1, 3, 6, 10, 15], "nested": { "ok": true, "none": null }, }, ]
			""");

	[Theory]
	[InlineData("[{\"count\": 2000000000}]", "number")]
	[InlineData("[{\"count\": 10000001}]", "number")]
	[InlineData("[{\"count\": -10000001}]", "number")]
	[InlineData("[{\"count\": 1e999}]", "number")]
	[InlineData("[{\"step\": 1.5e300}]", "number")]
	public void RequireJsonShape_refuses_a_number_no_package_needs(string json, string expected)
		=> Assert.Contains(expected, Assert.Throws<InvalidOperationException>(() => Shape(json)).Message);

	[Fact]
	public void RequireJsonShape_bounds_arrays_objects_strings_and_nesting()
	{
		var longArray = "[" + string.Join(",", Enumerable.Repeat("1", PackageLimits.MaxJsonArrayItems + 1)) + "]";
		Assert.Contains("array", Assert.Throws<InvalidOperationException>(() => Shape(longArray)).Message);
		Shape("[" + string.Join(",", Enumerable.Repeat("1", PackageLimits.MaxJsonArrayItems)) + "]");

		// The cap is per array: many short arrays inside a long-enough one are fine.
		Shape("[" + string.Join(",", Enumerable.Repeat("[1,2,3]", 100)) + "]");

		var wideObject = "{" + string.Join(",", Enumerable.Range(0, PackageLimits.MaxJsonObjectProperties + 1).Select(i => $"\"k{i}\":1")) + "}";
		Assert.Contains("properties", Assert.Throws<InvalidOperationException>(() => Shape(wideObject)).Message);

		var longText = "[\"" + new string('x', PackageLimits.MaxJsonStringBytes + 1) + "\"]";
		Assert.Contains("text longer", Assert.Throws<InvalidOperationException>(() => Shape(longText)).Message);
		var longName = "{\"" + new string('x', PackageLimits.MaxJsonStringBytes + 1) + "\":1}";
		Assert.Contains("text longer", Assert.Throws<InvalidOperationException>(() => Shape(longName)).Message);

		var deep = new string('[', PackageLimits.MaxJsonDepth + 1) + new string(']', PackageLimits.MaxJsonDepth + 1);
		Assert.Contains("nests deeper", Assert.Throws<InvalidOperationException>(() => Shape(deep)).Message);
	}

	// ── Through the loader ─────────────────────────────────────────────────────

	private static async Task<string> RejectionOf(string package, string file, Action<JsonNode> edit)
	{
		var dir = CopyPackage(package);
		try
		{
			EditJson(dir, file, edit);
			return (await LoadFails(dir)).Message;
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(dir);
		}
	}

	[Theory]
	[InlineData("four-colours")]      // shedding
	[InlineData("great-route")]       // journey
	[InlineData("galactic-workshop")] // assembly
	[InlineData("grand-tapas-feast")] // draft
	[InlineData("the-mine")]          // exploding
	public async Task A_card_count_that_would_build_a_huge_deck_is_rejected_in_every_card_family(string package)
	{
		// The reported attack: "count": 2000000000 passed validation and the game start allocated
		// one object per copy.
		Assert.Contains("number outside", await RejectionOf(package, "cards.json",
			cards => cards[0]!["count"] = 2_000_000_000));

		Assert.Contains($"at most {PackageLimits.MaxCardCopies} copies", await RejectionOf(package, "cards.json",
			cards => cards[0]!["count"] = PackageLimits.MaxCardCopies + 1));

		// Each card within its own cap, but the deck they add up to is not.
		Assert.Contains($"at most {PackageLimits.MaxDeckCards}", await RejectionOf(package, "cards.json", cards =>
		{
			foreach (var card in cards.AsArray())
			{
				card!["count"] = PackageLimits.MaxCardCopies;
			}
		}));
	}

	[Fact]
	public async Task Board_sizes_are_bounded()
	{
		Assert.Contains("trackLength", await RejectionOf("snakes-and-ladders", "board.json",
			board => board["trackLength"] = PackageLimits.MaxTrackLength + 1));
		Assert.Contains("spokeLength", await RejectionOf("wheel-of-wits", "board.json",
			board => board["spokeLength"] = PackageLimits.MaxSpokeLength + 1));
		Assert.Contains("circuitLength", await RejectionOf("classic-pachisi", "board.json",
			board => board["circuitLength"] = PackageLimits.MaxCircuitLength + 1));
		Assert.Contains("corridorLength", await RejectionOf("classic-pachisi", "board.json",
			board => board["corridorLength"] = PackageLimits.MaxCorridorLength + 1));
		Assert.Contains("piecesPerPlayer", await RejectionOf("classic-pachisi", "board.json",
			board => board["piecesPerPlayer"] = PackageLimits.MaxPiecesPerPlayer + 1));
	}

	[Fact]
	public async Task Manifest_lists_and_rule_numbers_are_bounded()
	{
		Assert.Contains("manifest.tokens", await RejectionOf("galactic-empire", "manifest.json", manifest =>
			manifest["tokens"] = new JsonArray(Enumerable.Range(0, PackageLimits.MaxTokens + 1)
				.Select(i => (JsonNode)new JsonObject { ["id"] = "t" + i, ["nameKey"] = "tokens.t" }).ToArray())));
		Assert.Contains("manifest.locales", await RejectionOf("galactic-empire", "manifest.json", manifest =>
			manifest["locales"] = new JsonArray(Enumerable.Range(0, PackageLimits.MaxLocales + 1)
				.Select(i => (JsonNode)JsonValue.Create("en-x" + i.ToString("00"))!).ToArray())));
		Assert.Contains("manifest.players.max", await RejectionOf("galactic-empire", "manifest.json",
			manifest => manifest["players"]!["max"] = PackageLimits.MaxPlayers + 1));
		Assert.Contains("sheddingRules.handSize", await RejectionOf("four-colours", "manifest.json",
			manifest => manifest["sheddingRules"]!["handSize"] = PackageLimits.MaxHandSize + 1));
		Assert.Contains("explodingRules.handSize", await RejectionOf("the-mine", "manifest.json",
			manifest => manifest["explodingRules"]!["handSize"] = PackageLimits.MaxHandSize + 1));
		Assert.Contains("draftRules.rounds", await RejectionOf("grand-tapas-feast", "manifest.json",
			manifest => manifest["draftRules"]!["rounds"] = PackageLimits.MaxRounds + 1));
	}

	[Fact]
	public async Task Oversized_package_files_are_rejected_by_name()
	{
		var dir = CopyPackage("galactic-empire");
		try
		{
			var manifest = Path.Combine(dir, "manifest.json");
			var original = File.ReadAllText(manifest);
			File.WriteAllText(manifest, original + new string(' ', PackageLimits.MaxJsonFileBytes));
			Assert.Contains("manifest.json is larger", (await LoadFails(dir)).Message);
			File.WriteAllText(manifest, original);

			var i18n = Path.Combine(dir, "i18n", "en.json");
			var translations = File.ReadAllText(i18n);
			File.WriteAllText(i18n, translations + new string(' ', PackageLimits.MaxI18nFileBytes));
			Assert.Contains("i18n/en.json is larger", (await LoadFails(dir)).Message);
			File.WriteAllText(i18n, translations);

			var help = Path.Combine(dir, "help.es.md");
			var guide = File.ReadAllText(help);
			File.WriteAllText(help, new string('x', PackageLimits.MaxHelpFileBytes + 1));
			Assert.Contains("help.es.md is larger", (await LoadFails(dir)).Message);
			File.WriteAllText(help, guide);

			await new CorroPackageLoader().LoadAsync(dir); // and restored, it loads again
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(dir);
		}
	}

	[Fact]
	public async Task Translation_entries_per_locale_are_bounded()
	{
		var dir = CopyPackage("galactic-empire");
		try
		{
			EditJson(dir, Path.Combine("i18n", "en.json"), translations =>
			{
				for (var section = 0; section < 6; section++)
				{
					var entries = new JsonObject();
					for (var i = 0; i < 1_000; i++)
					{
						entries["k" + i] = "x";
					}
					translations["bulk" + section] = entries;
				}
			});

			Assert.Contains("i18n/en.json entries", (await LoadFails(dir)).Message);
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(dir);
		}
	}

	// ── Colours ────────────────────────────────────────────────────────────────

	[Theory]
	[InlineData("#fff", true)]
	[InlineData("#E0402F", true)]
	[InlineData("brown", true)]
	[InlineData("lightblue", true)]
	[InlineData("#ffff", false)]
	[InlineData("#gggggg", false)]
	[InlineData("red;background:url(//evil)", false)]
	[InlineData("rgb(1,2,3)", false)]
	[InlineData("var(--x)", false)]
	[InlineData("Red", false)]
	[InlineData("", false)]
	[InlineData("#fff\n", false)]
	public void IsColor_accepts_hex_and_bare_colour_words_only(string value, bool expected)
		=> Assert.Equal(expected, PackageLimits.IsColor(value));

	[Fact]
	public async Task A_group_seat_or_card_colour_outside_the_grammar_rejects_the_package()
	{
		const string hostile = "red;background:url(//evil.example/x)";

		Assert.Contains("color must be", await RejectionOf("galactic-empire", "manifest.json",
			manifest => manifest["groups"]![0]!["color"] = hostile));
		Assert.Contains("color must be", await RejectionOf("classic-pachisi", "board.json",
			board => board["seats"]![0]!["color"] = hostile));
		Assert.Contains("color must be", await RejectionOf("four-colours", "cards.json",
			cards => cards.AsArray().First(card => card!["color"] is not null)!["color"] = hostile));
		Assert.Contains("artColor must be", await RejectionOf("the-mine", "cards.json",
			cards => cards[0]!["artColor"] = "#fff;x"));
	}

	// ── Every package on disk, and the schemas ─────────────────────────────────

	public static TheoryData<string> PackagesOnDisk()
	{
		var data = new TheoryData<string>();
		foreach (var dir in Directory.GetDirectories(CorroTestPaths.PackagesRoot()).OrderBy(d => d, StringComparer.Ordinal))
		{
			if (File.Exists(Path.Combine(dir, "manifest.json")))
			{
				data.Add(Path.GetFileName(dir));
			}
		}

		return data;
	}

	[Theory]
	[MemberData(nameof(PackagesOnDisk))]
	public async Task Every_package_on_disk_loads_with_room_to_spare_under_the_limits(string id)
	{
		// Shipped AND hidden packages (whichever are present on disk): the caps are format rules, and
		// a cap that a real package brushes against is a cap set too low.
		var dir = CorroTestPaths.PackageDir(id);
		var definition = await new CorroPackageLoader().LoadAsync(dir);

		Assert.Empty(new PackageValidator().Validate(definition));
		var cards = definition.AllFamilyCards.ToList();
		Assert.True(cards.Sum(card => card.Count) * 2 <= PackageLimits.MaxDeckCards);
		Assert.True(cards.Select(card => card.Count).DefaultIfEmpty().Max() * 2 <= PackageLimits.MaxCardCopies);
		Assert.True((cards.Count + definition.Cards.Count) * 2 <= PackageLimits.MaxCardDefinitions);
		Assert.True(definition.I18n.Values.Select(table => table.Count).DefaultIfEmpty().Max() * 2 <= PackageLimits.MaxI18nEntries);
		Assert.True(definition.Manifest.Tokens.Count * 2 <= PackageLimits.MaxTokens);
		foreach (var file in Directory.GetFiles(dir, "*.json", SearchOption.AllDirectories))
		{
			Assert.True(new FileInfo(file).Length * 2 <= PackageLimits.MaxI18nFileBytes, file);
		}
		foreach (var file in Directory.GetFiles(dir, "help.*.md"))
		{
			Assert.True(new FileInfo(file).Length * 2 <= PackageLimits.MaxHelpFileBytes, file);
		}
	}

	private static JsonNode Schema(string name)
	{
		var dir = AppContext.BaseDirectory;
		for (var i = 0; i < 8 && dir is not null; i++)
		{
			var candidate = Path.Combine(dir, "sdk", "Corro.PackageSdk", "Schemas", name);
			if (File.Exists(candidate))
			{
				return JsonNode.Parse(File.ReadAllText(candidate))!;
			}
			dir = Path.GetDirectoryName(dir);
		}

		throw new FileNotFoundException($"Schema {name} not found above {AppContext.BaseDirectory}.");
	}

	/// <summary>Every schema object declared for a property called <paramref name="property"/>, anywhere in the document.</summary>
	private static List<JsonObject> Declarations(JsonNode? node, string property)
	{
		var found = new List<JsonObject>();
		void Walk(JsonNode? current)
		{
			switch (current)
			{
				case JsonObject obj:
					if (obj["properties"] is JsonObject properties && properties[property] is JsonObject declared)
					{
						found.Add(declared);
					}
					foreach (var (_, child) in obj)
					{
						Walk(child);
					}
					break;
				case JsonArray array:
					foreach (var child in array)
					{
						Walk(child);
					}
					break;
			}
		}

		Walk(node);
		return found;
	}

	private static void AssertAll(JsonNode schema, string property, string keyword, JsonNode expected, int atLeast = 1)
	{
		var declarations = Declarations(schema, property);
		Assert.True(declarations.Count >= atLeast, $"'{property}' is declared {declarations.Count} time(s); expected at least {atLeast}.");
		foreach (var declaration in declarations)
		{
			Assert.True(JsonNode.DeepEquals(expected, declaration[keyword]),
				$"schema '{property}'.{keyword} is {declaration[keyword]?.ToJsonString() ?? "absent"}; the loader enforces {expected.ToJsonString()}.");
		}
	}

	[Fact]
	public void The_sdk_schemas_state_the_same_limits_the_loader_enforces()
	{
		var manifest = Schema("manifest.schema.json");
		AssertAll(manifest, "locales", "maxItems", PackageLimits.MaxLocales);
		Assert.Equal(PackageLimits.LocalePattern, Declarations(manifest, "locales").Single()["items"]!["pattern"]!.GetValue<string>());
		Assert.Equal(PackageLimits.MaxLocaleChars, Declarations(manifest, "locales").Single()["items"]!["maxLength"]!.GetValue<int>());
		AssertAll(manifest, "tokens", "maxItems", PackageLimits.MaxTokens);
		AssertAll(manifest, "botNames", "maxItems", PackageLimits.MaxBotNames);
		AssertAll(manifest, "groups", "maxItems", PackageLimits.MaxGroups);
		AssertAll(manifest, "decks", "maxItems", PackageLimits.MaxDecks);
		AssertAll(manifest, "ruleGroups", "maxItems", PackageLimits.MaxRuleGroups);
		AssertAll(manifest, "houseRules", "maxItems", PackageLimits.MaxHouseRules);
		AssertAll(manifest, "options", "maxItems", PackageLimits.MaxHouseRuleOptions);
		AssertAll(manifest, "color", "pattern", PackageLimits.ColorPattern);
		AssertAll(manifest, "levels", "maximum", PackageLimits.MaxBuildingLevels);
		AssertAll(manifest, "handSize", "maximum", PackageLimits.MaxHandSize, atLeast: 4);
		AssertAll(manifest, "handSizeBase", "maximum", PackageLimits.MaxHandSize);
		AssertAll(manifest, "maxDiscard", "maximum", PackageLimits.MaxHandSize);
		AssertAll(manifest, "lastCardPenalty", "maximum", PackageLimits.MaxHandSize);
		AssertAll(manifest, "defusesPerPlayer", "maximum", PackageLimits.MaxHandSize);
		AssertAll(manifest, "seeFutureCount", "maximum", PackageLimits.MaxHandSize);
		AssertAll(manifest, "attackDraws", "maximum", PackageLimits.MaxHandSize);
		AssertAll(manifest, "rounds", "maximum", PackageLimits.MaxRounds);
		// "min"/"max" are also a house rule's own bounds, so the player range is read directly.
		foreach (var bound in new[] { "min", "max" })
		{
			Assert.Equal(PackageLimits.MaxPlayers, manifest["$defs"]!["players"]!["properties"]![bound]!["maximum"]!.GetValue<int>());
		}

		var cards = Schema("cards.schema.json");
		AssertAll(cards, "count", "maximum", PackageLimits.MaxCardCopies, atLeast: 5);
		AssertAll(cards, "color", "pattern", PackageLimits.CardColorIdPattern, atLeast: 2);
		Assert.Equal(PackageLimits.ArtColorPattern, cards["$defs"]!["artColor"]!["pattern"]!.GetValue<string>());
		foreach (var (name, definition) in cards["$defs"]!.AsObject().Where(entry => entry.Key.EndsWith("Deck", StringComparison.Ordinal)))
		{
			Assert.True(definition!["maxItems"]?.GetValue<int>() == PackageLimits.MaxCardDefinitions, name);
		}

		var board = Schema("board.schema.json");
		AssertAll(board, "trackLength", "maximum", PackageLimits.MaxTrackLength);
		AssertAll(board, "circuitLength", "maximum", PackageLimits.MaxCircuitLength);
		AssertAll(board, "corridorLength", "maximum", PackageLimits.MaxCorridorLength);
		AssertAll(board, "piecesPerPlayer", "maximum", PackageLimits.MaxPiecesPerPlayer);
		AssertAll(board, "seats", "maxItems", PackageLimits.MaxPlayers);
		AssertAll(board, "spokeLength", "maximum", PackageLimits.MaxSpokeLength);
		AssertAll(board, "ring", "maxItems", PackageLimits.MaxRingSlots);
		AssertAll(board, "color", "pattern", PackageLimits.ColorPattern);
		Assert.Equal(PackageLimits.MaxBoardSquares, board["$defs"]!["propertyBoard"]!["maxItems"]!.GetValue<int>());
	}
}
