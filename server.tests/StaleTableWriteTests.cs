using System.Text.Json;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Tests.Doubles;

namespace CorroServer.Tests;

/// <summary>
/// Nothing writes a table's document from a copy it read earlier. Every test here lets something
/// else be written between a caller's read of the table and that caller's own write (a lost match
/// put away, a notice closed, a seat reclaimed), and holds that both writes are in the store
/// afterwards, and still there after the next write made on top of the cached copy.
///
/// The thing in between is started right after the caller's first read of the document
/// (<see cref="SerialisingStore.AfterNextDocumentRead"/>). Where that read is already under the
/// table's gate it cannot finish until the caller has written, and it is given
/// <see cref="Patience"/> to show that; where the read is outside the gate it finishes first.
/// </summary>
public class StaleTableWriteTests
{
	private static readonly TimeSpan Patience = TimeSpan.FromMilliseconds(150);

	private const string GuestCode = "CCCCDDDD";
	private const string GuestAccount = "user-guest";

	/// <summary>Start <paramref name="other"/> right after the next read of a document. Answers a
	/// way to wait for it to have finished.</summary>
	private static Func<Task> Between(SerialisingStore store, Func<Task> other)
	{
		Task? running = null;
		store.AfterNextDocumentRead = async () =>
		{
			running = other();
			await Task.WhenAny(running, Task.Delay(Patience));
		};
		return () => running ?? throw new Xunit.Sdk.XunitException("nothing read the table's document");
	}

	private static Task<GameDocument?> ChangeAsync(StoredTable table, Func<GameDocument, GameDocument> change)
		=> table.Registry.MutateDocumentAsync(table.GameId, change);

	/// <summary>The guest's seat can be proved both ways: by a re-entry code and by an account.</summary>
	private static Task<GameDocument?> LetTheGuestComeBackAsync(StoredTable table)
		=> ChangeAsync(table, document => document with
		{
			Players = document.Players
				.Select(seat => seat.Id == table.Seats[1] ? seat with { RejoinCode = GuestCode, UserId = GuestAccount } : seat)
				.ToList(),
		});

	private static Task<SeatClaimedResponse> ClaimAsync(StoredTable table, bool byAccount)
		=> byAccount
			? table.Connect("guest-new-device", GuestAccount).ClaimSeatAsAccount(table.GameId)
			: table.Connect("guest-new-device").ClaimSeatByRejoinCode(GuestCode);

	private static Task SayAsync(StoredTable table)
		=> table.Registry.AppendChatMessageAsync(table.GameId,
			new ChatMessage { Id = Guid.NewGuid().ToString("N"), PlayerId = table.HostId, PlayerName = "Player 0", Text = "still here?" });

	/// <summary>A table at rest after its match was lost, opened by its host only: every seat
	/// still owes the notice.</summary>
	private static async Task<(StoredTable Table, InterruptedMatch Notice)> RestedAsync(SerialisingStore store)
	{
		var table = await InterruptedMatchTests.LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		await table.RejoinAsync(table.HostId);
		var notice = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
		Assert.Equal(table.Seats, notice.PendingFor);
		table.Log.Sent.Clear();
		return (table, notice);
	}

	// ── Reclaiming a seat ────────────────────────────────────────────────────

	[Theory]
	[InlineData(false)]
	[InlineData(true)]
	public async Task A_lost_match_put_away_while_a_seat_is_being_reclaimed_stays_put_away(bool byAccount)
	{
		var store = new SerialisingStore();
		using var table = await InterruptedMatchTests.LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		var lost = (await LetTheGuestComeBackAsync(table))!.GameState!.ContentId;
		var putAway = Between(store, () => table.Registry.AbandonStoredMatchAsync(table.GameId, lost));

		var session = await ClaimAsync(table, byAccount);
		await putAway();

		async Task AssertAtRestWithTheSeatReclaimedAsync()
		{
			var stored = (await store.LoadGameAsync(table.GameId))!;
			Assert.Equal(GameStatus.WaitingForPlayers, stored.Status);
			Assert.Null(stored.GameState);
			Assert.Equal(table.Seats, stored.InterruptedMatch!.PendingFor);
			Assert.Equal(session.PlayerSecretId, stored.Players.Single(seat => seat.Id == table.Seats[1]).PlayerSecretId);
		}

		await AssertAtRestWithTheSeatReclaimedAsync();
		Assert.Equal(1, InterruptedMatchTests.Count(table, "MatchEnded"));
		// Nor does the copy the next write is made on top of bring the match back.
		await SayAsync(table);
		await AssertAtRestWithTheSeatReclaimedAsync();
		// The reclaimed seat opens a table at rest, with the secret it was just handed.
		table.Log.Sent.Clear();
		await table.Connect("guest-new-device").JoinGameWithAuth(table.GameId, session.PlayerId, session.PlayerSecretId);
		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.Equal(1, InterruptedMatchTests.Count(table, "LobbyState"));
		Assert.Equal(0, InterruptedMatchTests.Count(table, "MatchEnded"));
	}

