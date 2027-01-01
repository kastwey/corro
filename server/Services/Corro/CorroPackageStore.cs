using System.Collections.Concurrent;
using CorroServer.Models.Corro;
using CorroServer.Services.Sounds;

namespace CorroServer.Services.Corro;

/// <summary>
/// Owns the lifecycle of a staged .corro package: the loaded definition, the folder its files are
/// served from, and its sound pack, all under one token. One instance is shared across the app.
///
/// A staging is in one of two states, and the difference is who may end it:
///
/// <list type="bullet">
/// <item><b>Owned by a game</b> (<see cref="StageAsync"/>, <see cref="StageFromDirectoryAsync"/> — the
/// restore path). It lives until the game is deleted and <see cref="Release"/> is called.</item>
/// <item><b>Pending</b> (<see cref="StagePendingUploadAsync"/>, <see cref="StagePendingShippedAsync"/> —
/// the public HTTP boundary). Anybody can ask for one, so it is counted against its caller and
/// against the whole server (<see cref="PackageStagingLimits"/>), and it EXPIRES: a pending staging
/// that no game has claimed after <see cref="PackageStagingLimits.PendingTtl"/> is released by
/// <see cref="SweepAsync"/>. Before this, a staging nobody turned into a game was kept for ever.</item>
/// </list>
///
/// A shipped package is read in place, never copied: its folder is the server's own and is the
/// same for every table, so the only thing a staging adds is the loaded definition.
/// </summary>
public sealed class CorroPackageStore
{
	private readonly CompositeSoundPackProvider _sounds;
	private readonly string _baseDir;
	private readonly TimeProvider _time;
	private readonly PackageStagingLimits _limits;
	private readonly ConcurrentDictionary<string, Staging> _staged = new();

	/// <summary>Guards the pending bookkeeping below (counts and the reuse index).</summary>
	private readonly object _pendingGate = new();
	private readonly Dictionary<string, PendingCount> _pendingByCaller = new(StringComparer.Ordinal);
	private readonly Dictionary<(string Caller, string Content), string> _reusable = new();
	private PendingCount _pendingTotal;

	public CorroPackageStore(
		CompositeSoundPackProvider sounds,
		string? baseDir = null,
		TimeProvider? time = null,
		PackageStagingLimits? limits = null)
	{
		_sounds = sounds;
		_baseDir = baseDir ?? Path.Combine(Path.GetTempPath(), "corro-packages");
		_time = time ?? TimeProvider.System;
		_limits = limits ?? new PackageStagingLimits();
	}

	/// <summary>
	/// Stage an uploaded archive for a game that already exists (the restore path) under
	/// <paramref name="key"/>, the game's package token: extract+validate the zip, keep the
	/// definition, and register its sound pack under the same key. Replaces any previous package
	/// staged under that key. Never expires: the game's deletion releases it.
	/// </summary>
	public async Task<GameDefinition> StageAsync(string key, Stream zip)
		=> (await ExtractAsync(key, zip, pending: null)).Definition;

	/// <summary>
	/// Stage a package that lives on disk as a folder (a shipped board) for a game that already
	/// exists, under <paramref name="key"/>. The folder is read IN PLACE — nothing is copied, and
	/// <see cref="Release"/> never deletes it.
	/// </summary>
	public async Task<GameDefinition> StageFromDirectoryAsync(string key, string sourceDir)
		=> (await LoadInPlaceAsync(key, sourceDir, pending: null)).Definition;

	/// <summary>
	/// Stage an upload nobody has turned into a game yet. <paramref name="contentId"/> identifies the
	/// archive's bytes (its hash): the same caller uploading the same archive again while the first
	/// staging is still pending gets that staging back instead of a second extraction.
	/// Throws <see cref="PackageStagingLimitException"/> when the caller, or the server, already
	/// holds as many pending uploads as <see cref="PackageStagingLimits"/> allows.
	/// </summary>
	public Task<StagedPackage> StagePendingUploadAsync(
		Stream zip,
		string contentId,
		string? callerKey,
		PackageReferenceCheck? isReferenced = null,
		CancellationToken ct = default)
		=> StagePendingAsync(
			"upload:" + contentId, isUpload: true, callerKey, isReferenced,
			(token, pending) => ExtractAsync(token, zip, pending), ct);

