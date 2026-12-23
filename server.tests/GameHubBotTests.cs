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

		public async Task<LobbyPlayer?> BotAsync()
			=> (await Repository.LoadGameAsync("g1"))!.Players.SingleOrDefault(player => player.IsBot);

		public Task AddAsync(int? elo = null)
			=> Hub.AddBot(new AddBotRequest { GameId = "g1", HostId = "host", Name = "Marvin", Elo = elo });

		public void Dispose() => Store.Release(Token);
	}

	private static async Task<Lobby> LobbyAsync(string board, IChessEngine? engine)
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
			InviteCode = "INV", MaxPlayers = 2, PackageToken = token,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "host", Name = "Ana", Token = "none", IsHost = true, PlayerSecretId = "secret" },
			},
		});
		var clients = new FakeClients();
		var hub = new GameHub(repository, new FakeGameServiceFactory(), new FakeAuctionTimer(), store,
			TestFixtures.NewPackageRestorer(),
			new GameSessionRegistry(new FakeHubContext(), repository, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer()),
			NullLogger<GameHub>.Instance,
			botDriver: new BotDriver(overrides: new[] { new ChessBotPolicy(engine) }))
		{
			Clients = clients,
			Context = new FakeCallerContext("c1"),
			Groups = new FakeGroupManager(),
		};
		return new Lobby(hub, clients, repository, token) { Store = store };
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
