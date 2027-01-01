namespace CorroServer.Services.Accounts;

/// <summary>
/// The name somebody sits at a table under. ONE rule, for creating a table and for joining one:
///
/// - An account that has chosen a username sits as that username, whatever the request said. A
///   player has one name, and the table is not a place to wear another.
/// - Everybody else — no account, or an account with no username yet — sits as the name they
///   typed, exactly as before. Playing never requires an account or a username.
/// - A typed name may not be a username somebody else holds. The table shows one name per seat
///   and nothing beside it, so a guest able to sit as "kastwey" would simply BE kastwey to
///   everyone listening. A username still in its release cooldown is refused for the same reason
///   the cooldown exists.
/// </summary>
public static class SeatName
{
	public enum Outcome
	{
		Ok,

		/// <summary>Empty, too long, or carrying control characters.</summary>
		Invalid,

		/// <summary>It is another player's username.</summary>
		Taken,
	}

	public readonly record struct Result(Outcome Outcome, string Name);

	/// <param name="users">Null on a server with no accounts: every name is then just a typed name.</param>
	/// <param name="callerUserId">The caller's account, from their own session; null without one.</param>
	/// <param name="requested">What the client sent. Ignored for a caller with a username.</param>
	public static async Task<Result> ResolveAsync(
		IUserRepository? users,
		string? callerUserId,
		string? requested,
		DateTime utcNow,
		CancellationToken ct = default)
	{
		if (users is not null && callerUserId is { Length: > 0 })
		{
			var caller = await users.GetUserAsync(callerUserId, ct);
			if (caller?.Handle is { Length: > 0 } username)
			{
				return new Result(Outcome.Ok, username);
			}
		}

		if (!LobbyInput.TryNormalizePlayerName(requested, out var typed))
		{
			return new Result(Outcome.Invalid, string.Empty);
		}

		// Only a name shaped like a username can be one, which spares the lookup for "Ana María".
		if (users is not null && PlayerHandle.Validate(typed) == PlayerHandle.Rejection.None)
		{
			var claim = await users.GetHandleClaimAsync(PlayerHandle.Normalize(typed), ct);
			if (claim is not null && !PlayerHandle.CanTakeOver(
				new HandleClaim(claim.UserId, claim.ReleasedAtUtc), callerUserId ?? string.Empty, utcNow))
			{
				return new Result(Outcome.Taken, string.Empty);
			}
		}

		return new Result(Outcome.Ok, typed);
	}
}
