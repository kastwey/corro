using System.Collections.Concurrent;
using CorroServer.Models;

namespace CorroServer.Services;

/// <summary>
/// In-memory <see cref="IGameRepository"/> used when no CosmosDB connection string is configured — the
/// persistence counterpart to <see cref="Corro.LocalFilePackageBlobStore"/>. Games live only for the
/// lifetime of the process (no durability, no TTL expiry), which is exactly what a clone-and-run or an
/// offline dev session wants: create/join/play works with zero Azure setup. Registered as a singleton so
/// games survive across requests. Production (a real connection string) wires <see cref="CosmosGameRepository"/>.
/// </summary>
public sealed class InMemoryGameRepository : IGameRepository
{
	// Keyed by the bare gameId (no "game-" document prefix), mirroring the Cosmos partition key.
	private readonly ConcurrentDictionary<string, GameDocument> _games = new();

	private static string Key(string gameId) => gameId.StartsWith("game-") ? gameId[5..] : gameId;

	public Task<GameDocument?> LoadGameAsync(string gameId)
		=> Task.FromResult(_games.TryGetValue(Key(gameId), out var doc) ? doc : null);

	// Every lookup below answers with the summary Cosmos would project, never the stored document,
	// so nothing written against this repository can lean on a field production does not read.
	public Task<TableSummary?> GetByInviteCodeAsync(string inviteCode)
		=> Task.FromResult(_games.Values.FirstOrDefault(g => g.InviteCode == inviteCode) is { } game
			? TableSummary.Of(game)
			: null);

	public Task<RejoinSeat?> GetByRejoinCodeAsync(string rejoinCode)
	{
		foreach (var game in _games.Values)
		{
			if (game.Players.FirstOrDefault(p => p.RejoinCode == rejoinCode) is { } player)
			{
				return Task.FromResult<RejoinSeat?>(new RejoinSeat(TableSummary.Of(game), player.Id));
			}
		}
		return Task.FromResult<RejoinSeat?>(null);
	}

	public Task<IReadOnlyList<TableSummary>> GetGamesForUserAsync(
		string userId,
		int maxCount,
		CancellationToken ct = default)
		=> Task.FromResult<IReadOnlyList<TableSummary>>(_games.Values
			.Where(g => g.Players.Any(p => p.UserId == userId))
			.OrderByDescending(g => g.LastUpdated)
			.Take(maxCount)
			.Select(TableSummary.Of)
			.ToList());

	public Task<IReadOnlyList<TableSummary>> GetTablesInvitingUserAsync(
		string userId, int maxCount, CancellationToken ct = default) =>
		Task.FromResult<IReadOnlyList<TableSummary>>(_games.Values
			.Where(g => g.Invitations.Any(i => i.UserId == userId)
				|| g.JoinRequests.Any(r => r.UserId == userId))
			.OrderByDescending(g => g.LastUpdated)
			.Take(maxCount)
			.Select(TableSummary.Of)
			.ToList());

	public async Task<int> ReassignSeatsAsync(string fromUserId, string toUserId, CancellationToken ct = default)
	{
		var moved = 0;
		foreach (var game in _games.Values.Where(g => g.Players.Any(p => p.UserId == fromUserId)).ToList())
		{
			var players = game.Players
				.Select(p => p.UserId == fromUserId ? p with { UserId = toUserId } : p)
				.ToList();
			moved += players.Count(p => p.UserId == toUserId) - game.Players.Count(p => p.UserId == toUserId);
			await UpdateGameAsync(game with { Players = players });
		}
		return moved;
	}

	public Task<GameDocument> CreateGameAsync(GameDocument game)
	{
		_games[Key(game.GameId)] = game;
		return Task.FromResult(game);
	}

	public Task<GameDocument> UpdateGameAsync(GameDocument game)
	{
		var updated = game with { LastUpdated = DateTime.UtcNow };
		_games[Key(game.GameId)] = updated;
		return Task.FromResult(updated);
	}

	public Task<bool> DeleteGameAsync(string gameId)
		=> Task.FromResult(_games.TryRemove(Key(gameId), out _));

	public async IAsyncEnumerable<string> GetGameIdsLastUpdatedBeforeAsync(
		DateTime cutoffUtc,
		int maxCount,
		[System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct = default)
	{
		var candidates = _games.Values
			.Where(game => LastActivity(game) < cutoffUtc)
			.OrderBy(LastActivity)
			.Take(maxCount)
			.Select(game => game.GameId)
			.ToList();

		foreach (var gameId in candidates)
		{
			ct.ThrowIfCancellationRequested();
			yield return gameId;
			await Task.Yield();
		}
	}

	public Task<bool> HasPackageReferenceAsync(
		string? packageToken,
		string? packageBlobKey,
		CancellationToken ct = default)
	{
		ct.ThrowIfCancellationRequested();
		return Task.FromResult(_games.Values.Any(game =>
			(!string.IsNullOrEmpty(packageToken) && game.PackageToken == packageToken)
			|| (!string.IsNullOrEmpty(packageBlobKey) && game.PackageBlobKey == packageBlobKey)));
	}

	public Task<IReadOnlySet<string>> GetReferencedPackageBlobKeysAsync(CancellationToken ct = default)
	{
		ct.ThrowIfCancellationRequested();
		IReadOnlySet<string> keys = _games.Values
			.Select(game => game.PackageBlobKey)
			.Where(key => !string.IsNullOrEmpty(key))
			.Cast<string>()
			.ToHashSet(StringComparer.Ordinal);
		return Task.FromResult(keys);
	}

	private static DateTime LastActivity(GameDocument game)
		=> game.LastUpdated == default ? game.CreatedAt : game.LastUpdated;
}
