using System.Diagnostics;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text.Json;
using CorroServer.Models;
using Microsoft.Azure.Cosmos;

namespace CorroServer.Services;

public class CosmosGameRepository : IGameRepository, IMatchContentStore
{
	private readonly CosmosClient _cosmosClient;
	private readonly Container _container;
	private readonly ILogger<CosmosGameRepository> _logger;

	/// <summary>Lobbies and games alike, and beside each table the content of its running match
	/// (<see cref="StoredMatchContent"/>): two shapes of item in one partition. Named here rather than inline so the startup provisioning
	/// and its coverage test read the same constant — a container nobody creates is a feature that
	/// fails only when somebody first tries to write to it.</summary>
	internal const string GamesContainerName = "Games";

	public CosmosGameRepository(CosmosClient cosmosClient, ILogger<CosmosGameRepository> logger)
	{
		_cosmosClient = cosmosClient;
		_logger = logger;

		// Database and unified container configuration
		var database = _cosmosClient.GetDatabase("CorroGame");
		_container = database.GetContainer(GamesContainerName); // Single container for everything
	}

	public async Task<GameDocument?> LoadGameAsync(string gameId)
	{
		try
		{
			_logger.LogInformation("Loading game: {GameId}", gameId);

			// Found by the table's id or by its document's id alike.
			var partitionKeyValue = LobbyInput.TableId(gameId);
			var documentId = LobbyInput.DocumentIdPrefix + partitionKeyValue;

			var sw = Stopwatch.StartNew();
			var response = await _container.ReadItemAsync<GameDocument>(
				id: documentId,
				partitionKey: new PartitionKey(partitionKeyValue)
			);

			_logger.LogInformation("Game loaded successfully: {GameId} in {ElapsedMs}ms, RUs consumed: {RequestCharge}",
				gameId, sw.ElapsedMilliseconds, response.RequestCharge);
			return response.Resource;
		}
		catch (CosmosException ex) when (ex.StatusCode == System.Net.HttpStatusCode.NotFound)
		{
			_logger.LogWarning("Game not found: {GameId}", gameId);
			return null;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error loading game: {GameId}", gameId);
			throw;
		}
	}

	/// <summary>
	/// The one projection behind every <see cref="TableSummary"/> this repository returns. A game
	/// document carries the whole match (and the previous one), the chat and the deck memory; a
	/// lookup that crosses every partition must not pull those through the query just to name a
	/// table, so it selects these fields and nothing else.
	///
	/// Seats are projected field by field because a stored seat also holds its credentials, and
	/// the match gives up only who plays it and with which token. Adding a member to
	/// <see cref="TableSummary"/> means adding it here, which the emulator tests check.
	/// </summary>
	internal const string TableSummaryProjection =
		"{"
		+ "\"gameId\": c.gameId, \"status\": c.status, \"hostId\": c.hostId, "
		+ "\"inviteCode\": c.inviteCode, \"maxPlayers\": c.maxPlayers, \"board\": c.board, "
		+ "\"language\": c.language, \"contentLanguages\": c.contentLanguages, "
		+ "\"packageToken\": c.packageToken, \"gameType\": c.gameType, "
		+ "\"shippedBoardId\": c.shippedBoardId, \"packageBlobKey\": c.packageBlobKey, "
		+ "\"teamCount\": c.teamCount, \"ruleValues\": c.ruleValues, \"createdAt\": c.createdAt, "
		+ "\"players\": ARRAY(SELECT s.id, s.name, s.token, s.seatId, s.isHost, s.isReady, "
		+ "s.teamIndex, s.userId FROM s IN c.players), "
		+ "\"invitations\": c.invitations, \"joinRequests\": c.joinRequests, "
		+ "\"matchRunning\": IS_OBJECT(c.gameState), "
		+ "\"matchSeats\": ARRAY(SELECT m.id, m.token FROM m IN c.gameState.players)"
		+ "}";

