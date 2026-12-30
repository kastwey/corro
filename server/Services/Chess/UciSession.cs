using System.ComponentModel;
using System.Diagnostics;
using System.Threading.Channels;

namespace CorroServer.Services.Chess;

/// <summary>
/// One running engine process and the conversation with it. Not thread-safe: its owner,
/// <see cref="UciChessEngine"/>, asks one question at a time. After any exception other than a
/// cancellation the conversation may be out of step, and the owner discards the session.
/// </summary>
internal sealed class UciSession : IAsyncDisposable
{
	private static readonly TimeSpan StopGrace = TimeSpan.FromSeconds(1);

	/// <summary>More than the legal moves of any position: the engine scores all of them.</summary>
	private const int EveryMove = 256;

	private readonly Process _process;
	private readonly ChessEngineOptions _options;
	private readonly Channel<string> _output = Channel.CreateUnbounded<string>();
	private readonly Dictionary<string, string> _engineOptions = new();
	private ChessEngineRequest? _previous;

	private UciSession(Process process, ChessEngineOptions options)
	{
		_process = process;
		_options = options;
		_ = PumpAsync();
	}

	public int ProcessId => _process.Id;

	public bool IsAlive => !_process.HasExited;

	public static async Task<UciSession> StartAsync(string executable, ChessEngineOptions options, CancellationToken ct)
	{
		var process = new Process
		{
			StartInfo = new ProcessStartInfo(executable)
			{
				RedirectStandardInput = true,
				RedirectStandardOutput = true,
				RedirectStandardError = true,
				UseShellExecute = false,
				CreateNoWindow = true,
			},
		};
		process.Start();
		process.BeginErrorReadLine(); // drained so it can never fill up and block the engine
		var session = new UciSession(process, options);
		try
		{
			LowerPriority(process);
			var deadline = TimeSpan.FromMilliseconds(options.StartTimeoutMs);
			await session.SendAsync("uci");
			await session.ReadUntilAsync("uciok", new List<string>(), deadline, ct);
			// Creates the search thread anew, so it also inherits the lowered priority.
			await session.SetOptionAsync("Threads", "1");
			await session.SetOptionAsync("Hash", "16");
			await session.SendAsync("isready");
			await session.ReadUntilAsync("readyok", new List<string>(), deadline, ct);
			return session;
		}
		catch
		{
			await session.DisposeAsync();
			throw;
		}
	}

