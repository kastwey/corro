using System.Text.Json;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// The lobby's cross-partition lookups answer with a <see cref="TableSummary"/>, never with the
/// stored document. These pin what a summary carries, that it names every seat exactly as the
/// document would, that it cannot carry a match, a chat or a credential, and that the in-memory
/// repository answers each lookup the way the Cosmos one does (the emulator half of that is in
/// <see cref="CosmosGameRepositoryIntegrationTests"/>, against the same fixture).
/// </summary>
public class TableSummaryTests
{
	/// <summary>Bytes of board art, chat and deck memory a fixture table carries around.</summary>
	internal const int HeavyPayloadBytes = 100_000;

	/// <summary>The most a summary of that fixture may weigh, as JSON.</summary>
	internal const int SummaryBudgetBytes = 4_000;

	/// <summary>
	/// A table with every summarised field away from its default, and everything a summary must
	/// NOT carry made heavy: a running match with board art, a finished match, a full chat and a
	/// deck memory. Two seats, both with credentials; the host's belongs to an account.
	/// </summary>
	internal static GameDocument HeavyTable(
		string gameId,
		string inviteCode = "INVAAA",
		string hostUserId = "user-ana",
		string hostRejoinCode = "AAAABBBB",
		string guestRejoinCode = "CCCCDDDD",
		DateTime? lastUpdated = null)
	{
		var art = new string('M', 500);
		var match = new GameState
		{
			GameType = "property",
			CurrentTurn = "host",
			Players = new List<Player>
			{
				TestFixtures.NewPlayer("host", token: "match-star"),
				TestFixtures.NewPlayer("p2", token: "match-moon"),
			},
			Squares = Enumerable.Range(0, HeavyPayloadBytes / art.Length)
				.Select(index => new Square { Id = index, Name = art })
				.ToList(),
		};

		return new GameDocument
		{
			Id = $"game-{gameId}",
			GameId = gameId,
			Status = GameStatus.Active,
			HostId = "host",
			InviteCode = inviteCode,
			MaxPlayers = 6,
			Board = "Harbour",
			Language = "es",
			ContentLanguages = new List<string> { "en", "es" },
			PackageToken = $"token-{gameId}",
			GameType = "property",
			ShippedBoardId = "harbour",
			PackageBlobKey = $"blob-{gameId}",
			TeamCount = 2,
			RuleValues = new Dictionary<string, JsonElement>
			{
				["doubleGoSalary"] = JsonSerializer.SerializeToElement(true),
			},
			CreatedAt = new DateTime(2026, 5, 1, 10, 0, 0, DateTimeKind.Utc),
			LastUpdated = lastUpdated ?? new DateTime(2026, 5, 2, 10, 0, 0, DateTimeKind.Utc),
			Players = new List<LobbyPlayer>
			{
				new()
				{
					Id = "host", Name = "Ana", Token = "star", SeatId = "north", IsHost = true, IsReady = true,
					TeamIndex = 0, PlayerSecretId = "secret-ana", RejoinCode = hostRejoinCode, UserId = hostUserId,
				},
				new()
				{
					Id = "p2", Name = "Berto", Token = "moon", SeatId = "south", IsReady = true,
					TeamIndex = 1, PlayerSecretId = "secret-berto", RejoinCode = guestRejoinCode,
				},
			},
			Invitations = new List<TableInvitation>
			{
				new()
				{
					UserId = "user-carla", Handle = "carla", InvitedBy = "ana",
					InvitedAtUtc = new DateTime(2026, 5, 1, 11, 0, 0, DateTimeKind.Utc),
				},
			},
			JoinRequests = new List<TableJoinRequest>
			{
				new()
				{
					UserId = "user-dani", Handle = "dani",
					RequestedAtUtc = new DateTime(2026, 5, 1, 12, 0, 0, DateTimeKind.Utc),
				},
			},
			GameState = match,
			LastMatch = match,
			MatchesPlayed = 3,
			ChatMessages = Enumerable.Range(0, 200)
				.Select(index => new ChatMessage { Id = $"m{index}", PlayerId = "host", PlayerName = "Ana", Text = art })
				.ToList(),
			DealtCards = new Dictionary<string, List<string>>
			{
				["property:es"] = Enumerable.Range(0, 200).Select(index => $"card-{index}").ToList(),
			},
		};
	}

	internal static string Json(object value) => JsonSerializer.Serialize(value);

	/// <summary>
	/// A lookup's answer is exactly the summary of the stored table: nothing missing, which is
	/// what catches a field left out of a projection, and nothing extra.
	/// </summary>
	internal static void AssertSummarises(GameDocument stored, TableSummary? found)
	{
		Assert.NotNull(found);
		Assert.Equal(Json(TableSummary.Of(stored)), Json(found));
	}

