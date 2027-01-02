using CorroServer.Models;

namespace CorroServer.Services.Corro.Families;

/// <summary>
/// Plans how a state update reaches a game's clients. Families without hidden information
/// broadcast one state to the whole game group (null plan — the caller keeps the single group
/// send). A hidden-information family gets a per-player plan: each player's connections receive
/// THEIR projection, and connections not mapped to a player (never authenticated) receive
/// nothing, because the whole state would leak hands and deck order. Every planned state is the
/// copy that is sent (<see cref="MatchContentSplit.ForWire"/>): the projection without the match
/// content.
/// </summary>
public static class GameStateFanout
{
	public sealed record Send(IReadOnlyList<string> ConnectionIds, GameState State);

	/// <summary>Null = broadcast the state as-is to the game group (no hidden information).</summary>
	public static List<Send>? PlanPerPlayer(GameState state, IGameFamily family,
		Func<string, IReadOnlyList<string>> connectionsForPlayer)
	{
		if (!family.HasHiddenInformation)
		{
			return null;
		}

		var sends = new List<Send>();
		foreach (var player in state.Players)
		{
			var connections = connectionsForPlayer(player.Id);
			if (connections.Count == 0)
			{
				continue;
			}

			sends.Add(new Send(connections, family.ProjectFor(state, player.Id).ForWire()));
		}
		return sends;
	}

	/// <summary>
	/// Who is told what a match is played with. Null = the game group, for a family that hides
	/// nothing and already states everything to it. A family with hidden information tells only
	/// the connections that hold a seat RIGHT NOW, exactly as it does with states: membership of
	/// the group is not proof of a seat, and a package's content is not for whoever once sat here.
	/// </summary>
	public static IReadOnlyList<string>? ContentRecipients(GameState state, IGameFamily family,
		Func<string, IReadOnlyList<string>> connectionsForPlayer)
		=> family.HasHiddenInformation
			? state.Players.SelectMany(player => connectionsForPlayer(player.Id)).Distinct().ToList()
			: null;
}
