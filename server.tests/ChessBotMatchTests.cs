using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Chess;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>
/// The driver with a bot that takes TIME to decide, over real chess matches: one search at a time,
/// nothing lost while it thinks, nothing played once the match has moved on, and no table left
/// waiting when something fails.
/// </summary>
public class ChessBotMatchTests
{
	private static readonly BotOptions NoPause = new() { ActionDelay = TimeSpan.Zero };

	/// <summary>An engine whose every answer the test hands over.</summary>
	private sealed class ManualEngine : IChessEngine
	{
		private readonly object _lock = new();
		private readonly List<(ChessEngineRequest Request, TaskCompletionSource<ChessEngineResult> Reply)> _asked = new();
		private int _cancelled;

		public int Asked { get { lock (_lock) { return _asked.Count; } } }
		public int Cancelled => Volatile.Read(ref _cancelled);

		public Task<bool> IsReadyAsync(CancellationToken ct) => Task.FromResult(true);

		public Task<ChessEngineResult> SearchAsync(ChessEngineRequest request, CancellationToken ct)
		{
			var reply = new TaskCompletionSource<ChessEngineResult>(TaskCreationOptions.RunContinuationsAsynchronously);
			ct.Register(() =>
			{
				if (reply.TrySetCanceled(ct))
				{
					Interlocked.Increment(ref _cancelled);
				}
			});
			lock (_lock)
			{
				_asked.Add((request, reply));
			}

			return reply.Task;
		}

		public void Answer(int question, string move, int score = 0)
		{
			lock (_lock)
			{
				_asked[question].Reply.TrySetResult(new ChessEngineResult(move, score));
			}
		}

		public void Fail(int question, Exception error)
		{
			lock (_lock)
			{
				_asked[question].Reply.TrySetException(error);
			}
		}
	}

	private static async Task<GameService> StartAsync(bool botIsWhite = false)
	{
		var definition = new GameDefinition
		{
			Manifest = new Manifest
			{
				GameType = "chess",
				Players = new PlayersDef { Min = 2, Max = 2 },
				ChessRules = new ChessRulesConfig { White = "host" },
			},
		};
		var service = new GameService(new CorroRulebook(), new AuctionRulebook());
		await service.InitializeFromDefinitionAsync(new List<Player>
		{
			new() { Id = "ana", Name = "Ana", Token = "one" },
			new() { Id = "bot", Name = "Bot", Token = "two", IsBot = true, BotElo = 1500 },
		}, definition, hostId: botIsWhite ? "bot" : "ana");
		return service;
	}

	private static BotDriver Driver(IChessEngine engine, BotOptions? options = null)
		=> new(options ?? NoPause, overrides: new[] { new ChessBotPolicy(engine) });

	private static async Task PlayAsync(GameService service, string move)
	{
		var ply = service.GameState!.Chess!.Moves.Count;
		Assert.IsType<ChessActionResponse>(await service.ExecuteCommandAsync(
			new ChessMoveCommand { PlayerId = "ana", Move = move, Ply = ply }));
		await service.NotifyStateChangedAsync(); // as the hub does
	}

	private static int Played(GameService service) => service.GameState!.Chess!.Moves.Count;

	private static async Task UntilAsync(Func<bool> condition, string what)
	{
		var deadline = DateTime.UtcNow.AddSeconds(30);
		while (!condition() && DateTime.UtcNow < deadline)
		{
			await Task.Delay(10);
		}

		Assert.True(condition(), $"timed out waiting for: {what}");
	}

	[Fact]
	public async Task The_bot_answers_a_move_and_can_also_open_the_match()
	{
		var engine = new ScriptedChessEngine();
		engine.Enqueue(new[] { "e7e5" });
		var service = await StartAsync();
		Driver(engine).Attach("g", service);
		await PlayAsync(service, "e2e4");
		await UntilAsync(() => Played(service) == 2, "the bot's reply");
		Assert.Equal("ana", service.GameState!.CurrentTurn);
		Assert.Equal(1500, engine.Snapshot().LastRequest!.Elo);

		engine.Enqueue(new[] { "d2d4" });
		var opening = await StartAsync(botIsWhite: true);
		Driver(engine).Attach("g2", opening);
		await UntilAsync(() => Played(opening) == 1, "the bot's first move");
	}

