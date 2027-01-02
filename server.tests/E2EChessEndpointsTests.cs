using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using CorroServer.Extensions;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Chess;
using CorroServer.Services.Rules;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;

namespace CorroServer.Tests;

/// <summary>The chess half of the browser suite's control panel, over real HTTP and with the
/// server's real registrations.</summary>
public class E2EChessEndpointsTests
{
	internal static async Task WithServerAsync(Func<WebApplication, HttpClient, Task> test)
	{
		var builder = WebApplication.CreateBuilder();
		builder.WebHost.UseUrls("http://127.0.0.1:0");
		builder.Services.AddCorroServices(builder.Configuration);
		builder.Services.AddE2ETestMode();
		await using var app = builder.Build();
		app.MapE2ETestEndpoints();
		await app.StartAsync();
		using var http = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
		await test(app, http);
	}

	private static async Task<JsonElement> JsonAsync(HttpResponseMessage response)
	{
		Assert.Equal(HttpStatusCode.OK, response.StatusCode);
		return await response.Content.ReadFromJsonAsync<JsonElement>();
	}

	private static async Task<IGameService> StartMatchAsync(WebApplication app)
	{
		var service = app.Services.GetRequiredService<IGameServiceFactory>().Create();
		await service.InitializeFromDefinitionAsync(new List<Player>
		{
			new() { Id = "ana", Name = "Ana", Token = "one" },
			new() { Id = "bot", Name = "Bot", Token = "two", IsBot = true, BotElo = 1730 },
		}, new GameDefinition { Manifest = new Manifest { GameType = "chess" } });
		app.Services.GetRequiredService<GameSessionRegistry>().RegisterService("g", service);
		app.Services.GetRequiredService<BotDriver>().Attach("g", service);
		return service;
	}

	[Fact]
	public Task A_scripted_reply_is_played_by_the_bot_and_its_strength_can_be_read_back()
		=> WithServerAsync(async (app, http) =>
		{
			var queued = await JsonAsync(await http.PostAsJsonAsync("/e2e/chess/moves", new { moves = new[] { "e7e5", "b8c6" } }));
			Assert.Equal(2, queued.GetProperty("pending").GetInt32());
			var service = await StartMatchAsync(app);
			await service.ExecuteCommandAsync(new ChessMoveCommand { PlayerId = "ana", Move = "e2e4", Ply = 0 });
			for (var i = 0; i < 500 && service.GameState!.Chess!.Moves.Count < 2; i++)
			{
				await Task.Delay(20);
			}

			Assert.Equal("e7e5", service.GameState!.Chess!.Moves[^1].Uci);
			var last = await JsonAsync(await http.GetAsync("/e2e/chess/last-request"));
			Assert.Equal(1730, last.GetProperty("elo").GetInt32());
			Assert.Equal("e2e4", last.GetProperty("moves")[0].GetString());
			Assert.Equal((1, 0), (last.GetProperty("pending").GetInt32(), last.GetProperty("unscripted").GetInt32()));

			await JsonAsync(await http.PostAsync("/e2e/reset", null));
			last = await JsonAsync(await http.GetAsync("/e2e/chess/last-request"));
			Assert.Equal(0, last.GetProperty("pending").GetInt32());
			Assert.Equal(JsonValueKind.Null, last.GetProperty("elo").ValueKind);
		});

	[Fact]
	public Task A_match_can_be_put_in_any_playable_position()
		=> WithServerAsync(async (app, http) =>
		{
			const string Url = "/e2e/games/g/chess/position";
			const string Promotion = "7k/8/8/8/8/8/p7/7K b - - 0 40";
			Assert.Equal(HttpStatusCode.NotFound, (await http.PostAsJsonAsync(Url, new { fen = Promotion })).StatusCode);

			var service = await StartMatchAsync(app);
			await JsonAsync(await http.PostAsJsonAsync("/e2e/chess/moves", new { moves = new[] { "a2a1q" } }));
			var notified = 0;
			service.OnGameStateChanged += _ => { notified++; return Task.CompletedTask; };
			var answer = await JsonAsync(await http.PostAsJsonAsync(Url, new { fen = Promotion }));

			Assert.Equal("bot", answer.GetProperty("turn").GetString());
			Assert.True(notified >= 1);
			var chess = service.GameState!.Chess!;
			Assert.Equal(("ana", "bot", Promotion), (chess.WhitePlayerId, chess.BlackPlayerId, chess.StartFen));
			// It is a live position: the bot whose turn it became plays on from it.
			// The turn passes last, so it is what says the reply is complete, not only recorded.
			for (var i = 0; i < 500 && service.GameState.CurrentTurn != "ana"; i++)
			{
				await Task.Delay(20);
			}

			Assert.Equal("q", Assert.Single(chess.Moves).Promotion);
			Assert.Equal("ana", service.GameState.CurrentTurn);

			// Nonsense and finished positions are refused, and leave the match alone.
			foreach (var bad in new[] { "nonsense", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1" })
			{
				Assert.Equal(HttpStatusCode.BadRequest, (await http.PostAsJsonAsync(Url, new { fen = bad })).StatusCode);
			}

			Assert.Same(chess, service.GameState.Chess);
		});

	[Fact]
	public async Task In_production_the_driver_plays_chess_with_the_real_engine_service()
	{
		var builder = WebApplication.CreateBuilder();
		builder.Configuration["ChessEngine:Path"] = "/nowhere/stockfish";
		builder.Configuration["ChessEngine:MoveTimeMs"] = "50";
		builder.Services.AddCorroServices(builder.Configuration);
		await using var app = builder.Build();

		Assert.IsType<UciChessEngine>(app.Services.GetRequiredService<IChessEngine>());
		Assert.Same(app.Services.GetRequiredService<IBotPolicy>(), app.Services.GetRequiredService<BotDriver>().PolicyFor("chess"));
		// The rest of the families keep the registry's policies.
		Assert.Same(BotPolicies.For("track"), app.Services.GetRequiredService<BotDriver>().PolicyFor("track"));
	}
}
