namespace CorroServer.Models;

// Runtime state of a chess match. Lives inside GameState.Chess so transport, persistence and
// announcements are the ones every family shares.
//
// Outcomes and castling sides are plain strings rather than enums on purpose: the wire writes
// enums in snake_case and the document store in camelCase, and a multi-word name would read
// differently on each.

/// <summary>How a chess match ended, as it travels to the client.</summary>
public static class ChessOutcome
{
	public const string Checkmate = "checkmate";
	public const string Stalemate = "stalemate";
	public const string Repetition = "repetition";
	public const string FiftyMoves = "fifty_moves";
	public const string InsufficientMaterial = "insufficient_material";
	public const string Agreement = "agreement";
	/// <summary>The player on turn ran out of time and loses.</summary>
	public const string Timeout = "timeout";
	/// <summary>The player on turn ran out of time, but the opponent has nothing to mate with.</summary>
	public const string TimeoutDraw = "timeout_draw";
}

/// <summary>One legal move offered to the player on turn: the coordinates that travel back in
/// the command, and the standard notation a player may type or read.</summary>
public sealed record ChessMoveOption
{
	/// <summary>UCI coordinates ("e2e4", "e7e8q").</summary>
	public required string Uci { get; init; }
	/// <summary>Standard algebraic notation with English piece letters ("Nf3", "exd6").</summary>
	public required string San { get; init; }
}

/// <summary>One move already played, with everything needed to read it back without replaying.</summary>
public sealed record ChessMoveRecord
{
	public required string Uci { get; init; }
	public required string San { get; init; }
	/// <summary>True when White played it.</summary>
	public required bool White { get; init; }
	/// <summary>Lowercase FEN letter of the piece that moved ("p" for a promoting pawn).</summary>
	public required string Piece { get; init; }
	/// <summary>Lowercase FEN letter of the captured piece, or null.</summary>
	public string? Captured { get; init; }
	/// <summary>True for a pawn taken en passant: it did not stand on the destination.</summary>
	public bool EnPassant { get; init; }
	/// <summary>"short" | "long", or null when the move is not castling.</summary>
	public string? Castling { get; init; }
	/// <summary>Lowercase FEN letter of the piece a pawn became, or null.</summary>
	public string? Promotion { get; init; }
}

/// <summary>The two clocks. What each side has was counted when the current turn began; the side to
/// move has been spending it since <see cref="RunningSince"/>. Replaced whole, never mutated.</summary>
public sealed record ChessClockState
{
	public required int WhiteMs { get; init; }
	public required int BlackMs { get; init; }
	/// <summary>Added to a player's clock after each of their moves.</summary>
	public int IncrementMs { get; init; }
	/// <summary>When the side to move began to spend its time, or null while the clocks are stopped.</summary>
	public DateTime? RunningSince { get; init; }

	/// <summary>How long the turn has lasted at the moment this is written out. A client counts from
	/// here, so its own clock may be set to any hour.</summary>
	public int ElapsedMs => RunningSince is { } since
		? (int)Math.Clamp((DateTime.UtcNow - since).TotalMilliseconds, 0, int.MaxValue)
		: 0;
}

/// <summary>Everything chess-specific inside GameState (null in other families). The position is
/// a FEN: compact, complete, and the exact text a chess engine reads.</summary>
public sealed record ChessState
{
	public required string WhitePlayerId { get; init; }
	public required string BlackPlayerId { get; init; }

	/// <summary>The position the match began from; with <see cref="Moves"/> it replays the game.</summary>
	public required string StartFen { get; init; }

	/// <summary>The current position. Its side to move is the authority on whose turn it is.</summary>
	public required string Fen { get; set; }

	/// <summary>Every legal move for the side to move; empty once the match is over.</summary>
	public List<ChessMoveOption> LegalMoves { get; set; } = new();

	/// <summary>True when the side to move is in check.</summary>
	public bool InCheck { get; set; }

	public List<ChessMoveRecord> Moves { get; set; } = new();

	/// <summary>Repetition keys since the last capture or pawn move, the current position
	/// included. Nothing before such a move can ever repeat, so the list stays short.</summary>
	public List<string> RecentPositions { get; set; } = new();

	/// <summary>Who has a draw offer waiting for an answer, or null.</summary>
	public string? DrawOfferedBy { get; set; }

	/// <summary>How many moves had been played when each side last offered a draw, so a refused
	/// offer cannot be repeated until that side has moved again. Null = never offered.</summary>
	public int? WhiteOfferedAt { get; set; }
	public int? BlackOfferedAt { get; set; }

	/// <summary>The clocks, or null when the match has none.</summary>
	public ChessClockState? Clock { get; set; }

	/// <summary>One of <see cref="ChessOutcome"/>, or null while playing and after a resignation
	/// (which is the shared leave flow and marks the player who left).</summary>
	public string? Outcome { get; set; }
}
