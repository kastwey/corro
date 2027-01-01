using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using CorroServer.Controllers;
using CorroServer.Extensions;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Accounts;
using CorroServer.Tests.Doubles;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Authentication.MicrosoftAccount;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Primitives;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// The HTTP surface of accounts, friends and presence: which verbs change things, who must be
/// signed in, how much a request may send, and what comes back through a URL.
/// </summary>
public class AccountEndpointTests
{
	private static readonly DateTime Now = new(2026, 9, 4, 12, 0, 0, DateTimeKind.Utc);

	private static readonly Type[] Controllers =
	{
		typeof(AuthController), typeof(FriendsController), typeof(PresenceController),
	};

	private static IEnumerable<(Type Controller, MethodInfo Action, HttpMethodAttribute Verb)> Actions() =>
		from controller in Controllers
		from action in controller.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
		from verb in action.GetCustomAttributes<HttpMethodAttribute>()
		select (controller, action, verb);

	private static bool RequiresAccount(Type controller, MethodInfo action) =>
		action.GetCustomAttribute<RequireAccountAttribute>() is not null
		|| controller.GetCustomAttribute<RequireAccountAttribute>() is not null;

	// ── verbs ─────────────────────────────────────────────────────────────────────────────────

	[Fact]
	public void Only_reads_and_the_two_provider_hops_are_ever_a_GET()
	{
		// The session cookie is SameSite=Lax: it rides along on any top-level GET from anywhere.
		// So this list is closed. A new GET has to be added here on purpose, by somebody who has
		// checked that it changes nothing — and "link" is conspicuously not on it any more.
		var gets = Actions()
			.Where(a => a.Verb.HttpMethods.Contains("GET"))
			.Select(a => $"{a.Controller.Name}.{a.Action.Name}")
			.OrderBy(name => name, StringComparer.Ordinal);

		Assert.Equal(
			new[]
			{
				"AuthController.Complete",
				"AuthController.GetMe",
				"AuthController.GetProviders",
				"AuthController.HandleAvailable",
				"AuthController.SignIn",
				"FriendsController.GetFriends",
				"PresenceController.GetOnline",
			},
			gets);
	}

	[Fact]
	public void Starting_a_link_is_a_form_post_from_the_app()
	{
		var link = typeof(AuthController).GetMethod(nameof(AuthController.Link))!;

		var verb = Assert.Single(link.GetCustomAttributes<HttpMethodAttribute>());
		Assert.Equal(new[] { "POST" }, verb.HttpMethods);
		Assert.Equal("link/{provider}", verb.Template);
		Assert.Contains("application/x-www-form-urlencoded", link.GetCustomAttribute<ConsumesAttribute>()!.ContentTypes);
		Assert.NotNull(link.GetCustomAttribute<RequireAccountAttribute>());
	}

	// ── who must be signed in ─────────────────────────────────────────────────────────────────

	[Fact]
	public void Everything_but_signing_in_and_asking_who_you_are_needs_an_account()
	{
		var open = Actions()
			.Where(a => !RequiresAccount(a.Controller, a.Action))
			.Select(a => $"{a.Controller.Name}.{a.Action.Name}")
			.OrderBy(name => name, StringComparer.Ordinal);

		Assert.Equal(
			new[]
			{
				"AuthController.Complete",
				"AuthController.GetMe",
				"AuthController.GetProviders",
				"AuthController.SignIn",
				"AuthController.SignOutSession",
			},
			open);
	}

	[Fact]
	public void The_filter_answers_401_before_the_action_runs_and_lets_a_signed_in_caller_through()
	{
		var users = new InMemoryUserRepository();
		var anonymous = AccountTestSupport.AuthController(users).Controller;
		var signedIn = AccountTestSupport.AuthController(users, SessionPrincipal.For("u1")).Controller;

		Assert.IsType<UnauthorizedResult>(AccountTestSupport.RunFilters(anonymous, nameof(AuthController.DeleteMe)));
		Assert.Null(AccountTestSupport.RunFilters(signedIn, nameof(AuthController.DeleteMe)));
		Assert.Null(AccountTestSupport.RunFilters(anonymous, nameof(AuthController.GetMe)));
		Assert.Equal("u1", RequireAccountAttribute.AccountOf(signedIn));
		// Reading the account on an action nobody guarded fails loudly rather than acting for nobody.
		Assert.Throws<InvalidOperationException>(() => RequireAccountAttribute.AccountOf(anonymous));
	}

