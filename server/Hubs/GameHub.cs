using System.Collections.Concurrent;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Voice;
using Microsoft.AspNetCore.SignalR;

namespace CorroServer.Hubs;

/// <summary>
/// Main GameHub partial class containing core functionality.
/// Split into partial classes for maintainability:
/// - GameHub.cs (this file): Core, constructor, connection management
/// - GameHub.Events.cs: Event subscription logic
/// - GameHub.Commands.cs: Game command methods
/// - GameHub.Lobby.cs: Creating a table and what its host changes before a match
/// - GameHub.Joining.cs: Taking a seat and coming back to one
/// - GameHub.Seating.cs: Bots and teams
/// - GameHub.Start.cs: Starting a match
/// - GameHub.SavedTables.cs: The tables a player can come back to
/// - GameHub.Leaving.cs: Leaving a table and closing one
/// </summary>
public partial class GameHub : Hub
{
	// ============================================
	// INSTANCE FIELDS (injected dependencies)
	// ============================================
	// Live process-wide state (games, connections, persisters) now lives in the injected
	// GameSessionRegistry singleton instead of static Hub fields.

	private readonly IGameRepository _gameRepository;
	private readonly IGameServiceFactory _gameServiceFactory;
	private readonly IAuctionTimerService _auctionTimerService;
	private readonly CorroServer.Services.Corro.CorroPackageStore _packageStore;
	private readonly CorroServer.Services.Corro.PackageRestorer _packageRestorer;
	private readonly GameSessionRegistry _registry;
	private readonly ILogger<GameHub>? _logger;
	private readonly Services.Rules.IRandomSource _random;
	private readonly PresenceRegistry? _presence;
	private readonly Services.Accounts.IUserRepository? _users;
	private readonly Services.Accounts.FriendshipService? _friendships;
	private readonly Services.Bots.BotDriver? _botDriver;
	private readonly ILiveKitVoiceService? _voiceService;

	/// <summary>
	/// The account behind this connection, or null — which is the normal case, and a fully
	/// supported one: playing never requires signing in.
	///
	/// Read from the connection's OWN principal, which the session cookie established during the
	/// SignalR handshake. Deliberately not a parameter on any hub method: a client that could name
	/// its account could name somebody else's, and every seat this stamps would become a claim
	/// anybody could make.
	///
	/// A connection keeps the principal it was opened with, so a session ended since — signed
	/// out, unlinked, merged, erased — is asked about here rather than trusted.
	/// </summary>
	private string? SignedInUserId()
		=> _sessions is null
			? Services.Accounts.SessionPrincipal.UserId(Context.User)
			: _sessions.ActiveUserId(Context.User);

	/// <summary>
	/// The caller has proved a seat at a table: record it, and take the connection out of the
	/// groups of any OTHER table it sat at before. Every way of taking a seat goes through here.
	/// </summary>
	private async Task SeatCallerAtAsync(string gameId, string playerId)
	{
		if (_registry.SeatConnectionAt(Context.ConnectionId, gameId, playerId) is { } previous)
		{
			await Groups.RemoveFromGroupAsync(Context.ConnectionId, previous);
			await Groups.RemoveFromGroupAsync(Context.ConnectionId, $"lobby_{previous}");
		}
	}

	/// <summary>
	/// The name the caller sits under (see <see cref="Services.Accounts.SeatName"/>): their
	/// username when their account has one, otherwise the name they typed. Null when that name
	/// was refused — the caller has then already been told why, and the seat is not taken.
	/// </summary>
	private async Task<string?> SeatNameOfCallerAsync(string? requested)
	{
		var seat = await Services.Accounts.SeatName.ResolveAsync(
			_users, SignedInUserId(), requested, DateTime.UtcNow);
		if (seat.Outcome == Services.Accounts.SeatName.Outcome.Ok)
		{
			return seat.Name;
		}

		await Clients.Caller.SendAsync("Error",
			seat.Outcome == Services.Accounts.SeatName.Outcome.Taken
				? "PLAYER_NAME_TAKEN"
				: "INVALID_PLAYER_NAME");
		return null;
	}

