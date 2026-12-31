using CorroServer.Models;
using CorroServer.Services.Commands;

namespace CorroServer.Services;

/// <summary>How long the table rests between two rounds of a match. The E2E environment sets it
/// per scenario.</summary>
public sealed class RoundPauseOptions
{
	public TimeSpan Duration { get; set; } = TimeSpan.FromSeconds(10);
}

/// <summary>
/// The rest between two rounds. The next one is dealt at once, but nobody plays in it yet, so that
/// whoever listens to the results hears them whole: the next move would talk over them. It is a
/// moment written in the state rather than a timer, so a restored match needs nothing.
/// </summary>
public static class RoundPause
{
	public const string ErrorCode = "ROUND_PAUSE";

	/// <summary>Start the rest and say how long it is. Called once the new round is dealt.</summary>
	public static async Task BeginAsync(GameContext context)
	{
		if (context.RoundPause <= TimeSpan.Zero)
		{
			return;
		}

		context.GameState.RoundPauseUntil = DateTime.UtcNow + context.RoundPause;
		await context.Announce("game.round_pause", new()
		{
			["seconds"] = (int)Math.Ceiling(context.RoundPause.TotalSeconds),
		});
	}

	/// <summary>What is left of the rest; zero when there is none.</summary>
	public static TimeSpan Remaining(GameState state, DateTime nowUtc)
		=> state.RoundPauseUntil is { } until && until > nowUtc ? until - nowUtc : TimeSpan.Zero;
}
