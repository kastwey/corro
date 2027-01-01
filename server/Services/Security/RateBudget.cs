namespace CorroServer.Services.Security;

/// <summary>
/// A token bucket: <paramref name="capacity"/> calls at once, refilled at
/// <paramref name="perSecond"/>. Pure over the clock it is given, so the limits are tested with a
/// fake one instead of with sleeps. Thread-safe.
/// </summary>
public sealed class RateBudget(double capacity, double perSecond)
{
	private readonly object _gate = new();
	private double _tokens = double.NaN;
	private long _lastTick = -1;

	/// <summary>When this budget was last asked, as a <see cref="TimeProvider"/> timestamp.</summary>
	public long LastUsed { get; private set; }

	/// <summary>Take <paramref name="cost"/> calls out of the budget, or refuse and take nothing.</summary>
	public bool TryTake(TimeProvider clock, double cost = 1)
	{
		lock (_gate)
		{
			var now = clock.GetTimestamp();
			if (_lastTick < 0)
			{
				_tokens = capacity;
			}
			else
			{
				var elapsed = clock.GetElapsedTime(_lastTick, now).TotalSeconds;
				_tokens = Math.Min(capacity, _tokens + (elapsed * perSecond));
			}

			_lastTick = now;
			LastUsed = now;
			if (_tokens < cost)
			{
				return false;
			}

			_tokens -= cost;
			return true;
		}
	}
}

/// <summary>How much of one thing a caller may do: a burst, and how fast it comes back.</summary>
public sealed record RateRule
{
	public double Burst { get; init; }
	public double PerMinute { get; init; }

	public RateBudget NewBudget() => new(Burst, PerMinute / 60d);
}
