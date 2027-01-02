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
			if (gameService.GameState is not { } matchState)
			{
				throw new InvalidOperationException("The match did not start");
			}

			matchState.PackageToken = packageToken; // released with the table; the client's sound pack id
			matchState.VoiceChatEnabled = game.VoiceChatEnabled;

			// What the match is played with is stored ONCE, here, and before anything else: before
			// the match goes live (a bot's first move queues a write of its state) and before the
			// document says a match is running. Every later write carries the state alone, so a
			// document whose content is not there could never be picked up again. If this write
			// fails the match does not start; if the start does not go through after it, the item
			// is removed again.
			// Under the document's own id, never the caller's spelling of it: content stored under
			// another id would be another item, which no restore would ever look for.
			await _registry.SaveMatchContentAsync(game.GameId, matchState);

			// Decided AGAIN, on the document as it is stored now and under the table's gate. The
			// copy the match was dealt from is several awaits old (the package, the deal, the
			// content): a seat that left or sat down meanwhile, a sceptre that passed, a team or a
			// rule that changed would leave a document whose seats are not the players of its own
			// match. Then nothing is written and the host presses Start again, on the table as it
			// is. Otherwise only what starting a match changes is written: saving the old copy
			// whole would undo a seat reclaimed or a chat line sent meanwhile. The copy kept
			// cached is what every snapshot of this match is written on top of.
			string? refusal = null;
			GameDocument? savedGame;
			try
			{
				savedGame = await _registry.MutateDocumentAsync(game.GameId, current =>
				{
					refusal = StartRefusal(game, current);
					if (refusal is not null)
					{
						return null;
					}

					// Live from the same step that says so in the store, and never before it:
					// a match registered for a start that is then refused would have to be
					// stopped again, and stopping a match speaks to the table and writes its state.
					_registry.RegisterService(game.GameId, gameService);
					return current with
					{
						Status = GameStatus.Active,
						GameState = matchState.ForStorage(),
						// Repairs a table created before the family was recorded, and keeps it truthful if
						// the board ever changes between matches.
						GameType = definition.Manifest.GameType,
						// The previous match's result stops being the news the moment there is a game to look
						// at instead. Kept only while the table is at rest.
						LastMatch = null,
						// Nor is a match that was lost: whoever never opened the table to be told about it
						// finds a game there now.
						InterruptedMatch = null,
						// Persist the EFFECTIVE settings (house-rule values applied) so the stored document is
						// truthful and any later reader (including restore) sees the real in-effect rules.
						Settings = settings
					};
				}, keepCached: true);
			}
			catch
			{
				// The store refused the write: no document says a match is running.
				await _registry.DiscardUnstartedMatchAsync(game.GameId, gameService);
				throw;
			}

			if (savedGame is null || refusal is not null)
			{
				// Either the table was deleted while its match was being dealt (nothing is written
				// back, which would bring it back) or it is no longer the table the match was
				// dealt from. What this start made goes here and now, by this start's own hand:
				// the deletion that took the table may still be running, and it looked for a live
				// match and for content before this start had made either.
				await _registry.DiscardUnstartedMatchAsync(game.GameId, gameService);
				await Clients.Caller.SendAsync("Error", savedGame is null ? "GAME_NOT_FOUND" : refusal);
				return;
			}

			// Bot seats (if any) come alive: the driver observes from OUTSIDE the engine — and its
			// moves end a match exactly like a human's, so it retires the table the same way.
			_botDriver?.Attach(game.GameId, gameService,
				() => _registry.CleanupIfGameOverAsync(game.GameId, gameService));

			// The GROUP only, never also the caller: every route into a table joins this group
			// (create, join, re-authenticate), so the host who pressed Start is already in it.
			// The extra caller send was reaching them a second time, and the client announces
			// what it receives — so the host, and only the host, heard "the game has started"
			// twice, merged into one line by the announcer's write-coalescing.
			await Clients.Group($"lobby_{game.GameId}")
				.SendAsync("GameStarted", new StartGameResponse
				{
					GameId = game.GameId,
					Game = savedGame.Sanitized()
				});

			// What the match is played with goes first, so the state that follows can be read. Then
			// the same hidden-information contract as every state update: the registry broadcasts
			// for open families and projects per player for hiding ones.
			await _registry.SendMatchContentAsync(request.GameId, matchState);
			await _registry.SendStateToClientsAsync(request.GameId, matchState);

			_logger?.LogInformation("Game started via SignalR: {GameId} with board {Board} ({SquareCount} squares)", request.GameId, game.Board, matchState.Squares.Count);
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

	/// <summary>
	/// Why a match dealt from <paramref name="dealtFrom"/> may not be started at the table as it
	/// is stored now, as the error its host is answered with; null when it still is that table.
	/// Every one of them is answered by pressing Start again, on the table as it has become.
	/// </summary>
	internal static string? StartRefusal(GameDocument dealtFrom, GameDocument current)
	{
		if (current.Status != GameStatus.WaitingForPlayers)
		{
			return "GAME_ALREADY_STARTED";
		}

		if (current.HostId != dealtFrom.HostId)
		{
			return "HOST_ONLY";
		}

		return TableAsDealt(current) == TableAsDealt(dealtFrom) ? null : "TABLE_CHANGED";
	}

	/// <summary>Everything about a table that a match is dealt from, as one value to compare: who
	/// sits where and in which team, in arrival order, and what is played under which rules.
	/// What a start does not read (secrets, codes, accounts, the chat, the notice) is left out,
	/// so a seat reclaimed or a line said while the match was being dealt does not refuse it.</summary>
	private static string TableAsDealt(GameDocument table) => System.Text.Json.JsonSerializer.Serialize(new
	{
		table.PackageToken,
		table.Language,
		table.MaxPlayers,
		table.RaceTeams,
		table.TeamCount,
		table.RuleValues,
		table.Settings,
		Seats = table.Players.Select(seat => new { seat.Id, seat.Name, seat.Token, seat.SeatId, seat.IsBot, seat.BotElo, seat.TeamIndex }),
	});
}
