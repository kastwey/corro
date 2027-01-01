namespace CorroServer.Services.Security;

/// <summary>
/// The Content-Security-Policy every response carries. The client is self-hosted down to its
/// libraries, so scripts are allowed from this origin and nowhere else — no inline script, no
/// <c>eval</c>. That is what makes an injected <c>&lt;img onerror&gt;</c> or <c>&lt;script&gt;</c>
/// inert even if some piece of text one day reaches the page unescaped again.
/// </summary>
public static class ContentSecurityPolicy
{
	/// <param name="voiceUrl">The deployment's voice endpoint (<c>wss://…</c>), when it has one:
	/// the only other host the page ever talks to.</param>
	/// <param name="imageUrls">Images the operator configured (the site's logo). One that lives on
	/// another HTTPS host adds that host, and only that host, to what images may load from.</param>
	public static string Build(string? voiceUrl, params string?[] imageUrls)
	{
		var connect = "connect-src 'self'";
		if (Uri.TryCreate(voiceUrl, UriKind.Absolute, out var voice)
			&& voice.Scheme is "wss" or "ws" or "https" or "http")
		{
			var secure = voice.Scheme is "wss" or "https";
			var authority = voice.IsDefaultPort ? voice.Host : $"{voice.Host}:{voice.Port}";
			connect += $" {(secure ? "wss" : "ws")}://{authority} {(secure ? "https" : "http")}://{authority}";
		}

		var images = "img-src 'self' data: blob:";
		foreach (var origin in imageUrls
			.Where(url => url is not null && url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
			.Select(url => Uri.TryCreate(url, UriKind.Absolute, out var image) ? image.GetLeftPart(UriPartial.Authority) : null)
			.Where(origin => origin is not null)
			.Distinct(StringComparer.OrdinalIgnoreCase))
		{
			images += " " + origin;
		}

		return string.Join("; ",
			"default-src 'self'",
			"script-src 'self'",
			// Stylesheets are this origin's files. Style ATTRIBUTES stay allowed: package art is
			// sanitised SVG that positions itself with them, and they cannot run script.
			"style-src 'self'",
			"style-src-attr 'unsafe-inline'",
			images,
			"media-src 'self' blob: mediastream:",
			"font-src 'self'",
			"worker-src 'self' blob:",
			connect,
			"object-src 'none'",
			"base-uri 'self'",
			"frame-ancestors 'none'");
	}
}
