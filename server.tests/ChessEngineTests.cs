using System.Diagnostics;
using CorroServer.Services.Chess;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>Everything about talking to a chess engine that can be proven without one: the
/// protocol's text, the strengths it does not offer, where the binary is and how it misbehaves.</summary>
public class ChessEngineTests
{
	// ── Protocol ─────────────────────────────────────────────────────────────

	[Theory]
	[InlineData("info depth 12 seldepth 18 multipv 2 score cp -31 nodes 99 nps 1 time 7 pv e7e5 g1f3", 2, "e7e5", -31)]
	[InlineData("info depth 1 score cp 25 pv e2e4", 1, "e2e4", 25)]
	[InlineData("info depth 5 multipv 1 score mate 3 pv a1a8 g8h7", 1, "a1a8", 9997)]
	[InlineData("info depth 5 multipv 1 score mate -2 pv g8h8", 1, "g8h8", -9998)]
	[InlineData("info depth 5 multipv 1 score cp 80 lowerbound nodes 9 pv d2d4", 1, "d2d4", 80)]
	public void Scored_lines_are_read(string line, int rank, string move, int score)
		=> Assert.Equal(new UciScore(rank, move, score), UciProtocol.ParseInfo(line));

	[Theory]
	[InlineData("")]
	[InlineData("info string NNUE evaluation using nn.nnue")]
	[InlineData("info depth 3 currmove e2e4 currmovenumber 1")]
	[InlineData("info depth 3 score cp")]
	[InlineData("info depth 3 score cp x pv e2e4")]
	[InlineData("info depth 3 score wdl 4 pv e2e4")]
	[InlineData("info depth 0 score mate 0")]
	[InlineData("bestmove e2e4 ponder e7e5")]
	public void Other_lines_are_ignored(string line) => Assert.Null(UciProtocol.ParseInfo(line));

	[Fact]
	public void Only_the_latest_word_on_each_move_counts()
	{
		var lines = new[]
		{
			"info depth 1 multipv 1 score cp 10 pv e2e4",
			"info depth 1 multipv 2 score cp 5 pv d2d4",
			"info depth 2 multipv 1 score cp 40 pv d2d4",
			"info depth 2 multipv 2 score cp -7 pv e2e4",
			"bestmove d2d4",
		};

		Assert.Equal(new[] { ("d2d4", 40), ("e2e4", -7) },
			UciProtocol.LatestScores(lines).Select(s => (s.Move, s.Score)).OrderBy(s => s.Move));
		Assert.Equal(40, UciProtocol.LatestBestScore(lines));
		Assert.Null(UciProtocol.LatestBestScore(new[] { "bestmove d2d4" }));
	}

	[Theory]
	[InlineData("bestmove e2e4 ponder e7e5", "e2e4")]
	[InlineData("bestmove e7e8q", "e7e8q")]
	[InlineData("bestmove (none)", null)]
	[InlineData("bestmove", null)]
	[InlineData("info depth 1", null)]
	public void The_chosen_move_is_read(string line, string? move) => Assert.Equal(move, UciProtocol.ParseBestMove(line));

	[Fact]
	public void A_position_is_its_start_and_every_move_since()
	{
		Assert.Equal("position fen X", UciProtocol.Position("X", Array.Empty<string>()));
		Assert.Equal("position fen X moves e2e4 e7e5", UciProtocol.Position("X", new[] { "e2e4", "e7e5" }));
	}

	// ── Approximated strengths ───────────────────────────────────────────────

	[Theory]
	[InlineData(400, 200)]
	[InlineData(510, 170)]
	[InlineData(735, 130)]
	[InlineData(920, 100)]
	[InlineData(1030, 85)]
	[InlineData(1160, 70)]
	[InlineData(1250, 60)]
	[InlineData(1320, 50)]
	[InlineData(100, 200)]
	[InlineData(2000, 50)]
	public void Measured_strengths_use_the_measured_temperature(int elo, double temperature)
		=> Assert.Equal(temperature, ChessStrength.TemperatureFor(elo), 6);

	[Fact]
	public void Between_two_measurements_the_logarithm_is_interpolated_and_strength_only_grows()
	{
		Assert.Equal(Math.Sqrt(200 * 170), ChessStrength.TemperatureFor(455), 6);
		var temperatures = Enumerable.Range(40, 93).Select(tens => ChessStrength.TemperatureFor(tens * 10)).ToList();
		Assert.Equal(temperatures.OrderByDescending(t => t), temperatures);
		Assert.Equal(temperatures.Count, temperatures.Distinct().Count());
	}

