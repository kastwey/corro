using System.Reflection;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Tests.Doubles;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

/// <summary>
/// Game state is written in the background, so a process that simply exits — every deployment
/// does — used to drop whatever was still queued: the restored game came back a move behind what
/// the players had seen. The host now waits for those writes while it stops.
/// </summary>
public class GameStateFlushOnShutdownTests
{
	private static async Task<(GameSessionRegistry Registry, InMemoryGameRepository Stored, HeldWrites Hold)> LiveGameAsync()
	{
		var stored = new InMemoryGameRepository();
		await stored.CreateGameAsync(new GameDocument
		{
			Id = "game-g1", GameId = "g1", Status = GameStatus.Active, HostId = "host", InviteCode = "INV",
		});
		var held = HeldWrites.Over(stored, out var hold);
		return (new GameSessionRegistry(new FakeHubContext(), held, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer()), stored, hold);
	}

	[Fact]
	public async Task Stopping_the_host_waits_for_the_last_move_to_be_written()
	{
		var (registry, stored, hold) = await LiveGameAsync();
		var shutdown = new GameStateFlushOnShutdown(registry, NullLogger<GameStateFlushOnShutdown>.Instance);
		registry.QueueStateWrite("g1", new GameState { CurrentTurn = "ana" });

		var stopping = shutdown.StopAsync(CancellationToken.None);
		await Task.Delay(100);
		Assert.False(stopping.IsCompleted, "The host stopped while a write was still in flight.");
		Assert.Null((await stored.LoadGameAsync("g1"))!.GameState);

		hold.Release();
		await stopping.WaitAsync(TimeSpan.FromSeconds(5));
		Assert.Equal("ana", (await stored.LoadGameAsync("g1"))!.GameState!.CurrentTurn);
	}

	[Fact]
	public async Task A_store_that_never_answers_does_not_hold_the_host_open_forever()
	{
		var (registry, _, _) = await LiveGameAsync();
		var shutdown = new GameStateFlushOnShutdown(registry, NullLogger<GameStateFlushOnShutdown>.Instance);
		registry.QueueStateWrite("g1", new GameState());
		using var deadline = new CancellationTokenSource(TimeSpan.FromMilliseconds(100));

		await shutdown.StopAsync(deadline.Token).WaitAsync(TimeSpan.FromSeconds(5));
	}

	[Fact]
	public async Task With_nothing_queued_it_stops_at_once()
	{
		var (registry, _, _) = await LiveGameAsync();

		await new GameStateFlushOnShutdown(registry, NullLogger<GameStateFlushOnShutdown>.Instance)
			.StopAsync(CancellationToken.None)
			.WaitAsync(TimeSpan.FromSeconds(1));
	}

	/// <summary>The real repository, whose writes wait until the test lets them through.</summary>
	public class HeldWrites : DispatchProxy
	{
		private IGameRepository _inner = null!;
		private readonly TaskCompletionSource _released = new(TaskCreationOptions.RunContinuationsAsynchronously);

		public static IGameRepository Over(IGameRepository inner, out HeldWrites hold)
		{
			var proxy = Create<IGameRepository, HeldWrites>();
			hold = (HeldWrites)(object)proxy;
			hold._inner = inner;
			return proxy;
		}

		public void Release() => _released.TrySetResult();

		protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
			=> targetMethod!.Name == nameof(IGameRepository.UpdateGameAsync)
				? WriteWhenReleased((GameDocument)args![0]!)
				: targetMethod.Invoke(_inner, args);

		private async Task<GameDocument> WriteWhenReleased(GameDocument document)
		{
			await _released.Task;
			return await _inner.UpdateGameAsync(document);
		}
	}
}
