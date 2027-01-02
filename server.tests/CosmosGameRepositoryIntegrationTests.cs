using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Rules;

namespace CorroServer.Tests;

/// <summary>
/// Integration tests for <see cref="CosmosGameRepository"/> against the local Cosmos emulator (the
/// same persistence the server uses, exercised locally) — the create→load→delete round-trip a game
/// relies on to survive a restart. Gated by <see cref="CosmosFactAttribute"/>, so they run when
/// the emulator is up, which CI requires.
/// </summary>
public class CosmosGameRepositoryIntegrationTests
{
	private static Task<CosmosGameRepository> NewRepositoryAsync() => Emulators.NewCosmosRepositoryAsync();

	private static GameDocument NewGame(
		string gameId,
		DateTime? lastUpdated = null,
		string? packageBlobKey = null) => new()
	{
		Id = $"game-{gameId}",
		GameId = gameId,
		Status = GameStatus.WaitingForPlayers,
		HostId = "host-1",
		InviteCode = "INV123",
		LastUpdated = lastUpdated ?? DateTime.UtcNow,
		PackageToken = packageBlobKey,
		PackageBlobKey = packageBlobKey,
		MaxPlayers = 4,
				Board = "galactic-empire",
		Settings = new GameSettings(),
		Players = new List<LobbyPlayer>
		{
			new() { Id = "host-1", Name = "Alice", Token = "disc", IsHost = true, IsReady = true, PlayerSecretId = "secret-1" }
		}
	};

	[CosmosFact]
	public async Task Create_then_Load_round_trips_the_game_then_Delete_removes_it()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Guid.NewGuid().ToString("N")[..8];

		await repo.CreateGameAsync(NewGame(gameId));

		var loaded = await repo.LoadGameAsync(gameId); // reads back from the emulator
		Assert.NotNull(loaded);
		Assert.Equal($"game-{gameId}", loaded!.Id);
				Assert.Equal("galactic-empire", loaded.Board);
		Assert.Equal(GameStatus.WaitingForPlayers, loaded.Status);
		Assert.Single(loaded.Players);
		Assert.Equal("Alice", loaded.Players[0].Name);

