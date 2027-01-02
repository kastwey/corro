using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Tests.Doubles;

namespace CorroServer.Tests;

/// <summary>
/// The stores find a table by its id and by its document's id ("game-" in front of it) alike, so
/// a caller may send either. Everything the server keeps per table outside a store (the gate its
/// document is written under, the claim to start it, its live match, its cached document, its
/// connections) must still be ONE table's: kept under whatever the caller sent, the same table
/// was two, and every exclusion between the two was none.
/// </summary>
public class TableIdSpellingTests
{
	private static string Prefixed(StoredTable table) => "game-" + table.GameId;

	private static string Secret(string seat) => seat + "-secret";

	[Fact]
	public async Task A_lost_match_is_ended_once_however_the_arriving_seats_spell_the_table_s_id()
	{
		for (var round = 0; round < 40; round++)
		{
			var store = new SerialisingStore();
			using var table = await InterruptedMatchTests.LeftBehindAsync(store);
			await store.DeleteAsync(table.GameId);
			var (host, guest) = (table.Seats[0], table.Seats[1]);
			using var together = new Barrier(2);

			await Task.WhenAll(
				Task.Run(async () =>
				{
					together.SignalAndWait();
					await table.As(host).JoinGameWithAuth(Prefixed(table), host, Secret(host));
				}),
				Task.Run(async () =>
				{
					together.SignalAndWait();
					await table.As(guest).JoinGameWithAuth(table.GameId, guest, Secret(guest));
				}));

			Assert.Empty(InterruptedMatchTests.Errors(table));
			Assert.Equal(1, InterruptedMatchTests.Count(table, "MatchEnded"));
			Assert.Equal(2, InterruptedMatchTests.Count(table, "LobbyState"));
			var notice = (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!;
			Assert.Equal(table.Seats, notice.PendingFor);
			Assert.All(table.Log.Payloads<GameDocument>("LobbyState"),
				seated => Assert.Equal(notice.Id, seated.InterruptedMatch!.Id));
			// Both are seated at the one table there is, and it has one gate.
			Assert.Equal(table.Seats.Take(2).Order(), table.Registry.ConnectedPlayerIds(table.GameId).Order());
			Assert.Equal(2, table.Registry.LobbyConnectionIds(table.GameId).Count);
			Assert.Empty(table.Registry.GameConnectionIds(Prefixed(table)));
			Assert.Equal(1, table.Registry.DocumentGateCount);

			// Each closes the notice from the connection it arrived on.
			await table.As(host).AcknowledgeInterruptedMatch(notice.Id);
			Assert.Equal(new[] { guest }, (await store.LoadGameAsync(table.GameId))!.InterruptedMatch!.PendingFor);
			await table.As(guest).AcknowledgeInterruptedMatch(notice.Id);
			Assert.Null((await store.LoadGameAsync(table.GameId))!.InterruptedMatch);
		}
	}

	[Fact]
	public async Task A_seat_arriving_under_the_document_s_id_joins_the_match_already_restored()
	{
		// Looked for under the other spelling, the match the first seat had just restored was
		// not there, so the second seat restored it again: two live copies of one match.
		var store = new SerialisingStore();
		using var table = await InterruptedMatchTests.LeftBehindAsync(store);
		var (host, guest) = (table.Seats[0], table.Seats[1]);
		await table.As(host).JoinGameWithAuth(table.GameId, host, Secret(host));
		Assert.True(table.Registry.HasService(table.GameId));

		await table.As(guest).JoinGameWithAuth(Prefixed(table), guest, Secret(guest));

		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.Equal(0, InterruptedMatchTests.Count(table, "MatchEnded"));
		Assert.Equal(2, InterruptedMatchTests.Count(table, "GameStateChanged"));
		Assert.False(table.Registry.HasService(Prefixed(table)));
		Assert.Equal(GameStatus.Active, (await store.LoadGameAsync(table.GameId))!.Status);
		Assert.Equal(table.Seats.Take(2).Order(), table.Registry.ConnectedPlayerIds(table.GameId).Order());
	}

	[Fact]
	public async Task A_chat_line_sent_under_the_document_s_id_is_written_on_the_live_table_s_cached_copy()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await table.StartAsync();

		await table.As(table.HostId).SendChatMessage(new GameHub.SendChatRequest
		{
			GameId = Prefixed(table), PlayerId = table.HostId, PlayerSecretId = Secret(table.HostId), Text = "hello",
		});

		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.False(table.Registry.TryGetDocument(Prefixed(table), out _));
		Assert.True(table.Registry.TryGetDocument(table.GameId, out var cached));
		Assert.Single(cached.ChatMessages);
		// The next snapshot is written on top of that copy: the line is still there after it.
		Assert.True(await table.PlayAsync(1) > 0);
		await table.FlushAsync();
		Assert.Single((await store.LoadGameAsync(table.GameId))!.ChatMessages);
	}

