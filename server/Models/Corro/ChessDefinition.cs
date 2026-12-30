namespace CorroServer.Models.Corro;

/// <summary>Family rules from manifest <c>chessRules</c>, overridable by the host through the
/// package's house rules. The moves themselves are not configurable: they are the laws of chess.</summary>
public sealed record ChessRulesConfig
{
	/// <summary>Who takes the white pieces: "random" (the default), "host" or "guest". See
	/// <see cref="Services.Corro.HouseRuleCatalog.ChessWhiteChoices"/>.</summary>
	public string White { get; init; } = "random";

	public const string NoClock = "none";
	public const string CustomClock = "custom";

	/// <summary>The time control: "none", minutes and seconds per move ("5+3"), or "custom" for the
	/// two numbers below. See <see cref="Services.Corro.HouseRuleCatalog.ChessClockChoices"/>.</summary>
	public string Clock { get; init; } = NoClock;

	/// <summary>With a custom clock, the minutes each player has for the whole match.</summary>
	public int ClockMinutes { get; init; } = 10;

	/// <summary>With a custom clock, the seconds each player gains after every move.</summary>
	public int ClockIncrement { get; init; } = 5;
}
