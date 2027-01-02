using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Accounts;
using CorroServer.Services.Chess;
using CorroServer.Hubs;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;
using CorroServer.Services.Voice;

namespace CorroServer.Extensions;

/// <summary>
/// Deterministic test mode for the Playwright end-to-end suite. Active ONLY when the server
/// runs with <c>ASPNETCORE_ENVIRONMENT=E2E</c> — neither the registrations nor the endpoints
/// exist in any other environment.
///
/// In this mode the whole game is scripted: dice and other random values come from a queue the
/// suite fills over <c>POST /e2e/random</c>, decks keep their cards.json order, the turn order
/// keeps the join order, and persistence is forced in-memory so runs are hermetic (no Cosmos,
/// even if the machine has a connection string configured). An unscripted roll fails loudly —
/// a test that forgot to script a value is broken, and must never get real randomness.
/// </summary>
public static class E2EExtensions
{
	/// <summary>Payload for <c>POST /e2e/random</c>: raw values consumed in order by the dice rolls.</summary>
	public sealed record E2ERandomScript(int[] Values);

	/// <summary>Payload for <c>POST /e2e/chess/moves</c>: the engine's next replies in UCI notation,
	/// and its opinion of the position in centipawns for the side to move (draw offers read it).</summary>
	public sealed record E2EChessScript(string[] Moves, int Score = 0);

	/// <summary>Payload for <c>POST /e2e/games/{id}/chess/position</c>.</summary>
	public sealed record E2EChessPosition(string Fen);
	public sealed record E2EChessClock(int WhiteMs, int BlackMs);

	/// <summary>
	/// Overrides the production randomness/persistence with the deterministic E2E doubles.
	/// Call AFTER <see cref="ServiceCollectionExtensions.AddCorroServices"/> (last registration wins).
	/// </summary>
	public static IServiceCollection AddE2ETestMode(this IServiceCollection services, string? packagesRoot = null)
	{
		services.AddSingleton<ScriptedRandomSource>();
		// The suite drives hundreds of tables from one address in minutes, which is exactly the
		// pattern the limits exist to stop. They are proven by their own unit tests instead.
		services.Configure<CorroServer.Services.Security.RateLimitOptions>(limits => limits.Enabled = false);
		// Likewise the stagings a caller may leave waiting: the suite abandons far more of them
		// from one address than any player would (their caps have their own unit tests).
		services.AddSingleton(new CorroServer.Services.Corro.PackageStagingLimits
		{
			MaxPendingUploads = 100_000, MaxPendingUploadsPerCaller = 100_000,
			MaxPendingShipped = 100_000, MaxPendingShippedPerCaller = 100_000,
		});
		services.AddSingleton<IRandomSource>(sp => sp.GetRequiredService<ScriptedRandomSource>());
		// Hermetic persistence: never touch Cosmos from an E2E run.
		services.AddSingleton<IGameRepository, InMemoryGameRepository>();
		// Voice UI/authorization must be covered without an external SFU or microphone. The
		// browser suite injects its transport; this server double supplies harmless credentials
		// and records no media, network traffic or state.
		services.AddSingleton<ILiveKitVoiceService, E2ELiveKitVoiceService>();
		// Bots act almost instantly: the humanizing pause would only slow the suite down.
		services.AddSingleton(new CorroServer.Services.Bots.BotOptions
		{
			ActionDelay = TimeSpan.FromMilliseconds(50),
		});
		// Nor is there a break between rounds, except in the scenario that asks for it.
		services.AddSingleton(new RoundBreakOptions { Duration = TimeSpan.Zero });
		// No chess engine process either: its replies are queued like the dice.
		services.AddSingleton<ScriptedChessEngine>();
		services.AddSingleton<IChessEngine>(sp => sp.GetRequiredService<ScriptedChessEngine>());
		// A sign-in provider the browser suite can actually complete. It replaces only the trip to
		// the provider's own consent screen: the route, the account resolution, the session cookie
		// and every client state are the real ones, so the accessibility audit sees the real UI.
		// Registered here means it exists ONLY under ASPNETCORE_ENVIRONMENT=E2E.
		services.AddSingleton(new AuthProviderCatalog(
			new[] { new AuthProviderDescriptor(AuthProviders.E2E, IsTestDouble: true) }));
		// Accounts must not survive between E2E runs either.
		services.AddSingleton<IUserRepository, InMemoryUserRepository>();

		// Merge E2E-only shipped packages from outside server/Packages. They exercise listing,
		// unlock, staging, persistence and play without entering production publish artifacts.
		if (!string.IsNullOrWhiteSpace(packagesRoot))
		{
			services.AddSingleton<ShippedPackageProvider>(_ => new ShippedPackageProvider(
				additionalPackagesDirs: new[] { packagesRoot }));
		}
		return services;
	}

