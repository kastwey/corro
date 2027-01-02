using System.Text.Json;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services.Commands;
using CorroServer.Services.Rules;

namespace CorroServer.Services.Corro.Families;

/// <summary>The effective rules carried beside a chess match.</summary>
public sealed record ChessRuntime(ChessRulesConfig Rules) : IFamilyRuntime;

/// <summary>
/// Chess: two players, an 8×8 board, full information and no luck. A player picks one of many
/// pieces and one of its destinations, which is the interaction no other family has. The laws
/// are fixed, so a package supplies names, sounds and help, and no board file. What tells the two
/// players apart is their colour, so there are no tokens to choose either.
/// </summary>
public sealed class ChessFamily : IGameFamily
{
	private const int Seats = 2;
	private const string WhiteRule = "chessWhite";

	/// <summary>The engine's own seat emblems, drawn and named by the client (tokenIcons.ts).</summary>
	public const string WhiteToken = "side-white";
	public const string BlackToken = "side-black";
	public const string UndecidedToken = "side-undecided";

	public string GameType => "chess";

	public Task<GameDefinition> LoadDefinitionAsync(string packageDir, Manifest manifest,
		Dictionary<string, Dictionary<string, string>> i18n)
		=> Task.FromResult(new GameDefinition { Manifest = manifest, Cards = new List<CardDef>(), I18n = i18n });

	public void ValidateDefinition(GameDefinition definition)
	{
		var manifest = definition.Manifest;
		if (manifest.Players.Min != Seats || manifest.Players.Max != Seats)
		{
			throw new InvalidOperationException("chess is played by exactly 2 players (players.min and players.max must be 2).");
		}

		foreach (var rule in manifest.HouseRules)
		{
			if (!HouseRuleCatalog.IsKnownChess(rule.Id))
			{
				throw new InvalidOperationException($"chess rule '{rule.Id}' is not a known chess rule code.");
			}
		}

		var rules = manifest.ChessRules ?? new ChessRulesConfig();
		if (!HouseRuleCatalog.ChessClockChoices.Contains(rules.Clock))
		{
			throw new InvalidOperationException(
				$"chessRules.clock must be one of {string.Join(", ", HouseRuleCatalog.ChessClockChoices)}.");
		}

		if (rules.ClockMinutes is < ChessClock.MinMinutes or > ChessClock.MaxMinutes)
		{
			throw new InvalidOperationException(
				$"chessRules.clockMinutes must be between {ChessClock.MinMinutes} and {ChessClock.MaxMinutes}.");
		}

		if (rules.ClockIncrement is < 0 or > ChessClock.MaxIncrementSeconds)
		{
			throw new InvalidOperationException(
				$"chessRules.clockIncrement must be between 0 and {ChessClock.MaxIncrementSeconds}.");
		}

		if (!HouseRuleCatalog.ChessWhiteChoices.Contains(rules.White))
		{
			throw new InvalidOperationException(
				$"chessRules.white must be one of {string.Join(", ", HouseRuleCatalog.ChessWhiteChoices)}.");
		}
	}

	public FamilyGame CreateGame(FamilyStartContext start)
	{
		if (start.Players.Count != Seats)
		{
			throw new InvalidOperationException("a chess match needs exactly 2 players.");
		}

		var manifest = start.Definition.Manifest;
		var rules = manifest.ChessRules ?? new ChessRulesConfig();
		foreach (var (id, value) in start.RuleValues ?? new())
		{
			rules = HouseRuleCatalog.ApplyChess(rules, id, value);
		}

		// The table arrives already shuffled, so "random" simply keeps its order.
		var hostIndex = start.Players.FindIndex(player => player.Id == start.HostId);
		var whiteIndex = rules.White switch
		{
			"host" when hostIndex >= 0 => hostIndex,
			"guest" when hostIndex >= 0 => 1 - hostIndex,
			_ => 0,
		};
		var seated = new[] { start.Players[whiteIndex], start.Players[1 - whiteIndex] };
		var chess = ChessRulebook.CreateInitialState(seated[0].Id, seated[1].Id);
		chess.Clock = ChessClock.Create(rules);

		var state = new GameState
		{
			GameType = GameType,
			Chess = chess,
			ChessRules = rules,
			Players = seated.Select((player, index) => new Player
			{
				Id = player.Id,
				Name = player.Name,
				Token = index == 0 ? WhiteToken : BlackToken,
				IsBot = player.IsBot,
				BotElo = player.BotElo,
				Position = 0,
				Money = 0,
				Color = EnginePalette.ColorFor(index),
			}).ToList(),
			CurrentTurn = ChessRulebook.PlayerToMove(chess),
			BoardName = manifest.Name is { Count: > 0 } ? new Dictionary<string, string>(manifest.Name) : null,
			CenterBrand = manifest.CenterBrand,
			Currency = manifest.Currency,
			Terminology = manifest.Terminology,
		};

		return new FamilyGame { State = state, Runtime = new ChessRuntime(rules) };
	}

