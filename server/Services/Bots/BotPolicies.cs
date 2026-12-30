using CorroServer.Models;

namespace CorroServer.Services.Bots;

/// <summary>
/// The strengths a family's bots can play at, in ELO points. Values below
/// <see cref="ApproximateBelow"/> are the engine's own approximation rather than a calibrated
/// rating, and the interface must say so.
/// </summary>
public sealed record BotStrengthRange(int Min, int Max, int Step, int Default, int ApproximateBelow)
{
	/// <summary>The step is a convenience of the lobby's field, not a limit of the bot.</summary>
	public bool Accepts(int elo) => elo >= Min && elo <= Max;
}

/// <summary>
/// One family's bot BRAIN: a pure decision function. It receives the bot's PROJECTED view
/// of the state — the same thing a human client sees, hidden information stripped — and
/// returns the bot's next command, or null when the bot has nothing to do right now.
///
/// Policies are pure on purpose: no I/O, no engine internals, no timing. Everything a
/// policy needs (deck catalog, the game's EFFECTIVE rules with the host's house-rule
/// choices applied) travels inside the state itself, so a bot automatically honours
/// whatever the package and the lobby configured. The engine never knows bots exist —
/// their commands enter through the same pipeline as a human's (see <see cref="BotDriver"/>).
///
/// A brain that needs an outside engine and real time (chess) implements
/// <see cref="DecideAsync"/> as well, and keeps <see cref="Decide"/> as its pure fallback.
/// </summary>
public interface IBotPolicy
{
	/// <summary>The gameType this policy plays ("journey", "track"…).</summary>
	string GameType { get; }

	/// <summary>The bot's next command over its projected <paramref name="view"/>, or null.</summary>
	GameCommand? Decide(GameState view, string botId);

	/// <summary>The same decision for a policy that takes time. The view may be the LIVE state:
	/// read what is needed from it before the first await.</summary>
	Task<GameCommand?> DecideAsync(GameState view, string botId, CancellationToken ct)
		=> Task.FromResult(Decide(view, botId));

	/// <summary>True when deciding takes real time, so the driver lets the bot think DURING its
	/// humanizing pause instead of after it.</summary>
	bool ThinksDuringPause => false;

	/// <summary>Whether a decision taken a moment ago still answers the current view. The driver
	/// asks after a policy that <see cref="ThinksDuringPause"/>; a stale decision is dropped and
	/// taken again within the same pause.</summary>
	bool StillApplies(GameCommand command, GameState view, string botId) => true;

	/// <summary>How long the bot may take over this decision, pause included: the usual time, or less
	/// when its own clock is running out. Asked of a policy that <see cref="ThinksDuringPause"/>.</summary>
	TimeSpan PauseFor(GameState view, string botId, TimeSpan usual) => usual;

	/// <summary>The strengths the host can choose from, or null when this bot has only one.</summary>
	BotStrengthRange? Strength => null;

	/// <summary>Whether a bot can be seated now: false when it depends on something this server
	/// does not have.</summary>
	Task<bool> IsReadyAsync(CancellationToken ct) => Task.FromResult(true);
}

/// <summary>
/// The bot-policy registry — the only place bot brains are enumerated, mirroring
/// <c>GameFamilies</c>: adding a family's bot means writing one policy class and
/// registering it here, not touching the driver or the lobby.
/// </summary>
public static class BotPolicies
{
	private static readonly IBotPolicy[] All =
	{
		new PropertyBotPolicy(),
		new JourneyBotPolicy(),
		new TrackBotPolicy(),
		new AssemblyBotPolicy(),
		new DraftBotPolicy(),
		new SheddingBotPolicy(),
		new ExplodingBotPolicy(),
		// Without its engine, which only dependency injection can hand over: enough to know that
		// chess has bots and how strong they can be. BotDriver holds the one that plays.
		new ChessBotPolicy(),
	};

	/// <summary>The policy for a family, or null when that family has no bot yet.</summary>
	public static IBotPolicy? For(string? gameType)
		=> All.FirstOrDefault(p => p.GameType == gameType);

	/// <summary>Whether games of this family can seat bots (the lobby's AddBot guard).</summary>
	public static bool Supports(string? gameType) => For(gameType) != null;

	/// <summary>The strengths a family's bots can play at, or null when they have only one.</summary>
	public static BotStrengthRange? StrengthFor(string? gameType) => For(gameType)?.Strength;
}
