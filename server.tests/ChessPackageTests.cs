using System.Text.Json;
using System.Text.RegularExpressions;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Corro.Validation;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>
/// The shipped chess package, and what the chess family accepts from anybody else's. The laws of
/// chess belong to the engine, so what a package can get wrong is small: seats, who plays
/// White, and a guide that promises something the engine does not do.
/// </summary>
public class ChessPackageTests
{
	private const string PackageId = "classic-chess";
	private const int BotNameLimit = 24;
	private static readonly string[] Locales = { "en", "es" };

	private static readonly string PackageDir = CorroTestPaths.PackageDir(PackageId);

	private static Task<GameDefinition> Load(string? directory = null)
		=> new CorroPackageLoader().LoadAsync(directory ?? PackageDir);

	private static string Guide(string locale) => File.ReadAllText(Path.Combine(PackageDir, $"help.{locale}.md"));

	private static List<Player> Seats()
		=> Enumerable.Range(0, 2).Select(index => TestFixtures.NewPlayer("player-" + index)).ToList();

	[Fact]
	public async Task The_package_is_valid_and_seats_exactly_two()
	{
		var definition = await Load();

		Assert.Empty(new PackageValidator().Validate(definition));
		Assert.Equal("chess", definition.Manifest.GameType);
		Assert.Equal((2, 2), (definition.Manifest.Players.Min, definition.Manifest.Players.Max));
		Assert.Equal("Classic Chess", definition.Manifest.Name["en"]);
		Assert.Equal("Ajedrez clásico", definition.Manifest.Name["es"]);
	}

	[Fact]
	public async Task A_chess_package_ships_no_tokens_and_may_not_declare_any()
	{
		var definition = await Load();
		Assert.Empty(definition.Manifest.Tokens);

		var decorated = definition with
		{
			Manifest = definition.Manifest with { Tokens = new List<TokenDef> { new() { Id = "hat", Svg = "M0 0z" } } },
		};
		Assert.Contains("declares no tokens", Assert.Single(new PackageValidator().Validate(decorated)));
	}

	[Fact]
	public async Task The_bots_have_distinct_names_that_fit_a_seat_in_both_languages()
	{
		var definition = await Load();

		foreach (var locale in Locales)
		{
			var names = definition.Manifest.BotNames.Select(key => definition.I18n[locale][key]).ToList();
			Assert.True(names.Count >= 12);
			Assert.Equal(names.Count, names.Distinct(StringComparer.CurrentCultureIgnoreCase).Count());
			Assert.All(names, name => Assert.InRange(name.Length, 1, BotNameLimit));
		}
	}

	[Theory]
	[InlineData("host", 1)]
	[InlineData("guest", 0)]
	[InlineData("random", 0)]
	public async Task Each_offered_choice_decides_who_plays_White(string choice, int expectedSeat)
	{
		var definition = await Load();
		var rule = Assert.Single(definition.Manifest.HouseRules, rule => rule.Id == "chessWhite");
		Assert.Equal(HouseRuleCatalog.ChessWhiteChoices.Order(), rule.Options!.Select(option => option.Id).Order());

		var players = Seats();
		var game = new ChessFamily().CreateGame(new FamilyStartContext
		{
			Definition = definition,
			Players = players,
			Lang = "en",
			HostId = players[1].Id,
			RuleValues = new() { [rule.Id] = JsonSerializer.SerializeToElement(choice) },
		});

		Assert.Equal(players[expectedSeat].Id, game.State.Chess!.WhitePlayerId);
		Assert.Equal(players[expectedSeat].Id, game.State.CurrentTurn);
		// A seat's colour is read from these tokens while the match runs (ChessFamily.SeatToken),
		// so they must say what the position says.
		Assert.Equal(
			new[] { (game.State.Chess.WhitePlayerId, ChessFamily.WhiteToken), (game.State.Chess.BlackPlayerId, ChessFamily.BlackToken) },
			game.State.Players.Select(player => (player.Id, player.Token)));
		Assert.Equal(ChessPosition.InitialFen, game.State.Chess.Fen);
	}

	[Fact]
	public async Task The_white_pieces_are_drawn_at_random_unless_the_host_says_otherwise()
	{
		var definition = await Load();

		Assert.Equal("random", definition.Manifest.ChessRules!.White);
		Assert.Equal("random", ((JsonElement)definition.Manifest.HouseRules.Single(rule => rule.Id == "chessWhite").Default!).GetString());
	}

	[Fact]
	public async Task The_clock_is_off_until_the_host_asks_for_one_and_offers_every_time_the_engine_has()
	{
		var rules = (await Load()).Manifest.HouseRules;
		var clock = rules.Single(rule => rule.Id == "chessClock");
		Assert.Equal("none", ((JsonElement)clock.Default!).GetString());
		Assert.Equal(HouseRuleCatalog.ChessClockChoices.Order(), clock.Options!.Select(option => option.Id).Order());
		foreach (var (id, min, max) in new[]
		{
			("chessClockMinutes", ChessClock.MinMinutes, ChessClock.MaxMinutes),
			("chessClockIncrement", 0, ChessClock.MaxIncrementSeconds),
		})
		{
			var number = rules.Single(rule => rule.Id == id);
			Assert.Equal((min, max), ((int)number.Min!, (int)number.Max!));
			Assert.Equal(("chessClock", "custom"), (number.ShowWhen!.Rule, number.ShowWhen.Is));
		}
	}

