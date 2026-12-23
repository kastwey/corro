using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>
/// The movement rules of chess, proven first with perft: counting every leaf of the move tree
/// and comparing against the published numbers catches any wrong or missing move, including the
/// castling, en-passant, promotion and pin corners that hand-written cases tend to miss.
/// </summary>
public class ChessPositionTests
{
	private static ChessPosition At(string fen) => ChessPosition.FromFen(fen);

	private static ChessMove Move(string uci) => ChessMove.Parse(uci)!.Value;

	private static ChessPosition After(string fen, params string[] moves)
		=> moves.Aggregate(At(fen), (position, uci) => position.Play(Move(uci)));

	private static long Perft(ChessPosition position, int depth)
		=> depth == 1
			? position.LegalMoves.Count
			: position.LegalMoves.Sum(move => Perft(position.Play(move), depth - 1));

	// The six reference positions of the Chess Programming Wiki's "Perft Results".
	[Theory]
	[InlineData(ChessPosition.InitialFen, 4, 197_281)]
	[InlineData("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 3, 97_862)]
	[InlineData("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 4, 43_238)]
	[InlineData("r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 3, 9_467)]
	[InlineData("rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", 3, 62_379)]
	[InlineData("r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", 3, 89_890)]
	public void Perft_MatchesThePublishedCounts(string fen, int depth, long expected)
		=> Assert.Equal(expected, Perft(At(fen), depth));

	[Theory]
	[InlineData(ChessPosition.InitialFen)]
	[InlineData("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 7 42")]
	public void Fen_RoundTrips(string fen) => Assert.Equal(fen, At(fen).ToFen());

	[Theory]
	[InlineData("")]
	[InlineData("8/8/8/8/8/8/8/8 w - - 0 1")]
	[InlineData("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1")]
	[InlineData("rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")]
	[InlineData("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1")]
	[InlineData("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQxq - 0 1")]
	[InlineData("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e3 0 1")]
	[InlineData("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - x 1")]
	[InlineData("P3k3/8/8/8/8/8/8/4K3 w - - 0 1")]
	[InlineData("4k3/4R3/8/8/8/8/8/4K3 w - - 0 1")]
	public void Fen_RejectsImpossibleInput(string fen) => Assert.Throws<FormatException>(() => At(fen));

	[Theory]
	[InlineData(null)]
	[InlineData("")]
	[InlineData("e2")]
	[InlineData("e2e9")]
	[InlineData("i2e4")]
	[InlineData("e7e8k")]
	[InlineData("e7e8Q")]
	[InlineData("e2e4qq")]
	public void Move_RejectsMalformedNotation(string? uci) => Assert.Null(ChessMove.Parse(uci));

	[Fact]
	public void EnPassant_IsRecordedOnlyWhenTheCaptureIsLegal()
	{
		Assert.Null(After(ChessPosition.InitialFen, "e2e4").EnPassant);
		var open = After(ChessPosition.InitialFen, "e2e4", "a7a6", "e4e5", "d7d5");
		Assert.Equal(ChessPosition.SquareIndex("d6"), open.EnPassant);
		// Taking would open the rank between the rook and the king, so it is not a capture at all.
		Assert.Null(After("8/3p4/8/K1P4r/8/8/8/4k3 b - - 0 1", "d7d5").EnPassant);
	}

	[Fact]
	public void EnPassant_RemovesThePassedPawnAndExpires()
	{
		var open = After(ChessPosition.InitialFen, "e2e4", "a7a6", "e4e5", "d7d5");
		Assert.Equal("exd6", open.ToSan(Move("e5d6")));
		Assert.Equal('\0', open.Play(Move("e5d6"))[ChessPosition.SquareIndex("d5")!.Value]);
		Assert.False(open.Play(Move("h2h3")).Play(Move("h7h6")).IsLegal(Move("e5d6")));
	}

	[Fact]
	public void Castling_IsLostForGoodOnceTheRookMoves()
	{
		var back = After("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "h1h2", "a8a7", "h2h1", "a7a8");
		Assert.Equal("Qk", back.Castling);
		Assert.False(back.IsLegal(Move("e1g1")));
		Assert.True(back.IsLegal(Move("e1c1")));
	}

	[Theory]
	[InlineData("4k3/8/8/8/8/5r2/8/R3K2R w KQ - 0 1", "e1g1")] // crosses f1
	[InlineData("4k3/8/8/8/8/4r3/8/R3K2R w KQ - 0 1", "e1g1")] // starts in check
	[InlineData("4k3/8/8/8/8/6r1/8/R3K2R w KQ - 0 1", "e1g1")] // lands in check
	[InlineData("4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1", "e1c1")] // b1 is occupied
	public void Castling_IsRefused(string fen, string uci) => Assert.False(At(fen).IsLegal(Move(uci)));

	[Fact]
	public void Castling_IsAllowedWhenOnlyTheRookCrossesAnAttackedSquare()
		=> Assert.True(At("4k3/8/8/8/8/1r6/8/R3K2R w KQ - 0 1").IsLegal(Move("e1c1")));

	[Fact]
	public void Promotion_NeedsAnExplicitPiece()
	{
		var position = At("7k/P7/8/8/8/8/8/K7 w - - 0 1");
		Assert.False(position.IsLegal(Move("a7a8")));
		Assert.Equal("a8=Q+", position.ToSan(Move("a7a8q")));
		Assert.Equal('N', position.Play(Move("a7a8n"))[ChessPosition.SquareIndex("a8")!.Value]);
	}

	[Theory]
	[InlineData("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "e1g1", "O-O")]
	[InlineData("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "e1c1", "O-O-O")]
	[InlineData("4k3/8/8/8/8/8/K7/1N3N2 w - - 0 1", "b1d2", "Nbd2")]
	[InlineData("4k3/8/8/1N6/8/8/K7/1N6 w - - 0 1", "b1c3", "N1c3")]
	[InlineData("5k2/8/8/8/4Q2Q/8/8/K6Q w - - 0 1", "h4e1", "Qh4e1")]
	public void San_FollowsTheStandard(string fen, string uci, string expected)
		=> Assert.Equal(expected, At(fen).ToSan(Move(uci)));

	[Fact]
	public void FoolsMate_IsCheckmate()
	{
		var before = After(ChessPosition.InitialFen, "f2f3", "e7e5", "g2g4");
		Assert.Equal("Qh4#", before.ToSan(Move("d8h4")));
		var mate = before.Play(Move("d8h4"));
		Assert.True(mate.IsCheckmate);
		Assert.False(mate.IsStalemate);
	}

	[Fact]
	public void NoMovesWithoutCheck_IsStalemate()
	{
		var position = At("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
		Assert.True(position.IsStalemate);
		Assert.False(position.IsCheckmate);
	}

	[Theory]
	[InlineData("4k3/8/8/8/8/8/8/4K3 w - - 0 1", true)]
	[InlineData("4k3/8/8/8/8/8/8/4KN2 w - - 0 1", true)]
	[InlineData("4k3/8/8/8/8/8/8/2b1K3 w - - 0 1", true)]
	[InlineData("2b1k3/8/8/8/8/8/8/4KB2 w - - 0 1", true)] // both bishops on light squares
	[InlineData("4kb2/8/8/8/8/8/8/4KB2 w - - 0 1", false)] // opposite colours: a mate exists
	[InlineData("4k3/8/8/8/8/8/8/3NKN2 w - - 0 1", false)] // a helpmate exists
	[InlineData("4k3/8/8/8/8/8/P7/4K3 w - - 0 1", false)]
	public void InsufficientMaterial_IsOnlyWhatCanNeverMate(string fen, bool expected)
		=> Assert.Equal(expected, At(fen).IsInsufficientMaterial);

	[Fact]
	public void Counters_FollowTheFiftyMoveRule()
	{
		var position = After(ChessPosition.InitialFen, "g1f3", "g8f6");
		Assert.Equal((2, 2), (position.HalfmoveClock, position.FullmoveNumber));
		Assert.Equal(0, position.Play(Move("e2e4")).HalfmoveClock);
	}

	[Fact]
	public void Play_RefusesAnIllegalMove()
		=> Assert.Throws<InvalidOperationException>(() => At(ChessPosition.InitialFen).Play(Move("e2e5")));
}
