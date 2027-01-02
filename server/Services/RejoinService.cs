using CorroServer.Models;

namespace CorroServer.Services;

/// <summary>
/// Reclaiming a seat you already hold, from a browser that cannot prove it — the data is gone, or
/// you moved to another device. There are two ways to prove the seat is yours, and they differ
/// ONLY in that proof:
///
///  * a RE-ENTRY code, the account-less path: the code IS the credential;
///  * a signed-in ACCOUNT, which the seat recorded when it was taken.
///
/// Everything after the proof is deliberately one piece of code, because it is where the security
/// lives: the game must still be playable, NOBODY may be connected on that seat, and a successful
/// claim ROTATES the seat's secret id, so any older browser session is invalidated and the claimer
/// becomes its only owner. The re-entry code itself stays stable — rotating it would strand the
/// player again if the new one were lost.
/// </summary>
public static class RejoinService
{
	public sealed record ClaimResult
	{
		/// <summary>The fresh session on success; null when <see cref="Error"/> is set.</summary>
		public SeatClaimedResponse? Session { get; init; }
		/// <summary>GAME_NOT_FOUND (unknown code), GAME_OVER, or SEAT_CONNECTED.</summary>
		public string? Error { get; init; }
	}

	/// <summary>A read-modify-write of one table's document under that table's gate
	/// (<c>GameSessionRegistry.MutateDocumentAsync</c>): the document handed to
	/// <paramref name="mutate"/> is the stored one as of that moment, and what it returns (null for
	/// "nothing to change") is what is saved. Answers the document now in the store, or null when
	/// the table does not exist.</summary>
	public delegate Task<GameDocument?> GatedWrite(string gameId, Func<GameDocument, GameDocument?> mutate);

	/// <summary>Claim with the player's own re-entry code.</summary>
	public static async Task<ClaimResult> ClaimAsync(
		string code,
		IGameRepository repository,
		GatedWrite write,
		Func<string, IEnumerable<string>> connectedPlayerIds)
	{
		// The lookup only says WHICH table: the claim rewrites the seat, so it proves the code
		// against the stored document of that table, read under its gate.
		var found = await repository.GetByRejoinCodeAsync(code);
		return found is null
			? new ClaimResult { Error = "GAME_NOT_FOUND" }
			: await ClaimSeatAsync(found.Table.GameId, game => game.Players.FirstOrDefault(p => p.RejoinCode == code),
				write, connectedPlayerIds);
	}

	/// <summary>
	/// Claim the seat this ACCOUNT holds at a table. No code to type and none to have kept: the
	/// seat recorded whose it was when it was taken, so a new device with the same session is
	/// simply the same person coming back.
	///
	/// `userId` comes from the caller's session and never from a request — the hub reads it from
	/// its own principal. If that ever changed, this would become "claim anyone's seat".
	/// </summary>
	public static Task<ClaimResult> ClaimForUserAsync(
		string gameId,
		string userId,
		GatedWrite write,
		Func<string, IEnumerable<string>> connectedPlayerIds)
		// The table's own id, whichever way the caller spelled it: the gate is the table's.
		=> ClaimSeatAsync(LobbyInput.TableId(gameId), game => game.Players.FirstOrDefault(p => p.UserId == userId),
			write, connectedPlayerIds);

	/// <summary>
	/// The half that is the same however the seat was proved: the guards, the rotation and the
	/// fresh session.
	///
	/// All of it happens in ONE gated read-modify-write, on the document as it is stored at that
	/// moment, and it changes that seat's secret and code and nothing else. It used to read the
	/// table first and save that copy whole afterwards: a lost match put away in between came back
	/// as running, and a seat that had just closed the notice about it owed it again.
	/// </summary>
	private static async Task<ClaimResult> ClaimSeatAsync(
		string gameId,
		Func<GameDocument, LobbyPlayer?> seatOf,
		GatedWrite write,
		Func<string, IEnumerable<string>> connectedPlayerIds)
	{
		var result = new ClaimResult { Error = "GAME_NOT_FOUND" };
		await write(gameId, game =>
		{
			if (seatOf(game) is not { } player)
			{
				return null;
			}

			if (game.Status is GameStatus.Completed or GameStatus.Abandoned)
			{
				result = new ClaimResult { Error = "GAME_OVER" };
				return null;
			}

			if (connectedPlayerIds(game.GameId).Contains(player.Id))
			{
				result = new ClaimResult { Error = "SEAT_CONNECTED" };
				return null;
			}

			var newSecret = IdGenerator.SecureId();
			// A seat reached by ACCOUNT may never have been handed a re-entry code — games that predate
			// the feature get one minted on first contact (see GameHub), and this can be that contact.
			// Minted in the same write as the rotation so the claimer leaves with a working code rather
			// than an empty one, which would strand them the day they sign out.
			var rejoinCode = player.RejoinCode is { Length: > 0 } existing ? existing : IdGenerator.RejoinCode();
			result = new ClaimResult
			{
				Session = new SeatClaimedResponse
				{
					GameId = game.GameId,
					PlayerId = player.Id,
					PlayerSecretId = newSecret,
					PlayerName = player.Name,
					Token = game.TokenOf(player),
					IsHost = player.IsHost,
					Board = game.Board,
					Status = game.Status,
					RejoinCode = rejoinCode,
				},
			};
			return game with
			{
				Players = game.Players
					.Select(p => p.Id == player.Id
						? p with { PlayerSecretId = newSecret, RejoinCode = rejoinCode }
						: p)
					.ToList(),
			};
		});

		return result;
	}
}
