using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using Microsoft.AspNetCore.SignalR;
namespace CorroServer.Hubs;

/// <summary>
/// Leaving a table, and closing one: who may act for a seat, what a departure does to the
/// table and its connections, and the host deleting it.
/// </summary>
public partial class GameHub
{
	/// <summary>
	/// Whether this caller holds that seat: the two ways the lobby can prove it, for the two
	/// things it offers a seat's holder — deleting your own table, and leaving somebody else's.
	///
	/// The seat's secret is one proof and the account that OWNS the seat is the other, and the
	/// second one is not a relaxation: an account holder can already take the seat back with
	/// <see cref="ClaimSeatAsAccount"/>, secret and all, so refusing them here only made them walk
	/// a longer road to the same place. Refusing them was in fact worse than pointless — the lobby
	/// lists the tables an account holds from any device, offers their buttons, and the buttons
	/// then failed or did nothing at all.
	///
	/// Both proofs are exact and neither is optional: an empty secret matches nothing (a seat
	/// always has one), and an anonymous caller has no account id to match, so a caller with
	/// neither is refused exactly as before. Pure and static so the rule can be tested on its own,
	/// which is where a mistake here would be expensive.
	/// </summary>
	internal static bool MayActAsSeat(LobbyPlayer seat, string? presentedSecret, string? callerUserId)
	{
		var bySecret = !string.IsNullOrEmpty(presentedSecret) && seat.PlayerSecretId == presentedSecret;
		var byAccount = !string.IsNullOrEmpty(callerUserId) && seat.UserId == callerUserId;
		return bySecret || byAccount;
	}

