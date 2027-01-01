using System.IO.Compression;
using Microsoft.AspNetCore.ResponseCompression;

namespace CorroServer.Services;

/// <summary>
/// What goes out compressed: the pages, scripts, styles and public package files, three megabytes of
/// text that travel as less than one. Everything personal is left alone — the rest of the API and
/// the hub — because compressing a secret next to text somebody else chose can give it away by size.
/// </summary>
public static class ResponseCompressionPolicy
{
	private static readonly string[] PublicApis = ["/api/packages", "/api/config"];

	public static bool Applies(PathString path)
		=> PublicApis.Any(api => path.StartsWithSegments(api))
			|| (!path.StartsWithSegments("/api") && !path.StartsWithSegments("/gamehub"));

	public static void Configure(ResponseCompressionOptions options)
	{
		options.EnableForHttps = true;
		options.Providers.Add(new BrotliCompressionProvider(new BrotliCompressionProviderOptions { Level = CompressionLevel.Fastest }));
		options.Providers.Add(new GzipCompressionProvider(new GzipCompressionProviderOptions { Level = CompressionLevel.Fastest }));
		options.MimeTypes = [.. ResponseCompressionDefaults.MimeTypes, "image/svg+xml", "text/markdown"];
	}
}
