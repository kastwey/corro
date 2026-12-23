using CorroServer.Services.Chess;

namespace CorroServer.Tests;

/// <summary>
/// A <see cref="FactAttribute"/> that needs the real chess engine and SKIPS where it is not
/// installed (tools/install-stockfish.ps1 installs it). With <c>CORRO_REQUIRE_STOCKFISH=1</c>,
/// which CI sets, a missing engine FAILS instead: a broken download must not look like a green run.
/// The engine is found like the server finds it, plus the variable that configures the server.
/// </summary>
public sealed class StockfishFactAttribute : FactAttribute
{
	public static ChessEngineOptions Options => new()
	{
		Path = Environment.GetEnvironmentVariable("ChessEngine__Path"),
		MoveTimeMs = 150,
	};

	public static string? EnginePath => ChessEngineLocator.Find(Options, development: true);

	public StockfishFactAttribute()
	{
		if (EnginePath is not null)
		{
			return;
		}

		if (Environment.GetEnvironmentVariable("CORRO_REQUIRE_STOCKFISH") == "1")
		{
			throw new InvalidOperationException("CORRO_REQUIRE_STOCKFISH=1 but no chess engine was found.");
		}

		Skip = "Stockfish is not installed — run tools/install-stockfish.ps1 to run the real-engine tests.";
	}
}
