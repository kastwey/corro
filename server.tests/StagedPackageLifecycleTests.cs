using System.IO.Compression;
using System.Net;
using CorroServer.Controllers;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Validation;
using CorroServer.Services.Sounds;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// A package staged through the public endpoint belongs to nobody until a game claims it. These
/// tests pin what keeps that from being a free way to fill the server's disk and memory: pending
/// stagings expire, are counted per caller and in total, are handed back instead of duplicated,
/// and a shipped board is never copied.
/// </summary>
public sealed class StagedPackageLifecycleTests : IDisposable
{
	private static readonly TimeSpan Ttl = TimeSpan.FromHours(1);

	private readonly string _root = Path.Combine(Path.GetTempPath(), "corro_staged_" + Guid.NewGuid().ToString("N"));
	private readonly ManualTime _time = new();

	private string BaseDir => Path.Combine(_root, "staged");

	public void Dispose() => CorroPackageLoader.DeleteExtracted(_root);

	private sealed class ManualTime : TimeProvider
	{
		private DateTimeOffset _now = new(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);

		public override DateTimeOffset GetUtcNow() => _now;

		public void Advance(TimeSpan by) => _now += by;
	}

	private CorroPackageStore NewStore(PackageStagingLimits? limits = null)
		=> new(
			new CompositeSoundPackProvider(new DefaultSoundPackProvider(CorroTestPaths.FixturePath("sounds-default"))),
			BaseDir,
			_time,
			limits ?? new PackageStagingLimits { PendingTtl = Ttl });

	private static Task<bool> Unreferenced(string token, CancellationToken ct) => Task.FromResult(false);

	/// <summary>A valid package archive; <paramref name="salt"/> makes its bytes (and so its identity) differ.</summary>
	private static MemoryStream ClassicZip(string salt = "")
	{
		var fixture = CorroTestPaths.FixtureDir("corro-classic");
		var stream = new MemoryStream();
		using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
		{
			foreach (var file in Directory.GetFiles(fixture, "*", SearchOption.AllDirectories))
			{
				zip.CreateEntryFromFile(file, Path.GetRelativePath(fixture, file).Replace('\\', '/'));
			}

			using var writer = new StreamWriter(zip.CreateEntry("CREDITS.md").Open());
			writer.Write("salt " + salt);
		}

		stream.Position = 0;
		return stream;
	}

	private static string GalacticDir => CorroTestPaths.PackageDir("galactic-empire");