	// ── how much a request may send ───────────────────────────────────────────────────────────

	[Fact]
	public void Every_account_endpoint_has_a_small_request_body_limit()
	{
		Assert.Equal(16 * 1024, AccountApiLimits.MaxBodyBytes);
		foreach (var controller in Controllers)
		{
			var limit = controller.GetCustomAttribute<RequestSizeLimitAttribute>();
			Assert.True(limit is not null, $"{controller.Name} has no request size limit.");

			// The attribute keeps its number private; what it applies is what the server enforces.
			var feature = new SizeFeature();
			var http = new DefaultHttpContext();
			http.Features.Set<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>(feature);
			var services = new ServiceCollection().AddLogging();
			services.AddControllers();
			var filter = (Microsoft.AspNetCore.Mvc.Filters.IAuthorizationFilter)limit.CreateInstance(
				services.BuildServiceProvider());
			filter.OnAuthorization(new Microsoft.AspNetCore.Mvc.Filters.AuthorizationFilterContext(
				new ActionContext(
					http,
					new Microsoft.AspNetCore.Routing.RouteData(),
					new Microsoft.AspNetCore.Mvc.Abstractions.ActionDescriptor()),
				new List<Microsoft.AspNetCore.Mvc.Filters.IFilterMetadata>()));
			Assert.Equal(AccountApiLimits.MaxBodyBytes, feature.MaxRequestBodySize);
		}
	}

	private sealed class SizeFeature : Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature
	{
		public bool IsReadOnly => false;
		public long? MaxRequestBodySize { get; set; }
	}

	// ── a setting is sent by name ─────────────────────────────────────────────────────────────

	[Theory]
	[InlineData("Everyone", true)]
	[InlineData(" everyone ", true)]
	[InlineData("2", false)] // the number behind "Everyone": not a name
	[InlineData("Everyone,Nobody", false)]
	[InlineData("", false)]
	[InlineData(null, false)]
	public async Task A_choice_is_accepted_only_by_one_of_its_own_names(string? sent, bool accepted)
	{
		var users = new InMemoryUserRepository();
		var account = await AccountTestSupport.Service(users).SignInAsync(
			new ExternalIdentity(AuthProviders.Google, "g-1", null), Now);
		var controller = AccountTestSupport.AuthController(users, SessionPrincipal.For(account.UserId)).Controller;

		var result = (await controller.SetVisibility(new(sent), default)).Result;

		if (accepted)
		{
			Assert.IsType<OkObjectResult>(result);
			Assert.Equal(PresenceVisibility.Everyone, (await users.GetUserAsync(account.UserId))!.EffectiveVisibility);
		}
		else
		{
			var refused = Assert.IsType<BadRequestObjectResult>(result);
			Assert.Contains("UNKNOWN_VISIBILITY", JsonSerializer.Serialize(refused.Value));
			Assert.Equal(PresenceVisibility.Friends, (await users.GetUserAsync(account.UserId))!.EffectiveVisibility);
		}
	}

	[Fact]
	public async Task The_message_policy_and_the_reading_go_through_the_same_door()
	{
		var users = new InMemoryUserRepository();
		var account = await AccountTestSupport.Service(users).SignInAsync(
			new ExternalIdentity(AuthProviders.Google, "g-1", null), Now);
		var controller = AccountTestSupport.AuthController(users, SessionPrincipal.For(account.UserId)).Controller;

		var policy = Assert.IsType<OkObjectResult>((await controller.SetMessagePolicy(new("anyone"), default)).Result);
		var refused = Assert.IsType<BadRequestObjectResult>((await controller.SetMessagePolicy(new("0"), default)).Result);

		Assert.Contains("Anyone", JsonSerializer.Serialize(policy.Value));
		Assert.Contains("UNKNOWN_MESSAGE_POLICY", JsonSerializer.Serialize(refused.Value));
		Assert.Equal(MessagePolicy.Anyone, (await users.GetUserAsync(account.UserId))!.EffectiveMessagePolicy);
	}

	// ── the sign-in stand-in ──────────────────────────────────────────────────────────────────

	private static AuthProviderCatalog StandInCatalog() =>
		new(new[] { new AuthProviderDescriptor(AuthProviders.E2E, IsTestDouble: true) });

