using System.Net;
using CorroServer.Models;
using Microsoft.Azure.Cosmos;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Cosmos-backed account storage, in the same <c>CorroGame</c> database as the games but in two
/// containers of its own.
///
/// The split exists because sign-in and everything else read by DIFFERENT keys. Once a session is
/// established every read starts from the account id, so <c>Users</c> is partitioned by
/// <c>/userId</c>. Sign-in instead arrives with an (issuer, subject) pair, which is not that key —
/// resolving it inside <c>Users</c> would mean a cross-partition query on the hottest path. The
/// <c>Identities</c> container is partitioned by the composite key itself, so both reads are point
/// reads.
/// </summary>
public class CosmosUserRepository : IUserRepository
{
	internal const string DatabaseName = "CorroGame";
	internal const string UsersContainerName = "Users";
	internal const string IdentitiesContainerName = "Identities";
	internal const string HandlesContainerName = "Handles";
	internal const string FriendshipsContainerName = "Friendships";

	private readonly Container _users;
	private readonly Container _identities;
	private readonly Container _handles;
	private readonly Container _friendships;
	private readonly ILogger<CosmosUserRepository> _logger;

	public CosmosUserRepository(CosmosClient cosmosClient, ILogger<CosmosUserRepository> logger)
	{
		var database = cosmosClient.GetDatabase(DatabaseName);
		_users = database.GetContainer(UsersContainerName);
		_identities = database.GetContainer(IdentitiesContainerName);
		// Same reasoning as Identities: uniqueness is decided by the handle, which is not the user
		// partition key, so it gets a container partitioned by itself — a point read, and a
		// duplicate-id rejection that IS the race guard.
		_handles = database.GetContainer(HandlesContainerName);
		// Partitioned by the PAIR, not by either person: a friendship is one fact about two
		// accounts, and one document is the only way it cannot disagree with itself.
		_friendships = database.GetContainer(FriendshipsContainerName);
		_logger = logger;
	}

	public async Task<UserDocument?> GetUserAsync(string userId, CancellationToken ct = default)
	{
		try
		{
			var response = await _users.ReadItemAsync<UserDocument>(
				id: userId,
				partitionKey: new PartitionKey(userId),
				cancellationToken: ct);
			return response.Resource with { ETag = response.ETag };
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			return null;
		}
	}

	public async Task<IdentityLinkDocument?> GetIdentityLinkAsync(
		string identityKey,
		CancellationToken ct = default)
	{
		try
		{
			var response = await _identities.ReadItemAsync<IdentityLinkDocument>(
				id: identityKey,
				partitionKey: new PartitionKey(identityKey),
				cancellationToken: ct);
			return response.Resource;
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			return null;
		}
	}

	/// <summary>
	/// Create-if-absent built on Cosmos's own duplicate-id rejection rather than a read-then-write,
	/// which would leave a window for two first-time sign-ins to both decide the identity was new.
	/// A 409 means another request stored it first, so we return THAT document and let the caller
	/// discard the account it was about to create.
	/// </summary>
	public async Task<IdentityLinkDocument> CreateOrGetIdentityLinkAsync(
		IdentityLinkDocument link,
		CancellationToken ct = default)
	{
		try
		{
			var response = await _identities.CreateItemAsync(
				link,
				new PartitionKey(link.IdentityKey),
				cancellationToken: ct);
			return response.Resource;
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.Conflict)
		{
			// The key is (issuer, subject) — the identity itself — so it stays out of the log.
			_logger.LogInformation(
				"A login was already linked by a concurrent sign-in; using the stored account.");

			// The winner must exist: Cosmos only reports the conflict once the item is durable.
			var existing = await GetIdentityLinkAsync(link.IdentityKey, ct);
			return existing ?? throw new InvalidOperationException(
				$"Identity link '{link.IdentityKey}' reported a conflict but could not be read back.");
		}
	}

	public async Task<IdentityLinkDocument> ReplaceIdentityLinkAsync(
		IdentityLinkDocument link,
		CancellationToken ct = default)
	{
		var response = await _identities.UpsertItemAsync(
			link,
			new PartitionKey(link.IdentityKey),
			cancellationToken: ct);
		return response.Resource;
	}

