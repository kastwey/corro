using System.Net;
using CorroServer.Hubs;
using CorroServer.Services.Security;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;

namespace CorroServer.Tests;

/// <summary>The limits, headers and same-origin rule that keep callers honest.</summary>
public class SecurityPipelineTests
{
	// ── Budgets ──────────────────────────────────────────────────────────────

	[Fact]
	public void A_budget_allows_its_burst_then_refuses_and_comes_back_with_time()
	{
		var clock = new ManualClock();
		var budget = new RateRule { Burst = 3, PerMinute = 60 }.NewBudget();

		Assert.True(budget.TryTake(clock));
		Assert.True(budget.TryTake(clock));
		Assert.True(budget.TryTake(clock));
		Assert.False(budget.TryTake(clock));

		clock.Advance(TimeSpan.FromSeconds(1));
		Assert.True(budget.TryTake(clock));
		Assert.False(budget.TryTake(clock));

		// It never holds more than its burst, however long it was left alone.
		clock.Advance(TimeSpan.FromHours(1));
		Assert.Equal(3, Enumerable.Range(0, 10).Count(_ => budget.TryTake(clock)));
	}

	private static RateLimiter Limiter(ManualClock clock, Action<RateLimitOptions>? configure = null)
	{
		var options = new RateLimitOptions();
		configure?.Invoke(options);
		return new RateLimiter(Options.Create(options), clock);
	}

	[Fact]
	public void Guessing_codes_is_limited_per_address_not_per_connection()
	{
		var clock = new ManualClock();
		var limiter = Limiter(clock, options => options.Lookups = new RateRule { Burst = 5, PerMinute = 5 });

		// However many connections the address opens, it shares one allowance.
		Assert.Equal(5, Enumerable.Range(0, 50).Count(_ => limiter.TryTake(RateClass.Lookups, "203.0.113.7")));
		// Somebody else is not made to pay for it.
		Assert.True(limiter.TryTake(RateClass.Lookups, "198.51.100.1"));

		clock.Advance(TimeSpan.FromMinutes(1));
		Assert.Equal(5, Enumerable.Range(0, 50).Count(_ => limiter.TryTake(RateClass.Lookups, "203.0.113.7")));
	}

	[Fact]
	public void Sweeping_the_invite_codes_at_the_default_rate_would_outlast_any_table()
	{
		var options = new RateLimitOptions();
		const double codes = 36d * 36 * 36 * 36 * 36 * 36;

		// With a thousand live tables, one address still needs years of guessing per table found.
		var minutesPerHit = codes / 1000 / options.Lookups.PerMinute;
		Assert.True(minutesPerHit > TimeSpan.FromDays(30).TotalMinutes);
	}

	[Fact]
	public void An_address_may_hold_only_so_many_connections()
	{
		var limiter = Limiter(new ManualClock(), options => options.ConnectionsPerAddress = 3);

		Assert.True(limiter.TryOpenConnection("a"));
		Assert.True(limiter.TryOpenConnection("a"));
		Assert.True(limiter.TryOpenConnection("a"));
		Assert.False(limiter.TryOpenConnection("a"));
		Assert.True(limiter.TryOpenConnection("b"));

		limiter.CloseConnection("a");
		Assert.True(limiter.TryOpenConnection("a"));
	}

	[Fact]
	public void Budgets_of_callers_that_went_quiet_are_forgotten()
	{
		var clock = new ManualClock();
		var limiter = Limiter(clock);
		for (var i = 0; i < 100; i++)
		{
			limiter.TryTake(RateClass.Lookups, "address-" + i);
		}

		clock.Advance(TimeSpan.FromMinutes(11));
		limiter.TryTake(RateClass.Lookups, "still-here");
		limiter.ForgetIdle();

		Assert.Equal(1, limiter.BudgetCount);
	}

	[Fact]
	public void Turned_off_it_refuses_nothing()
	{
		var limiter = Limiter(new ManualClock(), options =>
		{
			options.Enabled = false;
			options.ConnectionsPerAddress = 1;
			options.Lookups = new RateRule { Burst = 1, PerMinute = 1 };
		});

		Assert.All(Enumerable.Range(0, 20), _ => Assert.True(limiter.TryTake(RateClass.Lookups, "a")));
		Assert.All(Enumerable.Range(0, 20), _ => Assert.True(limiter.TryOpenConnection("a")));
	}

