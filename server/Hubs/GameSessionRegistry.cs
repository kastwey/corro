using System.Collections.Concurrent;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Voice;
using Microsoft.AspNetCore.SignalR;

namespace CorroServer.Hubs;

/// <summary>
/// Owns the process-wide LIVE game state that used to live in <see cref="GameHub"/>'s static fields:
/// the in-memory game services, the connection↔game / connection↔player maps, and the per-game
/// persistence writers. A single injected singleton (not Hub statics), so dependencies flow through DI,
/// the state is unit-testable, and server-initiated pushes (auction timers, game events) reach clients
/// via the injected <see cref="IHubContext{GameHub}"/> instead of a captured static context.
///
/// The Hub is now a thin transport that delegates here; timer callbacks are wired once in the ctor.
/// </summary>
public sealed class GameSessionRegistry
{
	// ── Live, process-wide state ──────────────────────────────────────────────
	private readonly ConcurrentDictionary<string, IGameService> _gameServices = new();
	private readonly ConcurrentDictionary<string, string> _connectionGameMap = new();   // connectionId -> gameId
	private readonly ConcurrentDictionary<string, string> _lobbyConnections = new();     // connectionId -> gameId
	private readonly ConcurrentDictionary<string, string> _authenticatedConnections = new(); // connectionId -> playerId
																							 // Last known persisted document per game, so per-command writes reuse its non-state fields (invite
																							 // code, host, players, history…) without re-reading from Cosmos every command.
	private readonly ConcurrentDictionary<string, GameDocument> _persistedDocuments = new();
	// Per-game background persister: coalesces snapshots and writes them off the awaited command path.
	private readonly ConcurrentDictionary<string, GameStatePersister> _persisters = new();
	// Coalesce concurrent deletion requests (game-over, host action and retention) per game.
	private readonly ConcurrentDictionary<string, Lazy<Task<bool>>> _deletions = new();
	// Connections that announced they are about to be replaced by the same player's next page
	// (the waiting room handing over to the board). See DeclareHandoff.
	private readonly ConcurrentDictionary<string, byte> _handoffConnections = new();
	// One gate per game for read-modify-write changes to its document (see MutateDocumentAsync).
	private readonly ConcurrentDictionary<string, SemaphoreSlim> _documentLocks = new();
	// The tables whose match is being started right now, or whose last match is still being put
	// away (see TryBeginStart).
	private readonly ConcurrentDictionary<string, byte> _starting = new();

	private readonly IHubContext<GameHub> _hub;
	private readonly IGameRepository _repository;
	private readonly IMatchContentStore _contents;
	private readonly IAuctionTimerService _timers;
	private readonly IReactionWindowService? _reactionWindow;
	private readonly IRoundClockService? _roundClock;
	private readonly PackageRestorer _restorer;
	private readonly ILogger<GameSessionRegistry>? _logger;
	private readonly ILiveKitVoiceService? _voiceService;

	public GameSessionRegistry(
		IHubContext<GameHub> hub,
		IGameRepository repository,
		IAuctionTimerService timers,
		PackageRestorer restorer,
		ILogger<GameSessionRegistry>? logger = null,
		// The exploding family's real-time Nope window. Optional so the slim test constructions
		// keep working; DI injects the registered singleton in the running app.
		IReactionWindowService? reactionWindow = null,
		// The voice relay is optional for deployments and for slim tests.
		ILiveKitVoiceService? voiceService = null,
		// The authoritative round clock shared by the timed families. Optional for slim tests.
		IRoundClockService? roundClock = null,
		// Where a running match's content is kept. DI injects the repository itself under its
		// second interface; so does leaving it out, for both real repositories. Only a slim test
		// whose repository double stores no content is given a store of its own.
		IMatchContentStore? contents = null)
	{
		_hub = hub;
		_repository = repository;
		_contents = contents ?? repository as IMatchContentStore ?? new InMemoryGameRepository();
		_timers = timers;
		_reactionWindow = reactionWindow;
		_roundClock = roundClock;
		_restorer = restorer;
		_logger = logger;
		_voiceService = voiceService;
		SubscribeToAuctionTimerEvents();
		SubscribeToReactionWindowEvents();
		SubscribeToRoundClockEvents();
	}

	// ── Live services ─────────────────────────────────────────────────────────

	public bool HasService(string gameId) => _gameServices.ContainsKey(gameId);

	/// <summary>Whether this process is actively serving or persisting the game.</summary>
	public bool HasActivity(string gameId)
		=> _gameServices.ContainsKey(gameId)
		|| _persisters.ContainsKey(gameId)
		|| _connectionGameMap.Values.Contains(gameId)
		|| _lobbyConnections.Values.Contains(gameId);

	/// <summary>
	/// How many tables have somebody actually AT them right now — a public liveness number, never
	/// a per-game or per-player one (see <see cref="Services.PublicMetricsOptions"/>).
	///
	/// Deliberately narrower than <see cref="HasActivity"/>: that one also counts a game this
	/// process is merely holding or still persisting, which is exactly the table nobody is sitting
	/// at. Presence here means a live connection, from the board or from the waiting room, so a
	/// table whose players all dropped out stops counting the moment their connections go.
	/// </summary>
	public int CountActiveTables()
	{
		var tables = new HashSet<string>(StringComparer.Ordinal);
		foreach (var gameId in _connectionGameMap.Values)
		{
			tables.Add(gameId);
		}

		foreach (var gameId in _lobbyConnections.Values)
		{
			tables.Add(gameId);
		}

		return tables.Count;
	}

	/// <summary>
	/// How many people are connected across the whole process — the companion to
	/// <see cref="CountActiveTables"/> in the public liveness line.
	///
	/// Counted by PLAYER, not by connection: somebody with the board open in two tabs is one
	/// person, and a count that said otherwise would quietly inflate every number the footer
	/// shows. Player ids are unique per seat, so two seats at two tables are two players even if
	/// the same human holds both — this measures who is at a table, not who is at a keyboard.
	///
	/// The map empties on disconnect (see GameHub.OnDisconnectedAsync), so the number comes back
	/// down; a liveness figure that only ever grew would be worse than none at all.
	/// </summary>
	public int CountConnectedPlayers()
	{
		var players = new HashSet<string>(StringComparer.Ordinal);
		foreach (var playerId in _authenticatedConnections.Values)
		{
			players.Add(playerId);
		}

		return players.Count;
	}

	public bool TryGetService(string gameId, out IGameService service) => _gameServices.TryGetValue(gameId, out service!);

	/// <summary>Register a freshly created/restored game service: subscribe its events, then track it.</summary>
	public void RegisterService(string gameId, IGameService service)
	{
		SubscribeToGameEvents(service, gameId);
		_gameServices[gameId] = service;
		// A restored game may already be inside a timed round. Re-arm from the persisted
		// authoritative timestamp immediately; a newly-created game is still preparing, so this
		// is a no-op there.
		ArmOrCancelRoundClock(gameId, service);
		ArmOrCancelReactionWindow(gameId, service);
	}

