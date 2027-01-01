using CorroServer.Models;

namespace CorroServer.Services.Accounts;

/// <summary>
/// What a provider asserted about the person who just signed in. The identity is
/// (<see cref="Issuer"/>, <see cref="Subject"/>) and nothing else; the address is profile
/// decoration. The provider's profile NAME is deliberately not part of this: it is usually
/// somebody's real name, nothing here needs it, and a value that is never read in cannot leak.
/// </summary>
/// <param name="Issuer">Provider key ("google", "microsoft").</param>
/// <param name="Subject">The provider's immutable id for this person (OIDC <c>sub</c>).</param>
/// <param name="Email">Address the provider reported. Stored for display only.</param>
/// <param name="EmailVerified">
/// Whether the provider says it CHECKED that address, from the `email_verified` claim. Never used
/// to match accounts — the matching rule is (issuer, subject) and nothing else — but it decides
/// whether the address is trustworthy enough to mention out loud. A work/school Microsoft account's
/// address is a directory attribute a tenant admin sets, so it arrives unverified, and telling
/// somebody "an account already exists with this address" on that basis would answer a question
/// they had no right to ask.
/// </param>
public sealed record ExternalIdentity(
	string Issuer,
	string Subject,
	string? Email,
	bool EmailVerified = false);

/// <summary>Why an attempt to add a provider to an account ended the way it did.</summary>
public enum LinkOutcome
{
	Linked,
	/// <summary>This exact login already belongs to this account — nothing to do.</summary>
	AlreadyLinked,
	/// <summary>The account already has a different login from this provider. One per provider
	/// keeps "unlink Google" unambiguous.</summary>
	ProviderAlreadyUsed,
	/// <summary>Another account owns this login. Moving it would silently take a provider away
	/// from whoever holds it, so it is refused.</summary>
	ClaimedByAnotherAccount,
	AccountNotFound,
}

/// <summary>Why an attempt to remove a provider from an account ended the way it did.</summary>
public enum UnlinkOutcome
{
	Unlinked,
	NotLinked,
	/// <summary>It was the last way in. Removing it would leave an account nobody can ever sign
	/// into again — the data would still exist, permanently unreachable.</summary>
	WouldLockAccountOut,
	AccountNotFound,
}

/// <param name="Outcome">What happened.</param>
/// <param name="User">The account after the change; null unless the outcome changed something.</param>
public sealed record LinkResult(LinkOutcome Outcome, UserDocument? User);

/// <summary>Why joining two accounts ended the way it did.</summary>
public enum MergeOutcome
{
	/// <summary>They are now one account.</summary>
	Merged,
	/// <summary>That login belongs to nobody else, so there was nothing to join.</summary>
	NothingToMerge,
	AccountNotFound,
}

/// <param name="SeatsMoved">How many table seats changed hands; reported so the player is told
/// what happened to their games rather than left to check.</param>
public sealed record MergeResult(MergeOutcome Outcome, UserDocument? User, int SeatsMoved);

/// <param name="Outcome">What happened.</param>
/// <param name="User">The account after the change; null unless the outcome changed something.</param>
public sealed record UnlinkResult(UnlinkOutcome Outcome, UserDocument? User);

/// <summary>
/// Turns a completed provider login into an account.
///
/// The one rule that matters here: accounts are matched ONLY on (issuer, subject). Two different
/// providers reporting the same email address produce two separate accounts, on purpose — merging
/// them automatically is the classic account-takeover route, because an address can be unverified,
/// reassigned, or simply typed into a provider that does not check it. Joining two providers into
/// one account is a deliberate action taken from inside an authenticated session, not something
/// sign-in ever infers.
/// </summary>
public sealed class UserAccountService
{
	private readonly IUserRepository _repository;
	private readonly AccountSessions _sessions;
	private readonly ILogger<UserAccountService> _logger;

	/// <param name="sessions">Told whenever a change here ends an account's sessions, so the
	/// sessions already open stop being honoured at once rather than when a cache expires.</param>
	public UserAccountService(
		IUserRepository repository, AccountSessions sessions, ILogger<UserAccountService> logger)
	{
		_repository = repository;
		_sessions = sessions;
		_logger = logger;
	}