	[Theory]
	[InlineData(false)]
	[InlineData(true)]
	public async Task A_notice_closed_while_that_seat_is_being_reclaimed_stays_closed(bool byAccount)
	{
		var store = new SerialisingStore();
		var (table, notice) = await RestedAsync(store);
		using var _ = table;
		await LetTheGuestComeBackAsync(table);
		var guest = table.Seats[1];
		var closed = Between(store, () => table.Registry.AcknowledgeInterruptedMatchAsync(table.GameId, guest, notice.Id));

		var session = await ClaimAsync(table, byAccount);
		await closed();

		async Task AssertClosedWithTheSeatReclaimedAsync()
		{
			var stored = (await store.LoadGameAsync(table.GameId))!;
			Assert.Equal(new[] { table.HostId }, stored.InterruptedMatch!.PendingFor);
			Assert.Equal(session.PlayerSecretId, stored.Players.Single(seat => seat.Id == guest).PlayerSecretId);
		}

		await AssertClosedWithTheSeatReclaimedAsync();
		await SayAsync(table);
		await AssertClosedWithTheSeatReclaimedAsync();
	}

	// ── Two accounts becoming one ────────────────────────────────────────────

	private const string SurvivingAccount = "user-survivor";

	private static Task<int> MergeAsync(StoredTable table)
		=> table.Registry.ReassignSeatsAsync(GuestAccount, SurvivingAccount);

	[Fact]
	public async Task A_notice_closed_while_two_accounts_are_merged_stays_closed()
	{
		var store = new SerialisingStore();
		var (table, notice) = await RestedAsync(store);
		using var _ = table;
		await LetTheGuestComeBackAsync(table);
		var guest = table.Seats[1];
		var closed = Between(store, () => table.Registry.AcknowledgeInterruptedMatchAsync(table.GameId, guest, notice.Id));

		Assert.Equal(1, await MergeAsync(table));
		await closed();

		async Task AssertClosedWithTheSeatHandedOverAsync()
		{
			var stored = (await store.LoadGameAsync(table.GameId))!;
			Assert.Equal(new[] { table.HostId }, stored.InterruptedMatch!.PendingFor);
			Assert.Equal(SurvivingAccount, stored.Players.Single(seat => seat.Id == guest).UserId);
		}

		await AssertClosedWithTheSeatHandedOverAsync();
		await SayAsync(table);
		await AssertClosedWithTheSeatHandedOverAsync();
	}

	[Fact]
	public async Task A_lost_match_put_away_while_two_accounts_are_merged_stays_put_away()
	{
		var store = new SerialisingStore();
		using var table = await InterruptedMatchTests.LeftBehindAsync(store);
		await store.DeleteAsync(table.GameId);
		var lost = (await LetTheGuestComeBackAsync(table))!.GameState!.ContentId;
		var putAway = Between(store, () => table.Registry.AbandonStoredMatchAsync(table.GameId, lost));

		Assert.Equal(1, await MergeAsync(table));
		await putAway();

		async Task AssertAtRestWithTheSeatHandedOverAsync()
		{
			var stored = (await store.LoadGameAsync(table.GameId))!;
			Assert.Equal(GameStatus.WaitingForPlayers, stored.Status);
			Assert.Null(stored.GameState);
			Assert.Equal(table.Seats, stored.InterruptedMatch!.PendingFor);
			Assert.Equal(SurvivingAccount, stored.Players.Single(seat => seat.Id == table.Seats[1]).UserId);
		}

		await AssertAtRestWithTheSeatHandedOverAsync();
		await SayAsync(table);
		await AssertAtRestWithTheSeatHandedOverAsync();
	}

	[Fact]
	public async Task A_merge_hands_over_the_seat_of_a_match_in_play_on_the_copy_its_snapshots_are_written_on()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await LetTheGuestComeBackAsync(table);
		await table.StartAsync();
		var running = (await store.LoadGameAsync(table.GameId))!.GameState!.ContentId;