	// ── Connection maps ───────────────────────────────────────────────────────

	public void MapConnectionToGame(string connectionId, string gameId) => _connectionGameMap[connectionId] = gameId;

	/// <summary>
	/// Record that a connection now holds <paramref name="playerId"/>'s seat at
	/// <paramref name="gameId"/>. Returns the table it was at before when that was another one, so
	/// the caller can take it out of that table's groups: a connection sits at one table at a time,
	/// and one left behind in a group keeps hearing a table it no longer has a seat at.
	/// </summary>
	public string? SeatConnectionAt(string connectionId, string gameId, string playerId)
	{
		var previous = _connectionGameMap.TryGetValue(connectionId, out var mapped) && mapped != gameId ? mapped : null;
		MapConnectionToGame(connectionId, gameId);
		AuthenticateConnection(connectionId, playerId);
		return previous;
	}
	public void AuthenticateConnection(string connectionId, string playerId) => _authenticatedConnections[connectionId] = playerId;
	public void MapLobbyConnection(string connectionId, string gameId) => _lobbyConnections[connectionId] = gameId;

	public bool TryRemoveGameConnection(string connectionId, out string gameId) => _connectionGameMap.TryRemove(connectionId, out gameId!);
	public bool TryRemoveAuthConnection(string connectionId, out string playerId) => _authenticatedConnections.TryRemove(connectionId, out playerId!);
	public bool TryRemoveLobbyConnection(string connectionId, out string gameId) => _lobbyConnections.TryRemove(connectionId, out gameId!);

	/// <summary>
	/// Where one connection is: the game it belongs to, and whether it is sitting on the BOARD or
	/// still at the table. Answers the presence list's "is this person mid-game, or free to talk?"
	/// without handing out the game itself — see <see cref="PresenceRegistry.Activity"/>.
	/// </summary>
	public bool TryLocateConnection(string connectionId, out string gameId, out bool onBoard)
	{
		if (_connectionGameMap.TryGetValue(connectionId, out var boardGame))
		{
			gameId = boardGame;
			onBoard = true;
			return true;
		}
		if (_lobbyConnections.TryGetValue(connectionId, out var tableGame))
		{
			gameId = tableGame;
			onBoard = false;
			return true;
		}
		gameId = string.Empty;
		onBoard = false;
		return false;
	}

	/// <summary>Whether a game currently has a match running, as opposed to a table waiting.</summary>
	public bool IsMatchRunning(string gameId) =>
		_gameServices.TryGetValue(gameId, out var service) && service.GameState?.IsGameOver == false;

	/// <summary>
	/// Records that this connection is about to be replaced by the same player's next page, so its
	/// death is a handover rather than a departure. Leaving the waiting room for the board is a full
	/// page navigation: the old connection dies and a new one authenticates a moment later, which
	/// otherwise reads exactly like a drop and a reconnection — the whole table hears "X went away"
	/// and the player themselves "you have reconnected", seconds into a game they never left.
	/// </summary>
	public void DeclareHandoff(string connectionId) => _handoffConnections[connectionId] = 0;

	/// <summary>
	/// Whether this connection's death was announced in advance, clearing the record. Every
	/// connection disconnects eventually, so consuming it there is what keeps this from growing.
	/// </summary>
	public bool TryConsumeHandoff(string connectionId) => _handoffConnections.TryRemove(connectionId, out _);

	/// <summary>The authenticated connection + its game for a connection, or false when not authenticated.</summary>
	public bool IsAuthenticated(string connectionId, out string? playerId, out string? gameId)
	{
		playerId = null;
		gameId = null;
		if (!_authenticatedConnections.TryGetValue(connectionId, out playerId))
		{
			return false;
		}

		if (!_connectionGameMap.TryGetValue(connectionId, out gameId))
		{
			return false;
		}

		return true;
	}

	/// <summary>
	/// The authenticated connection ids of a player within a game (a player may have several, e.g.
	/// multiple tabs). Empty when the player has no tracked connection — callers treat that as "nobody".
	/// </summary>
	public IReadOnlyList<string> ConnectionsForPlayer(string? playerId, string gameId)
	{
		if (string.IsNullOrEmpty(playerId))
		{
			return Array.Empty<string>();
		}

		return _authenticatedConnections
			.Where(kv => kv.Value == playerId
				&& _connectionGameMap.TryGetValue(kv.Key, out var g) && g == gameId)
			.Select(kv => kv.Key)
			.ToList();
	}

	/// <summary>The distinct player ids currently connected (authenticated) to a game (for the saved-games list).</summary>
	public HashSet<string> ConnectedPlayerIds(string gameId)
		=> _authenticatedConnections
			.Where(kv => _connectionGameMap.TryGetValue(kv.Key, out var g) && g == gameId)
			.Select(kv => kv.Value)
			.ToHashSet();

	/// <summary>Connection ids currently mapped to a game (used to detach them when the game is deleted).</summary>
	public IReadOnlyList<string> GameConnectionIds(string gameId)
		=> _connectionGameMap.Where(kv => kv.Value == gameId).Select(kv => kv.Key).ToList();

	/// <summary>Lobby connection ids for a game (used to detach them when the game is deleted).</summary>
	public IReadOnlyList<string> LobbyConnectionIds(string gameId)
		=> _lobbyConnections.Where(kv => kv.Value == gameId).Select(kv => kv.Key).ToList();

	/// <summary>Forget a game+auth connection mapping (its group removal is the Hub's job).</summary>
	public void ForgetGameConnection(string connectionId)
	{
		_connectionGameMap.TryRemove(connectionId, out _);
		_authenticatedConnections.TryRemove(connectionId, out _);
	}

	public void ForgetLobbyConnection(string connectionId) => _lobbyConnections.TryRemove(connectionId, out _);

	/// <summary>Claim the right to start a table's match. False while another call is already
	/// starting it, while its last match is still being put away (<see cref="RetireMatchAsync"/>
	/// and <see cref="AbandonStoredMatchAsync"/> hold the same claim) or while the table is being
	/// deleted; whoever got true must call <see cref="EndStart"/> when done.</summary>
	public bool TryBeginStart(string gameId) => _starting.TryAdd(gameId, 0);

	public void EndStart(string gameId) => _starting.TryRemove(gameId, out _);

	// ── Persistence cache ─────────────────────────────────────────────────────

	/// <summary>The cached document for a live game, which is fresher than the stored one — the
	/// persister writes through it. False for a table this process is not hosting.</summary>
	public bool TryGetDocument(string gameId, out GameDocument document) =>
		_persistedDocuments.TryGetValue(gameId, out document!);