	/// <summary>
	/// The account for a completed login, creating it on first sign-in. Safe to run concurrently:
	/// the identity mapping is claimed before the account is written, so simultaneous first logins
	/// converge on one account rather than racing to create two.
	/// </summary>
	public async Task<UserDocument> SignInAsync(
		ExternalIdentity identity,
		DateTime utcNow,
		CancellationToken ct = default)
	{
		var identityKey = IdentityKey.For(identity.Issuer, identity.Subject);

		var existingLink = await _repository.GetIdentityLinkAsync(identityKey, ct);
		if (existingLink is not null)
		{
			return await ReturningSignInAsync(existingLink.UserId, identity, identityKey, utcNow, ct);
		}

		// Claim the identity FIRST. If another request claimed it in the meantime we get their
		// document back and adopt their account, so no second account is ever written.
		var intendedUserId = IdGenerator.UserId();
		var link = await _repository.CreateOrGetIdentityLinkAsync(
			new IdentityLinkDocument
			{
				Id = identityKey,
				IdentityKey = identityKey,
				UserId = intendedUserId,
				CreatedAtUtc = utcNow,
			},
			ct);

		if (link.UserId != intendedUserId)
		{
			return await ReturningSignInAsync(link.UserId, identity, identityKey, utcNow, ct);
		}

		// A login that was erased (or unlinked) inside a username change interval comes back still
		// inside it: erasing and signing straight in again is not a way to change name early.
		var markerId = IdentityKey.ErasureMarkerFor(identity.Issuer, identity.Subject);
		var marker = await _repository.GetErasureMarkerAsync(markerId, ct);
		if (marker is not null)
		{
			await _repository.DeleteErasureMarkerAsync(markerId, ct);
		}

		var user = new UserDocument
		{
			Id = intendedUserId,
			UserId = intendedUserId,
			Email = Clean(identity.Email),
			HandleChangedAtUtc = marker is not null && marker.ExpiresAtUtc > utcNow
				? marker.HandleChangedAtUtc
				: null,
			// Only friends, from the start. It shows them to NOBODY until they accept somebody, so
			// the safe default and the useful one are the same choice — and the moment they make a
			// friend it does what they would expect, without asking them again.
			Visibility = PresenceVisibility.Friends,
			Identities = { NewIdentity(identity, utcNow) },
			CreatedAtUtc = utcNow,
			LastSignInUtc = utcNow,
		};

		_logger.LogInformation("Created account {UserId} from a first {Issuer} sign-in.", user.UserId, identity.Issuer);
		return await _repository.UpsertUserAsync(user, ct);
	}

	/// <summary>
	/// Which providers open the account the player ALREADY had, when this sign-in has just made them
	/// a second one without meaning to. Empty means there is nothing to tell them.
	///
	/// Signing in with Google and then with Microsoft using the same address gives two separate
	/// accounts, on purpose (see the class summary). That is right, and it is also the single most
	/// surprising thing about this feature — somebody meets it as "where did my tables go?". So
	/// when it happens, say so.
	///
	/// Three conditions, and each one is a refusal to guess:
	///
	///  * the account was created by THIS sign-in. Saying it every time would be nagging, and after
	///    the first time the player has already been told;
	///  * the provider VERIFIED the address. A work/school Microsoft address is a directory
	///    attribute an admin can set to anything, so acting on an unverified one would let a
	///    stranger with their own tenant ask this service whether you have an account here;
	///  * another account holds it, and ITS provider verified it too — otherwise an account made
	///    with an address somebody merely typed would be announced to the address's real owner as
	///    "the account you already had".
	///
	/// Nothing is merged and nothing is changed. The player is told, and linking stays what it has
	/// always been: a deliberate act from inside a session that already holds both logins.
	/// </summary>
	/// <returns>
	/// The providers that open the OTHER account, or empty when there is nothing to say. Naming
	/// them is most of the value: "sign in with the service you used last time" is a riddle to
	/// somebody who cannot remember which one that was, and we know because we just found the
	/// account.
	/// </returns>
	public async Task<IReadOnlyList<string>> ExistingAccountProvidersAsync(
		UserDocument user,
		ExternalIdentity identity,
		CancellationToken ct = default)
	{
		if (user.CreatedAtUtc != user.LastSignInUtc)
		{
			return Array.Empty<string>(); // a returning account, not one just made
		}

		// An address too long to be stored whole is never compared: two different ones that share
		// their first characters would read as the same account.
		var email = Clean(identity.Email);
		if (!identity.EmailVerified
			|| string.IsNullOrWhiteSpace(email)
			|| identity.Email!.Trim().Length > MaxProviderValueLength)
		{
			return Array.Empty<string>();
		}

		return await _repository.OtherAccountProvidersForEmailAsync(email, user.UserId, ct);
	}