	[Fact]
	public async Task Whatever_happens_while_it_thinks_there_is_only_one_search()
	{
		var engine = new ManualEngine();
		var service = await StartAsync();
		Driver(engine).Attach("g", service);
		await PlayAsync(service, "e2e4");
		await UntilAsync(() => engine.Asked == 1, "the search");

		// Somebody loses the connection and comes back: two events each.
		await service.SetPlayerConnectedAsync("ana", false);
		await service.SetPlayerConnectedAsync("ana", true);
		await Task.Delay(100);
		Assert.Equal(1, engine.Asked);

		engine.Answer(0, "e7e5");
		await UntilAsync(() => Played(service) == 2, "the bot's reply");
		await Task.Delay(100);
		Assert.Equal(1, engine.Asked);
		Assert.Equal(2, Played(service));
	}

	[Fact]
	public async Task An_offer_made_while_it_thinks_is_answered_and_then_it_moves()
	{
		var engine = new ManualEngine();
		var service = await StartAsync();
		Driver(engine).Attach("g", service);
		await PlayAsync(service, "e2e4");
		await UntilAsync(() => engine.Asked == 1, "the search");

		await service.ExecuteCommandAsync(new ChessOfferDrawCommand { PlayerId = "ana" });
		engine.Answer(0, "e7e5");

		// The finished search is dropped, the offer declined (move one is early) and the move
		// chosen again.
		await UntilAsync(() => engine.Asked == 2, "the second search");
		Assert.Null(service.GameState!.Chess!.DrawOfferedBy);
		Assert.Equal(1, Played(service));
		engine.Answer(1, "e7e5");
		await UntilAsync(() => Played(service) == 2, "the bot's reply");
	}

	[Fact]
	public async Task An_offer_on_the_players_own_turn_is_answered_without_moving()
	{
		var engine = new ManualEngine();
		var service = await StartAsync();
		Driver(engine).Attach("g", service);

		await service.ExecuteCommandAsync(new ChessOfferDrawCommand { PlayerId = "ana" });

		await UntilAsync(() => service.GameState!.Chess!.DrawOfferedBy == null, "the answer");
		Assert.Equal(0, engine.Asked);
		Assert.False(service.GameState!.IsGameOver);
	}

	[Fact]
	public async Task A_resignation_interrupts_the_search()
	{
		var engine = new ManualEngine();
		var service = await StartAsync();
		Driver(engine).Attach("g", service);
		await PlayAsync(service, "e2e4");
		await UntilAsync(() => engine.Asked == 1, "the search");

		await service.ExecuteCommandAsync(new DeclareBankruptcyCommand { PlayerId = "ana" });

		await UntilAsync(() => engine.Cancelled == 1, "the search to be cancelled");
		Assert.Equal("bot", service.GameState!.WinnerId);
		Assert.Equal(1, Played(service));
	}

	[Fact]
	public async Task Taking_the_table_down_interrupts_the_search_too()
	{
		var engine = new ManualEngine();
		var service = await StartAsync();
		Driver(engine).Attach("g", service);
		await PlayAsync(service, "e2e4");
		await UntilAsync(() => engine.Asked == 1, "the search");

		await service.EndGameAsync();

		await UntilAsync(() => engine.Cancelled == 1, "the search to be cancelled");
	}

	// Reported by reading, before chess existed: Start pressed again while the finished match was
	// still attached was ignored, and the bot of the new match never played.
	[Fact]
	public async Task A_rematch_started_at_once_gets_its_bot()
	{
		var engine = new ManualEngine();
		var driver = Driver(engine);
		var first = await StartAsync();
		driver.Attach("g", first);
		await PlayAsync(first, "e2e4");
		await UntilAsync(() => engine.Asked == 1, "the search of the first match");

		var second = await StartAsync();
		driver.Attach("g", second);
		await UntilAsync(() => engine.Cancelled == 1, "the first match to be let go");
		await PlayAsync(second, "d2d4");
		await UntilAsync(() => engine.Asked == 2, "the search of the second match");

		// The first match saying goodbye late does not take the second one with it.
		await first.EndGameAsync();
		driver.Attach("g", second); // already attached: no second search either
		engine.Answer(1, "d7d5");
		await UntilAsync(() => Played(second) == 2, "the bot to play the second match");
		Assert.Equal(1, Played(first));
		Assert.Equal(2, engine.Asked);
	}

