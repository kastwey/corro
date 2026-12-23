namespace CorroServer.Services.Chess;

/// <summary>The "ChessEngine" configuration section. Every value has a working default.</summary>
public sealed class ChessEngineOptions
{
	public const string SectionName = "ChessEngine";

	/// <summary>Full path of the engine binary; empty looks in the usual places
	/// (see <see cref="ChessEngineLocator"/>).</summary>
	public string? Path { get; set; }

	/// <summary>How long the engine thinks about each move at the strengths it calibrates itself.</summary>
	public int MoveTimeMs { get; set; } = 700;

	/// <summary>After this long without an answer the search is stopped, and the process killed if
	/// even that gets no answer.</summary>
	public int SearchTimeoutMs { get; set; } = 10_000;

	/// <summary>Generous: a cold disk has some 100 MB to read before the first answer.</summary>
	public int StartTimeoutMs { get; set; } = 20_000;

	/// <summary>An idle engine is stopped after this long, to give back its ~260 MB. A negative
	/// value, or one longer than a timer can wait (some 49 days), never stops it.</summary>
	public double IdleMinutes { get; set; } = 10;
}
