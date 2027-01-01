using System.Collections.Concurrent;

namespace CorroServer.Services;

/// <summary>
/// The short moment in which somebody may still react to a play, for every family that has one
/// (<c>IGameFamily.ReactionWindow</c>): a Nope against a played action, a coup fourré against an
/// attack. Modelled on <see cref="AuctionTimerService"/>: when the window elapses the service fires
/// <see cref="OnWindowExpired"/> and the hub runs the family's own command to go on.
///
/// Like the auction timer, the countdown is read from an AUTHORITATIVE timestamp in the game state —
/// never a private copy — so a last-instant Nope, which moves it, restarts the window with no race
/// against persistence. The evaluation is a pure function (<see cref="Expired"/>) so the countdown
/// logic is unit-tested without real timers.
/// </summary>
public interface IReactionWindowService
{
	/// <summary>Begin (or replace) the window for a game. <paramref name="windowStartedAtUtc"/> is
	/// read on every tick so the flow can restart the countdown by moving the timestamp forward
	/// (each Nope) or end it early by returning null (somebody reacted, or the play already resolved).</summary>
	void Arm(string gameId, Func<DateTime?> windowStartedAtUtc, int windowMillis);

	/// <summary>Stop the window for a game (it was resolved, or the game ended).</summary>
	void Cancel(string gameId);

	/// <summary>Fired once, on the tick where the window has elapsed with no fresh reaction.</summary>
	event Func<string, Task>? OnWindowExpired;
}

public sealed class ReactionWindowService : IReactionWindowService, IDisposable
{
	// Fine enough that a 2s window resolves within ~200ms of its true deadline, cheap enough to
	// run one per in-flight window.
	private const double TickMillis = 200;

	private sealed record Window(System.Timers.Timer Timer, Func<DateTime?> StartedAt, int WindowMillis);

	private readonly ConcurrentDictionary<string, Window> _windows = new();
	private readonly ILogger<ReactionWindowService>? _logger;

	public ReactionWindowService(ILogger<ReactionWindowService>? logger = null) => _logger = logger;

	public event Func<string, Task>? OnWindowExpired;

	/// <summary>Has the window (started at <paramref name="startedAt"/>) elapsed by <paramref name="now"/>?
	/// Pure and side-effect free so the countdown can be unit-tested without real timers.</summary>
	internal static bool Expired(DateTime startedAt, int windowMillis, DateTime now)
		=> AuthoritativeCountdown.Evaluate(startedAt, windowMillis, now).Expired;

	/// <summary>Milliseconds still shown on the countdown (never negative) — for a client tick.</summary>
	internal static int RemainingMillis(DateTime startedAt, int windowMillis, DateTime now)
		=> AuthoritativeCountdown.Evaluate(startedAt, windowMillis, now).RemainingMilliseconds;

	public void Arm(string gameId, Func<DateTime?> windowStartedAtUtc, int windowMillis)
	{
		Cancel(gameId);
		var timer = new System.Timers.Timer(TickMillis) { AutoReset = true };
		var window = new Window(timer, windowStartedAtUtc, windowMillis);
		timer.Elapsed += async (_, _) => await OnTick(gameId, window);
		_windows[gameId] = window;
		timer.Start();
	}

	public void Cancel(string gameId)
	{
		if (_windows.TryRemove(gameId, out var window))
		{
			window.Timer.Stop();
			window.Timer.Dispose();
		}
	}

	private async Task OnTick(string gameId, Window window)
	{
		try
		{
			var startedAt = window.StartedAt();
			if (startedAt is null)
			{
				Cancel(gameId); // it was resolved elsewhere
				return;
			}
			if (Expired(startedAt.Value, window.WindowMillis, DateTime.UtcNow))
			{
				Cancel(gameId);
				if (OnWindowExpired != null)
				{
					await OnWindowExpired(gameId);
				}
			}
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "ReactionWindowService: error ticking window for {GameId}", gameId);
		}
	}

	public void Dispose()
	{
		foreach (var gameId in _windows.Keys.ToList())
		{
			Cancel(gameId);
		}
	}
}
