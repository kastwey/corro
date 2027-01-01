using System.Text.Json;
using System.Text.RegularExpressions;
using CorroServer.Models.Corro;

namespace CorroServer.Services.Corro;

/// <summary>
/// Every size, count and grammar a .corro package is held to, in ONE place. A package is uploaded
/// by anybody, so each number it carries is hostile until bounded: a card's copy count becomes that
/// many objects when a game starts, a track length becomes that many squares, a translation file is
/// kept in memory for as long as the package is staged.
///
/// The caps are format rules, not tuning knobs: they sit comfortably above every shipped package
/// (<c>PackageLimitsTests</c> loads each one on disk), they are documented in CORRO_FORMAT.md, and
/// the SDK's JSON schemas state the same numbers (<c>PackageLimitsTests</c> compares them).
/// </summary>
public static class PackageLimits
{
	// ── Archive ────────────────────────────────────────────────────────────────
	public const long MaxUploadBytes = 10L * 1024 * 1024;
	public const int MaxZipEntries = 2_048;
	public const long MaxEntryUncompressedBytes = 25L * 1024 * 1024;
	public const long MaxTotalUncompressedBytes = 50L * 1024 * 1024;

	// ── Files ──────────────────────────────────────────────────────────────────
	/// <summary>manifest.json, board.json, cards.json and every per-locale content deck.</summary>
	public const int MaxJsonFileBytes = 1024 * 1024;
	/// <summary>One i18n/&lt;locale&gt;.json. It is served to every client of the table.</summary>
	public const int MaxI18nFileBytes = 256 * 1024;
	/// <summary>One help.&lt;locale&gt;.md. It is served to every client of the table.</summary>
	public const int MaxHelpFileBytes = 256 * 1024;
	/// <summary>One SVG source file, before it is reduced to the drawing subset.</summary>
	public const int MaxSvgFileBytes = 256 * 1024;
	/// <summary>One SVG attribute value (a path's <c>d</c> is the long one).</summary>
	public const int MaxSvgAttributeChars = 48 * 1024;

	// ── JSON shape (every package JSON file) ───────────────────────────────────
	public const int MaxJsonDepth = 32;
	public const int MaxJsonArrayItems = 2_000;
	public const int MaxJsonObjectProperties = 2_000;
	/// <summary>UTF-8 bytes of one string or property name, as written in the file.</summary>
	public const int MaxJsonStringBytes = 16 * 1024;
	/// <summary>Magnitude of any number. Money, scores and durations all fit; nothing a package
	/// declares may be large enough to overflow the engine's arithmetic or size an allocation.</summary>
	public const int MaxJsonNumber = 10_000_000;
	/// <summary>Translation entries (flattened keys) of one locale.</summary>
	public const int MaxI18nEntries = 5_000;

	// ── Manifest ───────────────────────────────────────────────────────────────
	public const int MaxLocales = 16;
	public const int MaxLocaleChars = 35;
	/// <summary>
	/// A locale tag as a package may declare it: a lower-case language, then subtags. A locale
	/// becomes part of a FILE NAME (<c>i18n/&lt;locale&gt;.json</c>, <c>help.&lt;locale&gt;.md</c>,
	/// <c>questions.&lt;locale&gt;.json</c>…), so this grammar is what keeps a manifest from naming
	/// any other file on the server.
	/// </summary>
	public const string LocalePattern = "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$";
	public const int MaxPlayers = LobbyInput.MaxPlayersPerGame;
	public const int MaxTokens = 64;
	public const int MaxGroups = 64;
	public const int MaxDecks = 16;
	public const int MaxHouseRules = 64;
	public const int MaxHouseRuleOptions = 16;
	public const int MaxRuleGroups = 16;
	public const int MaxBotNames = 64;
	public const int MaxTerminologyEntries = 32;
	public const int MaxBuildingLevels = 10;
	/// <summary>
	/// A colour a package puts on a group or a seat: <c>#rgb</c>/<c>#rrggbb</c>, or one of the
	/// engine's named group colours (a bare lower-case word). Either way it cannot carry CSS syntax.
	/// </summary>
	public const string ColorPattern = "^(#[0-9A-Fa-f]{3}|#[0-9A-Fa-f]{6}|[a-z]{1,32})$";
	/// <summary>A card's accent colour: <c>#RRGGBB</c> only.</summary>
	public const string ArtColorPattern = "^#[0-9A-Fa-f]{6}$";
	/// <summary>A card's colour/suit id (shedding, assembly): it names a translation key.</summary>
	public const string CardColorIdPattern = "^[A-Za-z0-9_-]{1,32}$";