	[Theory]
	[InlineData("Production")]
	[InlineData("Development")]
	[InlineData("Staging")]
	public async Task The_sign_in_stand_in_refuses_outside_the_E2E_environment_even_if_registered(string environment)
	{
		// It is only ever registered under E2E. This is the second lock, for the day a refactor
		// registers it somewhere else: behind it is "sign in as anybody by naming them".
		var users = new InMemoryUserRepository();
		var (controller, authentication) = AccountTestSupport.AuthController(
			users, catalog: StandInCatalog(), environment: environment);
		controller.HttpContext.Request.QueryString = new QueryString("?subject=victim");

		var signIn = await controller.SignIn(AuthProviders.E2E, "/", default);

		Assert.IsType<NotFoundObjectResult>(signIn);
		Assert.Empty(authentication.SignIns);
		Assert.Null(await users.GetIdentityLinkAsync(IdentityKey.For(AuthProviders.E2E, "victim")));

		var account = await AccountTestSupport.Service(users).SignInAsync(
			new ExternalIdentity(AuthProviders.Google, "g-1", null), Now);
		var (signedIn, _) = AccountTestSupport.AuthController(
			users, SessionPrincipal.For(account.UserId), catalog: StandInCatalog(), environment: environment);
		Assert.IsType<NotFoundObjectResult>(await signedIn.Link(AuthProviders.E2E, "/", default));
		Assert.Single((await users.GetUserAsync(account.UserId))!.Identities);
	}

	[Fact]
	public async Task Under_E2E_the_stand_in_signs_in_and_links_as_the_suite_relies_on()
	{
		var users = new InMemoryUserRepository();
		var (controller, authentication) = AccountTestSupport.AuthController(
			users, catalog: StandInCatalog(), environment: "E2E");
		controller.HttpContext.Request.QueryString = new QueryString("?subject=ana");

		var signIn = Assert.IsType<RedirectResult>(await controller.SignIn(AuthProviders.E2E, "/?game=1", default));

		Assert.Equal("/?game=1", signIn.Url);
		var session = Assert.Single(authentication.SignIns, s => s.Scheme == AuthenticationExtensions.SessionScheme).Principal;
		Assert.NotEqual(string.Empty, SessionPrincipal.SessionId(session));

		// Linking reads the subject from the posted form, since a link no longer has a query string.
		var (linking, _) = AccountTestSupport.AuthController(users, session, catalog: StandInCatalog(), environment: "E2E");
		linking.HttpContext.Request.ContentType = "application/x-www-form-urlencoded";
		linking.HttpContext.Request.Form = new FormCollection(
			new Dictionary<string, StringValues> { ["subject"] = "ana" });

		var link = Assert.IsType<RedirectResult>(await linking.Link(AuthProviders.E2E, "/", default));

		Assert.Equal("/?linkResult=already_linked&linkProvider=e2e", link.Url);
	}

	[Fact]
	public async Task A_real_provider_is_challenged_with_the_mode_signed_into_the_round_trip()
	{
		var users = new InMemoryUserRepository();
		var account = await AccountTestSupport.Service(users).SignInAsync(
			new ExternalIdentity(AuthProviders.Google, "g-1", null), Now);
		var catalog = new AuthProviderCatalog(new[] { new AuthProviderDescriptor(AuthProviders.Microsoft, false) });
		var (controller, _) = AccountTestSupport.AuthController(
			users, SessionPrincipal.For(account.UserId), catalog: catalog);

		var link = Assert.IsType<ChallengeResult>(await controller.Link(AuthProviders.Microsoft, "//evil.example/", default));
		var signIn = Assert.IsType<ChallengeResult>(await controller.SignIn(AuthProviders.Microsoft, "/lobby?x=1", default));

		Assert.Equal("link", link.Properties!.Items["corro.mode"]);
		Assert.Equal("signin", signIn.Properties!.Items["corro.mode"]);
		Assert.Equal(AuthProviders.Microsoft, link.Properties.Items["corro.provider"]);
		// A destination outside this site never makes it into the round trip.
		Assert.Equal("/", link.Properties.Items["returnUrl"]);
		Assert.Equal("/lobby?x=1", signIn.Properties.Items["returnUrl"]);
		Assert.IsType<NotFoundObjectResult>(await controller.Link("nonesuch", "/", default));
	}

	// ── friends ───────────────────────────────────────────────────────────────────────────────