		Assert.Equal(1, await MergeAsync(table));

		Assert.True(table.Registry.TryGetDocument(table.GameId, out var cached));
		Assert.Equal(SurvivingAccount, cached.Players.Single(seat => seat.Id == table.Seats[1]).UserId);
		// The match goes on, and its next snapshot does not hand the seat back.
		Assert.True(await table.PlayAsync(2) > 0);
		await table.FlushAsync();
		var stored = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.Active, stored.Status);
		Assert.Equal(running, stored.GameState!.ContentId);
		Assert.Equal(SurvivingAccount, stored.Players.Single(seat => seat.Id == table.Seats[1]).UserId);
		Assert.DoesNotContain(stored.Players, seat => seat.UserId == GuestAccount);
	}

	// ── What the host arranges at a table at rest ────────────────────────────

	public static TheoryData<string> HostChanges => new()
	{
		"rules", "language", "remove a bot", "assign a team", "fill the teams",
	};

	[Theory]
	[MemberData(nameof(HostChanges))]
	public async Task A_notice_closed_while_the_host_changes_the_table_stays_closed(string change)
	{
		var store = new SerialisingStore();
		var (table, notice) = await RestedAsync(store);
		using var _ = table;
		var (host, guest) = (table.Seats[0], table.Seats[1]);
		// A table every one of those changes applies to: two teams of two, a bot, two languages.
		await ChangeAsync(table, document => document with
		{
			MaxPlayers = 4,
			TeamCount = 2,
			Language = "en",
			ContentLanguages = new List<string> { "en", "es" },
			Players = document.Players
				.Append(new LobbyPlayer { Id = "bot", Name = "Bot 1", Token = "none", IsBot = true, PlayerSecretId = string.Empty })
				.ToList(),
		});
		var before = (await store.LoadGameAsync(table.GameId))!;
		var closed = Between(store, () => table.Registry.AcknowledgeInterruptedMatchAsync(table.GameId, guest, notice.Id));
		var hub = table.As(host);

		switch (change)
		{
			case "rules":
				await hub.SetTableRules(new SetTableRulesRequest
				{
					GameId = table.GameId, HostId = host,
					RuleValues = new() { ["a-rule"] = JsonSerializer.SerializeToElement(true) },
				});
				break;
			case "language":
				await hub.SetContentLanguage(new SetContentLanguageRequest { GameId = table.GameId, HostId = host, Language = "es" });
				break;
			case "remove a bot":
				await hub.RemoveBot(new RemoveBotRequest { GameId = table.GameId, HostId = host, PlayerId = "bot" });
				break;
			case "assign a team":
				await hub.AssignTeam(new AssignTeamRequest { GameId = table.GameId, HostId = host, PlayerId = guest, TeamIndex = 1 });
				break;
			default:
				await hub.FillTeamsAtRandom(new FillTeamsRequest { GameId = table.GameId, HostId = host });
				break;
		}
		await closed();

		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.Equal(1, InterruptedMatchTests.Count(table, "LobbyUpdated"));
		var stored = (await store.LoadGameAsync(table.GameId))!;
		// The guest closed it, and the host's change did not make them owe it again.
		Assert.Equal(new[] { host }, stored.InterruptedMatch!.PendingFor);
		// The change itself was made, and it is all that was.
		switch (change)
		{
			case "rules":
				Assert.True(stored.RuleValues!["a-rule"].GetBoolean());
				break;
			case "language":
				Assert.Equal("es", stored.Language);
				break;
			case "remove a bot":
				Assert.Equal(table.Seats, stored.Players.Select(seat => seat.Id));
				break;
			case "assign a team":
				Assert.Equal(1, stored.Players.Single(seat => seat.Id == guest).TeamIndex);
				break;
			default:
				Assert.All(stored.Players, seat => Assert.NotNull(seat.TeamIndex));
				break;
		}
		Assert.Equal(before.Players.Select(seat => seat.PlayerSecretId).Take(2), stored.Players.Select(seat => seat.PlayerSecretId).Take(2));
		Assert.Equal(before.ChatMessages.Count, stored.ChatMessages.Count);
		Assert.Equal(GameStatus.WaitingForPlayers, stored.Status);
	}

	[Fact]
	public async Task A_host_change_is_refused_when_the_table_stopped_being_the_host_s_while_it_waited()
	{
		// Decided again on the document the change is written to: the sceptre passed meanwhile.
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		var (host, guest) = (table.Seats[0], table.Seats[1]);
		var passed = Between(store, () => ChangeAsync(table, document => document with
		{
			HostId = guest,
			Players = document.Players.Select(seat => seat with { IsHost = seat.Id == guest }).ToList(),
		}));

		await table.As(host).SetTableRules(new SetTableRulesRequest
		{
			GameId = table.GameId, HostId = host,
			RuleValues = new() { ["a-rule"] = JsonSerializer.SerializeToElement(true) },
		});
		await passed();

		Assert.Equal(new[] { "HOST_ONLY" }, InterruptedMatchTests.Errors(table));
		var stored = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(guest, stored.HostId);
		Assert.Null(stored.RuleValues);
	}

	// ── A match going live ───────────────────────────────────────────────────

	[Fact]
	public async Task A_seat_reclaimed_while_a_match_is_being_dealt_keeps_the_secret_it_was_handed()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		// Nobody is connected but the host, so the guest's seat can be reclaimed.
		await table.RestartAsync();
		await LetTheGuestComeBackAsync(table);
		await table.RejoinAsync(table.HostId);
		table.Log.Sent.Clear();
		SeatClaimedResponse? session = null;
		var reclaimed = Between(store, async () => session = await ClaimAsync(table, byAccount: false));

		await table.StartAsync();
		await reclaimed();

		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.True(table.Registry.HasService(table.GameId));
		async Task AssertRunningWithTheSeatReclaimedAsync()
		{
			var stored = (await store.LoadGameAsync(table.GameId))!;
			Assert.Equal(GameStatus.Active, stored.Status);
			Assert.Equal(session!.PlayerSecretId, stored.Players.Single(seat => seat.Id == table.Seats[1]).PlayerSecretId);
		}

		await AssertRunningWithTheSeatReclaimedAsync();
		// Every snapshot of the match is written on top of the cached copy.
		await SayAsync(table);
		await AssertRunningWithTheSeatReclaimedAsync();
	}

	[Fact]
	public async Task A_seat_reclaimed_while_a_match_is_being_restored_keeps_the_secret_it_was_handed()
	{
		var store = new SerialisingStore();
		using var table = await InterruptedMatchTests.LeftBehindAsync(store);
		await LetTheGuestComeBackAsync(table);
		// The host already has its re-entry code, so its join reads the table once and writes nothing.
		await ChangeAsync(table, document => document with
		{
			Players = document.Players.Select(seat => seat.Id == table.HostId ? seat with { RejoinCode = "AAAABBBB" } : seat).ToList(),
		});
		var writes = store.Operations.Count;
		SeatClaimedResponse? session = null;
		var reclaimed = Between(store, async () => session = await ClaimAsync(table, byAccount: true));

		await table.RejoinAsync(table.HostId);
		await reclaimed();

		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.True(table.Registry.HasService(table.GameId));
		// The claim's is the only write so far; the first one the match makes is on its cached copy.
		Assert.Equal(writes + 1, store.Operations.Count);
		await SayAsync(table);
		var stored = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(session!.PlayerSecretId, stored.Players.Single(seat => seat.Id == table.Seats[1]).PlayerSecretId);
		Assert.Equal(2, stored.ChatMessages.Count);
	}

	[Fact]
	public async Task A_table_deleted_while_its_match_was_being_dealt_is_not_brought_back()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		// The start holds the claim, so this deletion cannot keep it out and goes ahead of it.
		var deleted = Between(store, () => table.Registry.DeleteGameAsync(table.GameId));

		await table.StartAsync();
		await deleted();

		Assert.Equal(new[] { "GAME_NOT_FOUND" }, InterruptedMatchTests.Errors(table));
		Assert.Equal(0, InterruptedMatchTests.Count(table, "GameStarted"));
		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));
		Assert.False(table.Registry.HasService(table.GameId));
	}

	// ── A table that is no longer the one the match was dealt from ───────────

	private static JoinGameRequest Sitting(StoredTable table, string name, string token)
		=> new() { GameId = table.GameId, PlayerName = name, PlayerToken = token };

	/// <summary>Nothing of a start that did not go through is left anywhere.</summary>
	private static async Task AssertNothingWasStartedAsync(StoredTable table, SerialisingStore store)
	{
		Assert.Equal(0, InterruptedMatchTests.Count(table, "GameStarted"));
		Assert.Equal(0, InterruptedMatchTests.Count(table, "GameStateChanged"));
		Assert.False(table.Registry.HasService(table.GameId));
		Assert.Null(await store.LoadAsync(table.GameId));
		if (await store.LoadGameAsync(table.GameId) is { } stored)
		{
			Assert.Equal(GameStatus.WaitingForPlayers, stored.Status);
			Assert.Null(stored.GameState);
		}
	}

	/// <summary>The match in play is the match of the seats the document names, in the store and live.</summary>
	private static async Task AssertPlayingWithItsOwnSeatsAsync(StoredTable table, SerialisingStore store)
	{
		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.Equal(1, InterruptedMatchTests.Count(table, "GameStarted"));
		var stored = (await store.LoadGameAsync(table.GameId))!;
		Assert.Equal(GameStatus.Active, stored.Status);
		var seats = stored.Players.Select(seat => seat.Id).Order().ToList();
		Assert.Equal(seats, stored.GameState!.Players.Select(player => player.Id).Order());
		Assert.Equal(seats, table.Live().Players.Select(player => player.Id).Order());
		Assert.Equal(stored.GameState.ContentId, (await store.LoadAsync(table.GameId))!.ContentId);
	}

	[Theory]
	[InlineData("a seat leaves")]
	[InlineData("a seat sits down")]
	public async Task A_match_is_not_started_at_a_table_whose_seats_changed_while_it_was_being_dealt(string change)
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await ChangeAsync(table, document => document with { MaxPlayers = 4 });
		await table.Connect("carla").JoinGameLobby(Sitting(table, "Carla", "triangle"));
		Assert.Empty(InterruptedMatchTests.Errors(table));
		table.Log.Sent.Clear();
		var guest = table.Seats[1];
		var changed = Between(store, () => change == "a seat leaves"
			? table.As(guest).LeaveTable()
			: table.Connect("dario").JoinGameLobby(Sitting(table, "Dario", "star")));

		await table.StartAsync();
		await changed();

		// The host is told, and presses Start again on the table as it is now.
		Assert.Equal(new[] { "TABLE_CHANGED" }, InterruptedMatchTests.Errors(table));
		await AssertNothingWasStartedAsync(table, store);
		var seats = (await store.LoadGameAsync(table.GameId))!.Players;
		Assert.Equal(change == "a seat leaves" ? 2 : 4, seats.Count);
		Assert.Equal(change != "a seat leaves", seats.Any(seat => seat.Id == guest));

		table.Log.Sent.Clear();
		await table.StartAsync();

		await AssertPlayingWithItsOwnSeatsAsync(table, store);
	}

	[Fact]
	public async Task A_match_whose_document_cannot_be_written_leaves_nothing_live()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		store.FailDocumentUpdate = true;

		await table.StartAsync();

		Assert.Equal(new[] { "GAME_START_ERROR" }, InterruptedMatchTests.Errors(table));
		await AssertNothingWasStartedAsync(table, store);

		store.FailDocumentUpdate = false;
		table.Log.Sent.Clear();
		await table.StartAsync();

		await AssertPlayingWithItsOwnSeatsAsync(table, store);
	}

	public static TheoryData<string, string?> ChangesSinceTheDeal => new()
	{
		{ "nothing", null },
		{ "a seat reclaimed", null },
		{ "a line said", null },
		{ "a notice closed", null },
		{ "already playing", "GAME_ALREADY_STARTED" },
		{ "the sceptre passed", "HOST_ONLY" },
		{ "a seat left", "TABLE_CHANGED" },
		{ "a seat sat down", "TABLE_CHANGED" },
		{ "seats swapped", "TABLE_CHANGED" },
		{ "a team changed", "TABLE_CHANGED" },
		{ "the team count changed", "TABLE_CHANGED" },
		{ "a rule changed", "TABLE_CHANGED" },
		{ "the language changed", "TABLE_CHANGED" },
		{ "a bot's strength changed", "TABLE_CHANGED" },
	};

	[Theory]
	[MemberData(nameof(ChangesSinceTheDeal))]
	public void A_start_is_refused_exactly_when_the_table_is_no_longer_what_the_match_was_dealt_from(string change, string? refusal)
	{
		var dealtFrom = new GameDocument
		{
			Id = "game-g", GameId = "g", InviteCode = "INV", Status = GameStatus.WaitingForPlayers, HostId = "ana", MaxPlayers = 4,
			TeamCount = 2, Language = "en",
			RuleValues = new() { ["a-rule"] = JsonSerializer.SerializeToElement(true) },
			Players = new List<LobbyPlayer>
			{
				new() { Id = "ana", Name = "Ana", Token = "circle", IsHost = true, PlayerSecretId = "s1", TeamIndex = 0 },
				new() { Id = "berto", Name = "Berto", Token = "square", PlayerSecretId = "s2", TeamIndex = 1 },
				new() { Id = "bot", Name = "Bot 1", Token = "star", IsBot = true, BotElo = 1200, PlayerSecretId = string.Empty, TeamIndex = 0 },
			},
		};
		LobbyPlayer[] seats = dealtFrom.Players.ToArray();
		List<LobbyPlayer> Seats(params LobbyPlayer[] list) => list.ToList();
		var current = change switch
		{
			"nothing" => dealtFrom with { Players = Seats(seats) },
			"a seat reclaimed" => dealtFrom with { Players = Seats(seats[0], seats[1] with { PlayerSecretId = "new", RejoinCode = "AAAABBBB", UserId = "user-1" }, seats[2]) },
			"a line said" => dealtFrom with { ChatMessages = new List<ChatMessage> { new() { Id = "m", PlayerId = "ana", PlayerName = "Ana", Text = "ready?" } } },
			"a notice closed" => dealtFrom with { InterruptedMatch = new InterruptedMatch { Id = "n", AtUtc = DateTime.UtcNow, PendingFor = new List<string> { "ana" } } },
			"already playing" => dealtFrom with { Status = GameStatus.Active },
			"the sceptre passed" => dealtFrom with { HostId = "berto" },
			"a seat left" => dealtFrom with { Players = Seats(seats[0], seats[2]) },
			"a seat sat down" => dealtFrom with { Players = Seats(seats[0], seats[1], seats[2], new LobbyPlayer { Id = "carla", Name = "Carla", Token = "triangle", PlayerSecretId = "s3" }) },
			"seats swapped" => dealtFrom with { Players = Seats(seats[1], seats[0], seats[2]) },
			"a team changed" => dealtFrom with { Players = Seats(seats[0], seats[1] with { TeamIndex = 0 }, seats[2]) },
			"the team count changed" => dealtFrom with { TeamCount = 3 },
			"a rule changed" => dealtFrom with { RuleValues = new() { ["a-rule"] = JsonSerializer.SerializeToElement(false) } },
			"the language changed" => dealtFrom with { Language = "es" },
			_ => dealtFrom with { Players = Seats(seats[0], seats[1], seats[2] with { BotElo = 1800 }) },
		};

		Assert.Equal(refusal, GameHub.StartRefusal(dealtFrom, current));
	}

	// ── A table deleted while its match is being dealt ───────────────────────

	[Fact]
	public async Task A_start_takes_back_what_it_made_when_the_deletion_that_took_its_table_is_still_running()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		// The deletion begins right after the start has read the table, so the start holds the
		// claim and the deletion sweeps behind it: it looks for a live match (there is none yet),
		// removes the document, and is then held at its second removal of the content until the
		// start has answered.
		var held = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
		var removed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
		store.BeforeDocumentDelete = () =>
		{
			store.DuringContentDelete = async () =>
			{
				store.DuringContentDelete = null;
				removed.SetResult();
				await held.Task;
			};
			return Task.CompletedTask;
		};
		Task<bool>? deletion = null;
		store.AfterNextDocumentRead = async () =>
		{
			deletion = table.Registry.DeleteGameAsync(table.GameId);
			await removed.Task;
		};

		var start = table.StartAsync();
		// A start that waits for that deletion never comes back while it is held.
		await Task.WhenAny(start, Task.Delay(Patience));
		var answered = start.IsCompleted;
		var live = table.Registry.HasService(table.GameId);
		var content = await store.LoadAsync(table.GameId);
		held.SetResult();
		await start;
		Assert.True(await deletion!);

		// By its own hand, before the deletion went on: that one had already looked.
		Assert.True(answered, "the start waited for the deletion");
		Assert.False(live, "the match was still live while the deletion was held");
		Assert.Null(content);
		Assert.Equal(new[] { "GAME_NOT_FOUND" }, InterruptedMatchTests.Errors(table));
		Assert.Null(await store.LoadGameAsync(table.GameId));
		await AssertNothingWasStartedAsync(table, store);
	}
}
