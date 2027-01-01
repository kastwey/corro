using System.Security.Cryptography;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Validation;
using Microsoft.AspNetCore.Mvc;

namespace CorroServer.Controllers;

/// <summary>
/// Public endpoint for .corro boards: the lobby uploads a package (or picks a shipped one) here in
/// step 1; the response carries the board name and its rule defaults for step 2, plus a token the
/// lobby passes when creating the game. Nobody signs in to do this, so every staging is counted
/// against its caller and expires unless a game claims it (<see cref="CorroPackageStore"/>); once a
/// game uses it, the staged package is released when that game ends.
/// </summary>
[ApiController]
[Route("api/[controller]")]
public class PackagesController : ControllerBase
{
	private readonly CorroPackageStore _store;
	private readonly ShippedPackageProvider _shipped;
	private readonly IPackageBlobStore _blob;
	private readonly IPackageValidator _validator;
	private readonly IGameRepository? _games;
	private readonly ILogger<PackagesController>? _logger;

	public PackagesController(
		CorroPackageStore store,
		ShippedPackageProvider shipped,
		IPackageBlobStore blob,
		IPackageValidator validator,
		IGameRepository? games = null,
		ILogger<PackagesController>? logger = null)
	{
		_games = games;
		_store = store;
		_shipped = shipped;
		_blob = blob;
		_validator = validator;
		_logger = logger;
	}

	/// <summary>
	/// Upload a .corro package (zip) and stage it, returning a summary for the lobby. An upload is
	/// untrusted, so the staged board is ALWAYS content-validated (<see cref="IPackageValidator"/>)
	/// and rejected if, for example, it references an i18n key that resolves in no locale.
	/// </summary>
	[HttpPost]
	[RequestSizeLimit(MaxUploadRequestBytes)]
	[RequestFormLimits(MultipartBodyLengthLimit = MaxUploadRequestBytes)]
	public async Task<ActionResult<PackageUploadResponse>> Upload(IFormFile package)
	{
		if (package is null || package.Length == 0)
		{
			return BadRequest("No package uploaded.");
		}

		if (package.Length > CorroPackageLoader.MaxUploadBytes)
		{
			return BadRequest("Package is too large.");
		}

		string? token = null;
		try
		{
			// Buffer once so we can both stage (extract+validate) and persist the same bytes durably.
			using var buffer = new MemoryStream();
			await package.CopyToAsync(buffer);

			buffer.Position = 0;
			var contentId = Convert.ToHexString(await SHA256.HashDataAsync(buffer));
			buffer.Position = 0;
			var staged = await _store.StagePendingUploadAsync(buffer, contentId, CallerKey(), IsReferencedAsync);
			if (staged.Reused)
			{
				// The same caller sent the same archive again: it is already validated and stored.
				return Ok(Summarize(staged.Token, staged.Definition));
			}

			token = staged.Token;
			// Content validation happens at this untrusted boundary (delegated to the validator service,
			// not inline rules): reject a board with problems before we persist it.
			if (_validator.Validate(staged.Definition) is { Count: > 0 } problems)
			{
				_store.Release(token);
				return BadRequest("Invalid .corro package: " + string.Join("; ", problems));
			}

			// Persist the archive so the game can be restored after a restart, and record that this
			// staged token is an upload (re-staged from its blob, keyed by the token).
			buffer.Position = 0;
			await _blob.PutAsync(token, buffer);
			_store.SetOrigin(token, new PackageOrigin { BlobKey = token });

			return Ok(Summarize(token, staged.Definition));
		}
		catch (PackageStagingLimitException)
		{
			return TooManyPendingPackages();
		}
		catch (Exception ex)
		{
			// Any failure to read/validate a user-uploaded package is a bad request, not a 500.
			if (token is not null)
			{
				_store.Release(token); // discard a staging whose archive could not be stored
			}
			_logger?.LogWarning(ex, "Rejected invalid uploaded package");
			return BadRequest("Invalid .corro package.");
		}
	}

	/// <summary>
	/// The largest request the upload endpoint reads: the documented archive maximum plus room for
	/// the multipart envelope around it. Stated on the action itself, so the limit does not depend
	/// on a server default that somebody may raise for another endpoint.
	/// </summary>
	private const long MaxUploadRequestBytes = CorroPackageLoader.MaxUploadBytes + 64 * 1024;

	/// <summary>
	/// Whom a pending staging is counted against: the client's address. Null (one shared bucket)
	/// when there is no connection to read it from, as in a unit test.
	/// </summary>
	private string? CallerKey() => HttpContext is null ? null : Services.Security.ClientAddress.Of(HttpContext);

