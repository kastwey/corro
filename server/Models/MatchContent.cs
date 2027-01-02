using CorroServer.Models.Corro;

namespace CorroServer.Models;

/// <summary>
/// What a match is PLAYED WITH, as opposed to where it stands: boards, card catalogues, the rules
/// in effect, the package's names and art. It is fixed when the match starts and is the same for
/// every seat, so a client is told once per match (<see cref="MatchContentMessage"/>) instead of
/// once per move. Every member keeps the name and type it has on <see cref="GameState"/>, which
/// still holds all of them in memory: the split exists only where a state is serialised
/// (<see cref="MatchContentSplit.ForWire"/>).
/// </summary>
public record MatchContent
{
	public RaceBoardDef? RaceBoard { get; init; }
	public TrackBoardDef? TrackBoard { get; init; }
	public TriviaBoardDef? TriviaBoard { get; init; }

	public List<JourneyCardDef>? JourneyDeck { get; init; }
	public List<AssemblyCardDef>? AssemblyDeck { get; init; }
	public List<DraftCardDef>? DraftDeck { get; init; }
	public List<SheddingCardDef>? SheddingDeck { get; init; }
	public List<ExplodingCardDef>? ExplodingDeck { get; init; }

	public JourneyRulesConfig? JourneyRules { get; init; }
	public AssemblyRulesConfig? AssemblyRules { get; init; }
	public DraftRulesConfig? DraftRules { get; init; }
	public SheddingRulesConfig? SheddingRules { get; init; }
	public ExplodingRulesConfig? ExplodingRules { get; init; }
	public RaceRulesConfig? RaceRules { get; init; }
	public TrackRulesConfig? TrackRules { get; init; }
	public TriviaRulesConfig? TriviaRules { get; init; }
	public ForbiddenRulesConfig? ForbiddenRules { get; init; }
	public CategoriesRulesConfig? CategoriesRules { get; init; }
	public ChessRulesConfig? ChessRules { get; init; }
	public GameSettings? Settings { get; init; }

	public List<DeckDef> Decks { get; init; } = new();
	public Dictionary<string, string>? BoardName { get; init; }
	public string? CenterBrand { get; init; }
	public List<TokenDef> Tokens { get; init; } = new();
	public List<GroupDef> Groups { get; init; } = new();
	public Currency? Currency { get; init; }
	public Dictionary<string, string> Terminology { get; init; } = new();
	public BuildingDef? Building { get; init; }
	public bool WalkToHolding { get; init; }

	/// <summary>The board as the package defines it: every square with nobody owning it and
	/// nothing built on it. What has happened to a square since travels with the state, as a
	/// <see cref="SquareState"/>.</summary>
	public List<Square> Squares { get; init; } = new();
}

/// <summary>
/// The part of a square that changes during a match, keyed by the square's POSITION in
/// <see cref="MatchContent.Squares"/> (not <see cref="Square.Id"/>). Only squares that differ from
/// an untouched one are listed.
/// </summary>
public record SquareState(int Index, string? OwnerId, int SmallBuildings, int BigBuildings, bool Mortgaged);

/// <summary>A match's content together with the id every state of that match names
/// (<see cref="GameState.ContentId"/>), so a client knows which content a state belongs to.</summary>
public record MatchContentMessage(string ContentId, MatchContent Content);

/// <summary>
/// Separates a <see cref="GameState"/> into what is sent once per match and what is sent per move.
/// The three name lists say where every content member of <see cref="GameState"/> belongs; a
/// member in none of them is match state and travels with every update.
/// </summary>
public static class MatchContentSplit
{
	/// <summary>Members that are the same for every seat and never change during a match: they
	/// travel in <see cref="MatchContent"/> and are absent from every state sent to a client.</summary>
	public static readonly IReadOnlyList<string> PublicContent = typeof(MatchContent).GetProperties()
		.Select(property => property.Name).ToArray();

	/// <summary>Content no client may see (draw order, answers). Each family's
	/// <c>ProjectFor</c> removes its own before a state is sent.</summary>
	public static readonly IReadOnlyList<string> ServerOnly = new[]
	{
		nameof(GameState.PackageCards), nameof(GameState.TriviaDeck),
		nameof(GameState.ForbiddenDeck), nameof(GameState.CategoryDeck),
	};

