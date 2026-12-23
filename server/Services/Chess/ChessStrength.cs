using CorroServer.Services.Bots;

namespace CorroServer.Services.Chess;

/// <summary>
/// How a requested ELO becomes play. From <see cref="EngineMinimum"/> up, Stockfish limits itself
/// (UCI_LimitStrength + UCI_Elo) and the number is its own calibration. Below that it offers
/// nothing, so a weaker player is approximated here: every legal move is scored at depth 1 and one
/// is drawn at random, a move costing d centipawns being exp(-d/T) times as likely as the best.
///
/// The temperatures come from matches of 150 to 300 games between neighbouring temperatures and
/// against UCI_Elo 1320 at a short move time, where T = 50 played level. Each link carries some
/// 40 points of error (95 %), which accumulates downwards, and engines among themselves are not
/// people: 400 means "much weaker than 800", not a rating anybody could verify. The interface
/// must therefore call everything below the minimum an approximation.
/// </summary>
public static class ChessStrength
{
	/// <summary>The weakest strength Stockfish calibrates itself.</summary>
	public const int EngineMinimum = 1320;

	public static readonly BotStrengthRange Range = new(Min: 400, Max: 3190, Step: 10, Default: 1200, ApproximateBelow: EngineMinimum);

	/// <summary>Worse than this is simply losing; the cap keeps a blunder barely possible.</summary>
	private const int WorstLoss = 1000;

	private static readonly (int Elo, double Temperature)[] Calibration =
	{
		(400, 200), (510, 170), (735, 130), (920, 100), (1030, 85), (1160, 70), (1250, 60), (EngineMinimum, 50),
	};

	/// <summary>The softmax temperature of a strength, interpolated on its logarithm.</summary>
	public static double TemperatureFor(int elo)
	{
		var clamped = Math.Clamp(elo, Calibration[0].Elo, Calibration[^1].Elo);
		var upper = Math.Max(1, Array.FindIndex(Calibration, point => point.Elo >= clamped));
		var (low, high) = (Calibration[upper - 1], Calibration[upper]);
		var share = (double)(clamped - low.Elo) / (high.Elo - low.Elo);
		return Math.Exp(Math.Log(low.Temperature) + (share * (Math.Log(high.Temperature) - Math.Log(low.Temperature))));
	}

	/// <summary>Draws one of the scored moves; <paramref name="roll"/> is uniform in [0, 1).</summary>
	public static UciScore Pick(IReadOnlyList<UciScore> moves, double temperature, double roll)
	{
		var best = moves.Max(move => move.Score);
		var weights = moves.Select(move => Math.Exp(-Math.Min(WorstLoss, best - move.Score) / temperature)).ToArray();
		var remaining = roll * weights.Sum();
		for (var i = 0; i < moves.Count; i++)
		{
			remaining -= weights[i];
			if (remaining < 0)
			{
				return moves[i];
			}
		}

		return moves[^1]; // only rounding error gets here
	}
}