	private sealed class E2ELiveKitVoiceService : ILiveKitVoiceService
	{
		public bool IsConfigured => true;

		public VoiceJoinCredentials CreateJoinCredentials(
			string roomName,
			string participantId,
			string participantName)
			=> new("wss://voice.e2e.invalid", $"e2e-{roomName}-{participantId}");

		public Task<bool> MuteParticipantAsync(string roomName, string participantId)
			=> Task.FromResult(true);

		public Task DeleteRoomAsync(string roomName) => Task.CompletedTask;
	}

	/// <summary>Maps the test-only control endpoints the Playwright suite drives the script with.</summary>
	public static WebApplication MapE2ETestEndpoints(this WebApplication app)
	{
		// Enqueue the next raw random values (e.g. [3,4] for a two-dice roll). Returns the pending count so a test
		// can assert its script was consumed.
		app.MapPost("/e2e/random", (E2ERandomScript script, ScriptedRandomSource rng) =>
		{
			rng.Enqueue(script.Values);
			return Results.Ok(new { pending = rng.PendingCount });
		});

		// Drop any unconsumed values (between tests, so one test's leftovers can't leak).
		app.MapPost("/e2e/reset", (ScriptedRandomSource rng, ScriptedChessEngine chessEngine, RoundBreakOptions roundBreak) =>
		{
			roundBreak.Duration = TimeSpan.Zero;
			rng.Reset();
			chessEngine.Reset();
			return Results.Ok(new { pending = rng.PendingCount });
		});

		// The break between two rounds, for the scenarios about it. A reset takes it away again.
		app.MapPost("/e2e/round-break/{seconds:int}", (int seconds, RoundBreakOptions roundBreak) =>
		{
			roundBreak.Duration = TimeSpan.FromSeconds(seconds);
			return Results.Ok(new { seconds });
		});

		// Queue the chess bot's next replies ("e7e5"). Script them BEFORE handing it the turn.
		app.MapPost("/e2e/chess/moves", (E2EChessScript script, ScriptedChessEngine chessEngine)
			=> Results.Ok(new { pending = chessEngine.Enqueue(script.Moves, script.Score) }));

		// What the chess engine was last asked, so a spec can prove the lobby's strength reached it.
		// "unscripted" counts the questions that found no reply queued: a scenario waiting for a
		// bot that never moves looks here first.
		app.MapGet("/e2e/chess/last-request", (ScriptedChessEngine chessEngine) =>
		{
			var (last, pending, unscripted) = chessEngine.Snapshot();
			return Results.Ok(new { elo = last?.Elo, startFen = last?.StartFen, moves = last?.Moves, pending, unscripted });
		});

		// Put a running chess match in any position, to reach a promotion or a stalemate without
		// playing dozens of moves. Both players keep their colours and the history starts over.
		app.MapPost("/e2e/games/{gameId}/chess/position",
			async (string gameId, E2EChessPosition position, GameSessionRegistry registry) =>
			{
				if (!registry.TryGetService(gameId, out var service)
					|| service.GameState is not { Chess: { } chess, IsGameOver: false } state)
				{
					return Results.NotFound();
				}

				ChessState replaced;
				try
				{
					replaced = ChessRulebook.CreateInitialState(chess.WhitePlayerId, chess.BlackPlayerId, position.Fen);
				}
				catch (FormatException ex)
				{
					return Results.BadRequest(new { error = ex.Message });
				}

				if (replaced.LegalMoves.Count == 0)
				{
					return Results.BadRequest(new { error = "the match would already be over in that position" });
				}

				ChessClock.Stop(chess, DateTime.UtcNow);
				replaced.Clock = chess.Clock;
				state.Chess = replaced;
				state.CurrentTurn = ChessRulebook.PlayerToMove(replaced);
				await service.NotifyStateChangedAsync();
				return Results.Ok(new { fen = replaced.Fen, turn = state.CurrentTurn });
			});

		// Leave a running chess match short of time, with the clock of the player on turn already
		// going. From there on it is the real one: it warns, expires and ends the match by itself.
		app.MapPost("/e2e/games/{gameId}/chess/clock",
			async (string gameId, E2EChessClock times, GameSessionRegistry registry) =>
			{
				if (!registry.TryGetService(gameId, out var service)
					|| service.GameState is not { Chess: { Clock: { } clock } chess, IsGameOver: false })
				{
					return Results.NotFound();
				}

				chess.Clock = clock with { WhiteMs = times.WhiteMs, BlackMs = times.BlackMs, RunningSince = DateTime.UtcNow };
				await service.NotifyStateChangedAsync();
				return Results.Ok(new { times.WhiteMs, times.BlackMs });
			});

		// Put the current property player past the first lap so a scenario can reach optional
		// post-lap mechanics (the bonus die) without burning several unrelated turns. Test-only:
		// this endpoint is never mapped outside ASPNETCORE_ENVIRONMENT=E2E.
		app.MapPost("/e2e/games/{gameId}/current-player/laps/{laps:int}",
			(string gameId, int laps, GameSessionRegistry registry) =>
			{
				if (!registry.TryGetService(gameId, out var service)
					|| service.GameState?.Players.FirstOrDefault(p => p.Id == service.GameState.CurrentTurn) is not { } player)
				{
					return Results.NotFound();
				}
				player.LapsCompleted = Math.Max(0, laps);
				return Results.Ok(new { playerId = player.Id, player.LapsCompleted });
			});

		// Age the running round clock until its deadline has passed, then let the family close the
		// turn through its own timeout command — exactly what the clock service does at zero. The
		// server still refuses to end a turn that has time left (the rules are not bypassed, the
		// CLOCK is moved), so a scenario needing a FINISHED match no longer sits through a real
		// minute per turn. Test-only, like the lap endpoint above.
		app.MapPost("/e2e/games/{gameId}/round-clock/expire",
			async (string gameId, GameSessionRegistry registry) =>
			{
				if (!registry.TryGetService(gameId, out var service) || service.GameState is not { } state)
				{
					return Results.NotFound();
				}
				if (state.Forbidden?.Turn is { Phase: ForbiddenTurnPhase.Active } turn)
				{
					turn.StartedAt = DateTime.UtcNow.AddSeconds(-turn.DurationSeconds - 1);
				}
				else
				{
					return Results.BadRequest(new { error = "no timed turn is running" });
				}
				// The registry's own timeout path: it runs the command, broadcasts the new state and
				// retires the match if that turn ended it. Calling the command directly would skip
				// the last two, and a scenario would be left waiting on a screen nobody updated.
				await registry.ExpireRoundViaCommand(gameId);
				var stillRunning = registry.TryGetService(gameId, out var after)
					&& after.GameState?.Forbidden?.Turn.Phase == ForbiddenTurnPhase.Active;
				return stillRunning
					? Results.BadRequest(new { error = "the turn is still active" })
					: Results.Ok(new { expired = true });
			});

		// Leave a table at rest looking like one whose match was in play when content began to be
		// stored apart: Active, no match live, and a state that names content nobody stored. (The
		// real ones also hold the whole board and cards inline; those are never read, since the
		// content is looked for first.) The next seat to open it is what finds out it cannot be
		// restored, through the real path. No other hook can produce that without stopping the
		// server. Test-only, like the rest.
		app.MapPost("/e2e/games/{gameId}/match/strand",
			async (string gameId, GameSessionRegistry registry) =>
			{
				if (registry.HasService(gameId))
				{
					return Results.BadRequest(new { error = "a match is live at this table" });
				}

				var wasAtRest = false;
				var saved = await registry.MutateDocumentAsync(gameId, document =>
				{
					wasAtRest = document.Status == GameStatus.WaitingForPlayers;
					return !wasAtRest ? null : document with
					{
						Status = GameStatus.Active,
						GameState = new GameState
						{
							GameType = document.GameType ?? "property",
							ContentId = Guid.NewGuid().ToString("N"),
							// One per seat: the "your games" row of a running match reads its seats here.
							Players = document.Players
								.Select(seat => new Player { Id = seat.Id, Name = seat.Name, Token = seat.Token, IsBot = seat.IsBot })
								.ToList(),
						},
					};
				});
				if (saved is null)
				{
					return Results.NotFound();
				}

				return wasAtRest
					? Results.Ok(new { stranded = true })
					: Results.BadRequest(new { error = "the table is not at rest" });
			});

		return app;
	}
}
