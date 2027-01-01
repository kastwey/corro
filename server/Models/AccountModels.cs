using System.Text.Json.Serialization;

namespace CorroServer.Models;

/// <summary>
/// A registered player account. Accounts are entirely OPTIONAL: creating and joining games
/// without one keeps working exactly as before (seat ownership is still the per-seat
/// <c>PlayerSecretId</c> plus the re-entry code). An account only adds durable, cross-device
/// extras on top — saved game history, unlock codes and friends.
///
/// Persisted in the <c>Users</c> container partitioned by <c>/userId</c>, so every read that
/// starts from a signed-in session is a point read.
/// </summary>
public record UserDocument
{
	[JsonPropertyName("id")]
	public required string Id { get; init; } // Cosmos DB requires the lowercase "id" field.

	/// <summary>The account's stable primary key. Never derived from an email or a provider
	/// subject, so neither can change it or collide with it.</summary>
	[JsonPropertyName("userId")]
	public required string UserId { get; init; }

	/// <summary>
	/// The username this player chose ("kastwey"), stored as they typed it — the ONE name an
	/// account has: what they sit at a table as, and what they are found, written to and invited
	/// by. NULL until they pick one: a username is needed to be FOUND, never to play, so nothing
	/// asks for it at sign-in. Unique case-insensitively, which <see cref="HandleClaimDocument"/>
	/// enforces — this field is the display copy, not the lock.
	///
	/// There is deliberately no second, free-form account name. The provider's profile name is
	/// usually somebody's real name and is not even stored: an account written before this rule
	/// loses its old <c>displayName</c> the next time the document is saved.
	/// </summary>
	[JsonPropertyName("handle")]
	public string? Handle { get; init; }

	/// <summary>When the handle last changed, so the thirty-day interval can be enforced. NULL
	/// while the player has never set one.</summary>
	[JsonPropertyName("handleChangedAtUtc")]
	public DateTime? HandleChangedAtUtc { get; init; }

	/// <summary>
	/// The ANSWER TO A YES/NO QUESTION this setting used to be: "appear in the list of who is
	/// connected". Kept only so accounts written before <see cref="Visibility"/> existed still mean
	/// what their owner chose — see <see cref="EffectiveVisibility"/>. Still written next to
	/// <see cref="Visibility"/>, so a rollback to a build that only knows this field reads "listed"
	/// for nobody but those who chose everyone.
	/// </summary>
	[JsonPropertyName("listedPublicly")]
	public bool ListedPublicly { get; init; }

	/// <summary>
	/// Who may see this player in the list of who is connected. NULL on an account written before
	/// the choice had three answers; read it through <see cref="EffectiveVisibility"/>.
	///
	/// Only the username is ever published there, and somebody without one is never listed.
	/// </summary>
	[JsonPropertyName("visibility")]
	public PresenceVisibility? Visibility { get; init; }

	/// <summary>
	/// What this account's visibility means today, whenever it was written.
	///
	/// An account that predates the three-way choice is read from the old boolean rather than
	/// defaulted: "no" becomes <see cref="PresenceVisibility.Nobody"/> and "yes" becomes
	/// <see cref="PresenceVisibility.Everyone"/>. Quietly promoting a "no" to "only friends" would
	/// publish somebody who had said no — to a smaller audience, but still without being asked.
	/// New accounts start at <see cref="PresenceVisibility.Friends"/>, which shows them to nobody
	/// until they accept someone.
	/// </summary>
	[JsonIgnore]
	public PresenceVisibility EffectiveVisibility =>
		Visibility ?? (ListedPublicly ? PresenceVisibility.Everyone : PresenceVisibility.Nobody);

	/// <summary>
	/// Who may send this player a private message. NULL on an account written before there were
	/// private messages at all; read it through <see cref="EffectiveMessagePolicy"/>.
	///
	/// Separate from <see cref="Visibility"/> on purpose. Being findable and being interruptible
	/// are different questions: somebody may be glad to be seen in the room and still want messages
	/// only from people they have accepted.
	/// </summary>
	[JsonPropertyName("messagePolicy")]
	public MessagePolicy? MessagePolicy { get; init; }