	private sealed class FriendsWorld
	{
		public InMemoryUserRepository Users { get; } = new();
		public InMemoryGameRepository Games { get; } = new();
		public PresenceRegistry Presence { get; } = new();
		public GameSessionRegistry Sessions { get; }
		public FriendshipService Friendships { get; }

		public FriendsWorld()
		{
			Sessions = new GameSessionRegistry(
				new FakeHubContext(), Games, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer());
			Friendships = new FriendshipService(Users);
		}

		public async Task PlayerAsync(string userId, string handle, PresenceVisibility visibility)
		{
			var normalized = PlayerHandle.Normalize(handle);
			await Users.CreateOrGetHandleClaimAsync(new HandleClaimDocument
			{
				Id = normalized, Handle = normalized, UserId = userId, ClaimedAtUtc = Now,
			});
			await Users.UpsertUserAsync(new UserDocument
			{
				Id = userId, UserId = userId, Handle = handle, Visibility = visibility,
				CreatedAtUtc = Now, LastSignInUtc = Now,
			});
		}

		public FriendsController ControllerFor(string userId) =>
			new(Friendships, Games, Sessions, Presence, Users)
			{
				ControllerContext = new ControllerContext
				{
					HttpContext = new DefaultHttpContext { User = SessionPrincipal.For(userId) },
				},
			};

		public async Task<string?> JoinableTableOfOnlyFriendAsync(string readerId)
		{
			var answer = (await ControllerFor(readerId).GetFriends(default)).Value;
			var friends = JsonSerializer.SerializeToElement(answer, new JsonSerializerOptions(JsonSerializerDefaults.Web))
				.GetProperty("friends");
			return friends.EnumerateArray().Single().GetProperty("joinableGameId").GetString();
		}
	}

	[Theory]
	[InlineData(PresenceVisibility.Everyone, true)]
	[InlineData(PresenceVisibility.Friends, true)]
	[InlineData(PresenceVisibility.Nobody, false)]
	public async Task A_friend_who_chose_to_be_seen_by_nobody_is_not_given_away_by_their_table(
		PresenceVisibility friendsVisibility, bool tableNamed)
	{
		// "Nobody" is promised to mean friends too. The friends list used to hand a friend the id
		// of the table a hidden player was at: connected, right now, and where.
		var world = new FriendsWorld();
		await world.PlayerAsync("u-ana", "ana", PresenceVisibility.Everyone);
		await world.PlayerAsync("u-berto", "berto", PresenceVisibility.Everyone);
		await world.Friendships.RequestAsync("u-ana", "berto", Now);
		await world.Friendships.RespondAsync("u-berto", "ana", accept: true, Now);
		await world.PlayerAsync("u-berto", "berto", friendsVisibility);

		await world.Games.CreateGameAsync(new GameDocument
		{
			Id = "game-T1", GameId = "T1", HostId = "p0", InviteCode = "T1",
			Status = GameStatus.WaitingForPlayers, MaxPlayers = 4,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "p0", Name = "berto", Token = "disc", PlayerSecretId = "s0", IsHost = true, UserId = "u-berto" },
			},
		});
		world.Presence.Add("u-berto", "c-berto");
		world.Sessions.MapLobbyConnection("c-berto", "T1");

		var table = await world.JoinableTableOfOnlyFriendAsync("u-ana");

		Assert.Equal(tableNamed ? "T1" : null, table);
	}

	// ── what comes back through a URL ─────────────────────────────────────────────────────────

	[Fact]
	public async Task An_outcome_is_added_to_a_destination_that_already_has_a_query()
	{
		var users = new InMemoryUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var ana = await accounts.SignInAsync(new ExternalIdentity(AuthProviders.E2E, "ana", null), Now);
		await accounts.SignInAsync(new ExternalIdentity(AuthProviders.E2E, "berto", null), Now);
		var (controller, _) = AccountTestSupport.AuthController(
			users, SessionPrincipal.For(ana.UserId), catalog: StandInCatalog(), environment: "E2E");
		controller.HttpContext.Request.ContentType = "application/x-www-form-urlencoded";
		controller.HttpContext.Request.Form = new FormCollection(
			new Dictionary<string, StringValues> { ["subject"] = "berto" });

		var link = Assert.IsType<RedirectResult>(await controller.Link(AuthProviders.E2E, "/?game=ABC#seat", default));

		Assert.Equal("/?game=ABC&linkResult=claimed&linkProvider=e2e#seat", link.Url);
	}
}
