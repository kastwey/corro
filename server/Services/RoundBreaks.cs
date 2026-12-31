using CorroServer.Models;
using CorroServer.Services.Commands;
using CorroServer.Services.Corro.Families;

namespace CorroServer.Services;

/// <summary>The most a table waits between two rounds. The E2E environment sets it per scenario.</summary>
public sealed class RoundBreakOptions
{
	public TimeSpan Duration { get; set; } = TimeSpan.FromSeconds(30);
}

/// <summary>
/// The break between two rounds, so that whoever listens to the results hears them whole and can go
/// back over them. It ends when every person is ready or its time is up; the shared round clock counts
/// it, so a restored match goes on with it.
/// </summary>
public static class RoundBreaks
{
	public const string ErrorCode = "ROUND_BREAK";

	/// <summary>
	/// The round is scored and the next one dealt: show the results, or open the round at once in a
	/// match without breaks. The opening lines belong to <see cref="IGameFamily.OpenRoundAsync"/>.
	/// </summary>
	public static async Task BeginAsync(GameContext context, int round, IEnumerable<RoundBreakRow> rows,
		params string[] winnerIds)
	{
		if (context.RoundBreak <= TimeSpan.Zero)
		{
			await GameFamilies.For(context.GameState.GameType).OpenRoundAsync(context);
			return;
		}

		context.GameState.RoundBreak = new RoundBreak
		{
			Round = round,
			Rows = rows.ToList(),
			WinnerIds = winnerIds,
			StartedAt = DateTime.UtcNow,
			DurationSeconds = (int)Math.Ceiling(context.RoundBreak.TotalSeconds),
		};
	}

	public static Task OpenIfEverybodyIsReadyAsync(GameContext context)
	{
		if (context.GameState.RoundBreak is not { } pause)
		{
			return Task.CompletedTask;
		}

		var waiting = context.GameState.Players
			.Any(player => player is { IsBot: false, IsBankrupt: false } && !pause.ReadyIds.Contains(player.Id));
		return waiting && !context.GameState.IsGameOver ? Task.CompletedTask : OpenAsync(context);
	}

	public static async Task OpenAsync(GameContext context)
	{
		context.GameState.RoundBreak = null;
		if (!context.GameState.IsGameOver)
		{
			await GameFamilies.For(context.GameState.GameType).OpenRoundAsync(context);
		}
	}

	public static bool TimeIsUp(RoundBreak pause, DateTime nowUtc)
		=> nowUtc >= pause.StartedAt.AddSeconds(pause.DurationSeconds);
}
