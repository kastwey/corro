using System.Text.Json;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Tests.Doubles;

namespace CorroServer.Tests;

/// <summary>
/// A stored match that cannot be restored is over: the table goes back to rest with everyone
/// still seated, once, and every human seat owes closing one notice about it. A store that merely
/// fails to answer ends nothing.
///
/// Everything goes through the real hub and registry over a store that serialises like Cosmos
/// (<see cref="StoredTable"/>); the marker's round trip through the emulator is at the end.
/// </summary>
public class InterruptedMatchTests
{
	internal static IEnumerable<string> Errors(StoredTable table)
		=> table.Log.Sent.Where(sent => sent.Method == "Error").Select(sent => sent.Payload as string ?? "?");

	internal static int Count(StoredTable table, string method)
		=> table.Log.Sent.Count(sent => sent.Method == method);

	/// <summary>A table whose match was started, with a line of chat, and then let go of by a
	/// server that restarted.</summary>
	internal static async Task<StoredTable> LeftBehindAsync(SerialisingStore store, string board = "four-colours")
	{
		var table = await StoredTable.CreateAsync(board, store);
		await table.StartAsync();
		await table.Registry.AppendChatMessageAsync(table.GameId,
			new ChatMessage { Id = "m1", PlayerId = table.HostId, PlayerName = "Player 0", Text = "good luck" });
		await table.RestartAsync();
		return table;
	}

	/// <summary>The caller was seated at a table at rest and everything that belongs to the table
	/// is as <paramref name="before"/> had it. Answers the notice.</summary>
	private static async Task<InterruptedMatch> AssertBackAtRestAsync(
		StoredTable table, SerialisingStore store, GameDocument before, string caller)
	{
		Assert.Empty(Errors(table));
		Assert.Equal(1, Count(table, "MatchEnded"));
		Assert.Equal(1, Count(table, "LobbyState"));
		Assert.Equal(1, Count(table, "GameJoined"));
		Assert.Equal(0, Count(table, "GameStateChanged"));
		Assert.False(table.Registry.HasService(table.GameId));
		Assert.Contains(StoredTable.ConnectionOf(caller), table.Registry.LobbyConnectionIds(table.GameId));

		var rested = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.WaitingForPlayers, rested.Status);
		Assert.Null(rested.GameState);
		Assert.Null(rested.LastMatch);
		// No match was finished, and nothing that belongs to the table went with the one lost.
		Assert.Equal(before.MatchesPlayed, rested.MatchesPlayed);
		Assert.Equal(before.Players.Select(seat => seat.Id), rested.Players.Select(seat => seat.Id));
		Assert.Equal(before.Players.Select(seat => seat.PlayerSecretId), rested.Players.Select(seat => seat.PlayerSecretId));
		Assert.Equal(before.HostId, rested.HostId);
		Assert.Equal(before.InviteCode, rested.InviteCode);
		Assert.Equal(before.PackageToken, rested.PackageToken);
		Assert.Equal(before.ShippedBoardId, rested.ShippedBoardId);
		Assert.Equal(before.ChatMessages.Select(line => line.Text), rested.ChatMessages.Select(line => line.Text));
		Assert.Equal(JsonSerializer.Serialize(before.DealtCards), JsonSerializer.Serialize(rested.DealtCards));
		Assert.Null(await store.LoadAsync(table.GameId));

		var notice = rested.InterruptedMatch!;
		Assert.Equal(32, notice.Id.Length);
		Assert.InRange(notice.AtUtc, DateTime.UtcNow.AddMinutes(-1), DateTime.UtcNow.AddMinutes(1));
		Assert.Equal(before.Players.Where(seat => !seat.IsBot).Select(seat => seat.Id), notice.PendingFor);

