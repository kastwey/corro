namespace CorroServer.Services.Corro;

/// <summary>
/// Drives <see cref="CorroPackageStore.SweepAsync"/> on a timer: a package staged through the public
/// endpoint that no game claimed is released after its time to live, and the durable archive an
/// upload left behind goes with it. Without this, every staging nobody turned into a game stayed
/// on disk and in memory until the process ended.
///
/// The decision itself is the store's (<see cref="CorroPackageStore.ExpiredTokens"/>, a pure
/// function of the clock); this class only supplies the tick and the "is a game using it?" answer.
/// </summary>
public sealed class StagedPackageSweeper : BackgroundService
{
	/// <summary>How often pending stagings are checked. Expiry is therefore late by at most this.</summary>
	public static readonly TimeSpan Interval = TimeSpan.FromMinutes(5);

	private readonly CorroPackageStore _store;
	private readonly IGameRepository _games;
	private readonly IPackageBlobStore _blobs;
	private readonly ILogger<StagedPackageSweeper> _logger;
	private readonly TimeProvider _time;

	public StagedPackageSweeper(
		CorroPackageStore store,
		IGameRepository games,
		IPackageBlobStore blobs,
		ILogger<StagedPackageSweeper> logger,
		TimeProvider? time = null)
	{
		_store = store;
		_games = games;
		_blobs = blobs;
		_logger = logger;
		_time = time ?? TimeProvider.System;
	}

	/// <summary>One pass: release what expired and delete the archives nobody references. Returns
	/// how many stagings were released.</summary>
	public async Task<int> SweepOnceAsync(CancellationToken ct = default)
	{
		var released = await _store.SweepAsync(
			(token, cancel) => _games.HasPackageReferenceAsync(token, packageBlobKey: null, cancel), ct);
		foreach (var staging in released)
		{
			if (staging.BlobKey is not { } blobKey)
			{
				continue;
			}

			try
			{
				// A game may keep the archive under another token (or have been created this instant):
				// ask again at the destructive boundary, exactly like the retention sweep does.
				if (!await _games.HasPackageReferenceAsync(packageToken: null, blobKey, ct))
				{
					await _blobs.DeleteAsync(blobKey, ct);
				}
			}
			catch (Exception ex) when (ex is not OperationCanceledException)
			{
				// The staging is gone either way; the daily retention sweep retries an orphaned blob.
				_logger.LogError(ex, "Could not delete the archive of expired staged package {PackageToken}", staging.Token);
			}
		}

		if (released.Count > 0)
		{
			_logger.LogInformation("Released {Count} staged package(s) that no game claimed", released.Count);
		}

		return released.Count;
	}

	protected override async Task ExecuteAsync(CancellationToken stoppingToken)
	{
		using var timer = new PeriodicTimer(Interval, _time);
		try
		{
			while (await timer.WaitForNextTickAsync(stoppingToken))
			{
				try
				{
					await SweepOnceAsync(stoppingToken);
				}
				catch (Exception ex) when (ex is not OperationCanceledException)
				{
					_logger.LogError(ex, "Staged package sweep failed; it will run again");
				}
			}
		}
		catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
		{
			// Shutting down.
		}
	}
}
