using System.Net;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

namespace CorroServer.Tests;

/// <summary>The browser suite's way to a table whose stored match cannot be restored, over real
/// HTTP and with the server's real registrations.</summary>
public class E2EStrandedMatchEndpointTests
{
	private const string Url = "/e2e/games/g/match/strand";

	private static Task<GameDocument> TableAtRestAsync(WebApplication app)
		=> app.Services.GetRequiredService<IGameRepository>().CreateGameAsync(new GameDocument
		{
			Id = "game-g", GameId = "g", Status = GameStatus.WaitingForPlayers, HostId = "ana", InviteCode = "INV",
			GameType = "chess",
			Players = new List<LobbyPlayer>
			{
				new() { Id = "ana", Name = "Ana", Token = "one", IsHost = true, PlayerSecretId = "ana-secret" },
				new() { Id = "bot", Name = "Bot", Token = "two", IsBot = true, PlayerSecretId = "bot-secret" },
			},
		});

	[Fact]
	public Task A_table_at_rest_is_left_with_a_match_that_cannot_be_restored()
		=> E2EChessEndpointsTests.WithServerAsync(async (app, http) =>
		{
			var repository = app.Services.GetRequiredService<IGameRepository>();
			var registry = app.Services.GetRequiredService<GameSessionRegistry>();
			Assert.Equal(HttpStatusCode.NotFound, (await http.PostAsync(Url, null)).StatusCode);
			await TableAtRestAsync(app);

			var answer = await http.PostAsync(Url, null);

			Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
			Assert.Equal("""{"stranded":true}""", await answer.Content.ReadAsStringAsync());
			var stranded = (await repository.LoadGameAsync("g"))!;
			Assert.Equal(GameStatus.Active, stranded.Status);
			// It names content, as a match of the previous release does, and none is stored.
			Assert.Equal(32, stranded.GameState!.ContentId!.Length);
			Assert.Null(await app.Services.GetRequiredService<IMatchContentStore>().LoadAsync("g"));
			Assert.Equal("chess", stranded.GameState.GameType);
			Assert.Equal(new[] { "ana", "bot" }, stranded.GameState.Players.Select(seat => seat.Id));
			Assert.False(registry.HasService("g"));
			// Every reader of a running table copes with it: the lobby row and what clients are sent.
			Assert.Equal(GameStatus.Active, TableSummary.Of(stranded).Status);
			Assert.Equal(2, stranded.Sanitized().Players.Count);

			// A second call finds a table that is no longer at rest.
			Assert.Equal(HttpStatusCode.BadRequest, (await http.PostAsync(Url, null)).StatusCode);

			// And it is exactly what the server gives up on when a seat opens it.
			Assert.Null(await registry.RestoreStoredMatchAsync(stranded));
			var rested = (await registry.AbandonStoredMatchAsync("g", stranded.GameState.ContentId))!;
			Assert.Equal(GameStatus.WaitingForPlayers, rested.Status);
			Assert.Equal(new[] { "ana" }, rested.InterruptedMatch!.PendingFor);
		});

	[Fact]
	public Task A_table_with_a_live_match_is_not_stranded()
		=> E2EChessEndpointsTests.WithServerAsync(async (app, http) =>
		{
			var table = await TableAtRestAsync(app);
			var registry = app.Services.GetRequiredService<GameSessionRegistry>();
			registry.RegisterService("g", app.Services.GetRequiredService<IGameServiceFactory>().Create());

			Assert.Equal(HttpStatusCode.BadRequest, (await http.PostAsync(Url, null)).StatusCode);

			var stored = (await app.Services.GetRequiredService<IGameRepository>().LoadGameAsync("g"))!;
			Assert.Equal(table.Status, stored.Status);
			Assert.Null(stored.GameState);
		});
}