	/// <summary>Whether a game already uses <paramref name="token"/> (so its staging is no longer pending).</summary>
	private Task<bool> IsReferencedAsync(string token, CancellationToken ct)
		=> _games is null
			? Task.FromResult(false)
			: _games.HasPackageReferenceAsync(token, packageBlobKey: null, ct);

	private ObjectResult TooManyPendingPackages()
		=> StatusCode(StatusCodes.Status429TooManyRequests,
			"Too many packages are waiting for a game. Create a game with one of them, or try again later.");

	/// <summary>
	/// The name of the request header carrying a player's unlock codes (comma-separated). The client
	/// stores the codes it has entered locally and replays them here so hidden boards it has unlocked
	/// stay visible; the server treats them as a filter, holding no per-player state of its own.
	/// </summary>
	private const string UnlockHeader = "X-Corro-Unlock";

	/// <summary>The approved boards shipped with the server (the lobby's board list) that the caller may
	/// see: the public ones, plus any hidden board unlocked by the codes in the request header.</summary>
	[HttpGet("shipped")]
	public ActionResult<IEnumerable<ShippedPackageSummary>> ListShipped()
		=> Ok(_shipped.List(UnlockCodes()));

	/// <summary>
	/// Stage a shipped board by id and return the same summary an upload does (a token + rules +
	/// tokens), so the lobby drives a built-in board through the exact same path as an uploaded one.
	/// </summary>
	[HttpPost("shipped/{id}")]
	public async Task<ActionResult<PackageUploadResponse>> StageShipped(string id)
	{
		// A hidden board can't be staged for a NEW game without a matching unlock code (a self-hosting
		// gate). 404, not 403: a locked board is indistinguishable from one that doesn't exist. The
		// restore path (re-staging a board an existing game already uses) goes straight through
		// ResolveDir and is never gated — joiners never need the code.
		if (!_shipped.CanAccess(id, UnlockCodes()))
		{
			return NotFound();
		}

		var sourceDir = _shipped.ResolveDir(id);
		if (sourceDir is null)
		{
			return NotFound();
		}

		try
		{
			var staged = await _store.StagePendingShippedAsync(sourceDir, CallerKey(), IsReferencedAsync);
			if (!staged.Reused)
			{
				_store.SetOrigin(staged.Token, new PackageOrigin { ShippedId = staged.Definition.Manifest.Id });
			}
			return Ok(Summarize(staged.Token, staged.Definition));
		}
		catch (PackageStagingLimitException)
		{
			return TooManyPendingPackages();
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Failed to stage shipped package {PackageId}", id);
			return BadRequest("Invalid shipped package.");
		}
	}

	/// <summary>
	/// The unlock codes the caller presented in the request header, normalized the same way the manifest
	/// codes are (trimmed, lower-cased) so the comparison is forgiving. Empty when the header is absent —
	/// including in unit tests with no HttpContext, where only public boards are then visible.
	/// </summary>
	private IReadOnlySet<string> UnlockCodes()
	{
		var header = HttpContext?.Request.Headers[UnlockHeader].ToString();
		if (string.IsNullOrWhiteSpace(header))
		{
			return new HashSet<string>();
		}

		return header.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
			.Select(ShippedPackageProvider.Normalize)
			.ToHashSet();
	}

	private static PackageUploadResponse Summarize(string token, CorroServer.Models.Corro.GameDefinition definition)
		=> CorroServer.Services.Corro.PackageSummaries.For(token, definition);

	/// <summary>
	/// Serves a staged package's own translation file (<c>i18n/{lang}.json</c>) so the client can
	/// merge its keys over the app's at game start. 404 when the package has no such file.
	/// </summary>
	[HttpGet("{token}/i18n/{lang}")]
	public IActionResult GetI18n(string token, string lang)
	{
		var json = _store.ReadI18n(token, lang);
		return json is null ? NotFound() : Content(json, "application/json");
	}

	/// <summary>
	/// Serves a staged package's help document (<c>help.{lang}.md</c>) — the board's rules and how to
	/// play — so the client can render it in-game (F1 / the Help button). 404 when the package ships none.
	/// </summary>
	[HttpGet("{token}/help/{lang}")]
	public IActionResult GetHelp(string token, string lang)
	{
		var md = _store.ReadHelp(token, lang);
		return md is null ? NotFound() : Content(md, "text/markdown; charset=utf-8");
	}

	/// <summary>Serves one strictly validated package PNG; arbitrary package files are never exposed.</summary>
	[HttpGet("{token}/cards/{cardId}.png")]
	public IActionResult GetCardPng(string token, string cardId)
	{
		var png = _store.ReadCardPng(token, cardId);
		if (png is null)
		{
			return NotFound();
		}
		Response.Headers.XContentTypeOptions = "nosniff";
		Response.Headers.CacheControl = "public, max-age=31536000, immutable";
		return File(png, "image/png");
	}
}