	/// <summary>
	/// Appends a chat message to the game's document THROUGH the persistence cache — the same
	/// document instance the per-command persister reuses — so chat writes carry the freshest
	/// persisted GameState and state writes carry the freshest chat, instead of clobbering each
	/// other from independent Cosmos reads. Returns the saved document, or null when the game
	/// doesn't exist. The history is capped (oldest dropped) to bound document size.
	/// </summary>
	public Task<GameDocument?> AppendChatMessageAsync(string gameId, ChatMessage message, int cap = 200)
		=> WriteThroughCacheAsync(gameId, doc =>
		{
			var messages = doc.ChatMessages.ToList();
			messages.Add(message);
			if (messages.Count > cap)
			{
				messages.RemoveRange(0, messages.Count - cap);
			}

			return doc with { ChatMessages = messages };
		});

	/// <summary>
	/// One write to a game's document, on top of the freshest copy this process holds: the cached
	/// one for a live game (no read per write), the stored one otherwise. Taken under the same
	/// per-game gate as <see cref="MutateDocumentAsync"/>, so a chat line, a voice switch and a state snapshot can never each save a copy that lacks what
	/// another just wrote. Returns null when the game does not exist.
	/// </summary>
	private async Task<GameDocument?> WriteThroughCacheAsync(string gameId, Func<GameDocument, GameDocument> change)
	{
		var gate = GateFor(gameId);
		await gate.WaitAsync();
		try
		{
			if (!_persistedDocuments.TryGetValue(gameId, out var doc) || doc == null)
			{
				doc = await _repository.LoadGameAsync(gameId);
				if (doc == null)
				{
					ForgetGateOfMissingGame(gameId, gate);
					return null;
				}
			}

			var saved = await _repository.UpdateGameAsync(change(doc));
			_persistedDocuments[gameId] = saved;
			return saved;
		}
		finally
		{
			gate.Release();
		}
	}

	/// <summary>How many per-game gates are held (one per table this process has written to).</summary>
	internal int DocumentGateCount => _documentLocks.Count;

	private SemaphoreSlim GateFor(string gameId) => _documentLocks.GetOrAdd(gameId, _ => new SemaphoreSlim(1, 1));

	/// <summary>A gate is kept for as long as its table exists. One made for an id that names no
	/// table is dropped again: the id comes from the caller, so keeping it would let anybody grow
	/// this dictionary without limit by asking about tables that were never there.</summary>
	private void ForgetGateOfMissingGame(string gameId, SemaphoreSlim gate)
		=> _documentLocks.TryRemove(new KeyValuePair<string, SemaphoreSlim>(gameId, gate));

	/// <summary>
	/// Read-modify-write a game document under a per-game lock, so two clients changing the same
	/// table at the same moment cannot each save a version that still contains the other's change.
	///
	/// The read happens INSIDE the lock and goes to the repository, never to the cache: the whole
	/// point is to see what the previous writer just saved. Two people leaving a table at the same
	/// instant is the case this exists for — without it the second write puts the first one's seat
	/// back, and a table nobody is sitting at survives because each of them saw the other.
	///
	/// `mutate` returns null when it decides there is nothing to change. Returns the saved document
	/// (or the untouched one), or null when the game no longer exists.
	///
	/// This is the ONLY way a caller writes a table's document. Nothing takes a document somebody
	/// read earlier and saves it whole: whatever was written between that read and the save (a
	/// lost match put away, a notice closed, a seat taken or reclaimed) came back undone. A
	/// caller that had to wait for something first (a package, an engine) decides again in
	/// `mutate`, on the document read here, and changes only its own fields.
	///
	/// <paramref name="keepCached"/> is for the moment a match goes live (started or restored):
	/// the document as it is in the store now, changed or not, becomes the cached copy the match's
	/// snapshots are written on top of (its <c>GameState</c> without the match content, as
	/// stored). Seeding that copy from a document read before the gate would hand the first
	/// snapshot a stale one to write back.
	/// </summary>
	public async Task<GameDocument?> MutateDocumentAsync(
		string gameId, Func<GameDocument, GameDocument?> mutate, bool keepCached = false)
	{
		var gate = GateFor(gameId);
		await gate.WaitAsync();
		try
		{
			var document = await _repository.LoadGameAsync(gameId);
			if (document is null)
			{
				ForgetGateOfMissingGame(gameId, gate);
				return null;
			}
			var mutated = mutate(document);
			var current = mutated is null ? document : await _repository.UpdateGameAsync(mutated);
			// A write refreshes the cached copy when there is one, so the next chat line or state
			// snapshot, both written on top of it, cannot undo what was just saved. It is seeded
			// only on request: a table at rest needs none, and every write reads the store.
			if (keepCached || (mutated is not null && _persistedDocuments.ContainsKey(gameId)))
			{
				_persistedDocuments[gameId] = current;
			}

			return current;
		}
		finally
		{
			gate.Release();
		}
	}

	/// <summary>
	/// Hand every seat one account holds to another, when two accounts turn out to be one person.
	/// Returns how many moved, which is what the caller reports and logs.
	///
	/// A seat is only ever RE-POINTED: the player id, the secret, the re-entry code and the game
	/// itself are untouched, so nobody at the table sees anything change and a browser already
	/// playing on that seat keeps working.
	///
	/// The store is asked only WHICH tables seat the account. Each is then changed like any other
	/// table: read under its gate and written with nothing but the owner of those seats changed,
	/// so whatever else was written to it meanwhile (a notice closed, a lost match put away, a
	/// match started) stays written, and the cached copy of a live match names the new owner
	/// before its next snapshot is written on top of it.
	/// </summary>
	public async Task<int> ReassignSeatsAsync(string fromUserId, string toUserId, CancellationToken ct = default)
	{
		var moved = 0;
		foreach (var table in await _repository.GetGamesForUserAsync(fromUserId, int.MaxValue, ct))
		{
			await MutateDocumentAsync(table.GameId, document =>
			{
				var seats = document.Players.Count(seat => seat.UserId == fromUserId);
				if (seats == 0)
				{
					return null; // handed on, or left, since the listing
				}

				moved += seats;
				return document with
				{
					Players = document.Players
						.Select(seat => seat.UserId == fromUserId ? seat with { UserId = toUserId } : seat)
						.ToList(),
				};
			});
		}

		return moved;
	}

	/// <summary>Persist the host's platform-level voice switch through the same document cache
	/// used by state/chat writes, so a concurrent game snapshot cannot restore an older value.</summary>
	public Task<GameDocument?> SetVoiceChatEnabledAsync(string gameId, bool enabled)
		=> WriteThroughCacheAsync(gameId, doc => doc with { VoiceChatEnabled = enabled });

	// ── Match content ─────────────────────────────────────────────────────────

	/// <summary>
	/// Store what a match is played with, once, before the first write of its state. From here on
	/// the table's document carries the state alone (<see cref="MatchContentSplit.ForStorage"/>),
	/// and this item is what <see cref="RestoreStoredMatchAsync"/> puts it back together with.
	/// It replaces the item of the table's previous match, if that one was never removed.
	/// </summary>
	public Task SaveMatchContentAsync(string gameId, GameState state)
		=> _contents.SaveAsync(StoredMatchContent.Of(gameId, state)
			?? throw new InvalidOperationException("A started match always names its content"));

