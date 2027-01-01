using System.Security.Claims;
using CorroServer.Controllers;
using CorroServer.Extensions;
using CorroServer.Models;
using CorroServer.Services.Accounts;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// A session can be ENDED, and stays ended.
///
/// The session cookie is self-contained, so signing out used to be a request to the browser and
/// nothing else: a copy of the cookie went on opening the account, and renewing itself, for as
/// long as somebody used it. These tests pin what replaced that — one session ended on its own,
/// all of them ended together, and a long-lived connection noticing either.
/// </summary>
public class AccountSessionsTests
{
	private static readonly DateTime Now = new(2026, 9, 1, 12, 0, 0, DateTimeKind.Utc);

	private static ExternalIdentity Google(string subject = "g-1") =>
		new(AuthProviders.Google, subject, "ana@example.test");

	private static ExternalIdentity Microsoft(string subject = "m-1") =>
		new(AuthProviders.Microsoft, subject, "ana@example.test");

	private sealed class World
	{
		public InterleavingUserRepository Users { get; } = new();
		public ManualClock Clock { get; } = new(Now);
		public AccountSessions Sessions { get; }
		public UserAccountService Accounts { get; }

		public World()
		{
			Sessions = AccountTestSupport.Sessions(Users, Clock);
			Accounts = AccountTestSupport.Service(Users, Sessions);
		}

		/// <summary>Another server instance: the same store, none of this one's memory.</summary>
		public AccountSessions ElsewhereSessions() => AccountTestSupport.Sessions(Users, Clock);

		public async Task<ClaimsPrincipal> SignInAsync(ExternalIdentity? identity = null) =>
			AccountSessions.Issue(await Accounts.SignInAsync(identity ?? Google(), Now));
	}

	[Fact]
	public async Task A_session_just_issued_is_honoured()
	{
		var world = new World();
		var session = await world.SignInAsync();

		Assert.Equal(AccountSessions.Verdict.Valid, await world.Sessions.ValidateAsync(session));
		Assert.NotNull(world.Sessions.ActiveUserId(session));
	}

	[Fact]
	public async Task A_session_from_before_sessions_could_be_ended_still_works()
	{
		// Deploying this must not sign everybody out: a cookie that carries only the account id
		// matches an account whose sessions were never ended.
		var world = new World();
		var account = await world.Accounts.SignInAsync(Google(), Now);

		var verdict = await world.Sessions.ValidateAsync(SessionPrincipal.For(account.UserId));

		Assert.Equal(AccountSessions.Verdict.Valid, verdict);
	}