	/// <summary>A private copy of a shipped board, for the tests that change its files.</summary>
	private string CopyOfShipped(string id)
	{
		var source = CorroTestPaths.PackageDir(id);
		var dest = Path.Combine(_root, "shipped-" + Guid.NewGuid().ToString("N"), id);
		Directory.CreateDirectory(dest);
		foreach (var dir in Directory.GetDirectories(source, "*", SearchOption.AllDirectories))
		{
			Directory.CreateDirectory(dir.Replace(source, dest));
		}
		foreach (var file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
		{
			File.Copy(file, file.Replace(source, dest));
		}
		return dest;
	}

	private static async Task<StagedPackage> StageUpload(
		CorroPackageStore store, string salt, string? caller, PackageReferenceCheck? isReferenced = null)
	{
		var staged = await store.StagePendingUploadAsync(ClassicZip(salt), "content-" + salt, caller, isReferenced);
		if (!staged.Reused)
		{
			store.SetOrigin(staged.Token, new PackageOrigin { BlobKey = staged.Token });
		}
		return staged;
	}

	private static async Task<StagedPackage> StageShipped(
		CorroPackageStore store, string dir, string? caller, PackageReferenceCheck? isReferenced = null)
	{
		var staged = await store.StagePendingShippedAsync(dir, caller, isReferenced);
		if (!staged.Reused)
		{
			store.SetOrigin(staged.Token, new PackageOrigin { ShippedId = staged.Definition.Manifest.Id });
		}
		return staged;
	}

	// ── Expiry ─────────────────────────────────────────────────────────────────

	[Fact]
	public void ExpiredTokens_is_a_pure_function_of_the_clock()
	{
		var now = new DateTimeOffset(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);
		var pending = new[]
		{
			new PendingStaging("fresh", now - TimeSpan.FromMinutes(59)),
			new PendingStaging("on-the-dot", now - Ttl),
			new PendingStaging("oldest", now - TimeSpan.FromDays(3)),
			new PendingStaging("future", now + TimeSpan.FromMinutes(1)),
		};

		Assert.Equal(new[] { "oldest", "on-the-dot" }, CorroPackageStore.ExpiredTokens(pending, now, Ttl));
		Assert.Empty(CorroPackageStore.ExpiredTokens(pending, now - TimeSpan.FromDays(4), Ttl));
		Assert.Empty(CorroPackageStore.ExpiredTokens([], now, Ttl));
	}

	[Fact]
	public async Task A_pending_staging_nobody_claims_is_released_after_its_time_to_live()
	{
		var store = NewStore();
		var upload = await StageUpload(store, "a", "10.0.0.1");
		var shipped = await StageShipped(store, GalacticDir, "10.0.0.1");
		var extracted = Path.Combine(BaseDir, upload.Token);
		Assert.True(Directory.Exists(extracted));

		_time.Advance(Ttl - TimeSpan.FromSeconds(1));
		Assert.Empty(await store.SweepAsync(Unreferenced));
		Assert.NotNull(store.GetDefinition(upload.Token));

		_time.Advance(TimeSpan.FromSeconds(1));
		var released = await store.SweepAsync(Unreferenced);

		Assert.Equal(2, released.Count);
		Assert.Contains(new ReleasedStaging(upload.Token, upload.Token), released); // with the archive to delete
		Assert.Contains(new ReleasedStaging(shipped.Token, null), released);
		Assert.Null(store.GetDefinition(upload.Token));
		Assert.Null(store.GetOrigin(upload.Token));
		Assert.Null(store.GetDefinition(shipped.Token));
		Assert.False(Directory.Exists(extracted)); // the extracted files are gone from disk
		Assert.Empty(store.PendingStagings());
		Assert.Empty(await store.SweepAsync(Unreferenced)); // and there is nothing left to do
	}

	[Fact]
	public async Task A_pending_staging_a_game_uses_is_handed_to_the_game_instead_of_released()
	{
		var store = NewStore();
		var staged = await StageUpload(store, "a", "10.0.0.1");
		var asked = 0;
		Task<bool> Referenced(string token, CancellationToken ct)
		{
			asked++;
			return Task.FromResult(token == staged.Token);
		}

		_time.Advance(Ttl);
		Assert.Empty(await store.SweepAsync(Referenced));
		_time.Advance(TimeSpan.FromDays(30));
		Assert.Empty(await store.SweepAsync(Referenced));

		Assert.NotNull(store.GetDefinition(staged.Token));
		Assert.Empty(store.PendingStagings());
		Assert.Equal(1, asked); // once claimed it is the game's: the repository is not asked again
	}

	[Fact]
	public async Task A_staging_made_for_an_existing_game_never_expires()
	{
		var store = NewStore();
		await store.StageAsync("game-upload", ClassicZip());
		await store.StageFromDirectoryAsync("game-shipped", GalacticDir);

		_time.Advance(TimeSpan.FromDays(365));

		Assert.Empty(store.PendingStagings());
		Assert.Empty(await store.SweepAsync(Unreferenced));
		Assert.NotNull(store.GetDefinition("game-upload"));
		Assert.NotNull(store.GetDefinition("game-shipped"));
	}

	// ── Shipped boards are read in place ───────────────────────────────────────

	[Fact]
	public async Task Staging_a_shipped_board_copies_nothing_and_releasing_it_leaves_the_board_alone()
	{
		var store = NewStore();
		var source = CopyOfShipped("galactic-empire");
		var files = Directory.GetFiles(source, "*", SearchOption.AllDirectories).Length;

		var pending = await StageShipped(store, source, "10.0.0.1");
		await store.StageFromDirectoryAsync("game-1", source);

		// Each staging used to copy the whole folder (2 MB for this board) into the temp directory.
		Assert.False(Directory.Exists(BaseDir) && Directory.EnumerateFileSystemEntries(BaseDir).Any());
		Assert.Contains("Galactic", store.ReadHelp(pending.Token, "en"));
		Assert.NotNull(store.ReadI18n("game-1", "es"));

		store.Release(pending.Token);
		store.Release("game-1");

		Assert.Equal(files, Directory.GetFiles(source, "*", SearchOption.AllDirectories).Length);
	}

	// ── The same content is staged once ────────────────────────────────────────

	[Fact]
	public async Task The_same_caller_asking_for_the_same_shipped_board_gets_its_pending_staging_back()
	{
		var store = NewStore();
		var source = CopyOfShipped("galactic-empire");

		var first = await StageShipped(store, source, "10.0.0.1");
		var someoneElse = await StageShipped(store, source, "10.0.0.2");
		_time.Advance(TimeSpan.FromMinutes(50));
		var again = await StageShipped(store, source, "10.0.0.1");

		Assert.False(first.Reused);
		Assert.True(again.Reused);
		Assert.Equal(first.Token, again.Token);
		Assert.Same(first.Definition, again.Definition);
		Assert.NotEqual(first.Token, someoneElse.Token);
		Assert.Equal(2, store.PendingStagings().Count);

		// Asking again is a sign of life: the staging's clock restarted 50 minutes in.
		_time.Advance(TimeSpan.FromMinutes(20));
		Assert.Equal(new[] { someoneElse.Token }, (await store.SweepAsync(Unreferenced)).Select(r => r.Token));
		Assert.NotNull(store.GetDefinition(first.Token));
	}

	[Fact]
	public async Task A_staging_a_game_already_uses_is_not_handed_out_again()
	{
		var store = NewStore();
		var first = await StageShipped(store, GalacticDir, "10.0.0.1");

		// A table was created with the first token: a second table must not share it, or deleting
		// one would release the other's package.
		var second = await StageShipped(store, GalacticDir, "10.0.0.1",
			(token, _) => Task.FromResult(token == first.Token));

		Assert.False(second.Reused);
		Assert.NotEqual(first.Token, second.Token);
		Assert.NotNull(store.GetDefinition(first.Token));
		Assert.Equal(new[] { second.Token }, store.PendingStagings().Select(p => p.Token));
	}

	[Fact]
	public async Task A_shipped_board_edited_on_disk_is_staged_afresh()
	{
		var store = NewStore();
		var source = CopyOfShipped("galactic-empire");
		var first = await StageShipped(store, source, "10.0.0.1");

		File.AppendAllText(Path.Combine(source, "help.en.md"), "\nOne more line.\n");
		var second = await StageShipped(store, source, "10.0.0.1");

		Assert.False(second.Reused);
		Assert.NotEqual(first.Token, second.Token);
	}

	[Fact]
	public async Task The_same_archive_uploaded_twice_by_one_caller_is_extracted_once()
	{
		var store = NewStore();

		var first = await StageUpload(store, "a", "10.0.0.1");
		var again = await StageUpload(store, "a", "10.0.0.1");
		var different = await StageUpload(store, "b", "10.0.0.1");

		Assert.True(again.Reused);
		Assert.Equal(first.Token, again.Token);
		Assert.NotEqual(first.Token, different.Token);
		Assert.Equal(2, Directory.GetDirectories(BaseDir).Length);
	}

	[Fact]
	public async Task An_upload_is_not_handed_back_before_it_is_complete()
	{
		// Until the controller has validated the board and stored its archive (SetOrigin), a second
		// request for the same bytes must not be given a token that may still be thrown away.
		var store = NewStore();

		var first = await store.StagePendingUploadAsync(ClassicZip("a"), "content-a", "10.0.0.1");
		var second = await store.StagePendingUploadAsync(ClassicZip("a"), "content-a", "10.0.0.1");

		Assert.False(second.Reused);
		Assert.NotEqual(first.Token, second.Token);
	}

	// ── Limits ─────────────────────────────────────────────────────────────────

	[Fact]
	public async Task Pending_uploads_are_capped_per_caller_and_in_total()
	{
		var store = NewStore(new PackageStagingLimits
		{
			PendingTtl = Ttl,
			MaxPendingUploadsPerCaller = 2,
			MaxPendingUploads = 3,
		});

		var first = await StageUpload(store, "a", "10.0.0.1");
		await StageUpload(store, "b", "10.0.0.1");
		await Assert.ThrowsAsync<PackageStagingLimitException>(() => StageUpload(store, "c", "10.0.0.1"));

		await StageUpload(store, "d", "10.0.0.2"); // another caller still has its own allowance…
		await Assert.ThrowsAsync<PackageStagingLimitException>(() => StageUpload(store, "e", "10.0.0.2")); // …up to the server's

		Assert.Equal(3, store.PendingStagings().Count);
		Assert.Equal(3, Directory.GetDirectories(BaseDir).Length); // a refused upload leaves nothing behind

		// A slot comes back when a staging is released…
		store.Release(first.Token);
		await StageUpload(store, "f", "10.0.0.1");
		await Assert.ThrowsAsync<PackageStagingLimitException>(() => StageUpload(store, "g", "10.0.0.1"));

		// …and when the sweep expires them.
		_time.Advance(Ttl);
		Assert.Equal(3, (await store.SweepAsync(Unreferenced)).Count);
		await StageUpload(store, "h", "10.0.0.1");
		await StageUpload(store, "i", "10.0.0.1");
	}

	[Fact]
	public async Task Pending_shipped_stagings_are_capped_too_and_independently_of_uploads()
	{
		var store = NewStore(new PackageStagingLimits
		{
			PendingTtl = Ttl,
			MaxPendingUploadsPerCaller = 1,
			MaxPendingShippedPerCaller = 2,
		});

		await StageShipped(store, CorroTestPaths.PackageDir("galactic-empire"), "10.0.0.1");
		await StageShipped(store, CorroTestPaths.PackageDir("the-mine"), "10.0.0.1");
		await Assert.ThrowsAsync<PackageStagingLimitException>(
			() => StageShipped(store, CorroTestPaths.PackageDir("four-colours"), "10.0.0.1"));

		await StageUpload(store, "a", "10.0.0.1"); // the upload allowance is its own
	}

	[Fact]
	public async Task An_upload_that_fails_to_load_does_not_use_up_the_callers_allowance()
	{
		var store = NewStore(new PackageStagingLimits { PendingTtl = Ttl, MaxPendingUploadsPerCaller = 1 });

		for (var attempt = 0; attempt < 5; attempt++)
		{
			await Assert.ThrowsAnyAsync<Exception>(() => store.StagePendingUploadAsync(
				new MemoryStream("not a zip"u8.ToArray()), "junk-" + attempt, "10.0.0.1"));
		}

		await StageUpload(store, "a", "10.0.0.1");
		Assert.Single(store.PendingStagings());
	}

	[Fact]
	public async Task A_caller_at_its_limit_is_let_through_once_its_stagings_have_become_games()
	{
		var store = NewStore(new PackageStagingLimits { PendingTtl = Ttl, MaxPendingUploadsPerCaller = 2 });
		var first = await StageUpload(store, "a", "10.0.0.1");
		var second = await StageUpload(store, "b", "10.0.0.1");
		var games = new HashSet<string> { first.Token, second.Token };
		Task<bool> Referenced(string token, CancellationToken ct) => Task.FromResult(games.Contains(token));

		// Both stagings are tables now, so neither counts against the caller any more.
		var third = await StageUpload(store, "c", "10.0.0.1", Referenced);

		Assert.Equal(new[] { third.Token }, store.PendingStagings().Select(p => p.Token));
		Assert.NotNull(store.GetDefinition(first.Token));
		Assert.NotNull(store.GetDefinition(second.Token));
	}

	// ── Served text ────────────────────────────────────────────────────────────

	[Fact]
	public async Task Help_and_translations_are_served_from_memory_until_the_file_changes()
	{
		var store = NewStore();
		var source = CopyOfShipped("galactic-empire");
		await store.StageFromDirectoryAsync("game-1", source);
		var help = Path.Combine(source, "help.en.md");
		var original = File.ReadAllText(help);
		var bytes = new FileInfo(help).Length;
		var written = File.GetLastWriteTimeUtc(help);

		Assert.Equal(original, store.ReadHelp("game-1", "en"));

		// Same size, same timestamp, different bytes: a second GET does not read the disk again.
		File.WriteAllText(help, new string('x', (int)bytes));
		File.SetLastWriteTimeUtc(help, written);
		Assert.Equal(original, store.ReadHelp("game-1", "en"));

		// A real edit (the file's stamp moves) is seen at once.
		File.WriteAllText(help, "# New guide");
		Assert.Equal("# New guide", store.ReadHelp("game-1", "en"));

		// An oversized file is never read, whatever the loader accepted earlier.
		File.WriteAllText(help, new string('x', PackageLimits.MaxHelpFileBytes + 1));
		Assert.Null(store.ReadHelp("game-1", "en"));
		File.WriteAllText(Path.Combine(source, "i18n", "en.json"), new string(' ', PackageLimits.MaxI18nFileBytes + 1));
		Assert.Null(store.ReadI18n("game-1", "en"));
	}

	[Theory]
	[InlineData("../board")]
	[InlineData("..\\board")]
	[InlineData("/etc/passwd")]
	[InlineData("en/../../manifest")]
	[InlineData("en\0")]
	[InlineData("")]
	[InlineData("EN")]
	[InlineData("abcdefgh-abcdefgh-abcdefgh-abcdefgh-abcdefgh")]
	public async Task A_requested_language_that_is_not_a_locale_tag_reads_nothing(string lang)
	{
		var store = NewStore();
		await store.StageFromDirectoryAsync("game-1", GalacticDir);

		Assert.Null(store.ReadI18n("game-1", lang));
		Assert.Null(store.ReadHelp("game-1", lang));
		Assert.Null(store.ReadCardPng("game-1", lang));
		Assert.NotNull(store.ReadI18n("game-1", "en"));
	}

	[Fact]
	public async Task A_token_with_no_usable_characters_is_refused_instead_of_becoming_the_base_folder()
	{
		var store = NewStore();
		Directory.CreateDirectory(BaseDir);
		File.WriteAllText(Path.Combine(BaseDir, "keep.txt"), "another staging's files");

		await Assert.ThrowsAsync<ArgumentException>(() => store.StageAsync("../..", ClassicZip()));

		Assert.True(File.Exists(Path.Combine(BaseDir, "keep.txt")));
	}

	private static GameDocument Game(string id, string packageToken, string? packageBlobKey = null)
		=> new()
		{
			Id = "game-" + id,
			GameId = id,
			Status = GameStatus.WaitingForPlayers,
			HostId = "host",
			InviteCode = "INVITE-" + id,
			PackageToken = packageToken,
			PackageBlobKey = packageBlobKey,
		};

	// ── The background sweep ───────────────────────────────────────────────────

	private (StagedPackageSweeper Sweeper, InMemoryGameRepository Games, LocalFilePackageBlobStore Blobs) NewSweeper(CorroPackageStore store)
	{
		var games = new InMemoryGameRepository();
		var blobs = new LocalFilePackageBlobStore(Path.Combine(_root, "blobs"));
		return (new StagedPackageSweeper(store, games, blobs, NullLogger<StagedPackageSweeper>.Instance, _time), games, blobs);
	}

	private static async Task<string> UploadWithBlob(CorroPackageStore store, IPackageBlobStore blobs, string salt)
	{
		var staged = await StageUpload(store, salt, "10.0.0.1");
		await blobs.PutAsync(staged.Token, ClassicZip(salt));
		return staged.Token;
	}

	[Fact]
	public async Task The_sweeper_deletes_an_expired_uploads_archive_along_with_its_staging()
	{
		var store = NewStore();
		var (sweeper, _, blobs) = NewSweeper(store);
		var token = await UploadWithBlob(store, blobs, "a");

		Assert.Equal(0, await sweeper.SweepOnceAsync());
		Assert.NotNull(await blobs.GetAsync(token));

		_time.Advance(Ttl);
		Assert.Equal(1, await sweeper.SweepOnceAsync());

		Assert.Null(store.GetDefinition(token));
		Assert.Null(await blobs.GetAsync(token));
	}

	[Fact]
	public async Task The_sweeper_keeps_what_a_game_references()
	{
		var store = NewStore();
		var (sweeper, games, blobs) = NewSweeper(store);
		var played = await UploadWithBlob(store, blobs, "a");
		var archiveInUse = await UploadWithBlob(store, blobs, "b");
		var abandoned = await UploadWithBlob(store, blobs, "c");
		await games.CreateGameAsync(Game("one", packageToken: played, packageBlobKey: played));
		// Another table restores from the second archive under a token of its own.
		await games.CreateGameAsync(Game("two", packageToken: "other-token", packageBlobKey: archiveInUse));

		_time.Advance(Ttl);
		Assert.Equal(2, await sweeper.SweepOnceAsync());

		Assert.NotNull(store.GetDefinition(played));
		(await blobs.GetAsync(played))!.Dispose();
		Assert.Null(store.GetDefinition(archiveInUse));       // nobody uses this staging…
		(await blobs.GetAsync(archiveInUse))!.Dispose();      // …but a game still restores from its archive
		Assert.Null(store.GetDefinition(abandoned));
		Assert.Null(await blobs.GetAsync(abandoned));
	}

	// ── The HTTP boundary ──────────────────────────────────────────────────────

	private PackagesController NewController(CorroPackageStore store, string? remoteIp = null, IGameRepository? games = null)
	{
		var context = new DefaultHttpContext();
		context.Connection.RemoteIpAddress = remoteIp is null ? null : IPAddress.Parse(remoteIp);
		return new PackagesController(
			store,
			new ShippedPackageProvider(CorroTestPaths.PackagesRoot()),
			new LocalFilePackageBlobStore(Path.Combine(_root, "blobs")),
			new PackageValidator(),
			games)
		{
			ControllerContext = new ControllerContext { HttpContext = context },
		};
	}

	private static IFormFile AsUpload(MemoryStream zip) => new FormFile(zip, 0, zip.Length, "package", "board.corro");

	private static string TokenOf(ActionResult<PackageUploadResponse> result)
		=> Assert.IsType<PackageUploadResponse>(Assert.IsType<OkObjectResult>(result.Result).Value).Token;

	[Fact]
	public async Task The_endpoints_count_pending_stagings_against_the_callers_address()
	{
		var store = NewStore(new PackageStagingLimits
		{
			PendingTtl = Ttl,
			MaxPendingUploadsPerCaller = 1,
			MaxPendingShippedPerCaller = 1,
		});
		var alice = NewController(store, "203.0.113.7");
		var bob = NewController(store, "203.0.113.8");

		TokenOf(await alice.Upload(AsUpload(ClassicZip("a"))));
		var refusedUpload = Assert.IsType<ObjectResult>((await alice.Upload(AsUpload(ClassicZip("b")))).Result);
		Assert.Equal(StatusCodes.Status429TooManyRequests, refusedUpload.StatusCode);
		TokenOf(await bob.Upload(AsUpload(ClassicZip("b"))));

		TokenOf(await alice.StageShipped("galactic-empire"));
		var refusedShipped = Assert.IsType<ObjectResult>((await alice.StageShipped("the-mine")).Result);
		Assert.Equal(StatusCodes.Status429TooManyRequests, refusedShipped.StatusCode);
		TokenOf(await bob.StageShipped("the-mine"));
	}

	[Fact]
	public async Task The_endpoints_hand_back_the_callers_pending_staging_for_the_same_content()
	{
		var store = NewStore();
		var controller = NewController(store, "203.0.113.7");

		var shipped = TokenOf(await controller.StageShipped("galactic-empire"));
		Assert.Equal(shipped, TokenOf(await controller.StageShipped("galactic-empire")));

		var upload = TokenOf(await controller.Upload(AsUpload(ClassicZip("a"))));
		Assert.Equal(upload, TokenOf(await controller.Upload(AsUpload(ClassicZip("a")))));
		Assert.Equal(upload, store.GetOrigin(upload)!.BlobKey);

		Assert.Equal(2, store.PendingStagings().Count);
	}

	[Fact]
	public async Task The_endpoints_stage_afresh_once_a_game_uses_the_earlier_token()
	{
		var store = NewStore(new PackageStagingLimits { PendingTtl = Ttl, MaxPendingShippedPerCaller = 1 });
		var games = new InMemoryGameRepository();
		var controller = NewController(store, "203.0.113.7", games);

		var first = TokenOf(await controller.StageShipped("galactic-empire"));
		await games.CreateGameAsync(Game("one", packageToken: first));

		// Same board again, and the caller's one-staging allowance is "used" by a token that is a
		// table now: it gets a new staging rather than the table's token or a refusal.
		var second = TokenOf(await controller.StageShipped("galactic-empire"));
		var third = TokenOf(await controller.StageShipped("galactic-empire"));

		Assert.NotEqual(first, second);
		Assert.Equal(second, third);
		Assert.NotNull(store.GetDefinition(first));
	}

	[Fact]
	public async Task A_rejected_upload_leaves_no_staging_and_no_archive_behind()
	{
		var store = NewStore();
		var controller = NewController(store, "203.0.113.7");
		var invalid = new MemoryStream();
		using (var zip = new ZipArchive(invalid, ZipArchiveMode.Create, leaveOpen: true))
		{
			// The classic board without its translations: it loads, and then fails content validation.
			var fixture = CorroTestPaths.FixtureDir("corro-classic");
			foreach (var file in Directory.GetFiles(fixture, "*", SearchOption.AllDirectories)
				.Where(file => !file.Contains(Path.DirectorySeparatorChar + "i18n" + Path.DirectorySeparatorChar)))
			{
				zip.CreateEntryFromFile(file, Path.GetRelativePath(fixture, file).Replace('\\', '/'));
			}
		}
		invalid.Position = 0;

		Assert.IsType<BadRequestObjectResult>((await controller.Upload(AsUpload(invalid))).Result);

		Assert.Empty(store.PendingStagings());
		Assert.False(Directory.Exists(BaseDir) && Directory.EnumerateFileSystemEntries(BaseDir).Any());
		Assert.False(Directory.Exists(Path.Combine(_root, "blobs")) && Directory.EnumerateFileSystemEntries(Path.Combine(_root, "blobs")).Any());
	}
}