	[Theory]
	[InlineData(nameof(GameHub.GetGameByInviteCode), RateClass.Lookups)]
	[InlineData(nameof(GameHub.ResolveJoinCode), RateClass.Lookups)]
	[InlineData(nameof(GameHub.ClaimSeatByRejoinCode), RateClass.Lookups)]
	[InlineData(nameof(GameHub.GetGamesInfo), RateClass.Lookups)]
	[InlineData(nameof(GameHub.JoinGameLobby), RateClass.Lookups)]
	[InlineData(nameof(GameHub.CreateGameLobby), RateClass.TableCreation)]
	[InlineData(nameof(GameHub.SendChatMessage), RateClass.Messages)]
	[InlineData(nameof(GameHub.SendDirectMessage), RateClass.Messages)]
	[InlineData(nameof(GameHub.ExecuteCommand), RateClass.General)]
	// The biggest answer the hub gives, and a client asks for it once per match at most. It needs a
	// proved seat, so it guesses at nothing and is no lookup: the connection's own budget is its limit.
	[InlineData(nameof(GameHub.GetMatchContent), RateClass.General)]
	public void Each_hub_call_is_charged_to_the_right_allowance(string method, RateClass expected)
		=> Assert.Equal(expected, HubRateLimitFilter.ClassOf(method));

	// ── The hub filter ───────────────────────────────────────────────────────

	private sealed class NoServices : IServiceProvider
	{
		public static readonly NoServices Instance = new();

		public object? GetService(Type serviceType) => null;
	}

	private sealed class ProbeHub : Microsoft.AspNetCore.SignalR.Hub
	{
		public Task Tell() => Task.CompletedTask;

		public Task<int> Ask() => Task.FromResult(1);
	}

	private static Microsoft.AspNetCore.SignalR.HubInvocationContext Call(ProbeHub hub, string method)
		=> new(hub.Context, NoServices.Instance,
			hub, typeof(ProbeHub).GetMethod(method)!, Array.Empty<object?>());

	[Fact]
	public async Task A_connection_that_floods_the_hub_is_refused_before_the_method_runs()
	{
		var limiter = Limiter(new ManualClock(), options => options.Connection = new RateRule { Burst = 2, PerMinute = 1 });
		var filter = new HubRateLimitFilter(limiter, Microsoft.Extensions.Logging.Abstractions.NullLogger<HubRateLimitFilter>.Instance);
		var clients = new Doubles.FakeClients();
		var hub = new ProbeHub { Clients = clients, Context = new Doubles.FakeCallerContext("c1") };
		var ran = 0;
		ValueTask<object?> Next(Microsoft.AspNetCore.SignalR.HubInvocationContext _)
		{
			ran++;
			return ValueTask.FromResult<object?>(null);
		}

		await filter.InvokeMethodAsync(Call(hub, nameof(ProbeHub.Tell)), Next);
		await filter.InvokeMethodAsync(Call(hub, nameof(ProbeHub.Tell)), Next);
		Assert.Equal(2, ran);
		Assert.Null(clients.Caller.LastError());

		// A call nobody awaits an answer from is told like any other refusal…
		await filter.InvokeMethodAsync(Call(hub, nameof(ProbeHub.Tell)), Next);
		Assert.Equal(HubRateLimitFilter.RefusalCode, clients.Caller.LastError());
		// …and one that is awaited fails with the same code.
		var refused = await Assert.ThrowsAsync<Microsoft.AspNetCore.SignalR.HubException>(
			async () => await filter.InvokeMethodAsync(Call(hub, nameof(ProbeHub.Ask)), Next));
		Assert.Equal(HubRateLimitFilter.RefusalCode, refused.Message);
		Assert.Equal(2, ran);
	}