	/// <summary>
	/// Join two accounts that turn out to be one person, keeping the OLDER one.
	///
	/// WHAT AUTHORISES IT is the same evidence that authorises linking, which is why this is not a
	/// hole in the (issuer, subject) rule: the caller is signed into one account AND has just
	/// completed a login that opens the other. Holding both is what proves they own both. Nothing
	/// here is ever reached by asserting an email address.
	///
	/// WHICH ONE SURVIVES is the older, because the newer is almost always the one made seconds ago
	/// by the login that started this — it has nothing in it, and the account with the history is
	/// the one whose id other things already point at.
	///
	/// WHAT THE SURVIVOR KEEPS, since the newer one is not always empty:
	///
	///  * its own settings, always: who sees it, who may write to it;
	///  * its own username. The absorbed account's is RELEASED under the ordinary cooldown, with
	///    the survivor as the one who may take it back — it was theirs. A survivor with no username
	///    simply takes the absorbed one over, together with the date it was last changed;
	///  * every friendship of both. A relationship of the absorbed account is re-pointed at the
	///    survivor; where the survivor already has one with the same person, that one stands —
	///    unless the absorbed account was friends with them, because a friendship both sides agreed
	///    to is not undone by a merge;
	///  * the unlock codes of both.
	///
	/// THE ORDER OF WRITES is chosen so a failure part-way through loses nothing:
	///
	///  1. seats move first. Interrupted here, the survivor has gained tables and the loser still
	///     has its login — untidy, and every table is reachable.
	///  2. then the loser's logins are re-pointed at the survivor, one at a time. Interrupted here,
	///     the moved ones open the survivor and the rest still open the loser.
	///  3. then the survivor's document takes on the logins, the codes and (if it had none) the
	///     username, and its sessions are ended: whoever was signed into either account signs in
	///     again, except the browser doing the merge, which the caller re-issues.
	///  4. the username claim and the friendships follow the document.
	///  5. the absorbed account is deleted last. Interrupted before this, nothing is lost: an
	///     account with no logins is unreachable, but it holds nothing either.
	///
	/// The reverse order would strand tables under an account nobody can sign into, which is the one
	/// outcome worth engineering against.
	/// </summary>
	public async Task<MergeResult> MergeAccountsAsync(
		string signedInUserId,
		ExternalIdentity provenIdentity,
		Func<string, string, CancellationToken, Task<int>> reassignSeats,
		DateTime utcNow,
		CancellationToken ct = default)
	{
		var provenKey = IdentityKey.For(provenIdentity.Issuer, provenIdentity.Subject);
		var provenLink = await _repository.GetIdentityLinkAsync(provenKey, ct);
		if (provenLink is null || provenLink.UserId == signedInUserId)
		{
			// Nothing to merge: that login is unclaimed (an ordinary link) or already ours.
			return new MergeResult(MergeOutcome.NothingToMerge, null, 0);
		}

		var signedIn = await _repository.GetUserAsync(signedInUserId, ct);
		var other = await _repository.GetUserAsync(provenLink.UserId, ct);
		if (signedIn is null || other is null)
		{
			return new MergeResult(MergeOutcome.AccountNotFound, null, 0);
		}

		var (survivor, absorbed) = signedIn.CreatedAtUtc <= other.CreatedAtUtc
			? (signedIn, other)
			: (other, signedIn);

		var movedSeats = await reassignSeats(absorbed.UserId, survivor.UserId, ct);

		var adopted = new List<LinkedIdentity>();
		foreach (var identity in absorbed.Identities)
		{
			var key = IdentityKey.For(identity.Issuer, identity.Subject);

			// One login per provider is the account's own rule; a duplicate provider means the
			// survivor already has a way in through it, so the absorbed one is simply dropped.
			if (survivor.Identities.Any(i => string.Equals(i.Issuer, identity.Issuer, StringComparison.OrdinalIgnoreCase)))
			{
				await _repository.DeleteIdentityLinkAsync(key, ct);
				continue;
			}

			adopted.Add(identity);
			// REPLACED, not created: the mapping already exists and points at the account that is
			// about to disappear. Create-if-absent would hand that stale mapping straight back, and
			// the next sign-in with this login would resurrect the absorbed account as an empty one.
			await _repository.ReplaceIdentityLinkAsync(
				new IdentityLinkDocument
				{
					Id = key,
					IdentityKey = key,
					UserId = survivor.UserId,
					CreatedAtUtc = utcNow,
				},
				ct);
		}

		var absorbedHandle = absorbed.Handle is { Length: > 0 } name ? name : null;
		string? previousStamp = null;
		var merged = await _repository.MutateUserAsync(survivor.UserId, current =>
		{
			previousStamp = current.SessionStamp;

			var identities = current.Identities.ToList();
			identities.AddRange(adopted.Where(a => identities.All(i => i.Issuer != a.Issuer)));

			var takesHandle = absorbedHandle is not null && current.Handle is not { Length: > 0 };
			return AccountSessions.WithNewStamp(current with
			{
				Identities = identities,
				LastSignInUtc = utcNow,
				Accessibility = current.Accessibility ?? absorbed.Accessibility,
				Handle = takesHandle ? absorbedHandle : current.Handle,
				HandleChangedAtUtc = takesHandle ? absorbed.HandleChangedAtUtc : current.HandleChangedAtUtc,
				// The survivor's own codes count as the newer ones, so they are the last to go if
				// the two lists together pass the cap.
				UnlockCodes = NewestUnlockCodes(absorbed.UnlockCodes, current.UnlockCodes),
			});
		}, ct);

		if (merged is null)
		{
			return new MergeResult(MergeOutcome.AccountNotFound, null, movedSeats);
		}

		if (absorbedHandle is not null)
		{
			var normalized = PlayerHandle.Normalize(absorbedHandle);
			var worn = merged.Handle is { Length: > 0 } kept && PlayerHandle.Normalize(kept) == normalized;
			await RewriteClaimAsync(
				normalized,
				claim => claim.UserId == absorbed.UserId && claim.ReleasedAtUtc is null
					? claim with { UserId = merged.UserId, ReleasedAtUtc = worn ? null : utcNow }
					: null,
				ct);
		}

		await MoveFriendshipsAsync(absorbed.UserId, merged.UserId, ct);

		await _repository.DeleteUserAsync(absorbed.UserId, ct);
		_sessions.AccountErased(absorbed.UserId);
		_sessions.StampReplaced(merged.UserId, previousStamp);

		_logger.LogInformation(
			"Merged account {Absorbed} into {Survivor}: {Seats} seat(s) moved, {Logins} login(s) adopted.",
			absorbed.UserId, merged.UserId, movedSeats, adopted.Count);

		return new MergeResult(MergeOutcome.Merged, merged, movedSeats);
	}

