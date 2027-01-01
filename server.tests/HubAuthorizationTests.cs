using System.Reflection;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Sounds;
using CorroServer.Tests.Doubles;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

/// <summary>
/// Who may change a table. The host's id is public — every player is sent it — so a hub method
/// that only compared it let anybody who knew a table's id start it, fill it with bots or
/// reshuffle its teams. The connection has to have PROVED it holds the host's seat.
/// </summary>
public class HubAuthorizationTests
{
	private const string GameId = "g1";

	private sealed class Table
	{
		public required InMemoryGameRepository Repository { get; init; }
		public required GameSessionRegistry Registry { get; init; }
		public required Func<string, (GameHub Hub, FakeClients Clients)> Connect { get; init; }

		public async Task<GameDocument> StoredAsync() => (await Repository.LoadGameAsync(GameId))!;
	}

	private static async Task<Table> TableAsync(IGameRepository? wrapped = null, int seats = 4, int? teams = null)
	{
		var repository = new InMemoryGameRepository();
		await repository.CreateGameAsync(new GameDocument
		{
			Id = "game-" + GameId, GameId = GameId, Status = GameStatus.WaitingForPlayers, HostId = "host",
			InviteCode = "INV", MaxPlayers = seats, TeamCount = teams,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "host", Name = "Ana", Token = "disc", IsHost = true, PlayerSecretId = "host-secret" },
				new() { Id = "guest", Name = "Berto", Token = "star", PlayerSecretId = "guest-secret" },
				new() { Id = "bot", Name = "Marvin", Token = "none", IsBot = true, PlayerSecretId = "bot-secret" },
			},
		});
		var store = new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider()),
			Path.Combine(Path.GetTempPath(), "corro_auth_" + Guid.NewGuid().ToString("N")));
		var registry = new GameSessionRegistry(new FakeHubContext(), repository, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer());
		(GameHub Hub, FakeClients Clients) Connect(string connection)
		{
			var clients = new FakeClients();
			return (new GameHub(repository, new FakeGameServiceFactory(), new FakeAuctionTimer(), store,
				TestFixtures.NewPackageRestorer(), registry, NullLogger<GameHub>.Instance)
			{
				Clients = clients,
				Context = new FakeCallerContext(connection),
				Groups = new FakeGroupManager(),
			}, clients);
		}

		return new Table { Repository = repository, Registry = registry, Connect = Connect };
	}

	/// <summary>Every host-only call, made with the host's PUBLIC id — which is all an outsider has.</summary>
	public static TheoryData<string, Func<GameHub, Task>> HostOnlyCalls() => new()
	{
		{ nameof(GameHub.AddBot), hub => hub.AddBot(new AddBotRequest { GameId = GameId, HostId = "host", Name = "Intruder" }) },
		{ nameof(GameHub.RemoveBot), hub => hub.RemoveBot(new RemoveBotRequest { GameId = GameId, HostId = "host", PlayerId = "bot" }) },
		{ nameof(GameHub.AssignTeam), hub => hub.AssignTeam(new AssignTeamRequest { GameId = GameId, HostId = "host", PlayerId = "guest", TeamIndex = 1 }) },
		{ nameof(GameHub.FillTeamsAtRandom), hub => hub.FillTeamsAtRandom(new FillTeamsRequest { GameId = GameId, HostId = "host" }) },
		{ nameof(GameHub.StartGameLobby), hub => hub.StartGameLobby(new StartGameRequest { GameId = GameId, HostId = "host" }) },
	};

	[Theory]
	[MemberData(nameof(HostOnlyCalls))]
	public async Task A_connection_with_no_seat_cannot_act_as_the_host(string method, Func<GameHub, Task> call)
	{
		var table = await TableAsync(teams: 2);
		var before = await table.StoredAsync();
		var (hub, clients) = table.Connect("stranger");

		await call(hub);

		Assert.Equal("HOST_ONLY", clients.Caller.LastError());
		AssertUnchanged(before, await table.StoredAsync(), method);
	}

	[Theory]
	[MemberData(nameof(HostOnlyCalls))]
	public async Task Another_player_at_the_table_cannot_act_as_the_host(string method, Func<GameHub, Task> call)
	{
		var table = await TableAsync(teams: 2);
		var before = await table.StoredAsync();
		var (hub, clients) = table.Connect("guest-connection");
		table.Registry.AuthenticateConnection("guest-connection", "guest");
		table.Registry.MapConnectionToGame("guest-connection", GameId);

		await call(hub);

		Assert.Equal("HOST_ONLY", clients.Caller.LastError());
		AssertUnchanged(before, await table.StoredAsync(), method);
	}

	[Theory]
	[MemberData(nameof(HostOnlyCalls))]
	public async Task The_host_of_another_table_cannot_act_as_this_ones(string method, Func<GameHub, Task> call)
	{
		var table = await TableAsync(teams: 2);
		var before = await table.StoredAsync();
		var (hub, clients) = table.Connect("elsewhere");
		// Proved as "host" — but of a different table.
		table.Registry.AuthenticateConnection("elsewhere", "host");
		table.Registry.MapConnectionToGame("elsewhere", "another-table");

		await call(hub);

		Assert.Equal("HOST_ONLY", clients.Caller.LastError());
		AssertUnchanged(before, await table.StoredAsync(), method);
	}

	[Fact]
	public async Task The_host_still_can()
	{
		var table = await TableAsync();
		var (hub, clients) = table.Connect("host-connection");
		table.Registry.AuthenticateConnection("host-connection", "host");
		table.Registry.MapConnectionToGame("host-connection", GameId);

		await hub.RemoveBot(new RemoveBotRequest { GameId = GameId, HostId = "host", PlayerId = "bot" });

		Assert.Null(clients.Caller.LastError());
		Assert.DoesNotContain((await table.StoredAsync()).Players, player => player.IsBot);
	}

	private static void AssertUnchanged(GameDocument before, GameDocument after, string method)
	{
		Assert.True(before.Status == after.Status, $"{method} changed the table's status");
		Assert.Equal(
			before.Players.Select(p => (p.Id, p.TeamIndex)),
			after.Players.Select(p => (p.Id, p.TeamIndex)));
	}

	/// <summary>
	/// The hub once had a <c>JoinGame(gameId)</c> that put ANY connection into a live match's
	/// group: no seat, no secret. It then received the table's chat as it was written, and a
	/// connection that had proved a seat at one table could use it to count as seated at another.
	/// Nothing in the client called it. The only way into a match's group is to prove a seat.
	/// </summary>
	[Fact]
	public void No_hub_method_lets_a_connection_into_a_match_without_a_seat()
	{
		var joinsByIdAlone = typeof(GameHub)
			.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
			.Where(method => method.Name.StartsWith("Join", StringComparison.Ordinal))
			.Where(method => method.GetParameters() is [{ ParameterType: var only }] && only == typeof(string))
			.Select(method => method.Name);

		Assert.Empty(joinsByIdAlone);
	}

	// ── One seat, two people at once ─────────────────────────────────────────

	[Fact]
	public async Task Two_people_taking_the_last_seat_at_the_same_instant_do_not_both_get_it()
	{
		var table = await TableAsync(seats: 4); // host, guest, bot: one seat left
		var slow = SlowReads.Over(table.Repository);
		var registry = new GameSessionRegistry(new FakeHubContext(), slow, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer());
		var store = new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider()),
			Path.Combine(Path.GetTempPath(), "corro_auth_" + Guid.NewGuid().ToString("N")));
		(GameHub Hub, FakeClients Clients) Connect(string connection)
		{
			var clients = new FakeClients();
			return (new GameHub(slow, new FakeGameServiceFactory(), new FakeAuctionTimer(), store,
				TestFixtures.NewPackageRestorer(), registry, NullLogger<GameHub>.Instance)
			{
				Clients = clients,
				Context = new FakeCallerContext(connection),
				Groups = new FakeGroupManager(),
			}, clients);
		}

		var first = Connect("c-first");
		var second = Connect("c-second");
		await Task.WhenAll(
			first.Hub.JoinGameLobby(new JoinGameRequest { GameId = GameId, PlayerName = "Carla", PlayerToken = "hat" }),
			second.Hub.JoinGameLobby(new JoinGameRequest { GameId = GameId, PlayerName = "Dani", PlayerToken = "car" }));

		var stored = await table.StoredAsync();
		Assert.Equal(4, stored.Players.Count);
		var errors = new[] { first.Clients.Caller.LastError(), second.Clients.Caller.LastError() };
		Assert.Single(errors, error => error is null);
		Assert.Single(errors, error => error == "GAME_FULL");
		// Whoever was told they are in really is.
		var seated = first.Clients.Caller.LastError() is null ? "Carla" : "Dani";
		Assert.Contains(stored.Players, player => player.Name == seated);
	}

	[Fact]
	public async Task Two_people_cannot_take_the_same_token_at_the_same_instant()
	{
		var table = await TableAsync(seats: 8);
		var slow = SlowReads.Over(table.Repository);
		var registry = new GameSessionRegistry(new FakeHubContext(), slow, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer());
		var store = new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider()),
			Path.Combine(Path.GetTempPath(), "corro_auth_" + Guid.NewGuid().ToString("N")));
		GameHub Connect(string connection) => new(slow, new FakeGameServiceFactory(), new FakeAuctionTimer(), store,
			TestFixtures.NewPackageRestorer(), registry, NullLogger<GameHub>.Instance)
		{
			Clients = new FakeClients(),
			Context = new FakeCallerContext(connection),
			Groups = new FakeGroupManager(),
		};

		await Task.WhenAll(
			Connect("c-first").JoinGameLobby(new JoinGameRequest { GameId = GameId, PlayerName = "Carla", PlayerToken = "hat" }),
			Connect("c-second").JoinGameLobby(new JoinGameRequest { GameId = GameId, PlayerName = "Dani", PlayerToken = "hat" }));

		Assert.Single((await table.StoredAsync()).Players, player => player.Token == "hat");
	}

	// ── The cached copy of a table that has already played ───────────────────

	[Fact]
	public async Task A_seat_taken_at_a_table_with_a_cached_document_survives_the_next_chat_line()
	{
		var table = await TableAsync();
		// What a table holds once it has played a match: its document stays cached.
		table.Registry.CacheDocument(GameId, await table.StoredAsync());
		var (hub, clients) = table.Connect("c-new");

		await hub.JoinGameLobby(new JoinGameRequest { GameId = GameId, PlayerName = "Carla", PlayerToken = "hat" });
		Assert.Null(clients.Caller.LastError());
		await table.Registry.AppendChatMessageAsync(GameId, new ChatMessage
		{
			Id = "m1", PlayerId = "host", PlayerName = "Ana", Text = "hello", SentAt = DateTime.UtcNow,
		});

		var stored = await table.StoredAsync();
		Assert.Contains(stored.Players, player => player.Name == "Carla");
		Assert.Single(stored.ChatMessages);
	}

	[Fact]
	public async Task A_change_made_to_the_store_behind_a_live_table_reaches_its_cached_copy()
	{
		var table = await TableAsync();
		var seated = (await table.StoredAsync()) with
		{
			Players = (await table.StoredAsync()).Players
				.Select(p => p.Id == "guest" ? p with { UserId = "absorbed" } : p).ToList(),
		};
		await table.Repository.UpdateGameAsync(seated);
		table.Registry.CacheDocument(GameId, seated);

		// What an account merge does: every seat of one account re-pointed, straight in the store.
		await table.Repository.ReassignSeatsAsync("absorbed", "survivor");
		await table.Registry.ReloadCachedDocumentsSeatingAsync("absorbed");
		// The next write on top of the cached copy must not put the old account back.
		await table.Registry.SetVoiceChatEnabledAsync(GameId, true);

		var guest = (await table.StoredAsync()).Players.Single(p => p.Id == "guest");
		Assert.Equal("survivor", guest.UserId);
	}

	[Fact]
	public async Task Asking_about_tables_that_do_not_exist_leaves_nothing_behind()
	{
		var table = await TableAsync();

		for (var i = 0; i < 200; i++)
		{
			Assert.Null(await table.Registry.MutateDocumentAsync("no-such-table-" + i, document => document));
			Assert.Null(await table.Registry.SetVoiceChatEnabledAsync("no-such-table-" + i, true));
		}

		Assert.Equal(0, table.Registry.DocumentGateCount);
	}

	[Fact]
	public async Task A_table_being_started_cannot_be_started_again_at_the_same_time()
	{
		var table = await TableAsync();
		var (hub, clients) = table.Connect("host-connection");
		table.Registry.AuthenticateConnection("host-connection", "host");
		table.Registry.MapConnectionToGame("host-connection", GameId);
		Assert.True(table.Registry.TryBeginStart(GameId)); // the first press, still at work

		await hub.StartGameLobby(new StartGameRequest { GameId = GameId, HostId = "host" });

		Assert.Equal("GAME_ALREADY_STARTED", clients.Caller.LastError());
		Assert.Equal(GameStatus.WaitingForPlayers, (await table.StoredAsync()).Status);
		// Once the first one is done the table can be started, or started again after a match.
		table.Registry.EndStart(GameId);
		Assert.True(table.Registry.TryBeginStart(GameId));
	}

	// ── Leaving ──────────────────────────────────────────────────────────────

	[Fact]
	public async Task Whoever_leaves_a_table_stops_being_seated_at_it()
	{
		var table = await TableAsync();
		var (hub, clients) = table.Connect("guest-connection");
		table.Registry.AuthenticateConnection("guest-connection", "guest");
		table.Registry.MapConnectionToGame("guest-connection", GameId);

		await hub.LeaveTable();

		Assert.Null(clients.Caller.LastError());
		Assert.True(clients.Group(GameId).Received("PlayerLeftTable"));
		Assert.False(table.Registry.IsAuthenticated("guest-connection", out _, out _));
		Assert.DoesNotContain("guest", table.Registry.ConnectedPlayerIds(GameId));
	}

	[Fact]
	public async Task Leaving_twice_does_not_announce_a_departure_by_nobody()
	{
		var table = await TableAsync();
		var first = table.Connect("guest-connection");
		await first.Hub.LeaveTableFromLobby(GameId, "guest", "guest-secret");
		Assert.True(first.Clients.Group(GameId).Received("PlayerLeftTable"));

		// The retried call, from the same browser.
		var again = table.Connect("guest-connection");
		await again.Hub.LeaveTableFromLobby(GameId, "guest", "guest-secret");

		Assert.False(again.Clients.Group(GameId).Received("PlayerLeftTable"));
		Assert.False(again.Clients.Group(GameId).Received("LobbyUpdated"));
	}

	// ── What an unauthenticated caller can learn about a table ───────────────

	[Fact]
	public async Task Describing_saved_tables_is_capped_and_ignores_what_is_not_an_id()
	{
		var table = await TableAsync();
		var (hub, _) = table.Connect("c1");
		var ids = Enumerable.Range(0, GameHub.MaxSavedGamesPerCall).Select(i => "missing" + i)
			.Append(GameId) // past the cap: never looked at
			.ToList();

		Assert.Empty(await hub.GetGamesInfo(ids));
		Assert.Empty(await hub.GetGamesInfo(new List<string> { "not an id", "../x", new string('A', 500) }));
		Assert.Single(await hub.GetGamesInfo(new List<string> { GameId }));
	}

	[Fact]
	public void A_table_id_is_too_long_to_sweep_and_an_invite_code_short_enough_to_dictate()
	{
		Assert.Equal(12, IdGenerator.GameId().Length);
		Assert.Equal(6, IdGenerator.InviteCode().Length);
		Assert.True(LobbyInput.IsIdentifier(IdGenerator.GameId()));
	}

	/// <summary>The real repository, with every read made slow enough for two callers to overlap.</summary>
	public class SlowReads : DispatchProxy
	{
		private IGameRepository _inner = null!;

		public static IGameRepository Over(IGameRepository inner)
		{
			var proxy = Create<IGameRepository, SlowReads>();
			((SlowReads)(object)proxy)._inner = inner;
			return proxy;
		}

		protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
		{
			var result = targetMethod!.Invoke(_inner, args);
			return targetMethod.Name == nameof(IGameRepository.LoadGameAsync)
				? Later((Task<GameDocument?>)result!)
				: result;
		}

		private static async Task<GameDocument?> Later(Task<GameDocument?> read)
		{
			var document = await read;
			await Task.Delay(40);
			return document;
		}
	}
}