	/// <summary>
	/// Which providers another account with this address signs in with, or empty when there is no
	/// such account. Only an address a provider VERIFIED on that other account counts: one nobody
	/// checked is one anybody could have typed into a provider of their own. A cross-partition query, and deliberately a rare one: it runs on a FIRST
	/// sign-in only, to tell somebody that the account they just made is their second — and which
	/// service opens the first. `Users` is partitioned by userId, so there is no cheaper way, and
	/// an email index would create a second place where an address lives, which is precisely what
	/// this design refuses to treat as identity.
	/// </summary>
	public async Task<IReadOnlyList<string>> OtherAccountProvidersForEmailAsync(
		string email, string exceptUserId, CancellationToken ct = default)
	{
		var query = new QueryDefinition(
			"SELECT VALUE c FROM c WHERE c.userId != @exceptUserId AND EXISTS("
			+ "SELECT VALUE i FROM i IN c.identities "
			+ "WHERE i.emailVerified = true AND LOWER(i.email) = LOWER(@email))")
			.WithParameter("@email", email)
			.WithParameter("@exceptUserId", exceptUserId);

		var providers = new List<string>();
		using var iterator = _users.GetItemQueryIterator<UserDocument>(query);
		while (iterator.HasMoreResults)
		{
			foreach (var other in await iterator.ReadNextAsync(ct))
			{
				providers.AddRange(other.Identities.Select(i => i.Issuer));
			}
		}
		return providers.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
	}

	/// <summary>
	/// Writes the account. Two upserts racing to CREATE the same document make one of them fail with
	/// a conflict — Cosmos resolves an upsert of a not-yet-existing item as an insert — which is a
	/// real scenario here: a double-submitted login signs the same account in twice at once. The
	/// retry succeeds because by then the document exists, so the upsert is an ordinary replace.
	/// </summary>
	public async Task<UserDocument> UpsertUserAsync(UserDocument user, CancellationToken ct = default)
	{
		try
		{
			var response = await _users.UpsertItemAsync(
				user,
				new PartitionKey(user.UserId),
				cancellationToken: ct);
			return response.Resource with { ETag = response.ETag };
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.Conflict)
		{
			_logger.LogInformation(
				"Account {UserId} was created concurrently; retrying the write as a replace.",
				user.UserId);

			var retry = await _users.UpsertItemAsync(
				user,
				new PartitionKey(user.UserId),
				cancellationToken: ct);
			return retry.Resource with { ETag = retry.ETag };
		}
	}

	/// <summary>
	/// A replace the store only performs while the document is still the version the caller read
	/// (<c>If-Match</c>). 412 is "somebody wrote first" and 404 is "it was erased": either way
	/// nothing was written and the caller decides again from a fresh read.
	/// </summary>
	public async Task<UserDocument?> TryReplaceUserAsync(UserDocument user, CancellationToken ct = default)
	{
		try
		{
			var response = await _users.ReplaceItemAsync(
				user,
				user.UserId,
				new PartitionKey(user.UserId),
				new ItemRequestOptions { IfMatchEtag = user.ETag },
				ct);
			return response.Resource with { ETag = response.ETag };
		}
		catch (CosmosException ex) when (
			ex.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.NotFound)
		{
			return null;
		}
	}

	public async Task DeleteUserAsync(string userId, CancellationToken ct = default)
	{
		try
		{
			await _users.DeleteItemAsync<UserDocument>(
				id: userId,
				partitionKey: new PartitionKey(userId),
				cancellationToken: ct);
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			// Already gone: erasure has to be safe to retry.
		}
	}

	public async Task DeleteIdentityLinkAsync(string identityKey, CancellationToken ct = default)
	{
		try
		{
			await _identities.DeleteItemAsync<IdentityLinkDocument>(
				id: identityKey,
				partitionKey: new PartitionKey(identityKey),
				cancellationToken: ct);
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			// Already gone: erasure has to be safe to retry.
		}
	}

	public async Task<HandleClaimDocument?> GetHandleClaimAsync(
		string normalizedHandle,
		CancellationToken ct = default)
	{
		try
		{
			var response = await _handles.ReadItemAsync<HandleClaimDocument>(
				normalizedHandle,
				partitionKey: new PartitionKey(normalizedHandle),
				cancellationToken: ct);
			return response.Resource with { ETag = response.ETag };
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			return null;
		}
	}

	/// <summary>
	/// Create-if-absent on Cosmos's own duplicate-id rejection rather than a read-then-write, which
	/// would leave a window for two players to both be told a handle was free.
	/// </summary>
	public async Task<HandleClaimDocument> CreateOrGetHandleClaimAsync(
		HandleClaimDocument claim,
		CancellationToken ct = default)
	{
		try
		{
			var response = await _handles.CreateItemAsync(
				claim,
				new PartitionKey(claim.Handle),
				cancellationToken: ct);
			return response.Resource with { ETag = response.ETag };
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.Conflict)
		{
			// The winner must exist: Cosmos only reports the conflict once the item is durable.
			var existing = await GetHandleClaimAsync(claim.Handle, ct);
			return existing ?? throw new InvalidOperationException(
				$"Handle '{claim.Handle}' reported as taken but could not be read back.");
		}
	}

