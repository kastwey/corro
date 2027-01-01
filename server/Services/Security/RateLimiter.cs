using System.Collections.Concurrent;
using Microsoft.Extensions.Options;

namespace CorroServer.Services.Security;

/// <summary>What a call is charged against, besides its connection's general budget.</summary>
public enum RateClass
{
	General,
	Messages,
	Lookups,
	TableCreation,
	Api,
	PackageUploads,
}

/// <summary>
/// The budgets behind <see cref="RateLimitOptions"/>, keyed by who is asking. One instance for
/// the hub and the REST API, so a caller cannot spend the same allowance twice by switching
/// transport. Budgets of callers that went quiet are dropped, so the table of them cannot be
/// grown without limit either.
/// </summary>
public sealed class RateLimiter(IOptions<RateLimitOptions> options, TimeProvider clock)
{
	/// <summary>Idle budgets are forgotten once this many are held.</summary>
	internal const int SweepThreshold = 20_000;
	private static readonly TimeSpan IdleAfter = TimeSpan.FromMinutes(10);

	private readonly RateLimitOptions _options = options.Value;
	private readonly ConcurrentDictionary<(RateClass Class, string Key), RateBudget> _budgets = new();
	private readonly ConcurrentDictionary<string, int> _connectionsByAddress = new();

	public bool Enabled => _options.Enabled;

	/// <summary>Charge one call of <paramref name="rateClass"/> to <paramref name="key"/> (a
	/// connection id or an address). False when that caller has used its allowance.</summary>
	public bool TryTake(RateClass rateClass, string key)
	{
		if (!_options.Enabled)
		{
			return true;
		}

		if (_budgets.Count > SweepThreshold)
		{
			ForgetIdle();
		}

		return _budgets.GetOrAdd((rateClass, key), static (id, self) => self.RuleFor(id.Class).NewBudget(), this)
			.TryTake(clock);
	}

	/// <summary>Count a new hub connection from this address. False when it already holds as many
	/// as one address may.</summary>
	public bool TryOpenConnection(string address)
	{
		if (!_options.Enabled)
		{
			return true;
		}

		var count = _connectionsByAddress.AddOrUpdate(address, 1, static (_, held) => held + 1);
		if (count <= _options.ConnectionsPerAddress)
		{
			return true;
		}

		CloseConnection(address);
		return false;
	}

	public void CloseConnection(string address)
	{
		if (!_options.Enabled)
		{
			return;
		}

		var left = _connectionsByAddress.AddOrUpdate(address, 0, static (_, held) => Math.Max(0, held - 1));
		if (left == 0)
		{
			_connectionsByAddress.TryRemove(new KeyValuePair<string, int>(address, 0));
		}
	}

	/// <summary>Drop what one closed connection was charged to.</summary>
	public void Forget(string connectionId)
	{
		_budgets.TryRemove((RateClass.General, connectionId), out _);
		_budgets.TryRemove((RateClass.Messages, connectionId), out _);
	}

	internal int BudgetCount => _budgets.Count;

	internal void ForgetIdle()
	{
		var now = clock.GetTimestamp();
		foreach (var (key, budget) in _budgets)
		{
			if (clock.GetElapsedTime(budget.LastUsed, now) > IdleAfter)
			{
				_budgets.TryRemove(key, out _);
			}
		}
	}

	private RateRule RuleFor(RateClass rateClass) => rateClass switch
	{
		RateClass.Messages => _options.Messages,
		RateClass.Lookups => _options.Lookups,
		RateClass.TableCreation => _options.TableCreation,
		RateClass.Api => _options.Api,
		RateClass.PackageUploads => _options.PackageUploads,
		_ => _options.Connection,
	};
}