	public bool PlayersChooseTokens => false;

	/// <summary>The colour of the running match, or else the one the table's rule already settles.</summary>
	public string SeatToken(ITableSeating table, string? playerId)
	{
		if (table.MatchRunning)
		{
			// The match seated White first and gave each player their side as their token.
			return table.MatchTokenOf(playerId) == WhiteToken ? WhiteToken : BlackToken;
		}

		var isHost = playerId == table.HostId;
		return ChosenWhite(table.RuleValues) switch
		{
			"host" => isHost ? WhiteToken : BlackToken,
			"guest" => isHost ? BlackToken : WhiteToken,
			_ => UndecidedToken,
		};
	}

	/// <summary>A package may settle who plays White without offering the choice, and the table has
	/// to know it to tell each seat its colour.</summary>
	public Dictionary<string, JsonElement> TableRuleValues(GameDefinition definition, Dictionary<string, JsonElement>? chosen)
	{
		var values = chosen is null ? new Dictionary<string, JsonElement>() : new Dictionary<string, JsonElement>(chosen);
		if (ChosenWhite(values) is null)
		{
			values[WhiteRule] = JsonSerializer.SerializeToElement(
				(definition.Manifest.ChessRules ?? new ChessRulesConfig()).White);
		}

		return values;
	}

	/// <summary>The value of the rule, or null when it is missing or not one the engine knows.</summary>
	private static string? ChosenWhite(Dictionary<string, JsonElement>? values)
		=> values?.GetValueOrDefault(WhiteRule) is { ValueKind: JsonValueKind.String } value
			&& value.GetString() is { } white && HouseRuleCatalog.ChessWhiteChoices.Contains(white)
				? white
				: null;

	public IFamilyRuntime? CreateRuntime(GameDefinition definition)
		=> new ChessRuntime(definition.Manifest.ChessRules ?? new ChessRulesConfig());

	public IFamilyRuntime? RuntimeFromState(GameState state)
		=> new ChessRuntime(state.ChessRules ?? new ChessRulesConfig());

	public bool SnapshotCarriesRules => true;

	/// <summary>There are no dice. Returning null would fall through to the property roll.</summary>
	public Task<ServerResponse>? ProcessRoll(Func<int> rollSingleDie, Player player, GameContext context)
		=> Task.FromResult<ServerResponse>(new ErrorResponse
		{
			Message = "This family has no dice",
			Code = "NO_DICE_IN_FAMILY",
		});

	/// <summary>What the player on turn has left. The countdown is told in whole seconds, so it begins
	/// earlier by whatever is missing to complete the last one: the deadline stays exact.</summary>
	public RoundClock? RoundClock(GameState state)
	{
		if (state.Chess is not { Outcome: null, Clock: { RunningSince: { } since } clock } chess)
		{
			return null;
		}

		var left = ChessRulebook.Position(chess).WhiteToMove ? clock.WhiteMs : clock.BlackMs;
		var seconds = (int)Math.Ceiling(left / 1000d);
		return new RoundClock(since.AddMilliseconds(left - seconds * 1000), seconds);
	}

	public GameCommand? ExpireRoundCommand(GameState state)
		=> state.Chess is { Outcome: null, Clock.RunningSince: not null } chess
			? new ChessExpireClockCommand { PlayerId = ChessRulebook.PlayerToMove(chess) }
			: null;

	public void OnRestored(GameState state)
	{
		if (state.Chess is { } chess)
		{
			ChessClock.Resume(chess, DateTime.UtcNow);
		}
	}

	/// <summary>With two players, leaving the match IS resigning it.</summary>
	public string LeaveAnnouncementKey => "game.chess_resigned";
}