	/// <summary>
	/// The whole state of a table's stored match, as it was before the server let go of it: the
	/// stored state and the content it names, put back together. Null when that cannot be done —
	/// there is no stored state, it names no content, the content item is missing or belongs to
	/// another match, or the two do not fit together. A store that fails to answer is not one of
	/// those and throws: the match may well be there. Nothing is rebuilt from the package then: content differs per match (house
	/// rules, language, shuffles), and a match resumed on other content is a different match.
	/// </summary>
	public async Task<GameState?> RestoreStoredMatchAsync(GameDocument game)
	{
		if (game.GameState is not { ContentId.Length: > 0 } stored)
		{
			_logger?.LogError("Active game {GameId} has no stored state that names its match content", game.GameId);
			return null;
		}

		var content = await _contents.LoadAsync(game.GameId);
		if (content is null)
		{
			_logger?.LogError("The match content of active game {GameId} is missing", game.GameId);
			return null;
		}

		if (content.ContentId != stored.ContentId)
		{
			_logger?.LogError(
				"The stored match content of game {GameId} belongs to another match than its stored state",
				game.GameId);
			return null;
		}

		try
		{
			return stored.WithContent(content);
		}
		catch (Exception ex)
		{
			// Content and state that do not fit each other (two overlays for one square, content
			// with no public part). No retry would make them fit.
			_logger?.LogError(ex, "The stored match of game {GameId} cannot be put back together with its content", game.GameId);
			return null;
		}
	}

	// ── A match that was lost ─────────────────────────────────────────────────

	/// <summary>
	/// Ends a stored match that cannot be restored and returns its table to rest, once, whoever
	/// arrives first and however many arrive together. The seats, the host, the chat, the invite
	/// code, the package, the house rules and the voice room all stay, since they are the table's;
	/// no match is counted as played and no result is kept, since none was reached. Every human
	/// seat is left owing the notice (<see cref="GameDocument.InterruptedMatch"/>).
	///
	/// Nothing is changed unless the table is still exactly what failed to restore: Active, with
	/// no live match, and storing the state that named <paramref name="failedContentId"/>. A
	/// second arrival therefore finds the table at rest and writes nothing; so does an arrival
	/// that lost to a successful restore or to the host's next match, and the document returned
	/// is then an Active one.
	///
	/// Returns the document now in the store, or null when the table no longer exists.
	/// </summary>
	public async Task<GameDocument?> AbandonStoredMatchAsync(string gameId, string? failedContentId)
	{
		// A persister left by an earlier life of this table must not write the lost match back.
		if (_persisters.TryRemove(gameId, out var persister))
		{
			try { await persister.WaitForIdleAsync(); }
			catch (Exception ex) { _logger?.LogError(ex, "Error flushing persister for game {GameId}", gameId); }
		}

		// The same claim as a retire, for the same reason: the content goes after the document
		// says the table is at rest, and no start may store its own in between.
		var claimed = TryBeginStart(gameId);
		try
		{
			var (document, changed) = await PutAwayMatchAsync(gameId, removeContent: claimed, atRest: doc =>
			{
				if (doc.Status != GameStatus.Active || HasService(gameId) || doc.GameState?.ContentId != failedContentId)
				{
					return null;
				}

				var owing = doc.Players.Where(seat => !seat.IsBot).Select(seat => seat.Id).ToList();
				return doc with
				{
					Status = GameStatus.WaitingForPlayers,
					GameState = null,
					LastMatch = null,
					// A table of bots alone has nobody to tell.
					InterruptedMatch = owing.Count == 0 ? null : new InterruptedMatch
					{
						Id = Guid.NewGuid().ToString("N"),
						AtUtc = DateTime.UtcNow,
						PendingFor = owing,
					},
				};
			});
			if (changed)
			{
				_logger?.LogWarning("Stored match of table {GameId} could not be restored; the table is back at rest", gameId);
			}

			return document;
		}
		finally
		{
			if (claimed)
			{
				EndStart(gameId);
			}
		}
	}

	/// <summary>
	/// One seat has closed the notice <paramref name="noticeId"/>: it stops owing it, and the
	/// notice goes with the last seat that does. Anything else (another notice, a seat that owes
	/// nothing, no notice at all) writes nothing.
	/// </summary>
	public Task<GameDocument?> AcknowledgeInterruptedMatchAsync(string gameId, string seatId, string noticeId)
		=> MutateDocumentAsync(gameId, doc =>
		{
			if (doc.InterruptedMatch is not { } notice || notice.Id != noticeId || !notice.PendingFor.Contains(seatId))
			{
				return null;
			}

			var owing = notice.PendingFor.Where(seat => seat != seatId).ToList();
			return doc with { InterruptedMatch = owing.Count == 0 ? null : notice with { PendingFor = owing } };
		});

	// ── Lifecycle ─────────────────────────────────────────────────────────────

	/// <summary>
	/// Stop the clocks and drop the in-memory game service. Returns the removed service (already
	/// un-tracked) so the caller can dispose it; null when none was live.
	///
	/// Deliberately does NOT touch the voice room: a match ends far more often than a table does,
	/// and the conversation is the table's, not the match's.
	/// </summary>
	private async Task<IGameService?> StopLiveMatchAsync(string gameId)
	{
		_timers.StopTimers(gameId);
		_reactionWindow?.Cancel(gameId);
		_roundClock?.Cancel(gameId);
		if (_gameServices.TryRemove(gameId, out var service))
		{
			try { await service.EndGameAsync(); }
			catch (Exception ex) { _logger?.LogError(ex, "Error ending game {GameId}", gameId); }
			return service;
		}
		return null;
	}

	/// <summary>
	/// Take back what a start made for a match that is not going to be played: the table changed
	/// while it was being dealt, the table was deleted, or the store refused the document. The
	/// service goes (and stops being the table's live match, if it had got that far) and so does
	/// the content stored for it.
	///
	/// Nothing is ended and nobody is told: no document ever said this match was running, no seat
	/// was shown it and no bot was attached to it, and ending a match announces it and queues a
	/// write of its state onto a table at rest. The caller holds the start claim, so the content
	/// removed is this start's own; a failure to remove it costs one item, which the table's next
	/// match overwrites and the table's deletion removes.
	/// </summary>
	public async Task DiscardUnstartedMatchAsync(string gameId, IGameService service)
	{
		if (_gameServices.TryRemove(new KeyValuePair<string, IGameService>(gameId, service)))
		{
			_timers.StopTimers(gameId);
			_reactionWindow?.Cancel(gameId);
			_roundClock?.Cancel(gameId);
		}

		if (service is IDisposable disposable)
		{
			disposable.Dispose();
		}

		try { await _contents.DeleteAsync(gameId); }
		catch (Exception ex) { _logger?.LogWarning(ex, "Could not remove the match content of the start that was undone at table {GameId}", gameId); }
	}

