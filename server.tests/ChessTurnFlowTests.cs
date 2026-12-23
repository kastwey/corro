using System.Text.Json;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Commands;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>A chess match from its first move to every way it can end: seating, turns, the
/// spoken lines, draw offers, resignation and the refusals.</summary>
public class ChessTurnFlowTests
{
	private static readonly CommandDispatcher Dispatcher = new(new CorroRulebook(), new AuctionRulebook());

	private static GameContext Match(string fen = ChessPosition.InitialFen)
	{
		var state = TestFixtures.NewState(new[] { TestFixtures.NewPlayer("ana"), TestFixtures.NewPlayer("berto") });
		state.GameType = "chess";
		state.Chess = ChessRulebook.CreateInitialState("ana", "berto", fen);
		state.CurrentTurn = ChessRulebook.PlayerToMove(state.Chess);
		return TestFixtures.NewContext(state, chessRules: new ChessRulesConfig());
	}

	private static Task<ServerResponse> Send(GameContext context, GameCommand command)
		=> Dispatcher.DispatchAsync(command, context);

	private static Task<ServerResponse> Move(GameContext context, string uci)
	{
		var chess = context.GameState.Chess!;
		return Send(context, new ChessMoveCommand
		{
			PlayerId = ChessRulebook.PlayerToMove(chess), Move = uci, Ply = chess.Moves.Count,
		});
	}

	private static async Task Play(GameContext context, params string[] moves)
	{
		foreach (var uci in moves)
		{
			Assert.IsType<ChessActionResponse>(await Move(context, uci));
		}
	}

	private static string CodeOf(ServerResponse response) => Assert.IsType<ErrorResponse>(response).Code!;

	private static bool Heard(GameContext context, string playerId, string key)
		=> TestFixtures.Announcer(context).Has(AnnouncementAudience.Player, playerId, key);

	private static bool Everyone(GameContext context, string key)
		=> TestFixtures.Announcer(context).Sent.Any(sent => sent.Key == key);

	// ── Seating ──────────────────────────────────────────────────────────────

	private static GameState Start(string? white, params string[] order)
	{
		var players = order.Select(id => TestFixtures.NewPlayer(id)).ToList();
		players[^1] = players[^1] with { IsBot = true, BotElo = 1700 };
		return new ChessFamily().CreateGame(new FamilyStartContext
		{
			Players = players,
			Definition = new GameDefinition { Manifest = new Manifest(), Cards = new List<CardDef>() },
			HostId = "host",
			RuleValues = white is null ? null : new() { ["chessWhite"] = JsonSerializer.SerializeToElement(white) },
		}).State;
	}

	[Theory]
	[InlineData(null, "guest")]     // random keeps the order the lobby already shuffled
	[InlineData("random", "guest")]
	[InlineData("host", "host")]
	[InlineData("guest", "guest")]
	[InlineData("nonsense", "guest")] // a value the engine does not know keeps the default
	public void The_white_rule_decides_the_first_move(string? rule, string expectedWhite)
	{
		var state = Start(rule, "guest", "host");
		Assert.Equal(expectedWhite, state.Chess!.WhitePlayerId);
		Assert.Equal(expectedWhite, state.CurrentTurn);
		Assert.Equal(expectedWhite, state.Players[0].Id);
		Assert.NotEqual(state.Chess.WhitePlayerId, state.Chess.BlackPlayerId);
	}

	[Theory]
	[InlineData("host")]
	[InlineData("guest")]
	[InlineData("random")]
	public void Each_player_is_identified_by_the_colour_they_play(string rule)
	{
		var state = Start(rule, "guest", "host");
		Assert.Equal(ChessFamily.WhiteToken, state.Players.Single(player => player.Id == state.Chess!.WhitePlayerId).Token);
		Assert.Equal(ChessFamily.BlackToken, state.Players.Single(player => player.Id == state.Chess!.BlackPlayerId).Token);
	}

	[Fact]
	public void A_bot_keeps_its_strength_when_the_match_starts()
	{
		var bot = Start("host", "guest", "host").Players.Single(player => player.IsBot);
		Assert.Equal(1700, bot.BotElo);
	}

	[Theory]
	[InlineData(1)]
	[InlineData(3)]
	public void A_match_needs_exactly_two_players(int count)
		=> Assert.Throws<InvalidOperationException>(() => new ChessFamily().CreateGame(new FamilyStartContext
		{
			Players = Enumerable.Range(0, count).Select(i => TestFixtures.NewPlayer($"p{i}")).ToList(),
			Definition = new GameDefinition { Manifest = new Manifest(), Cards = new List<CardDef>() },
		}));