	[Fact]
	public void A_move_is_drawn_in_proportion_to_how_little_it_loses()
	{
		// At temperature 100, losing 100 centipawns weighs 1/e: shares of about 0.73 and 0.27.
		var moves = new[] { new UciScore(1, "good", 50), new UciScore(2, "worse", -50) };

		Assert.Equal("good", ChessStrength.Pick(moves, 100, 0).Move);
		Assert.Equal("good", ChessStrength.Pick(moves, 100, 0.73).Move);
		Assert.Equal("worse", ChessStrength.Pick(moves, 100, 0.74).Move);
		Assert.Equal("worse", ChessStrength.Pick(moves, 100, 0.999999).Move);
		// The order of the list is not the judgement: the best score is, wherever it stands.
		Assert.Equal("good", ChessStrength.Pick(moves.Reverse().ToList(), 100, 0.28).Move);
	}

	[Fact]
	public void Nothing_loses_more_than_the_cap_so_even_missing_a_mate_stays_possible()
	{
		var moves = new[] { new UciScore(1, "mates", 9999), new UciScore(2, "blunder", -9999) };
		var share = Math.Exp(-1000 / 200.0) / (1 + Math.Exp(-1000 / 200.0));

		Assert.Equal("mates", ChessStrength.Pick(moves, 200, 1 - share - 1e-6).Move);
		Assert.Equal("blunder", ChessStrength.Pick(moves, 200, 1 - share + 1e-6).Move);
	}

	// ── The binary ───────────────────────────────────────────────────────────

	[Fact]
	public void The_engine_is_looked_for_in_order_of_intent()
	{
		var name = OperatingSystem.IsWindows() ? "stockfish.exe" : "stockfish";
		var app = Path.Combine(Path.GetTempPath(), "repo", "server", "bin");
		var configured = Path.Combine(Path.GetTempPath(), "mine");
		var published = Path.Combine(app, "Engines", "stockfish", name);
		var repository = Path.Combine(Path.GetTempPath(), "repo", ".stockfish", name);
		var onPath = Path.Combine(Path.GetTempPath(), "tools", name);
		var installed = new HashSet<string> { configured, published, repository, onPath };
		string? Find(bool development, string? setting = null) => ChessEngineLocator.Find(
			setting, app, development, $"nowhere{Path.PathSeparator}{Path.GetDirectoryName(onPath)}", installed.Contains);

		Assert.Equal(configured, Find(true, configured));
		Assert.Equal(published, Find(true, "missing"));
		installed.Remove(published);
		Assert.Equal(repository, Find(true));
		Assert.Equal(onPath, Find(false)); // the repository's copy is a development convenience
		installed.Remove(repository);
		Assert.Equal(onPath, Find(true));
		installed.Clear();
		Assert.Null(Find(true));
	}