	/// <summary>
	/// What this account's message policy means today. Absent — which every account written before
	/// this feature is — reads as <see cref="Models.MessagePolicy.Friends"/>: the same answer
	/// somebody would have got from the checkbox this replaces, which was unticked by default.
	/// </summary>
	[JsonIgnore]
	public MessagePolicy EffectiveMessagePolicy => MessagePolicy ?? Models.MessagePolicy.Friends;

	/// <summary>How this player wants the game read to them. NULL while they were never asked, which
	/// is what lets an account take on the choice its browser already holds.</summary>
	[JsonPropertyName("accessibility")]
	public AccessibilitySettings? Accessibility { get; init; }

	/// <summary>Contact address, for display only. Deliberately NOT an identity key: providers
	/// hand out unverified and reassignable addresses, so matching accounts on it would be an
	/// account-takeover vector. See <see cref="LinkedIdentity"/>.</summary>
	[JsonPropertyName("email")]
	public string? Email { get; init; }

	/// <summary>
	/// Unlock codes for hidden boards, normalized, that this account carries from device to device.
	///
	/// The browser keeps its own copy too and always has: nothing about unlocking a board requires
	/// an account, and playing signed out must keep working exactly as before. This is the copy that
	/// travels — sign in anywhere and the hidden boards are simply there.
	///
	/// NOT a credential. It is the same string the player typed and would type again; holding it
	/// grants nothing but a board appearing in a list.
	/// </summary>
	[JsonPropertyName("unlockCodes")]
	public List<string> UnlockCodes { get; init; } = new();

	/// <summary>Every external login that resolves to this account. More than one entry means
	/// the player explicitly linked a second provider while already signed in.</summary>
	[JsonPropertyName("identities")]
	public List<LinkedIdentity> Identities { get; init; } = new();

	[JsonPropertyName("createdAtUtc")]
	public DateTime CreatedAtUtc { get; init; }

	[JsonPropertyName("lastSignInUtc")]
	public DateTime LastSignInUtc { get; init; }

	/// <summary>
	/// What every session of this account must carry to be honoured. Replacing it ends ALL of them
	/// at once: "sign out everywhere", removing a sign-in method, and joining two accounts do. NULL
	/// on an account that has never had its sessions ended, which a session issued before this
	/// field existed matches — so introducing it signed nobody out.
	/// </summary>
	[JsonPropertyName("sessionStamp")]
	public string? SessionStamp { get; init; }

	/// <summary>
	/// The single sessions that were signed out one at a time and may not be used again. An entry
	/// is only needed for as long as a copy of that cookie could still be alive, so they are pruned
	/// after the session lifetime and the list stays short.
	/// </summary>
	[JsonPropertyName("endedSessions")]
	public List<EndedSession> EndedSessions { get; init; } = new();

	/// <summary>
	/// The storage version this copy was read at, which a conditional write hands back so that a
	/// change made from a stale copy is refused instead of silently undoing somebody else's. Set by
	/// the store on every read and write; never by a caller.
	/// </summary>
	[JsonPropertyName("_etag")]
	public string? ETag { get; init; }
}

/// <summary>One session that was signed out on its own. Holds no more than it takes to refuse it.</summary>
public sealed record EndedSession
{
	/// <summary>The random id that session's cookie carries. Not a credential: it opens nothing.</summary>
	[JsonPropertyName("id")]
	public required string Id { get; init; }

	[JsonPropertyName("endedAtUtc")]
	public DateTime EndedAtUtc { get; init; }
}

/// <summary>
/// One external login bound to a <see cref="UserDocument"/>. The identity is the
/// (issuer, subject) pair the provider asserts — never the email address.
/// </summary>
public record LinkedIdentity
{
	/// <summary>The provider key ("google", "microsoft"): which authority asserted the subject.</summary>
	[JsonPropertyName("issuer")]
	public required string Issuer { get; init; }

	/// <summary>The provider's immutable identifier for this person (the OIDC <c>sub</c> claim).
	/// Opaque and CASE-SENSITIVE — never normalize it.</summary>
	[JsonPropertyName("subject")]
	public required string Subject { get; init; }

	/// <summary>The address this provider reported, kept per-identity so the player can see which
	/// account they linked. Display only.</summary>
	[JsonPropertyName("email")]
	public string? Email { get; init; }