	/// <summary>
	/// Stage a shipped board nobody has turned into a game yet. The same caller asking for the same
	/// (unchanged) board again gets its pending staging back, so walking the lobby's board list costs
	/// one staging per board, not one per visit. Throws <see cref="PackageStagingLimitException"/>
	/// over the limits.
	/// </summary>
	public Task<StagedPackage> StagePendingShippedAsync(
		string sourceDir,
		string? callerKey,
		PackageReferenceCheck? isReferenced = null,
		CancellationToken ct = default)
	{
		var fullSource = Path.GetFullPath(sourceDir);
		return StagePendingAsync(
			$"shipped:{fullSource}:{Fingerprint(fullSource)}", isUpload: false, callerKey, isReferenced,
			(token, pending) => LoadInPlaceAsync(token, fullSource, pending), ct);
	}

	private async Task<StagedPackage> StagePendingAsync(
		string contentKey,
		bool isUpload,
		string? callerKey,
		PackageReferenceCheck? isReferenced,
		Func<string, PendingClaim, Task<Staging>> stage,
		CancellationToken ct)
	{
		var caller = callerKey ?? string.Empty;
		if (await TryReuseAsync(caller, contentKey, isReferenced, ct) is { } reused)
		{
			return reused;
		}

		if (!TryReserve(caller, isUpload))
		{
			// The caller's earlier stagings may already be tables: those no longer count.
			if (isReferenced is not null)
			{
				await ClaimReferencedAsync(caller, isReferenced, ct);
			}

			if (!TryReserve(caller, isUpload))
			{
				throw new PackageStagingLimitException();
			}
		}

		var token = Guid.NewGuid().ToString("N");
		var pending = new PendingClaim(caller, contentKey, isUpload) { StagedAt = _time.GetUtcNow() };
		try
		{
			var staging = await stage(token, pending);
			return new StagedPackage(token, staging.Definition, Reused: false);
		}
		catch
		{
			Unreserve(pending);
			throw;
		}
	}

	/// <summary>The caller's pending staging of the same content, when there is one to hand back.</summary>
	private async Task<StagedPackage?> TryReuseAsync(
		string caller, string contentKey, PackageReferenceCheck? isReferenced, CancellationToken ct)
	{
		string? token;
		lock (_pendingGate)
		{
			_reusable.TryGetValue((caller, contentKey), out token);
		}

		if (token is null || !_staged.TryGetValue(token, out var staging))
		{
			return null;
		}

		// A staging a game already uses belongs to that game: handing its token to a second table
		// would tie the two together (deleting one would release the other's package).
		if (isReferenced is not null && await isReferenced(token, ct))
		{
			Claim(token);
			return null;
		}

		lock (_pendingGate)
		{
			if (staging.Pending is not { } pending)
			{
				return null;
			}

			pending.StagedAt = _time.GetUtcNow(); // still wanted: the clock starts again
		}

		return new StagedPackage(token, staging.Definition, Reused: true);
	}

	private async Task<Staging> ExtractAsync(string key, Stream zip, PendingClaim? pending)
	{
		var dir = Path.Combine(_baseDir, SafeName(key));
		ReleaseStaging(key); // a re-stage under the same key replaces the previous one
		CorroPackageLoader.DeleteExtracted(dir); // clear any stale extraction for this key

		var definition = await new CorroPackageLoader().LoadFromZipAsync(zip, dir);
		return Register(key, new Staging(dir, ownsDir: true, definition) { Pending = pending });
	}

	private async Task<Staging> LoadInPlaceAsync(string key, string sourceDir, PendingClaim? pending)
	{
		ReleaseStaging(key);
		var definition = await new CorroPackageLoader().LoadAsync(sourceDir);
		return Register(key, new Staging(sourceDir, ownsDir: false, definition) { Pending = pending });
	}

	private Staging Register(string key, Staging staging)
	{
		_staged[key] = staging;
		var soundsDir = PackageLayout.SoundsDirectory(staging.Dir);
		if (Directory.Exists(soundsDir))
		{
			_sounds.RegisterPackage(key, soundsDir);
		}

		return staging;
	}

	/// <summary>The definition staged under <paramref name="key"/>, or null if none/expired.</summary>
	public GameDefinition? GetDefinition(string key)
		=> _staged.TryGetValue(key, out var staging) ? staging.Definition : null;

