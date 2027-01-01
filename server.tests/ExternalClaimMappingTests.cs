using System.Security.Claims;
using System.Text.Json;
using CorroServer.Extensions;
using CorroServer.Models;
using CorroServer.Services.Accounts;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Authentication.MicrosoftAccount;
using Microsoft.AspNetCore.Authentication.OAuth;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// Which provider may say "this address was verified".
///
/// The claim was read and never mapped, so it was always absent and the "you already have an
/// account" notice could not fire anywhere but in a unit test that set the flag by hand. Mapping it
/// is also the moment it could become a leak, so each provider is pinned separately.
/// </summary>
public class ExternalClaimMappingTests
{
	private static readonly DateTime Now = new(2026, 9, 5, 12, 0, 0, DateTimeKind.Utc);

	private static ServiceProvider ServicesWith(params (string Key, string Value)[] settings) =>
		new ServiceCollection()
			.AddLogging()
			.AddSingleton<IUserRepository, InMemoryUserRepository>()
			.AddCorroAuthentication(new ConfigurationBuilder()
				.AddInMemoryCollection(settings.ToDictionary(s => s.Key, s => (string?)s.Value))
				.Build())
			.BuildServiceProvider();

	/// <summary>The principal a handler would build from a provider's profile document.</summary>
	private static ClaimsPrincipal PrincipalFrom(OAuthOptions options, string profileJson)
	{
		var identity = new ClaimsIdentity("test");
		using var profile = JsonDocument.Parse(profileJson);
		foreach (var action in options.ClaimActions)
		{
			action.Run(profile.RootElement, identity, "issuer");
		}

		return new ClaimsPrincipal(identity);
	}

	private static GoogleOptions Google() =>
		ServicesWith(("Authentication:Google:ClientId", "id"), ("Authentication:Google:ClientSecret", "secret"))
			.GetRequiredService<IOptionsMonitor<GoogleOptions>>().Get(AuthProviders.Google);

	private static MicrosoftAccountOptions Microsoft() =>
		ServicesWith(("Authentication:Microsoft:ClientId", "id"), ("Authentication:Microsoft:ClientSecret", "secret"))
			.GetRequiredService<IOptionsMonitor<MicrosoftAccountOptions>>().Get(AuthProviders.Microsoft);

	[Theory]
	[InlineData("true", true)]
	[InlineData("false", false)]
	[InlineData("\"true\"", true)] // some deployments send it as a string
	public void Google_says_whether_it_verified_the_address(string sent, bool verified)
	{
		var principal = PrincipalFrom(
			Google(), $$"""{"sub":"1234","email":"ana@example.test","email_verified":{{sent}}}""");

		var identity = ExternalLogin.FromPrincipal(principal, AuthProviders.Google);

		Assert.Equal("1234", identity!.Subject);
		Assert.Equal("ana@example.test", identity.Email);
		Assert.Equal(verified, identity.EmailVerified);
	}

	[Fact]
	public void A_Google_profile_that_says_nothing_about_verification_is_not_verified()
	{
		var principal = PrincipalFrom(Google(), """{"sub":"1234","email":"ana@example.test"}""");

		Assert.False(ExternalLogin.FromPrincipal(principal, AuthProviders.Google)!.EmailVerified);
	}

	[Fact]
	public void Microsoft_is_never_trusted_for_it_whatever_the_profile_claims()
	{
		// The handler reads the Graph profile: its addresses are directory attributes an
		// administrator sets to anything, and it has no verification claim. Nothing invents one —
		// not even a profile that carries a field with the right name.
		var principal = PrincipalFrom(
			Microsoft(),
			"""{"id":"abcd","mail":"victim@example.test","userPrincipalName":"victim@example.test","email_verified":true}""");

		var identity = ExternalLogin.FromPrincipal(principal, AuthProviders.Microsoft);

		Assert.Equal("abcd", identity!.Subject);
		Assert.Equal("victim@example.test", identity.Email);
		Assert.False(identity.EmailVerified);
	}

