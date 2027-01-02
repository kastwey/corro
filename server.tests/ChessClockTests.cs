using System.Text.Json;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Chess;
using CorroServer.Services.Commands;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>The chess clock: the time control the host chose, whose time runs and since when, and
/// what happens when it runs out, on its own or crossed by a move or a draw offer.</summary>
public class ChessClockTests
{
	private static readonly DateTime Start = new(2026, 7, 24, 12, 0, 0, DateTimeKind.Utc);
	private static readonly CommandDispatcher Dispatcher = new(new CorroRulebook(), new AuctionRulebook());

	private static ChessState Timed(string clock = "5+3", string fen = ChessPosition.InitialFen)
	{
		var chess = ChessRulebook.CreateInitialState("ana", "berto", fen);
		chess.Clock = ChessClock.Create(new ChessRulesConfig { Clock = clock });
		return chess;
	}

	private static bool Play(ChessState chess, string uci, DateTime at)
	{
		ChessRulebook.Play(chess, ChessMove.Parse(uci)!.Value);
		return ChessClock.Press(chess, at);
	}

	private static GameContext Match(ChessState chess)
	{
		var state = TestFixtures.NewState(new[] { TestFixtures.NewPlayer("ana"), TestFixtures.NewPlayer("berto") });
		state.GameType = "chess";
		state.Chess = chess;
		state.CurrentTurn = ChessRulebook.PlayerToMove(chess);
		return TestFixtures.NewContext(state, chessRules: new ChessRulesConfig());
	}

	/// <summary>A match in which the player on turn has this much left.</summary>
	private static GameContext ShortOfTime(int milliseconds, string fen = ChessPosition.InitialFen)
	{
		var chess = Timed(fen: fen);
		chess.Clock = chess.Clock! with
		{
			WhiteMs = 10_000, BlackMs = 10_000, RunningSince = DateTime.UtcNow.AddMilliseconds(milliseconds - 10_000),
		};
		return Match(chess);
	}

	private static bool Heard(GameContext context, string playerId, string key)
		=> TestFixtures.Announcer(context).Has(AnnouncementAudience.Player, playerId, key);

	private static bool Everyone(GameContext context, string key)
		=> TestFixtures.Announcer(context).Sent.Any(sent => sent.Key == key);

	// ── The time control ─────────────────────────────────────────────────────

	[Theory]
	[InlineData("3+2", 3, 2)]
	[InlineData("30+20", 30, 20)]
	[InlineData("custom", 7, 1)]
	public void The_chosen_clock_says_minutes_and_increment(string clock, int minutes, int increment)
		=> Assert.Equal((minutes, increment), ChessClock.TimeControl(
			new ChessRulesConfig { Clock = clock, ClockMinutes = 7, ClockIncrement = 1 }));

	[Fact]
	public void Every_choice_the_engine_accepts_can_be_played()
	{
		foreach (var clock in HouseRuleCatalog.ChessClockChoices)
		{
			Assert.Equal(clock == "none", ChessClock.Create(new ChessRulesConfig { Clock = clock }) is null);
		}
	}

	[Fact]
	public void The_host_rules_are_applied_and_numbers_stay_in_range()
	{
		static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
		var rules = new ChessRulesConfig();
		rules = HouseRuleCatalog.ApplyChess(rules, "chessClock", Json("custom"));
		rules = HouseRuleCatalog.ApplyChess(rules, "chessClockMinutes", Json(100_000));
		rules = HouseRuleCatalog.ApplyChess(rules, "chessClockIncrement", Json(-4));
		Assert.Equal((180, 0), ChessClock.TimeControl(rules));
		Assert.Equal("custom", HouseRuleCatalog.ApplyChess(rules, "chessClock", Json("0+0")).Clock);
		Assert.Equal(180, HouseRuleCatalog.ApplyChess(rules, "chessClockMinutes", Json("many")).ClockMinutes);
		Assert.Equal(0, HouseRuleCatalog.ApplyChess(rules, "chessClockIncrement", Json("many")).ClockIncrement);
	}

	[Theory]
	[InlineData("7+7", 10, 5, "chessRules.clock ")]
	[InlineData("custom", 0, 5, "clockMinutes")]
	[InlineData("custom", 181, 5, "clockMinutes")]
	[InlineData("custom", 10, 61, "clockIncrement")]
	public void A_package_with_an_impossible_clock_is_refused(string clock, int minutes, int increment, string named)
	{
		var error = Assert.Throws<InvalidOperationException>(() => new ChessFamily().ValidateDefinition(new GameDefinition
		{
			Manifest = new Manifest
			{
				Players = new PlayersDef { Min = 2, Max = 2 },
				ChessRules = new ChessRulesConfig { Clock = clock, ClockMinutes = minutes, ClockIncrement = increment },
			},
			Cards = new List<CardDef>(),
		}));
		Assert.Contains(named, error.Message);
	}

