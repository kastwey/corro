using System.Diagnostics;
using CorroServer.Services.Chess;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>The real engine over a real pipe: strength, mate, recovery and a clean goodbye.</summary>
public class StockfishIntegrationTests
{
	private static UciChessEngine NewEngine(ChessEngineOptions? options = null)
		=> new(options ?? StockfishFactAttribute.Options, () => StockfishFactAttribute.EnginePath, new Random(7).NextDouble);

	private static ChessEngineRequest Ask(int elo, string fen = ChessPosition.InitialFen, params string[] moves)
		=> new(fen, moves, elo);

	[StockfishFact]
	public async Task Every_strength_plays_legal_moves_on_one_shared_process()
	{
		await using var engine = NewEngine();
		Assert.True(await engine.IsReadyAsync(CancellationToken.None));
		var process = engine.ProcessId;

		// The strengths alternate on purpose: each request must set up the engine for itself.
		foreach (var elo in new[] { 400, 1320, 2500, 400, 3190 })
		{
			var position = ChessPosition.FromFen(ChessPosition.InitialFen);
			var played = new List<string>();
			for (var ply = 0; ply < 6; ply++)
			{
				var answer = await engine.SearchAsync(new ChessEngineRequest(ChessPosition.InitialFen, played, elo), CancellationToken.None);
				var move = ChessMove.Parse(answer.BestMove);
				Assert.True(move is { } legal && position.IsLegal(legal), $"{answer.BestMove} at {elo}");
				Assert.NotNull(answer.Score);
				position = position.Play(move.Value);
				played = played.Append(answer.BestMove).ToList();
			}
		}

		Assert.Equal(process, engine.ProcessId);
	}

	[StockfishFact]
	public async Task A_strong_engine_finds_mate_in_one_and_knows_it()
	{
		await using var engine = NewEngine();
		var answer = await engine.SearchAsync(Ask(3190, "6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1"), CancellationToken.None);

		Assert.Equal("a1a8", answer.BestMove);
		Assert.True(answer.Score > 9000, $"score {answer.Score}");
	}

	[StockfishFact]
	public async Task The_score_speaks_for_the_side_to_move()
	{
		await using var engine = NewEngine();
		// Black to move, a queen down: bad news for whoever is asked.
		foreach (var elo in new[] { 800, 2500 })
		{
			var answer = await engine.SearchAsync(Ask(elo, "4k3/8/8/8/8/8/PPPP4/3QK3 b - - 0 1"), CancellationToken.None);
			Assert.True(answer.Score < -300, $"score {answer.Score} at {elo}");
		}
	}

	[StockfishFact]
	public async Task A_killed_process_is_replaced_without_the_caller_noticing()
	{
		await using var engine = NewEngine();
		await engine.SearchAsync(Ask(2000), CancellationToken.None);
		var first = engine.ProcessId!.Value;

		// Between two questions…
		Kill(first);
		Assert.NotEmpty((await engine.SearchAsync(Ask(2000), CancellationToken.None)).BestMove);
		var second = engine.ProcessId!.Value;
		Assert.NotEqual(first, second);

		// …and in the middle of one.
		var search = engine.SearchAsync(Ask(2000), CancellationToken.None);
		await Task.Delay(30);
		Kill(second);
		Assert.NotEmpty((await search).BestMove);
	}

	[StockfishFact]
	public async Task A_cancelled_search_leaves_the_conversation_in_step()
	{
		var options = StockfishFactAttribute.Options;
		options.MoveTimeMs = 5_000;
		await using var engine = NewEngine(options);
		await engine.IsReadyAsync(CancellationToken.None);
		var process = engine.ProcessId;
		using var cancel = new CancellationTokenSource(100);

		var clock = Stopwatch.StartNew();
		await Assert.ThrowsAnyAsync<OperationCanceledException>(() => engine.SearchAsync(Ask(3000), cancel.Token));
		Assert.True(clock.ElapsedMilliseconds < 3_000, "the search was not interrupted");

		// The next answer is about ITS position, not a leftover of the cancelled one.
		options.MoveTimeMs = 150;
		var answer = await engine.SearchAsync(Ask(3000, "6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1"), CancellationToken.None);
		Assert.Equal("a1a8", answer.BestMove);
		Assert.Equal(process, engine.ProcessId);
	}

	[StockfishFact]
	public async Task Disposing_leaves_no_process_behind_even_during_a_search()
	{
		var options = StockfishFactAttribute.Options;
		options.MoveTimeMs = 5_000;
		var engine = NewEngine(options);
		await engine.IsReadyAsync(CancellationToken.None);
		var process = engine.ProcessId!.Value;
		var search = engine.SearchAsync(Ask(3000), CancellationToken.None);

		await engine.DisposeAsync();

		await Assert.ThrowsAnyAsync<OperationCanceledException>(() => search);
		// A zombie would still be found by its id.
		Assert.Throws<ArgumentException>(() => Process.GetProcessById(process));
	}

	[StockfishFact]
	public async Task An_idle_engine_stops_and_the_next_question_starts_it_again()
	{
		var options = StockfishFactAttribute.Options;
		options.IdleMinutes = 0.005; // 300 ms
		await using var engine = NewEngine(options);
		await engine.SearchAsync(Ask(400), CancellationToken.None);

		var deadline = DateTime.UtcNow.AddSeconds(20);
		while (engine.ProcessId != null && DateTime.UtcNow < deadline)
		{
			await Task.Delay(50);
		}

		Assert.Null(engine.ProcessId);
		Assert.NotEmpty((await engine.SearchAsync(Ask(400), CancellationToken.None)).BestMove);
	}

	[StockfishFact]
	public async Task A_private_copy_plays_and_goes_away_with_its_process()
	{
		string? folder = null;
		await using (var engine = new UciChessEngine(StockfishFactAttribute.Options, () => StockfishFactAttribute.EnginePath,
			makeExecutable: path =>
			{
				var copy = ChessEngineLocator.CopyExecutable(path);
				folder = copy.TemporaryFolder;
				return copy;
			}))
		{
			Assert.NotEmpty((await engine.SearchAsync(Ask(2000), CancellationToken.None)).BestMove);
			Assert.True(Directory.Exists(folder));
		}

		Assert.False(Directory.Exists(folder));
	}

	private static void Kill(int processId)
	{
		using var process = Process.GetProcessById(processId);
		process.Kill();
		process.WaitForExit();
	}
}
