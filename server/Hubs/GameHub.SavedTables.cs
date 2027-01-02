using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using Microsoft.AspNetCore.SignalR;
namespace CorroServer.Hubs;

/// <summary>
/// The tables a player can come back to, as the lobby lists them.
/// </summary>
public partial class GameHub
{
	/// <summary>How many table ids one <see cref="GetGamesInfo"/> call describes. A browser
	/// remembers a week of tables; nobody sits at hundreds.</summary>
	internal const int MaxSavedGamesPerCall = 60;

	/// <summary>
	/// Resolve live info for the games the caller has saved locally. Games that no longer
	/// exist are omitted so the client can prune them from its list.
	/// </summary>
	public async Task<List<SavedGameInfo>> GetGamesInfo(List<string> gameIds)
	{
		var result = new List<SavedGameInfo>();
		if (gameIds == null || gameIds.Count == 0)
		{
			return result;
		}

		// Only ids that could be a table's, and only as many as a browser could honestly remember:
		// this call tells the caller which ids exist, so an open-ended list was a way to sweep them.
		foreach (var gameId in gameIds
			.Where(id => LobbyInput.IsIdentifier(id))
			.Distinct()
			.Take(MaxSavedGamesPerCall))
		{
			GameDocument? game;
			try
			{
				game = await _gameRepository.LoadGameAsync(gameId);
			}
			catch (Exception ex)
			{
				// Listed all the same: to the browser a missing table is one that no longer exists,
				// and it forgets its seat there.
				_logger?.LogError(ex, "Error loading saved game info for {GameId}", gameId);
				result.Add(new SavedGameInfo
				{
					GameId = gameId, Status = default, Board = string.Empty, HostId = string.Empty, Unavailable = true
				});
				continue;
			}

			if (game == null)
			{
				continue; // deleted/expired — client prunes it.
			}

			result.Add(ToSavedGameInfo(TableSummary.Of(game)));
		}

		return result;
	}

	/// <summary>How many of an account's tables the lobby lists. A cap, not a page: somebody with
	/// hundreds of old tables wants the recent ones, and the query is ordered by last activity.</summary>
	private const int MyTablesLimit = 50;

	/// <summary>
	/// Every table this ACCOUNT holds a seat at — the same shape as <see cref="GetGamesInfo"/>,
	/// answering a different question. That one enriches the ids a BROWSER remembers; this one
	/// asks who the player is, so their tables follow them to a device that has never seen them.
	///
	/// Takes no account parameter on purpose: the answer comes from the caller's own session (see
	/// GameHub.SignedInUserId). Anonymous gets an empty list rather than an error — not signing in
	/// is a normal state, not a failure, and the lobby simply has nothing extra to add.
	/// </summary>
	public async Task<List<SavedGameInfo>> GetMyTables()
	{
		var userId = SignedInUserId();
		if (userId == null)
		{
			return new List<SavedGameInfo>();
		}

		try
		{
			var games = await _gameRepository.GetGamesForUserAsync(userId, MyTablesLimit);
			// The seat this account holds is what the table was FOUND by, so say which it is: a
			// browser meeting this table for the first time has no other way to know.
			return games
				.Select(g => ToSavedGameInfo(g, g.Players.FirstOrDefault(p => p.UserId == userId)?.Id))
				.ToList();
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error listing the tables of a signed-in player");
			// The account-less list still works, so a failure here costs a player nothing they
			// had before signing in.
			return new List<SavedGameInfo>();
		}
	}

	/// <summary>
	/// How a table describes itself to the lobby's list. Shared by the two doors that ask for
	/// one — the ids a browser remembers and the seats an account holds — so both describe a
	/// table the same way and a change lands on both at once.
	/// </summary>
	private SavedGameInfo ToSavedGameInfo(TableSummary game, string? yourPlayerId = null)
	{
		var connected = _registry.ConnectedPlayerIds(game.GameId);
		return new SavedGameInfo
		{
			GameId = game.GameId,
			Status = game.Status,
			Board = game.Board,
			HostId = game.HostId,
			MaxPlayers = game.MaxPlayers,
			CreatedAt = game.CreatedAt,
			Players = game.Players.Select(p => new SavedGamePlayerInfo
			{
				Id = p.Id,
				Name = p.Name,
				Token = game.TokenOf(p),
				IsHost = p.IsHost,
				Connected = connected.Contains(p.Id)
			}).ToList(),
			YourPlayerId = yourPlayerId,
		};
	}
}