	/// <summary>
	/// Record where a staged package came from (a shipped board id, or a durable blob key for an
	/// upload), so the game it's used for can persist a reference and be restored later. A pending
	/// staging becomes reusable by its caller from this point on: it is complete.
	/// </summary>
	public void SetOrigin(string key, PackageOrigin origin)
	{
		if (!_staged.TryGetValue(key, out var staging))
		{
			return;
		}

		lock (_pendingGate)
		{
			staging.Origin = origin;
			if (staging.Pending is { } pending)
			{
				_reusable[(pending.Caller, pending.ContentKey)] = key;
			}
		}
	}

	/// <summary>The recorded origin for a staged package, or null if none was set.</summary>
	public PackageOrigin? GetOrigin(string key)
		=> _staged.TryGetValue(key, out var staging) ? staging.Origin : null;

	/// <summary>
	/// Release every staged upload derived from a durable blob. Retention knows an orphan's blob key,
	/// but the runtime token may differ, so it must resolve the origin instead of guessing the token.
	/// </summary>
	public void ReleaseByBlobKey(string blobKey)
	{
		var tokens = _staged
			.Where(entry => entry.Value.Origin?.BlobKey == blobKey)
			.Select(entry => entry.Key)
			.ToList();
		foreach (var token in tokens)
		{
			Release(token);
		}
	}

	/// <summary>The stagings no game is known to own yet, for <see cref="ExpiredTokens"/>.</summary>
	public IReadOnlyList<PendingStaging> PendingStagings()
	{
		lock (_pendingGate)
		{
			return _staged
				.Where(entry => entry.Value.Pending is not null)
				.Select(entry => new PendingStaging(entry.Key, entry.Value.Pending!.StagedAt))
				.ToList();
		}
	}

	/// <summary>
	/// Which pending stagings have outlived <paramref name="ttl"/> at <paramref name="now"/>, oldest
	/// first. Pure: the whole expiry decision is this function of the clock.
	/// </summary>
	public static IReadOnlyList<string> ExpiredTokens(
		IEnumerable<PendingStaging> pending, DateTimeOffset now, TimeSpan ttl)
		=> pending
			.Where(staging => now - staging.StagedAt >= ttl)
			.OrderBy(staging => staging.StagedAt)
			.ThenBy(staging => staging.Token, StringComparer.Ordinal)
			.Select(staging => staging.Token)
			.ToList();

	/// <summary>
	/// Expire pending stagings: each one older than the TTL is either handed to its game (when
	/// <paramref name="isReferenced"/> says a game uses the token — it then lives as long as the
	/// game) or released, deleting its extracted files. Returns what was released, with the durable
	/// blob each upload left behind, so the caller can delete that too.
	/// </summary>
	public async Task<IReadOnlyList<ReleasedStaging>> SweepAsync(
		PackageReferenceCheck isReferenced, CancellationToken ct = default)
	{
		var released = new List<ReleasedStaging>();
		foreach (var token in ExpiredTokens(PendingStagings(), _time.GetUtcNow(), _limits.PendingTtl))
		{
			ct.ThrowIfCancellationRequested();
			if (await isReferenced(token, ct))
			{
				Claim(token);
				continue;
			}

			var blobKey = GetOrigin(token)?.BlobKey;
			Release(token);
			released.Add(new ReleasedStaging(token, blobKey));
		}

		return released;
	}

	/// <summary>A game owns this staging now: it stops counting as pending and no longer expires.</summary>
	private void Claim(string token)
	{
		if (_staged.TryGetValue(token, out var staging))
		{
			EndPending(token, staging);
		}
	}

	private async Task ClaimReferencedAsync(string caller, PackageReferenceCheck isReferenced, CancellationToken ct)
	{
		List<string> tokens;
		lock (_pendingGate)
		{
			tokens = _staged
				.Where(entry => entry.Value.Pending?.Caller == caller)
				.Select(entry => entry.Key)
				.ToList();
		}

		foreach (var token in tokens)
		{
			if (await isReferenced(token, ct))
			{
				Claim(token);
			}
		}
	}

	private bool TryReserve(string caller, bool isUpload)
	{
		lock (_pendingGate)
		{
			var mine = _pendingByCaller.GetValueOrDefault(caller);
			var (total, own, maxTotal, maxOwn) = isUpload
				? (_pendingTotal.Uploads, mine.Uploads, _limits.MaxPendingUploads, _limits.MaxPendingUploadsPerCaller)
				: (_pendingTotal.Shipped, mine.Shipped, _limits.MaxPendingShipped, _limits.MaxPendingShippedPerCaller);
			if (total >= maxTotal || own >= maxOwn)
			{
				return false;
			}

			_pendingTotal = _pendingTotal.Add(isUpload, 1);
			_pendingByCaller[caller] = mine.Add(isUpload, 1);
			return true;
		}
	}