	// ── Decks ──────────────────────────────────────────────────────────────────
	/// <summary>Card definitions in one package.</summary>
	public const int MaxCardDefinitions = 500;
	/// <summary>Copies of one card (<c>count</c>).</summary>
	public const int MaxCardCopies = 200;
	/// <summary>Cards in a built deck: the sum of every card's <c>count</c>.</summary>
	public const int MaxDeckCards = 1_000;
	public const int MaxHandSize = 100;
	public const int MaxRounds = 1_000;

	// ── Boards ─────────────────────────────────────────────────────────────────
	public const int MaxBoardSquares = 40;
	public const int MaxTrackLength = 400;
	public const int MaxCircuitLength = 240;
	public const int MaxCorridorLength = 40;
	public const int MaxPiecesPerPlayer = 8;
	public const int MaxSpokeLength = 20;
	public const int MaxRingSlots = 120;

	/// <summary>Defence in depth for every package regex: none of them backtracks, and none may run long.</summary>
	public static readonly TimeSpan RegexTimeout = TimeSpan.FromMilliseconds(250);

	private static readonly Regex Locale = Linear(LocalePattern);
	private static readonly Regex Color = Linear(ColorPattern);
	private static readonly Regex ArtColor = Linear(ArtColorPattern);
	private static readonly Regex CardColorId = Linear(CardColorIdPattern);

	/// <summary>
	/// A package regex: culture-invariant, linear-time and time-boxed. A pattern's closing <c>$</c>
	/// is compiled as the true end of the text: .NET's <c>$</c> also matches before a final line
	/// feed (unlike the same pattern in a JSON schema), which would let <c>"en\n"</c> pass as "en".
	/// </summary>
	internal static Regex Linear(string pattern)
		=> new(
			pattern.EndsWith('$') ? pattern[..^1] + @"\z" : pattern,
			RegexOptions.CultureInvariant | RegexOptions.NonBacktracking,
			RegexTimeout);

	/// <summary>Whether <paramref name="tag"/> is a locale a package may declare (see <see cref="LocalePattern"/>).</summary>
	public static bool IsLocale(string? tag)
		=> tag is { Length: > 0 and <= MaxLocaleChars } && Locale.IsMatch(tag);

	/// <summary>Whether <paramref name="value"/> is a group/seat colour (see <see cref="ColorPattern"/>).</summary>
	public static bool IsColor(string value) => value.Length <= 32 && Color.IsMatch(value);

	/// <summary>
	/// The manifest's declared locales must be real locale tags before ANY file is read by one.
	/// Rejects the package by naming the offending entry (clipped: it is attacker-controlled text).
	/// </summary>
	public static void RequireLocales(IReadOnlyCollection<string> locales)
	{
		RequireAtMost(locales.Count, MaxLocales, "manifest.locales");
		foreach (var locale in locales)
		{
			if (!IsLocale(locale))
			{
				throw new InvalidOperationException(
					$"manifest.locales entry '{Clip(locale)}' is not a locale tag (use \"en\", \"es\", \"pt-BR\"…).");
			}
		}

		if (locales.Distinct(StringComparer.OrdinalIgnoreCase).Count() != locales.Count)
		{
			throw new InvalidOperationException("manifest.locales lists a locale twice.");
		}
	}

	/// <summary>
	/// Walk one package JSON file and refuse a shape no honest package has: too deep, too long an
	/// array or object, an oversized string, or a number beyond <see cref="MaxJsonNumber"/>. Runs on
	/// the raw bytes BEFORE deserialization, so it bounds every field of every family at once —
	/// including the ones a future family adds and forgets to cap.
	/// </summary>
	public static void RequireJsonShape(ReadOnlySpan<byte> utf8Json, string file)
	{
		var reader = new Utf8JsonReader(utf8Json, new JsonReaderOptions
		{
			AllowTrailingCommas = true,
			CommentHandling = JsonCommentHandling.Skip,
			MaxDepth = MaxJsonDepth + 1, // the walk below refuses the depth first, by name
		});
		// One frame per open container: how many items (array) or properties (object) it holds.
		Span<int> counts = stackalloc int[MaxJsonDepth + 2];
		Span<bool> isArray = stackalloc bool[MaxJsonDepth + 2];
		var depth = 0;
		while (reader.Read())
		{
			var token = reader.TokenType;
			if (token is JsonTokenType.EndObject or JsonTokenType.EndArray)
			{
				depth--;
				continue;
			}

			if (token == JsonTokenType.PropertyName)
			{
				RequireString(reader, file);
				if (++counts[depth] > MaxJsonObjectProperties)
				{
					throw new InvalidOperationException(
						$"{file} has an object with more than {MaxJsonObjectProperties} properties.");
				}
				continue;
			}

			// Any other token is a VALUE: inside an array it is one more item.
			if (isArray[depth] && ++counts[depth] > MaxJsonArrayItems)
			{
				throw new InvalidOperationException(
					$"{file} has an array with more than {MaxJsonArrayItems} items.");
			}

			switch (token)
			{
				case JsonTokenType.StartObject:
				case JsonTokenType.StartArray:
					if (++depth > MaxJsonDepth)
					{
						throw new InvalidOperationException($"{file} nests deeper than {MaxJsonDepth} levels.");
					}
					counts[depth] = 0;
					isArray[depth] = token == JsonTokenType.StartArray;
					break;
				case JsonTokenType.String:
					RequireString(reader, file);
					break;
				case JsonTokenType.Number:
					if (!reader.TryGetDouble(out var number) || !(Math.Abs(number) <= MaxJsonNumber))
					{
						throw new InvalidOperationException($"{file} has a number outside ±{MaxJsonNumber}.");
					}
					break;
			}
		}
	}

