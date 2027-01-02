using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Rules;
using CorroServer.Services.Sounds;
using CorroServer.Tests.Doubles;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

/// <summary>
/// How a match's content reaches a seat through the hub: pushed once when the match starts, ahead
/// of its first state, and handed over on request to a seat that missed that.
/// </summary>
public class MatchContentHubTests
{
	private const string GameId = "g1";

	/// <summary>Everything any client target was sent, in the order it was sent.</summary>
	private sealed class SentLog : ISingleClientProxy
	{
		public List<(string Method, object? Payload)> Sent { get; } = new();

		public IEnumerable<T> Payloads<T>(string method)
			=> Sent.Where(sent => sent.Method == method).Select(sent => sent.Payload).OfType<T>();

		public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default)
		{
			lock (Sent)
			{
				Sent.Add((method, args.FirstOrDefault()));
			}
			return Task.CompletedTask;
		}

		public Task<T> InvokeCoreAsync<T>(string method, object?[] args, CancellationToken cancellationToken = default)
			=> throw new NotSupportedException();
	}

	/// <summary>One log behind every target, for the hub and for the registry alike: the order
	/// under test is the order in which the server hands messages to SignalR.</summary>
	private sealed class LoggedClients(SentLog log) : IHubCallerClients, IHubClients, IHubContext<GameHub>
	{
		ISingleClientProxy IHubCallerClients.Caller => log;
		ISingleClientProxy IHubCallerClients.Client(string connectionId) => log;
		ISingleClientProxy IHubClients.Client(string connectionId) => log;
		IClientProxy IHubCallerClients<IClientProxy>.Caller => log;
		IClientProxy IHubCallerClients<IClientProxy>.Others => log;
		IClientProxy IHubCallerClients<IClientProxy>.OthersInGroup(string groupName) => log;
		IClientProxy IHubClients<IClientProxy>.All => log;
		IClientProxy IHubClients<IClientProxy>.AllExcept(IReadOnlyList<string> excludedConnectionIds) => log;
		IClientProxy IHubClients<IClientProxy>.Client(string connectionId) => log;
		IClientProxy IHubClients<IClientProxy>.Clients(IReadOnlyList<string> connectionIds) => log;
		IClientProxy IHubClients<IClientProxy>.Group(string groupName) => log;
		IClientProxy IHubClients<IClientProxy>.GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => log;
		IClientProxy IHubClients<IClientProxy>.Groups(IReadOnlyList<string> groupNames) => log;
		IClientProxy IHubClients<IClientProxy>.User(string userId) => log;
		IClientProxy IHubClients<IClientProxy>.Users(IReadOnlyList<string> userIds) => log;

		IHubClients IHubContext<GameHub>.Clients => this;
		IGroupManager IHubContext<GameHub>.Groups { get; } = new FakeGroupManager();
	}

	private sealed record Table(GameHub Host, SentLog Log, InMemoryGameRepository Repository,
		GameSessionRegistry Registry, Func<string, GameHub> Connect) : IDisposable
	{
		public required CorroPackageStore Store { get; init; }
		public required string Token { get; init; }

		public Task StartAsync() => Host.StartGameLobby(new StartGameRequest { GameId = GameId, HostId = "host" });

		public IGameService Match()
		{
			Assert.True(Registry.TryGetService(GameId, out var service));
			return service;
		}

		public void Dispose() => Store.Release(Token);
	}

	/// <summary>A waiting table of two proved seats over a real package, real game services and
	/// the real registry. Only SignalR itself is stood in for.</summary>
	private static async Task<Table> TableAsync(string board)
	{
		var store = new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider()),
			Path.Combine(Path.GetTempPath(), "corro_content_" + Guid.NewGuid().ToString("N")));
		var token = "staged-" + Guid.NewGuid().ToString("N");
		await store.StageFromDirectoryAsync(token, CorroTestPaths.PackageDir(board));
		store.SetOrigin(token, new PackageOrigin { ShippedId = board });
		var repository = new InMemoryGameRepository();
		await repository.CreateGameAsync(new GameDocument
		{
			Id = "game-" + GameId, GameId = GameId, Status = GameStatus.WaitingForPlayers, HostId = "host",
			InviteCode = "INV", MaxPlayers = 2, PackageToken = token,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "host", Name = "Ana", Token = "disc", IsHost = true, PlayerSecretId = "host-secret" },
				new() { Id = "guest", Name = "Berto", Token = "star", PlayerSecretId = "guest-secret" },
			},
		});

		var log = new SentLog();
		var clients = new LoggedClients(log);
		var registry = new GameSessionRegistry(clients, repository, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer());
		var factory = new GameServiceFactory(new CorroRulebook(), new AuctionRulebook(), new SystemRandomSource(),
			NullLoggerFactory.Instance, new RoundBreakOptions());
		GameHub Connect(string connection) => new(repository, factory, new FakeAuctionTimer(), store,
			TestFixtures.NewPackageRestorer(), registry, NullLogger<GameHub>.Instance)
		{
			Clients = clients,
			Context = new FakeCallerContext(connection),
			Groups = new FakeGroupManager(),
		};

		foreach (var seat in new[] { "host", "guest" })
		{
			registry.AuthenticateConnection(seat + "-connection", seat);
			registry.MapConnectionToGame(seat + "-connection", GameId);
		}
		return new Table(Connect("host-connection"), log, repository, registry, Connect) { Store = store, Token = token };
	}

	[Theory]
	[InlineData("four-colours")]     // a family that sends each seat its own state
	[InlineData("galactic-empire")]  // the property family: squares in the content, what happened to them in the state
	[InlineData("snakes-and-ladders")] // a family that hides nothing: one state for the whole table
	public async Task Starting_a_match_sends_its_content_before_its_first_state(string board)
	{
		using var table = await TableAsync(board);

		await table.StartAsync();

		Assert.DoesNotContain(table.Log.Sent, sent => sent.Method == "Error");
		var order = table.Log.Sent.Select(sent => sent.Method).ToList();
		Assert.Equal(1, order.Count(method => method == "MatchContent"));
		Assert.InRange(order.IndexOf("MatchContent"), 0, order.IndexOf("GameStateChanged") - 1);

		var live = table.Match().GameState!;
		var content = Assert.Single(table.Log.Payloads<MatchContentMessage>("MatchContent"));
		Assert.Equal(live.ContentId, content.ContentId);
		Assert.Equal(live.Tokens, content.Content.Tokens);
		Assert.Equal(live.Squares.Count, content.Content.Squares.Count);
		// Every state that followed names that content and carries none of it.
		var states = table.Log.Payloads<GameState>("GameStateChanged").ToList();
		Assert.NotEmpty(states);
		Assert.All(states, state =>
		{
			Assert.Equal(content.ContentId, state.ContentId);
			Assert.Null(state.Tokens);
			Assert.Null(state.Squares);
		});
		// The document that announces the start no longer carries a second copy of the match.
		Assert.Null(Assert.Single(table.Log.Payloads<StartGameResponse>("GameStarted")).Game.GameState);
	}

	[Fact]
	public async Task A_seat_that_missed_the_start_is_given_the_content_of_its_own_match_on_request()
	{
		using var table = await TableAsync("four-colours");
		await table.StartAsync();
		var live = table.Match().GameState!;

		var answer = await table.Connect("guest-connection").GetMatchContent();

		Assert.Equal(live.ContentId, answer!.ContentId);
		Assert.Equal(live.SheddingDeck, answer.Content.SheddingDeck);
		Assert.Equal(live.SheddingRules, answer.Content.SheddingRules);
	}

	[Fact]
	public async Task A_connection_that_proved_no_seat_is_given_no_content()
	{
		using var table = await TableAsync("four-colours");
		await table.StartAsync();

		// It knows nothing the method could be asked with: there is no game id to guess.
		Assert.Null(await table.Connect("stranger-connection").GetMatchContent());
	}

	[Fact]
	public async Task A_table_at_rest_has_no_content_to_give()
	{
		using var table = await TableAsync("four-colours");

		Assert.Null(await table.Host.GetMatchContent()); // before its first match

		await table.StartAsync();
		var match = table.Match();
		match.GameState!.IsGameOver = true;
		await table.Registry.CleanupIfGameOverAsync(GameId, match);

		Assert.Null(await table.Host.GetMatchContent()); // and after it
	}

	[Fact]
	public async Task A_rematch_is_told_apart_from_the_match_before_it()
	{
		using var table = await TableAsync("four-colours");
		await table.StartAsync();
		var first = table.Match();
		var firstId = first.GameState!.ContentId;
		first.GameState.IsGameOver = true;
		await table.Registry.CleanupIfGameOverAsync(GameId, first);

		await table.StartAsync();

		var secondId = (await table.Host.GetMatchContent())!.ContentId;
		Assert.False(string.IsNullOrEmpty(firstId));
		Assert.NotEqual(firstId, secondId);
		Assert.Equal(new[] { firstId, secondId },
			table.Log.Payloads<MatchContentMessage>("MatchContent").Select(message => message.ContentId));
		// What the table is told of the match that ended names the OLD content and carries none.
		var ended = Assert.Single(table.Log.Payloads<GameDocument>("MatchEnded"));
		Assert.Null(ended.GameState);
		Assert.Equal(firstId, ended.LastMatch!.ContentId);
		Assert.Null(ended.LastMatch.SheddingDeck);
	}

	[Fact]
	public async Task A_seat_that_joins_a_running_match_is_sent_a_state_without_the_content()
	{
		using var table = await TableAsync("galactic-empire");
		await table.StartAsync();
		var live = table.Match().GameState!;
		live.Squares[1].OwnerId = "guest";
		table.Log.Sent.Clear();

		await table.Connect("guest-second-device").JoinGameWithAuth(GameId, "guest", "guest-secret");

		Assert.DoesNotContain(table.Log.Sent, sent => sent.Method is "Error" or "MatchContent");
		var joined = table.Log.Payloads<GameState>("GameStateChanged").Last();
		Assert.Equal(live.ContentId, joined.ContentId);
		Assert.Null(joined.Squares);
		Assert.Equal(new[] { new SquareState(1, "guest", 0, 0, false) }, joined.SquareStates);
		// The match itself is untouched by having been sent.
		Assert.Equal(40, live.Squares.Count);
	}

	[Fact]
	public async Task A_saved_match_that_names_no_content_is_not_restored()
	{
		// A match saved before content had an id cannot be read by any client. It is refused like a
		// table with no snapshot at all, and nothing is registered for it.
		using var table = await TableAsync("four-colours");
		var stored = (await table.Repository.LoadGameAsync(GameId))!;
		await table.Repository.UpdateGameAsync(stored with
		{
			Status = GameStatus.Active,
			GameState = TestFixtures.NewState(new[] { TestFixtures.NewPlayer("host"), TestFixtures.NewPlayer("guest") }),
		});

		await table.Connect("host-connection").JoinGameWithAuth(GameId, "host", "host-secret");

		Assert.Contains(("Error", (object?)"GAME_RESTORE_FAILED"), table.Log.Sent);
		Assert.False(table.Registry.HasService(GameId));
		Assert.DoesNotContain(table.Log.Sent, sent => sent.Method == "GameStateChanged");
	}
}
