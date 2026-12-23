using CorroServer.Models;
using CorroServer.Services.Bots;
using CorroServer.Services.Chess;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>What the chess bot decides: with an engine, without one, and when somebody offers a draw.</summary>
public class ChessBotPolicyTests
{
	private const string LateEven = "4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 21";

	/// <summary>The bot plays Black; "ana" plays White.</summary>
	private static GameState View(string fen = ChessPosition.InitialFen, int? elo = 1500)
		=> new()
		{
			GameType = "chess",
			Chess = ChessRulebook.CreateInitialState("ana", "bot", fen),
			Players = new List<Player>
			{
				TestFixtures.NewPlayer("ana"),
				TestFixtures.NewPlayer("bot") with { IsBot = true, BotElo = elo },
			},
		};

	private static GameState After(GameState view, params string[] moves)
	{
		foreach (var move in moves)
		{
			ChessRulebook.Play(view.Chess!, ChessMove.Parse(move)!.Value);
		}

		return view;
	}

	private static GameState Offered(GameState view)
	{
		ChessRulebook.OfferDraw(view.Chess!, "ana");
		return view;
	}

	private static string? MoveOf(GameCommand? command) => Assert.IsType<ChessMoveCommand>(command).Move;

	private static bool Accepts(GameCommand? command) => Assert.IsType<ChessAnswerDrawCommand>(command).Accept;

	private static Task<GameCommand?> DecideAsync(IChessEngine engine, GameState view)
		=> new ChessBotPolicy(engine).DecideAsync(view, "bot", CancellationToken.None);

	private static ScriptedChessEngine Engine(string move, int score = 0)
	{
		var engine = new ScriptedChessEngine();
		engine.Enqueue(new[] { move }, score);
		return engine;
	}

	private sealed class BrokenEngine : IChessEngine
	{
		public Task<bool> IsReadyAsync(CancellationToken ct) => Task.FromResult(true);
		public Task<ChessEngineResult> SearchAsync(ChessEngineRequest request, CancellationToken ct)
			=> throw new ChessEngineException("broken");
	}

	[Fact]
	public void Chess_seats_bots_of_a_chosen_strength_and_the_other_families_do_not()
	{
		Assert.True(BotPolicies.Supports("chess"));
		var range = BotPolicies.StrengthFor("chess")!;
		Assert.Equal(new BotStrengthRange(400, 3190, 10, 1200, 1320), range);
		Assert.True(range.Accepts(400) && range.Accepts(3190));
		Assert.False(range.Accepts(399) || range.Accepts(3191));
		foreach (var family in new[] { "property", "race", "track", "journey", "shedding", "unknown", null })
		{
			Assert.Null(BotPolicies.StrengthFor(family));
		}
	}

	[Fact]
	public async Task Without_an_engine_it_is_not_ready_to_be_seated_but_the_other_bots_are()
	{
		Assert.False(await new ChessBotPolicy().IsReadyAsync(CancellationToken.None));
		Assert.True(await new ChessBotPolicy(new ScriptedChessEngine()).IsReadyAsync(CancellationToken.None));
		Assert.True(await BotPolicies.For("track")!.IsReadyAsync(CancellationToken.None));
	}

	[Fact]
	public async Task It_asks_for_a_move_at_its_own_strength_with_the_whole_history()
	{
		var engine = Engine("e7e5");
		var command = Assert.IsType<ChessMoveCommand>(await DecideAsync(engine, After(View(elo: 1730), "e2e4")));

		Assert.Equal(("bot", "e7e5", 1), (command.PlayerId, command.Move, command.Ply));
		var asked = engine.Snapshot().LastRequest!;
		Assert.Equal((ChessPosition.InitialFen, 1730), (asked.StartFen, asked.Elo));
		Assert.Equal(new[] { "e2e4" }, asked.Moves);
	}

	// The bot reads the live state without the command lock. Seen under load: the rival's move was in
	// the list but the legal moves were still the rival's, so the engine's reply looked illegal and a
	// strong bot played the emergency move instead.
	[Fact]
	public async Task A_rivals_move_caught_half_recorded_does_not_make_it_distrust_the_engine()
	{
		var before = View().Chess!;
		var view = After(View(), "e2e4");
		view.Chess = view.Chess! with { Fen = before.Fen, LegalMoves = before.LegalMoves };

		Assert.Equal("e7e5", MoveOf(await DecideAsync(Engine("e7e5"), view)));
		Assert.Equal(1, Assert.IsType<ChessMoveCommand>(new ChessBotPolicy().Decide(view, "bot")).Ply);
	}

	[Fact]
	public async Task A_mate_caught_before_the_outcome_is_recorded_asks_the_engine_nothing()
	{
		var view = After(View("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"), "a1a8");
		view.Chess!.Outcome = null;
		var engine = new ScriptedChessEngine();

		Assert.Null(await DecideAsync(engine, view));
		Assert.Null(new ChessBotPolicy().Decide(view, "bot"));
		Assert.Null(engine.Snapshot().LastRequest);
	}

	[Fact]
	public async Task A_seat_with_no_strength_recorded_plays_at_the_default()
	{
		var engine = Engine("e7e5");
		await DecideAsync(engine, After(View(elo: null), "e2e4"));
		Assert.Equal(1200, engine.Snapshot().LastRequest!.Elo);
	}