	/// <summary>Re-points every relationship of an absorbed account at the account that survived
	/// it. See <see cref="MergeAccountsAsync"/> for which one stands when both had one.</summary>
	private async Task MoveFriendshipsAsync(string fromUserId, string toUserId, CancellationToken ct)
	{
		foreach (var friendship in await _repository.FriendshipsOfAsync(fromUserId, ct))
		{
			var otherId = FriendshipKey.Other(friendship.UserA, friendship.UserB, fromUserId);
			// The two accounts being friends with each other is a relationship with oneself now.
			if (otherId is not null && otherId != toUserId)
			{
				var (low, high) = FriendshipKey.Order(toUserId, otherId);
				var pairId = FriendshipKey.For(toUserId, otherId);
				var moved = friendship with
				{
					Id = pairId,
					PairId = pairId,
					UserA = low,
					UserB = high,
					RequestedBy = friendship.RequestedBy == fromUserId ? toUserId : friendship.RequestedBy,
				};

				var stored = await _repository.CreateOrGetFriendshipAsync(moved, ct);
				if (stored.State != FriendshipState.Accepted && moved.State == FriendshipState.Accepted)
				{
					await _repository.ReplaceFriendshipAsync(moved, ct);
				}
			}

			await _repository.DeleteFriendshipAsync(friendship.PairId, ct);
		}
	}

	/// <summary>The account behind an established session, or null when it has since been erased.</summary>
	public Task<UserDocument?> GetAccountAsync(string userId, CancellationToken ct = default) =>
		_repository.GetUserAsync(userId, ct);

	/// <summary>
	/// Adds a second provider to an account the player is ALREADY signed into. This is the only way
	/// two providers ever end up on one account — sign-in never infers it — because the player
	/// proving they hold both logins is the whole security argument.
	///
	/// A login already owned by another account is refused rather than moved. Moving it would take a
	/// provider away from whoever currently holds it, which is the takeover this design exists to
	/// prevent, just approached from the other side.
	/// </summary>
	public async Task<LinkResult> LinkIdentityAsync(
		string userId,
		ExternalIdentity identity,
		DateTime utcNow,
		CancellationToken ct = default)
	{
		var identityKey = IdentityKey.For(identity.Issuer, identity.Subject);

		var user = await _repository.GetUserAsync(userId, ct);
		if (user is null)
		{
			return new LinkResult(LinkOutcome.AccountNotFound, null);
		}

		var existingLink = await _repository.GetIdentityLinkAsync(identityKey, ct);
		if (existingLink is not null)
		{
			return existingLink.UserId == userId
				? new LinkResult(LinkOutcome.AlreadyLinked, user)
				: new LinkResult(LinkOutcome.ClaimedByAnotherAccount, null);
		}

		// One identity per issuer: it is what lets the settings screen show a single row per provider
		// and lets "unlink Google" mean exactly one thing.
		if (user.Identities.Any(i => i.Issuer == identity.Issuer))
		{
			return new LinkResult(LinkOutcome.ProviderAlreadyUsed, user);
		}

		// Claim the mapping the same way first sign-in does, so a login being linked here and signed
		// into elsewhere at the same moment cannot end up on two accounts.
		var claimed = await _repository.CreateOrGetIdentityLinkAsync(
			new IdentityLinkDocument
			{
				Id = identityKey,
				IdentityKey = identityKey,
				UserId = userId,
				CreatedAtUtc = utcNow,
			},
			ct);

		if (claimed.UserId != userId)
		{
			return new LinkResult(LinkOutcome.ClaimedByAnotherAccount, null);
		}

		// The one-per-provider rule is decided again on the stored account: two links of the same
		// provider started at once both passed the check above.
		var lost = false;
		var updated = await _repository.MutateUserAsync(userId, current =>
		{
			lost = current.Identities.Any(i => i.Issuer == identity.Issuer);
			return lost
				? null
				: current with { Identities = current.Identities.Append(NewIdentity(identity, utcNow)).ToList() };
		}, ct);

		if (updated is null || (lost && !Lists(updated, identityKey)))
		{
			// The account went away, or took another login of this provider in the meantime. The
			// mapping claimed above names an account that does not list it, so it is given back.
			await _repository.DeleteIdentityLinkAsync(identityKey, ct);
			return updated is null
				? new LinkResult(LinkOutcome.AccountNotFound, null)
				: new LinkResult(LinkOutcome.ProviderAlreadyUsed, updated);
		}

		_logger.LogInformation("Linked {Issuer} to account {UserId}.", identity.Issuer, userId);
		return new LinkResult(lost ? LinkOutcome.AlreadyLinked : LinkOutcome.Linked, updated);
	}

