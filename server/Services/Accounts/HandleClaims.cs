using CorroServer.Models;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Whether a username is free for somebody, asked of the store — the one answer behind choosing a
/// username, checking one as it is typed, and sitting at a table under a typed name.
/// </summary>
public static class HandleClaims
{
	/// <summary>
	/// A claim stands in the way when its holder wears the name, or gave it up too recently.
	///
	/// "Wears" is read from the ACCOUNT, not from the claim alone: the claim is the lock, but the
	/// account is the truth. A claim whose holder no longer exists, or wears another name, locks
	/// nothing — it is what an interrupted change or an old merge left behind, and treating it as
	/// held would take that name out of circulation for good. The one exception is a claim made
	/// moments ago: it is written before the account is, so for
	/// <see cref="PlayerHandle.ClaimSettleTime"/> it is taken at its word.
	/// </summary>
	/// <param name="byUserId">Who is asking; null or empty for somebody with no account.</param>
	public static async Task<bool> IsFreeForAsync(
		IUserRepository users,
		HandleClaimDocument? claim,
		string? byUserId,
		DateTime utcNow,
		CancellationToken ct = default)
	{
		if (claim is null
			|| PlayerHandle.CanTakeOver(new HandleClaim(claim.UserId, claim.ReleasedAtUtc), byUserId, utcNow))
		{
			return true;
		}

		if (claim.ReleasedAtUtc is not null || utcNow - claim.ClaimedAtUtc < PlayerHandle.ClaimSettleTime)
		{
			return false;
		}

		var holder = await users.GetUserAsync(claim.UserId, ct);
		return holder?.Handle is not { Length: > 0 } worn || PlayerHandle.Normalize(worn) != claim.Handle;
	}
}