	private static Manifest ValidManifest() => new()
	{
		Players = new PlayersDef { Min = 2, Max = 2 },
	};

	private static void Validate(Manifest manifest)
		=> new ChessFamily().ValidateDefinition(new GameDefinition { Manifest = manifest, Cards = new List<CardDef>() });

	[Fact]
	public void The_manifest_is_validated()
	{
		Validate(ValidManifest());
		Assert.Throws<InvalidOperationException>(() => Validate(ValidManifest() with { Players = new PlayersDef { Min = 2, Max = 4 } }));
		Assert.Throws<InvalidOperationException>(() => Validate(ValidManifest() with { ChessRules = new ChessRulesConfig { White = "nobody" } }));
		Assert.Throws<InvalidOperationException>(() => Validate(ValidManifest() with { HouseRules = new List<HouseRuleDef> { new() { Id = "sheddingScoring" } } }));
	}

	// ── Moves and their voice ────────────────────────────────────────────────

	[Fact]
	public async Task A_move_passes_the_turn_and_tells_only_the_next_player()
	{
		var context = Match();
		await Play(context, "e2e4");
		Assert.Equal("berto", context.GameState.CurrentTurn);
		Assert.True(Heard(context, "ana", "game.chess_moved_self"));
		Assert.True(Heard(context, "berto", "game.turn_of_self"));
		Assert.False(Everyone(context, "game.turn_of"));
		var vars = TestFixtures.Announcer(context).Sent.First(sent => sent.Key == "game.chess_moved").Vars!;
		Assert.Equal(("game.chess_the_pawn", "e2", "e4"), (vars["piece"], vars["from"], vars["to"]));
	}

