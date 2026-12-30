namespace CorroServer.Services.Chess;

/// <summary>
/// One question for a chess engine. The position is always the match's STARTING position plus
/// every move since, never the bare current one: only then does the engine see repetitions.
/// </summary>
public sealed record ChessEngineRequest(string StartFen, IReadOnlyList<string> Moves, int Elo)
{
	/// <summary>The most the search may take, for a player short of time; null for the usual time.</summary>
	public int? MaxMoveTimeMs { get; init; }
}

/// <summary>The engine's answer, in UCI notation. <see cref="Score"/> is in centipawns from the
/// point of view of the side to move (a mate counts as almost 10000), or null when the engine
/// reported none.</summary>
public sealed record ChessEngineResult(string BestMove, int? Score);

/// <summary>The engine could not answer: missing, crashed twice, or silent past its deadline.</summary>
public sealed class ChessEngineException : Exception
{
	public ChessEngineException(string message, Exception? inner = null) : base(message, inner) { }
}

/// <summary>A chess engine that plays at a requested strength.</summary>
public interface IChessEngine
{
	/// <summary>Whether an engine is installed here AND really starts.</summary>
	Task<bool> IsReadyAsync(CancellationToken ct);

	/// <summary>Chooses a move for the side to move. Every failure of the engine itself is a
	/// <see cref="ChessEngineException"/>.</summary>
	Task<ChessEngineResult> SearchAsync(ChessEngineRequest request, CancellationToken ct);
}
