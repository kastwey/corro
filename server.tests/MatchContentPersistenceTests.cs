using System.Text.Json;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Tests.Doubles;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace CorroServer.Tests;

/// <summary>
/// What the hub and the registry write to the store for a match, and what they make of it when
/// the server has to pick that match up again: the content once, before anything else; the state
/// alone on every write after that, whichever part of the server makes the write; both put back
/// together after a restart, or an honest refusal when they cannot be.
///
/// The store here serialises everything it is given, as Cosmos does (<see cref="SerialisingStore"/>),
/// and a restart drops everything the process held (<see cref="StoredTable.RestartAsync"/>). The
/// same scenario runs against the Cosmos emulator at the end of this file.
/// </summary>
public class MatchContentPersistenceTests
{
	private static readonly List<string> ContentKeys = MatchContentSplit.PublicContent
		.Concat(MatchContentSplit.ServerOnly)
		.Select(name => char.ToLowerInvariant(name[0]) + name[1..])
		.ToList();

	private static string Json<T>(T value) => SerialisingStore.Json(value);

	private static IEnumerable<string> Errors(StoredTable table)
		=> table.Log.Sent.Where(sent => sent.Method == "Error").Select(sent => sent.Payload as string ?? "?");

	/// <summary>
	/// The content a written document carries in its running match or its last one. An EMPTY
	/// list or map under a content key is not content: a document that was read from the store
	/// and written back (a chat line, a seat change) has its state's collections as the empty
	/// ones a state is born with, and writes those five keys out as <c>[]</c> and <c>{}</c>.
	/// </summary>
	private static List<string> ContentIn(string documentJson)
	{
		static bool Empty(JsonElement value) => value.ValueKind switch
		{
			JsonValueKind.Array => value.GetArrayLength() == 0,
			JsonValueKind.Object => !value.EnumerateObject().Any(),
			_ => false,
		};

		var document = JsonDocument.Parse(documentJson).RootElement;
		return new[] { "gameState", "lastMatch" }
			.Where(member => document.TryGetProperty(member, out var state) && state.ValueKind == JsonValueKind.Object)
			.SelectMany(member => document.GetProperty(member).EnumerateObject()
				.Where(key => ContentKeys.Contains(key.Name) && !Empty(key.Value))
				.Select(key => $"{member}.{key.Name}"))
			.ToList();
	}

	private static void AssertNoDocumentWriteCarriesContent(SerialisingStore store)
	{
		Assert.All(store.DocumentWrites, json =>
		{
			Assert.Empty(ContentIn(json));
			Assert.DoesNotContain("\"svg\"", json);
		});
	}

	/// <summary>Bring a started match a few moves in, by whatever its family needs for that.</summary>
	private static async Task PlayAFewMovesAsync(StoredTable table)
	{
		var state = table.Live();
		switch (state.GameType)
		{
			case "forbidden":
				await table.SendAsync(new ForbiddenStartCommand { PlayerId = state.Forbidden!.Turn.ClueGiverId });
				break;
			case "categories":
				await table.SendAsync(new CategoriesStartRoundCommand
				{
					PlayerId = state.Categories!.Round.JudgeId,
					RoundNumber = state.Categories.Round.RoundNumber,
				});
				break;
			default:
				// Few enough that no family can have finished its match, however the cards fell:
				// a finished match is retired, and there would be nothing left to restart.
				Assert.True(await table.PlayAsync(6) >= 4, $"too few moves could be played of a {state.GameType} match");
				break;
		}
		Assert.Empty(Errors(table));
		Assert.True(table.Registry.HasService(table.GameId), "the match ended before the restart");
	}

	// ── What is written ──────────────────────────────────────────────────────

	[Fact]
	public async Task The_content_is_stored_before_the_document_says_a_match_is_running()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("galactic-empire", store);

		await table.StartAsync();
		await table.FlushAsync();