	private readonly Services.Accounts.AccountSessions? _sessions;

	public GameHub(
		IGameRepository gameRepository,
		IGameServiceFactory gameServiceFactory,
		IAuctionTimerService auctionTimerService,
		CorroServer.Services.Corro.CorroPackageStore packageStore,
		CorroServer.Services.Corro.PackageRestorer packageRestorer,
		GameSessionRegistry registry,
		ILogger<GameHub> logger,
		// The hub's own randomness (today: the turn-order shuffle). Same source the rulebook
		// uses, so the E2E environment's ScriptedRandomSource (identity shuffle → join order)
		// makes the whole game deterministic. Optional so tests keep their slim constructions.
		Services.Rules.IRandomSource? randomSource = null,
		// Drives bot seats from outside the engine. Optional for the same slim-tests reason.
		Services.Bots.BotDriver? botDriver = null,
		// Optional for slim Hub tests; the running app always registers the singleton.
		ILiveKitVoiceService? voiceService = null,
		// Who is here, by account. Optional for the same slim-tests reason.
		PresenceRegistry? presence = null,
		// Read once per seat taken, to sit an account under its username and keep everybody else
		// off it. Optional for the same slim-tests reason.
		Services.Accounts.IUserRepository? users = null,
		// Whether two people are friends, which is what a message policy of "only friends" means.
		// Optional for the same slim-tests reason.
		Services.Accounts.FriendshipService? friendships = null,
		// Which sessions have been ended since a connection was opened. Optional for the same
		// slim-tests reason.
		Services.Accounts.AccountSessions? sessions = null)
	{
		_sessions = sessions;
		_gameRepository = gameRepository;
		_gameServiceFactory = gameServiceFactory;
		_auctionTimerService = auctionTimerService;
		_packageStore = packageStore;
		_packageRestorer = packageRestorer;
		_registry = registry;
		_logger = logger;
		_random = randomSource ?? new Services.Rules.SystemRandomSource();
		_botDriver = botDriver;
		_voiceService = voiceService;
		_presence = presence;
		_users = users;
		_friendships = friendships;
	}

	// ============================================
	// CONNECTION LIFECYCLE
	// ============================================

	/// <summary>
	/// "I am about to be replaced": the page announces its own navigation to another page of the
	/// SAME game (the waiting room handing over to the board) so the disconnection that follows is
	/// not mistaken for the player leaving. Scoped to this connection, so it can only ever silence
	/// the caller's own handover.
	/// </summary>
	public Task DeclareHandoff()
	{
		if (IsConnectionAuthenticated(out _, out _))
		{
			_registry.DeclareHandoff(Context.ConnectionId);
		}
		return Task.CompletedTask;
	}

	/// <summary>
	/// A connection arrives. The only thing recorded here is PRESENCE, and only for somebody with a
	/// session: being here is about the account, not about any seat, so it starts the moment the
	/// page connects rather than when they sit down at a table.
	/// </summary>
	public override async Task OnConnectedAsync()
	{
		var arrived = false;
		string? arrivingUserId = null;
		if (SignedInUserId() is { Length: > 0 } userId)
		{
			// A second tab is not an arrival. Only the connection that brought somebody INTO the
			// room is worth telling anybody about.
			arrived = !(_presence?.IsOnline(userId) ?? false);
			arrivingUserId = userId;
			_presence?.Add(userId, Context.ConnectionId);
		}

		await base.OnConnectedAsync();

		// AFTER the handshake, never inside it. Telling the room costs a lookup per person who
		// could see the arrival, so doing it before base.OnConnectedAsync made every new connection
		// wait on work proportional to how many were already there — which is exactly backwards,
		// and showed up as a busy server refusing to finish anything.
		if (arrived && arrivingUserId is not null)
		{
			await AnnouncePresenceAsync(arrivingUserId, arriving: true);
		}
	}