		Assert.True(await repo.DeleteGameAsync(gameId));
		Assert.Null(await repo.LoadGameAsync(gameId)); // gone (NotFound -> null)
	}

	[CosmosFact]
	public async Task A_chess_match_against_a_bot_comes_back_as_it_was_left()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Guid.NewGuid().ToString("N")[..8];
		var chess = ChessRulebook.CreateInitialState("ana", "bot");
		foreach (var move in new[] { "e2e4", "d7d5", "e4d5", "d8d5" })
		{
			ChessRulebook.Play(chess, ChessMove.Parse(move)!.Value);
		}
		ChessRulebook.OfferDraw(chess, "ana");

		await repo.CreateGameAsync(NewGame(gameId) with
		{
			Status = GameStatus.Active,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "ana", Name = "Ana", Token = "one", PlayerSecretId = "secret-1" },
				new() { Id = "bot", Name = "Marvin", Token = "two", PlayerSecretId = "", IsBot = true, BotElo = 1730 },
			},
			GameState = new GameState
			{
				GameType = "chess",
				CurrentTurn = "ana",
				Chess = chess,
				Players = new List<Player>
				{
					TestFixtures.NewPlayer("ana"), TestFixtures.NewPlayer("bot") with { IsBot = true, BotElo = 1730 },
				},
			},
		});
		try
		{
			var loaded = (await repo.LoadGameAsync(gameId))!;

			Assert.Equivalent(chess, loaded.GameState!.Chess, strict: true);
			Assert.Equal("ana", loaded.GameState.CurrentTurn);
			Assert.Equal(1730, loaded.Players[1].BotElo);
			Assert.Equal(1730, loaded.GameState.Players[1].BotElo);
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	[CosmosFact]
	public async Task Load_returns_null_for_a_missing_game()
		=> Assert.Null(await (await NewRepositoryAsync()).LoadGameAsync("itest-does-not-exist-" + Guid.NewGuid().ToString("N")[..8]));

	[CosmosFact]
	public async Task Retention_queries_find_old_games_and_package_references()
	{
		var repo = await NewRepositoryAsync();
		var prefix = "itest-ret-" + Guid.NewGuid().ToString("N")[..8];
		var oldId = prefix + "-old";
		var freshId = prefix + "-fresh";
		var cutoff = new DateTime(2026, 6, 21, 0, 0, 0, DateTimeKind.Utc);
		var oldBlob = prefix + "-blob-old";
		var freshBlob = prefix + "-blob-fresh";

		try
		{
			await repo.CreateGameAsync(NewGame(oldId, cutoff.AddDays(-1), oldBlob));
			await repo.CreateGameAsync(NewGame(freshId, cutoff, freshBlob));

			var candidates = new List<string>();
			await foreach (var gameId in repo.GetGameIdsLastUpdatedBeforeAsync(cutoff, maxCount: 100))
			{
				if (gameId.StartsWith(prefix, StringComparison.Ordinal))
				{
					candidates.Add(gameId);
				}
			}

			Assert.Equal(new[] { oldId }, candidates);
			Assert.True(await repo.HasPackageReferenceAsync(packageToken: null, oldBlob));
			var references = await repo.GetReferencedPackageBlobKeysAsync();
			Assert.Contains(oldBlob, references);
			Assert.Contains(freshBlob, references);
		}
		finally
		{
			await repo.DeleteGameAsync(oldId);
			await repo.DeleteGameAsync(freshId);
		}
	}

	// ── the lobby's lookups: projected, never whole documents ────────────────
	//
	// Each one runs against the emulator with a table that carries a heavy match, chat and deck
	// memory, and must answer exactly what the in-memory repository answers for the same table
	// (TableSummaryTests.AssertSummarises), so a field left out of the projection fails here.

	private static string Unique() => Guid.NewGuid().ToString("N")[..8].ToUpperInvariant();

	[CosmosFact]
	public async Task An_invite_code_finds_the_summary_of_its_table()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var invite = "I" + Unique();
		var stored = await repo.CreateGameAsync(TableSummaryTests.HeavyTable(gameId, inviteCode: invite));
		try
		{
			TableSummaryTests.AssertSummarises(stored, await repo.GetByInviteCodeAsync(invite));
			Assert.Null(await repo.GetByInviteCodeAsync("NOPE" + Unique()));
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	[CosmosFact]
	public async Task A_waiting_table_summarises_with_no_match_seats()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var invite = "I" + Unique();
		var stored = await repo.CreateGameAsync(TableSummaryTests.HeavyTable(gameId, inviteCode: invite) with
		{
			Status = GameStatus.WaitingForPlayers,
			GameState = null,
			LastMatch = null,
			RuleValues = null,
			TeamCount = null,
			Invitations = new(),
			JoinRequests = new(),
		});
		try
		{
			var found = await repo.GetByInviteCodeAsync(invite);

			TableSummaryTests.AssertSummarises(stored, found);
			Assert.False(found!.MatchRunning);
			Assert.Empty(found.MatchSeats);
			Assert.True(found.HasRoom);
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	[CosmosFact]
	public async Task A_rejoin_code_finds_its_table_and_names_the_seat_it_opens()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var hostCode = "H" + Unique();
		var guestCode = "G" + Unique();
		var stored = await repo.CreateGameAsync(TableSummaryTests.HeavyTable(
			gameId, inviteCode: "I" + Unique(), hostRejoinCode: hostCode, guestRejoinCode: guestCode));
		try
		{
			var host = await repo.GetByRejoinCodeAsync(hostCode);
			var guest = await repo.GetByRejoinCodeAsync(guestCode);

			TableSummaryTests.AssertSummarises(stored, host?.Table);
			Assert.Equal("host", host!.PlayerId);
			TableSummaryTests.AssertSummarises(stored, guest?.Table);
			Assert.Equal("p2", guest!.PlayerId);
			Assert.Null(await repo.GetByRejoinCodeAsync("NOPE" + Unique()));
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	[CosmosFact]
	public async Task An_account_lists_the_tables_it_sits_at_latest_first_and_capped()
	{
		var repo = await NewRepositoryAsync();
		var user = "user-" + Unique();
		var oldId = "itest-old-" + Unique();
		var newId = "itest-new-" + Unique();
		var otherId = "itest-other-" + Unique();
		var day = new DateTime(2026, 5, 2, 10, 0, 0, DateTimeKind.Utc);
		try
		{
			var older = await repo.CreateGameAsync(TableSummaryTests.HeavyTable(oldId, hostUserId: user, lastUpdated: day));
			var newer = await repo.CreateGameAsync(TableSummaryTests.HeavyTable(newId, hostUserId: user, lastUpdated: day.AddDays(1)));
			await repo.CreateGameAsync(TableSummaryTests.HeavyTable(otherId, hostUserId: "user-" + Unique(), lastUpdated: day.AddDays(2)));

			var all = await repo.GetGamesForUserAsync(user, 10);
			var capped = await repo.GetGamesForUserAsync(user, 1);

			Assert.Equal(new[] { newId, oldId }, all.Select(table => table.GameId));
			TableSummaryTests.AssertSummarises(newer, all[0]);
			TableSummaryTests.AssertSummarises(older, all[1]);
			Assert.Equal(newId, Assert.Single(capped).GameId);
			Assert.Empty(await repo.GetGamesForUserAsync("user-" + Unique(), 10));
		}
		finally
		{
			await repo.DeleteGameAsync(oldId);
			await repo.DeleteGameAsync(newId);
			await repo.DeleteGameAsync(otherId);
		}
	}

	[CosmosFact]
	public async Task An_account_holding_two_seats_at_a_table_lists_it_once()
	{
		var repo = await NewRepositoryAsync();
		var user = "user-" + Unique();
		var gameId = "itest-" + Unique();
		var table = TableSummaryTests.HeavyTable(gameId, hostUserId: user);
		await repo.CreateGameAsync(table with
		{
			Players = table.Players.Select(player => player with { UserId = user }).ToList(),
		});
		try
		{
			Assert.Equal(gameId, Assert.Single(await repo.GetGamesForUserAsync(user, 10)).GameId);
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	[CosmosFact]
	public async Task A_table_is_found_by_whom_it_invited_and_by_who_asked_to_join()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var invited = "user-" + Unique();
		var asking = "user-" + Unique();
		var seated = "user-" + Unique();
		var table = TableSummaryTests.HeavyTable(gameId, hostUserId: seated);
		var stored = await repo.CreateGameAsync(table with
		{
			Invitations = table.Invitations.Select(invitation => invitation with { UserId = invited }).ToList(),
			JoinRequests = table.JoinRequests.Select(request => request with { UserId = asking }).ToList(),
		});
		try
		{
			TableSummaryTests.AssertSummarises(stored, Assert.Single(await repo.GetTablesInvitingUserAsync(invited, 10)));
			TableSummaryTests.AssertSummarises(stored, Assert.Single(await repo.GetTablesInvitingUserAsync(asking, 10)));
			// Sitting at a table is not being asked to it.
			Assert.Empty(await repo.GetTablesInvitingUserAsync(seated, 10));
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	/// <summary>
	/// What actually crosses the wire from Cosmos, measured on the raw response rather than on the
	/// type it is read into: a table weighing hundreds of kilobytes answers a lookup in a few.
	/// </summary>
	[CosmosFact]
	public async Task A_lookup_of_a_heavy_table_brings_back_a_small_payload()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var stored = await repo.CreateGameAsync(TableSummaryTests.HeavyTable(gameId, inviteCode: "I" + Unique()));
		try
		{
			using var client = Emulators.NewCosmosClient();
			var container = client.GetContainer("CorroGame", CosmosGameRepository.GamesContainerName);
			var query = new Microsoft.Azure.Cosmos.QueryDefinition(
				$"SELECT VALUE {CosmosGameRepository.TableSummaryProjection} FROM c WHERE c.inviteCode = @code")
				.WithParameter("@code", stored.InviteCode);

			long bytes = 0;
			using var iterator = container.GetItemQueryStreamIterator(query);
			while (iterator.HasMoreResults)
			{
				using var response = await iterator.ReadNextAsync();
				response.EnsureSuccessStatusCode();
				bytes += response.Content.Length;
			}

			Assert.True(TableSummaryTests.Json(stored).Length > TableSummaryTests.HeavyPayloadBytes);
			Assert.InRange(bytes, 1, TableSummaryTests.SummaryBudgetBytes);
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	[CosmosFact]
	public async Task Moving_an_accounts_seats_rewrites_whole_tables_and_loses_nothing()
	{
		var repo = await NewRepositoryAsync();
		var from = "user-" + Unique();
		var to = "user-" + Unique();
		var gameId = "itest-" + Unique();
		await repo.CreateGameAsync(TableSummaryTests.HeavyTable(gameId, hostUserId: from));
		try
		{
			Assert.Equal(1, await TestFixtures.TablesOver(repo).ReassignSeatsAsync(from, to));

			var stored = (await repo.LoadGameAsync(gameId))!;
			Assert.Equal(to, stored.Players[0].UserId);
			Assert.Equal("secret-ana", stored.Players[0].PlayerSecretId);
			Assert.NotNull(stored.GameState);
			Assert.NotNull(stored.LastMatch);
			Assert.Equal(200, stored.ChatMessages.Count);
			Assert.Empty(await repo.GetGamesForUserAsync(from, 10));
			Assert.Equal(gameId, Assert.Single(await repo.GetGamesForUserAsync(to, 10)).GameId);
		}
		finally
		{
			await repo.DeleteGameAsync(gameId);
		}
	}

	// ── match content: a second item in a table's partition ──────────────────
	//
	// The content of a running match is stored beside its table, in the same container. Every
	// lookup above crosses partitions and so meets it; none may return it, count it or trip on it.

	private static async Task<StoredMatchContent> RealContentAsync(string gameId)
	{
		// The biggest catalogue there is, as a real match of it stores it.
		var state = (await MatchContentTests.StartAsync("four-colours")).GameState!;
		return StoredMatchContent.Of(gameId, state)!;
	}

	[CosmosFact]
	public async Task A_content_item_is_one_item_however_its_table_s_id_is_spelled()
	{
		// The document's id is "game-" + the table's, and both spellings name the table everywhere
		// else. Content kept under the prefixed one was a second item in a partition of its own.
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var prefixed = "game-" + gameId;
		var content = await RealContentAsync(prefixed);
		Assert.Equal(prefixed, content.GameId);
		try
		{
			await repo.SaveAsync(content);

			var bare = (await repo.LoadAsync(gameId))!;
			Assert.Equal(gameId, bare.GameId);
			Assert.Equal("content-" + gameId, bare.Id);
			Assert.Equal(content.ContentId, bare.ContentId);
			Assert.Equal(SerialisingJson(bare), SerialisingJson((await repo.LoadAsync(prefixed))!));

			// The bare spelling replaces that very item, and the prefixed one removes it.
			await repo.SaveAsync(bare with { ContentId = "the-next-match" });
			Assert.Equal("the-next-match", (await repo.LoadAsync(prefixed))!.ContentId);

			await repo.DeleteAsync(prefixed);
			Assert.Null(await repo.LoadAsync(gameId));
			Assert.Null(await repo.LoadAsync(prefixed));
		}
		finally
		{
			await repo.DeleteAsync(gameId);
		}
	}

	[CosmosFact]
	public async Task A_content_item_is_written_read_replaced_and_removed_by_its_table_s_id()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var content = await RealContentAsync(gameId);
		try
		{
			Assert.Null(await repo.LoadAsync(gameId));

			await repo.SaveAsync(content);
			var read = (await repo.LoadAsync(gameId))!;

			Assert.Equal(SerialisingJson(content), SerialisingJson(read));
			Assert.Equal(content.ContentId, read.ContentId);
			Assert.NotEmpty(read.Public.SheddingDeck!);
			// It is not the table: the table's own lookup by id does not see it.
			Assert.Null(await repo.LoadGameAsync(gameId));

			await repo.SaveAsync(content with { ContentId = "the-next-match" });
			Assert.Equal("the-next-match", (await repo.LoadAsync(gameId))!.ContentId);

			await repo.DeleteAsync(gameId);
			Assert.Null(await repo.LoadAsync(gameId));
			await repo.DeleteAsync(gameId); // removing one that is not there is not an error
		}
		finally
		{
			await repo.DeleteAsync(gameId);
		}
	}

	private static string SerialisingJson<T>(T value) => Doubles.SerialisingStore.Json(value);

	[CosmosFact]
	public async Task No_lookup_sees_a_content_item_beside_its_table_or_left_without_one()
	{
		var repo = await NewRepositoryAsync();
		var gameId = "itest-" + Unique();
		var invite = "I" + Unique();
		var host = "user-" + Unique();
		var invited = "user-" + Unique();
		var asking = "user-" + Unique();
		var hostCode = "R" + Unique();
		var lastUpdated = new DateTime(2026, 5, 2, 10, 0, 0, DateTimeKind.Utc);
		var table = TableSummaryTests.HeavyTable(gameId, invite, host, hostCode, "G" + Unique(), lastUpdated);
		table = table with
		{
			Invitations = table.Invitations.Select(invitation => invitation with { UserId = invited }).ToList(),
			JoinRequests = table.JoinRequests.Select(request => request with { UserId = asking }).ToList(),
		};

		async Task<List<string>> RetentionCandidatesAsync()
		{
			var found = new List<string>();
			await foreach (var candidate in repo.GetGameIdsLastUpdatedBeforeAsync(DateTime.UtcNow.AddYears(50), maxCount: 100_000))
			{
				if (candidate == gameId)
				{
					found.Add(candidate);
				}
			}
			return found;
		}

		try
		{
			var stored = await repo.CreateGameAsync(table);
			await repo.SaveAsync(await RealContentAsync(gameId));

			// Beside its table: every lookup answers with the table, once, exactly as without it.
			TableSummaryTests.AssertSummarises(stored, await repo.GetByInviteCodeAsync(invite));
			var seat = await repo.GetByRejoinCodeAsync(hostCode);
			TableSummaryTests.AssertSummarises(stored, seat!.Table);
			TableSummaryTests.AssertSummarises(stored, Assert.Single(await repo.GetGamesForUserAsync(host, 10)));
			TableSummaryTests.AssertSummarises(stored, Assert.Single(await repo.GetTablesInvitingUserAsync(invited, 10)));
			TableSummaryTests.AssertSummarises(stored, Assert.Single(await repo.GetTablesInvitingUserAsync(asking, 10)));
			Assert.Equal(new[] { gameId }, await RetentionCandidatesAsync());
			Assert.True(await repo.HasPackageReferenceAsync(table.PackageToken, packageBlobKey: null));
			Assert.True(await repo.HasPackageReferenceAsync(packageToken: null, table.PackageBlobKey));
			Assert.Contains(table.PackageBlobKey!, await repo.GetReferencedPackageBlobKeysAsync());

			// Left without one (which the deletion order exists to prevent): still nobody's table.
			Assert.True(await repo.DeleteGameAsync(gameId));
			Assert.NotNull(await repo.LoadAsync(gameId));

			Assert.Null(await repo.GetByInviteCodeAsync(invite));
			Assert.Null(await repo.GetByRejoinCodeAsync(hostCode));
			Assert.Empty(await repo.GetGamesForUserAsync(host, 10));
			Assert.Empty(await repo.GetTablesInvitingUserAsync(invited, 10));
			Assert.Empty(await repo.GetTablesInvitingUserAsync(asking, 10));
			Assert.Empty(await RetentionCandidatesAsync());
			Assert.False(await repo.HasPackageReferenceAsync(table.PackageToken, packageBlobKey: null));
			Assert.False(await repo.HasPackageReferenceAsync(packageToken: null, table.PackageBlobKey));
			Assert.DoesNotContain(table.PackageBlobKey!, await repo.GetReferencedPackageBlobKeysAsync());
			Assert.Equal(0, await TestFixtures.TablesOver(repo).ReassignSeatsAsync(host, "user-" + Unique()));
		}
		finally
		{
			await repo.DeleteAsync(gameId);
			await repo.DeleteGameAsync(gameId);
		}
	}
}