	/// <summary>
	/// Stop live work for a game being deleted: the match AND the room it was talking in.
	/// </summary>
	public async Task<IGameService?> TearDownGameAsync(string gameId)
	{
		if (_voiceService?.IsConfigured == true)
		{
			try { await _voiceService.DeleteRoomAsync(gameId); }
			catch (Exception ex) { _logger?.LogWarning(ex, "Could not delete voice room for game {GameId}", gameId); }
		}
		return await StopLiveMatchAsync(gameId);
	}

	/// <summary>
	/// Canonical permanent deletion used by every lifecycle path. It first ends live work and flushes
	/// persistence, then removes the table's match content and its document. Only after the store
	/// confirms that deletion does it release an
	/// uploaded package, and only when no other game references the same token/blob.
	/// </summary>
	public async Task<bool> DeleteGameAsync(string gameId, GameDocument? knownDocument = null)
	{
		var deletion = _deletions.GetOrAdd(gameId, _ => new Lazy<Task<bool>>(
			() => DeleteGameCoreAsync(gameId, knownDocument),
			LazyThreadSafetyMode.ExecutionAndPublication));

		try
		{
			return await deletion.Value;
		}
		finally
		{
			if (_deletions.TryGetValue(gameId, out var current) && ReferenceEquals(current, deletion))
			{
				_deletions.TryRemove(gameId, out _);
			}
		}
	}

	private async Task<bool> DeleteGameCoreAsync(string gameId, GameDocument? knownDocument)
	{
		// No match may start at a table while it is being deleted. The content goes before the
		// document, so a start let in between the two would store content for a table that is
		// about to disappear, and nothing could ever find that item again. A start that is already
		// running holds the claim itself; DeleteClaimedGameAsync then sweeps behind it instead.
		var claimed = TryBeginStart(gameId);
		try
		{
			return await DeleteClaimedGameAsync(gameId, knownDocument, startExcluded: claimed);
		}
		finally
		{
			if (claimed)
			{
				EndStart(gameId);
			}
		}
	}

	private async Task<bool> DeleteClaimedGameAsync(string gameId, GameDocument? knownDocument, bool startExcluded)
	{
		var removed = await TearDownGameAsync(gameId);
		if (removed is IDisposable disposable)
		{
			disposable.Dispose();
		}

		// EndGameAsync may have queued one last snapshot. Wait before deleting so a late upsert cannot
		// resurrect the document after cleanup.
		if (_persisters.TryRemove(gameId, out var persister))
		{
			try { await persister.WaitForIdleAsync(); }
			catch (Exception ex) { _logger?.LogError(ex, "Error flushing persister for game {GameId}", gameId); }
		}

		_persistedDocuments.TryRemove(gameId, out var cachedDocument);
		var document = await _repository.LoadGameAsync(gameId) ?? knownDocument ?? cachedDocument;
		// The content of a running match goes FIRST, and a failure here stops the deletion. No
		// lookup can find a content item (that is what keeps it out of every lobby list), so one
		// left behind by a table that is already gone would never be found again; a table left
		// behind by a failure here is simply deleted on the next attempt.
		await _contents.DeleteAsync(gameId);
		var deleted = await _repository.DeleteGameAsync(gameId);
		if (!deleted)
		{
			return false;
		}

		if (!startExcluded)
		{
			// A start, or the putting away of a match, was under way and could not be kept out: it
			// may have stored content after the removal above. The table is gone, so this second
			// removal is the last chance anything has to find that item; it is best-effort because
			// the deletion it belongs to has already happened.
			try { await _contents.DeleteAsync(gameId); }
			catch (Exception ex) { _logger?.LogWarning(ex, "Could not remove the match content left behind by deleted table {GameId}", gameId); }
		}

		if (document is not null)
		{
			var packageToken = document.PackageToken ?? document.GameState?.PackageToken;
			var blobKey = document.PackageBlobKey;
			try
			{
				var tokenStillUsed = await _repository.HasPackageReferenceAsync(packageToken, packageBlobKey: null);
				var blobStillUsed = await _repository.HasPackageReferenceAsync(packageToken: null, blobKey);
				if (!tokenStillUsed || !blobStillUsed)
				{
					await _restorer.ReleaseAsync(
						tokenStillUsed ? null : packageToken,
						blobStillUsed ? null : blobKey);
				}
			}
			catch (Exception ex)
			{
				// Cosmos deletion already succeeded. Leave a possible blob orphan for the daily sweep rather
				// than turning a transient Storage failure into a broken, restorable game document.
				_logger?.LogError(ex, "Game {GameId} was deleted but package cleanup failed", gameId);
			}
		}

		_documentLocks.TryRemove(gameId, out _);
		_logger?.LogInformation("Game {GameId} permanently deleted", gameId);
		return true;
	}

	/// <summary>
	/// Retires a finished match and leaves its TABLE standing. Game-over is read from the
	/// authoritative <see cref="GameState.IsGameOver"/> flag (set by the rulebook for both a manual
	/// bankruptcy and an auto-forced one).
	///
	/// A finished match used to delete everything, which made the last roll of a game the end of the
	/// group that played it: the chat, the seats, the invite code and the voice room all went with
	/// it, and playing again meant starting from an empty form. The people are the durable part, so
	/// they are what survives. What is disposed of is the match: its clocks, its in-memory service
	/// and its live snapshot — which is not thrown away but moved to <c>LastMatch</c>, so the result
	/// outlives the game that produced it.
	///
	/// Deletion is still what happens to a TABLE, from the host's own action or the retention sweep.
	/// </summary>
	public async Task CleanupIfGameOverAsync(string gameId, IGameService gameService)
	{
		GameState state;
		try { state = await gameService.GetGameStateAsync(); }
		catch { return; } // game already torn down

		if (!state.IsGameOver)
		{
			return;
		}

		try { await RetireMatchAsync(gameId, state); }
		catch (Exception ex) { _logger?.LogError(ex, "Error retiring the finished match of table {GameId}", gameId); }
	}

	/// <summary>
	/// Ends the live match and returns the table to rest: clocks stopped, service dropped, the final
	/// snapshot moved from <c>GameState</c> to <c>LastMatch</c>, its stored content removed and the
	/// status back to waiting. The
	/// package is NOT released and the voice room is NOT deleted — both belong to the table, which is
	/// still there and, most likely, about to play again.
	///
	/// Returns the saved table document, or null when there was nothing persisted to retire.
	/// </summary>
	public async Task<GameDocument?> RetireMatchAsync(string gameId, GameState finalState)
	{
		var removed = await StopLiveMatchAsync(gameId);
		if (removed is IDisposable disposable)
		{
			disposable.Dispose();
		}

		// EndGameAsync may have queued one last snapshot. Wait for it, and drop the persister, so a
		// late write cannot put the finished match back into the table as if it were still running.
		if (_persisters.TryRemove(gameId, out var persister))
		{
			try { await persister.WaitForIdleAsync(); }
			catch (Exception ex) { _logger?.LogError(ex, "Error flushing persister for game {GameId}", gameId); }
		}

		// No match may start at this table until its last one has been put away. The document is
		// about to say the table is at rest, which is all a start waits for, and the content item
		// is removed after that: a start let in between would store its content first and have it
		// removed from under it. Not claimed only when a start is itself still running for this
		// very match, in which case the content is left for the next start to overwrite.
		var puttingAway = TryBeginStart(gameId);
		try
		{
			var (saved, _) = await PutAwayMatchAsync(gameId, removeContent: puttingAway, atRest: document => document with
			{
				Status = GameStatus.WaitingForPlayers,
				GameState = null,
				// The result, not what it was played with: the end screen reads no content, and
				// the next match brings its own.
				LastMatch = finalState.ForStorage(),
				MatchesPlayed = document.MatchesPlayed + 1,
				// Read from the whole final state: the deck a family counts its deal against is
				// content, and the stored copy above no longer has it.
				DealtCards = RememberDealtCards(document, finalState),
			});
			if (saved is not null)
			{
				_logger?.LogInformation(
					"Match {Number} retired for table {GameId}; the table remains", saved.MatchesPlayed, gameId);
			}

			return saved;
		}
		finally
		{
			if (puttingAway)
			{
				EndStart(gameId);
			}
		}
	}