	[Fact]
	public async Task Asking_for_the_match_content_over_and_over_is_refused_to_the_caller_that_awaits_it()
	{
		// Up to a hundred kilobytes an answer: a connection that keeps asking runs out of its own
		// budget, and the client that awaits the answer reads the refusal from the failed call
		// instead of taking "no answer" for "no match".
		var limiter = Limiter(new ManualClock(), options => options.Connection = new RateRule { Burst = 1, PerMinute = 1 });
		var filter = new HubRateLimitFilter(limiter, Microsoft.Extensions.Logging.Abstractions.NullLogger<HubRateLimitFilter>.Instance);
		var clients = new Doubles.FakeClients();
		var hub = new ProbeHub { Clients = clients, Context = new Doubles.FakeCallerContext("c1") };
		var call = new Microsoft.AspNetCore.SignalR.HubInvocationContext(hub.Context, NoServices.Instance, hub,
			typeof(GameHub).GetMethod(nameof(GameHub.GetMatchContent))!, Array.Empty<object?>());
		var ran = 0;
		ValueTask<object?> Next(Microsoft.AspNetCore.SignalR.HubInvocationContext _)
		{
			ran++;
			return ValueTask.FromResult<object?>(null);
		}

		await filter.InvokeMethodAsync(call, Next);
		var refused = await Assert.ThrowsAsync<Microsoft.AspNetCore.SignalR.HubException>(
			async () => await filter.InvokeMethodAsync(call, Next));

		Assert.Equal(HubRateLimitFilter.RefusalCode, refused.Message);
		Assert.Equal(1, ran);
		Assert.Null(clients.Caller.LastError());
	}

	// ── Addresses ────────────────────────────────────────────────────────────

	[Theory]
	[InlineData("203.0.113.7", "203.0.113.7")]
	[InlineData("::ffff:203.0.113.7", "203.0.113.7")]
	[InlineData("2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64")]
	[InlineData("2001:db8:1:2::1", "2001:db8:1:2::/64")]
	public void An_address_is_what_one_subscriber_holds(string address, string key)
		=> Assert.Equal(key, ClientAddress.Of(IPAddress.Parse(address)));

	[Fact]
	public void A_caller_with_no_address_still_has_a_key()
		=> Assert.Equal(ClientAddress.Unknown, ClientAddress.Of((IPAddress?)null));

	// ── Same origin ──────────────────────────────────────────────────────────

	private static HttpRequest Request(string method, string path, string? origin, string host = "imperio.example.org")
	{
		var context = new DefaultHttpContext();
		context.Request.Method = method;
		context.Request.Scheme = "https";
		context.Request.Host = new HostString(host);
		context.Request.Path = path;
		if (origin is not null)
		{
			context.Request.Headers.Origin = origin;
		}

		return context.Request;
	}

	[Theory]
	// A sibling subdomain is the same SITE, so SameSite=Lax sends the cookie. It is not the same origin.
	[InlineData("POST", "/api/auth/signout", "https://other.example.org")]
	[InlineData("POST", "/api/auth/unlink/google", "https://evil.example.org")]
	[InlineData("DELETE", "/api/friends/abc", "https://other.example.org")]
	[InlineData("PATCH", "/api/auth/settings", "https://other.example.org")]
	[InlineData("POST", "/gamehub/negotiate", "https://other.example.org")]
	[InlineData("GET", "/gamehub", "https://other.example.org")]
	[InlineData("POST", "/api/packages", "http://imperio.example.org")]
	[InlineData("POST", "/api/packages", "https://imperio.example.org:8443")]
	[InlineData("POST", "/api/packages", "null")]
	public void A_write_from_another_origin_is_refused(string method, string path, string origin)
		=> Assert.True(SecurityPipeline.IsCrossOriginWrite(Request(method, path, origin)));

	[Theory]
	[InlineData("POST", "/api/auth/signout", "https://imperio.example.org")]
	[InlineData("GET", "/gamehub", "https://imperio.example.org")]
	[InlineData("POST", "/api/packages", "https://IMPERIO.example.org")]
	// Reads change nothing, and a page may be linked to from anywhere.
	[InlineData("GET", "/api/auth/me", "https://other.example.org")]
	[InlineData("GET", "/", "https://other.example.org")]
	// A caller that is not a browser sends no Origin, and carries nobody's cookie.
	[InlineData("POST", "/api/packages", null)]
	public void Our_own_pages_and_plain_reads_are_not(string method, string path, string? origin)
		=> Assert.False(SecurityPipeline.IsCrossOriginWrite(Request(method, path, origin)));

