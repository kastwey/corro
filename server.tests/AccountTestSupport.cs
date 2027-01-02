using System.Security.Claims;
using CorroServer.Controllers;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Accounts;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

/// <summary>How the account tests build the services they exercise, in one place.</summary>
internal static class AccountTestSupport
{
	/// <summary>How long a session lives in these tests: the production default.</summary>
	public static readonly TimeSpan SessionLifetime = TimeSpan.FromDays(30);

	public static AccountSessions Sessions(IUserRepository users, TimeProvider? clock = null) =>
		new(users, SessionLifetime, clock);

	/// <summary>The account service over a store. Pass the sessions when a test also asks them
	/// what the service ended; otherwise it gets its own.</summary>
	public static UserAccountService Service(
		IUserRepository users, AccountSessions? sessions = null, ILogger<UserAccountService>? logger = null) =>
		new(users, sessions ?? Sessions(users), logger ?? NullLogger<UserAccountService>.Instance);

	/// <summary>
	/// The account controller as a request would find it: a principal, somewhere for sign-in and
	/// sign-out to land, and an environment. Filters do not run on a direct call, so a test that is
	/// about being signed out goes through <see cref="RunFilters"/>.
	/// </summary>
	public static (AuthController Controller, RecordingAuthentication Authentication) AuthController(
		IUserRepository users,
		ClaimsPrincipal? principal = null,
		AccountSessions? sessions = null,
		IGameRepository? games = null,
		AuthProviderCatalog? catalog = null,
		string environment = "Production")
	{
		sessions ??= Sessions(users);
		var authentication = new RecordingAuthentication();
		var http = new DefaultHttpContext
		{
			RequestServices = new ServiceCollection()
				.AddSingleton<IAuthenticationService>(authentication)
				.AddSingleton(sessions)
				.BuildServiceProvider(),
		};
		if (principal is not null)
		{
			http.User = principal;
		}

		var controller = new AuthController(
			catalog ?? new AuthProviderCatalog(Array.Empty<AuthProviderDescriptor>()),
			Service(users, sessions),
			sessions,
			TestFixtures.TablesOver(games ?? new InMemoryGameRepository()),
			new TestEnvironment(environment),
			NullLogger<AuthController>.Instance)
		{
			ControllerContext = new ControllerContext { HttpContext = http },
			Url = new LocalUrls(),
		};
		return (controller, authentication);
	}

	/// <summary>
	/// What the pipeline does before an action: the [RequireAccount] on the action or its controller
	/// decides whether it runs at all. Null means it would run.
	/// </summary>
	public static IActionResult? RunFilters(ControllerBase controller, string action)
	{
		var method = controller.GetType().GetMethod(action)
			?? throw new ArgumentException($"No action '{action}'.", nameof(action));
		var filter = method.GetCustomAttributes(typeof(RequireAccountAttribute), true)
			.Concat(controller.GetType().GetCustomAttributes(typeof(RequireAccountAttribute), true))
			.Cast<RequireAccountAttribute>()
			.FirstOrDefault();
		if (filter is null)
		{
			return null;
		}

		var context = new Microsoft.AspNetCore.Mvc.Filters.ActionExecutingContext(
			new ActionContext(
				controller.HttpContext,
				new Microsoft.AspNetCore.Routing.RouteData(),
				new Microsoft.AspNetCore.Mvc.Abstractions.ActionDescriptor()),
			new List<Microsoft.AspNetCore.Mvc.Filters.IFilterMetadata>(),
			new Dictionary<string, object?>(),
			controller);
		filter.OnActionExecuting(context);
		return context.Result;
	}

	internal sealed class TestEnvironment(string name) : IHostEnvironment
	{
		public string EnvironmentName { get; set; } = name;
		public string ApplicationName { get; set; } = "CorroServer.Tests";
		public string ContentRootPath { get; set; } = AppContext.BaseDirectory;
		public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
	}

	/// <summary>Just enough of a URL helper for the controller's "is this destination ours?".</summary>
	private sealed class LocalUrls : IUrlHelper
	{
		public ActionContext ActionContext => new();
		public string? Action(UrlActionContext actionContext) => "/api/auth/complete";
		public string? Content(string? contentPath) => contentPath;
		public bool IsLocalUrl(string? url) =>
			url is { Length: > 0 } && url[0] == '/' && (url.Length == 1 || (url[1] != '/' && url[1] != '\\'));
		public string? Link(string? routeName, object? values) => null;
		public string? RouteUrl(UrlRouteContext routeContext) => null;
	}
}

/// <summary>Records what a controller asked the authentication layer to do, instead of writing cookies.</summary>
internal sealed class RecordingAuthentication : IAuthenticationService
{
	public List<(string? Scheme, ClaimsPrincipal Principal)> SignIns { get; } = new();
	public List<string?> SignOuts { get; } = new();
	public AuthenticationProperties? LastChallenge { get; private set; }

	public Task<AuthenticateResult> AuthenticateAsync(HttpContext context, string? scheme) =>
		Task.FromResult(AuthenticateResult.NoResult());

	public Task ChallengeAsync(HttpContext context, string? scheme, AuthenticationProperties? properties)
	{
		LastChallenge = properties;
		return Task.CompletedTask;
	}

	public Task ForbidAsync(HttpContext context, string? scheme, AuthenticationProperties? properties) =>
		Task.CompletedTask;

	public Task SignInAsync(
		HttpContext context, string? scheme, ClaimsPrincipal principal, AuthenticationProperties? properties)
	{
		SignIns.Add((scheme, principal));
		return Task.CompletedTask;
	}

	public Task SignOutAsync(HttpContext context, string? scheme, AuthenticationProperties? properties)
	{
		SignOuts.Add(scheme);
		return Task.CompletedTask;
	}
}

