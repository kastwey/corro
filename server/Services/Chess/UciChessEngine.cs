namespace CorroServer.Services.Chess;

/// <summary>
/// Stockfish as a separate process, spoken to over UCI. ONE process serves every table: it is
/// started by the first question, answers one at a time (a search is well under a second), and is
/// stopped after some idle minutes because it holds some 260 MB. A crash or a hang costs one
/// restart; if that fails too the caller gets a <see cref="ChessEngineException"/>.
/// </summary>
public sealed class UciChessEngine : IChessEngine, IAsyncDisposable, IDisposable
{
	/// <summary>The longest wait a <see cref="Timer"/> accepts.</summary>
	private static readonly TimeSpan LongestTimer = TimeSpan.FromMilliseconds(uint.MaxValue - 1);

	private readonly ChessEngineOptions _options;
	private readonly TimeSpan _idleTime;
	private readonly Func<string?> _locate;
	private readonly Func<string, (string Path, string? TemporaryFolder)> _makeExecutable;
	private readonly Func<double> _random;
	private readonly ILogger<UciChessEngine>? _logger;
	private readonly SemaphoreSlim _gate = new(1, 1);
	private readonly CancellationTokenSource _disposing = new();
	private readonly Timer _idle;
	private UciSession? _session;
	/// <summary>Holds the private copy the running session was started from, when it needed one.</summary>
	private string? _temporaryFolder;
	private bool _provenToStart;
	private long _lastUsed;

	/// <param name="locate">Finds the binary, or null when none is installed.</param>
	/// <param name="random">Uniform in [0, 1); draws the move of the approximated strengths.</param>
	/// <param name="makeExecutable">Replaces <see cref="ChessEngineLocator.MakeExecutable"/> in tests.</param>
	public UciChessEngine(ChessEngineOptions options, Func<string?> locate, Func<double>? random = null,
		ILogger<UciChessEngine>? logger = null,
		Func<string, (string Path, string? TemporaryFolder)>? makeExecutable = null)
	{
		_options = options;
		// Negative, not a number or beyond what a timer can wait: never stop.
		_idleTime = options.IdleMinutes >= 0 && options.IdleMinutes <= LongestTimer.TotalMinutes
			? TimeSpan.FromMinutes(options.IdleMinutes)
			: Timeout.InfiniteTimeSpan;
		_makeExecutable = makeExecutable ?? ChessEngineLocator.MakeExecutable;
		_locate = locate;
		_random = random ?? Random.Shared.NextDouble;
		_logger = logger;
		_idle = new Timer(_ => _ = StopIfIdleAsync());
	}

	/// <summary>The running process, or null while there is none. For tests.</summary>
	internal int? ProcessId => _session?.ProcessId;

	public async Task<bool> IsReadyAsync(CancellationToken ct)
	{
		if (_locate() is null)
		{
			return false;
		}

		if (_provenToStart)
		{
			return true;
		}

		try
		{
			return await ExclusivelyAsync(async token =>
			{
				await RunningSessionAsync(token);
				return true;
			}, ct);
		}
		catch (Exception ex) when (ex is not OperationCanceledException)
		{
			_logger?.LogError(ex, "The chess engine is installed but does not start");
			return false;
		}
	}

	public Task<ChessEngineResult> SearchAsync(ChessEngineRequest request, CancellationToken ct)
		=> ExclusivelyAsync(async token =>
		{
			for (var lastChance = false; ; lastChance = true)
			{
				try
				{
					var session = await RunningSessionAsync(token);
					return await session.SearchAsync(request, _random, token);
				}
				catch (OperationCanceledException) when (token.IsCancellationRequested)
				{
					throw;
				}
				catch (Exception ex)
				{
					await StopSessionAsync();
					if (lastChance)
					{
						throw new ChessEngineException("The chess engine failed twice in a row.", ex);
					}

					_logger?.LogWarning(ex, "The chess engine failed; restarting it");
				}
			}
		}, ct);

	private async Task<T> ExclusivelyAsync<T>(Func<CancellationToken, Task<T>> work, CancellationToken ct)
	{
		using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct, _disposing.Token);
		await _gate.WaitAsync(stop.Token);
		try
		{
			return await work(stop.Token);
		}
		finally
		{
			try
			{
				_lastUsed = Environment.TickCount64;
				if (!_disposing.IsCancellationRequested)
				{
					_idle.Change(_idleTime, Timeout.InfiniteTimeSpan);
				}
			}
			finally
			{
				// Whatever happens above: a gate left closed would silence every chess bot for good.
				_gate.Release();
			}
		}
	}

	private async Task<UciSession> RunningSessionAsync(CancellationToken ct)
	{
		if (_session is { IsAlive: true })
		{
			return _session;
		}

		await StopSessionAsync();
		_provenToStart = false; // proven again below, or not at all
		var path = _locate() ?? throw new ChessEngineException("No chess engine is installed.");
		// A copy lives only as long as its session: one kept for later could be cleaned out of the
		// temporary folder, or replaced there, while the engine is stopped.
		(var executable, _temporaryFolder) = _makeExecutable(path);
		_session = await UciSession.StartAsync(executable, _options, ct);
		_provenToStart = true;
		_logger?.LogInformation("Chess engine started from {Path}", path);
		return _session;
	}

	private async Task StopSessionAsync()
	{
		if (_session is { } session)
		{
			_session = null;
			await session.DisposeAsync();
		}

		// Also without a session: a start that failed leaves its copy behind.
		if (_temporaryFolder is { } folder)
		{
			_temporaryFolder = null;
			try
			{
				Directory.Delete(folder, recursive: true);
			}
			catch (DirectoryNotFoundException)
			{
				// Somebody cleaned the temporary folder first.
			}
			catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
			{
				_logger?.LogWarning(ex, "The temporary copy of the chess engine could not be deleted");
			}
		}
	}

	private async Task StopIfIdleAsync()
	{
		if (!await _gate.WaitAsync(TimeSpan.Zero))
		{
			return; // busy; whoever holds it sets the timer again
		}

		try
		{
			// A little slack: the timer and the tick count are different clocks.
			if (Environment.TickCount64 - _lastUsed >= (_idleTime * 0.9).TotalMilliseconds)
			{
				await StopSessionAsync();
			}
		}
		catch (Exception ex)
		{
			_logger?.LogWarning(ex, "The idle chess engine could not be stopped");
		}
		finally
		{
			_gate.Release();
		}
	}

	public async ValueTask DisposeAsync()
	{
		if (_disposing.IsCancellationRequested)
		{
			return;
		}

		await _disposing.CancelAsync();
		await _gate.WaitAsync();
		try
		{
			await _idle.DisposeAsync();
			await StopSessionAsync();
		}
		finally
		{
			_gate.Release();
		}
	}

	/// <summary>For hosts that dispose their services synchronously.</summary>
	public void Dispose() => DisposeAsync().AsTask().GetAwaiter().GetResult();
}
