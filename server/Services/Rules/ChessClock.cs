using CorroServer.Models;
using CorroServer.Models.Corro;

namespace CorroServer.Services.Rules;

/// <summary>
/// Pure rules of the chess clock: how much each side has, when it runs and when a flag falls. The
/// current time is always an argument, so nothing here waits for anything.
///
/// The clocks stand still until BOTH sides have made their first move. A page that is still loading,
/// or a board that is still introducing itself aloud, costs nobody any time.
/// </summary>
public static class ChessClock
{
	public const int MinMinutes = 1;
	public const int MaxMinutes = 180;
	public const int MaxIncrementSeconds = 60;

	private const int MovesBeforeRunning = 2;

	/// <summary>The minutes per side and the seconds added per move, or null without a clock.</summary>
	public static (int Minutes, int Increment)? TimeControl(ChessRulesConfig rules)
	{
		if (rules.Clock == ChessRulesConfig.NoClock)
		{
			return null;
		}

		if (rules.Clock == ChessRulesConfig.CustomClock)
		{
			return (rules.ClockMinutes, rules.ClockIncrement);
		}

		var parts = rules.Clock.Split('+');
		return (int.Parse(parts[0]), int.Parse(parts[1]));
	}

	public static ChessClockState? Create(ChessRulesConfig rules)
		=> TimeControl(rules) is not { } control ? null : new ChessClockState
		{
			WhiteMs = control.Minutes * 60_000,
			BlackMs = control.Minutes * 60_000,
			IncrementMs = control.Increment * 1000,
		};

	/// <summary>What this side has left at this moment, never below zero.</summary>
	public static int RemainingMs(ChessState chess, bool white, DateTime nowUtc)
	{
		var clock = chess.Clock!;
		var banked = white ? clock.WhiteMs : clock.BlackMs;
		return clock.RunningSince is { } since && WhiteToMove(chess) == white
			? AuthoritativeCountdown.Evaluate(since, banked, nowUtc).RemainingMilliseconds
			: banked;
	}

	/// <summary>Whether the player on turn has run out of time.</summary>
	public static bool FlagFell(ChessState chess, DateTime nowUtc)
		=> chess is { Outcome: null, Clock.RunningSince: not null } && RemainingMs(chess, WhiteToMove(chess), nowUtc) == 0;

	/// <summary>Accounts for the move just played, with the position already on the other side's
	/// turn. True when this move is the one that sets the clocks running.</summary>
	public static bool Press(ChessState chess, DateTime nowUtc)
	{
		if (chess.Clock is not { } clock)
		{
			return false;
		}

		var wasRunning = clock.RunningSince is not null;
		if (clock.RunningSince is { } since)
		{
			var moverIsWhite = !WhiteToMove(chess);
			var left = AuthoritativeCountdown.Evaluate(since, moverIsWhite ? clock.WhiteMs : clock.BlackMs, nowUtc)
				.RemainingMilliseconds + clock.IncrementMs;
			clock = moverIsWhite ? clock with { WhiteMs = left } : clock with { BlackMs = left };
		}

		var runs = chess.Outcome == null && chess.Moves.Count >= MovesBeforeRunning;
		// Replaced in one step: the timer reads it without the command lock.
		chess.Clock = clock with { RunningSince = runs ? nowUtc : null };
		return runs && !wasRunning;
	}

	/// <summary>Freezes both clocks at what they show.</summary>
	public static void Stop(ChessState chess, DateTime nowUtc)
	{
		if (chess.Clock is { RunningSince: not null } clock)
		{
			chess.Clock = clock with
			{
				WhiteMs = RemainingMs(chess, white: true, nowUtc),
				BlackMs = RemainingMs(chess, white: false, nowUtc),
				RunningSince = null,
			};
		}
	}

	/// <summary>Begins the current turn again. For a match brought back after the server stopped:
	/// the time nobody could play in belongs to no one.</summary>
	public static void Resume(ChessState chess, DateTime nowUtc)
	{
		if (chess.Clock is { RunningSince: not null } clock)
		{
			chess.Clock = clock with { RunningSince = nowUtc };
		}
	}

	private static bool WhiteToMove(ChessState chess) => ChessRulebook.Position(chess).WhiteToMove;
}