	[Fact]
	public async Task It_does_nothing_on_the_other_turn_nor_after_the_match()
	{
		var engine = new ScriptedChessEngine(); // asking it anything would throw
		Assert.Null(await DecideAsync(engine, View()));
		Assert.Null(new ChessBotPolicy().Decide(View(), "bot"));

		var resigned = After(View(), "e2e4");
		resigned.IsGameOver = true;
		Assert.Null(await DecideAsync(engine, resigned));
		var finished = Offered(After(View(), "e2e4"));
		ChessRulebook.Finish(finished.Chess!, ChessOutcome.Agreement);
		Assert.Null(await DecideAsync(engine, finished));
	}

	[Fact]
	public async Task A_broken_engine_or_an_illegal_answer_still_gets_a_legal_move_played()
	{
		foreach (var engine in new IChessEngine[] { new BrokenEngine(), Engine("e7e4") })
		{
			var view = After(View(), "e2e4");
			var move = MoveOf(await DecideAsync(engine, view));
			Assert.Contains(view.Chess!.LegalMoves, legal => legal.Uci == move);
		}
	}

	[Fact]
	public async Task Anything_that_is_not_an_engine_failure_is_not_hidden()
		// An unscripted question of an E2E scenario must be seen, not papered over.
		=> await Assert.ThrowsAsync<InvalidOperationException>(() => DecideAsync(new ScriptedChessEngine(), After(View(), "e2e4")));

	// ── The fallback player ──────────────────────────────────────────────────

	[Theory]
	[InlineData("r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1", "a8a1")] // mates
	[InlineData("4k3/8/2p5/3Q4/8/8/8/4K3 b - - 0 1", "c6d5")] // takes the hanging piece
	[InlineData("6k1/8/8/8/8/8/p7/6K1 b - - 0 1", "a2a1q")] // promotes, to the most valuable
	public void The_fallback_sees_mate_and_material(string fen, string expected)
		=> Assert.Equal(expected, MoveOf(new ChessBotPolicy().Decide(View(fen), "bot")));

	[Fact]
	public void The_fallback_does_not_trade_nine_points_for_five()
		=> Assert.NotEqual("d5d2", MoveOf(new ChessBotPolicy().Decide(View("4k3/8/8/3q4/8/8/3R4/4K3 b - - 0 1"), "bot")));

	[Fact]
	public void The_fallback_does_not_throw_a_won_match_away_by_stalemate()
	{
		// Qb3 or Qc2 would leave the king on a1 without a move.
		var view = View("8/8/8/8/3k4/8/2q5/K7 b - - 0 1");
		ChessRulebook.Play(view.Chess!, ChessMove.Parse(MoveOf(new ChessBotPolicy().Decide(view, "bot")))!.Value);
		Assert.Null(view.Chess!.Outcome);
	}

	// ── Draw offers ──────────────────────────────────────────────────────────

	[Fact]
	public async Task An_early_offer_is_declined_at_once_even_off_turn_and_without_the_engine()
	{
		Assert.False(Accepts(await DecideAsync(new ScriptedChessEngine(), Offered(View()))));
		Assert.False(Accepts(await DecideAsync(new ScriptedChessEngine(), Offered(View("4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 20")))));
	}

	[Theory]
	// White to move: the engine speaks for White, so the bot's opinion is the opposite.
	[InlineData("w", 30, true)]
	[InlineData("w", 0, true)]
	[InlineData("w", -1, false)]
	[InlineData("b", -30, true)]
	[InlineData("b", 0, true)]
	[InlineData("b", 1, false)]
	public async Task A_late_offer_is_accepted_only_when_the_bot_is_not_better(string turn, int score, bool accepted)
	{
		var view = Offered(View(LateEven.Replace(" w ", $" {turn} ")));
		Assert.Equal(accepted, Accepts(await DecideAsync(Engine("e8e7", score), view)));
	}

	[Theory]
	[InlineData(LateEven, true)]
	[InlineData("4k3/pppp4/8/8/8/8/PPP5/4K3 w - - 0 21", false)]
	[InlineData("4k3/pppp4/8/8/8/8/PPP5/4K3 w - - 0 20", false)]
	public async Task When_the_engine_fails_material_answers_the_offer(string fen, bool accepted)
		=> Assert.Equal(accepted, Accepts(await DecideAsync(new BrokenEngine(), Offered(View(fen)))));

	[Fact]
	public void Its_own_offer_is_not_for_it_to_answer()
	{
		var view = View();
		ChessRulebook.OfferDraw(view.Chess!, "bot");
		Assert.Null(new ChessBotPolicy().Decide(view, "bot"));
	}

	[Fact]
	public void A_decision_is_stale_once_the_position_or_the_offer_changed()
	{
		var policy = new ChessBotPolicy();
		var view = After(View(), "e2e4");
		var move = policy.Decide(view, "bot")!;
		Assert.True(policy.StillApplies(move, view, "bot"));

		Offered(view);
		Assert.False(policy.StillApplies(move, view, "bot")); // the offer deserves an answer first
		var answer = policy.Decide(view, "bot")!;
		Assert.True(policy.StillApplies(answer, view, "bot"));

		view.Chess!.DrawOfferedBy = null;
		Assert.False(policy.StillApplies(answer, view, "bot"));
		After(view, "e7e5");
		Assert.False(policy.StillApplies(move, view, "bot"));
		view.IsGameOver = true;
		Assert.False(policy.StillApplies(move, view, "bot"));
	}
}