	[Theory]
	[InlineData(null, null)]
	[InlineData("10+5", 600_000)]
	public void A_match_starts_with_the_clock_of_its_table(string? choice, int? each)
	{
		var chess = new ChessFamily().CreateGame(new FamilyStartContext
		{
			Players = new List<Player> { TestFixtures.NewPlayer("ana"), TestFixtures.NewPlayer("berto") },
			Definition = new GameDefinition { Manifest = new Manifest(), Cards = new List<CardDef>() },
			RuleValues = choice is null ? null : new() { ["chessClock"] = JsonSerializer.SerializeToElement(choice) },
		}).State.Chess!;
		Assert.Equal(each, chess.Clock?.WhiteMs);
		Assert.Equal(each, chess.Clock?.BlackMs);
		Assert.Null(chess.Clock?.RunningSince);
	}

	// ── Whose time runs ──────────────────────────────────────────────────────

	[Fact]
	public void The_clocks_wait_for_both_first_moves_and_then_run_for_whoever_is_to_move()
	{
		var chess = Timed();
		Assert.False(Play(chess, "e2e4", Start));
		Assert.Null(chess.Clock!.RunningSince);
		Assert.True(Play(chess, "e7e5", Start.AddMinutes(9)));

		var now = Start.AddMinutes(9).AddSeconds(20);
		Assert.Equal(280_000, ChessClock.RemainingMs(chess, white: true, now));
		Assert.Equal(300_000, ChessClock.RemainingMs(chess, white: false, now));

		Assert.False(Play(chess, "g1f3", now)); // running already
		Assert.Equal(283_000, chess.Clock.WhiteMs); // spent 20 seconds and gained 3
		Assert.Equal(290_000, ChessClock.RemainingMs(chess, white: false, now.AddSeconds(10)));
		Assert.Equal(283_000, ChessClock.RemainingMs(chess, white: true, now.AddSeconds(10)));
	}

	[Fact]
	public void The_move_that_ends_the_match_stops_the_clocks()
	{
		var chess = Timed();
		foreach (var move in new[] { "f2f3", "e7e5", "g2g4", "d8h4" })
		{
			Play(chess, move, Start);
		}

		Assert.Equal(ChessOutcome.Checkmate, chess.Outcome);
		Assert.Null(chess.Clock!.RunningSince);
		Assert.Null(new ChessFamily().RoundClock(new GameState { GameType = "chess", Chess = chess }));
	}

	[Fact]
	public void The_shared_countdown_ends_at_the_exact_moment_the_flag_falls()
	{
		var chess = Timed();
		chess.Clock = chess.Clock! with { WhiteMs = 4_250, RunningSince = Start };
		var round = new ChessFamily().RoundClock(new GameState { GameType = "chess", Chess = chess })!.Value;
		var deadline = Start.AddMilliseconds(4_250);
		Assert.Equal(deadline, round.StartedAt!.Value.AddSeconds(round.DurationSeconds));
		Assert.False(ChessClock.FlagFell(chess, deadline.AddMilliseconds(-1)));
		Assert.True(ChessClock.FlagFell(chess, deadline));
	}

	[Fact]
	public async Task A_match_loaded_back_begins_its_turn_again()
	{
		var context = ShortOfTime(-3_600_000);
		var service = new GameService(new CorroRulebook(), new AuctionRulebook());
		context.GameState.ContentId = "saved-match";
		await service.RestoreGameAsync(context.GameState);
		Assert.InRange(ChessClock.RemainingMs(service.GameState!.Chess!, white: true, DateTime.UtcNow), 8_000, 10_000);
	}

	// ── The flag falls ───────────────────────────────────────────────────────

	[Fact]
	public async Task Running_out_of_time_loses_the_match()
	{
		var context = ShortOfTime(-1);
		var expire = new ChessFamily().ExpireRoundCommand(context.GameState)!;
		var response = Assert.IsType<ChessActionResponse>(await Dispatcher.DispatchAsync(expire, context));

		Assert.True(response.GameEnded);
		Assert.True(context.GameState.IsGameOver);
		Assert.Equal(ChessOutcome.Timeout, context.GameState.Chess!.Outcome);
		Assert.Equal("berto", context.GameState.WinnerId);
		Assert.Equal(0, context.GameState.Chess.Clock!.WhiteMs);
		Assert.True(Everyone(context, "game.chess_timeout"));
		Assert.True(Everyone(context, "game.game_over"));
		Assert.False(Everyone(context, "game.chess_checkmate"));
	}

	[Fact]
	public async Task With_a_bare_king_across_the_board_it_is_a_draw_that_nobody_wins()
	{
		var context = ShortOfTime(-1, "7k/8/8/8/8/8/4Q3/4K3 w - - 0 1");
		await Dispatcher.DispatchAsync(new ChessExpireClockCommand { PlayerId = "ana" }, context);
		Assert.Equal(ChessOutcome.TimeoutDraw, context.GameState.Chess!.Outcome);
		Assert.Null(context.GameState.WinnerId);
		Assert.All(context.GameState.Players, player => Assert.Equal(1, player.FinishPlace));
		Assert.True(Everyone(context, "game.chess_draw_timeout"));
		Assert.False(Everyone(context, "game.game_over"));
	}