	[Fact]
	public void A_summary_carries_what_a_lobby_row_reads_and_none_of_the_weight()
	{
		var table = HeavyTable("g1");

		var summary = TableSummary.Of(table);

		Assert.True(Json(table).Length > HeavyPayloadBytes);
		Assert.True(Json(summary).Length < SummaryBudgetBytes, $"a summary weighed {Json(summary).Length} bytes");
		Assert.Equal("g1", summary.GameId);
		Assert.Equal(GameStatus.Active, summary.Status);
		Assert.Equal("Harbour", summary.Board);
		Assert.Equal("harbour", summary.ShippedBoardId);
		Assert.Equal(new[] { "Ana", "Berto" }, summary.Players.Select(seat => seat.Name));
		Assert.Equal("user-ana", summary.Players[0].UserId);
		Assert.Equal("carla", Assert.Single(summary.Invitations).Handle);
		Assert.Equal("dani", Assert.Single(summary.JoinRequests).Handle);
		Assert.True(summary.MatchRunning);
		Assert.Equal(new[] { "match-star", "match-moon" }, summary.MatchSeats.Select(seat => seat.Token));
	}

	/// <summary>
	/// The regression guard for the whole change: the type a cross-partition lookup returns has
	/// nowhere to put a match, a chat, a deck memory or a seat's credentials. If one of these is
	/// ever added, the lookups are reading whole documents again.
	/// </summary>
	[Fact]
	public void A_summary_has_no_member_that_could_hold_a_match_a_chat_or_a_credential()
	{
		var forbiddenTypes = new[]
		{
			typeof(GameState), typeof(ChatMessage), typeof(GameDocument), typeof(LobbyPlayer), typeof(Player), typeof(Square),
		};
		var forbiddenNames = new[]
		{
			nameof(GameDocument.GameState), nameof(GameDocument.LastMatch), nameof(GameDocument.ChatMessages),
			nameof(GameDocument.DealtCards), nameof(LobbyPlayer.PlayerSecretId), nameof(LobbyPlayer.RejoinCode),
		};

		foreach (var type in new[] { typeof(TableSummary), typeof(TableSeat), typeof(MatchSeat), typeof(RejoinSeat) })
		{
			foreach (var property in type.GetProperties())
			{
				Assert.DoesNotContain(property.Name, forbiddenNames);
				var carried = property.PropertyType.IsGenericType
					? property.PropertyType.GetGenericArguments()
					: new[] { property.PropertyType };
				Assert.DoesNotContain(carried, candidate => forbiddenTypes.Contains(candidate));
			}
		}

		Assert.Equal(new[] { "Id", "Token" }, typeof(MatchSeat).GetProperties().Select(property => property.Name).Order());
	}

	[Theory]
	[InlineData(GameStatus.WaitingForPlayers, 2, true)]
	[InlineData(GameStatus.WaitingForPlayers, 1, false)]
	[InlineData(GameStatus.Active, 6, false)]
	public void A_summary_has_room_exactly_when_its_table_does(GameStatus status, int maxPlayers, bool hasRoom)
	{
		var table = HeavyTable("g1") with { Status = status, MaxPlayers = maxPlayers, Players = HeavyTable("g1").Players.Take(1).ToList() };

		Assert.Equal(hasRoom, table.HasRoom);
		Assert.Equal(table.HasRoom, TableSummary.Of(table).HasRoom);
	}

	[Fact]
	public void A_summary_names_a_chosen_token_as_the_table_does()
	{
		var table = HeavyTable("g1");
		var summary = TableSummary.Of(table);

		// The token the player chose in the lobby, not the one the match happens to hold.
		Assert.Equal(table.Players.Select(table.TokenOf), summary.Players.Select(summary.TokenOf));
		Assert.Equal(new[] { "star", "moon" }, summary.Players.Select(summary.TokenOf));
	}

	private static GameDocument ChessTable(string white, bool playing)
	{
		var players = new List<LobbyPlayer>
		{
			new() { Id = "host", Name = "Ana", Token = "one", IsHost = true, PlayerSecretId = "s1" },
			new() { Id = "guest", Name = "Berto", Token = "two", PlayerSecretId = "s2" },
		};
		return new GameDocument
		{
			Id = "game-chess", GameId = "chess", Status = playing ? GameStatus.Active : GameStatus.WaitingForPlayers,
			HostId = "host", InviteCode = "CHESS1", GameType = "chess", MaxPlayers = 2, Players = players,
			RuleValues = new Dictionary<string, JsonElement> { ["chessWhite"] = JsonSerializer.SerializeToElement(white) },
			// The guest plays White in the running match whatever the rule says, which is the case
			// only the match can answer.
			GameState = playing
				? new GameState
				{
					GameType = "chess",
					Chess = ChessRulebook.CreateInitialState("guest", "host"),
					Players = new List<Player>
					{
						TestFixtures.NewPlayer("guest", token: ChessFamily.WhiteToken),
						TestFixtures.NewPlayer("host", token: ChessFamily.BlackToken),
					},
				}
				: null,
		};
	}

