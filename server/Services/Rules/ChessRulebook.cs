using CorroServer.Models;

namespace CorroServer.Services.Rules;

/// <summary>
/// Pure rules of a chess MATCH, on top of <see cref="ChessPosition"/> (which owns how pieces
/// move): who plays which colour, the move history, when the game is drawn, and draw offers.
///
/// Repetition and the fifty-move rule end the game by themselves instead of waiting to be
/// claimed. A claim is a formality of the physical board, and one more command to discover for
/// somebody who cannot glance at the score sheet.
/// </summary>
public static class ChessRulebook
{
	private const int RepetitionsForDraw = 3;
	private const int HalfmovesForDraw = 100;

	public static ChessState CreateInitialState(string whitePlayerId, string blackPlayerId,
		string startFen = ChessPosition.InitialFen)
	{
		var position = ChessPosition.FromFen(startFen);
		var chess = new ChessState
		{
			WhitePlayerId = whitePlayerId,
			BlackPlayerId = blackPlayerId,
			StartFen = position.ToFen(),
			Fen = position.ToFen(),
			RecentPositions = new List<string> { position.RepetitionKey },
		};
		Publish(chess, position);
		return chess;
	}

	public static ChessPosition Position(ChessState chess) => ChessPosition.FromFen(chess.Fen);

	/// <summary>The player whose move it is, read from the position itself.</summary>
	public static string PlayerToMove(ChessState chess)
		=> Position(chess).WhiteToMove ? chess.WhitePlayerId : chess.BlackPlayerId;

	public static string OpponentOf(ChessState chess, string playerId)
		=> playerId == chess.WhitePlayerId ? chess.BlackPlayerId : chess.WhitePlayerId;

	/// <summary>Plays a LEGAL move, updating the state, and reports it.</summary>
	public static ChessMoveRecord Play(ChessState chess, ChessMove move)
	{
		var before = Position(chess);
		var after = before.Play(move);
		var capturedSquare = before.CapturedSquare(move);
		var record = new ChessMoveRecord
		{
			Uci = move.ToUci(),
			San = before.ToSan(move),
			White = before.WhiteToMove,
			Piece = Letter(before[move.From]),
			Captured = capturedSquare is { } square ? Letter(before[square]) : null,
			EnPassant = before.IsEnPassant(move),
			Castling = !before.IsCastling(move) ? null : move.To > move.From ? "short" : "long",
			Promotion = move.Promotion?.ToString(),
		};

		// Lists are replaced, never mutated: the background persister may be reading the old one.
		chess.Moves = chess.Moves.Append(record).ToList();
		chess.RecentPositions = (after.HalfmoveClock == 0 ? Enumerable.Empty<string>() : chess.RecentPositions)
			.Append(after.RepetitionKey).ToList();
		chess.Fen = after.ToFen();
		chess.Outcome = OutcomeOf(after, chess.RecentPositions);
		Publish(chess, after);
		return record;
	}

	/// <summary>Ends the match with this outcome and withdraws everything that was pending.</summary>
	public static void Finish(ChessState chess, string outcome)
	{
		chess.Outcome = outcome;
		chess.DrawOfferedBy = null;
		chess.LegalMoves = new List<ChessMoveOption>();
	}

	/// <summary>Whether this player may offer a draw now: nothing pending, and they have moved
	/// since their last offer.</summary>
	public static bool CanOfferDraw(ChessState chess, string playerId)
	{
		if (chess.Outcome != null || chess.DrawOfferedBy != null)
		{
			return false;
		}

		var white = playerId == chess.WhitePlayerId;
		return (white ? chess.WhiteOfferedAt : chess.BlackOfferedAt) is not { } offeredAt
			|| chess.Moves.Skip(offeredAt).Any(move => move.White == white);
	}

	public static void OfferDraw(ChessState chess, string playerId)
	{
		chess.DrawOfferedBy = playerId;
		if (playerId == chess.WhitePlayerId)
		{
			chess.WhiteOfferedAt = chess.Moves.Count;
		}
		else
		{
			chess.BlackOfferedAt = chess.Moves.Count;
		}
	}

	private static string? OutcomeOf(ChessPosition position, List<string> recentPositions)
	{
		// Mate comes first: a mating move ends the game even if it also completes fifty moves.
		if (position.IsCheckmate)
		{
			return ChessOutcome.Checkmate;
		}

		if (position.IsStalemate)
		{
			return ChessOutcome.Stalemate;
		}

		if (position.IsInsufficientMaterial)
		{
			return ChessOutcome.InsufficientMaterial;
		}

		if (recentPositions.Count(key => key == position.RepetitionKey) >= RepetitionsForDraw)
		{
			return ChessOutcome.Repetition;
		}

		return position.HalfmoveClock >= HalfmovesForDraw ? ChessOutcome.FiftyMoves : null;
	}

	private static void Publish(ChessState chess, ChessPosition position)
	{
		chess.InCheck = position.InCheck;
		chess.LegalMoves = chess.Outcome != null
			? new List<ChessMoveOption>()
			: position.LegalMoves
				.Select(move => new ChessMoveOption { Uci = move.ToUci(), San = position.ToSan(move) })
				.ToList();
	}

	private static string Letter(char piece) => char.ToLowerInvariant(piece).ToString();
}
