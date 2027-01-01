using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Chess;
using CorroServer.Services.Corro;
using CorroServer.Services.Rules;
using CorroServer.Services.Sounds;
using CorroServer.Tests.Doubles;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

/// <summary>Seating a bot in the waiting room: how strong it is, and when it cannot be seated.</summary>
public class GameHubBotTests
{
	private sealed record Lobby(GameHub Hub, FakeClients Clients, InMemoryGameRepository Repository, string Token) : IDisposable
	{
		public required CorroPackageStore Store { get; init; }
		public required GameSessionRegistry Registry { get; init; }

		/// <summary>Somebody else's connection to the same server.</summary>
		public required Func<string, (GameHub Hub, FakeClients Clients)> Connect { get; init; }

		public async Task<string> SeatedAsync()
			=> string.Join(',', (await Repository.LoadGameAsync("g1"))!.Players.Select(player => player.Name));

		public async Task JoinAsync(string name, string token)
		{
			var (hub, clients) = Connect(name);
			await hub.JoinGameLobby(new JoinGameRequest { GameId = "g1", PlayerName = name, PlayerToken = token });
			Assert.Null(clients.Caller.LastError());
		}

		public async Task<LobbyPlayer?> BotAsync()
			=> (await Repository.LoadGameAsync("g1"))!.Players.SingleOrDefault(player => player.IsBot);

		public Task AddAsync(int? elo = null)
			=> Hub.AddBot(new AddBotRequest { GameId = "g1", HostId = "host", Name = "Marvin", Elo = elo });

		public void Dispose() => Store.Release(Token);
	}

