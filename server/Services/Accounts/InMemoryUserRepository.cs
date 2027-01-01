using System.Collections.Concurrent;
using CorroServer.Models;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Process-local account store. Mirrors <see cref="InMemoryGameRepository"/>: it is what a
/// clone-and-run or offline session gets when no Cosmos connection string is configured (accounts
/// then last only as long as the process), and what the unit tests exercise the sign-in policy
/// against without an emulator.
///
/// It models the store's two concurrency rules rather than being conveniently lax about them:
/// create-if-absent hands back the first writer's document, and a conditional replace is refused
/// when the version it was read at is no longer the stored one. A double that allowed what Cosmos
/// refuses would let the tests for "two requests at once" pass for the wrong reason.
/// </summary>
public class InMemoryUserRepository : IUserRepository
{
	private readonly ConcurrentDictionary<string, UserDocument> _users = new();
	private readonly ConcurrentDictionary<string, IdentityLinkDocument> _identities = new();
	private readonly ConcurrentDictionary<string, HandleClaimDocument> _handles = new();
	private readonly ConcurrentDictionary<string, FriendshipDocument> _friendships = new();
	private readonly ConcurrentDictionary<string, ErasureMarkerDocument> _markers = new();

	/// <summary>A version no earlier write has had, as the real store stamps every write.</summary>
	private static string NewETag() => Guid.NewGuid().ToString("N");

	public Task<UserDocument?> GetUserAsync(string userId, CancellationToken ct = default) =>
		Task.FromResult(_users.GetValueOrDefault(userId));

	public Task<IdentityLinkDocument?> GetIdentityLinkAsync(string identityKey, CancellationToken ct = default) =>
		Task.FromResult(_identities.GetValueOrDefault(identityKey));

	/// <summary>GetOrAdd gives exactly the semantics the interface asks for: the first writer wins
	/// and every later caller receives that same stored document.</summary>
	public Task<IdentityLinkDocument> CreateOrGetIdentityLinkAsync(
		IdentityLinkDocument link,
		CancellationToken ct = default) =>
		Task.FromResult(_identities.GetOrAdd(link.IdentityKey, link));

	public Task<IdentityLinkDocument> ReplaceIdentityLinkAsync(
		IdentityLinkDocument link, CancellationToken ct = default)
	{
		_identities[link.IdentityKey] = link;
		return Task.FromResult(link);
	}

	public Task<IReadOnlyList<string>> OtherAccountProvidersForEmailAsync(
		string email, string exceptUserId, CancellationToken ct = default)
		=> Task.FromResult<IReadOnlyList<string>>(_users.Values
			.Where(u => u.UserId != exceptUserId
				&& u.Identities.Any(i => i.EmailVerified
					&& string.Equals(i.Email, email, StringComparison.OrdinalIgnoreCase)))
			.SelectMany(u => u.Identities.Select(i => i.Issuer))
			.Distinct(StringComparer.OrdinalIgnoreCase)
			.ToList());

	public Task<UserDocument> UpsertUserAsync(UserDocument user, CancellationToken ct = default)
	{
		var stored = user with { ETag = NewETag() };
		_users[user.UserId] = stored;
		return Task.FromResult(stored);
	}

	/// <summary>Compare-and-swap on the version: the swap only happens against the exact document
	/// that was compared, so two writers holding the same version cannot both get through.</summary>
	public Task<UserDocument?> TryReplaceUserAsync(UserDocument user, CancellationToken ct = default)
	{
		if (!_users.TryGetValue(user.UserId, out var current) || current.ETag != user.ETag)
		{
			return Task.FromResult<UserDocument?>(null);
		}

		var stored = user with { ETag = NewETag() };
		return Task.FromResult(_users.TryUpdate(user.UserId, stored, current) ? stored : null);
	}

	public Task DeleteUserAsync(string userId, CancellationToken ct = default)
	{
		_users.TryRemove(userId, out _);
		return Task.CompletedTask;
	}

	public Task DeleteIdentityLinkAsync(string identityKey, CancellationToken ct = default)
	{
		_identities.TryRemove(identityKey, out _);
		return Task.CompletedTask;
	}

	public Task<HandleClaimDocument?> GetHandleClaimAsync(
		string normalizedHandle, CancellationToken ct = default) =>
		Task.FromResult(_handles.GetValueOrDefault(normalizedHandle));

	/// <summary>Same semantics as the identity link: the first writer wins and everybody else is
	/// handed the stored claim, which is what tells them they lost.</summary>
	public Task<HandleClaimDocument> CreateOrGetHandleClaimAsync(
		HandleClaimDocument claim, CancellationToken ct = default) =>
		Task.FromResult(_handles.GetOrAdd(claim.Handle, claim with { ETag = NewETag() }));

	public Task<HandleClaimDocument?> TryReplaceHandleClaimAsync(
		HandleClaimDocument claim, CancellationToken ct = default)
	{
		if (!_handles.TryGetValue(claim.Handle, out var current) || current.ETag != claim.ETag)
		{
			return Task.FromResult<HandleClaimDocument?>(null);
		}

		var stored = claim with { ETag = NewETag() };
		return Task.FromResult(_handles.TryUpdate(claim.Handle, stored, current) ? stored : null);
	}

	public Task DeleteHandleClaimAsync(HandleClaimDocument claim, CancellationToken ct = default)
	{
		if (_handles.TryGetValue(claim.Handle, out var current) && current.ETag == claim.ETag)
		{
			_handles.TryRemove(new KeyValuePair<string, HandleClaimDocument>(claim.Handle, current));
		}

		return Task.CompletedTask;
	}

	public Task<ErasureMarkerDocument?> GetErasureMarkerAsync(string markerId, CancellationToken ct = default) =>
		Task.FromResult(_markers.GetValueOrDefault(markerId));

	public Task UpsertErasureMarkerAsync(ErasureMarkerDocument marker, CancellationToken ct = default)
	{
		_markers[marker.Id] = marker;
		return Task.CompletedTask;
	}

	public Task DeleteErasureMarkerAsync(string markerId, CancellationToken ct = default)
	{
		_markers.TryRemove(markerId, out _);
		return Task.CompletedTask;
	}

	public Task<FriendshipDocument?> GetFriendshipAsync(string pairId, CancellationToken ct = default) =>
		Task.FromResult(_friendships.GetValueOrDefault(pairId));

	/// <summary>Same first-writer-wins semantics as the identity link and the handle claim.</summary>
	public Task<FriendshipDocument> CreateOrGetFriendshipAsync(
		FriendshipDocument friendship, CancellationToken ct = default) =>
		Task.FromResult(_friendships.GetOrAdd(friendship.PairId, friendship));

	public Task<FriendshipDocument> ReplaceFriendshipAsync(
		FriendshipDocument friendship, CancellationToken ct = default)
	{
		_friendships[friendship.PairId] = friendship;
		return Task.FromResult(friendship);
	}

	public Task DeleteFriendshipAsync(string pairId, CancellationToken ct = default)
	{
		_friendships.TryRemove(pairId, out _);
		return Task.CompletedTask;
	}

	public Task<IReadOnlyList<FriendshipDocument>> FriendshipsOfAsync(
		string userId, CancellationToken ct = default) =>
		Task.FromResult<IReadOnlyList<FriendshipDocument>>(_friendships.Values
			.Where(f => f.UserA == userId || f.UserB == userId)
			.ToList());
}
