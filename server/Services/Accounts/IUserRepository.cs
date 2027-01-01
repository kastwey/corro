using CorroServer.Models;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Durable storage for player accounts. Deliberately plain CRUD plus TWO concurrency primitives:
/// create-if-absent (<see cref="CreateOrGetIdentityLinkAsync"/> and its siblings), which settles who
/// claimed something first, and the conditional replace (<see cref="TryReplaceUserAsync"/>,
/// <see cref="TryReplaceHandleClaimAsync"/>), which refuses a change made from a stale copy. The
/// policy built on them — create on first login, link a second provider, never remove the last way
/// in — lives in <see cref="UserAccountService"/> so it can be unit tested against the in-memory
/// implementation, which enforces both exactly as the real store does.
/// </summary>
public interface IUserRepository
{
	/// <summary>The account, or null when it does not exist.</summary>
	Task<UserDocument?> GetUserAsync(string userId, CancellationToken ct = default);

	/// <summary>The account bound to an external login, or null when that login is unknown.</summary>
	Task<IdentityLinkDocument?> GetIdentityLinkAsync(string identityKey, CancellationToken ct = default);

	/// <summary>
	/// Stores the identity → account mapping, and is the race guard for first sign-in: when the
	/// mapping already exists the STORED one is returned untouched, so two simultaneous logins for the
	/// same identity converge on a single account instead of creating two. Callers must treat a
	/// returned document whose <c>UserId</c> differs from the one they submitted as "somebody else won".
	/// </summary>
	Task<IdentityLinkDocument> CreateOrGetIdentityLinkAsync(IdentityLinkDocument link, CancellationToken ct = default);

	/// <summary>
	/// Points an EXISTING login at another account. One caller only: joining two accounts whose
	/// owner has just proved they hold both. Never a way to take a login from somebody — that
	/// decision is the service's, and it is made before this is reached.
	/// </summary>
	Task<IdentityLinkDocument> ReplaceIdentityLinkAsync(IdentityLinkDocument link, CancellationToken ct = default);

	/// <summary>
	/// The providers some OTHER account with this address signs in with, or empty when there is no
	/// such account. Used for one thing only: telling somebody who has just made a second account
	/// that their first one exists — and WHICH service opens it, because "the one you used last
	/// time" is exactly what a person in that situation cannot remember.
	///
	/// NEVER used to match accounts. The matching rule is (issuer, subject), and reading an address
	/// as identity would be the takeover route the whole design avoids.
	/// </summary>
	Task<IReadOnlyList<string>> OtherAccountProvidersForEmailAsync(
		string email, string exceptUserId, CancellationToken ct = default);

	/// <summary>
	/// Writes the account whatever is stored: a NEW account, or healing one whose document went
	/// missing. Never the write half of a read-modify-write — that is
	/// <see cref="TryReplaceUserAsync"/>, through <see cref="UserRepositoryExtensions.MutateUserAsync"/>.
	/// </summary>
	Task<UserDocument> UpsertUserAsync(UserDocument user, CancellationToken ct = default);

	/// <summary>
	/// Replaces the account ONLY if it is still the version <paramref name="user"/> was read at
	/// (its <see cref="UserDocument.ETag"/>). Null means it was changed or erased in between, and
	/// nothing was written: the caller reads again and decides again, which is what stops two
	/// requests that each saw "two sign-in methods" from removing one each.
	/// </summary>
	Task<UserDocument?> TryReplaceUserAsync(UserDocument user, CancellationToken ct = default);

	/// <summary>Removes the account. Missing is success — deletion must be idempotent so the
	/// erasure path can be retried.</summary>
	Task DeleteUserAsync(string userId, CancellationToken ct = default);

	/// <summary>Removes one identity mapping. Missing is success.</summary>
	Task DeleteIdentityLinkAsync(string identityKey, CancellationToken ct = default);

	/// <summary>The claim on a normalized handle, or null when nobody has ever held it.</summary>
	Task<HandleClaimDocument?> GetHandleClaimAsync(string normalizedHandle, CancellationToken ct = default);

	/// <summary>
	/// Claims a handle, and is the race guard for it — exactly as
	/// <see cref="CreateOrGetIdentityLinkAsync"/> is for first sign-in: when the handle is already
	/// claimed the STORED claim comes back untouched, so two players asking for "@ana" at the same
	/// moment cannot both be told yes. Callers must treat a returned claim whose <c>UserId</c>
	/// differs from theirs as "somebody else won".
	/// </summary>
	Task<HandleClaimDocument> CreateOrGetHandleClaimAsync(
		HandleClaimDocument claim, CancellationToken ct = default);