	/// <summary>
	/// Removes a provider from an account, refusing when it is the last one. That guard is not
	/// politeness: an account with no identity has no way back in, so the player would lose it
	/// silently while all their data sat there permanently unreachable. Erasing the account is the
	/// deliberate way to get rid of it.
	///
	/// The guard is decided on the account AS STORED at the moment of the write. Two removals sent
	/// together each used to read "two methods" and remove one; now the second one's write is
	/// refused, it reads again, finds one method left and is told no.
	///
	/// Removing a way in also ends every session of the account: the reason to remove one is very
	/// often that somebody else had it, and whatever they opened with it must not stay open.
	/// </summary>
	public async Task<UnlinkResult> UnlinkIdentityAsync(
		string userId,
		string issuer,
		DateTime utcNow,
		CancellationToken ct = default)
	{
		var outcome = UnlinkOutcome.NotLinked;
		LinkedIdentity? removed = null;
		string? previousStamp = null;

		var updated = await _repository.MutateUserAsync(userId, current =>
		{
			removed = current.Identities.FirstOrDefault(i => i.Issuer == issuer);
			if (removed is null)
			{
				outcome = UnlinkOutcome.NotLinked;
				return null;
			}

			if (current.Identities.Count <= 1)
			{
				outcome = UnlinkOutcome.WouldLockAccountOut;
				return null;
			}

			outcome = UnlinkOutcome.Unlinked;
			previousStamp = current.SessionStamp;
			return AccountSessions.WithNewStamp(
				current with { Identities = current.Identities.Where(i => i.Issuer != issuer).ToList() });
		}, ct);

		if (updated is null)
		{
			return new UnlinkResult(UnlinkOutcome.AccountNotFound, null);
		}

		if (outcome != UnlinkOutcome.Unlinked)
		{
			return new UnlinkResult(outcome, updated);
		}

		// The account document loses the identity FIRST. If the mapping deletion then fails, sign-in
		// finds a mapping the account no longer lists and re-records it — recoverable. The reverse
		// order would leave the account advertising a provider that can no longer resolve to it.
		var identityKey = IdentityKey.For(removed!.Issuer, removed.Subject);
		await LeaveErasureMarkerAsync(updated.HandleChangedAtUtc, removed, utcNow, ct);
		await _repository.DeleteIdentityLinkAsync(identityKey, ct);

		// A sign-in with that login that resolved the mapping just before it went re-records the
		// identity, exactly as it would for an interrupted link. With the mapping gone that entry
		// would be a way in that opens nothing — and would count as one, so take it out again.
		updated = await _repository.MutateUserAsync(
			userId,
			current => Lists(current, identityKey)
				? current with { Identities = current.Identities.Where(i => i.Issuer != issuer).ToList() }
				: null,
			ct) ?? updated;

		_sessions.StampReplaced(userId, previousStamp);
		_logger.LogInformation("Unlinked {Issuer} from account {UserId}.", issuer, userId);
		return new UnlinkResult(UnlinkOutcome.Unlinked, updated);
	}

	/// <summary>
	/// Erases the account and every identity mapping that points at it, so the provider logins are
	/// released and a later sign-in starts a genuinely new account. Identity mappings go first: an
	/// orphaned mapping would otherwise keep resolving to an account that no longer exists.
	///
	/// Two things outlive the account, each for thirty days at most and neither naming it:
	///
	///  * the username stays untakeable for its cooldown, with NO owner recorded — nobody can pick
	///    up the name somebody's friends learned last week and wear it in front of them, and the
	///    claim no longer points at an account id;
	///  * if the username was changed within the last thirty days, a marker made of a one-way hash
	///    of each login and the date of that change (<see cref="ErasureMarkerDocument"/>). Without
	///    it, erasing and signing in again would reset the interval, and one login could take a new
	///    name — and park the old one for a month — as often as it liked.
	///
	/// The time is passed in, like every other method here that stamps one. It used to read the
	/// clock itself, which made the handle's release cooldown depend on when the test happened to
	/// run: the suite compared a fixed date against a real one, and passed only while the two stayed
	/// close enough. That is a test that fails on a Tuesday for no reason anybody changed.
	/// </summary>
	public async Task DeleteAccountAsync(
		string userId, DateTime utcNow, CancellationToken ct = default)
	{
		var user = await _repository.GetUserAsync(userId, ct);
		if (user is not null)
		{
			foreach (var identity in user.Identities)
			{
				await LeaveErasureMarkerAsync(user.HandleChangedAtUtc, identity, utcNow, ct);
				await _repository.DeleteIdentityLinkAsync(
					IdentityKey.For(identity.Issuer, identity.Subject),
					ct);
			}
		}

		if (user?.Handle is { Length: > 0 } handle)
		{
			await RewriteClaimAsync(
				PlayerHandle.Normalize(handle),
				claim => claim.UserId == userId && claim.ReleasedAtUtc is null
					? claim with { UserId = string.Empty, ReleasedAtUtc = utcNow }
					: null,
				ct);
		}

		// Friendships go completely, unlike the handle: a friendship is a fact about TWO people, so
		// half of one left behind would keep naming somebody who asked to be gone — on the other
		// person's list, where they cannot reach it.
		foreach (var friendship in await _repository.FriendshipsOfAsync(userId, ct))
		{
			await _repository.DeleteFriendshipAsync(friendship.PairId, ct);
		}

		await _repository.DeleteUserAsync(userId, ct);
		_sessions.AccountErased(userId);
		_logger.LogInformation("Erased account {UserId}, its identity links and its friendships.", userId);
	}

	/// <summary>Why a handle could not be set. Each one is a different thing to tell the player.</summary>
	public enum HandleOutcome
	{
		Ok,
		Invalid,
		Taken,
		TooSoon,
		NoSuchAccount,
	}

	public readonly record struct HandleResult(
		HandleOutcome Outcome,
		UserDocument? User = null,
		PlayerHandle.Rejection Rejection = PlayerHandle.Rejection.None,
		DateTime? ChangeableAtUtc = null);