	private void Unreserve(PendingClaim pending)
	{
		lock (_pendingGate)
		{
			_pendingTotal = _pendingTotal.Add(pending.IsUpload, -1);
			var mine = _pendingByCaller.GetValueOrDefault(pending.Caller).Add(pending.IsUpload, -1);
			if (mine == default)
			{
				_pendingByCaller.Remove(pending.Caller);
			}
			else
			{
				_pendingByCaller[pending.Caller] = mine;
			}
		}
	}

	private void EndPending(string token, Staging staging)
	{
		lock (_pendingGate)
		{
			if (staging.Pending is not { } pending)
			{
				return;
			}

			staging.Pending = null;
			Unreserve(pending);
			if (_reusable.TryGetValue((pending.Caller, pending.ContentKey), out var reusable) && reusable == token)
			{
				_reusable.Remove((pending.Caller, pending.ContentKey));
			}
		}
	}

	/// <summary>
	/// Reads the package's own translation file <c>i18n/{lang}.json</c> (its keys are merged over
	/// the app's at game start). Returns null when there's no package, no such file, the file is
	/// over <see cref="PackageLimits.MaxI18nFileBytes"/>, or the lang is not a locale tag (which is
	/// what keeps the name inside the package). The JSON is returned verbatim.
	/// </summary>
	public string? ReadI18n(string key, string lang)
		=> _staged.TryGetValue(key, out var staging) && PackageLimits.IsLocale(lang)
			? staging.ReadText(PackageLimits.MaxI18nFileBytes, "i18n", lang + ".json")
			: null;

	/// <summary>
	/// Reads the package's help document <c>help.{lang}.md</c> (the board's rules + how-to-play, shown
	/// in-game). Returns null when there's no package, no such file, the file is over
	/// <see cref="PackageLimits.MaxHelpFileBytes"/>, or the lang is not a locale tag. The markdown is
	/// returned verbatim (rendered client-side).
	/// </summary>
	public string? ReadHelp(string key, string lang)
		=> _staged.TryGetValue(key, out var staging) && PackageLimits.IsLocale(lang)
			? staging.ReadText(PackageLimits.MaxHelpFileBytes, $"help.{lang}.md")
			: null;

	/// <summary>Read one already-validated PNG card illustration from a staged package.</summary>
	public byte[]? ReadCardPng(string key, string cardId)
	{
		if (!_staged.TryGetValue(key, out var staging)
			|| cardId.Length == 0
			|| PackagePaths.SafeSegment(cardId) != cardId
			|| PackagePaths.TryResolveInside(PackageLayout.CardArtDirectory(staging.Dir), cardId + ".png") is not { } file
			|| !File.Exists(file)
			|| new FileInfo(file).Length > CorroPackageLoader.MaxCardPngBytes)
		{
			return null;
		}
		return File.ReadAllBytes(file);
	}

	/// <summary>Release a staged package: unregister its sound pack and delete its extracted folder
	/// (a shipped board's own folder is never touched).</summary>
	public void Release(string key) => ReleaseStaging(key);

	private void ReleaseStaging(string key)
	{
		_sounds.UnregisterPackage(key);
		if (!_staged.TryRemove(key, out var staging))
		{
			return;
		}

		EndPending(key, staging);
		if (staging.OwnsDir)
		{
			CorroPackageLoader.DeleteExtracted(staging.Dir);
		}
	}

	/// <summary>Keep the token from escaping the base folder when used as a path segment.</summary>
	private static string SafeName(string key)
	{
		var safe = PackagePaths.SafeSegment(key);
		return safe.Length > 0
			? safe
			: throw new ArgumentException("Package token has no usable characters.", nameof(key));
	}

	/// <summary>
	/// Changes whenever a shipped folder's files do, so a board edited on disk is staged afresh
	/// instead of handed back from a pending staging of its previous content.
	/// </summary>
	private static string Fingerprint(string dir)
	{
		if (!Directory.Exists(dir))
		{
			return "missing";
		}

		long bytes = 0;
		long newest = 0;
		var files = 0;
		foreach (var file in new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories))
		{
			files++;
			bytes += file.Length;
			newest = Math.Max(newest, file.LastWriteTimeUtc.Ticks);
		}

