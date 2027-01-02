using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using Microsoft.AspNetCore.SignalR;
namespace CorroServer.Hubs;

/// <summary>
/// Starting a match at a table.
/// </summary>
public partial class GameHub
{
	/// <summary>
	/// Start a game via SignalR
	/// </summary>
	public async Task StartGameLobby(StartGameRequest request)
	{
		var starting = false;
		try
		{
			if (!await CallerIsHostAsync(request.GameId, request.HostId))
			{
				return;
			}

			// One start at a time. Two presses arriving together both found the table waiting and
			// each built a whole match for it: one of them was then overwritten, and its game
			// service and bot driver stayed behind with nothing pointing at them.
			starting = _registry.TryBeginStart(request.GameId);
			if (!starting)
			{
				await Clients.Caller.SendAsync("Error", "GAME_ALREADY_STARTED");
				return;
			}

			var game = await _gameRepository.LoadGameAsync(request.GameId);
			if (game == null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}

			if (game.HostId != request.HostId)
			{
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}

			if (game.Status != GameStatus.WaitingForPlayers)
			{
				await Clients.Caller.SendAsync("Error", "GAME_ALREADY_STARTED");
				return;
			}

			var gameService = _gameServiceFactory.Create();
			gameService.ConfigureSettings(game.Settings);
			var players = game.Players.Select(p => new Player
			{
				Id = p.Id,
				Name = p.Name,
				Token = p.Token,
				SeatId = p.SeatId,
				IsBot = p.IsBot,
				BotElo = p.BotElo,
				Position = 0,
				Money = game.Settings.StartingMoney
			}).ToList();
			// Randomize the turn order so the starting player isn't always whoever joined first
			// (bug #2). Goes through IRandomSource so the E2E environment's scripted source
			// (identity shuffle) keeps the join order and the whole game stays deterministic.
			players = _random.Shuffle(players).ToList();

			// Every game is a package game now: initialize from its .corro definition. The package
			// is normally still staged from create; if a restart dropped the in-memory staging,
			// re-stage it (shipped board by id / uploaded board from blob). No package -> can't start.
			var packageToken = game.PackageToken;
			var definition = packageToken is null
				? null
				: _packageStore.GetDefinition(packageToken) ?? await _packageRestorer.ReStageAsync(game);
			if (definition is null)
			{
				await Clients.Caller.SendAsync("Error", "PACKAGE_NOT_AVAILABLE");
				return;
			}

			// A board may require more than two players (e.g. a team board); the lobby caps the
			// maximum, but the minimum can only be checked when the host actually starts.
			if (game.Players.Count < definition.Manifest.Players.Min)
			{
				await Clients.Caller.SendAsync("Error", "MIN_PLAYERS");
				return;
			}

			// Classic pairs are two teams of two on opposite seats: exactly four players.
			if (game.RaceTeams && game.Players.Count != 4)
			{
				await Clients.Caller.SendAsync("Error", "TEAMS_NEED_4");
				return;
			}

			// Team mode: the table must be FULL and everyone placed in a team by the
			// host (equal sizes hold by construction: the count divides the exact player count).
			List<List<string>>? arrangedTeams = null;
			if (game.TeamCount is { } teamCount && teamCount >= 2)
			{
				var teamSize = game.MaxPlayers / teamCount;
				arrangedTeams = Enumerable.Range(0, teamCount)
					.Select(t => game.Players.Where(p => p.TeamIndex == t).Select(p => p.Id).ToList())
					.ToList();
				if (game.Players.Count != game.MaxPlayers || arrangedTeams.Any(t => t.Count != teamSize))
				{
					await Clients.Caller.SendAsync("Error", "TEAMS_INCOMPLETE");
					return;
				}
			}
			// A team-only family must reach the table fully seated into exactly its team count —
			// the lobby refused any other shape at creation, but a game restored from an older
			// document (or one whose teams were never filled) is caught here. Under the house rule
			// that waives its teams (forbidden, everyone for themselves) there is nothing to check.
			if (GameFamilies.For(definition.Manifest.GameType).RequiredTeamsUnder(game.RuleValues) is { } requiredTeams
				&& (game.TeamCount != requiredTeams || arrangedTeams?.Count != requiredTeams))
			{
				await Clients.Caller.SendAsync("Error", "TEAMS_INCOMPLETE");
				return;
			}

			// The effective settings: the host's chosen house-rule values (RuleValues) applied over the
			// package defaults, or the settings sent with the request. Computed the SAME way on restore.
			var settings = GameDefinitionAdapter.EffectiveSettings(game, definition);

			await gameService.InitializeFromDefinitionAsync(players, definition, lang: game.Language, settings: settings,
				raceTeams: game.RaceTeams,
				// Families whose rules live outside GameSettings (journey) apply these themselves.
				ruleValues: game.RuleValues,
				teams: arrangedTeams,
				// What this table has already been dealt from this deck, so a group playing several
				// matches in a row is dealt what it has not seen before it meets a repeat.
				alreadyDealt: game.DealtFrom(definition.Manifest.GameType, game.Language),
				hostId: game.HostId);
			if (gameService.GameState is { } packageState)
			{
				packageState.PackageToken = packageToken; // released with the table; the client's sound pack id
				packageState.VoiceChatEnabled = game.VoiceChatEnabled;
			}

			_registry.RegisterService(request.GameId, gameService);
			// Bot seats (if any) come alive: the driver observes from OUTSIDE the engine — and its
			// moves end a match exactly like a human's, so it retires the table the same way.
			_botDriver?.Attach(request.GameId, gameService,
				() => _registry.CleanupIfGameOverAsync(request.GameId, gameService));

			var updatedGame = game with
			{
				Status = GameStatus.Active,
				GameState = gameService.GameState,
				// Repairs a table created before the family was recorded, and keeps it truthful if
				// the board ever changes between matches.
				GameType = definition.Manifest.GameType,
				// The previous match's result stops being the news the moment there is a game to look
				// at instead. Kept only while the table is at rest.
				LastMatch = null,
				// Persist the EFFECTIVE settings (house-rule values applied) so the stored document is
				// truthful and any later reader (including restore) sees the real in-effect rules.
				Settings = settings
			};

			var savedGame = await _registry.SaveDocumentAsync(updatedGame);
			// Seed the persistence cache so per-command writes reuse this document instead
			// of re-reading it from Cosmos every turn.
			_registry.CacheDocument(request.GameId, savedGame);

			// The GROUP only, never also the caller: every route into a table joins this group
			// (create, join, re-authenticate), so the host who pressed Start is already in it.
			// The extra caller send was reaching them a second time, and the client announces
			// what it receives — so the host, and only the host, heard "the game has started"
			// twice, merged into one line by the announcer's write-coalescing.
			await Clients.Group($"lobby_{game.GameId}")
				.SendAsync("GameStarted", new StartGameResponse
				{
					GameId = game.GameId,
					Game = updatedGame.Sanitized()
				});

			// What the match is played with goes first, so the state that follows can be read. Then
			// the same hidden-information contract as every state update: the registry broadcasts
			// for open families and projects per player for hiding ones.
			if (gameService.GameState is { } startedState)
			{
				await _registry.SendMatchContentAsync(request.GameId, startedState);
				await _registry.SendStateToClientsAsync(request.GameId, startedState);
			}

			_logger?.LogInformation("Game started via SignalR: {GameId} with board {Board} ({SquareCount} squares)", request.GameId, game.Board, gameService.GameState?.Squares?.Count ?? 0);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in StartGameLobby");
			await Clients.Caller.SendAsync("Error", "GAME_START_ERROR");
		}
		finally
		{
			if (starting)
			{
				_registry.EndStart(request.GameId);
			}
		}
	}

	// ============================================
	// SAVED GAMES ("your games" list)
	// ============================================
}
