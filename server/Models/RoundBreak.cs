namespace CorroServer.Models;

/// <summary>
/// The screen between two rounds: the results of the one that ended, and who is ready for the next.
/// The next round is already dealt, but nobody plays in it while this is in the state.
/// </summary>
public sealed class RoundBreak
{
	/// <summary>The round that has just ended.</summary>
	public required int Round { get; init; }

	/// <summary>Best total first, in whatever order the family counts as best.</summary>
	public required IReadOnlyList<RoundBreakRow> Rows { get; init; }

	/// <summary>Who won the round, when the family has such a thing; empty otherwise.</summary>
	public IReadOnlyList<string> WinnerIds { get; init; } = [];

	public required DateTime StartedAt { get; init; }

	public required int DurationSeconds { get; init; }

	/// <summary>The people who do not need more time. When it is everybody, the round starts.</summary>
	public List<string> ReadyIds { get; init; } = new();
}

/// <summary>One side in the results of a round.</summary>
public sealed record RoundBreakRow
{
	public required IReadOnlyList<string> MemberIds { get; init; }

	/// <summary>The engine team index, when the match names its sides by colour.</summary>
	public int? TeamIndex { get; init; }

	/// <summary>What the round gave this side; null when the family keeps only the total.</summary>
	public int? Points { get; init; }

	public required int Total { get; init; }
}