	/// <summary>
	/// Rewrites a claim ONLY if it is still the version it was read at: taking over a released
	/// handle, or marking one as released. Null means somebody changed it first and nothing was
	/// written — two players reaching for the same cooled-down name cannot both be handed it.
	/// </summary>
	Task<HandleClaimDocument?> TryReplaceHandleClaimAsync(
		HandleClaimDocument claim, CancellationToken ct = default);

	/// <summary>
	/// Removes a claim that was never worn — one made a moment ago for a change that then did not
	/// happen — and only if it is still the version it was read at. A name nobody ever appeared
	/// under has nobody to impersonate, so it needs no cooldown. Missing or changed is a no-op.
	/// </summary>
	Task DeleteHandleClaimAsync(HandleClaimDocument claim, CancellationToken ct = default);

	/// <summary>The marker an erased login left, or null. See <see cref="ErasureMarkerDocument"/>.</summary>
	Task<ErasureMarkerDocument?> GetErasureMarkerAsync(string markerId, CancellationToken ct = default);

	/// <summary>Stores a marker, replacing one already there for the same login.</summary>
	Task UpsertErasureMarkerAsync(ErasureMarkerDocument marker, CancellationToken ct = default);

	/// <summary>Removes a marker. Missing is success.</summary>
	Task DeleteErasureMarkerAsync(string markerId, CancellationToken ct = default);

	/// <summary>What two accounts are to each other, or null when neither has ever asked.</summary>
	Task<FriendshipDocument?> GetFriendshipAsync(string pairId, CancellationToken ct = default);

	/// <summary>
	/// Records a first request, and is the race guard for it — the third use of the same pattern
	/// as sign-in and handles. Two people who ask each other at the same instant get ONE request
	/// (the stored one comes back), never two mirrored ones that would each wait for the other.
	/// </summary>
	Task<FriendshipDocument> CreateOrGetFriendshipAsync(
		FriendshipDocument friendship, CancellationToken ct = default);

	/// <summary>Overwrites an existing relationship: answering a request, or asking again after
	/// having refused one.</summary>
	Task<FriendshipDocument> ReplaceFriendshipAsync(
		FriendshipDocument friendship, CancellationToken ct = default);

	/// <summary>Ends a relationship outright. Missing is success.</summary>
	Task DeleteFriendshipAsync(string pairId, CancellationToken ct = default);

	/// <summary>
	/// Every relationship one account is part of, in any state. A cross-partition read of a small
	/// container, run when somebody opens their friends list — never on a hot path. The alternative,
	/// mirroring each friendship onto both sides, buys a point read with two documents that can
	/// drift apart, and a friendship that disagrees with itself is worse than a slower query.
	/// </summary>
	Task<IReadOnlyList<FriendshipDocument>> FriendshipsOfAsync(
		string userId, CancellationToken ct = default);
}

/// <summary>The one way an account document is changed once it exists.</summary>
public static class UserRepositoryExtensions
{
	/// <summary>How many times a change is re-decided before giving up. Each retry means another
	/// request changed the same account in the few milliseconds between the read and the write, so
	/// running out takes a deliberate flood against one's own account.</summary>
	public const int MaxMutationAttempts = 6;

	/// <summary>
	/// Read, decide, write — and decide AGAIN from a fresh copy whenever the account changed in
	/// between. <paramref name="change"/> therefore has to be a pure function of the copy it is
	/// given: every guard it enforces is re-checked against what is really stored.
	/// </summary>
	/// <param name="change">The account as it should be, or NULL (or the same instance) to leave it
	/// alone.</param>
	/// <returns>The stored account afterwards; null when there is no such account.</returns>
	public static async Task<UserDocument?> MutateUserAsync(
		this IUserRepository repository,
		string userId,
		Func<UserDocument, UserDocument?> change,
		CancellationToken ct = default)
	{
		for (var attempt = 0; attempt < MaxMutationAttempts; attempt++)
		{
			var current = await repository.GetUserAsync(userId, ct);
			if (current is null)
			{
				return null;
			}

			var next = change(current);
			if (next is null || ReferenceEquals(next, current))
			{
				return current;
			}

			var stored = await repository.TryReplaceUserAsync(next with { ETag = current.ETag }, ct);
			if (stored is not null)
			{
				return stored;
			}
		}

		throw new AccountConcurrencyException(userId);
	}
}

/// <summary>An account kept changing under a write for every attempt made. Nothing was written.</summary>
public sealed class AccountConcurrencyException(string userId)
	: Exception($"Account '{userId}' changed under every attempt to update it; nothing was written.");