	/// <summary>
	/// Claim a handle, or change to another one.
	///
	/// The order matters and is the same order first sign-in uses: the NAME is claimed before the
	/// account is updated, so two players asking for "@ana" at once cannot both be told yes. The
	/// loser finds somebody else's id in the claim that comes back and is refused.
	///
	/// The account is then updated only if it is still as it was read — same username, still
	/// allowed to change. ONE player sending several different names at once therefore gets one of
	/// them: every other request finds the account already changed, is told "too soon", and gives
	/// back the claim it made. Without that each of them kept its claim, and one account could
	/// take any number of names out of circulation.
	/// </summary>
	public async Task<HandleResult> SetHandleAsync(
		string userId,
		string requested,
		DateTime utcNow,
		CancellationToken ct = default)
	{
		var rejection = PlayerHandle.Validate(requested);
		if (rejection != PlayerHandle.Rejection.None)
		{
			return new HandleResult(HandleOutcome.Invalid, Rejection: rejection);
		}

		var user = await _repository.GetUserAsync(userId, ct);
		if (user is null)
		{
			return new HandleResult(HandleOutcome.NoSuchAccount);
		}

		var wanted = requested.Trim();
		var normalized = PlayerHandle.Normalize(requested);
		var current = WornHandle(user);

		// Re-typing the same name, in any casing, is not a change: it only restyles what is shown,
		// so it must not spend the thirty days somebody may need for a real one.
		if (current == normalized)
		{
			var restyled = await _repository.MutateUserAsync(
				userId,
				fresh => WornHandle(fresh) == normalized ? fresh with { Handle = wanted } : null,
				ct);
			return restyled is null
				? new HandleResult(HandleOutcome.NoSuchAccount)
				: new HandleResult(HandleOutcome.Ok, restyled);
		}

		if (!PlayerHandle.CanChange(user.HandleChangedAtUtc, utcNow))
		{
			return new HandleResult(
				HandleOutcome.TooSoon,
				ChangeableAtUtc: user.HandleChangedAtUtc!.Value + PlayerHandle.ChangeInterval);
		}

		var proposed = new HandleClaimDocument
		{
			Id = normalized,
			Handle = normalized,
			UserId = userId,
			ClaimedAtUtc = utcNow,
		};
		var claim = await _repository.CreateOrGetHandleClaimAsync(proposed, ct);

		// What stood there before this request took it, so a change that does not go through can
		// put it back. Null when there was nothing: the claim is then simply removed.
		HandleClaimDocument? before = null;
		if (claim.UserId != userId || claim.ReleasedAtUtc is not null)
		{
			// Somebody holds it, or held it recently. Taking it over is only allowed once a
			// released claim has cooled down — or when it was ours to begin with — and only if
			// nobody else gets there first.
			before = claim;
			claim = await HandleClaims.IsFreeForAsync(_repository, before, userId, utcNow, ct)
				? await _repository.TryReplaceHandleClaimAsync(
					before with { UserId = userId, ClaimedAtUtc = utcNow, ReleasedAtUtc = null }, ct)
				: null;
			if (claim is null)
			{
				return new HandleResult(HandleOutcome.Taken);
			}
		}

		DateTime? changeableAt = null;
		var updated = await _repository.MutateUserAsync(userId, fresh =>
		{
			changeableAt = null;
			if (WornHandle(fresh) != current || !PlayerHandle.CanChange(fresh.HandleChangedAtUtc, utcNow))
			{
				changeableAt = (fresh.HandleChangedAtUtc ?? utcNow) + PlayerHandle.ChangeInterval;
				return null;
			}

			return fresh with { Handle = wanted, HandleChangedAtUtc = utcNow };
		}, ct);

		if (updated is null || changeableAt is not null)
		{
			// The account is gone, or another request changed its name first. Whichever it wears
			// now, it is not this one — unless that other request asked for the very same name.
			if (updated is null || WornHandle(updated) != normalized)
			{
				await GiveBackClaimAsync(claim, before, ct);
			}

			return updated is null
				? new HandleResult(HandleOutcome.NoSuchAccount)
				: new HandleResult(HandleOutcome.TooSoon, ChangeableAtUtc: changeableAt);
		}

		// Only now let the old one go, so a crash between the two leaves the player holding both
		// rather than neither.
		if (current is not null)
		{
			await RewriteClaimAsync(
				current,
				previous => previous.UserId == userId && previous.ReleasedAtUtc is null
					? previous with { ReleasedAtUtc = utcNow }
					: null,
				ct);
		}

		// The name itself stays out of the log: it is what erasure is supposed to remove.
		_logger.LogInformation("Account {UserId} changed its username.", userId);
		return new HandleResult(HandleOutcome.Ok, updated);
	}

	/// <summary>Whether a handle could be claimed right now, for the field's own feedback. Never
	/// says WHO holds it.</summary>
	public async Task<bool> IsHandleAvailableAsync(
		string requested, string forUserId, DateTime utcNow, CancellationToken ct = default)
	{
		if (PlayerHandle.Validate(requested) != PlayerHandle.Rejection.None)
		{
			return false;
		}

		var claim = await _repository.GetHandleClaimAsync(PlayerHandle.Normalize(requested), ct);
		return await HandleClaims.IsFreeForAsync(_repository, claim, forUserId, utcNow, ct);
	}

	/// <summary>
	/// Adds unlock codes to the account, normalized and de-duplicated, and returns the full set it
	/// holds afterwards.
	///
	/// Additive on purpose, and it is what signing in calls with whatever the browser had: somebody
	/// who unlocked a board months ago on this device should not have to find the code again to see
	/// it on their phone. Nothing is removed on request — the browser keeps its own copy, so a code
	/// dropped from the account would come straight back on the next request from that device.
	///
	/// Capped, because it is a list a client can append to, and the cap is a deliberate rule rather
	/// than a wall: see <see cref="NewestUnlockCodes"/>.
	/// </summary>
	public async Task<IReadOnlyList<string>> AddUnlockCodesAsync(
		string userId,
		IEnumerable<string> codes,
		CancellationToken ct = default)
	{
		var incoming = (codes ?? Array.Empty<string>()).ToList();
		var saved = await _repository.MutateUserAsync(userId, user =>
		{
			var held = NewestUnlockCodes(user.UnlockCodes, incoming);
			return held.SequenceEqual(user.UnlockCodes, StringComparer.Ordinal)
				? null
				: user with { UnlockCodes = held };
		}, ct);

		return saved is null ? Array.Empty<string>() : saved.UnlockCodes;
	}