	[Fact]
	public void A_lost_executable_bit_is_put_back_and_a_copy_is_executable()
	{
		if (OperatingSystem.IsWindows())
		{
			return; // no such bit there
		}

		var folder = Directory.CreateTempSubdirectory("corro-engine-test-").FullName;
		try
		{
			var file = Path.Combine(folder, "engine");
			File.WriteAllText(file, "#!/bin/sh\n");
			File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);

			Assert.Equal((file, null), ChessEngineLocator.MakeExecutable(file));
			Assert.True(File.GetUnixFileMode(file).HasFlag(UnixFileMode.UserExecute));

			var (copy, temporary) = ChessEngineLocator.CopyExecutable(file);
			Assert.True(File.GetUnixFileMode(copy).HasFlag(UnixFileMode.UserExecute));
			Assert.Equal(temporary, Path.GetDirectoryName(copy));
			Directory.Delete(temporary!, recursive: true);
		}
		finally
		{
			Directory.Delete(folder, recursive: true);
		}
	}

	// ── Misbehaving engines (small shell scripts, so not on Windows) ─────────

	private const string Handshake = """
		#!/bin/sh
		echo start >> "$0.log"
		while read -r line; do
			echo "$line" >> "$0.log"
			case "$line" in
				uci) echo uciok ;;
				isready) echo readyok ;;
				quit) exit 0 ;;

		""";

	private static async Task WithEngineAsync(string script, Func<UciChessEngine, Func<string[]>, Task> test)
	{
		if (OperatingSystem.IsWindows())
		{
			return;
		}

		var folder = Directory.CreateTempSubdirectory("corro-engine-test-").FullName;
		var file = Path.Combine(folder, "engine");
		try
		{
			// No executable bit: the engine is expected to deal with that itself.
			File.WriteAllText(file, script.Replace("\r", ""));
			await using var engine = new UciChessEngine(
				new ChessEngineOptions { SearchTimeoutMs = 300, StartTimeoutMs = 5_000, MoveTimeMs = 42 },
				() => file, () => 0.999999);
			await test(engine, () => File.ReadAllLines(file + ".log"));
		}
		finally
		{
			Directory.Delete(folder, recursive: true);
		}
	}

	private static Task<ChessEngineResult> Ask(UciChessEngine engine, int elo, params string[] moves)
		=> engine.SearchAsync(new ChessEngineRequest(ChessPosition.InitialFen, moves, elo), CancellationToken.None);

	[Fact]
	public Task Each_question_sets_the_strength_it_needs_and_only_what_changed()
		=> WithEngineAsync(Handshake + """
				"go depth 1") echo "info depth 1 multipv 1 score cp 30 pv e2e4"; echo "info depth 1 multipv 2 score cp 20 pv a2a3"; echo "bestmove e2e4" ;;
				go*) echo "info depth 9 score cp 30 pv e2e4"; echo "bestmove e2e4" ;;
			esac
		done
		""", async (engine, log) =>
		{
			Assert.Equal(new ChessEngineResult("e2e4", 30), await Ask(engine, 1800));
			// Drawn, not simply the best: the roll of this test picks the last one.
			Assert.Equal(new ChessEngineResult("a2a3", 30), await Ask(engine, 1000, "e2e4", "e7e5"));
			await Ask(engine, 1800, "d2d4");

			Assert.Equal(new[]
			{
				"start", "uci", "setoption name Threads value 1", "setoption name Hash value 16", "isready",
				"setoption name UCI_LimitStrength value true", "setoption name MultiPV value 1", "setoption name UCI_Elo value 1800",
				"ucinewgame", "isready", $"position fen {ChessPosition.InitialFen}", "go movetime 42",
				// The same match goes on: no new game.
				"setoption name UCI_LimitStrength value false", "setoption name MultiPV value 256",
				$"position fen {ChessPosition.InitialFen} moves e2e4 e7e5", "go depth 1",
				// Another match, back to one line and to the engine's own limit.
				"setoption name UCI_LimitStrength value true", "setoption name MultiPV value 1",
				"ucinewgame", "isready", $"position fen {ChessPosition.InitialFen} moves d2d4", "go movetime 42",
			}, log());
		});

	[Fact]
	public Task A_search_that_overruns_is_stopped_and_its_answer_used()
		=> WithEngineAsync(Handshake + """
				stop) echo "bestmove d2d4" ;;
			esac
		done
		""", async (engine, log) =>
		{
			Assert.Equal(new ChessEngineResult("d2d4", null), await Ask(engine, 1500));
			Assert.Single(log(), "start");
		});

	[Fact]
	public Task A_silent_engine_is_restarted_once_and_then_given_up()
		=> WithEngineAsync(Handshake + """
			esac
		done
		""", async (engine, log) =>
		{
			await Assert.ThrowsAsync<ChessEngineException>(() => Ask(engine, 1500));
			Assert.Equal(2, log().Count(line => line == "start"));
		});

	[Fact]
	public Task An_engine_that_dies_on_every_question_is_reported_not_waited_for()
		=> WithEngineAsync(Handshake + """
				go*) exit 1 ;;
			esac
		done
		""", async (engine, log) =>
		{
			var clock = Stopwatch.StartNew();
			await Assert.ThrowsAsync<ChessEngineException>(() => Ask(engine, 1500));
			Assert.Equal(2, log().Count(line => line == "start"));
			Assert.True(clock.ElapsedMilliseconds < 5_000);
		});

	[Fact]
	public Task An_engine_that_does_not_start_is_not_ready()
		=> WithEngineAsync("#!/bin/sh\nexit 127\n", async (engine, _) =>
			Assert.False(await engine.IsReadyAsync(CancellationToken.None)));

	[Fact]
	public async Task Without_a_binary_nothing_is_ready_and_a_question_says_why()
	{
		await using var engine = new UciChessEngine(new ChessEngineOptions(), () => null);

		Assert.False(await engine.IsReadyAsync(CancellationToken.None));
		await Assert.ThrowsAsync<ChessEngineException>(() => Ask(engine, 1500));
	}

	// ── The scripted double of the E2E environment ───────────────────────────

	[Fact]
	public async Task The_scripted_engine_answers_in_order_remembers_the_question_and_never_invents()
	{
		var engine = new ScriptedChessEngine();
		Assert.True(await engine.IsReadyAsync(CancellationToken.None));
		Assert.Equal(2, engine.Enqueue(new[] { "e7e5", "b8c6" }, score: -40));
		var request = new ChessEngineRequest(ChessPosition.InitialFen, new[] { "e2e4" }, 1700);

		Assert.Equal(new ChessEngineResult("e7e5", -40), await engine.SearchAsync(request, CancellationToken.None));
		Assert.Equal("b8c6", (await engine.SearchAsync(request, CancellationToken.None)).BestMove);
		await Assert.ThrowsAsync<InvalidOperationException>(() => engine.SearchAsync(request, CancellationToken.None));

		Assert.Equal((request, 0, 1), engine.Snapshot());
		engine.Reset();
		Assert.Equal((null, 0, 0), engine.Snapshot());
	}
}