		Assert.Empty(Errors(table));
		Assert.Equal(new[] { "document:create", "content:save" }, store.Operations.Take(2));
		var content = Assert.Single(store.ContentWrites);
		Assert.Equal(table.Live().ContentId, JsonDocument.Parse(content).RootElement.GetProperty("contentId").GetString());
		var started = JsonDocument.Parse(store.DocumentWrites[1]).RootElement;
		Assert.Equal("active", started.GetProperty("status").GetString());
		Assert.Equal(table.Live().ContentId, started.GetProperty("gameState").GetProperty("contentId").GetString());
		AssertNoDocumentWriteCarriesContent(store);
	}

	[Fact]
	public async Task A_whole_match_writes_its_content_once_and_no_document_ever_carries_it_again()
	{
		// Every way this server writes a table's document, during one match: the start, a write
		// per move, a chat line, the voice switch, a re-entry code minted on a seat's first
		// return, a change made under the table's lock, an account's seats handed to another
		// account, the flush a shutdown makes, and the end of the match.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("galactic-empire", store);
		await table.StartAsync();
		var guest = table.Seats[1];

		// The writer of a match's state is latest-wins: moves made faster than the store answers
		// share a write. Waiting for it after each move makes every one of them a write of its own.
		for (var move = 0; move < 12; move++)
		{
			Assert.Equal(1, await table.PlayAsync(1));
			await table.FlushAsync();
		}
		await table.As(guest).SendChatMessage(new GameHub.SendChatRequest
		{
			GameId = table.GameId, PlayerId = guest, PlayerSecretId = guest + "-secret", Text = "good luck",
		});
		Assert.NotNull(await table.Registry.SetVoiceChatEnabledAsync(table.GameId, true));
		await table.RejoinAsync(guest); // mints the seat's re-entry code
		Assert.NotNull(await table.Registry.MutateDocumentAsync(table.GameId, document => document with
		{
			Players = document.Players.Select(player => player.Id == guest ? player with { UserId = "account-1" } : player).ToList(),
		}));
		Assert.Equal(1, await table.Registry.ReassignSeatsAsync("account-1", "account-2")); // an account merge
		Assert.True(await table.PlayAsync(6) > 0);
		await table.FlushAsync();

		Assert.Empty(Errors(table));
		Assert.Single(store.ContentWrites);
		// The table, its start, the twelve moves, the five changes after them and the last moves.
		Assert.True(store.DocumentWrites.Count >= 20, $"only {store.DocumentWrites.Count} document writes were made");
		AssertNoDocumentWriteCarriesContent(store);
		// The writes really are the ones named above, and the last of them holds all of it.
		var stored = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal("good luck", Assert.Single(stored.ChatMessages).Text);
		Assert.True(stored.VoiceChatEnabled);
		Assert.False(string.IsNullOrEmpty(stored.Players.Single(player => player.Id == guest).RejoinCode));
		Assert.Equal("account-2", stored.Players.Single(player => player.Id == guest).UserId);
		Assert.Equal(Json(table.Live()), Json(await table.Registry.RestoreStoredMatchAsync(stored)));

		// …and the end of the match: the guest leaves mid-game, which forfeits it.
		await table.As(guest).LeaveTable();

		Assert.Empty(Errors(table));
		Assert.False(table.Registry.HasService(table.GameId));
		Assert.Single(store.ContentWrites);
		AssertNoDocumentWriteCarriesContent(store);
		var retired = (await store.LoadGameAsync(table.GameId))!;
		Assert.Null(retired.GameState);
		Assert.True(retired.LastMatch!.IsGameOver);
	}

	[Fact]
	public async Task A_match_whose_content_cannot_be_stored_does_not_start()
	{
		var store = new SerialisingStore { FailContentSave = true };
		using var table = await StoredTable.CreateAsync("four-colours", store);

		await table.StartAsync();

		Assert.Equal(new[] { "GAME_START_ERROR" }, Errors(table));
		Assert.False(table.Registry.HasService(table.GameId));
		Assert.DoesNotContain(table.Log.Sent, sent => sent.Method is "GameStarted" or "MatchContent" or "GameStateChanged");
		var stored = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.WaitingForPlayers, stored.Status);
		Assert.Null(stored.GameState);
	}

	// ── Restart ──────────────────────────────────────────────────────────────

	/// <summary>
	/// The server goes down mid-match and comes back with nothing but the store. Every seat
	/// returns; the match must be the one that was being played, content and secrets included,
	/// and it must go on from there.
	/// </summary>
	private static async Task A_match_survives_a_restart_Async<TStore>(string board, TStore store)
		where TStore : IGameRepository, IMatchContentStore
	{
		using var table = await StoredTable.CreateAsync(board, store);
		try
		{
			await table.StartAsync();
			await PlayAFewMovesAsync(table);
			await table.FlushAsync();
			var before = Json(table.Live());
			var contentBefore = Json(MatchContentSplit.Of(table.Live()));
			var contentId = table.Live().ContentId;

			await table.RestartAsync();

			Assert.False(table.Registry.HasService(table.GameId));
			// What the store gives back, put together, is the state the match was being played on:
			// the board and the catalogues, the decks no client ever sees, every hand and cursor.
			var stored = (await store.LoadGameAsync(table.GameId))!;
			Assert.Empty(ContentIn(Json(stored)));
			var restored = await table.Registry.RestoreStoredMatchAsync(stored);
			Assert.Equal(before, Json(restored));

			foreach (var seat in table.Seats)
			{
				await table.RejoinAsync(seat);
			}

			Assert.Empty(Errors(table));
			Assert.True(table.Registry.HasService(table.GameId));
			// Each returning seat is sent a state without the content, and is given the content of
			// this very match when it asks.
			var sent = table.Log.Payloads<GameState>("GameStateChanged").ToList();
			Assert.True(sent.Count >= table.Seats.Count);
			Assert.All(sent, state =>
			{
				Assert.Equal(contentId, state.ContentId);
				Assert.Null(state.Tokens);
			});
			var told = await table.As(table.HostId).GetMatchContent();
			Assert.Equal(contentId, told!.ContentId);
			Assert.Equal(contentBefore, Json(told.Content));

			// And it goes on: the next move is played, and is written without the content, which
			// the restart did not write again.
			var writesBefore = (await store.LoadGameAsync(table.GameId))!.LastUpdated;
			await PlayOnAsync(table);
			await table.FlushAsync();

			Assert.Empty(Errors(table));
			var after = (await store.LoadGameAsync(table.GameId))!;
			Assert.True(after.LastUpdated > writesBefore, "the move played after the restart was not stored");
			Assert.Empty(ContentIn(Json(after)));
			Assert.Equal(contentId, (await store.LoadAsync(table.GameId))!.ContentId);
		}
		finally
		{
			await table.Registry.DeleteGameAsync(table.GameId);
		}
	}

	/// <summary>The move after the restart.</summary>
	private static async Task PlayOnAsync(StoredTable table)
	{
		var state = table.Live();
		switch (state.GameType)
		{
			case "forbidden":
				await table.SendAsync(new ForbiddenCorrectCommand
				{
					PlayerId = state.Forbidden!.Turn.ClueGiverId,
					CardSequence = state.Forbidden.Turn.CardSequence,
				});
				break;
			case "categories":
				await table.SendAsync(new CategoriesFinishWritingCommand
				{
					PlayerId = state.Players.First(player => player.Id != state.Categories!.Round.JudgeId).Id,
					RoundNumber = state.Categories!.Round.RoundNumber,
				});
				break;
			default:
				Assert.Equal(1, await table.PlayAsync(1));
				break;
		}
	}

	[Theory]
	[InlineData("galactic-empire")]    // property: squares in the content, package cards no client sees
	[InlineData("four-colours")]       // shedding: hands, piles, the biggest catalogue
	[InlineData("great-route")]        // journey: teams of hands
	[InlineData("galactic-workshop")]  // assembly
	[InlineData("grand-tapas-feast")]  // draft
	[InlineData("snakes-and-ladders")] // track: a board and nothing hidden
	[InlineData("forbidden-words")]    // forbidden: a word deck no client sees
	[InlineData("letter-rush")]        // categories: a deck of prompts no client sees
	public Task A_match_survives_a_restart(string board)
		=> A_match_survives_a_restart_Async(board, new SerialisingStore());

	[Theory]
	[InlineData("wheel-of-wits")]  // trivia: every answer is in a deck no client sees
	[InlineData("classic-chess")]
	[InlineData("classic-pachisi")] // race
	[InlineData("the-mine")]        // exploding
	public async Task A_match_that_has_only_just_started_survives_a_restart(string board)
	{
		// Families whose first move needs a die, an engine or a timed window: the restart is
		// taken straight after the start, which is also the state with the whole deck still ahead.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync(board, store);
		await table.StartAsync();
		await table.FlushAsync();
		var before = Json(table.Live());

		await table.RestartAsync();
		var restored = await table.Registry.RestoreStoredMatchAsync((await store.LoadGameAsync(table.GameId))!);
		await table.RejoinAsync(table.HostId);

		Assert.Empty(Errors(table));
		Assert.Equal(before, Json(restored));
		Assert.True(table.Registry.HasService(table.GameId));
		Assert.Single(store.ContentWrites);
		AssertNoDocumentWriteCarriesContent(store);
	}

	[Fact]
	public async Task The_decks_no_client_sees_come_back_with_the_match()
	{
		// Vacuous otherwise: each of these is the whole reason its family can deal the next card.
		foreach (var (board, deck) in new (string, Func<GameState, object?>)[]
		{
			("galactic-empire", state => state.PackageCards),
			("wheel-of-wits", state => state.TriviaDeck),
			("forbidden-words", state => state.ForbiddenDeck),
			("letter-rush", state => state.CategoryDeck),
		})
		{
			var store = new SerialisingStore();
			using var table = await StoredTable.CreateAsync(board, store);
			await table.StartAsync();
			await table.FlushAsync();
			var before = Json(deck(table.Live()));
			Assert.True(before.Length > 100, $"{board} has no deck to lose");
			Assert.DoesNotContain(before, store.DocumentWrites);

			await table.RestartAsync();
			await table.RejoinAsync(table.HostId);

			Assert.Equal(before, Json(deck(table.Live())));
		}
	}

	[Fact]
	public async Task A_restored_forbidden_match_deals_the_card_that_was_next()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("forbidden-words", store);
		await table.StartAsync();
		var giver = table.Live().Forbidden!.Turn.ClueGiverId;
		await table.SendAsync(new ForbiddenStartCommand { PlayerId = giver });
		var live = table.Live();
		var next = live.ForbiddenDeck![live.Forbidden!.CardCursor];
		Assert.NotEqual(next.Id, live.Forbidden.Turn.CardId);

		await table.RestartAsync();
		foreach (var seat in table.Seats)
		{
			await table.RejoinAsync(seat);
		}
		await table.SendAsync(new ForbiddenCorrectCommand
		{
			PlayerId = giver,
			CardSequence = table.Live().Forbidden!.Turn.CardSequence,
		});

		Assert.Empty(Errors(table));
		Assert.Equal(next.Id, table.Live().Forbidden!.Turn.CardId);
		Assert.Equal(next.Target, table.Live().Forbidden!.Turn.Target);
	}

	[Fact]
	public async Task House_rules_the_host_chose_survive_a_restart()
	{
		// The rules in effect are content: they are what the host chose for THIS match, which the
		// re-staged package, knowing only its defaults, could never give back.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store,
			ruleValues: new() { ["sheddingTargetScore"] = JsonSerializer.SerializeToElement(250) });
		await table.StartAsync();
		Assert.Equal(250, table.Live().SheddingRules!.TargetScore);
		await table.PlayAsync(4);

		await table.RestartAsync();
		await table.RejoinAsync(table.HostId);

		Assert.Empty(Errors(table));
		Assert.Equal(250, table.Live().SheddingRules!.TargetScore);
		Assert.Equal(250, (await table.As(table.HostId).GetMatchContent())!.Content.SheddingRules!.TargetScore);
		Assert.Equal(1, await table.PlayAsync(1));
	}

	// A stored match that cannot be restored: see InterruptedMatchTests.

	// ── One table, one content item, however its id is spelled ───────────────

	[Fact]
	public async Task A_match_started_under_the_document_s_prefixed_id_stores_its_content_under_the_table_s_own()
	{
		// A table's id is accepted with or without the "game-" prefix of its document. Content
		// stored under the prefixed spelling was another item in another partition, which no
		// restore ever looked for: the match could not be picked up again.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		var prefixed = "game-" + table.GameId;
		table.Registry.AuthenticateConnection("prefixed-connection", table.HostId);
		table.Registry.MapConnectionToGame("prefixed-connection", prefixed);

		await table.Connect("prefixed-connection").StartGameLobby(new StartGameRequest { GameId = prefixed, HostId = table.HostId });

		Assert.Empty(Errors(table));
		using var written = JsonDocument.Parse(Assert.Single(store.ContentWrites));
		Assert.Equal(table.GameId, written.RootElement.GetProperty("gameId").GetString());
		Assert.Equal("content-" + table.GameId, written.RootElement.GetProperty("id").GetString());

		await table.RestartAsync();
		await table.RejoinAsync(table.HostId);

		Assert.Empty(Errors(table));
		Assert.True(table.Registry.HasService(table.GameId));
	}

	// ── The end of a match ───────────────────────────────────────────────────

	[Fact]
	public async Task A_finished_match_leaves_its_result_and_its_deck_memory_and_takes_its_content_with_it()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("forbidden-words", store);
		await table.StartAsync();
		await table.SendAsync(new ForbiddenStartCommand { PlayerId = table.Live().Forbidden!.Turn.ClueGiverId });
		var match = table.Match();
		var final = match.GameState!;
		var dealt = final.ForbiddenDeck!.Take(final.Forbidden!.CardCursor).Select(word => word.Id).ToList();
		Assert.NotEmpty(dealt);
		Assert.NotNull(await store.LoadAsync(table.GameId));

		final.IsGameOver = true;
		await table.Registry.CleanupIfGameOverAsync(table.GameId, match);

		var retired = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.WaitingForPlayers, retired.Status);
		Assert.Null(retired.GameState);
		// The deck the deal is counted against is content, which the stored result no longer has:
		// the memory is taken from the whole final state.
		Assert.Equal(dealt, Assert.Single(retired.DealtCards!).Value);
		Assert.Null(retired.LastMatch!.ForbiddenDeck);
		Assert.Equal(final.ContentId, retired.LastMatch.ContentId);
		Assert.Equal(Json(final.Forbidden), Json(retired.LastMatch.Forbidden));
		AssertNoDocumentWriteCarriesContent(store);
		Assert.Null(await store.LoadAsync(table.GameId));
		Assert.Equal("content:delete", store.Operations[^1]);
		Assert.Contains(table.Log.Sent, sent => sent.Method == "MatchEnded");
	}

	[Fact]
	public async Task A_match_still_ends_when_its_content_cannot_be_removed_and_the_next_match_replaces_it()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await table.StartAsync();
		var first = table.Match();
		var firstId = first.GameState!.ContentId;
		first.GameState.IsGameOver = true;
		store.FailContentDelete = true;

		var saved = await table.Registry.RetireMatchAsync(table.GameId, first.GameState);

		Assert.Equal(GameStatus.WaitingForPlayers, saved!.Status);
		Assert.Equal(1, saved.MatchesPlayed);
		Assert.Contains(table.Log.Sent, sent => sent.Method == "MatchEnded");
		Assert.Equal(firstId, (await store.LoadAsync(table.GameId))!.ContentId); // left behind

		store.FailContentDelete = false;
		await table.StartAsync();

		Assert.Empty(Errors(table));
		var secondId = table.Live().ContentId;
		Assert.NotEqual(firstId, secondId);
		Assert.Equal(secondId, (await store.LoadAsync(table.GameId))!.ContentId);
	}

	[Fact]
	public async Task A_match_started_while_the_last_one_is_being_put_away_waits_its_turn()
	{
		// The document says the table is at rest before the finished match's content is removed.
		// A start let in at that moment would store its own content and see it removed from under
		// it, and the match it started could never be picked up after a restart.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await table.StartAsync();
		var first = table.Match();
		first.GameState!.IsGameOver = true;
		var removing = new TaskCompletionSource();
		var letItFinish = new TaskCompletionSource();
		store.DuringContentDelete = () =>
		{
			removing.SetResult();
			return letItFinish.Task;
		};

		var retiring = table.Registry.RetireMatchAsync(table.GameId, first.GameState);
		await removing.Task;
		Assert.Equal(GameStatus.WaitingForPlayers, (await store.LoadGameAsync(table.GameId))!.Status);
		await table.StartAsync(); // the host is quicker than the store

		Assert.Equal(new[] { "GAME_ALREADY_STARTED" }, Errors(table));
		Assert.False(table.Registry.HasService(table.GameId));
		Assert.Single(store.ContentWrites);

		store.DuringContentDelete = null;
		letItFinish.SetResult();
		await retiring;
		table.Log.Sent.Clear();
		await table.StartAsync();

		Assert.Empty(Errors(table));
		Assert.Equal(table.Live().ContentId, (await store.LoadAsync(table.GameId))!.ContentId);
	}

	// ── The end of a table ───────────────────────────────────────────────────

	[Fact]
	public async Task Deleting_a_table_removes_the_content_of_its_match_first()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await table.StartAsync();
		await table.FlushAsync();

		Assert.True(await table.Registry.DeleteGameAsync(table.GameId));

		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));
		Assert.Equal(new[] { "content:delete", "document:delete" }, store.Operations.TakeLast(2));
	}

	[Fact]
	public async Task A_table_whose_content_cannot_be_removed_is_not_deleted()
	{
		// A content item cannot be found by any lookup, so one that outlived its table would stay
		// for ever. The table is kept instead, and is deleted whole by the next attempt.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await table.StartAsync();
		await table.FlushAsync();
		store.FailContentDelete = true;

		await Assert.ThrowsAsync<InvalidOperationException>(() => table.Registry.DeleteGameAsync(table.GameId));

		Assert.NotNull(await store.LoadGameAsync(table.GameId));
		Assert.NotNull(await store.LoadAsync(table.GameId));

		store.FailContentDelete = false;
		Assert.True(await table.Registry.DeleteGameAsync(table.GameId));
		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));
	}

	[Fact]
	public async Task A_match_cannot_start_at_a_table_that_is_being_deleted()
	{
		// The content goes before the document. A start let in between the two stored content for
		// a table that was about to disappear, and no lookup could ever find that item again.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		store.BeforeDocumentDelete = async () =>
		{
			store.BeforeDocumentDelete = null;
			await table.StartAsync(); // the host presses Start while the table is going
		};

		Assert.True(await table.Registry.DeleteGameAsync(table.GameId));

		Assert.Equal(new[] { "GAME_ALREADY_STARTED" }, Errors(table));
		Assert.Empty(store.ContentWrites);
		Assert.False(table.Registry.HasService(table.GameId));
		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));

		// The claim was given back: nothing is left holding a table that is gone.
		Assert.True(table.Registry.TryBeginStart(table.GameId));
	}

	[Fact]
	public async Task A_table_deleted_while_a_match_was_starting_leaves_no_content_behind()
	{
		// A start that was already under way cannot be kept out, and may store its content after
		// the deletion removed what was there. The deletion sweeps once more behind it.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await table.StartAsync();
		var content = (await store.LoadAsync(table.GameId))!;
		await table.FlushAsync();
		Assert.True(table.Registry.TryBeginStart(table.GameId)); // a start holds the table
		store.BeforeDocumentDelete = () => store.SaveAsync(content with { ContentId = "the-match-being-started" });

		Assert.True(await table.Registry.DeleteGameAsync(table.GameId));

		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));
		Assert.Equal(new[] { "content:delete", "content:save", "document:delete", "content:delete" }, store.Operations.TakeLast(4));
		// The start's own claim is still its own to give back.
		Assert.False(table.Registry.TryBeginStart(table.GameId));
	}

	[Fact]
	public async Task A_table_is_still_deleted_when_the_sweep_behind_a_start_fails()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		Assert.True(table.Registry.TryBeginStart(table.GameId));
		store.BeforeDocumentDelete = () =>
		{
			store.FailContentDelete = true;
			return Task.CompletedTask;
		};

		Assert.True(await table.Registry.DeleteGameAsync(table.GameId));

		Assert.Null(await store.LoadGameAsync(table.GameId));
	}

	[Fact]
	public async Task Retention_removes_an_abandoned_match_and_its_content()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("galactic-empire", store);
		await table.StartAsync();
		await table.PlayAsync(4);
		await table.RestartAsync(); // nobody came back after it
		Assert.NotNull(await store.LoadAsync(table.GameId));

		var result = await table.Retention().RunAsync(DateTimeOffset.UtcNow.AddDays(400));

		Assert.Equal(1, result.DeletedGames);
		Assert.Equal(0, result.Errors);
		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));
	}

	// ── The same, against the Cosmos emulator ────────────────────────────────

	[CosmosFact]
	public async Task A_property_match_survives_a_restart_through_cosmos()
		=> await A_match_survives_a_restart_Async("galactic-empire", await Emulators.NewCosmosRepositoryAsync());

	[CosmosFact]
	public async Task A_card_match_survives_a_restart_through_cosmos()
		=> await A_match_survives_a_restart_Async("four-colours", await Emulators.NewCosmosRepositoryAsync());

	[CosmosFact]
	public async Task A_match_with_a_deck_no_client_sees_survives_a_restart_through_cosmos()
		=> await A_match_survives_a_restart_Async("forbidden-words", await Emulators.NewCosmosRepositoryAsync());

	[CosmosFact]
	public async Task A_finished_match_takes_its_content_out_of_cosmos_and_a_deleted_table_leaves_nothing()
	{
		var store = await Emulators.NewCosmosRepositoryAsync();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		try
		{
			await table.StartAsync();
			await table.PlayAsync(4);
			await table.FlushAsync();
			Assert.Equal(table.Live().ContentId, (await store.LoadAsync(table.GameId))!.ContentId);
			var match = table.Match();
			match.GameState!.IsGameOver = true;

			await table.Registry.CleanupIfGameOverAsync(table.GameId, match);

			Assert.Null(await store.LoadAsync(table.GameId));
			var retired = (await store.LoadGameAsync(table.GameId))!;
			Assert.Null(retired.GameState);
			Assert.Empty(ContentIn(Json(retired)));

			await table.StartAsync();
			await table.FlushAsync();
			Assert.NotNull(await store.LoadAsync(table.GameId));
		}
		finally
		{
			await table.Registry.DeleteGameAsync(table.GameId);
		}

		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));
	}
}