	/// <summary>
	/// The one way a table goes back to rest, whether its match finished or was lost:
	/// <paramref name="atRest"/> says what the stored document becomes, and everyone still
	/// connected is moved to the waiting room and told. When it answers null nothing is written,
	/// nobody is moved or told, and the document is returned as it was read.
	/// </summary>
	private async Task<(GameDocument? Document, bool Changed)> PutAwayMatchAsync(
		string gameId, Func<GameDocument, GameDocument?> atRest, bool removeContent)
	{
		GameDocument saved;
		var gate = GateFor(gameId);
		await gate.WaitAsync();
		try
		{
			var document = await _repository.LoadGameAsync(gameId)
				?? (_persistedDocuments.TryGetValue(gameId, out var cached) ? cached : null);
			if (document == null)
			{
				ForgetGateOfMissingGame(gameId, gate);
				return (null, false);
			}

			if (atRest(document) is not { } changed)
			{
				return (document, false);
			}

			saved = await _repository.UpdateGameAsync(changed);
			_persistedDocuments[gameId] = saved;
		}
		finally
		{
			gate.Release();
		}

		// Nothing reads the content of a match that is over. A failure to remove it costs one
		// item, which the table's next match overwrites and the table's deletion removes.
		if (removeContent)
		{
			try { await _contents.DeleteAsync(gameId); }
			catch (Exception ex) { _logger?.LogWarning(ex, "Could not remove the match content of table {GameId}", gameId); }
		}

		// Everyone still connected has stopped playing at this table and is now just sitting at it,
		// so they move into its waiting-room group. Without this the host's NEXT match would be
		// announced to a group none of them is in, and the table would look abandoned from inside.
		foreach (var connectionId in GameConnectionIds(gameId))
		{
			MapLobbyConnection(connectionId, gameId);
			try { await _hub.Groups.AddToGroupAsync(connectionId, $"lobby_{gameId}"); }
			catch (Exception ex) { _logger?.LogWarning(ex, "Could not seat connection {ConnectionId} at table {GameId}", connectionId, gameId); }
		}

		// The table is at rest and everyone in it should know, whether or not they were looking at
		// the board when it happened.
		await _hub.Clients.Group(gameId).SendAsync("MatchEnded", saved.Sanitized());
		return (saved, true);
	}

	/// <summary>
	/// The table's deck memory with this match's dealt cards added — or, when that completes a trip
	/// round the whole deck, started over from this match's cards alone. Families that keep no
	/// memory answer nothing and the document is left exactly as it was — including its absent
	/// field, so a table that never plays a card game never grows one.
	/// </summary>
	internal static Dictionary<string, List<string>>? RememberDealtCards(GameDocument document, GameState finalState)
	{
		var deal = GameFamilies.For(finalState.GameType).CardsDealt(finalState);
		if (deal.CardIds.Count == 0)
		{
			return document.DealtCards;
		}

		var key = GameDocument.DeckMemoryKey(finalState.GameType ?? string.Empty, document.Language);
		var memory = document.DealtCards is null
			? new Dictionary<string, List<string>>(StringComparer.Ordinal)
			: new Dictionary<string, List<string>>(document.DealtCards, StringComparer.Ordinal);
		var seen = memory.TryGetValue(key, out var existing)
			? new List<string>(existing)
			: new List<string>();
		// A card already remembered is not remembered twice: the memory is a set of ids, and its
		// size is weight the table's document carries on every lobby update.
		var known = new HashSet<string>(seen, StringComparer.Ordinal);
		seen.AddRange(deal.CardIds.Where(id => known.Add(id)));

		// The table has now been round the entire deck, so the memory recycles: it keeps only what
		// this match just dealt, the way you reshuffle a discard pile and leave the last trick out
		// of it. A memory that only ever grew would saturate — 556 words at twenty a match, about
		// twenty-eight matches — and from then on every match would reshuffle the whole deck again,
		// exactly the repetition this memory exists to stop, on the tables that play most.
		memory[key] = deal.DeckSize > 0 && seen.Count >= deal.DeckSize
			? deal.CardIds.Distinct(StringComparer.Ordinal).ToList()
			: seen;
		return memory;
	}

	// ── Wiring (moved verbatim from the Hub's static callbacks) ───────────────

	private void SubscribeToAuctionTimerEvents()
	{
		_timers.OnTimerTick += async (gameId, args) =>
		{
			await _hub.Clients.Group(gameId).SendAsync("AuctionTimerTick", new
			{
				SquareIndex = args.SquareIndex,
				SecondsRemaining = args.SecondsRemaining,
				CurrentBid = args.CurrentBid,
				HighestBidderId = args.HighestBidderId,
				HighestBidderName = args.HighestBidderName
			});
		};

		_timers.OnBidTimeout += async (gameId) => await EndAuctionViaCommand(gameId, "bid_timeout");

		_logger?.LogInformation("Auction timer events subscribed");
	}

	private void SubscribeToReactionWindowEvents()
	{
		if (_reactionWindow == null)
		{
			return;
		}
		// When the window elapses, the family goes on through the command
		// pipeline (business logic stays in the handler), then broadcast the new state.
		_reactionWindow.OnWindowExpired += async (gameId) => await CloseReactionWindowViaCommand(gameId);
	}

	private void SubscribeToRoundClockEvents()
	{
		if (_roundClock == null)
		{
			return;
		}
		// Visual countdown only: this event never writes to a live region. The authoritative
		// timeout itself goes through a command and the normal server-owned announcement voice.
		_roundClock.OnTick += async (gameId, args) =>
			await _hub.Clients.Group(gameId).SendAsync("RoundClockTick", new
			{
				secondsRemaining = args.SecondsRemaining,
			});
		_roundClock.OnExpired += async gameId => await ExpireRoundViaCommand(gameId);
	}