	[Fact]
	public async Task No_way_into_a_table_keeps_it_under_the_document_s_id()
	{
		var store = new SerialisingStore();
		using var table = await StoredTable.CreateAsync("four-colours", store);
		await table.RestartAsync();
		var (host, guest) = (table.Seats[0], table.Seats[1]);
		// The table's own gate exists: anything kept under another spelling would be a second one.
		await table.Registry.AppendChatMessageAsync(table.GameId,
			new ChatMessage { Id = "m1", PlayerId = host, PlayerName = "Player 0", Text = "first" });
		Assert.Equal(1, table.Registry.DocumentGateCount);

		var reconnected = await table.As(host).ReconnectLobby(Prefixed(table), host, Secret(host));
		Assert.Equal(table.GameId, reconnected.GameId);
		Assert.Equal(new[] { host }, table.Registry.ConnectedPlayerIds(table.GameId));
		Assert.Contains(StoredTable.ConnectionOf(host), table.Registry.LobbyConnectionIds(table.GameId));

		// Refused (the table is full), and decided under the table's own gate all the same.
		await table.Connect("a-newcomer").JoinGameLobby(
			new JoinGameRequest { GameId = Prefixed(table), PlayerName = "Carla", PlayerToken = "none" });
		Assert.Equal(new[] { "GAME_FULL" }, InterruptedMatchTests.Errors(table));
		table.Log.Sent.Clear();

		await table.As(host).SendChatMessage(new GameHub.SendChatRequest
		{
			GameId = Prefixed(table), PlayerId = host, PlayerSecretId = Secret(host), Text = "second",
		});
		Assert.Equal(2, (await store.LoadGameAsync(table.GameId))!.ChatMessages.Count);

		Assert.Equal(1, await table.Connect("guest-browser", "user-guest").AdoptSeats(new List<SeatAdoption>
		{
			new() { GameId = Prefixed(table), PlayerId = guest, PlayerSecretId = Secret(guest) },
		}));
		Assert.Equal("DECLINED", (await table.Connect("guest-browser", "user-guest")
			.DeclineTableInvitation(new GameHub.TableAnswerRequest { GameId = Prefixed(table) })).Outcome);
		var claimed = await table.Connect("guest-new-device", "user-guest").ClaimSeatAsAccount(Prefixed(table));
		Assert.Equal(table.GameId, claimed.GameId);
		Assert.Equal(claimed.PlayerSecretId,
			(await store.LoadGameAsync(table.GameId))!.Players.Single(seat => seat.Id == guest).PlayerSecretId);

		await table.Connect("guest-new-device").LeaveTableFromLobby(Prefixed(table), guest, claimed.PlayerSecretId);
		Assert.DoesNotContain((await store.LoadGameAsync(table.GameId))!.Players, seat => seat.Id == guest);
		Assert.Empty(InterruptedMatchTests.Errors(table));
		Assert.Equal(1, table.Registry.DocumentGateCount);
		Assert.Empty(table.Registry.GameConnectionIds(Prefixed(table)));
		Assert.Empty(table.Registry.LobbyConnectionIds(Prefixed(table)));

		await table.As(host).DeleteGameLobby(Prefixed(table), host, Secret(host));
		Assert.Null(await store.LoadGameAsync(table.GameId));
		Assert.Empty(table.Registry.ConnectedPlayerIds(table.GameId));
		Assert.Equal(0, table.Registry.DocumentGateCount);
	}
}
