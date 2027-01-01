namespace CorroServer.Hubs;

/// <summary>
/// Holds the process open, while the host stops, until the last snapshot of every live game has
/// been written (see <see cref="GameSessionRegistry.FlushPendingWritesAsync"/>). Hosted services
/// stop in reverse registration order and the web server is registered after this one, so by the
/// time this runs no connection can issue another command.
/// </summary>
public sealed class GameStateFlushOnShutdown(GameSessionRegistry registry, ILogger<GameStateFlushOnShutdown> logger)
	: IHostedService
{
	public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

	public async Task StopAsync(CancellationToken cancellationToken)
	{
		try
		{
			await registry.FlushPendingWritesAsync().WaitAsync(cancellationToken);
		}
		catch (OperationCanceledException)
		{
			logger.LogWarning("The host stopped before every game state was written");
		}
	}
}