	/// <summary>Time the moment in which somebody may still react to the last play, for whichever
	/// family is playing, and stop when it is over. Called on every state change; the timer reads
	/// the live start, so a reaction that moves it (a Nope) starts the countdown again.</summary>
	private void ArmOrCancelReactionWindow(string gameId, IGameService gameService)
	{
		if (_reactionWindow == null)
		{
			return;
		}

		if (RunningReactionWindow(gameService.GameState) is { } window)
		{
			_reactionWindow.Arm(gameId,
				() => RunningReactionWindow(gameService.GameState)?.StartedAt,
				window.DurationMillis);
		}
		else
		{
			_reactionWindow.Cancel(gameId);
		}
	}

	private static ReactionWindow? RunningReactionWindow(GameState? state)
		=> state is null || state.IsGameOver ? null : GameFamilies.For(state.GameType).ReactionWindow(state);

	/// <summary>Run the per-second bid timer while an auction is live, and retire it the moment
	/// the auction resolves — however it resolved (the last rival passing, a bid winning it, the
	/// property family's own paths). Like its two siblings above this is driven by the STATE, not
	/// by which command ran, so no caller has to remember to stop it.
	///
	/// Re-arming on every state change is free: the countdown is computed from the authoritative
	/// <see cref="AuctionState.CurrentPhaseStartedAt"/> (see
	/// <c>AuctionTimerService.EvaluateBidTick</c>), never from the timer's own elapsed time, so the
	/// timer is only a heartbeat. Restoring a game is the one case that arms explicitly instead
	/// (GameHub gives the revived auction a FRESH window first, then arms).</summary>
	private void ArmOrCancelAuctionTimer(string gameId, IGameService gameService)
	{
		if (ShouldRunBidTimer(gameService.GameState) is { } auction)
		{
			_timers.StartTimers(gameId, gameService.Settings, auction);
		}
		else
		{
			_timers.StopTimers(gameId);
		}
	}

	/// <summary>The auction the bid timer should be running for, or null when it must be retired.
	/// Pure, so the rule is unit-testable without a registry, timers or a live game — the same
	/// treatment the dispatcher's guards and <c>AuctionTimerService.EvaluateBidTick</c> get.</summary>
	internal static AuctionState? ShouldRunBidTimer(GameState? state)
		=> state?.ActiveAuction is { IsActive: true } auction ? auction : null;

	/// <summary>Keep the authoritative round clock aligned with the live state, for whichever
	/// family is playing. The registry never names a family here: it asks the registry of
	/// families whether THIS state is running a clock, and re-samples that answer on every
	/// state change — so a mid-round change (the forbidden card, a categories answer) never
	/// resets the countdown, and a new timed family is covered without touching this method.</summary>
	private void ArmOrCancelRoundClock(string gameId, IGameService gameService)
	{
		if (_roundClock == null)
		{
			return;
		}
		var running = RunningClock(gameService.GameState);
		if (running is { } clock)
		{
			_roundClock.Arm(
				gameId,
				() => RunningClock(gameService.GameState)?.StartedAt,
				() => RunningClock(gameService.GameState)?.DurationSeconds ?? clock.DurationSeconds);
		}
		else
		{
			_roundClock.Cancel(gameId);
		}
	}

	/// <summary>The live round clock of a game state, or null when nothing is being timed.</summary>
	private static RoundClock? RunningClock(GameState? state)
		=> state is null || state.IsGameOver ? null
			: state.RoundBreak is { } pause ? new RoundClock(pause.StartedAt, pause.DurationSeconds)
			: GameFamilies.For(state.GameType).RoundClock(state);

	/// <summary>What the end of that clock does.</summary>
	private static GameCommand? ExpireCommand(GameState state)
		=> state.RoundBreak is not null
			? new EndRoundBreakCommand { PlayerId = state.CurrentTurn ?? string.Empty }
			: GameFamilies.For(state.GameType).ExpireRoundCommand(state);