		// Both messages about it carry the same notice, so a client shows one dialog.
		var ended = Assert.Single(table.Log.Payloads<GameDocument>("MatchEnded"));
		var seated = Assert.Single(table.Log.Payloads<GameDocument>("LobbyState"));
		Assert.Equal(notice.Id, ended.InterruptedMatch!.Id);
		Assert.Equal(notice.Id, seated.InterruptedMatch!.Id);
		Assert.Equal(GameStatus.WaitingForPlayers, seated.Status);
		Assert.All(seated.Players, seat => Assert.Equal("", seat.PlayerSecretId));
		var order = table.Log.Sent.Select(sent => sent.Method).Where(method => method is "MatchEnded" or "LobbyState" or "GameJoined");
		Assert.Equal(new[] { "MatchEnded", "LobbyState", "GameJoined" }, order);
		return notice;
	}

	// ── Every way a stored match cannot be restored ──────────────────────────

	[Fact]
	public async Task A_stored_match_whose_content_is_missing_returns_the_table_to_rest()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		var before = (await store.LoadGameAsync(table.GameId))!;
		Assert.Single(before.ChatMessages);

		await table.RejoinAsync(table.HostId);

		await AssertBackAtRestAsync(table, store, before, table.HostId);
	}

	[Fact]
	public async Task A_stored_match_beside_the_content_of_another_match_returns_the_table_to_rest()
	{
		// Two matches of one package differ in language, house rules and shuffles. A state played
		// on with another match's cards would deal hands nobody holds.
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.SaveAsync((await store.LoadAsync(table.GameId))! with { ContentId = "another-match" });
		var before = (await store.LoadGameAsync(table.GameId))!;

		await table.RejoinAsync(table.HostId);

		await AssertBackAtRestAsync(table, store, before, table.HostId);
		// The item that belonged to no match of this table any more went with it.
		Assert.Equal("content:delete", store.Operations[^1]);
	}

	[Fact]
	public async Task An_active_table_without_a_stored_state_returns_to_rest()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.UpdateGameAsync((await store.LoadGameAsync(table.GameId))! with { GameState = null });
		var before = (await store.LoadGameAsync(table.GameId))!;
		Assert.Null(await table.Registry.RestoreStoredMatchAsync(before));

		await table.RejoinAsync(table.HostId);

		await AssertBackAtRestAsync(table, store, before, table.HostId);
	}

	[Fact]
	public async Task A_stored_match_that_names_no_content_returns_the_table_to_rest()
	{
		// A state from before content had an id at all: older than the release that came before
		// content was stored apart. (What THAT release left behind names its content and has
		// none stored: see the test of a match stored whole.)
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		var stored = (await store.LoadGameAsync(table.GameId))!;
		await store.UpdateGameAsync(stored with { GameState = stored.GameState! with { ContentId = null } });
		var before = (await store.LoadGameAsync(table.GameId))!;

		await table.RejoinAsync(table.HostId);

		await AssertBackAtRestAsync(table, store, before, table.HostId);
	}

	[Fact]
	public async Task A_match_stored_whole_by_the_release_before_content_was_stored_apart_returns_the_table_to_rest()
	{
		// What every match in play looks like on the day content starts to be stored apart: the
		// document holds the WHOLE state inline (squares, package cards, decks; no overlay), the
		// state names its content, and there is no content item beside it.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("galactic-empire", store);
		await table.StartAsync();
		await table.Registry.AppendChatMessageAsync(table.GameId,
			new ChatMessage { Id = "m1", PlayerId = table.HostId, PlayerName = "Player 0", Text = "good luck" });
		var whole = table.Live();
		await table.RestartAsync();
		await store.UpdateGameAsync((await store.LoadGameAsync(table.GameId))! with { GameState = whole });
		await store.DeleteAsync(table.GameId);
		var before = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.Active, before.Status);
		Assert.False(string.IsNullOrEmpty(before.GameState!.ContentId));
		Assert.Equal(40, before.GameState.Squares.Count);
		Assert.NotEmpty(before.GameState.PackageCards!);
		Assert.NotEmpty(before.GameState.Decks);
		Assert.Null(before.GameState.SquareStates);
		Assert.Null(await store.LoadAsync(table.GameId));

		await table.RejoinAsync(table.HostId);

		await AssertBackAtRestAsync(table, store, before, table.HostId);
	}

	[Fact]
	public async Task A_stored_match_that_does_not_fit_its_content_returns_the_table_to_rest()
	{
		// Two overlays for one square: the state and the content cannot be put back together.
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store, "galactic-empire");
		var stored = (await store.LoadGameAsync(table.GameId))!;
		var twice = new SquareState(1, "p0", 0, 0, false);
		await store.UpdateGameAsync(stored with
		{
			GameState = stored.GameState! with { SquareStates = new List<SquareState> { twice, twice } },
		});
		var before = (await store.LoadGameAsync(table.GameId))!;
		Assert.Null(await table.Registry.RestoreStoredMatchAsync(before));

		await table.RejoinAsync(table.HostId);

		await AssertBackAtRestAsync(table, store, before, table.HostId);
	}

	/// <summary>Hands out game services that are already playing something, which is one thing a
	/// real service refuses to be restored over.</summary>
	private sealed class ServicesThatRefuseARestore(IGameServiceFactory real) : IGameServiceFactory
	{
		public IGameService Create(string? gameId = null)
		{
			var service = real.Create(gameId);
			service.RestoreGameAsync(new GameState { ContentId = "already-playing" }).GetAwaiter().GetResult();
			return service;
		}
	}

	[Fact]
	public async Task A_stored_match_the_game_service_refuses_returns_the_table_to_rest()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		var before = (await store.LoadGameAsync(table.GameId))!;
		Assert.NotNull(await table.Registry.RestoreStoredMatchAsync(before)); // whole, as far as storage goes
		table.Services = new ServicesThatRefuseARestore(table.Services);

		await table.RejoinAsync(table.HostId);

		await AssertBackAtRestAsync(table, store, before, table.HostId);
	}

	[Fact]
	public async Task A_store_fault_while_reading_the_content_does_not_end_the_match()
	{
		// The match may well be intact: the caller is told to try again and nothing is touched.
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await table.RejoinAsync(table.HostId); // mints the seat's re-entry code, the only write a join makes
		await table.RestartAsync();
		var writes = store.Operations.Count;
		store.FailContentLoad = true;

		await table.RejoinAsync(table.HostId);

		Assert.Equal(new[] { "GAME_AUTH_ERROR" }, Errors(table));
		Assert.Equal(0, Count(table, "MatchEnded"));
		Assert.Equal(0, Count(table, "LobbyState"));
		Assert.Equal(writes, store.Operations.Count);
		Assert.False(table.Registry.HasService(table.GameId));
		var stored = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.Active, stored.Status);
		Assert.Null(stored.InterruptedMatch);

		store.FailContentLoad = false;
		table.Log.Sent.Clear();
		await table.RejoinAsync(table.HostId);

		Assert.Empty(Errors(table));
		Assert.True(table.Registry.HasService(table.GameId));
		Assert.Equal(1, Count(table, "GameStateChanged"));
	}

	// ── Once, whoever arrives and however many ───────────────────────────────

	[Fact]
	public async Task A_second_seat_arriving_finds_the_table_already_at_rest()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		var lost = (await store.LoadGameAsync(table.GameId))!.GameState!.ContentId;
		await table.RejoinAsync(table.HostId);
		var notice = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
		var writes = store.Operations.Count;

		// The registry asked again about the same lost match: nothing to do.
		var again = await table.Registry.AbandonStoredMatchAsync(table.GameId, lost);

		Assert.Equal(GameStatus.WaitingForPlayers, again!.Status);
		Assert.Equal(writes, store.Operations.Count);
		Assert.Equal(1, Count(table, "MatchEnded"));

		table.Log.Sent.Clear();
		await table.RejoinAsync(table.Seats[1]);

		Assert.Empty(Errors(table));
		Assert.Equal(0, Count(table, "MatchEnded"));
		Assert.Equal(notice.Id, Assert.Single(table.Log.Payloads<GameDocument>("LobbyState")).InterruptedMatch!.Id);
		var stored = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
		Assert.Equal(notice.Id, stored.Id);
		Assert.Equal(notice.AtUtc, stored.AtUtc);
		Assert.Equal(table.Seats, stored.PendingFor);
	}

	[Fact]
	public async Task Two_seats_arriving_together_end_the_match_once()
	{
		for (var round = 0; round < 40; round++)
		{
			var store = new SerialisingStore();
			using var table = await LeftBehindAsync(store);
			await store.DeleteAsync(table.GameId);
			using var together = new Barrier(2);

			await Task.WhenAll(table.Seats.Take(2).Select(seat => Task.Run(async () =>
			{
				together.SignalAndWait();
				await table.RejoinAsync(seat);
			})));

			Assert.Empty(Errors(table));
			Assert.Equal(1, Count(table, "MatchEnded"));
			Assert.Equal(2, Count(table, "LobbyState"));
			Assert.Equal(2, Count(table, "GameJoined"));
			var notice = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
			Assert.Equal(table.Seats, notice.PendingFor);
			Assert.All(table.Log.Payloads<GameDocument>("LobbyState"),
				seated => Assert.Equal(notice.Id, seated.InterruptedMatch!.Id));
			Assert.False(table.Registry.HasService(table.GameId));
			Assert.Equal(2, table.Registry.LobbyConnectionIds(table.GameId).Count);
		}
	}

	[Fact]
	public async Task A_match_that_is_not_the_one_that_failed_is_left_alone()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		var stored = (await store.LoadGameAsync(table.GameId))!;
		var writes = store.Operations.Count;

		// The host started another match while this caller was failing to restore the last one.
		var other = await table.Registry.AbandonStoredMatchAsync(table.GameId, "the-match-before");

		Assert.Equal(GameStatus.Active, other!.Status);
		Assert.Equal(writes, store.Operations.Count);

		// Another seat restored the very same match while this caller was failing to.
		await table.RejoinAsync(table.HostId);
		Assert.True(table.Registry.HasService(table.GameId));
		writes = store.Operations.Count;

		var live = await table.Registry.AbandonStoredMatchAsync(table.GameId, stored.GameState!.ContentId);

		Assert.Equal(GameStatus.Active, live!.Status);
		Assert.Equal(writes, store.Operations.Count);
		Assert.True(table.Registry.HasService(table.GameId));
		Assert.Equal(0, Count(table, "MatchEnded"));
		Assert.NotNull(await store.LoadAsync(table.GameId));
	}

	[Fact]
	public async Task A_table_that_no_longer_exists_has_no_match_to_end()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);

		Assert.Null(await table.Registry.AbandonStoredMatchAsync("no-such-table", null));
		Assert.Equal(0, Count(table, "MatchEnded"));
	}

	[Fact]
	public async Task A_match_started_while_a_lost_one_is_being_put_away_waits_its_turn()
	{
		// The document says the table is at rest before the lost match's content is removed. A
		// start let in at that moment would store its own content and see it removed from under it.
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.SaveAsync((await store.LoadAsync(table.GameId))! with { ContentId = "another-match" });
		var lost = (await store.LoadGameAsync(table.GameId))!.GameState!.ContentId;
		var removing = new TaskCompletionSource();
		var letItFinish = new TaskCompletionSource();
		store.DuringContentDelete = () =>
		{
			removing.SetResult();
			return letItFinish.Task;
		};

		var abandoning = table.Registry.AbandonStoredMatchAsync(table.GameId, lost);
		await removing.Task;
		Assert.Equal(GameStatus.WaitingForPlayers, (await store.LoadGameAsync(table.GameId))!.Status);
		var contentWrites = store.ContentWrites.Count;
		// The host is quicker than the store (and is seated again, as a reload would seat them).
		table.Registry.AuthenticateConnection(StoredTable.ConnectionOf(table.HostId), table.HostId);
		table.Registry.MapConnectionToGame(StoredTable.ConnectionOf(table.HostId), table.GameId);
		await table.StartAsync();

		Assert.Equal(new[] { "GAME_ALREADY_STARTED" }, Errors(table));
		Assert.False(table.Registry.HasService(table.GameId));
		Assert.Equal(contentWrites, store.ContentWrites.Count);

		store.DuringContentDelete = null;
		letItFinish.SetResult();
		await abandoning;
		table.Log.Sent.Clear();
		await table.StartAsync();

		Assert.Empty(Errors(table));
		Assert.Equal(table.Live().ContentId, (await store.LoadAsync(table.GameId))!.ContentId);
	}

	// ── The notice ───────────────────────────────────────────────────────────

	[Fact]
	public async Task Closing_the_notice_removes_only_that_seat_and_the_last_seat_removes_the_notice()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		await table.RejoinAsync(table.HostId);
		await table.RejoinAsync(table.Seats[1]);
		var notice = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
		var writes = store.Operations.Count;
		table.Log.Sent.Clear();

		// Another notice, a connection that never proved a seat, a seat that is not at the table.
		await table.As(table.HostId).AcknowledgeInterruptedMatch("another-notice");
		await table.Connect("a-stranger").AcknowledgeInterruptedMatch(notice.Id);
		await table.Registry.AcknowledgeInterruptedMatchAsync(table.GameId, "nobody", notice.Id);

		Assert.Equal(writes, store.Operations.Count);
		Assert.Equal(table.Seats, (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!.PendingFor);

		await table.As(table.HostId).AcknowledgeInterruptedMatch(notice.Id);

		var afterHost = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
		Assert.Equal(notice.Id, afterHost.Id);
		Assert.Equal(new[] { table.Seats[1] }, afterHost.PendingFor);
		Assert.Equal(writes + 1, store.Operations.Count);

		// Closing it again, from a second device that still had it open, changes nothing.
		await table.As(table.HostId).AcknowledgeInterruptedMatch(notice.Id);
		Assert.Equal(writes + 1, store.Operations.Count);

		await table.As(table.Seats[1]).AcknowledgeInterruptedMatch(notice.Id);

		Assert.Null((await store.LoadGameAsync(table.GameId))!.InterruptedMatch);
		// It tells nobody anything: it changes nothing anyone else is shown.
		Assert.Empty(table.Log.Sent);
	}

	[Fact]
	public async Task A_seat_that_closed_the_notice_is_not_sent_it_as_pending_again()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		await table.RejoinAsync(table.HostId);
		var notice = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
		await table.As(table.HostId).AcknowledgeInterruptedMatch(notice.Id);
		table.Log.Sent.Clear();

		await table.Connect("the-host-s-other-device").JoinGameWithAuth(table.GameId, table.HostId, table.HostId + "-secret");

		var seated = Assert.Single(table.Log.Payloads<GameDocument>("LobbyState"));
		Assert.Equal(new[] { table.Seats[1] }, seated.InterruptedMatch!.PendingFor);
	}

	[Fact]
	public async Task A_bot_is_never_asked_to_close_the_notice_and_a_table_of_bots_gets_none()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		var stored = (await store.LoadGameAsync(table.GameId))!;
		await store.UpdateGameAsync(stored with
		{
			Players = stored.Players.Select(seat => seat.Id == table.HostId ? seat : seat with { IsBot = true }).ToList(),
		});

		await table.RejoinAsync(table.HostId);

		var rested = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(new[] { table.HostId }, rested.InterruptedMatch!.PendingFor);
		Assert.Equal(stored.Players.Count, rested.Players.Count);

		// Nobody to tell: no notice is stored at all.
		var bots = new SerialisingStore();
		using var botTable = await LeftBehindAsync(bots);
		var botStored = (await bots.LoadGameAsync(botTable.GameId))!;
		await bots.UpdateGameAsync(botStored with
		{
			Players = botStored.Players.Select(seat => seat with { IsBot = true }).ToList(),
		});

		var botRested = await botTable.Registry.AbandonStoredMatchAsync(botTable.GameId, botStored.GameState!.ContentId);

		Assert.Equal(GameStatus.WaitingForPlayers, botRested!.Status);
		Assert.Null(botRested.InterruptedMatch);
	}

	[Fact]
	public async Task Starting_a_new_match_clears_the_notice()
	{
		var store = new SerialisingStore();
		using var table = await LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		await table.RejoinAsync(table.HostId);
		Assert.NotNull((await store.LoadGameAsync(table.GameId))!.InterruptedMatch);
		table.Log.Sent.Clear();

		await table.StartAsync();

		Assert.Empty(Errors(table));
		var started = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.Active, started.Status);
		Assert.Null(started.InterruptedMatch);
		Assert.Equal(table.Live().ContentId, (await store.LoadAsync(table.GameId))!.ContentId);
		Assert.Null(Assert.Single(table.Log.Payloads<StartGameResponse>("GameStarted")).Game.InterruptedMatch);

		// And that match is an ordinary one: it survives the next restart.
		await table.RestartAsync();
		table.Log.Sent.Clear();
		await table.RejoinAsync(table.HostId);
		Assert.Empty(Errors(table));
		Assert.True(table.Registry.HasService(table.GameId));
	}

	[Fact]
	public void The_notice_is_sent_to_clients_as_it_is_stored_and_carries_no_secret()
	{
		var notice = new InterruptedMatch
		{
			Id = "0123456789abcdef0123456789abcdef",
			AtUtc = new DateTime(2027, 1, 2, 3, 4, 5, DateTimeKind.Utc),
			PendingFor = new List<string> { "p0", "p1" },
		};
		var table = new GameDocument
		{
			Id = "game-g", GameId = "g", Status = GameStatus.WaitingForPlayers, HostId = "p0", InviteCode = "INV",
			InterruptedMatch = notice,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "p0", Name = "Ana", Token = "disc", PlayerSecretId = "secret-0", RejoinCode = "CODE0", UserId = "user-0" },
				new() { Id = "p1", Name = "Berto", Token = "star", PlayerSecretId = "secret-1", RejoinCode = "CODE1" },
			},
		};

		var sent = table.Sanitized();

		Assert.Same(notice, sent.InterruptedMatch);
		// Its whole wire shape: an id, a time and public seat ids.
		Assert.Equal(
			"""{"id":"0123456789abcdef0123456789abcdef","atUtc":"2027-01-02T03:04:05Z","pendingFor":["p0","p1"]}""",
			SerialisingStore.Json(sent.InterruptedMatch));
		Assert.DoesNotContain("secret", SerialisingStore.Json(sent));
		Assert.DoesNotContain("CODE", SerialisingStore.Json(sent));
		Assert.DoesNotContain("user-0", SerialisingStore.Json(sent));
	}

	// ── The same, against the Cosmos emulator ────────────────────────────────

	[CosmosFact]
	public async Task The_notice_round_trips_through_cosmos_and_a_lost_match_is_ended_there()
	{
		var store = await Emulators.NewCosmosRepositoryAsync();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		try
		{
			await table.StartAsync();
			await table.RestartAsync();
			await store.DeleteAsync(table.GameId);

			await table.RejoinAsync(table.HostId);

			Assert.Empty(Errors(table));
			var rested = (await store.LoadGameAsync(table.GameId))!;
			Assert.Equal(GameStatus.WaitingForPlayers, rested.Status);
			Assert.Null(rested.GameState);
			var notice = rested.InterruptedMatch!;
			Assert.Equal(table.Seats, notice.PendingFor);
			Assert.Equal(DateTimeKind.Utc, notice.AtUtc.Kind);
			Assert.Equal(notice.Id, Assert.Single(table.Log.Payloads<GameDocument>("MatchEnded")).InterruptedMatch!.Id);

			await table.As(table.HostId).AcknowledgeInterruptedMatch(notice.Id);

			var afterHost = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
			Assert.Equal(notice.Id, afterHost.Id);
			Assert.Equal(notice.AtUtc, afterHost.AtUtc);
			Assert.Equal(table.Seats.Skip(1), afterHost.PendingFor);

			await table.StartAsync();

			Assert.Empty(Errors(table));
			Assert.Null((await store.LoadGameAsync(table.GameId))!.InterruptedMatch);
			Assert.NotNull(await store.LoadAsync(table.GameId));
		}
		finally
		{
			await table.Registry.DeleteGameAsync(table.GameId);
		}
	}
}