	private static void RequireString(Utf8JsonReader reader, string file)
	{
		var bytes = reader.HasValueSequence ? reader.ValueSequence.Length : reader.ValueSpan.Length;
		if (bytes > MaxJsonStringBytes)
		{
			throw new InvalidOperationException($"{file} has a text longer than {MaxJsonStringBytes} bytes.");
		}
	}

	/// <summary>
	/// The caps that need the package's MEANING rather than its JSON shape: how many cards a deck
	/// builds, how long a board is, how many seats a table has. Runs before the family's own
	/// validation, so a family only ever sees numbers it can afford to loop over.
	/// </summary>
	public static void Require(GameDefinition d)
	{
		var manifest = d.Manifest;
		RequireLocales(manifest.Locales);
		RequireAtMost(manifest.Tokens.Count, MaxTokens, "manifest.tokens");
		RequireAtMost(manifest.Groups.Count, MaxGroups, "manifest.groups");
		RequireAtMost(manifest.Decks.Count, MaxDecks, "manifest.decks");
		RequireAtMost(manifest.HouseRules.Count, MaxHouseRules, "manifest.houseRules");
		RequireAtMost(manifest.RuleGroups.Count, MaxRuleGroups, "manifest.ruleGroups");
		RequireAtMost(manifest.BotNames.Count, MaxBotNames, "manifest.botNames");
		RequireAtMost(manifest.Terminology.Count, MaxTerminologyEntries, "manifest.terminology");
		RequireAtMost(manifest.Players.Max, MaxPlayers, "manifest.players.max");
		RequireAtMost(manifest.Building.Levels, MaxBuildingLevels, "manifest.building.levels");
		foreach (var rule in manifest.HouseRules)
		{
			RequireAtMost(rule.Options?.Count ?? 0, MaxHouseRuleOptions, $"house rule '{Clip(rule.Id)}' options");
		}

		foreach (var (locale, entries) in d.I18n)
		{
			RequireAtMost(entries.Count, MaxI18nEntries, $"i18n/{locale}.json entries");
		}

		RequireColors(d);
		RequireDecks(d);
		RequireBoards(d);
		RequireRuleNumbers(manifest);
	}

	private static void RequireColors(GameDefinition d)
	{
		foreach (var group in d.Manifest.Groups)
		{
			if (group.Color is { } color && !IsColor(color))
			{
				throw new InvalidOperationException(
					$"group '{Clip(group.Id)}' color must be #rgb, #rrggbb or a named group colour.");
			}
		}

		foreach (var seat in d.RaceBoard?.Seats ?? new List<RaceSeatDef>())
		{
			if (seat.Color is { } color && !IsColor(color))
			{
				throw new InvalidOperationException(
					$"seat '{Clip(seat.Id)}' color must be #rgb, #rrggbb or a named colour.");
			}
		}

		foreach (var card in d.Cards.Select(card => (card.Id, card.ArtColor))
			.Concat(d.AllFamilyCards.Select(card => (card.Id, card.ArtColor))))
		{
			if (card.ArtColor is { } color && !(color.Length == 7 && ArtColor.IsMatch(color)))
			{
				throw new InvalidOperationException(
					$"card '{Clip(card.Id)}' artColor must be a #RRGGBB hexadecimal colour.");
			}
		}

		var suits = (d.SheddingDeck ?? new List<SheddingCardDef>()).Select(card => (card.Id, card.Color))
			.Concat((d.AssemblyDeck ?? new List<AssemblyCardDef>()).Select(card => (card.Id, card.Color)));
		foreach (var (id, suit) in suits)
		{
			if (suit is not null && !(suit.Length <= 32 && CardColorId.IsMatch(suit)))
			{
				throw new InvalidOperationException(
					$"card '{Clip(id)}' color must be a short id of letters, digits, '-' or '_'.");
			}
		}
	}

