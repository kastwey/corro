using CorroServer.Hubs;
using CorroServer.Services.Voice;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace CorroServer.Services.Security;

/// <summary>
/// The parts of the HTTP pipeline that exist to keep callers honest rather than to serve them:
/// the real client address behind the platform's proxy, the security headers, the same-origin
/// rule for anything that changes state, and the per-address limits on the REST API.
/// </summary>
public static class SecurityPipeline
{
	/// <summary>Set by Azure App Service on every instance; nothing else defines it.</summary>
	public const string AppServiceMarker = "WEBSITE_SITE_NAME";

	public static IServiceCollection AddCorroSecurity(this IServiceCollection services, IConfiguration configuration)
	{
		services.Configure<RateLimitOptions>(configuration.GetSection(RateLimitOptions.Section));
		services.TryAddSingleton(TimeProvider.System);
		services.AddSingleton<RateLimiter>();
		services.AddSingleton<HubRateLimitFilter>();
		return services;
	}

	/// <summary>Whether this process sits behind a proxy whose forwarded headers it must trust:
	/// on App Service always, elsewhere only when configuration says so.</summary>
	public static bool IsBehindTrustedProxy(IConfiguration configuration)
		=> configuration.GetValue<bool>("ForwardedHeaders:Enabled")
			|| !string.IsNullOrEmpty(Environment.GetEnvironmentVariable(AppServiceMarker));

	/// <summary>
	/// The E2E environment signs anybody in as anybody and scripts the dice. Its only lock was the
	/// environment's name, so one mistyped app setting would have opened all of it on the public
	/// site. A deployed instance refuses to start in it.
	/// </summary>
	public static void RefuseE2EOnDeployedInstance(string? appServiceSiteName)
	{
		if (!string.IsNullOrEmpty(appServiceSiteName))
		{
			throw new InvalidOperationException(
				"The E2E environment must never run on a deployed instance: it disables sign-in and scripts the dice.");
		}
	}

	/// <summary>
	/// Goes FIRST in the pipeline. Behind the platform's proxy every request arrives from the
	/// proxy, over plain HTTP: without this the per-address limits would treat the whole world as
	/// one caller, and the session cookie — secure when the request is — would be issued without
	/// <c>Secure</c>. Only the LAST hop is believed: that entry is written by the platform's own
	/// front end, whereas anything earlier in the header is whatever the client chose to send.
	/// </summary>
	public static IApplicationBuilder UseCorroSecurity(this WebApplication app)
	{
		if (IsBehindTrustedProxy(app.Configuration))
		{
			var forwarded = new ForwardedHeadersOptions
			{
				ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto,
				ForwardLimit = 1,
			};
			forwarded.KnownIPNetworks.Clear();
			forwarded.KnownProxies.Clear();
			app.UseForwardedHeaders(forwarded);
		}

		if (!app.Environment.IsDevelopment())
		{
			app.UseHsts();
		}

		var policy = ContentSecurityPolicy.Build(
			app.Configuration[$"{LiveKitOptions.SectionName}:Url"],
			app.Configuration[$"{SiteBrandingOptions.SectionName}:{nameof(SiteBrandingOptions.LogoUrl)}"],
			app.Configuration[$"{SiteBrandingOptions.SectionName}:{nameof(SiteBrandingOptions.LogoDarkUrl)}"]);
		app.Use((context, next) =>
		{
			ApplyHeaders(context.Response.Headers, policy);
			return next(context);
		});

		var limiter = app.Services.GetRequiredService<RateLimiter>();
		app.Use(async (context, next) =>
		{
			if (IsCrossOriginWrite(context.Request))
			{
				context.Response.StatusCode = StatusCodes.Status403Forbidden;
				await context.Response.WriteAsync("CROSS_ORIGIN_REFUSED");
				return;
			}

			if (ApiClassOf(context.Request) is { } rateClass
				&& !limiter.TryTake(rateClass, ClientAddress.Of(context)))
			{
				context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
				context.Response.Headers.RetryAfter = "60";
				await context.Response.WriteAsync(HubRateLimitFilter.RefusalCode);
				return;
			}

			await next(context);
		});
		return app;
	}

	internal static void ApplyHeaders(IHeaderDictionary headers, string contentSecurityPolicy)
	{
		headers.ContentSecurityPolicy = contentSecurityPolicy;
		headers.XContentTypeOptions = "nosniff";
		headers.XFrameOptions = "DENY";
		// A table's id is in the board's address; it goes to no other site.
		headers["Referrer-Policy"] = "same-origin";
		headers["Permissions-Policy"] = "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)";
	}

	/// <summary>
	/// A request that changes something, or opens the hub, sent by a page of ANOTHER origin. The
	/// session cookie is <c>SameSite=Lax</c>, which stops other SITES but not other origins of the
	/// same site — a sibling subdomain could post to the account endpoints or open the hub with
	/// the player's cookie. Browsers always say where such a request comes from; a request that
	/// does not say (a script, a test) carries no ambient cookie worth protecting.
	/// </summary>
	internal static bool IsCrossOriginWrite(HttpRequest request)
	{
		var guarded = request.Path.StartsWithSegments("/gamehub")
			|| (request.Path.StartsWithSegments("/api")
				&& !HttpMethods.IsGet(request.Method)
				&& !HttpMethods.IsHead(request.Method)
				&& !HttpMethods.IsOptions(request.Method));
		if (!guarded || !request.Headers.TryGetValue("Origin", out var values))
		{
			return false;
		}

		if (!Uri.TryCreate(values.ToString(), UriKind.Absolute, out var origin))
		{
			return true;
		}

		var defaultPort = string.Equals(request.Scheme, "https", StringComparison.OrdinalIgnoreCase) ? 443 : 80;
		return !string.Equals(origin.Scheme, request.Scheme, StringComparison.OrdinalIgnoreCase)
			|| !string.Equals(origin.Host, request.Host.Host, StringComparison.OrdinalIgnoreCase)
			|| origin.Port != (request.Host.Port ?? defaultPort);
	}

	/// <summary>What a REST request is charged to, or null for what is not the API (the hub has
	/// its own filter; static files cost nothing worth limiting).</summary>
	internal static RateClass? ApiClassOf(HttpRequest request)
	{
		if (!request.Path.StartsWithSegments("/api"))
		{
			return null;
		}

		return HttpMethods.IsPost(request.Method) && request.Path.StartsWithSegments("/api/packages")
			? RateClass.PackageUploads
			: RateClass.Api;
	}
}
