using System.Text;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;
using CorroServer.Services.Sounds;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests.Doubles;

/// <summary>
/// A store that holds what Cosmos would: every document and every content item goes through the
/// production serialiser on its way in and on its way out, so nothing read back shares an object
/// with the match that wrote it, and a member the serialiser drops is really gone. It also keeps
/// the JSON of every write, in order, which is what the tests about "what is written" read.
///
/// It decides nothing: the table lookups are the in-memory repository's own.
/// </summary>
internal sealed class SerialisingStore : IGameRepository, IMatchContentStore
{
	private static readonly SystemTextJsonCosmosSerializer Serializer = new();
	private readonly InMemoryGameRepository _inner = new();

	/// <summary>Every write and delete, in order: "content:save", "document:update"…</summary>
	public List<string> Operations { get; } = new();
	/// <summary>The JSON of every document written, in order.</summary>
	public List<string> DocumentWrites { get; } = new();
	/// <summary>The JSON of every content item written, in order.</summary>
	public List<string> ContentWrites { get; } = new();

	/// <summary>Set to make the next writes of that kind fail, as a store that is down does.</summary>
	public bool FailContentSave { get; set; }
	public bool FailContentDelete { get; set; }
	public bool FailDocumentUpdate { get; set; }
	/// <summary>Set to make reading a content item fail, which is not the same as finding none.</summary>
	public bool FailContentLoad { get; set; }
	/// <summary>Awaited by a document delete before it removes anything, so a test can act between
	/// the removal of a table's content and the removal of the table.</summary>
	public Func<Task>? BeforeDocumentDelete { get; set; }
	/// <summary>Awaited, once, by the next read of a document after it has read, so a test can act
	/// between somebody's read of a table and whatever they write from it.</summary>
	public Func<Task>? AfterNextDocumentRead
	{
		get => _afterNextDocumentRead;
		set => _afterNextDocumentRead = value;
	}
	private Func<Task>? _afterNextDocumentRead;
	/// <summary>Awaited by a content delete before it removes anything, so a test can act while
	/// one is under way.</summary>
	public Func<Task>? DuringContentDelete { get; set; }

	public static string Json<T>(T value)
	{
		using var stream = Serializer.ToStream(value);
		return Encoding.UTF8.GetString(((MemoryStream)stream).ToArray());
	}

	private static T Stored<T>(T value)
	{
		using var stream = Serializer.ToStream(value);
		return Serializer.FromStream<T>(stream);
	}

	private void Record(string operation, List<string>? writes = null, string? json = null)
	{
		lock (Operations)
		{
			Operations.Add(operation);
			if (json is not null)
			{
				writes!.Add(json);
			}
		}
	}

	public async Task<GameDocument?> LoadGameAsync(string gameId)
	{
		var read = await _inner.LoadGameAsync(gameId) is { } game ? Stored(game) : null;
		if (Interlocked.Exchange(ref _afterNextDocumentRead, null) is { } after)
		{
			await after();
		}

		return read;
	}

	public Task<GameDocument> CreateGameAsync(GameDocument game)
	{
		Record("document:create", DocumentWrites, Json(game));
		return _inner.CreateGameAsync(Stored(game));
	}

	public async Task<GameDocument> UpdateGameAsync(GameDocument game)
	{
		if (FailDocumentUpdate)
		{
			throw new InvalidOperationException("the store is down");
		}

		Record("document:update", DocumentWrites, Json(game));
		return Stored(await _inner.UpdateGameAsync(Stored(game)));
	}

	public async Task<bool> DeleteGameAsync(string gameId)
	{
		if (BeforeDocumentDelete is { } before)
		{
			await before();
		}

		Record("document:delete");
		return await _inner.DeleteGameAsync(gameId);
	}

	public Task SaveAsync(StoredMatchContent content)
	{
		if (FailContentSave)
		{
			throw new InvalidOperationException("the store is down");
		}

		Record("content:save", ContentWrites, Json(content));
		return _inner.SaveAsync(Stored(content));
	}

	public async Task<StoredMatchContent?> LoadAsync(string gameId)
	{
		if (FailContentLoad)
		{
			throw new InvalidOperationException("the store is down");
		}

		return await _inner.LoadAsync(gameId) is { } content ? Stored(content) : null;
	}

	public async Task DeleteAsync(string gameId)
	{
		if (FailContentDelete)
		{
			throw new InvalidOperationException("the store is down");
		}

		if (DuringContentDelete is { } during)
		{
			await during();
		}

		Record("content:delete");
		await _inner.DeleteAsync(gameId);
	}