	private static void RequireDecks(GameDefinition d)
	{
		var cards = d.AllFamilyCards.ToList();
		RequireAtMost(d.Cards.Count + cards.Count, MaxCardDefinitions, "cards.json cards");
		long total = 0;
		foreach (var card in cards)
		{
			if (card.Count > MaxCardCopies)
			{
				throw new InvalidOperationException(
					$"card '{Clip(card.Id)}' has count {card.Count}; a card has at most {MaxCardCopies} copies.");
			}

			total += Math.Max(0, card.Count);
		}

		if (total > MaxDeckCards)
		{
			throw new InvalidOperationException(
				$"the deck builds {total} cards; a deck has at most {MaxDeckCards} (the sum of every card's count).");
		}
	}

	private static void RequireBoards(GameDefinition d)
	{
		RequireAtMost(d.Board.Count, MaxBoardSquares, "board.json squares");
		if (d.TrackBoard is { } track)
		{
			RequireAtMost(track.TrackLength, MaxTrackLength, "board.json trackLength");
			RequireAtMost(track.Effects.Count, MaxTrackLength, "board.json effects");
		}

		if (d.RaceBoard is { } race)
		{
			RequireAtMost(race.CircuitLength, MaxCircuitLength, "board.json circuitLength");
			RequireAtMost(race.CorridorLength, MaxCorridorLength, "board.json corridorLength");
			RequireAtMost(race.PiecesPerPlayer, MaxPiecesPerPlayer, "board.json piecesPerPlayer");
			RequireAtMost(race.Seats.Count, MaxPlayers, "board.json seats");
			RequireAtMost(race.SafeSquares.Count, MaxCircuitLength, "board.json safeSquares");
		}

		if (d.TriviaBoard is { } trivia)
		{
			RequireAtMost(trivia.SpokeLength, MaxSpokeLength, "board.json spokeLength");
			RequireAtMost(trivia.Ring.Count, MaxRingSlots, "board.json ring");
		}
	}

	private static void RequireRuleNumbers(Manifest manifest)
	{
		if (manifest.JourneyRules is { } journey)
		{
			RequireAtMost(journey.HandSize, MaxHandSize, "journeyRules.handSize");
		}

		if (manifest.AssemblyRules is { } assembly)
		{
			RequireAtMost(assembly.HandSize, MaxHandSize, "assemblyRules.handSize");
			RequireAtMost(assembly.MaxDiscard, MaxHandSize, "assemblyRules.maxDiscard");
		}

		if (manifest.DraftRules is { } draft)
		{
			RequireAtMost(draft.HandSizeBase, MaxHandSize, "draftRules.handSizeBase");
			RequireAtMost(draft.Rounds, MaxRounds, "draftRules.rounds");
		}

		if (manifest.SheddingRules is { } shedding)
		{
			RequireAtMost(shedding.HandSize, MaxHandSize, "sheddingRules.handSize");
			RequireAtMost(shedding.Rounds, MaxRounds, "sheddingRules.rounds");
			RequireAtMost(shedding.LastCardPenalty, MaxHandSize, "sheddingRules.lastCardPenalty");
		}

		if (manifest.ExplodingRules is { } exploding)
		{
			RequireAtMost(exploding.HandSize, MaxHandSize, "explodingRules.handSize");
			RequireAtMost(exploding.DefusesPerPlayer, MaxHandSize, "explodingRules.defusesPerPlayer");
			RequireAtMost(exploding.SeeFutureCount, MaxHandSize, "explodingRules.seeFutureCount");
			RequireAtMost(exploding.AttackDraws, MaxHandSize, "explodingRules.attackDraws");
		}

	}

	private static void RequireAtMost(int value, int max, string what)
	{
		if (value > max)
		{
			throw new InvalidOperationException($"{what} is {value}; the maximum is {max}.");
		}
	}

	/// <summary>Package text inside an error message: short, and on one line.</summary>
	internal static string Clip(string? value)
	{
		var flat = new string((value ?? string.Empty).Select(c => char.IsControl(c) ? ' ' : c).ToArray());
		return flat.Length <= 40 ? flat : flat[..40] + "…";
	}
}