	public override async Task OnDisconnectedAsync(Exception? exception)
	{
		// Announced navigations (waiting room → board) are a handover, not a departure. Read once
		// here so the record is cleared for every connection, announced or not.
		var handedOver = _registry.TryConsumeHandoff(Context.ConnectionId);
		string? departedUserId = null;

		// Presence drops this connection; the person only leaves the list with their last one, so
		// a second tab — or a navigation from the table to the board — never blinks them out.
		// Asked of the principal itself, not of SignedInUserId(): somebody who signed out and then
		// closed the page was counted in under that account, and has to be counted out under it
		// or they stay in the list for good.
		if (Services.Accounts.SessionPrincipal.UserId(Context.User) is { Length: > 0 } presentUserId)
		{
			_presence?.Remove(presentUserId, Context.ConnectionId);
			// And closing one tab is not leaving: only the last connection going means they are gone.
			if (_presence?.IsOnline(presentUserId) == false)
			{
				departedUserId = presentUserId;
			}
		}

		// Clean up game mapping
		var hadGame = _registry.TryRemoveGameConnection(Context.ConnectionId, out var gameId);
		if (hadGame)
		{
			await Groups.RemoveFromGroupAsync(Context.ConnectionId, gameId);
		}

		// Clean up authenticated connection
		if (_registry.TryRemoveAuthConnection(Context.ConnectionId, out var playerId))
		{
			_logger?.LogInformation("Player {PlayerId} disconnected and removed from authenticated connections", playerId);

			// Mark the player as away in the live game so the others see it in the panel and
			// hear the announcement. JoinGameWithAuth flips it back on rejoin.
			//
			// But ONLY when no live connection remains: a transport reconnect often re-auths the
			// NEW connection (JoinGameWithAuth → connected=true, a no-op since the flag is still
			// true) BEFORE this fires for the dead OLD one. Marking away unconditionally then
			// leaves the just-rejoined player stuck "disconnected" forever (their turn even reads
			// "X's turn. Disconnected"). TryRemoveAuthConnection above already dropped THIS
			// connection, so a remaining count of 0 means they are truly gone. Also supports
			// multiple tabs correctly.
			//
			// A declared handover is exempt: the player is mid-navigation inside this same game, so
			// marking them away would announce a departure and then a reconnection they never made.
			// The cost of trusting it is bounded — a page that declares a handover and then never
			// arrives (the tab is closed mid-navigation) leaves them listed as present until they
			// truly connect again, which is a far rarer and quieter failure than the false pair.
			if (!handedOver && hadGame && _registry.TryGetService(gameId, out var gameService)
				&& _registry.ConnectionsForPlayer(playerId, gameId).Count == 0)
			{
				await gameService.SetPlayerConnectedAsync(playerId, false);
			}
		}

		// Clean up lobby
		if (_registry.TryRemoveLobbyConnection(Context.ConnectionId, out var lobbyGameId))
		{
			await Groups.RemoveFromGroupAsync(Context.ConnectionId, $"lobby_{lobbyGameId}");
			await Clients.Group($"lobby_{lobbyGameId}").SendAsync("PlayerLeft", Context.ConnectionId);
		}

		await base.OnDisconnectedAsync(exception);

		// Same reasoning as the arrival: told after, so a departure never holds up the teardown of
		// a connection that has already gone.
		if (departedUserId is not null)
		{
			await AnnouncePresenceAsync(departedUserId, arriving: false);
		}
	}

	// ============================================
	// AUTHENTICATION HELPERS
	// ============================================

	/// <summary>
	/// Validates that the current connection is authenticated
	/// </summary>
	private bool IsConnectionAuthenticated(out string? playerId, out string? gameId)
		=> _registry.IsAuthenticated(Context.ConnectionId, out playerId, out gameId);