	[Fact]
	public async Task Signing_out_ends_that_session_on_the_server_and_no_other()
	{
		var world = new World();
		var laptop = await world.SignInAsync();
		var phone = await world.SignInAsync();

		await world.Sessions.EndAsync(laptop);

		// A copy of the laptop's cookie, replayed: refused. The phone never noticed.
		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(laptop));
		Assert.Equal(AccountSessions.Verdict.Valid, await world.Sessions.ValidateAsync(phone));
	}

	[Fact]
	public async Task A_signed_out_session_stays_ended_after_a_restart_and_on_another_server()
	{
		// The ending is stored on the account, not remembered by the process that did it.
		var world = new World();
		var laptop = await world.SignInAsync();
		var phone = await world.SignInAsync();
		await world.Sessions.EndAsync(laptop);

		var elsewhere = world.ElsewhereSessions();

		Assert.Equal(AccountSessions.Verdict.Ended, await elsewhere.ValidateAsync(laptop));
		Assert.Equal(AccountSessions.Verdict.Valid, await elsewhere.ValidateAsync(phone));
	}

	[Fact]
	public async Task Signing_out_everywhere_ends_every_session_and_the_next_sign_in_works()
	{
		var world = new World();
		var laptop = await world.SignInAsync();
		var phone = await world.SignInAsync();

		await world.Sessions.EndAllAsync(SessionPrincipal.UserId(laptop)!);

		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(laptop));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(phone));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.ElsewhereSessions().ValidateAsync(phone));
		Assert.Equal(AccountSessions.Verdict.Valid, await world.Sessions.ValidateAsync(await world.SignInAsync()));
	}

	[Fact]
	public async Task A_session_that_cannot_be_singled_out_ends_them_all_rather_than_none()
	{
		// A cookie issued before sessions had ids carries nothing to record. Signing it out must
		// still mean something, so it ends every session of the account.
		var world = new World();
		var account = await world.Accounts.SignInAsync(Google(), Now);
		var old = SessionPrincipal.For(account.UserId);

		await world.Sessions.EndAsync(old);

		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(old));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.ElsewhereSessions().ValidateAsync(old));
	}

	[Fact]
	public async Task The_list_of_ended_sessions_is_bounded_and_overflowing_it_ends_them_all()
	{
		var world = new World();
		var kept = await world.SignInAsync();
		var ended = new List<ClaimsPrincipal>();
		for (var i = 0; i <= AccountSessions.MaxEndedSessions; i++)
		{
			ended.Add(await world.SignInAsync());
			await world.Sessions.EndAsync(ended[^1]);
		}

		var account = await world.Users.GetUserAsync(SessionPrincipal.UserId(kept)!);

		// Never more than the cap on the document, and nothing that was ended came back to life.
		Assert.True(account!.EndedSessions.Count <= AccountSessions.MaxEndedSessions);
		var elsewhere = world.ElsewhereSessions();
		foreach (var session in ended)
		{
			Assert.Equal(AccountSessions.Verdict.Ended, await elsewhere.ValidateAsync(session));
		}
	}

	[Fact]
	public async Task An_ended_session_is_forgotten_once_no_copy_of_its_cookie_can_be_alive()
	{
		var world = new World();
		var laptop = await world.SignInAsync();
		await world.Sessions.EndAsync(laptop);

		world.Clock.UtcNow = Now + AccountTestSupport.SessionLifetime + TimeSpan.FromDays(1);
		await world.Sessions.EndAsync(await world.SignInAsync());

		var account = await world.Users.GetUserAsync(SessionPrincipal.UserId(laptop)!);
		Assert.DoesNotContain(account!.EndedSessions, e => e.Id == SessionPrincipal.SessionId(laptop));
		Assert.Single(account.EndedSessions);
	}

	[Fact]
	public async Task Removing_a_sign_in_method_ends_every_session_opened_before_it()
	{
		// The reason to remove a provider is very often that somebody else had it. Whatever they
		// opened with it must not stay open.
		var world = new World();
		var before = await world.SignInAsync();
		var userId = SessionPrincipal.UserId(before)!;
		await world.Accounts.LinkIdentityAsync(userId, Microsoft(), Now);
		var viaMicrosoft = await world.SignInAsync(Microsoft());

		var result = await world.Accounts.UnlinkIdentityAsync(userId, AuthProviders.Microsoft, Now);

		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(before));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(viaMicrosoft));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.ElsewhereSessions().ValidateAsync(viaMicrosoft));
		// The browser that did it is handed a session of the account as it is now.
		Assert.Equal(
			AccountSessions.Verdict.Valid,
			await world.Sessions.ValidateAsync(AccountSessions.Issue(result.User!)));
	}

	[Fact]
	public async Task Joining_two_accounts_ends_the_sessions_of_both()
	{
		var world = new World();
		var older = await world.Accounts.SignInAsync(Google(), new DateTime(2026, 1, 1));
		var newer = await world.Accounts.SignInAsync(Microsoft(), new DateTime(2026, 6, 1));
		var onOlder = AccountSessions.Issue(older);
		var onNewer = AccountSessions.Issue(newer);

		var merge = await world.Accounts.MergeAccountsAsync(
			newer.UserId, Google(), (_, _, _) => Task.FromResult(0), Now);

		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(onOlder));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(onNewer));
		Assert.Equal(
			AccountSessions.Verdict.Valid,
			await world.Sessions.ValidateAsync(AccountSessions.Issue(merge.User!)));
	}

	[Fact]
	public async Task Erasing_an_account_ends_its_sessions_everywhere()
	{
		var world = new World();
		var session = await world.SignInAsync();

		await world.Accounts.DeleteAccountAsync(SessionPrincipal.UserId(session)!, Now);

		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(session));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.ElsewhereSessions().ValidateAsync(session));
	}

	// ── a connection that authenticated earlier ───────────────────────────────────────────────

	[Fact]
	public async Task A_connection_opened_before_the_session_ended_stops_acting_for_the_account()
	{
		// A SignalR connection reads its principal once, at the handshake, and then lives for
		// hours. This is what the hub asks on every call, and it needs no storage to answer.
		var world = new World();
		var signedOut = await world.SignInAsync();
		var everywhere = await world.SignInAsync(Google("g-2"));
		var erased = await world.SignInAsync(Google("g-3"));
		var untouched = await world.SignInAsync(Google("g-4"));

		await world.Sessions.EndAsync(signedOut);
		await world.Sessions.EndAllAsync(SessionPrincipal.UserId(everywhere)!);
		await world.Accounts.DeleteAccountAsync(SessionPrincipal.UserId(erased)!, Now);
		var readsBefore = world.Users.UserReads;

		Assert.Null(world.Sessions.ActiveUserId(signedOut));
		Assert.Null(world.Sessions.ActiveUserId(everywhere));
		Assert.Null(world.Sessions.ActiveUserId(erased));
		Assert.Equal(SessionPrincipal.UserId(untouched), world.Sessions.ActiveUserId(untouched));
		Assert.Null(world.Sessions.ActiveUserId(null));
		Assert.Null(world.Sessions.ActiveUserId(new ClaimsPrincipal(new ClaimsIdentity())));
		Assert.Equal(readsBefore, world.Users.UserReads);
	}

	// ── the cost of asking ────────────────────────────────────────────────────────────────────

	[Fact]
	public async Task The_account_is_not_read_on_every_request()
	{
		var world = new World();
		var session = await world.SignInAsync();
		await world.Sessions.ValidateAsync(session);
		var reads = world.Users.UserReads;

		for (var i = 0; i < 50; i++)
		{
			Assert.Equal(AccountSessions.Verdict.Valid, await world.Sessions.ValidateAsync(session));
		}

		Assert.Equal(reads, world.Users.UserReads);
	}

	[Fact]
	public async Task Another_server_notices_an_ending_once_its_cached_answer_is_stale()
	{
		var world = new World();
		var session = await world.SignInAsync();
		var elsewhere = world.ElsewhereSessions();
		Assert.Equal(AccountSessions.Verdict.Valid, await elsewhere.ValidateAsync(session));

		await world.Sessions.EndAllAsync(SessionPrincipal.UserId(session)!);

		// Still inside the cache window: the other server has not asked again yet. This is the
		// documented bound, not a defect; here it is refused at once.
		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(session));
		world.Clock.UtcNow += AccountSessions.CacheLifetime;
		Assert.Equal(AccountSessions.Verdict.Ended, await elsewhere.ValidateAsync(session));
	}

	[Fact]
	public async Task A_store_that_cannot_be_reached_is_not_an_ended_session()
	{
		// An outage must not sign everybody out for good: the request is anonymous, the cookie stays.
		var world = new World();
		var session = await world.SignInAsync();
		world.Users.Unreachable = true;

		Assert.Equal(AccountSessions.Verdict.Unknown, await world.ElsewhereSessions().ValidateAsync(session));
	}

	// ── the cookie wiring ─────────────────────────────────────────────────────────────────────

	private static (ServiceProvider Services, CookieAuthenticationOptions Options) SessionCookie(
		IUserRepository users)
	{
		var services = new ServiceCollection()
			.AddLogging()
			.AddSingleton(users)
			.AddCorroAuthentication(new ConfigurationBuilder().Build())
			.BuildServiceProvider();
		var options = services.GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>()
			.Get(AuthenticationExtensions.SessionScheme);
		return (services, options);
	}

	private static async Task<CookieValidatePrincipalContext> PresentAsync(
		ServiceProvider services, CookieAuthenticationOptions options, ClaimsPrincipal principal)
	{
		var schemes = services.GetRequiredService<IAuthenticationSchemeProvider>();
		var scheme = await schemes.GetSchemeAsync(AuthenticationExtensions.SessionScheme);
		var http = new DefaultHttpContext { RequestServices = services };
		var context = new CookieValidatePrincipalContext(
			http,
			scheme!,
			options,
			new AuthenticationTicket(principal, AuthenticationExtensions.SessionScheme));
		await options.Events.ValidatePrincipal(context);
		return context;
	}

	[Fact]
	public async Task The_session_cookie_is_checked_against_the_account_on_every_request()
	{
		var users = new InterleavingUserRepository();
		var (services, options) = SessionCookie(users);
		var accounts = services.GetRequiredService<UserAccountService>();
		var sessions = services.GetRequiredService<AccountSessions>();
		var kept = AccountSessions.Issue(await accounts.SignInAsync(Google(), Now));
		var ended = AccountSessions.Issue(await accounts.SignInAsync(Google(), Now));
		await sessions.EndAsync(ended);

		var honoured = await PresentAsync(services, options, kept);
		var refused = await PresentAsync(services, options, ended);

		Assert.NotNull(honoured.Principal);
		Assert.Null(refused.Principal);
		// …and the dead cookie is dropped, not left for the browser to keep presenting.
		Assert.Contains(
			refused.HttpContext.Response.Headers.SetCookie,
			cookie => cookie!.StartsWith("corro.session=;", StringComparison.Ordinal));
	}

	[Fact]
	public async Task An_unreachable_store_refuses_the_request_but_keeps_the_cookie()
	{
		var users = new InterleavingUserRepository();
		var (services, options) = SessionCookie(users);
		var session = AccountSessions.Issue(
			await services.GetRequiredService<UserAccountService>().SignInAsync(Google("g-9"), Now));
		users.Unreachable = true;

		var context = await PresentAsync(services, options, session);

		Assert.Null(context.Principal);
		Assert.False(context.HttpContext.Response.Headers.ContainsKey("Set-Cookie"));
	}

	// ── the endpoints ─────────────────────────────────────────────────────────────────────────

	[Fact]
	public async Task The_sign_out_endpoint_ends_the_session_before_dropping_the_cookie()
	{
		var world = new World();
		var session = await world.SignInAsync();
		var (controller, authentication) = AccountTestSupport.AuthController(world.Users, session, world.Sessions);

		Assert.IsType<NoContentResult>(await controller.SignOutSession(default));

		Assert.Equal(AccountSessions.Verdict.Ended, await world.ElsewhereSessions().ValidateAsync(session));
		Assert.Equal(new string?[] { AuthenticationExtensions.SessionScheme }, authentication.SignOuts);
	}

	[Fact]
	public async Task Signing_out_with_no_session_is_still_an_ordinary_answer()
	{
		var world = new World();
		var (controller, _) = AccountTestSupport.AuthController(world.Users, null, world.Sessions);

		Assert.IsType<NoContentResult>(await controller.SignOutSession(default));
	}

	[Fact]
	public async Task The_sign_out_everywhere_endpoint_ends_every_session_including_this_one()
	{
		var world = new World();
		var here = await world.SignInAsync();
		var there = await world.SignInAsync();
		var (controller, authentication) = AccountTestSupport.AuthController(world.Users, here, world.Sessions);

		Assert.Null(AccountTestSupport.RunFilters(controller, nameof(AuthController.SignOutEverywhere)));
		Assert.IsType<NoContentResult>(await controller.SignOutEverywhere(default));

		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(here));
		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(there));
		Assert.Single(authentication.SignOuts);
	}

	[Fact]
	public async Task Removing_a_method_from_the_settings_keeps_this_browser_signed_in()
	{
		var world = new World();
		var session = await world.SignInAsync();
		var userId = SessionPrincipal.UserId(session)!;
		await world.Accounts.LinkIdentityAsync(userId, Microsoft(), Now);
		var (controller, authentication) = AccountTestSupport.AuthController(world.Users, session, world.Sessions);

		Assert.IsType<NoContentResult>(await controller.Unlink(AuthProviders.Microsoft, default));

		Assert.Equal(AccountSessions.Verdict.Ended, await world.Sessions.ValidateAsync(session));
		var (scheme, reissued) = Assert.Single(authentication.SignIns);
		Assert.Equal(AuthenticationExtensions.SessionScheme, scheme);
		Assert.Equal(AccountSessions.Verdict.Valid, await world.Sessions.ValidateAsync(reissued));
	}
}