	public Task<IReadOnlyList<TableSummary>> GetTablesInvitingUserAsync(string userId, int maxCount, CancellationToken ct = default)
		=> _inner.GetTablesInvitingUserAsync(userId, maxCount, ct);
	public IAsyncEnumerable<string> GetGameIdsLastUpdatedBeforeAsync(DateTime cutoffUtc, int maxCount, CancellationToken ct = default)
		=> _inner.GetGameIdsLastUpdatedBeforeAsync(cutoffUtc, maxCount, ct);
	public Task<bool> HasPackageReferenceAsync(string? packageToken, string? packageBlobKey, CancellationToken ct = default)
		=> _inner.HasPackageReferenceAsync(packageToken, packageBlobKey, ct);
	public Task<IReadOnlySet<string>> GetReferencedPackageBlobKeysAsync(CancellationToken ct = default)
		=> _inner.GetReferencedPackageBlobKeysAsync(ct);
	public Task<TableSummary?> GetByInviteCodeAsync(string inviteCode) => _inner.GetByInviteCodeAsync(inviteCode);
	public Task<RejoinSeat?> GetByRejoinCodeAsync(string rejoinCode) => _inner.GetByRejoinCodeAsync(rejoinCode);
	public Task<IReadOnlyList<TableSummary>> GetGamesForUserAsync(string userId, int maxCount, CancellationToken ct = default)
		=> _inner.GetGamesForUserAsync(userId, maxCount, ct);
}

/// <summary>
/// A table of proved seats over a real package, real game services, the real registry and the
/// real hub, on top of whichever store a test hands it. Only SignalR itself is stood in for.
/// <see cref="Restart"/> is the server going down and coming back: everything held in memory is
/// dropped (the registry, its game services, its cached documents, the staged package) and only
/// the store is kept.
/// </summary>
internal sealed class StoredTable : IDisposable
{
	private readonly IGameRepository _repository;
	private readonly IMatchContentStore _contents;
	private readonly List<CorroPackageStore> _packageStores = new();
	private readonly string _token;
	private CorroPackageStore _packages = null!;
	private PackageRestorer _restorer = null!;

	public string GameId { get; }
	public SentLog Log { get; private set; } = new();
	public GameSessionRegistry Registry { get; private set; } = null!;
	public IReadOnlyList<string> Seats { get; }
	public string HostId => Seats[0];

	private StoredTable(IGameRepository repository, IMatchContentStore contents, string gameId, string token, IReadOnlyList<string> seats)
	{
		_repository = repository;
		_contents = contents;
		GameId = gameId;
		_token = token;
		Seats = seats;
		Boot();
	}

	/// <summary>A waiting table for a shipped board, with as many seats as the board needs.</summary>
	public static async Task<StoredTable> CreateAsync<TStore>(
		string board,
		TStore store,
		Dictionary<string, System.Text.Json.JsonElement>? ruleValues = null,
		string? gameId = null)
		where TStore : IGameRepository, IMatchContentStore
	{
		var definition = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir(board));
		var teams = GameFamilies.For(definition.Manifest.GameType).RequiredTeamsUnder(ruleValues);
		var seatCount = Math.Max(definition.Manifest.Players.Min, (teams ?? 1) * 2);
		var tokens = definition.Manifest.Tokens.Select(token => token.Id).ToList();
		var seats = Enumerable.Range(0, seatCount).Select(seat => $"p{seat}").ToList();
		gameId ??= "g-" + Guid.NewGuid().ToString("N")[..10];
		var token = "stored-" + Guid.NewGuid().ToString("N");