	/// <summary>
	/// The codes an account holds after being sent some: the ones it had, then the ones just sent,
	/// each once, and never more than <see cref="MaxUnlockCodes"/> — when there are more, the OLDEST
	/// are the ones let go.
	///
	/// "Just sent" counts as newest even for a code already held, so the codes a device still uses
	/// are the last to be dropped. That is what makes the cap harmless in both directions. It used
	/// to be a wall: once a hundred strings were stored — any strings, nothing checks them against
	/// a real board — no real code could ever be added again, and nothing could remove one. Now a
	/// full list makes room. And a browser that sends the same codes at every sign-in gets the same
	/// list back every time, so there is nothing to write.
	///
	/// Normalized by the SERVER, the same way the manifest codes are: what a client sends is the
	/// text somebody typed, in whatever shape they typed it. Blank and over-long entries are
	/// skipped, and the work is bounded by the request size limit on the endpoint.
	/// </summary>
	public static List<string> NewestUnlockCodes(IEnumerable<string> held, IEnumerable<string> incoming)
	{
		var sent = new List<string>();
		var sentSet = new HashSet<string>(StringComparer.Ordinal);
		foreach (var code in incoming)
		{
			if (string.IsNullOrWhiteSpace(code))
			{
				continue;
			}

			var normalized = Services.Corro.ShippedPackageProvider.Normalize(code);
			if (normalized.Length is > 0 and <= MaxUnlockCodeLength && sentSet.Add(normalized))
			{
				sent.Add(normalized);
			}
		}

		var all = held.Where(code => !sentSet.Contains(code)).Distinct(StringComparer.Ordinal).Concat(sent).ToList();
		return all.Count <= MaxUnlockCodes ? all : all.GetRange(all.Count - MaxUnlockCodes, MaxUnlockCodes);
	}

	/// <summary>
	/// Who may send this player a private message. Kept apart from visibility because being
	/// findable and being interruptible are different questions.
	/// </summary>
	public Task<UserDocument?> SetMessagePolicyAsync(
		string userId, MessagePolicy policy, CancellationToken ct = default) =>
		_repository.MutateUserAsync(userId, user => user with { MessagePolicy = policy }, ct);

	/// <summary>How the game is read to this player, wherever they sign in.</summary>
	public Task<UserDocument?> SetAccessibilityAsync(
		string userId, AccessibilitySettings settings, CancellationToken ct = default) =>
		_repository.MutateUserAsync(userId, user => user with { Accessibility = settings }, ct);

	/// <summary>How many codes an account carries. Far above any real use; see
	/// <see cref="NewestUnlockCodes"/> for what happens at it.</summary>
	public const int MaxUnlockCodes = 100;

	/// <summary>Long enough for any code somebody would type, short enough to bound the document.</summary>
	public const int MaxUnlockCodeLength = 64;

	/// <summary>
	/// Who may see this player in the list of who is connected. Only the handle is ever published
	/// there, so nothing here can expose a name imported from a provider.
	///
	/// The old boolean is written alongside so that a rollback to a build that only understands
	/// "listed or not" reads the closest true answer rather than silently publishing somebody:
	/// only <see cref="PresenceVisibility.Everyone"/> is "listed".
	/// </summary>
	public Task<UserDocument?> SetVisibilityAsync(
		string userId, PresenceVisibility visibility, CancellationToken ct = default) =>
		_repository.MutateUserAsync(
			userId,
			user => user with
			{
				Visibility = visibility,
				ListedPublicly = visibility == PresenceVisibility.Everyone,
			},
			ct);

