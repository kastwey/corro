namespace CorroServer.Services.Chess;

/// <summary>
/// The engine of the E2E environment: it answers what the suite queued, in order, and remembers
/// what it was asked, so a spec can prove that the strength chosen in the lobby got here. An
/// unscripted question is an error, never a made-up move, exactly like an unscripted die.
/// </summary>
public sealed class ScriptedChessEngine : IChessEngine
{
	private readonly object _lock = new();
	private readonly Queue<ChessEngineResult> _replies = new();
	private ChessEngineRequest? _lastRequest;
	private int _unscripted;

	/// <summary>Queues replies; each takes <paramref name="score"/> as the engine's opinion.</summary>
	public int Enqueue(IEnumerable<string> moves, int score = 0)
	{
		lock (_lock)
		{
			foreach (var move in moves)
			{
				_replies.Enqueue(new ChessEngineResult(move, score));
			}

			return _replies.Count;
		}
	}

	public void Reset()
	{
		lock (_lock)
		{
			_replies.Clear();
			_lastRequest = null;
			_unscripted = 0;
		}
	}

	/// <summary>The last question asked, the replies left and how many questions found none.</summary>
	public (ChessEngineRequest? LastRequest, int Pending, int Unscripted) Snapshot()
	{
		lock (_lock)
		{
			return (_lastRequest, _replies.Count, _unscripted);
		}
	}

	public Task<bool> IsReadyAsync(CancellationToken ct) => Task.FromResult(true);

	public Task<ChessEngineResult> SearchAsync(ChessEngineRequest request, CancellationToken ct)
	{
		lock (_lock)
		{
			_lastRequest = request;
			if (_replies.TryDequeue(out var reply))
			{
				return Task.FromResult(reply);
			}

			_unscripted++;
			throw new InvalidOperationException(
				$"The chess engine has no scripted reply after [{string.Join(' ', request.Moves)}]. " +
				"Queue one with POST /e2e/chess/moves before handing the turn to the bot.");
		}
	}
}