	private static async Task<Lobby> LobbyAsync(string board, IChessEngine? engine, int seats = 2)
	{
		var store = new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider()),
			Path.Combine(Path.GetTempPath(), "corro_bots_" + Guid.NewGuid().ToString("N")));
		var token = "staged-" + Guid.NewGuid().ToString("N");
		await store.StageFromDirectoryAsync(token, CorroTestPaths.PackageDir(board));
		store.SetOrigin(token, new PackageOrigin { ShippedId = board });
		var repository = new InMemoryGameRepository();
		await repository.CreateGameAsync(new GameDocument
		{
			Id = "game-g1", GameId = "g1", Status = GameStatus.WaitingForPlayers, HostId = "host",
			InviteCode = "INV", MaxPlayers = seats, PackageToken = token,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "host", Name = "Ana", Token = "none", IsHost = true, PlayerSecretId = "secret" },
			},
		});
		var registry = new GameSessionRegistry(new FakeHubContext(), repository, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer());
		var driver = new BotDriver(overrides: new[] { new ChessBotPolicy(engine) });
		(GameHub Hub, FakeClients Clients) Connect(string connection)
		{
			var clients = new FakeClients();
			return (new GameHub(repository, new FakeGameServiceFactory(), new FakeAuctionTimer(), store,
				TestFixtures.NewPackageRestorer(), registry, NullLogger<GameHub>.Instance, botDriver: driver)
			{
				Clients = clients,
				Context = new FakeCallerContext(connection),
				Groups = new FakeGroupManager(),
			}, clients);
		}

		var host = Connect("c1");
		// The host's connection has proved its seat, as it has in a real waiting room.
		registry.AuthenticateConnection("c1", "host");
		registry.MapConnectionToGame("c1", "g1");
		return new Lobby(host.Hub, host.Clients, repository, token) { Store = store, Registry = registry, Connect = Connect };
	}

	[Theory]
	[InlineData(null, 1200)]
	[InlineData(400, 400)]
	[InlineData(1850, 1850)]
	[InlineData(3190, 3190)]
	public async Task A_chess_bot_is_seated_with_the_strength_the_host_chose(int? asked, int seated)
	{
		using var lobby = await LobbyAsync("classic-chess", new ScriptedChessEngine());
		await lobby.AddAsync(asked);

		Assert.Null(lobby.Clients.Caller.LastError());
		var bot = await lobby.BotAsync();
		Assert.Equal(("Marvin", (int?)seated), (bot!.Name, bot.BotElo));
		// Everybody at the table may know it.
		Assert.Equal(seated, (await lobby.Repository.LoadGameAsync("g1"))!.Sanitized().Players.Single(p => p.IsBot).BotElo);
	}

	[Theory]
	[InlineData(399)]
	[InlineData(3191)]
	[InlineData(-1)]
	public async Task A_strength_nobody_offers_is_refused(int asked)
	{
		using var lobby = await LobbyAsync("classic-chess", new ScriptedChessEngine());
		await lobby.AddAsync(asked);

		Assert.Equal("BAD_BOT_STRENGTH", lobby.Clients.Caller.LastError());
		Assert.Null(await lobby.BotAsync());
	}

	[Fact]
	public async Task Without_an_engine_no_bot_only_pretends_to_be_strong()
	{
		using var lobby = await LobbyAsync("classic-chess", engine: null);
		await lobby.AddAsync(1500);

		Assert.Equal("BOT_ENGINE_UNAVAILABLE", lobby.Clients.Caller.LastError());
		Assert.Null(await lobby.BotAsync());
	}

	// docs/deployment.md recommends this to turn the engine off without a deployment.
	[Fact]
	public async Task A_program_that_is_no_engine_turns_chess_bots_off()
	{
		if (!File.Exists("/bin/false"))
		{
			return; // Windows
		}

		var options = new ChessEngineOptions { Path = "/bin/false" };
		await using var engine = new UciChessEngine(options, () => ChessEngineLocator.Find(options, development: true));
		using var lobby = await LobbyAsync("classic-chess", engine);
		for (var attempt = 0; attempt < 2; attempt++)
		{
			await lobby.AddAsync(1500);
			Assert.Equal("BOT_ENGINE_UNAVAILABLE", lobby.Clients.Caller.LastError());
		}

		Assert.Null(await lobby.BotAsync());
	}

	/// <summary>An engine that takes as long to start as the test wants.</summary>
	private sealed class SlowToStart : IChessEngine
	{
		public TaskCompletionSource Asked { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
		public TaskCompletionSource<bool> Ready { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

		public Task<bool> IsReadyAsync(CancellationToken ct)
		{
			Asked.TrySetResult();
			return Ready.Task;
		}

		public Task<ChessEngineResult> SearchAsync(ChessEngineRequest request, CancellationToken ct)
			=> throw new NotSupportedException();
	}

	/// <summary>Adds a bot, with <paramref name="meanwhile"/> happening while its engine starts.</summary>
	private static async Task AddSlowlyAsync(Lobby lobby, SlowToStart engine, Func<Task> meanwhile)
	{
		var adding = lobby.AddAsync(1500);
		await engine.Asked.Task.WaitAsync(TimeSpan.FromSeconds(30));
		await meanwhile();
		engine.Ready.SetResult(true);
		await adding;
	}

	[Fact]
	public async Task Whoever_takes_the_last_seat_while_the_engine_starts_keeps_it()
	{
		var engine = new SlowToStart();
		using var lobby = await LobbyAsync("classic-chess", engine);
		await AddSlowlyAsync(lobby, engine, () => lobby.JoinAsync("Berta", "two"));

		Assert.Equal("GAME_FULL", lobby.Clients.Caller.LastError());
		Assert.Equal("Ana,Berta", await lobby.SeatedAsync());
	}

	[Fact]
	public async Task What_changes_at_the_table_while_the_engine_starts_is_kept()
	{
		var engine = new SlowToStart();
		using var lobby = await LobbyAsync("classic-chess", engine);
		await AddSlowlyAsync(lobby, engine, async () =>
			await lobby.Repository.UpdateGameAsync((await lobby.Repository.LoadGameAsync("g1"))! with { Language = "es" }));

		Assert.Null(lobby.Clients.Caller.LastError());
		Assert.Equal("Ana,Marvin", await lobby.SeatedAsync());
		Assert.Equal("es", (await lobby.Repository.LoadGameAsync("g1"))!.Language);
	}

	[Theory]
	[InlineData("HOST_ONLY")]
	[InlineData("GAME_ALREADY_STARTED")]
	[InlineData("GAME_NOT_FOUND")]
	public async Task A_table_that_stopped_being_the_hosts_to_change_gets_no_bot(string error)
	{
		var engine = new SlowToStart();
		using var lobby = await LobbyAsync("classic-chess", engine);
		await AddSlowlyAsync(lobby, engine, async () =>
		{
			var game = (await lobby.Repository.LoadGameAsync("g1"))!;
			await (error switch
			{
				"HOST_ONLY" => lobby.Repository.UpdateGameAsync(game with { HostId = "somebody" }),
				"GAME_ALREADY_STARTED" => lobby.Repository.UpdateGameAsync(game with { Status = GameStatus.Active }),
				_ => (Task)lobby.Repository.DeleteGameAsync("g1"),
			});
		});

		Assert.Equal(error, lobby.Clients.Caller.LastError());
	}

	[Fact]
	public async Task Whoever_joins_after_a_bot_survives_the_next_change_to_the_table()
	{
		using var lobby = await LobbyAsync("great-route", engine: null, seats: 4);
		await lobby.AddAsync();
		await lobby.JoinAsync("Berta", "berta-token");

		await lobby.Registry.SetVoiceChatEnabledAsync("g1", true);

		Assert.Equal("Ana,Marvin,Berta", await lobby.SeatedAsync());
	}

	[Fact]
	public async Task Families_without_strengths_ignore_one_and_need_no_engine()
	{
		using var lobby = await LobbyAsync("great-route", engine: null);
		await lobby.AddAsync(5000);

		Assert.Null(lobby.Clients.Caller.LastError());
		Assert.Null((await lobby.BotAsync())!.BotElo);
	}

	[Theory]
	[InlineData(2, null)]
	[InlineData(3, "INVALID_LOBBY_REQUEST")]
	[InlineData(8, "INVALID_LOBBY_REQUEST")]
	public async Task A_table_has_as_many_seats_as_its_board_allows(int seats, string? error)
	{
		using var lobby = await LobbyAsync("classic-chess", engine: null);
		await lobby.Hub.CreateGameLobby(new CreateGameRequest
		{
			HostName = "Ana", HostToken = "one", Board = "Chess", PackageToken = lobby.Token, Language = "en", MaxPlayers = seats,
		});

		Assert.Equal(error, lobby.Clients.Caller.LastError());
	}

	[Fact]
	public async Task The_lobby_is_told_which_strengths_a_board_offers()
	{
		using var lobby = await LobbyAsync("classic-chess", engine: null);
		Assert.Equal(new BotStrengthRange(400, 3190, 10, 1200, 1320),
			PackageSummaries.For("t", lobby.Store.GetDefinition(lobby.Token)!).BotStrength);
		Assert.Null(PackageSummaries.For("t", new GameDefinition { Manifest = new Manifest { GameType = "track" } }).BotStrength);
	}

	[Fact]
	public void A_seats_strength_survives_storage()
	{
		var serializer = new SystemTextJsonCosmosSerializer();
		var game = new GameDocument
		{
			Id = "game-g", GameId = "g", Status = GameStatus.Active, HostId = "a", InviteCode = "INV",
			Players = new List<LobbyPlayer>
			{
				new() { Id = "a", Name = "Ana", Token = "one", PlayerSecretId = "s" },
				new() { Id = "b", Name = "Bot", Token = "two", PlayerSecretId = "", IsBot = true, BotElo = 1730 },
			},
			GameState = new GameState
			{
				GameType = "chess",
				Chess = ChessRulebook.CreateInitialState("a", "b"),
				Players = new List<Player>
				{
					TestFixtures.NewPlayer("a"), TestFixtures.NewPlayer("b") with { IsBot = true, BotElo = 1730 },
				},
			},
		};

		using var stream = serializer.ToStream(game);
		var back = serializer.FromStream<GameDocument>(stream);

		Assert.Equal(new int?[] { null, 1730 }, back.Players.Select(player => player.BotElo));
		Assert.Equal(new int?[] { null, 1730 }, back.GameState!.Players.Select(player => player.BotElo));
	}
}