	[Fact]
	public async Task Nothing_sent_after_the_flag_fell_counts()
	{
		foreach (GameCommand late in new GameCommand[]
		{
			new ChessMoveCommand { PlayerId = "ana", Move = "e2e4", Ply = 0 },
			new ChessOfferDrawCommand { PlayerId = "ana" },
			new ChessAnswerDrawCommand { PlayerId = "ana", Accept = true },
		})
		{
			var context = ShortOfTime(-1);
			context.GameState.Chess!.DrawOfferedBy = "berto";
			Assert.Equal("timeout", Assert.IsType<ChessActionResponse>(await Dispatcher.DispatchAsync(late, context)).Action);
			Assert.Equal(ChessOutcome.Timeout, context.GameState.Chess.Outcome);
			Assert.Empty(context.GameState.Chess.Moves);
		}
	}

	[Fact]
	public async Task A_clock_with_time_left_is_not_ended()
	{
		var context = ShortOfTime(9_000);
		var response = await Dispatcher.DispatchAsync(new ChessExpireClockCommand { PlayerId = "ana" }, context);
		Assert.Equal("CHESS_TIME_REMAINING", Assert.IsType<ErrorResponse>(response).Code);
		Assert.False(context.GameState.IsGameOver);
	}

	[Fact]
	public async Task The_second_move_says_that_the_clocks_are_running_and_only_that_one()
	{
		var context = Match(Timed());
		foreach (var (move, spoken) in new[] { ("e2e4", 0), ("e7e5", 1), ("g1f3", 1) })
		{
			var chess = context.GameState.Chess!;
			await Dispatcher.DispatchAsync(new ChessMoveCommand
			{
				PlayerId = ChessRulebook.PlayerToMove(chess), Move = move, Ply = chess.Moves.Count,
			}, context);
			Assert.Equal(spoken, TestFixtures.Announcer(context).Sent.Count(sent => sent.Key == "game.chess_clock_started"));
		}
	}

	// ── What is left to mate with ────────────────────────────────────────────

	[Theory]
	[InlineData("4k3/8/8/8/8/8/8/4K3 w - - 0 1", false)]
	[InlineData("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", true)]
	[InlineData("4k3/8/8/8/8/8/4N3/4K3 w - - 0 1", false)]
	[InlineData("3qk3/8/8/8/8/8/4N3/4K3 w - - 0 1", false)] // a queen never smothers its own king for good
	[InlineData("3rk3/8/8/8/8/8/4N3/4K3 w - - 0 1", true)]
	[InlineData("4k3/8/8/8/8/8/3NN3/4K3 w - - 0 1", true)]
	[InlineData("3rk3/8/8/8/8/8/4B3/4K3 w - - 0 1", false)]
	[InlineData("4k3/4p3/8/8/8/8/4B3/4K3 w - - 0 1", true)]
	[InlineData("4k3/8/8/8/8/8/3BB3/4K3 w - - 0 1", true)]
	[InlineData("2b1k3/8/8/8/8/8/4B3/4K3 w - - 0 1", false)] // both on light squares
	public void Whether_white_could_still_mate(string fen, bool expected)
		=> Assert.Equal(expected, ChessPosition.FromFen(fen).CouldMate(white: true));

	// ── The bot ──────────────────────────────────────────────────────────────

	private static TimeSpan BotPause(ChessState chess, string botId)
		=> new ChessBotPolicy().PauseFor(new GameState { GameType = "chess", Chess = chess }, botId, TimeSpan.FromSeconds(3.5));

	[Fact]
	public void A_bot_hurries_only_when_its_own_clock_is_short()
	{
		Assert.Equal(3500, BotPause(Timed("none"), "ana").TotalMilliseconds);
		Assert.Equal(3500, BotPause(ShortOfTime(9_000).GameState.Chess!, "berto").TotalMilliseconds);

		var rich = Timed();
		rich.Clock = rich.Clock! with { RunningSince = DateTime.UtcNow };
		Assert.Equal(3500, BotPause(rich, "ana").TotalMilliseconds);

		// Three seconds left: a quarter of them at most, whatever the increment promises.
		Assert.InRange(BotPause(ShortOfTime(3_000).GameState.Chess!, "ana").TotalMilliseconds, 300, 750);
	}

	[Fact]
	public async Task The_engine_is_told_how_long_it_may_think()
	{
		var engine = new ScriptedChessEngine();
		engine.Enqueue(new[] { "e2e4" });
		var state = ShortOfTime(3_000).GameState;
		await new ChessBotPolicy(engine).DecideAsync(state, "ana", CancellationToken.None);
		Assert.InRange(engine.Snapshot().LastRequest!.MaxMoveTimeMs!.Value, 300, 750);
	}
}
