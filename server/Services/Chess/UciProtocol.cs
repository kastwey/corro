using System.Globalization;

namespace CorroServer.Services.Chess;

/// <summary>One scored line of a search: the move it starts with and what it is worth.</summary>
public readonly record struct UciScore(int Rank, string Move, int Score);

/// <summary>The text half of the UCI protocol. Pure.</summary>
public static class UciProtocol
{
	/// <summary>A forced mate in n moves is worth this much minus n.</summary>
	public const int MateScore = 10_000;

	public static string Position(string startFen, IReadOnlyCollection<string> moves)
		=> $"position fen {startFen}" + (moves.Count > 0 ? $" moves {string.Join(' ', moves)}" : "");

	/// <summary>Reads "info … multipv 2 score cp -31 … pv e7e5 …"; null for every other line.</summary>
	public static UciScore? ParseInfo(string line)
	{
		var words = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
		var score = Array.IndexOf(words, "score");
		var variation = Array.IndexOf(words, "pv");
		if (words.Length == 0 || words[0] != "info" || score < 0 || score + 2 >= words.Length
			|| variation < 0 || variation + 1 >= words.Length
			|| !int.TryParse(words[score + 2], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var value))
		{
			return null;
		}

		if (words[score + 1] == "mate")
		{
			value = value > 0 ? MateScore - value : -(MateScore + value);
		}
		else if (words[score + 1] != "cp")
		{
			return null;
		}

		var ranked = Array.IndexOf(words, "multipv");
		var rank = ranked >= 0 && ranked + 1 < words.Length && int.TryParse(words[ranked + 1], out var parsed) ? parsed : 1;
		return new UciScore(rank, words[variation + 1], value);
	}

	/// <summary>The last score reported for each move.</summary>
	public static IReadOnlyList<UciScore> LatestScores(IEnumerable<string> lines)
	{
		var latest = new Dictionary<string, UciScore>();
		foreach (var line in lines)
		{
			if (ParseInfo(line) is { } score)
			{
				latest[score.Move] = score;
			}
		}

		return latest.Values.ToList();
	}

	/// <summary>What the engine finally thought of the position: its last score for the best line.</summary>
	public static int? LatestBestScore(IEnumerable<string> lines)
		=> lines.Select(ParseInfo).LastOrDefault(score => score is { Rank: 1 })?.Score;

	/// <summary>The move of a "bestmove e2e4 ponder e7e5" line, or null when there is none.</summary>
	public static string? ParseBestMove(string line)
	{
		var words = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
		return words is ["bestmove", var move, ..] && move != "(none)" ? move : null;
	}
}