	/// <summary>
	/// A login whose identity is already mapped. Refreshes the profile the provider reported and
	/// stamps the sign-in.
	///
	/// It also HEALS a half-written account: the mapping is stored before the account document, so a
	/// crash in between leaves a mapping pointing at nothing. Recreating the account under the same
	/// id is what keeps that player's identity stable instead of stranding them behind a mapping
	/// they can never get past.
	/// </summary>
	private async Task<UserDocument> ReturningSignInAsync(
		string userId,
		ExternalIdentity identity,
		string identityKey,
		DateTime utcNow,
		CancellationToken ct)
	{
		var recorded = false;
		var updated = await _repository.MutateUserAsync(userId, stored =>
		{
			var identities = stored.Identities.ToList();
			var index = identities.FindIndex(i => IdentityKey.For(i.Issuer, i.Subject) == identityKey);

			recorded = index < 0;
			if (recorded)
			{
				// The mapping resolved here but the account did not list it — a link interrupted
				// midway. Record it so the account and its mappings agree again.
				identities.Add(NewIdentity(identity, utcNow));
			}
			else
			{
				// Refresh what this provider now reports; the identity itself never changes.
				identities[index] = identities[index] with
				{
					Email = Clean(identity.Email),
					EmailVerified = identity.EmailVerified,
				};
			}

			return stored with
			{
				Identities = identities,
				Email = stored.Email ?? Clean(identity.Email),
				LastSignInUtc = utcNow,
			};
		}, ct);

		if (updated is null)
		{
			// The id and the issuer only: the identity key is (issuer, subject), the identity itself.
			_logger.LogWarning(
				"A {Issuer} login maps to missing account {UserId}; recreating it.",
				identity.Issuer,
				userId);

			return await _repository.UpsertUserAsync(
				new UserDocument
				{
					Id = userId,
					UserId = userId,
					Email = Clean(identity.Email),
					Identities = { NewIdentity(identity, utcNow) },
					CreatedAtUtc = utcNow,
					LastSignInUtc = utcNow,
				},
				ct);
		}

		if (recorded)
		{
			// "Interrupted link" and "being removed right now" look the same from here: a mapping
			// the account does not list. If the mapping has gone since it was read, it was a
			// removal, and what was just recorded is a way in that opens nothing. Take it back out
			// and treat this as what it now is — a login that belongs to no account.
			var link = await _repository.GetIdentityLinkAsync(identityKey, ct);
			if (link is null || link.UserId != userId)
			{
				await _repository.MutateUserAsync(
					userId,
					stored => Lists(stored, identityKey)
						? stored with
						{
							Identities = stored.Identities
								.Where(i => IdentityKey.For(i.Issuer, i.Subject) != identityKey)
								.ToList(),
						}
						: null,
					ct);
				return await SignInAsync(identity, utcNow, ct);
			}
		}

		return updated;
	}

	/// <summary>
	/// Leaves the marker that keeps a username change interval running across an erasure — only
	/// when there IS one still running; otherwise nothing at all is kept.
	/// </summary>
	private async Task LeaveErasureMarkerAsync(
		DateTime? handleChangedAtUtc, LinkedIdentity identity, DateTime utcNow, CancellationToken ct)
	{
		if (handleChangedAtUtc is not { } changed || PlayerHandle.CanChange(changed, utcNow))
		{
			return;
		}

		var expires = changed + PlayerHandle.ChangeInterval;
		var markerId = IdentityKey.ErasureMarkerFor(identity.Issuer, identity.Subject);
		await _repository.UpsertErasureMarkerAsync(
			new ErasureMarkerDocument
			{
				Id = markerId,
				IdentityKey = markerId,
				HandleChangedAtUtc = changed,
				ExpiresAtUtc = expires,
				Ttl = Math.Max(1, (int)Math.Ceiling((expires - utcNow).TotalSeconds)),
			},
			ct);
	}

	/// <summary>
	/// Changes a claim from a fresh read, again if somebody else changed it first. The claim's own
	/// counterpart of <see cref="UserRepositoryExtensions.MutateUserAsync"/>, for the changes that
	/// only its holder makes: releasing it, or handing it to the account that absorbed theirs.
	/// </summary>
	private async Task RewriteClaimAsync(
		string normalizedHandle,
		Func<HandleClaimDocument, HandleClaimDocument?> change,
		CancellationToken ct)
	{
		for (var attempt = 0; attempt < UserRepositoryExtensions.MaxMutationAttempts; attempt++)
		{
			var claim = await _repository.GetHandleClaimAsync(normalizedHandle, ct);
			var next = claim is null ? null : change(claim);
			if (next is null || await _repository.TryReplaceHandleClaimAsync(next, ct) is not null)
			{
				return;
			}
		}
	}

	/// <summary>Undoes a claim taken for a change of name that then did not happen: what stood
	/// there before is put back, and a claim that stood on nothing is removed.</summary>
	private Task GiveBackClaimAsync(
		HandleClaimDocument claim, HandleClaimDocument? before, CancellationToken ct) =>
		before is null
			? _repository.DeleteHandleClaimAsync(claim, ct)
			: _repository.TryReplaceHandleClaimAsync(
				claim with
				{
					UserId = before.UserId,
					ClaimedAtUtc = before.ClaimedAtUtc,
					ReleasedAtUtc = before.ReleasedAtUtc,
				},
				ct);

	/// <summary>The username an account wears, in the form uniqueness is decided on; null without one.</summary>
	private static string? WornHandle(UserDocument user) =>
		user.Handle is { Length: > 0 } held ? PlayerHandle.Normalize(held) : null;

	private static bool Lists(UserDocument user, string identityKey) =>
		user.Identities.Any(i => IdentityKey.For(i.Issuer, i.Subject) == identityKey);

	private static LinkedIdentity NewIdentity(ExternalIdentity identity, DateTime utcNow) => new()
	{
		Issuer = identity.Issuer,
		Subject = identity.Subject,
		Email = Clean(identity.Email),
		EmailVerified = identity.EmailVerified,
		LinkedAtUtc = utcNow,
	};

	/// <summary>Longest provider-supplied value kept. Truncated rather than refused: the player has
	/// no way to correct what a provider sends, so refusing it would just block their sign-in.</summary>
	private const int MaxProviderValueLength = 40;

	/// <summary>Blank-as-absent: a provider sending "" or "   " is the same as sending nothing.</summary>
	private static string? Clean(string? value)
	{
		if (string.IsNullOrWhiteSpace(value))
		{
			return null;
		}

		var trimmed = value.Trim();
		return trimmed.Length <= MaxProviderValueLength ? trimmed : trimmed[..MaxProviderValueLength];
	}
}