	public async Task<HandleClaimDocument?> TryReplaceHandleClaimAsync(
		HandleClaimDocument claim,
		CancellationToken ct = default)
	{
		try
		{
			var response = await _handles.ReplaceItemAsync(
				claim,
				claim.Id,
				new PartitionKey(claim.Handle),
				new ItemRequestOptions { IfMatchEtag = claim.ETag },
				ct);
			return response.Resource with { ETag = response.ETag };
		}
		catch (CosmosException ex) when (
			ex.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.NotFound)
		{
			return null;
		}
	}

	public async Task DeleteHandleClaimAsync(HandleClaimDocument claim, CancellationToken ct = default)
	{
		try
		{
			await _handles.DeleteItemAsync<HandleClaimDocument>(
				claim.Id,
				new PartitionKey(claim.Handle),
				new ItemRequestOptions { IfMatchEtag = claim.ETag },
				ct);
		}
		catch (CosmosException ex) when (
			ex.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.NotFound)
		{
			// Changed or already gone: it is no longer the unworn claim this caller made.
		}
	}

	public async Task<ErasureMarkerDocument?> GetErasureMarkerAsync(
		string markerId, CancellationToken ct = default)
	{
		try
		{
			var response = await _identities.ReadItemAsync<ErasureMarkerDocument>(
				markerId,
				new PartitionKey(markerId),
				cancellationToken: ct);
			return response.Resource;
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			return null;
		}
	}

	public async Task UpsertErasureMarkerAsync(ErasureMarkerDocument marker, CancellationToken ct = default) =>
		await _identities.UpsertItemAsync(marker, new PartitionKey(marker.IdentityKey), cancellationToken: ct);

	public async Task DeleteErasureMarkerAsync(string markerId, CancellationToken ct = default)
	{
		try
		{
			await _identities.DeleteItemAsync<ErasureMarkerDocument>(
				markerId,
				new PartitionKey(markerId),
				cancellationToken: ct);
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			// Already gone.
		}
	}

	public async Task<FriendshipDocument?> GetFriendshipAsync(
		string pairId,
		CancellationToken ct = default)
	{
		try
		{
			var response = await _friendships.ReadItemAsync<FriendshipDocument>(
				pairId,
				partitionKey: new PartitionKey(pairId),
				cancellationToken: ct);
			return response.Resource;
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			return null;
		}
	}

	/// <summary>
	/// Create-if-absent on the duplicate-id rejection once more. Here it settles a genuinely
	/// simultaneous case: two people who ask each other in the same second. One request is stored,
	/// the other caller is handed it, and whoever lost is holding a request FROM the other — which
	/// they can simply accept.
	/// </summary>
	public async Task<FriendshipDocument> CreateOrGetFriendshipAsync(
		FriendshipDocument friendship,
		CancellationToken ct = default)
	{
		try
		{
			var response = await _friendships.CreateItemAsync(
				friendship,
				new PartitionKey(friendship.PairId),
				cancellationToken: ct);
			return response.Resource;
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.Conflict)
		{
			// The winner must exist: Cosmos only reports the conflict once the item is durable.
			var existing = await GetFriendshipAsync(friendship.PairId, ct);
			return existing ?? throw new InvalidOperationException(
				$"Friendship '{friendship.PairId}' reported a conflict but could not be read back.");
		}
	}

	public async Task<FriendshipDocument> ReplaceFriendshipAsync(
		FriendshipDocument friendship,
		CancellationToken ct = default)
	{
		var response = await _friendships.UpsertItemAsync(
			friendship,
			new PartitionKey(friendship.PairId),
			cancellationToken: ct);
		return response.Resource;
	}

	public async Task DeleteFriendshipAsync(string pairId, CancellationToken ct = default)
	{
		try
		{
			await _friendships.DeleteItemAsync<FriendshipDocument>(
				id: pairId,
				partitionKey: new PartitionKey(pairId),
				cancellationToken: ct);
		}
		catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
		{
			// Already gone: ending a friendship has to be safe to retry.
		}
	}

	/// <summary>
	/// The second cross-partition query in this file, and for the same kind of reason: the container
	/// is keyed by the PAIR so that a relationship is one document, which means "everything one
	/// person is part of" cannot be a point read. It runs when somebody opens their friends list.
	/// </summary>
	public async Task<IReadOnlyList<FriendshipDocument>> FriendshipsOfAsync(
		string userId,
		CancellationToken ct = default)
	{
		var query = new QueryDefinition(
			"SELECT VALUE c FROM c WHERE c.userA = @userId OR c.userB = @userId")
			.WithParameter("@userId", userId);

		var friendships = new List<FriendshipDocument>();
		using var iterator = _friendships.GetItemQueryIterator<FriendshipDocument>(query);
		while (iterator.HasMoreResults)
		{
			friendships.AddRange(await iterator.ReadNextAsync(ct));
		}
		return friendships;
	}
}