	/// <summary>The web server answers people; the engine can wait a few milliseconds more.</summary>
	private static void LowerPriority(Process process)
	{
		try
		{
			process.PriorityClass = ProcessPriorityClass.BelowNormal;
		}
		catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or NotSupportedException)
		{
			// A courtesy, not a requirement: some hosts do not allow it.
		}
	}

	public async Task<ChessEngineResult> SearchAsync(ChessEngineRequest request, Func<double> random, CancellationToken ct)
	{
		var approximate = request.Elo < ChessStrength.EngineMinimum;
		await SetOptionAsync("UCI_LimitStrength", approximate ? "false" : "true");
		await SetOptionAsync("MultiPV", approximate ? EveryMove.ToString() : "1");
		if (!approximate)
		{
			await SetOptionAsync("UCI_Elo", Math.Min(request.Elo, ChessStrength.Range.Max).ToString());
		}

		if (!Continues(_previous, request))
		{
			await SendAsync("ucinewgame");
			await SendAsync("isready");
			await ReadUntilAsync("readyok", new List<string>(), TimeSpan.FromMilliseconds(_options.SearchTimeoutMs), CancellationToken.None);
		}

		_previous = request;
		await SendAsync(UciProtocol.Position(request.StartFen, request.Moves));
		await SendAsync(approximate ? "go depth 1" : $"go movetime {MoveTimeMs(request)}");
		var lines = await ReadSearchAsync(ct);
		var opinion = UciProtocol.LatestBestScore(lines);
		if (approximate && UciProtocol.LatestScores(lines) is { Count: > 0 } scores)
		{
			var pick = ChessStrength.Pick(scores, ChessStrength.TemperatureFor(request.Elo), random());
			return new ChessEngineResult(pick.Move, opinion);
		}

		var best = UciProtocol.ParseBestMove(lines[^1])
			?? throw new ChessEngineException("The chess engine found no move in a position that has some.");
		return new ChessEngineResult(best, opinion);
	}

	private int MoveTimeMs(ChessEngineRequest request)
		=> Math.Max(1, Math.Min(_options.MoveTimeMs, request.MaxMoveTimeMs ?? _options.MoveTimeMs));

	/// <summary>Whether this is a later moment of the match the engine was already playing.</summary>
	private static bool Continues(ChessEngineRequest? previous, ChessEngineRequest next)
		=> previous != null && previous.StartFen == next.StartFen && previous.Moves.Count <= next.Moves.Count
			&& previous.Moves.SequenceEqual(next.Moves.Take(previous.Moves.Count));

	/// <summary>Every line up to "bestmove". A cancelled or overdue search is told to stop and its
	/// answer still read, so the next question does not receive it.</summary>
	private async Task<List<string>> ReadSearchAsync(CancellationToken ct)
	{
		var lines = new List<string>();
		try
		{
			await ReadUntilAsync("bestmove", lines, TimeSpan.FromMilliseconds(_options.SearchTimeoutMs), ct);
		}
		catch (Exception ex) when (ex is OperationCanceledException or TimeoutException)
		{
			await SendAsync("stop");
			await ReadUntilAsync("bestmove", lines, StopGrace, CancellationToken.None);
			ct.ThrowIfCancellationRequested();
		}

		return lines;
	}

	private async Task SetOptionAsync(string name, string value)
	{
		if (_engineOptions.TryGetValue(name, out var current) && current == value)
		{
			return;
		}

		await SendAsync($"setoption name {name} value {value}");
		_engineOptions[name] = value;
	}

	private async Task SendAsync(string command)
	{
		await _process.StandardInput.WriteAsync(command + "\n");
		await _process.StandardInput.FlushAsync();
	}

	private async Task ReadUntilAsync(string prefix, List<string> lines, TimeSpan timeout, CancellationToken ct)
	{
		using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
		deadline.CancelAfter(timeout);
		try
		{
			do
			{
				lines.Add(await _output.Reader.ReadAsync(deadline.Token));
			}
			while (!lines[^1].StartsWith(prefix, StringComparison.Ordinal));
		}
		catch (OperationCanceledException) when (!ct.IsCancellationRequested)
		{
			throw new TimeoutException($"The chess engine did not answer '{prefix}' in time.");
		}
		catch (ChannelClosedException ex)
		{
			throw new ChessEngineException("The chess engine process ended.", ex);
		}
	}

	/// <summary>Reading through a channel, because cancelling a read of the pipe itself could lose
	/// part of a line.</summary>
	private async Task PumpAsync()
	{
		try
		{
			while (await _process.StandardOutput.ReadLineAsync() is { } line)
			{
				_output.Writer.TryWrite(line);
			}
		}
		catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
		{
			// The process is gone; completing the channel says so to whoever is waiting.
		}

		_output.Writer.TryComplete();
	}

	/// <summary>Asks the process to quit, kills it if it does not, and waits until it is gone.</summary>
	public async ValueTask DisposeAsync()
	{
		try
		{
			await SendAsync("quit");
			using var grace = new CancellationTokenSource(StopGrace);
			await _process.WaitForExitAsync(grace.Token);
		}
		catch (Exception ex) when (ex is IOException or InvalidOperationException or OperationCanceledException)
		{
			try
			{
				_process.Kill(entireProcessTree: true);
				_process.WaitForExit(StopGrace);
			}
			catch (Exception killed) when (killed is InvalidOperationException or Win32Exception)
			{
				// Already gone.
			}
		}

		_process.Dispose();
	}
}