	[Theory]
	[InlineData("host", false)]
	[InlineData("guest", false)]
	[InlineData("random", false)]
	[InlineData("host", true)]
	public void A_summary_names_a_family_decided_seat_as_the_table_does(string white, bool playing)
	{
		var table = ChessTable(white, playing);
		var summary = TableSummary.Of(table);
		var family = GameFamilies.For("chess");

		Assert.Equal(table.Players.Select(table.TokenOf), summary.Players.Select(summary.TokenOf));
		Assert.Equal(family.SeatToken(table, null), family.SeatToken(summary, null));
		if (playing)
		{
			Assert.Equal(
				new[] { ChessFamily.BlackToken, ChessFamily.WhiteToken },
				summary.Players.Select(summary.TokenOf));
		}
	}

	// ── the in-memory repository answers like the Cosmos one ─────────────────

	[Fact]
	public async Task An_invite_code_finds_the_summary_of_its_table_only()
	{
		var repo = new InMemoryGameRepository();
		var first = await repo.CreateGameAsync(HeavyTable("g1", inviteCode: "AAAAAA"));
		await repo.CreateGameAsync(HeavyTable("g2", inviteCode: "BBBBBB", hostRejoinCode: "EEEEFFFF", guestRejoinCode: "GGGGHHHH"));

		AssertSummarises(first, await repo.GetByInviteCodeAsync("AAAAAA"));
		Assert.Null(await repo.GetByInviteCodeAsync("ZZZZZZ"));
	}

	[Fact]
	public async Task A_rejoin_code_finds_its_table_and_names_the_seat_it_opens()
	{
		var repo = new InMemoryGameRepository();
		var table = await repo.CreateGameAsync(HeavyTable("g1"));

		var host = await repo.GetByRejoinCodeAsync("AAAABBBB");
		var guest = await repo.GetByRejoinCodeAsync("CCCCDDDD");

		AssertSummarises(table, host?.Table);
		Assert.Equal("host", host!.PlayerId);
		Assert.Equal("p2", guest!.PlayerId);
		Assert.Null(await repo.GetByRejoinCodeAsync("NOPE9999"));
	}

	[Fact]
	public async Task An_account_lists_the_tables_it_sits_at_latest_first_and_capped()
	{
		var repo = new InMemoryGameRepository();
		// The repository stamps LastUpdated on a write, so the order is the order of the updates.
		await repo.CreateGameAsync(HeavyTable("old", inviteCode: "OLD111"));
		await repo.CreateGameAsync(HeavyTable("new", inviteCode: "NEW111"));
		await repo.CreateGameAsync(HeavyTable("other", inviteCode: "OTH111", hostUserId: "user-zoe"));
		var older = await repo.UpdateGameAsync((await repo.LoadGameAsync("old"))!);
		await Task.Delay(5);
		var newer = await repo.UpdateGameAsync((await repo.LoadGameAsync("new"))!);

		var all = await repo.GetGamesForUserAsync("user-ana", 10);
		var capped = await repo.GetGamesForUserAsync("user-ana", 1);

		Assert.Equal(new[] { "new", "old" }, all.Select(table => table.GameId));
		AssertSummarises(newer, all[0]);
		AssertSummarises(older, all[1]);
		Assert.Equal("new", Assert.Single(capped).GameId);
		Assert.Empty(await repo.GetGamesForUserAsync("user-nobody", 10));
	}

	[Fact]
	public async Task A_table_is_found_by_whom_it_invited_and_by_who_asked_to_join()
	{
		var repo = new InMemoryGameRepository();
		var table = await repo.CreateGameAsync(HeavyTable("g1"));

		AssertSummarises(table, Assert.Single(await repo.GetTablesInvitingUserAsync("user-carla", 10)));
		AssertSummarises(table, Assert.Single(await repo.GetTablesInvitingUserAsync("user-dani", 10)));
		// Sitting at a table is not being asked to it.
		Assert.Empty(await repo.GetTablesInvitingUserAsync("user-ana", 10));
		Assert.Empty(await repo.GetTablesInvitingUserAsync("user-carla", 0));
	}

	[Fact]
	public async Task Moving_an_accounts_seats_rewrites_whole_tables_and_loses_nothing()
	{
		var repo = new InMemoryGameRepository();
		await repo.CreateGameAsync(HeavyTable("g1"));

		Assert.Equal(1, await TestFixtures.TablesOver(repo).ReassignSeatsAsync("user-ana", "user-eva"));

		var stored = (await repo.LoadGameAsync("g1"))!;
		Assert.Equal("user-eva", stored.Players[0].UserId);
		Assert.Equal("secret-ana", stored.Players[0].PlayerSecretId);
		Assert.NotNull(stored.GameState);
		Assert.Equal(200, stored.ChatMessages.Count);
		Assert.Equal("g1", Assert.Single(await repo.GetGamesForUserAsync("user-eva", 10)).GameId);
	}
}
