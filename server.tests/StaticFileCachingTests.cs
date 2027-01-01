using CorroServer.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using Microsoft.Net.Http.Headers;

namespace CorroServer.Tests;

/// <summary>
/// Reported from the first evening after a deployment: the create form was still missing the rules
/// that had just shipped, and a table its team panel, until a hard reload. The static middleware
/// sent no Cache-Control, so the browser applied its own heuristic lifetime — a tenth of the time
/// since the file last changed, days for a script untouched for a month — and never asked again.
/// </summary>
public class StaticFileCachingTests
{
	[Fact]
	public void Every_static_response_is_told_to_revalidate()
	{
		var context = new DefaultHttpContext();

		StaticFileCaching.Prepare(context.Response);

		// no-cache, not no-store: the copy is kept and the ETag answers with a 304 when nothing
		// changed, so the cost is a round trip per file and never a stale lobby.
		Assert.Equal("no-cache", context.Response.Headers[HeaderNames.CacheControl].ToString());
	}

	[Fact]
	public void The_options_serve_the_given_files_and_stamp_each_response_through_the_same_hook()
	{
		var files = new NullFileProvider();
		var options = StaticFileCaching.Options(files);
		Assert.Same(files, options.FileProvider);

		// The middleware calls OnPrepareResponse once per served file; the fallbacks share the
		// options, so a lobby reached through /es/ is stamped exactly like one reached by its file.
		var context = new DefaultHttpContext();
		options.OnPrepareResponse(new StaticFileResponseContext(context, new NotFoundFileInfo("index.html")));

		Assert.Equal(StaticFileCaching.CacheControl, context.Response.Headers[HeaderNames.CacheControl].ToString());
	}

	[Theory]
	[InlineData("/v/abc/lobby/index.js", "/lobby/index.js", StaticFileCaching.VersionedCacheControl)]
	// A page left open across a deployment, or any invented version: the file, but never kept.
	[InlineData("/v/old/lobby/index.js", "/lobby/index.js", StaticFileCaching.CacheControl)]
	[InlineData("/lobby/index.js", "/lobby/index.js", StaticFileCaching.CacheControl)]
	[InlineData("/v", "/v", StaticFileCaching.CacheControl)]
	[InlineData("/v/abc", "/v/abc", StaticFileCaching.CacheControl)]
	[InlineData("/voice/abc/x.js", "/voice/abc/x.js", StaticFileCaching.CacheControl)]
	public void Only_what_is_asked_for_by_the_served_version_is_kept_for_good(string asked, string served, string caching)
	{
		var context = new DefaultHttpContext();
		context.Request.Path = asked;

		StaticFileCaching.ResolveVersionedPath(context, "abc");
		StaticFileCaching.Prepare(context.Response);

		Assert.Equal(served, context.Request.Path.Value);
		Assert.Equal(caching, context.Response.Headers[HeaderNames.CacheControl].ToString());
	}

	[Fact]
	public void Without_a_version_nothing_is_kept()
	{
		Assert.Null(StaticFileCaching.ReadVersion(new NullFileProvider()));
		var context = new DefaultHttpContext();
		context.Request.Path = "/v/abc/app.js";

		StaticFileCaching.ResolveVersionedPath(context, null);
		StaticFileCaching.Prepare(context.Response);

		Assert.Equal("/app.js", context.Request.Path.Value);
		Assert.Equal(StaticFileCaching.CacheControl, context.Response.Headers[HeaderNames.CacheControl].ToString());
	}

	[Theory]
	[InlineData("/app.js", true)]
	[InlineData("/", true)]
	[InlineData("/api/packages/abc/i18n/es", true)]
	[InlineData("/api/config/keymap", true)]
	[InlineData("/api/auth/me", false)]
	[InlineData("/api/game/ABC", false)]
	[InlineData("/gamehub/negotiate", false)]
	public void Nothing_personal_is_compressed(string path, bool compressed)
		=> Assert.Equal(compressed, ResponseCompressionPolicy.Applies(path));
}