	[Theory]
	[InlineData("en", "approximation")]
	[InlineData("es", "aproximación")]
	public void The_guide_promises_the_strengths_the_engine_really_offers(string locale, string approximation)
	{
		var guide = Guide(locale);
		var range = CorroServer.Services.Chess.ChessStrength.Range;

		foreach (var number in new[] { range.Min, range.Max, range.Default, range.ApproximateBelow })
		{
			Assert.Matches($@"\b{number}\b", guide);
		}

		var calibration = guide.Split('\n').Single(line => line.Contains(approximation, StringComparison.Ordinal));
		Assert.Contains(range.ApproximateBelow.ToString(), calibration);
	}

	[Theory]
	[InlineData("en")]
	[InlineData("es")]
	public void The_guide_covers_every_automatic_draw_and_every_special_move(string locale)
	{
		var guide = Guide(locale);
		var topics = locale == "en"
			? new[] { "**Castling**", "**Promotion**", "**En passant**", "**Stalemate**", "**Repetition**", "**Fifty moves**", "**Not enough pieces**", "**Agreement**" }
			: new[] { "**Enroque**", "**Coronación**", "**Captura al paso**", "**Rey ahogado**", "**Repetición**", "**Cincuenta jugadas**", "**Material insuficiente**", "**Acuerdo**" };

		Assert.All(topics, topic => Assert.Contains(topic, guide));
	}

	[Fact]
	public void Both_guides_document_the_same_sections_and_the_same_keys()
	{
		static int Sections(string guide) => Regex.Matches(guide, "^## ", RegexOptions.Multiline).Count;
		static string[] Keys(string guide) => Regex.Matches(guide, @"\*\*((?:Ctrl\+)?(?:Shift\+)?(?:[A-Z]|F\d))\*\*")
			.Select(match => match.Groups[1].Value).Distinct().Order(StringComparer.Ordinal).ToArray();

		Assert.Equal(Sections(Guide("en")), Sections(Guide("es")));
		Assert.Equal(Keys(Guide("en")), Keys(Guide("es")));
		Assert.Contains("G", Keys(Guide("en")));
	}

	[Theory]
	[InlineData("\"max\": 2", "\"max\": 4", "exactly 2 players")]
	[InlineData("\"min\": 2", "\"min\": 1", "exactly 2 players")]
	[InlineData("\"chessRules\": { \"white\": \"random\", \"clock\": \"none\" }", "\"chessRules\": { \"white\": \"loser\" }", "chessRules.white must be one of")]
	[InlineData("\"id\": \"chessWhite\"", "\"id\": \"chessColour\"", "not a known chess rule code")]
	public async Task A_package_the_family_cannot_play_is_refused_with_the_reason(string original, string broken, string reason)
	{
		var directory = Directory.CreateTempSubdirectory("chess-package-").FullName;
		try
		{
			CopyTree(PackageDir, directory);
			var path = Path.Combine(directory, "manifest.json");
			var manifest = File.ReadAllText(path);
			Assert.Contains(original, manifest);
			File.WriteAllText(path, manifest.Replace(original, broken));

			var error = await Assert.ThrowsAnyAsync<Exception>(() => Load(directory));
			Assert.Contains(reason, error.Message);
		}
		finally
		{
			Directory.Delete(directory, recursive: true);
		}
	}

	[Fact]
	public void The_editor_schema_knows_every_family_and_every_value_of_the_white_choice()
	{
		var schemaPath = Path.Combine(CorroTestPaths.PackagesRoot(), "..", "..",
			"sdk", "Corro.PackageSdk", "Schemas", "manifest.schema.json");
		using var schema = JsonDocument.Parse(File.ReadAllText(schemaPath));
		static IEnumerable<string?> Enum(JsonElement element)
			=> element.GetProperty("enum").EnumerateArray().Select(value => value.GetString()).Order();

		var root = schema.RootElement;
		Assert.Equal(GameFamilies.SupportedTypes.Order(), Enum(root.GetProperty("properties").GetProperty("gameType")));
		Assert.Equal(HouseRuleCatalog.ChessWhiteChoices.Order(),
			Enum(root.GetProperty("$defs").GetProperty("chessRules").GetProperty("properties").GetProperty("white")));
	}

	private static void CopyTree(string source, string destination)
	{
		foreach (var file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
		{
			var target = Path.Combine(destination, Path.GetRelativePath(source, file));
			Directory.CreateDirectory(Path.GetDirectoryName(target)!);
			File.Copy(file, target);
		}
	}
}
