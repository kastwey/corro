namespace CorroServer.Models.Corro;

/// <summary>Family rules from manifest <c>chessRules</c>, overridable by the host through the
/// package's house rules. The moves themselves are not configurable: they are the laws of chess.</summary>
public sealed record ChessRulesConfig
{
	/// <summary>Who takes the white pieces: "random" (the default), "host" or "guest". See
	/// <see cref="Services.Corro.HouseRuleCatalog.ChessWhiteChoices"/>.</summary>
	public string White { get; init; } = "random";
}