	/// <summary>
	/// Resolve the pending exploding action once its Nope window elapsed, by executing the
	/// resolve command through the game service (so the effect-or-fizzle logic stays in the
	/// handler), then broadcasting the response + full state to the group.
	/// </summary>
	private async Task CloseReactionWindowViaCommand(string gameId)
	{
		try
		{
			if (!_gameServices.TryGetValue(gameId, out var gameService))
			{
				return;
			}

			if (gameService.GameState is not { CurrentTurn.Length: > 0 } state
				|| GameFamilies.For(state.GameType).CloseReactionWindowCommand(state) is not { } command)
			{
				return;
			}

			var response = await gameService.ExecuteCommandAsync(command);
			await _hub.Clients.Group(gameId).SendAsync("CommandResponse", response);

			// Broadcast the resolved state per player (the actor hears their _self lines); this
			// also persists via the OnGameStateChanged subscription.
			await gameService.NotifyStateChangedAsync();
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "CloseReactionWindowViaCommand: error for {GameId}", gameId);
		}
	}

	/// <summary>Internal so the E2E clock endpoint drives the SAME path a real timeout takes —
	/// command, broadcast and retirement — instead of a lookalike that could drift from it.</summary>
	internal async Task ExpireRoundViaCommand(string gameId)
	{
		try
		{
			if (!_gameServices.TryGetValue(gameId, out var gameService)
				|| gameService.GameState is not { } state
				|| ExpireCommand(state) is not { } expire)
			{
				return;
			}

			var response = await gameService.ExecuteCommandAsync(expire);
			// A human action may have crossed the same deadline and resolved it first. Its
			// serialized command leaves this callback with a harmless "not active" error; do not
			// broadcast that internal race as a player error.
			if (response is ErrorResponse)
			{
				// The timer that fired is gone. If a clock is still running (a move crossed the
				// deadline and passed the turn), it needs one of its own.
				ArmOrCancelRoundClock(gameId, gameService);
				return;
			}

			await _hub.Clients.Group(gameId).SendAsync("CommandResponse", response);
			await gameService.NotifyStateChangedAsync();
			await CleanupIfGameOverAsync(gameId, gameService);
		}
		catch (Exception exception)
		{
			_logger?.LogError(exception, "ExpireRoundViaCommand: error for {GameId}", gameId);
		}
	}

	/// <summary>
	/// End an auction by executing the EndAuctionCommand through the game service, so the business
	/// logic stays in the command handler, not here. Broadcasts the response + full state to the group.
	/// </summary>
	private async Task EndAuctionViaCommand(string gameId, string reason)
	{
		try
		{
			if (!_gameServices.TryGetValue(gameId, out var gameService))
			{
				_logger?.LogWarning("EndAuctionViaCommand: GameService not found for {GameId}", gameId);
				return;
			}

			var currentTurn = gameService.GameState?.CurrentTurn;
			if (string.IsNullOrEmpty(currentTurn))
			{
				_logger?.LogWarning("EndAuctionViaCommand: No current turn for {GameId}", gameId);
				return;
			}

			// The auction may already be over: a winning bid nobody could match, or the last rival
			// passing, resolves it through the normal command path. The bid timer is retired by the
			// state change that follows (ArmOrCancelAuctionTimer), but a tick already in flight
			// cannot be recalled — it would issue EndAuctionCommand against nothing, and the
			// resulting NO_ACTIVE_AUCTION error was broadcast to EVERY player as if something had
			// gone wrong with an auction that in fact ended correctly. There is simply nothing to do.
			if (gameService.GameState?.ActiveAuction is null or { IsActive: false })
			{
				_logger?.LogDebug(
					"EndAuctionViaCommand: auction for {GameId} already resolved; ignoring the {Reason} tick",
					gameId, reason);
				return;
			}

			_logger?.LogInformation("EndAuctionViaCommand: Ending auction for {GameId} (reason: {Reason})", gameId, reason);

			var command = new EndAuctionCommand { PlayerId = currentTurn, Reason = reason };
			var response = await gameService.ExecuteCommandAsync(command);

			await _hub.Clients.Group(gameId).SendAsync("CommandResponse", response);

			// Broadcast the full updated state so every board repaints ownership, money and turn after a
			// timer-driven auction end. NotifyStateChangedAsync also persists via the
			// OnGameStateChanged subscription.
			await gameService.NotifyStateChangedAsync();

			_logger?.LogInformation("EndAuctionViaCommand: Auction ended for {GameId}", gameId);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "EndAuctionViaCommand: Error for {GameId}", gameId);
		}
	}

	/// <summary>Hand a game's latest state to its background writer and return at once.</summary>
	internal void QueueStateWrite(string gameId, GameState state) => GetOrCreatePersister(gameId).Enqueue(state);

	/// <summary>
	/// Wait until every game's queued snapshot has reached the store. The host calls this while it
	/// stops (<see cref="GameStateFlushOnShutdown"/>): persistence runs in the background, so a
	/// process that simply exited — every deployment does — dropped whatever was still queued and
	/// the restored game came back one move behind what the players had seen.
	/// </summary>
	public async Task FlushPendingWritesAsync()
	{
		foreach (var (gameId, persister) in _persisters.ToArray())
		{
			try { await persister.WaitForIdleAsync(); }
			catch (Exception ex) { _logger?.LogError(ex, "Error flushing persister for game {GameId}", gameId); }
		}
	}

	/// <summary>
	/// Get (or lazily create) the background persister for a game. Its write delegate reuses the cached
	/// <see cref="GameDocument"/> so no Cosmos READ happens per command; it falls back to a one-time
	/// load only when the document isn't cached. The cache is refreshed with the upsert result.
	///
	/// What is written is the state WITHOUT the match content, which was stored once when the
	/// match started. That copy is taken here, by the writer, at the moment it writes: the state it
	/// is handed is the live one, which commands go on changing, so a copy taken when the state was
	/// queued would pair an old picture of the squares with everything else as it is by the time of
	/// the write. Taking it late is safe because the copy reads each square by position over a
	/// board whose length never changes mid-match, and enumerates nothing.
	/// </summary>
	private GameStatePersister GetOrCreatePersister(string gameId)
		=> _persisters.GetOrAdd(gameId, id => new GameStatePersister(id,
			state => WriteThroughCacheAsync(id, doc => doc with { GameState = state.ForStorage() }), _logger));

	/// <summary>
	/// Send a state update to a game's clients honouring the family's hidden-information contract:
	/// families without hidden information broadcast to the group (one send, like always); a
	/// hidden-information family sends each player THEIR projection, per connection. Persistence is
	/// the caller's concern and always stores every seat's state — projection is wire-only. Both
	/// leave out the match content: every client was told it once (<see cref="SendMatchContentAsync"/>),
	/// and the store was given it once (<see cref="SaveMatchContentAsync"/>).
	/// </summary>
	public async Task SendStateToClientsAsync(string gameId, GameState gameState)
	{
		var family = GameFamilies.For(gameState.GameType);
		var sends = GameStateFanout.PlanPerPlayer(gameState, family, pid => ConnectionsForPlayer(pid, gameId));
		if (sends == null)
		{
			await _hub.Clients.Group(gameId).SendAsync("GameStateChanged", gameState.ForWire());
			return;
		}
		foreach (var send in sends)
		{
			await _hub.Clients.Clients(send.ConnectionIds).SendAsync("GameStateChanged", send.State);
		}
	}

	/// <summary>
	/// Tell every seat of a game what the match is played with. Sent once, when the match starts and
	/// before its first state; a seat that was not connected then asks for it (GetMatchContent) when
	/// a state names content it does not hold. The content is the same for everybody, so it is
	/// never projected.
	/// </summary>
	public async Task SendMatchContentAsync(string gameId, GameState gameState)
	{
		if (MatchContentSplit.MessageFor(gameState) is not { } message)
		{
			return;
		}

		var seats = GameStateFanout.ContentRecipients(
			gameState, GameFamilies.For(gameState.GameType), pid => ConnectionsForPlayer(pid, gameId));
		var recipients = seats is null ? _hub.Clients.Group(gameId) : _hub.Clients.Clients(seats);
		await recipients.SendAsync("MatchContent", message);
	}

	/// <summary>Subscribe to a game service's events to broadcast changes and persist to Cosmos.</summary>
	private void SubscribeToGameEvents(IGameService gameService, string gameId)
	{
		gameService.OnGameStateChanged += async (gameState) =>
		{
			await SendStateToClientsAsync(gameId, gameState);

			ArmOrCancelReactionWindow(gameId, gameService);
			ArmOrCancelRoundClock(gameId, gameService);
			ArmOrCancelAuctionTimer(gameId, gameService);

			// Persist OFF the awaited command path: a per-game background writer coalesces (latest-wins)
			// and reuses the cached GameDocument (no per-command Cosmos read).
			QueueStateWrite(gameId, gameState);
		};

		gameService.OnGameEvents += async (dispatches) =>
		{
			if (dispatches.Count == 0)
			{
				return;
			}

			// One action = one ordered batch. Each player hears their own personalized view (the actor
			// gets the first-person "_self" lines, everyone else the base lines), so render + send per
			// player connection.
			var players = gameService.GameState?.Players;
			if (players == null)
			{
				return;
			}

			foreach (var player in players)
			{
				var connections = ConnectionsForPlayer(player.Id, gameId);
				if (connections.Count == 0)
				{
					continue;
				}

				var events = GameHub.RenderBatchForPlayer(dispatches, player.Id);
				if (events.Count == 0)
				{
					continue;
				}

				await _hub.Clients.Clients(connections).SendAsync("GameEvents", events);
			}
			_logger?.LogDebug("GameEvents batch ({Count} events) sent for game {GameId}", dispatches.Count, gameId);
		};

		gameService.OnCardDrawn += async (card) =>
			await _hub.Clients.Group(gameId).SendAsync("CardDrawn", card);

		// A response the rulebook addressed to the table rather than to whoever acted. It rides
		// the same "CommandResponse" message every other response uses, so the client's existing
		// handler for that type answers it with no new plumbing.
		gameService.OnBroadcast += async (response) =>
			await _hub.Clients.Group(gameId).SendAsync("CommandResponse", response);
	}
}