	/// <summary>
	/// A player gives up their seat for good.
	///
	/// Distinct from disconnecting (which keeps the seat and is how you come back) and from
	/// forfeiting a match (which retires you from the GAME and leaves you at the table). This is
	/// the one that ends the relationship: the seat goes, the re-entry code stops resolving with
	/// it, and if the table is left with nobody it is deleted rather than lingering for the
	/// retention sweep. Someone who leaves mid-match forfeits first, through the same command path
	/// a player who forfeits by hand takes, so the turn moves on and the family's own retirement
	/// rules apply instead of a seat vanishing from under the rulebook.
	/// </summary>
	public async Task LeaveTable()
	{
		try
		{
			if (!IsConnectionAuthenticated(out var playerId, out var gameId))
			{
				await Clients.Caller.SendAsync("Error", "NOT_AUTHENTICATED");
				return;
			}

			if (!await DepartTableAsync(gameId!, playerId!))
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
			}
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in LeaveTable");
			await Clients.Caller.SendAsync("Error", "LEAVE_TABLE_FAILED");
		}
	}

	/// <summary>
	/// Give up a seat, from wherever the player is standing when they decide to.
	///
	/// The body of <see cref="LeaveTable"/>, lifted out because leaving is also something you do
	/// from the LOBBY — from a list that shows tables this browser never stored, where there is no
	/// authenticated connection to that table to leave it through (see
	/// <see cref="LeaveTableFromLobby"/>). Who is allowed to do it is the caller's business; this
	/// is what leaving IS.
	///
	/// Returns false when the seat is already gone (a double click, a retried call), which is not
	/// an error to anybody but the caller who wants to say so.
	/// </summary>
	private async Task<bool> DepartTableAsync(string gameId, string playerId)
	{
		// Still playing? Then this is a forfeit as well as a departure.
		if (_registry.TryGetService(gameId!, out var service)
			&& service.GameState is { IsGameOver: false } state
			&& state.Players.Any(p => p.Id == playerId && !p.IsBankrupt))
		{
			await RunCommandAsync(gameId!, service, new DeclareBankruptcyCommand { PlayerId = playerId! });
		}

		// Taken BEFORE the seat is given up: afterwards these connections belong to nobody at the
		// table, and that is exactly why they must stop hearing it.
		var leaving = _registry.ConnectionsForPlayer(playerId, gameId);
		string? leaverName = null;
		string? newHostId = null;
		// Under the per-game lock: two people leaving at the same instant must not each save a
		// table that still seats the other.
		var saved = await _registry.MutateDocumentAsync(gameId!, document =>
		{
			var leaver = document.Players.FirstOrDefault(p => p.Id == playerId);
			if (leaver is null)
			{
				return null; // already gone (a double click, a retried call)
			}
			leaverName = leaver.Name;
			var remaining = document.Players.Where(p => p.Id != playerId).ToList();
			// The sceptre passes to the next HUMAN by arrival order — the roster IS arrival
			// order. A bot cannot host, and a player who is merely disconnected still holds
			// their seat, so being away does not cost them their place in that queue.
			newHostId = document.HostId == playerId
				? remaining.FirstOrDefault(p => !p.IsBot)?.Id
				: document.HostId;
			return document with
			{
				Players = remaining.Select(p => p with { IsHost = p.Id == newHostId }).ToList(),
				HostId = newHostId ?? document.HostId,
			};
		});

		// No table, or no such seat at it: the document comes back untouched in the second case,
		// and announcing THAT told the table that nobody in particular had just left.
		if (saved is null || leaverName is null)
		{
			return false;
		}

		// Whoever left is no longer at the table: their connections stop counting as seated there
		// and leave its groups, or they would keep receiving its chat and its state for as long
		// as the page stayed open.
		foreach (var connectionId in leaving)
		{
			_registry.ForgetGameConnection(connectionId);
			_registry.ForgetLobbyConnection(connectionId);
			await Groups.RemoveFromGroupAsync(connectionId, gameId);
			await Groups.RemoveFromGroupAsync(connectionId, $"lobby_{gameId}");
		}

		// Nobody human left: the table goes with them. A table of bots is not a table, and an
		// empty one would only sit there until the retention sweep noticed.
		if (!saved.Players.Any(p => !p.IsBot))
		{
			await Clients.Group(gameId!).SendAsync("GameDeleted", new { GameId = gameId });
			await Clients.Group($"lobby_{gameId}").SendAsync("GameDeleted", new { GameId = gameId });
			await _registry.DeleteGameAsync(gameId!, saved);
			_logger?.LogInformation("Table {GameId} deleted: its last player left", gameId);
			return true;
		}

		// The table hears who left, and who is holding the sceptre now.
		var newHostName = saved.Players.FirstOrDefault(p => p.Id == saved.HostId)?.Name;
		await Clients.Group(gameId!).SendAsync("PlayerLeftTable", new
		{
			GameId = gameId,
			PlayerId = playerId,
			PlayerName = leaverName,
			NewHostId = newHostId != null && newHostId != playerId ? saved.HostId : null,
			NewHostName = newHostId != null && newHostId != playerId ? newHostName : null,
		});
		await Clients.Group(gameId!).SendAsync("LobbyUpdated", saved.Sanitized());
		await Clients.Group($"lobby_{gameId}").SendAsync("LobbyUpdated", saved.Sanitized());
		return true;
	}

	/// <summary>
	/// Give up a seat from the LOBBY, at a table this browser may never have stored.
	///
	/// The list a signed-in player sees comes from two places — the seats this browser holds and
	/// the seats the account holds — and only the first has a session behind it. So this is the
	/// same departure as <see cref="LeaveTable"/> (the seat goes, the sceptre passes, an empty
	/// table is deleted) reached without one, authorised by the seat itself: its secret, or the
	/// account it belongs to.
	///
	/// The row this backs used to say "remove from list" and only cleared this browser's storage,
	/// which for a table the ACCOUNT was holding meant clearing nothing at all: the row came back
	/// on the next refresh. A button that cannot do what it says is worse than no button.
	/// </summary>
	public async Task LeaveTableFromLobby(string gameId, string playerId, string playerSecretId)
	{
		try
		{
			var game = await _gameRepository.LoadGameAsync(gameId);
			var seat = game?.Players.FirstOrDefault(p => p.Id == playerId);
			if (game == null || seat == null)
			{
				// Already gone, from a table already gone: confirm so the caller prunes its list.
				await Clients.Caller.SendAsync("TableLeft", new { GameId = gameId });
				return;
			}

			// The table's own id, whichever way the caller spelled it (LobbyInput.TableId).
			gameId = game.GameId;
			if (!MayActAsSeat(seat, playerSecretId, SignedInUserId()))
			{
				_logger?.LogWarning("SECURITY: Leave attempt for seat {PlayerId} in {GameId} by somebody who does not hold it",
					playerId, gameId);
				await Clients.Caller.SendAsync("Error", "NOT_AUTHENTICATED");
				return;
			}

			await DepartTableAsync(gameId, playerId);
			await Clients.Caller.SendAsync("TableLeft", new { GameId = gameId });
			_logger?.LogInformation("Seat {PlayerId} left table {GameId} from the lobby", playerId, gameId);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in LeaveTableFromLobby");
			await Clients.Caller.SendAsync("Error", "LEAVE_TABLE_FAILED");
		}
	}

	/// <summary>
	/// Permanently delete a game. Only the host may do this. Everyone currently connected
	/// to the game (or its lobby) is told via "GameDeleted" and detached from the group,
	/// losing any in-progress state; the game document and its live service are removed.
	///
	/// Two ways to BE the host, because there are two ways to be holding the seat (see
	/// <see cref="MayDeleteAsHost"/>): the seat's stored secret, which is what a browser has, and
	/// the account the seat belongs to, which is what a device that has never seen this table has.
	/// </summary>
	public async Task DeleteGameLobby(string gameId, string hostId, string hostSecretId)
	{
		try
		{
			var game = await _gameRepository.LoadGameAsync(gameId);
			if (game == null)
			{
				// Already gone: still confirm so the caller prunes it from its list.
				await Clients.Caller.SendAsync("GameDeleted", new { GameId = gameId });
				return;
			}

			// The table's own id, whichever way the caller spelled it (LobbyInput.TableId).
			gameId = game.GameId;
			var host = game.Players.FirstOrDefault(p => p.Id == hostId && p.IsHost);
			if (game.HostId != hostId || host == null
				|| !MayActAsSeat(host, hostSecretId, SignedInUserId()))
			{
				_logger?.LogWarning("SECURITY: Non-host delete attempt for game {GameId} by {HostId}", gameId, hostId);
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}

			// Tell everyone in the game and its lobby that it is gone.
			await Clients.Group(gameId).SendAsync("GameDeleted", new { GameId = gameId });
			await Clients.Group($"lobby_{gameId}").SendAsync("GameDeleted", new { GameId = gameId });

			// The same complete teardown scheduled retention uses — and the only path that still runs
			// it, now that a finished match retires instead of deleting: live state and persisters
			// stop first, Cosmos is deleted next, then an unshared uploaded blob is released.
			await _registry.DeleteGameAsync(gameId, game);

			foreach (var connId in _registry.GameConnectionIds(gameId))
			{
				_registry.ForgetGameConnection(connId);
				await Groups.RemoveFromGroupAsync(connId, gameId);
			}

			foreach (var connId in _registry.LobbyConnectionIds(gameId))
			{
				_registry.ForgetLobbyConnection(connId);
				await Groups.RemoveFromGroupAsync(connId, $"lobby_{gameId}");
			}

			// The host's own connection may not be in the game group (it is deleting from
			// the lobby list), so confirm to the caller directly too.
			await Clients.Caller.SendAsync("GameDeleted", new { GameId = gameId });
			_logger?.LogInformation("Game {GameId} deleted by host {HostId}", gameId, hostId);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in DeleteGameLobby");
			await Clients.Caller.SendAsync("Error", "GAME_DELETE_ERROR");
		}
	}
}