	/// <summary>Members that exist only on a serialised state and are null in memory.</summary>
	public static readonly IReadOnlyList<string> WireOnly = new[] { nameof(GameState.SquareStates) };

	public static MatchContent Of(GameState state) => new()
	{
		RaceBoard = state.RaceBoard,
		TrackBoard = state.TrackBoard,
		TriviaBoard = state.TriviaBoard,
		JourneyDeck = state.JourneyDeck,
		AssemblyDeck = state.AssemblyDeck,
		DraftDeck = state.DraftDeck,
		SheddingDeck = state.SheddingDeck,
		ExplodingDeck = state.ExplodingDeck,
		JourneyRules = state.JourneyRules,
		AssemblyRules = state.AssemblyRules,
		DraftRules = state.DraftRules,
		SheddingRules = state.SheddingRules,
		ExplodingRules = state.ExplodingRules,
		RaceRules = state.RaceRules,
		TrackRules = state.TrackRules,
		TriviaRules = state.TriviaRules,
		ForbiddenRules = state.ForbiddenRules,
		CategoriesRules = state.CategoriesRules,
		ChessRules = state.ChessRules,
		Settings = state.Settings,
		Decks = state.Decks,
		BoardName = state.BoardName,
		CenterBrand = state.CenterBrand,
		Tokens = state.Tokens,
		Groups = state.Groups,
		Currency = state.Currency,
		Terminology = state.Terminology,
		Building = state.Building,
		WalkToHolding = state.WalkToHolding,
		Squares = state.Squares
			.Select(square => square with { OwnerId = null, SmallBuildings = 0, BigBuildings = 0, Mortgaged = false })
			.ToList(),
	};

	/// <summary>The message that tells a client what a match is played with. Null for a state
	/// that was never given an id, which no started match is.</summary>
	public static MatchContentMessage? MessageFor(GameState state)
		=> state.ContentId is { Length: > 0 } contentId ? new MatchContentMessage(contentId, Of(state)) : null;

	/// <summary>
	/// The copy of a state that is SENT: everything in <see cref="PublicContent"/> is taken out, and
	/// what has happened to the squares goes along as <see cref="GameState.SquareStates"/>. Apply it
	/// AFTER the family's <c>ProjectFor</c>, as the last step before serialising, and to nothing the
	/// server goes on using: the collections are null here precisely so that the serialisers, which
	/// omit nulls, leave their keys out.
	/// </summary>
	public static GameState ForWire(this GameState state) => state with
	{
		RaceBoard = null,
		TrackBoard = null,
		TriviaBoard = null,
		JourneyDeck = null,
		AssemblyDeck = null,
		DraftDeck = null,
		SheddingDeck = null,
		ExplodingDeck = null,
		JourneyRules = null,
		AssemblyRules = null,
		DraftRules = null,
		SheddingRules = null,
		ExplodingRules = null,
		RaceRules = null,
		TrackRules = null,
		TriviaRules = null,
		ForbiddenRules = null,
		CategoriesRules = null,
		ChessRules = null,
		Settings = null,
		Decks = null!,
		BoardName = null,
		CenterBrand = null,
		Tokens = null!,
		Groups = null!,
		Currency = null,
		Terminology = null!,
		Building = null,
		WalkToHolding = false,
		Squares = null!,
		SquareStates = SquareStatesOf(state.Squares),
	};

	/// <summary>The squares something has happened to. Null for a board without squares (every
	/// family but the property one), so those states carry no key at all.</summary>
	private static List<SquareState>? SquareStatesOf(List<Square> squares)
	{
		if (squares.Count == 0)
		{
			return null;
		}

		var changed = new List<SquareState>();
		for (var index = 0; index < squares.Count; index++)
		{
			var square = squares[index];
			if (square.OwnerId != null || square.SmallBuildings != 0 || square.BigBuildings != 0 || square.Mortgaged)
			{
				changed.Add(new SquareState(index, square.OwnerId, square.SmallBuildings, square.BigBuildings, square.Mortgaged));
			}
		}
		return changed;
	}
}