	[Theory]
	[InlineData("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1", "e4d5", "game.chess_captured")]
	[InlineData("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6", "game.chess_captured_en_passant")]
	[InlineData("7k/P7/8/8/8/8/8/K7 w - - 0 1", "a7a8q", "game.chess_promoted")]
	[InlineData("1r5k/P7/8/8/8/8/8/K7 w - - 0 1", "a7b8n", "game.chess_captured_and_promoted")]
	[InlineData("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "e1g1", "game.chess_castled_short")]
	[InlineData("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "e1c1", "game.chess_castled_long")]
	public async Task Each_kind_of_move_has_its_own_sentence(string fen, string uci, string key)
	{
		var context = Match(fen);
		await Play(context, uci);
		Assert.True(Everyone(context, key));
		Assert.True(Heard(context, "ana", key + "_self"));
	}

	[Fact]
	public async Task Check_is_said_to_the_player_who_must_answer_it()
	{
		var context = Match("4k3/8/8/8/8/8/8/R3K3 w - - 0 1");
		await Play(context, "a1a8");
		Assert.True(context.GameState.Chess!.InCheck);
		Assert.True(Heard(context, "berto", "game.chess_check_self"));
	}

	[Fact]
	public async Task Illegal_late_and_out_of_turn_moves_change_nothing()
	{
		var context = Match();
		Assert.Equal("CHESS_ILLEGAL_MOVE", CodeOf(await Move(context, "e2e5")));
		Assert.Equal("CHESS_ILLEGAL_MOVE", CodeOf(await Move(context, "rubbish")));
		Assert.Equal("NOT_YOUR_TURN", CodeOf(await Send(context, new ChessMoveCommand { PlayerId = "berto", Move = "e7e5", Ply = 0 })));
		Assert.Equal("CHESS_STALE_MOVE", CodeOf(await Send(context, new ChessMoveCommand { PlayerId = "ana", Move = "e2e4", Ply = 1 })));
		Assert.Empty(context.GameState.Chess!.Moves);
		Assert.Empty(TestFixtures.Announcer(context).Sent);
	}

	[Fact]
	public async Task Dice_have_no_place_and_another_family_command_cannot_wedge_the_match()
	{
		var context = Match();
		Assert.Equal("NO_DICE_IN_FAMILY", CodeOf(await Send(context, new RollDiceCommand { PlayerId = "ana" })));
		await Send(context, new EndTurnCommand { PlayerId = "ana" });
		await Play(context, "e2e4", "e7e5");
		Assert.Equal("ana", context.GameState.CurrentTurn);
	}

	// ── Endings ──────────────────────────────────────────────────────────────

	[Fact]
	public async Task Checkmate_names_the_winner()
	{
		var context = Match();
		await Play(context, "f2f3", "e7e5", "g2g4", "d8h4");
		var state = context.GameState;
		Assert.True(state.IsGameOver);
		Assert.Equal(("berto", "berto"), (state.WinnerId, state.WinnerName));
		Assert.Equal(ChessOutcome.Checkmate, state.Chess!.Outcome);
		Assert.Equal(new[] { 2, 1 }, state.Players.Select(player => player.FinishPlace));
		Assert.Empty(state.Chess.LegalMoves);
		Assert.True(Everyone(context, "game.chess_checkmate"));
		Assert.True(Heard(context, "berto", "game.game_over_self"));
		Assert.Equal("CHESS_NOT_PLAYING", CodeOf(await Move(context, "a2a3")));
	}

	[Theory]
	[InlineData("7k/8/6K1/8/8/8/8/5Q2 w - - 0 1", "f1f7", ChessOutcome.Stalemate, "game.chess_draw_stalemate")]
	[InlineData("4k3/8/8/8/8/8/3p4/4K3 w - - 0 1", "e1d2", ChessOutcome.InsufficientMaterial, "game.chess_draw_insufficient_material")]
	[InlineData("4k3/8/8/8/8/8/P7/4K3 w - - 99 80", "e1d1", ChessOutcome.FiftyMoves, "game.chess_draw_fifty_moves")]
	public async Task The_position_can_draw_the_match(string fen, string uci, string outcome, string key)
	{
		var context = Match(fen);
		await Play(context, uci);
		AssertDrawn(context, outcome, key);
	}

	[Fact]
	public async Task A_mate_on_the_hundredth_halfmove_still_wins()
	{
		var context = Match("7k/8/6K1/8/8/8/8/R7 w - - 99 80");
		await Play(context, "a1a8");
		Assert.Equal(ChessOutcome.Checkmate, context.GameState.Chess!.Outcome);
		Assert.Equal("ana", context.GameState.WinnerId);
	}

	[Fact]
	public async Task The_third_repetition_draws()
	{
		var context = Match();
		await Play(context, "g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1");
		Assert.False(context.GameState.IsGameOver);
		await Play(context, "f6g8");
		AssertDrawn(context, ChessOutcome.Repetition, "game.chess_draw_repetition");
	}

	[Fact]
	public async Task Losing_castling_rights_makes_a_different_position()
	{
		var context = Match("r3k2r/p7/8/8/8/8/P7/R3K2R w KQkq - 0 1");
		await Play(context, "h1g1", "h8g8", "g1h1", "g8h8", "h1g1", "h8g8", "g1h1", "g8h8");
		Assert.False(context.GameState.IsGameOver); // twice without the rights, once with them
	}

	private static void AssertDrawn(GameContext context, string outcome, string key)
	{
		var state = context.GameState;
		Assert.True(state.IsGameOver);
		Assert.Null(state.WinnerId);
		Assert.Null(state.WinnerName);
		Assert.Equal(outcome, state.Chess!.Outcome);
		Assert.All(state.Players, player => Assert.Equal((1, PlayerStatus.Finished), (player.FinishPlace, player.Status)));
		Assert.True(Everyone(context, key));
		Assert.False(Everyone(context, "game.game_over")); // it would name a winner
	}

	// ── Draw offers ──────────────────────────────────────────────────────────

	private static Task<ServerResponse> Offer(GameContext context, string who)
		=> Send(context, new ChessOfferDrawCommand { PlayerId = who });

	private static Task<ServerResponse> Answer(GameContext context, string who, bool accept)
		=> Send(context, new ChessAnswerDrawCommand { PlayerId = who, Accept = accept });

	[Fact]
	public async Task An_accepted_offer_draws()
	{
		var context = Match();
		Assert.IsType<ChessActionResponse>(await Offer(context, "berto")); // out of turn is fine
		Assert.True(Heard(context, "berto", "game.chess_draw_offered_self"));
		Assert.IsType<ChessActionResponse>(await Answer(context, "ana", accept: true));
		AssertDrawn(context, ChessOutcome.Agreement, "game.chess_draw_agreement");
		Assert.Null(context.GameState.Chess!.DrawOfferedBy);
	}

	[Theory]
	[InlineData("ana", "berto")]
	[InlineData("berto", "ana")]
	public async Task Two_offers_that_cross_agree_the_draw(string first, string second)
	{
		var context = Match();
		await Offer(context, first);
		Assert.True(Assert.IsType<ChessActionResponse>(await Offer(context, second)).GameEnded);
		AssertDrawn(context, ChessOutcome.Agreement, "game.chess_draw_agreement");
	}

	[Fact]
	public async Task A_declined_offer_cannot_be_repeated_until_that_player_moves()
	{
		var context = Match();
		await Offer(context, "ana");
		Assert.Equal("CHESS_NO_DRAW_OFFER", CodeOf(await Answer(context, "ana", accept: true)));
		await Answer(context, "berto", accept: false);
		Assert.False(context.GameState.IsGameOver);
		Assert.Equal("CHESS_DRAW_ALREADY_OFFERED", CodeOf(await Offer(context, "ana")));
		await Play(context, "e2e4");
		Assert.IsType<ChessActionResponse>(await Offer(context, "ana"));
	}

	[Fact]
	public async Task Playing_on_declines_the_rival_offer_but_keeps_your_own()
	{
		var context = Match();
		await Offer(context, "ana");
		await Play(context, "e2e4");
		Assert.Equal("ana", context.GameState.Chess!.DrawOfferedBy);
		await Play(context, "e7e5");
		Assert.Null(context.GameState.Chess.DrawOfferedBy);
		Assert.True(Heard(context, "berto", "game.chess_draw_declined_self"));
		Assert.Equal("CHESS_NO_DRAW_OFFER", CodeOf(await Answer(context, "berto", accept: true)));
	}

	// ── Resigning, wire and persistence ──────────────────────────────────────

	[Fact]
	public async Task Leaving_resigns_and_the_opponent_wins()
	{
		var context = Match();
		await Send(context, new DeclareBankruptcyCommand { PlayerId = "ana" });
		Assert.True(context.GameState.IsGameOver);
		Assert.Equal("berto", context.GameState.WinnerId);
		Assert.True(Heard(context, "ana", "game.chess_resigned_self"));
		Assert.Equal("CHESS_NOT_PLAYING", CodeOf(await Move(context, "e2e4")));
	}

	/// <summary>A resignation sent while the match was ending arrives once it has: it changes
	/// nothing and nobody hears anything.</summary>
	private static async Task AssertTooLateToResign(GameContext context, string who)
	{
		static string Snapshot(GameContext context) => JsonSerializer.Serialize(context.GameState);
		var before = Snapshot(context);
		var spoken = TestFixtures.Announcer(context).Sent.Count;

		Assert.Equal("GAME_OVER", CodeOf(await Send(context, new DeclareBankruptcyCommand { PlayerId = who })));

		Assert.Equal(before, Snapshot(context));
		Assert.Equal(spoken, TestFixtures.Announcer(context).Sent.Count);
	}

	[Fact]
	public async Task A_resignation_after_the_agreement_leaves_the_draw_alone()
	{
		var context = Match();
		await Offer(context, "berto");
		await Answer(context, "ana", accept: true);
		await AssertTooLateToResign(context, "berto");
		AssertDrawn(context, ChessOutcome.Agreement, "game.chess_draw_agreement");
	}

	[Fact]
	public async Task A_resignation_after_the_mate_changes_no_place()
	{
		var context = Match();
		await Play(context, "f2f3", "e7e5", "g2g4", "d8h4");
		await AssertTooLateToResign(context, "ana");
		Assert.Equal(new[] { 2, 1 }, context.GameState.Players.Select(player => player.FinishPlace));
	}

	[Theory]
	[InlineData("berto")] // both resigned at once
	[InlineData("ana")]   // or one of them twice
	public async Task Only_the_first_resignation_counts(string second)
	{
		var context = Match();
		await Send(context, new DeclareBankruptcyCommand { PlayerId = "ana" });
		await AssertTooLateToResign(context, second);
		Assert.Equal("berto", context.GameState.WinnerId);
		Assert.False(context.GameState.Players[1].IsBankrupt);
	}

	[Fact]
	public async Task A_restored_match_continues_from_the_same_position()
	{
		var context = Match();
		await Play(context, "e2e4", "a7a6", "e4e5", "d7d5");
		var json = JsonSerializer.Serialize(context.GameState, new JsonSerializerOptions(JsonSerializerDefaults.Web));
		var restored = JsonSerializer.Deserialize<GameState>(json, new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
		var resumed = TestFixtures.NewContext(restored, chessRules: new ChessRulesConfig());
		await Play(resumed, "e5d6");
		Assert.True(Everyone(resumed, "game.chess_captured_en_passant"));
	}

	[Fact]
	public void The_effective_rules_survive_a_restore()
	{
		var state = Start("host", "guest", "host");
		var runtime = Assert.IsType<ChessRuntime>(new ChessFamily().RuntimeFromState(state));
		Assert.Equal("host", runtime.Rules.White);
		Assert.True(new ChessFamily().SnapshotCarriesRules);
	}

	[Fact]
	public void The_legal_moves_travel_in_both_notations()
	{
		var chess = ChessRulebook.CreateInitialState("ana", "berto");
		Assert.Equal(20, chess.LegalMoves.Count);
		Assert.Contains(new ChessMoveOption { Uci = "g1f3", San = "Nf3" }, chess.LegalMoves);
	}
}