	/// <summary>
	/// Whether the caller is the host of this table — decided by the CONNECTION, which proved its
	/// seat with the seat's secret, and never by the host id in the request. That id is public
	/// (every player at the table is sent it), so a method that only compared it let anybody who
	/// knew a table's id start it, fill it with bots or reshuffle its teams. Tells the caller
	/// <c>HOST_ONLY</c> when it is not.
	/// </summary>
	private async Task<bool> CallerIsHostAsync(string? gameId, string? hostId)
	{
		if (IsConnectionAuthenticated(out var callerId, out var callerGameId)
			&& callerId is { Length: > 0 }
			&& callerId == hostId
			&& callerGameId == gameId)
		{
			return true;
		}

		await Clients.Caller.SendAsync("Error", "HOST_ONLY");
		return false;
	}

	// ============================================
	// GAME CONNECTION METHODS
	// ============================================

	public async Task JoinGameWithAuth(string gameId, string playerId, string playerSecretId)
	{
		try
		{
			var game = await _gameRepository.LoadGameAsync(gameId);
			if (game == null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}

			// The table's own id from here on, never the caller's spelling of it (the store finds
			// a table by "game-<id>" as well): the connection, the groups, the live match, the
			// cached document and every exclusion below are kept per table (LobbyInput.TableId).
			gameId = game.GameId;

			var player = game.Players.FirstOrDefault(p => p.Id == playerId);
			if (player == null)
			{
				await Clients.Caller.SendAsync("Error", "PLAYER_NOT_FOUND");
				return;
			}

			// 🔐 CRITICAL: Verify playerSecretId matches
			if (player.PlayerSecretId != playerSecretId)
			{
				await Clients.Caller.SendAsync("Error", "INVALID_CREDENTIALS");
				_logger?.LogWarning("SECURITY: Authentication failed for player {PlayerId} in game {GameId}", playerId, gameId);
				return;
			}

			// ✅ Authentication successful
			await SeatCallerAtAsync(gameId, playerId);

			// Every authenticated (re)join mints the caller's RE-ENTRY code if it is missing —
			// the account-less recovery key (see ClaimSeatByRejoinCode). Games created before
			// the feature get one on first contact. Whether it is SHOWN is a separate question,
			// answered by RejoinCodeToShow: it is always stored, so signing out gets it back.
			if (string.IsNullOrEmpty(player.RejoinCode))
			{
				// Read again under the table's gate, never written from the copy loaded above: two
				// seats arriving together each held a copy, and the second to write put back whatever
				// the first had changed meanwhile (a lost match just ended came back as running).
				var minted = await _registry.MutateDocumentAsync(gameId, document =>
					document.Players.Any(p => p.Id == playerId && string.IsNullOrEmpty(p.RejoinCode))
						? document with
						{
							Players = document.Players
								.Select(p => p.Id == playerId ? p with { RejoinCode = IdGenerator.RejoinCode() } : p)
								.ToList(),
						}
						: null);
				if (minted?.Players.FirstOrDefault(p => p.Id == playerId) is not { } seat)
				{
					await Clients.Caller.SendAsync("Error", minted is null ? "GAME_NOT_FOUND" : "PLAYER_NOT_FOUND");
					return;
				}

				game = minted;
				player = seat;
			}

			await Groups.AddToGroupAsync(Context.ConnectionId, gameId);

			_logger?.LogDebug("JoinGameWithAuth: gameId={GameId}, status={Status}, hasGameState={HasGameState}", gameId, game.Status, game.GameState != null);

			// If game is still in lobby, send lobby state
			if (game.Status == GameStatus.WaitingForPlayers)
			{
				await SeatCallerAtRestAsync(game, player);
				return;
			}

			// If no active GameService but game is Active, restore it
			if (!_registry.HasService(gameId) && game.Status == GameStatus.Active)
			{
				_logger?.LogInformation("Restoring GameService for active game {GameId}", gameId);
				var gameService = _gameServiceFactory.Create();
				gameService.ConfigureSettings(game.Settings);

				// A store that does not answer throws from here and the caller is told to try again
				// (GAME_AUTH_ERROR): the match may well be intact. Null is the other thing: what is
				// stored can never be played on again, and the registry has logged why.
				var restoredState = await _registry.RestoreStoredMatchAsync(game);
				var restored = false;
				if (restoredState is not null)
				{
					try
					{
						// The stored state and the content stored beside it when the match started, put
						// back together, so play resumes exactly where it left off (positions, money,
						// ownership, hands, current turn…) on the very board and cards it was started with.
						await gameService.RestoreGameAsync(restoredState);
						restored = true;
					}
					catch (Exception ex)
					{
						// Nothing but memory is touched in there: a state it refuses today it refuses
						// for ever.
						_logger?.LogError(ex, "The stored match of game {GameId} cannot be loaded", gameId);
					}
				}

				if (!restored)
				{
					// A match nobody can play on is over. Nothing is made up in its place (a fresh
					// board would silently reset everyone's progress, and other content would deal
					// cards nobody holds): the table goes back to rest with everyone still seated,
					// and each of them is told once (GameDocument.InterruptedMatch).
					(gameService as IDisposable)?.Dispose();
					var rested = await _registry.AbandonStoredMatchAsync(gameId, game.GameState?.ContentId);
					if (rested is null)
					{
						await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
						return;
					}

					game = rested;
					if (game.Status == GameStatus.WaitingForPlayers)
					{
						await SeatCallerAtRestAsync(game, game.Players.FirstOrDefault(p => p.Id == playerId) ?? player);
						return;
					}
					// Otherwise somebody restored this match, or started the next one, while this
					// call was failing: the caller joins that one below.
				}
				else
				{
					// A package game's rent rules + sounds live in the package files, not in what is
					// stored: re-stage the package (shipped by id / uploaded from blob) under its
					// existing token so sounds re-register and rent rules are re-attached.
					var definition = await _packageRestorer.ReStageAsync(game);
					if (definition != null)
					{
						gameService.AttachPackageDefinition(definition);
					}

					// Re-apply the host's house-rule choices over the package defaults, exactly as
					// StartGame does — otherwise settings driven by RuleValues (e.g. the auction bid
					// timeout) revert to the default on every restart. Also repairs games started before
					// the effective settings were persisted, since RuleValues are stored on the document.
					gameService.ConfigureSettings(GameDefinitionAdapter.EffectiveSettings(game, definition));

					_registry.RegisterService(gameId, gameService);
					// Bot seats survive restarts like any player: re-attach their driver.
					_botDriver?.Attach(gameId, gameService,
						() => _registry.CleanupIfGameOverAsync(gameId, gameService));
					// Seed the persistence cache (the state still without the content, as stored) so
					// per-command writes reuse it instead of re-reading it from Cosmos every turn. With
					// the document as it is stored NOW, read under the table's gate, never the copy
					// loaded at the top: a seat reclaimed or a chat line sent while the match was
					// being restored would be written back out by the first snapshot.
					game = await _registry.MutateDocumentAsync(gameId, _ => null, keepCached: true) ?? game;
					_logger?.LogInformation("GameService restored for {GameId}", gameId);

					// If the game was frozen mid-auction, its per-second bid timer died with the
					// evicted in-memory game. Restart it so the countdown resumes; give it a fresh
					// bid window (the persisted phase-start may be minutes old while everyone was
					// away) so it doesn't expire the instant play resumes.
					var restoredAuction = gameService.GameState?.ActiveAuction;
					if (restoredAuction != null && restoredAuction.IsActive)
					{
						restoredAuction.CurrentPhaseStartedAt = DateTime.UtcNow;
						_auctionTimerService.StartTimers(gameId, gameService.Settings, restoredAuction);
						_logger?.LogInformation("Restarted auction timer for restored game {GameId}", gameId);
					}
				}
			}

			// Send current game state
			if (_registry.TryGetService(gameId, out var gs))
			{
				if (gs.GameState is { } liveState)
				{
					// The document is authoritative for this platform switch. Keeping the restored
					// snapshot in step also repairs games saved before voice chat existed.
					liveState.VoiceChatEnabled = game.VoiceChatEnabled;
				}
				// An authenticated rejoin means this player is back online: flip the flag and
				// announce it (no-op on the initial join, where the flag is already true).
				// Done BEFORE sending the state so the caller's own snapshot shows them connected.
				await gs.SetPlayerConnectedAsync(playerId, true);

				// The (re)joining player receives THEIR projection of the state — identity for
				// families without hidden information — without the match content: a client that
				// does not hold the content this state names asks for it (GetMatchContent).
				if (gs.GameState is { } authState)
				{
					await Clients.Caller.SendAsync("GameStateChanged",
						GameFamilies.For(authState.GameType).ProjectFor(authState, playerId).ForWire());
				}
			}

			// The chat history lives on the document (not in GameState, so state broadcasts
			// don't re-send it): hand the caller the conversation once per (re)join.
			if (game.ChatMessages.Count > 0)
			{
				await Clients.Caller.SendAsync("ChatHistory", game.ChatMessages);
			}

			await Clients.Caller.SendAsync("GameJoined", new { GameId = gameId, PlayerId = playerId, RejoinCode = RejoinCodeToShow(player) });
			_logger?.LogInformation("Player {PlayerId} successfully authenticated and joined game {GameId}", playerId, gameId);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in JoinGameWithAuth");
			await Clients.Caller.SendAsync("Error", "GAME_AUTH_ERROR");
		}
	}