	/// <summary>
	/// Whether the provider said it CHECKED that address the last time this login was used. Never
	/// part of identity. It exists so the "you already have an account" notice only ever compares
	/// addresses two providers each vouched for: an address nobody verified is one anybody could
	/// have typed.
	/// </summary>
	[JsonPropertyName("emailVerified")]
	public bool EmailVerified { get; init; }

	[JsonPropertyName("linkedAtUtc")]
	public DateTime LinkedAtUtc { get; init; }
}

/// <summary>
/// The lookup that turns a provider login into an account. Sign-in reads by (issuer, subject),
/// which is NOT the user partition key, so the mapping lives in its own <c>Identities</c>
/// container partitioned by the composite key itself — making the hot sign-in path a point read
/// instead of a cross-partition query.
///
/// It is also the concurrency guard for first sign-in: the container rejects a duplicate id, so
/// two simultaneous logins for the same identity cannot create two accounts.
/// </summary>
public record IdentityLinkDocument
{
	[JsonPropertyName("id")]
	public required string Id { get; init; } // Equals IdentityKey; also the partition key.

	/// <summary>The composite key built by <c>IdentityKey.For</c> ("google:1234567890").</summary>
	[JsonPropertyName("identityKey")]
	public required string IdentityKey { get; init; }

	[JsonPropertyName("userId")]
	public required string UserId { get; init; }

	[JsonPropertyName("createdAtUtc")]
	public DateTime CreatedAtUtc { get; init; }
}

/// <summary>
/// One handle, held by one account. Lives in its own container partitioned by the normalized
/// handle, for the same two reasons the identity link does: the lookup is a point read, and the
/// container's duplicate-id rejection IS the concurrency guard — two players claiming "@ana" at
/// once cannot both win.
///
/// A handle given up is not deleted. It keeps its claim with <see cref="ReleasedAtUtc"/> set, so
/// it stays untakeable for a cooldown: a name released today and grabbed this afternoon would let
/// a stranger wear it in front of everyone who learned it yesterday.
/// </summary>
public record HandleClaimDocument
{
	[JsonPropertyName("id")]
	public required string Id { get; init; } // The normalized handle; also the partition key.

	/// <summary>Lower-cased handle: what uniqueness is decided on.</summary>
	[JsonPropertyName("handle")]
	public required string Handle { get; init; }

	/// <summary>
	/// The account holding it. Once released it names the account that may take the name straight
	/// back, and is EMPTY when there is none: an erased account leaves no id behind, only the
	/// cooldown.
	/// </summary>
	[JsonPropertyName("userId")]
	public required string UserId { get; init; }

	[JsonPropertyName("claimedAtUtc")]
	public DateTime ClaimedAtUtc { get; init; }

	/// <summary>Set when the handle was given up (changed, or the account deleted). NULL while
	/// it is actually in use.</summary>
	[JsonPropertyName("releasedAtUtc")]
	public DateTime? ReleasedAtUtc { get; init; }

	/// <summary>The storage version this copy was read at; see <see cref="UserDocument.ETag"/>.</summary>
	[JsonPropertyName("_etag")]
	public string? ETag { get; init; }
}

/// <summary>
/// What is left of an erased (or unlinked) sign-in for as long as the username change interval it
/// was inside still runs, and not a day longer. Without it, erasing an account and signing straight
/// back in would reset the thirty days, and one provider login could park a new username every
/// afternoon.
///
/// It holds the minimum that can do that job: a one-way hash of the (issuer, subject) pair, so the
/// same login is recognised without the login being stored, and the date of the last change. No
/// account id, no username, no address. Kept in the <c>Identities</c> container under an id that
/// cannot collide with an identity key (those always contain a colon).
/// </summary>
public record ErasureMarkerDocument
{
	[JsonPropertyName("id")]
	public required string Id { get; init; } // Equals IdentityKey; also the partition key.

	/// <summary>The marker id again, because that is the container's partition key path.</summary>
	[JsonPropertyName("identityKey")]
	public required string IdentityKey { get; init; }

	[JsonPropertyName("handleChangedAtUtc")]
	public DateTime HandleChangedAtUtc { get; init; }

	/// <summary>When it stops meaning anything. Read as absent from then on, and removed.</summary>
	[JsonPropertyName("expiresAtUtc")]
	public DateTime ExpiresAtUtc { get; init; }