	[Fact]
	public void Apple_is_believed_when_its_token_says_so()
	{
		// Its handler copies every ID-token claim onto the principal, so the claim arrives under its
		// own name with no mapping of ours.
		var verified = new ClaimsPrincipal(new ClaimsIdentity(new[]
		{
			new Claim(ClaimTypes.NameIdentifier, "000123.abc"),
			new Claim(ClaimTypes.Email, "ana@privaterelay.example"),
			new Claim(ExternalClaimMapping.EmailVerifiedClaim, "true"),
		}));

		Assert.True(ExternalLogin.FromPrincipal(verified, AuthProviders.Apple)!.EmailVerified);
	}

	// ── what the notice may then say ──────────────────────────────────────────────────────────

	[Fact]
	public async Task A_Microsoft_sign_in_never_learns_that_an_address_has_an_account()
	{
		// The enumeration the flag exists to prevent: a stranger with a tenant of their own sets
		// their address to yours and signs in, to see whether the service says you are here.
		var users = new InMemoryUserRepository();
		var accounts = AccountTestSupport.Service(users);
		await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Google, "g-victim", "victim@example.test", true), Now);
		var probe = ExternalLogin.FromPrincipal(
			PrincipalFrom(Microsoft(), """{"id":"probe","mail":"victim@example.test"}"""), AuthProviders.Microsoft)!;

		var account = await accounts.SignInAsync(probe, Now.AddDays(1));

		Assert.Empty(await accounts.ExistingAccountProvidersAsync(account, probe));
	}

	[Fact]
	public async Task An_account_made_with_an_address_nobody_verified_is_not_announced_to_its_real_owner()
	{
		// The other direction. Somebody makes an account with an address they merely typed; when
		// the address's real owner later signs in, "the account you already had" is not theirs.
		var users = new InMemoryUserRepository();
		var accounts = AccountTestSupport.Service(users);
		await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Microsoft, "squatter", "ana@example.test"), Now);
		var owner = new ExternalIdentity(AuthProviders.Google, "g-ana", "ana@example.test", EmailVerified: true);

		var account = await accounts.SignInAsync(owner, Now.AddDays(1));

		Assert.Empty(await accounts.ExistingAccountProvidersAsync(account, owner));
	}

	[Fact]
	public async Task Two_verified_sign_ins_with_one_address_are_still_told_about_each_other()
	{
		// The feature itself, alive: what the two refusals above must not have switched off.
		var users = new InMemoryUserRepository();
		var accounts = AccountTestSupport.Service(users);
		await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Apple, "a-ana", "ana@example.test", true), Now);
		var google = ExternalLogin.FromPrincipal(
			PrincipalFrom(Google(), """{"sub":"g-ana","email":"Ana@Example.test","email_verified":true}"""),
			AuthProviders.Google)!;

		var account = await accounts.SignInAsync(google, Now.AddDays(1));

		Assert.Equal(new[] { AuthProviders.Apple }, await accounts.ExistingAccountProvidersAsync(account, google));
	}

	[Fact]
	public async Task Verification_is_remembered_per_login_and_follows_what_the_provider_last_said()
	{
		var users = new InMemoryUserRepository();
		var accounts = AccountTestSupport.Service(users);

		var first = await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Google, "g-1", "ana@example.test", true), Now);
		var later = await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Google, "g-1", "ana@example.test", false), Now.AddDays(1));

		Assert.True(Assert.Single(first.Identities).EmailVerified);
		Assert.False(Assert.Single(later.Identities).EmailVerified);
	}

	[Fact]
	public async Task An_address_too_long_to_be_stored_whole_is_never_compared()
	{
		// Stored addresses are cut at forty characters. Two different long ones sharing their first
		// forty would read as one account — so a long one is simply not a reason to say anything.
		var shared = new string('a', 40);
		var users = new InMemoryUserRepository();
		var accounts = AccountTestSupport.Service(users);
		await accounts.SignInAsync(
			new ExternalIdentity(AuthProviders.Apple, "a-1", $"{shared}-one@example.test", true), Now);
		var other = new ExternalIdentity(AuthProviders.Google, "g-2", $"{shared}-two@example.test", true);

		var account = await accounts.SignInAsync(other, Now.AddDays(1));

		Assert.Empty(await accounts.ExistingAccountProvidersAsync(account, other));
	}
}