/// <summary>A clock a test moves by hand.</summary>
internal sealed class ManualClock(DateTime utcNow) : TimeProvider
{
	public DateTime UtcNow { get; set; } = utcNow;

	public override DateTimeOffset GetUtcNow() => new(DateTime.SpecifyKind(UtcNow, DateTimeKind.Utc));
}

/// <summary>
/// The in-memory store with one addition: a test can make something happen BETWEEN two steps of
/// the request under test — exactly where another request would land in a real race. Each hook
/// fires once, just before the named operation next runs, which makes "two requests at once"
/// deterministic instead of a matter of luck with threads.
/// </summary>
internal sealed class InterleavingUserRepository : IUserRepository
{
	private readonly InMemoryUserRepository _inner = new();
	private readonly Dictionary<string, Func<Task>> _hooks = new();

	/// <summary>How many times an account document was read, for the tests about caching.</summary>
	public int UserReads { get; private set; }

	/// <summary>Set to make every account read fail, as the store being unreachable would.</summary>
	public bool Unreachable { get; set; }

	/// <summary>Runs <paramref name="action"/> once, just before the next call to the operation.</summary>
	public void Before(string operation, Func<Task> action) => _hooks[operation] = action;

	private async Task FireAsync(string operation)
	{
		if (_hooks.Remove(operation, out var action))
		{
			await action();
		}
	}

	public async Task<UserDocument?> GetUserAsync(string userId, CancellationToken ct = default)
	{
		await FireAsync(nameof(GetUserAsync));
		UserReads++;
		if (Unreachable)
		{
			throw new InvalidOperationException("The store is unreachable.");
		}

		return await _inner.GetUserAsync(userId, ct);
	}

	public async Task<UserDocument?> TryReplaceUserAsync(UserDocument user, CancellationToken ct = default)
	{
		await FireAsync(nameof(TryReplaceUserAsync));
		return await _inner.TryReplaceUserAsync(user, ct);
	}

	public async Task<HandleClaimDocument?> TryReplaceHandleClaimAsync(
		HandleClaimDocument claim, CancellationToken ct = default)
	{
		await FireAsync(nameof(TryReplaceHandleClaimAsync));
		return await _inner.TryReplaceHandleClaimAsync(claim, ct);
	}

	public async Task DeleteIdentityLinkAsync(string identityKey, CancellationToken ct = default)
	{
		await FireAsync(nameof(DeleteIdentityLinkAsync));
		await _inner.DeleteIdentityLinkAsync(identityKey, ct);
	}

	public Task<IdentityLinkDocument?> GetIdentityLinkAsync(string identityKey, CancellationToken ct = default) =>
		_inner.GetIdentityLinkAsync(identityKey, ct);
	public Task<IdentityLinkDocument> CreateOrGetIdentityLinkAsync(IdentityLinkDocument link, CancellationToken ct = default) =>
		_inner.CreateOrGetIdentityLinkAsync(link, ct);
	public Task<IdentityLinkDocument> ReplaceIdentityLinkAsync(IdentityLinkDocument link, CancellationToken ct = default) =>
		_inner.ReplaceIdentityLinkAsync(link, ct);
	public Task<IReadOnlyList<string>> OtherAccountProvidersForEmailAsync(string email, string exceptUserId, CancellationToken ct = default) =>
		_inner.OtherAccountProvidersForEmailAsync(email, exceptUserId, ct);
	public Task<UserDocument> UpsertUserAsync(UserDocument user, CancellationToken ct = default) =>
		_inner.UpsertUserAsync(user, ct);
	public Task DeleteUserAsync(string userId, CancellationToken ct = default) => _inner.DeleteUserAsync(userId, ct);
	public Task<HandleClaimDocument?> GetHandleClaimAsync(string normalizedHandle, CancellationToken ct = default) =>
		_inner.GetHandleClaimAsync(normalizedHandle, ct);
	public Task<HandleClaimDocument> CreateOrGetHandleClaimAsync(HandleClaimDocument claim, CancellationToken ct = default) =>
		_inner.CreateOrGetHandleClaimAsync(claim, ct);
	public Task DeleteHandleClaimAsync(HandleClaimDocument claim, CancellationToken ct = default) =>
		_inner.DeleteHandleClaimAsync(claim, ct);
	public Task<ErasureMarkerDocument?> GetErasureMarkerAsync(string markerId, CancellationToken ct = default) =>
		_inner.GetErasureMarkerAsync(markerId, ct);
	public Task UpsertErasureMarkerAsync(ErasureMarkerDocument marker, CancellationToken ct = default) =>
		_inner.UpsertErasureMarkerAsync(marker, ct);
	public Task DeleteErasureMarkerAsync(string markerId, CancellationToken ct = default) =>
		_inner.DeleteErasureMarkerAsync(markerId, ct);
	public Task<FriendshipDocument?> GetFriendshipAsync(string pairId, CancellationToken ct = default) =>
		_inner.GetFriendshipAsync(pairId, ct);
	public Task<FriendshipDocument> CreateOrGetFriendshipAsync(FriendshipDocument friendship, CancellationToken ct = default) =>
		_inner.CreateOrGetFriendshipAsync(friendship, ct);
	public Task<FriendshipDocument> ReplaceFriendshipAsync(FriendshipDocument friendship, CancellationToken ct = default) =>
		_inner.ReplaceFriendshipAsync(friendship, ct);
	public Task DeleteFriendshipAsync(string pairId, CancellationToken ct = default) =>
		_inner.DeleteFriendshipAsync(pairId, ct);
	public Task<IReadOnlyList<FriendshipDocument>> FriendshipsOfAsync(string userId, CancellationToken ct = default) =>
		_inner.FriendshipsOfAsync(userId, ct);
}