	/// <summary>Seconds Cosmos may keep it, for a container with time-to-live switched on. Ignored
	/// otherwise, which is why <see cref="ExpiresAtUtc"/> is what the code trusts.</summary>
	[JsonPropertyName("ttl")]
	public int Ttl { get; init; }
}

/// <summary>
/// Who may see that a player is connected. Ordered from least to most visible, and each option
/// means exactly what it says — in particular <see cref="Nobody"/> hides them from their friends
/// too, because an option that quietly did not apply to some people would be worse than not
/// offering it.
/// </summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum PresenceVisibility
{
	/// <summary>Nobody at all, friends included.</summary>
	Nobody,

	/// <summary>Only accepted friends. The default for a new account, which means nobody until
	/// they accept somebody — the setting becomes useful exactly as they build a list.</summary>
	Friends,

	/// <summary>Every signed-in player.</summary>
	Everyone,
}

/// <summary>
/// Who may send a player a private message. Ordered from least to most open, and each option means
/// exactly what it says — <see cref="Nobody"/> refuses friends too.
/// </summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum MessagePolicy
{
	/// <summary>Nobody at all, friends included.</summary>
	Nobody,

	/// <summary>Only accepted friends. The default, and what the unticked checkbox this replaces
	/// always meant.</summary>
	Friends,

	/// <summary>Anybody who can see them.</summary>
	Anyone,
}

/// <summary>How a player wants the game read to them, on every device they sign in on.</summary>
public sealed record AccessibilitySettings
{
	[JsonPropertyName("squareReading")]
	public SquareReading SquareReading { get; init; }
}

/// <summary>What is read first when moving through a board's squares.</summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum SquareReading
{
	/// <summary>What is on the square, and its name last.</summary>
	Content,

	/// <summary>The name of the square, and then what is on it.</summary>
	Square,
}

/// <summary>Where a friendship stands. There is no "nobody asked" value: that is the absence of
/// the document.</summary>
[JsonConverter(typeof(JsonStringEnumConverter))]
public enum FriendshipState
{
	/// <summary>Asked for, not answered.</summary>
	Pending,

	/// <summary>Both sides agreed. Symmetric — neither is the owner.</summary>
	Accepted,

	/// <summary>Answered no. The document SURVIVES the refusal, which is the whole point: it is
	/// what stops the same request arriving again every evening.</summary>
	Declined,
}

/// <summary>
/// One relationship between two accounts, stored ONCE rather than mirrored on both sides — a
/// friendship is a single fact about a pair, and two copies of it can disagree.
///
/// The id is the two account ids in a fixed order (see <c>FriendshipKey</c>), so "are we anything
/// to each other?" is a point read and the container's duplicate-id rejection is again the race
/// guard: two people asking each other at the same instant produce one request, not two mirror
/// images of each other.
///
/// Listing what somebody has (their friends, who asked them) is therefore a cross-partition query
/// over a small container, the same deliberate trade as
/// <c>IUserRepository.OtherAccountProvidersForEmailAsync</c>. It runs when a player opens the
/// friends view, not on any hot path.
/// </summary>
public record FriendshipDocument
{
	[JsonPropertyName("id")]
	public required string Id { get; init; } // Equals PairId; also the partition key.

	/// <summary>"{lower}|{higher}" — the two account ids sorted by ordinal comparison, so the pair
	/// has ONE key whichever side is asking.</summary>
	[JsonPropertyName("pairId")]
	public required string PairId { get; init; }

	/// <summary>The lexicographically lower account id of the pair. Order carries no meaning
	/// beyond making the key deterministic.</summary>
	[JsonPropertyName("userA")]
	public required string UserA { get; init; }

	/// <summary>The lexicographically higher account id of the pair.</summary>
	[JsonPropertyName("userB")]
	public required string UserB { get; init; }

	/// <summary>Which of the two asked. Needed to tell an incoming request from an outgoing one,
	/// and to keep a refusal pointed at the person who was refused.</summary>
	[JsonPropertyName("requestedBy")]
	public required string RequestedBy { get; init; }

	[JsonPropertyName("state")]
	public required FriendshipState State { get; init; }

	[JsonPropertyName("requestedAtUtc")]
	public DateTime RequestedAtUtc { get; init; }

	/// <summary>When it was accepted or declined. NULL while it is still a question.</summary>
	[JsonPropertyName("respondedAtUtc")]
	public DateTime? RespondedAtUtc { get; init; }
}
