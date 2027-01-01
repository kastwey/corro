using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using Microsoft.Net.Http.Headers;

namespace CorroServer.Services;

/// <summary>
/// How the frontend's files are allowed to be cached: revalidated, unless the address names the version.
///
/// The static middleware sends an ETag and a Last-Modified date and nothing else, and a browser
/// given no Cache-Control works out a freshness lifetime of its own — a tenth of the time since the
/// file last changed. A lobby script untouched for a month was therefore held for days without a
/// single request to the server, and a deployment in between never reached the player: reported
/// from the first evening after one, as a create form still missing the rules that had just been
/// shipped, and a table still missing its team panel. Only a hard reload got them.
///
/// <c>no-cache</c> does not forbid caching — the copy is kept — it forbids using it without asking,
/// and the ETag answers that question with a 304 when nothing changed.
///
/// That question is a round trip for each of some two hundred files, seconds on a phone, so the
/// build gives the scripts, styles and locales of a page an address with the hash of their content
/// (<c>v/&lt;hash&gt;/app.js</c>, see frontend/versionAssets.js). What is asked for by the version
/// being served can be kept for good: the next build is asked for by another one, from a page that
/// is itself always revalidated. Any other version — a page left open across a deployment — gets
/// the current file, to be revalidated.
/// </summary>
public static class StaticFileCaching
{
	public const string CacheControl = "no-cache";
	public const string VersionedCacheControl = "public, max-age=31536000, immutable";

	private const string VersionFile = "assets-version.txt";
	private static readonly object KeepForGood = new();

	/// <summary>The version the build left beside its files, or null when it left none.</summary>
	public static string? ReadVersion(IFileProvider files)
	{
		var file = files.GetFileInfo(VersionFile);
		if (!file.Exists)
		{
			return null;
		}
		using var reader = new StreamReader(file.CreateReadStream());
		var version = reader.ReadToEnd().Trim();
		return version.Length > 0 ? version : null;
	}

	/// <summary>Points <c>/v/{version}/file</c> at the file, and notes whether it is the version served.</summary>
	public static void ResolveVersionedPath(HttpContext context, string? currentVersion)
	{
		if (!context.Request.Path.StartsWithSegments("/v", out var rest))
		{
			return;
		}
		var path = rest.Value ?? string.Empty;
		var end = path.IndexOf('/', Math.Min(1, path.Length));
		if (end < 0)
		{
			return;
		}
		if (currentVersion is not null && path[1..end] == currentVersion)
		{
			context.Items[KeepForGood] = true;
		}
		context.Request.Path = path[end..];
	}

	/// <summary>Options for the static middleware and the SPA fallbacks alike, over the same files.</summary>
	public static StaticFileOptions Options(IFileProvider files) => new()
	{
		FileProvider = files,
		OnPrepareResponse = context => Prepare(context.Context.Response),
	};

	/// <summary>Stamps one response. Separate from the options so a test can hand it a response of its own.</summary>
	public static void Prepare(HttpResponse response)
	{
		response.Headers[HeaderNames.CacheControl] = response.HttpContext.Items.ContainsKey(KeepForGood) ? VersionedCacheControl : CacheControl;
	}
}