		var table = new StoredTable(store, store, gameId, token, seats);
		await table._packages.StageFromDirectoryAsync(token, CorroTestPaths.PackageDir(board));
		table._packages.SetOrigin(token, new PackageOrigin { ShippedId = board });
		await store.CreateGameAsync(new GameDocument
		{
			Id = "game-" + gameId,
			GameId = gameId,
			Status = GameStatus.WaitingForPlayers,
			HostId = seats[0],
			InviteCode = "INV" + gameId,
			MaxPlayers = seatCount,
			Board = board,
			GameType = definition.Manifest.GameType,
			PackageToken = token,
			// What a restart re-stages the package from: nothing staged survives one.
			ShippedBoardId = board,
			TeamCount = teams,
			RuleValues = ruleValues,
			Players = seats.Select((id, seat) => new LobbyPlayer
			{
				Id = id,
				Name = $"Player {seat}",
				Token = seat < tokens.Count ? tokens[seat] : "none",
				IsHost = seat == 0,
				PlayerSecretId = id + "-secret",
				TeamIndex = teams is { } count ? seat % count : null,
			}).ToList(),
		});
		table.SeatEverybody();
		return table;
	}

	private void Boot()
	{
		_packages = new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider()),
			Path.Combine(Path.GetTempPath(), "corro_stored_" + Guid.NewGuid().ToString("N")));
		_packageStores.Add(_packages);
		_restorer = new PackageRestorer(_packages,
			new ShippedPackageProvider(CorroTestPaths.PackagesRoot()), new LocalFilePackageBlobStore());
		Log = new SentLog();
		Registry = new GameSessionRegistry(new LoggedClients(Log), _repository, new FakeAuctionTimer(), _restorer,
			contents: _contents);
	}

	private void SeatEverybody()
	{
		foreach (var seat in Seats)
		{
			Registry.AuthenticateConnection(ConnectionOf(seat), seat);
			Registry.MapConnectionToGame(ConnectionOf(seat), GameId);
		}
	}

	public static string ConnectionOf(string seat) => seat + "-connection";

	/// <summary>Where the hub gets its game services. A test replaces it to hand out one that
	/// behaves as it needs.</summary>
	public IGameServiceFactory Services { get; set; } = new GameServiceFactory(new CorroRulebook(),
		new AuctionRulebook(), new SystemRandomSource(), NullLoggerFactory.Instance, new RoundBreakOptions());

	/// <summary>The hub as one connection calls it, signed in as <paramref name="userId"/> when
	/// one is given.</summary>
	public GameHub Connect(string connection, string? userId = null) => new(_repository, Services,
		new FakeAuctionTimer(), _packages, _restorer, Registry, NullLogger<GameHub>.Instance)
	{
		Clients = new LoggedClients(Log),
		Context = new FakeCallerContext(connection,
			userId is null ? null : CorroServer.Services.Accounts.SessionPrincipal.For(userId)),
		Groups = new FakeGroupManager(),
	};

	public GameHub As(string seat) => Connect(ConnectionOf(seat));

	public Task StartAsync() => As(HostId).StartGameLobby(new StartGameRequest { GameId = GameId, HostId = HostId });

	public IGameService Match()
	{
		Assert.True(Registry.TryGetService(GameId, out var service), "no match is live at the table");
		return service;
	}

	public GameState Live() => Match().GameState!;

	/// <summary>One seat's command, through the hub, as its own connection sends it.</summary>
	public Task SendAsync(GameCommand command) => As(command.PlayerId).ExecuteCommand(command);

	/// <summary>
	/// Play up to <paramref name="moves"/> moves through the hub: each is what the family's own
	/// bot policy would do for whichever seat has something to do, seen through that seat's
	/// projection. Returns how many were played (fewer when nobody can move or the match ends).
	/// </summary>
	public async Task<int> PlayAsync(int moves)
	{
		var played = 0;
		while (played < moves && Registry.TryGetService(GameId, out var service)
			&& service.GameState is { IsGameOver: false } state
			&& BotPolicies.For(state.GameType) is { } policy)
		{
			var family = GameFamilies.For(state.GameType);
			var command = state.Players
				.Select(player => policy.Decide(family.ProjectFor(state, player.Id), player.Id))
				.FirstOrDefault(decided => decided is not null);
			if (command is null)
			{
				break;
			}

			await SendAsync(command);
			played++;
		}
		return played;
	}

	/// <summary>Wait until everything queued for the store has been written to it.</summary>
	public Task FlushAsync() => Registry.FlushPendingWritesAsync();

	/// <summary>The server stops and starts again: the store is all that is left.</summary>
	public async Task RestartAsync()
	{
		await FlushAsync();
		Boot();
	}

	/// <summary>A seat comes back after a restart, which is what brings the match back.</summary>
	public Task RejoinAsync(string seat) => As(seat).JoinGameWithAuth(GameId, seat, seat + "-secret");

	/// <summary>The retention sweep, over this table's store and registry.</summary>
	public GameRetentionCleanup Retention() => new(_repository, Registry,
		new LocalFilePackageBlobStore(Path.Combine(Path.GetTempPath(), "corro_stored_blobs_" + Guid.NewGuid().ToString("N"))),
		_restorer, Microsoft.Extensions.Options.Options.Create(new GameRetentionOptions()),
		NullLogger<GameRetentionCleanup>.Instance);

	public void Dispose()
	{
		foreach (var store in _packageStores)
		{
			store.Release(_token);
		}
	}
}