	public async Task<TableSummary?> GetByInviteCodeAsync(string inviteCode)
	{
		try
		{
			var query = new QueryDefinition(
				$"SELECT VALUE {TableSummaryProjection} FROM c WHERE c.inviteCode = @inviteCode"
			).WithParameter("@inviteCode", inviteCode);

			var iterator = _container.GetItemQueryIterator<TableSummary>(query);

			while (iterator.HasMoreResults)
			{
				var response = await iterator.ReadNextAsync();
				var table = response.FirstOrDefault();
				if (table != null)
				{
					_logger.LogInformation("Game found by code: {GameId}", table.GameId);
					return table;
				}
			}

			// The code itself is never logged: it is what lets a stranger sit at the table.
			_logger.LogDebug("No game found for an invite code");
			return null;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error searching game by invite code");
			throw;
		}
	}

	public async Task<RejoinSeat?> GetByRejoinCodeAsync(string rejoinCode)
	{
		try
		{
			// The code lives on ONE player inside ONE game: a rare, claim-time query, so a
			// cross-partition JOIN scan is fine (no index/lookup table to keep in sync). The seat
			// comes back by its id, so the code itself never has to travel with the table.
			var query = new QueryDefinition(
				$"SELECT {TableSummaryProjection} AS table, p.id AS playerId "
				+ "FROM c JOIN p IN c.players WHERE p.rejoinCode = @code"
			).WithParameter("@code", rejoinCode);

			var iterator = _container.GetItemQueryIterator<RejoinSeat>(query);
			while (iterator.HasMoreResults)
			{
				var response = await iterator.ReadNextAsync();
				var seat = response.FirstOrDefault();
				if (seat != null)
				{
					return seat;
				}
			}
			return null;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error searching game by rejoin code");
			throw;
		}
	}

	public Task<IReadOnlyList<TableSummary>> GetGamesForUserAsync(
		string userId,
		int maxCount,
		CancellationToken ct = default)
		// The same trade as the rejoin-code lookup above: a scan over the seats, cross-partition.
		// This runs when somebody opens the lobby, not on any hot path, and it keeps ONE source of
		// truth — a per-account index would be a second place for a table to be listed after it
		// stopped existing. EXISTS rather than a JOIN, so an account holding two seats at one
		// table still lists that table once.
		=> ListTablesAsync(
			"EXISTS(SELECT VALUE p FROM p IN c.players WHERE p.userId = @userId)",
			userId, maxCount, "Error listing games for a user", ct);

	public Task<IReadOnlyList<TableSummary>> GetTablesInvitingUserAsync(
		string userId,
		int maxCount,
		CancellationToken ct = default)
		// One query for both directions: a table that asked this player, and a table this
		// player asked to be let into. They are answered by different people but they are
		// found the same way, and two queries would double a cross-partition read for nothing.
		=> ListTablesAsync(
			"EXISTS(SELECT VALUE i FROM i IN c.invitations WHERE i.userId = @userId) "
			+ "OR EXISTS(SELECT VALUE r FROM r IN c.joinRequests WHERE r.userId = @userId)",
			userId, maxCount, "Error listing the tables inviting a user", ct);