	/// <summary>
	/// The answer to a proved seat at a table with no match running. They ARE in its waiting room,
	/// whichever page they are looking at, and putting them in that group is what makes the table
	/// live for them: the roster as people arrive, and the host's next match.
	/// </summary>
	private async Task SeatCallerAtRestAsync(GameDocument game, LobbyPlayer player)
	{
		_registry.MapLobbyConnection(Context.ConnectionId, game.GameId);
		await Groups.AddToGroupAsync(Context.ConnectionId, $"lobby_{game.GameId}");

		_logger?.LogDebug("Game {GameId} is at rest, sending LobbyState", game.GameId);
		// The whole sanitized table, exactly as LobbyUpdated sends it. It used to be a bespoke
		// roster payload, which meant every field the table view needed — the invite code, the
		// shared deck, the team count — had to be added to it one at a time while the very same
		// document was already being broadcast on the next change.
		await Clients.Caller.SendAsync("LobbyState", game.Sanitized());
		await Clients.Caller.SendAsync("GameJoined", new { GameId = game.GameId, PlayerId = player.Id, RejoinCode = RejoinCodeToShow(player) });
	}

	/// <summary>
	/// The re-entry code to hand this caller, or null when it would be noise.
	///
	/// The code answers exactly one question: how somebody gets back to their seat after losing
	/// the browser data that was holding it. An account answers the same question better — the
	/// seat is found by who you ARE (see GetMyTables), from a device that has never seen this
	/// table. Showing both would mean asking a player to note down a string that nothing will
	/// ever ask them for, which is worse than not offering it: it reads as something they must
	/// keep safe.
	///
	/// It is the CALLER's session that decides, not the seat's stored account: somebody who signs
	/// out still holds this seat through the browser, and at that moment the code is their only
	/// way back, so the next join hands it over again. Nothing is deleted for this — the code
	/// stays on the document, which is what makes signing out safe rather than a one-way door.
	/// </summary>
	private string? RejoinCodeToShow(LobbyPlayer player)
		=> RejoinCodeToShow(SignedInUserId(), player.UserId, player.RejoinCode);

	/// <summary>
	/// The same answer for a seat the caller is taking right now. Both sides of the rule are the
	/// caller because that is what a new seat IS: it is written with their account (or without one
	/// if they are anonymous), so it recovers the same way.
	/// </summary>
	private string? RejoinCodeForOwnNewSeat(string code)
		=> RejoinCodeToShow(SignedInUserId(), SignedInUserId(), code);

	/// <summary>The rule itself, free of the connection it is asked on behalf of.</summary>
	internal static string? RejoinCodeToShow(string? callerUserId, string? seatUserId, string? code)
		=> !string.IsNullOrEmpty(callerUserId) && seatUserId == callerUserId ? null : code;
}