	[Theory]
	[InlineData("GET", "/api/game/ABC", RateClass.Api)]
	[InlineData("POST", "/api/friends", RateClass.Api)]
	[InlineData("POST", "/api/packages", RateClass.PackageUploads)]
	[InlineData("POST", "/api/packages/shipped/uno", RateClass.PackageUploads)]
	[InlineData("GET", "/api/packages/shipped", RateClass.Api)]
	public void The_api_is_charged_and_uploads_more_dearly(string method, string path, RateClass expected)
		=> Assert.Equal(expected, SecurityPipeline.ApiClassOf(Request(method, path, null)));

	[Theory]
	[InlineData("/")]
	[InlineData("/board.html")]
	[InlineData("/gamehub")]
	public void What_is_not_the_api_is_not_charged_here(string path)
		=> Assert.Null(SecurityPipeline.ApiClassOf(Request("GET", path, null)));

	// ── Headers ──────────────────────────────────────────────────────────────

	[Fact]
	public void Every_response_carries_the_security_headers()
	{
		IHeaderDictionary headers = new HeaderDictionary();

		SecurityPipeline.ApplyHeaders(headers, ContentSecurityPolicy.Build(null));

		Assert.Equal("nosniff", headers.XContentTypeOptions);
		Assert.Equal("DENY", headers.XFrameOptions);
		Assert.Equal("same-origin", headers["Referrer-Policy"]);
		Assert.Contains("microphone=(self)", headers["Permissions-Policy"].ToString());
		Assert.False(string.IsNullOrEmpty(headers.ContentSecurityPolicy));
	}

	[Fact]
	public void The_policy_runs_no_script_that_is_not_ours()
	{
		var directives = ContentSecurityPolicy.Build(null).Split("; ");

		Assert.Contains("script-src 'self'", directives);
		Assert.Contains("default-src 'self'", directives);
		Assert.Contains("object-src 'none'", directives);
		Assert.Contains("base-uri 'self'", directives);
		Assert.Contains("frame-ancestors 'none'", directives);
		Assert.Contains("connect-src 'self'", directives);
		// Neither of these may ever be added to make something work: they are what the policy is for.
		var scripts = directives.Single(d => d.StartsWith("script-src", StringComparison.Ordinal));
		Assert.DoesNotContain("unsafe-inline", scripts);
		Assert.DoesNotContain("unsafe-eval", scripts);
		Assert.DoesNotContain("*", ContentSecurityPolicy.Build(null));
	}

	[Theory]
	[InlineData("wss://voice.example.org", "connect-src 'self' wss://voice.example.org https://voice.example.org")]
	[InlineData("ws://localhost:7880", "connect-src 'self' ws://localhost:7880 http://localhost:7880")]
	[InlineData("not a url", "connect-src 'self'")]
	[InlineData("javascript:alert(1)", "connect-src 'self'")]
	public void The_voice_server_is_the_only_other_host_the_page_talks_to(string url, string expected)
		=> Assert.Contains(expected, ContentSecurityPolicy.Build(url).Split("; "));

	[Fact]
	public void A_logo_hosted_elsewhere_adds_its_host_to_images_and_to_nothing_else()
	{
		var directives = ContentSecurityPolicy.Build(null,
			"https://cdn.example.org/brand/logo.svg", "https://CDN.example.org/brand/dark.svg",
			"assets/brand/logo.svg", "http://plain.example.org/logo.svg", "javascript:alert(1)", null).Split("; ");

		Assert.Contains("img-src 'self' data: blob: https://cdn.example.org", directives);
		Assert.Contains("script-src 'self'", directives);
		Assert.Contains("connect-src 'self'", directives);
	}

	// ── The E2E environment ──────────────────────────────────────────────────

	[Fact]
	public void The_e2e_environment_refuses_to_start_on_a_deployed_instance()
	{
		Assert.Throws<InvalidOperationException>(() => SecurityPipeline.RefuseE2EOnDeployedInstance("imperio"));
		SecurityPipeline.RefuseE2EOnDeployedInstance(null);
		SecurityPipeline.RefuseE2EOnDeployedInstance("");
	}

	/// <summary>A clock that moves only when told to.</summary>
	private sealed class ManualClock : TimeProvider
	{
		private long _ticks;

		public override long TimestampFrequency => TimeSpan.TicksPerSecond;

		public override long GetTimestamp() => _ticks;

		public void Advance(TimeSpan by) => _ticks += by.Ticks;
	}
}