		return $"{files}-{bytes}-{newest}";
	}

	private readonly record struct PendingCount(int Uploads, int Shipped)
	{
		public PendingCount Add(bool isUpload, int delta)
			=> isUpload ? this with { Uploads = Uploads + delta } : this with { Shipped = Shipped + delta };
	}

	/// <summary>Why a staging is still pending: who asked for it, for what content, and since when.</summary>
	private sealed record PendingClaim(string Caller, string ContentKey, bool IsUpload)
	{
		public DateTimeOffset StagedAt { get; set; }
	}

	private sealed class Staging(string dir, bool ownsDir, GameDefinition definition)
	{
		/// <summary>How much served text one staging may keep in memory; beyond it, files are re-read.</summary>
		private const int MaxCachedChars = 1024 * 1024;

		private readonly ConcurrentDictionary<string, CachedText> _texts = new(StringComparer.Ordinal);
		private int _cachedChars;

		public string Dir { get; } = dir;
		/// <summary>True for an extracted upload (deleted on release); false for a folder read in place.</summary>
		public bool OwnsDir { get; } = ownsDir;
		public GameDefinition Definition { get; } = definition;
		public PackageOrigin? Origin { get; set; }
		/// <summary>Non-null until a game owns this staging.</summary>
		public PendingClaim? Pending { get; set; }

		/// <summary>
		/// One of the package's text files, served from memory once read. An anonymous GET used to
		/// read the file from disk every time; now it costs a stat (so an edited file is still seen).
		/// </summary>
		public string? ReadText(int maxBytes, params string[] segments)
		{
			if (PackagePaths.TryResolveInside(Dir, segments) is not { } path)
			{
				return null;
			}

			var file = new FileInfo(path);
			if (!file.Exists || file.Length > maxBytes)
			{
				return null;
			}

			if (_texts.TryGetValue(path, out var cached)
				&& cached.Bytes == file.Length && cached.WrittenUtc == file.LastWriteTimeUtc)
			{
				return cached.Text;
			}

			var text = File.ReadAllText(path);
			if (cached is null && Interlocked.Add(ref _cachedChars, text.Length) > MaxCachedChars)
			{
				Interlocked.Add(ref _cachedChars, -text.Length);
				return text;
			}

			_texts[path] = new CachedText(text, file.Length, file.LastWriteTimeUtc);
			return text;
		}

		private sealed record CachedText(string Text, long Bytes, DateTime WrittenUtc);
	}
}

/// <summary>Asks whether a game references a package token (so its staging is not an orphan).</summary>
public delegate Task<bool> PackageReferenceCheck(string token, CancellationToken ct);

/// <summary>A pending staging's token and its definition; <paramref name="Reused"/> when the caller
/// was handed the staging it already had for the same content.</summary>
public sealed record StagedPackage(string Token, GameDefinition Definition, bool Reused);

/// <summary>A staging no game owns yet, and since when.</summary>
public sealed record PendingStaging(string Token, DateTimeOffset StagedAt);

/// <summary>A pending staging the sweep released, and the durable blob its upload left behind (if any).</summary>
public sealed record ReleasedStaging(string Token, string? BlobKey);

/// <summary>How many stagings nobody has turned into a game may exist at once, and for how long.</summary>
public sealed record PackageStagingLimits
{
	/// <summary>How long a staging waits for a game before it is released.</summary>
	public TimeSpan PendingTtl { get; init; } = TimeSpan.FromHours(1);
	/// <summary>Pending uploads across the whole server (each may hold 50 MiB of extracted files).</summary>
	public int MaxPendingUploads { get; init; } = 40;
	public int MaxPendingUploadsPerCaller { get; init; } = 8;
	/// <summary>Pending shipped boards across the whole server (each holds one loaded definition).</summary>
	public int MaxPendingShipped { get; init; } = 512;
	public int MaxPendingShippedPerCaller { get; init; } = 48;
}

/// <summary>The caller, or the server, already holds as many pending stagings as it may.</summary>
public sealed class PackageStagingLimitException()
	: InvalidOperationException("Too many packages are waiting for a game; try again later.");

/// <summary>
/// Where a staged package came from, so a game can be restored later: a shipped board id (re-staged
/// from server/Packages) XOR a durable blob key (an upload re-staged from <see cref="IPackageBlobStore"/>).
/// </summary>
public sealed record PackageOrigin
{
	public string? ShippedId { get; init; }
	public string? BlobKey { get; init; }
}