	/// <summary>
	/// The tables an account is tied to by <paramref name="filter"/>, most recently active first.
	/// ORDER BY is the point of the query, not decoration: a returning player wants the table they
	/// were last at, and the lobby caps the list.
	/// </summary>
	private async Task<IReadOnlyList<TableSummary>> ListTablesAsync(
		string filter, string userId, int maxCount, string failure, CancellationToken ct)
	{
		try
		{
			var query = new QueryDefinition(
				$"SELECT VALUE {TableSummaryProjection} FROM c WHERE {filter} "
				+ "ORDER BY c.lastUpdated DESC OFFSET 0 LIMIT @limit")
				.WithParameter("@userId", userId)
				.WithParameter("@limit", maxCount);

			var tables = new List<TableSummary>();
			var iterator = _container.GetItemQueryIterator<TableSummary>(query);
			while (iterator.HasMoreResults && tables.Count < maxCount)
			{
				tables.AddRange(await iterator.ReadNextAsync(ct));
			}
			return tables;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "{Failure}", failure);
			throw;
		}
	}

	public async Task<GameDocument> CreateGameAsync(GameDocument game)
	{
		try
		{
			_logger.LogInformation("Creating new game: {GameId}", game.GameId);

			var response = await _container.CreateItemAsync(
				game,
				new PartitionKey(game.GameId)
			);

			_logger.LogInformation("Game created successfully: {GameId}, RUs consumed: {RequestCharge}",
				game.GameId, response.RequestCharge);

			return response.Resource;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error creating game: {GameId}", game.GameId);
			throw;
		}
	}

	public async Task<GameDocument> UpdateGameAsync(GameDocument game)
	{
		try
		{
			_logger.LogInformation("Updating game: {GameId}", game.GameId);

			var updatedGame = game with { LastUpdated = DateTime.UtcNow };

			var sw = Stopwatch.StartNew();
			var response = await _container.UpsertItemAsync(
				updatedGame,
				new PartitionKey(game.GameId)
			);

			_logger.LogInformation("Game updated successfully: {GameId} in {ElapsedMs}ms, RUs consumed: {RequestCharge}",
				game.GameId, sw.ElapsedMilliseconds, response.RequestCharge);

			return response.Resource;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error updating game: {GameId}", game.GameId);
			throw;
		}
	}

	public async Task<bool> DeleteGameAsync(string gameId)
	{
		try
		{
			_logger.LogInformation("Deleting game: {GameId}", gameId);

			await _container.DeleteItemAsync<GameDocument>(
				id: $"game-{gameId}",
				partitionKey: new PartitionKey(gameId)
			);

			_logger.LogInformation("Game deleted successfully: {GameId}", gameId);
			return true;
		}
		catch (CosmosException ex) when (ex.StatusCode == System.Net.HttpStatusCode.NotFound)
		{
			_logger.LogWarning("Game not found for deletion: {GameId}", gameId);
			return false;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error deleting game: {GameId}", gameId);
			throw;
		}
	}

	public async IAsyncEnumerable<string> GetGameIdsLastUpdatedBeforeAsync(
		DateTime cutoffUtc,
		int maxCount,
		[EnumeratorCancellation] CancellationToken ct = default)
	{
		if (maxCount <= 0)
		{
			yield break;
		}

		// DateTime values are stored as sortable ISO-8601 JSON strings. Legacy documents without
		// lastUpdated fall back to createdAt so they cannot evade retention forever.
		var cutoff = cutoffUtc.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
		var query = new QueryDefinition(
			"SELECT VALUE c.gameId FROM c WHERE "
			+ "(IS_DEFINED(c.lastUpdated) AND NOT IS_NULL(c.lastUpdated) AND c.lastUpdated < @cutoff) "
			+ "OR ((NOT IS_DEFINED(c.lastUpdated) OR IS_NULL(c.lastUpdated)) AND c.createdAt < @cutoff)")
			.WithParameter("@cutoff", cutoff);
		var iterator = _container.GetItemQueryIterator<string>(
			query,
			requestOptions: new QueryRequestOptions { MaxItemCount = Math.Min(maxCount, 100) });

		var yielded = 0;
		while (iterator.HasMoreResults && yielded < maxCount)
		{
			var response = await iterator.ReadNextAsync(ct);
			foreach (var gameId in response)
			{
				yield return gameId;
				yielded++;
				if (yielded >= maxCount)
				{
					yield break;
				}
			}
		}
	}

	public async Task<bool> HasPackageReferenceAsync(
		string? packageToken,
		string? packageBlobKey,
		CancellationToken ct = default)
	{
		var conditions = new List<string>();
		if (!string.IsNullOrEmpty(packageToken))
		{
			conditions.Add("c.packageToken = @packageToken");
		}
		if (!string.IsNullOrEmpty(packageBlobKey))
		{
			conditions.Add("c.packageBlobKey = @packageBlobKey");
		}
		if (conditions.Count == 0)
		{
			return false;
		}

		var query = new QueryDefinition(
			$"SELECT TOP 1 VALUE c.id FROM c WHERE {string.Join(" OR ", conditions)}");
		if (!string.IsNullOrEmpty(packageToken))
		{
			query.WithParameter("@packageToken", packageToken);
		}
		if (!string.IsNullOrEmpty(packageBlobKey))
		{
			query.WithParameter("@packageBlobKey", packageBlobKey);
		}

		var iterator = _container.GetItemQueryIterator<string>(query);
		while (iterator.HasMoreResults)
		{
			if ((await iterator.ReadNextAsync(ct)).Count > 0)
			{
				return true;
			}
		}
		return false;
	}

	public async Task<IReadOnlySet<string>> GetReferencedPackageBlobKeysAsync(CancellationToken ct = default)
	{
		var keys = new HashSet<string>(StringComparer.Ordinal);
		var query = new QueryDefinition(
			"SELECT VALUE c.packageBlobKey FROM c "
			+ "WHERE IS_DEFINED(c.packageBlobKey) AND NOT IS_NULL(c.packageBlobKey)");
		var iterator = _container.GetItemQueryIterator<string>(query);
		while (iterator.HasMoreResults)
		{
			foreach (var key in await iterator.ReadNextAsync(ct))
			{
				if (!string.IsNullOrEmpty(key))
				{
					keys.Add(key);
				}
			}
		}
		return keys;
	}

	// ── Match content ─────────────────────────────────────────────────────────
	// A second item in the table's own partition, only ever read and written by its id. Every
	// query above tells a table by a top-level field this item does not have, so none returns it;
	// the emulator tests hold each of them to that.

	/// <summary>The bare id a table's partition is keyed by, whichever way the caller spelled it
	/// (<see cref="LobbyInput.TableId"/>), so one table has one content item.</summary>
	private static string ContentKey(string gameId) => LobbyInput.TableId(gameId);

	public async Task SaveAsync(StoredMatchContent content)
	{
		var gameId = ContentKey(content.GameId);
		try
		{
			var item = content with { Id = StoredMatchContent.IdFor(gameId), GameId = gameId };
			var response = await _container.UpsertItemAsync(item, new PartitionKey(gameId));
			_logger.LogInformation("Match content saved for game {GameId}, RUs consumed: {RequestCharge}",
				gameId, response.RequestCharge);
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error saving the match content of game {GameId}", gameId);
			throw;
		}
	}

	public async Task<StoredMatchContent?> LoadAsync(string gameId)
	{
		gameId = ContentKey(gameId);
		try
		{
			var response = await _container.ReadItemAsync<StoredMatchContent>(
				StoredMatchContent.IdFor(gameId), new PartitionKey(gameId));
			return response.Resource;
		}
		catch (CosmosException ex) when (ex.StatusCode == System.Net.HttpStatusCode.NotFound)
		{
			return null;
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error loading the match content of game {GameId}", gameId);
			throw;
		}
	}

	public async Task DeleteAsync(string gameId)
	{
		gameId = ContentKey(gameId);
		try
		{
			await _container.DeleteItemAsync<StoredMatchContent>(
				StoredMatchContent.IdFor(gameId), new PartitionKey(gameId));
		}
		catch (CosmosException ex) when (ex.StatusCode == System.Net.HttpStatusCode.NotFound)
		{
			// Nothing to remove: a table that never started a match, or one already retired.
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error deleting the match content of game {GameId}", gameId);
			throw;
		}
	}
}