	[Fact]
	public async Task An_engine_failure_never_stalls_the_match()
	{
		var engine = new ManualEngine();
		var service = await StartAsync();
		Driver(engine).Attach("g", service);
		await PlayAsync(service, "e2e4");
		await UntilAsync(() => engine.Asked == 1, "the search");

		engine.Fail(0, new ChessEngineException("gone"));

		await UntilAsync(() => Played(service) == 2, "the fallback move");
	}

	[Fact]
	public async Task A_pass_that_throws_is_repeated_a_few_times_and_then_left_alone_until_something_happens()
	{
		var engine = new ScriptedChessEngine(); // nothing scripted: every question throws
		var service = await StartAsync();
		Driver(engine).Attach("g", service);
		await PlayAsync(service, "e2e4");
		await UntilAsync(() => engine.Snapshot().Unscripted >= 3, "the retries");
		await Task.Delay(200);
		// One look and two retries; the command raises two pulses, so at most two such series.
		Assert.InRange(engine.Snapshot().Unscripted, 3, 6);

		engine.Enqueue(new[] { "e7e5" });
		await service.NotifyStateChangedAsync();
		await UntilAsync(() => Played(service) == 2, "the bot to recover");
	}

	/// <summary>Rejected until the state lets it: a command the server refuses twice.</summary>
	private sealed class StubbornPolicy : IBotPolicy
	{
		private int _tries;
		public int Tries => Volatile.Read(ref _tries);
		public required int RefusedTries { get; init; }
		public string GameType => "chess";

		public GameCommand? Decide(GameState view, string botId)
			=> view.CurrentTurn != botId ? null : new ChessMoveCommand
			{
				PlayerId = botId, Move = "e7e5", Ply = Interlocked.Increment(ref _tries) <= RefusedTries ? 99 : 1,
			};
	}

	[Theory]
	[InlineData(2, true)]
	[InlineData(1000, false)]
	public async Task A_refused_command_is_tried_again_but_never_forever(int refusedTries, bool plays)
	{
		var policy = new StubbornPolicy { RefusedTries = refusedTries };
		var service = await StartAsync();
		new BotDriver(NoPause, overrides: new[] { policy }).Attach("g", service);
		await service.ExecuteCommandAsync(new ChessMoveCommand { PlayerId = "ana", Move = "e2e4", Ply = 0 });

		await UntilAsync(() => policy.Tries >= 3, "the retries");
		await Task.Delay(200);
		Assert.Equal(3, policy.Tries);
		Assert.Equal(plays ? 2 : 1, Played(service));
	}

	[Fact]
	public async Task Thinking_happens_during_the_pause_and_the_pause_is_still_kept()
	{
		var engine = new ManualEngine();
		var service = await StartAsync();
		Driver(engine, new BotOptions { ActionDelay = TimeSpan.FromMilliseconds(400) }).Attach("g", service);
		var clock = System.Diagnostics.Stopwatch.StartNew();
		await PlayAsync(service, "e2e4");

		await UntilAsync(() => engine.Asked == 1, "the search");
		Assert.True(clock.ElapsedMilliseconds < 400, "the bot waited before thinking");
		engine.Answer(0, "e7e5");
		await UntilAsync(() => Played(service) == 2, "the bot's reply");
		Assert.True(clock.ElapsedMilliseconds >= 380, $"the bot answered after {clock.ElapsedMilliseconds} ms");
	}

	[StockfishFact]
	public async Task Two_real_engine_bots_play_a_whole_opening_through_the_command_pipeline()
	{
		await using var engine = new UciChessEngine(StockfishFactAttribute.Options, () => StockfishFactAttribute.EnginePath);
		var service = await StartAsync();
		service.GameState!.Players[0] = service.GameState.Players[0] with { IsBot = true, BotElo = 600 };
		Driver(engine).Attach("g", service);

		await UntilAsync(() => Played(service) >= 20 || service.GameState.IsGameOver, "twenty moves");
	}
}
