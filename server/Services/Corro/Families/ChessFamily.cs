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
/// are fixed, so a package supplies names, tokens, sounds and help, and no board file.
/// </summary>
public sealed class ChessFamily : IGameFamily
{
	private const int Seats = 2;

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

		if (manifest.Tokens.Count < Seats)
		{
			throw new InvalidOperationException("chess needs at least 2 tokens, one per player.");
		}

		foreach (var rule in manifest.HouseRules)
		{
			if (!HouseRuleCatalog.IsKnownChess(rule.Id))
			{
				throw new InvalidOperationException($"chess rule '{rule.Id}' is not a known chess rule code.");
			}
		}

		var white = (manifest.ChessRules ?? new ChessRulesConfig()).White;
		if (!HouseRuleCatalog.ChessWhiteChoices.Contains(white))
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

		var state = new GameState
		{
			GameType = GameType,
			Chess = chess,
			ChessRules = rules,
			Players = seated.Select((player, index) => new Player
			{
				Id = player.Id,
				Name = player.Name,
				Token = player.Token,
				IsBot = player.IsBot,
				BotElo = player.BotElo,
				Position = 0,
				Money = 0,
				Color = EnginePalette.ColorFor(index),
			}).ToList(),
			CurrentTurn = ChessRulebook.PlayerToMove(chess),
			BoardName = manifest.Name is { Count: > 0 } ? new Dictionary<string, string>(manifest.Name) : null,
			CenterBrand = manifest.CenterBrand,
			Tokens = manifest.Tokens,
			Currency = manifest.Currency,
			Terminology = manifest.Terminology,
		};

		return new FamilyGame { State = state, Runtime = new ChessRuntime(rules) };
	}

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

	/// <summary>With two players, leaving the match IS resigning it.</summary>
	public string LeaveAnnouncementKey => "game.chess_resigned";
}
