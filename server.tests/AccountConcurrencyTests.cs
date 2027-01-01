using CorroServer.Models;
using CorroServer.Services.Accounts;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// Two requests against one account at the same moment.
///
/// Every account change used to be read-modify-write with nothing checking that what was read was
/// still what was stored, so whichever request wrote last silently undid the other — and, worse,
/// a guard both had passed on the same stale copy protected nothing. Each test here puts a second
/// request exactly between the first one's read and its write, which is where a real race lands.
/// </summary>
public class AccountConcurrencyTests
{
	private static readonly DateTime Now = new(2026, 9, 2, 12, 0, 0, DateTimeKind.Utc);

	private static ExternalIdentity Google(string subject = "g-1") =>
		new(AuthProviders.Google, subject, "ana@example.test");

	private static ExternalIdentity Microsoft(string subject = "m-1") =>
		new(AuthProviders.Microsoft, subject, "ana@example.test");

	private static async Task<(InterleavingUserRepository Users, UserAccountService Accounts, string UserId)>
		AccountWithTwoMethodsAsync()
	{
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var account = await accounts.SignInAsync(Google(), Now);
		await accounts.LinkIdentityAsync(account.UserId, Microsoft(), Now);
		return (users, accounts, account.UserId);
	}

	[Fact]
	public async Task The_store_double_refuses_a_write_made_from_a_stale_copy()
	{
		// The rule the rest of this file stands on, checked on the double itself: if it allowed what
		// the real store refuses, every test below would pass for the wrong reason.
		var users = new InMemoryUserRepository();
		var stored = await users.UpsertUserAsync(new UserDocument { Id = "u1", UserId = "u1" });

		var first = await users.TryReplaceUserAsync(stored with { Email = "first@example.test" });
		var second = await users.TryReplaceUserAsync(stored with { Email = "second@example.test" });

		Assert.NotNull(first);
		Assert.Null(second);
		Assert.Equal("first@example.test", (await users.GetUserAsync("u1"))!.Email);
		Assert.Null(await users.TryReplaceUserAsync(new UserDocument { Id = "nobody", UserId = "nobody" }));
	}

	[Fact]
	public async Task Two_removals_at_once_cannot_take_away_the_last_way_in()
	{
		// Both requests read "two sign-in methods" and both used to pass the guard, each removing
		// one: an account with all its data and no way into it, for ever.
		var (users, accounts, userId) = await AccountWithTwoMethodsAsync();
		UnlinkResult? other = null;
		users.Before(nameof(IUserRepository.TryReplaceUserAsync), async () =>
			other = await accounts.UnlinkIdentityAsync(userId, AuthProviders.Microsoft, Now));

		var first = await accounts.UnlinkIdentityAsync(userId, AuthProviders.Google, Now);

		Assert.Equal(UnlinkOutcome.Unlinked, other!.Outcome);
		Assert.Equal(UnlinkOutcome.WouldLockAccountOut, first.Outcome);
		var account = await users.GetUserAsync(userId);
		var left = Assert.Single(account!.Identities);
		Assert.Equal(AuthProviders.Google, left.Issuer);
		// …and the one that is left really does open the account.
		var link = await users.GetIdentityLinkAsync(IdentityKey.For(left.Issuer, left.Subject));
		Assert.Equal(userId, link!.UserId);
		Assert.Equal(userId, (await accounts.SignInAsync(Google(), Now)).UserId);
	}

	[Fact]
	public async Task One_player_asking_for_several_names_at_once_ends_up_holding_one()
	{
		// Each request used to keep the claim it made, whichever name the account ended up wearing:
		// one account could take any number of names out of circulation, and nobody else could ever
		// have them or sit under them.
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var userId = (await accounts.SignInAsync(Google(), Now)).UserId;
		UserAccountService.HandleResult other = default;
		users.Before(nameof(IUserRepository.TryReplaceUserAsync), async () =>
			other = await accounts.SetHandleAsync(userId, "second", Now));

		var first = await accounts.SetHandleAsync(userId, "first", Now);

		Assert.Equal(UserAccountService.HandleOutcome.Ok, other.Outcome);
		Assert.Equal(UserAccountService.HandleOutcome.TooSoon, first.Outcome);
		Assert.Equal(Now + PlayerHandle.ChangeInterval, first.ChangeableAtUtc);
		Assert.Equal("second", (await users.GetUserAsync(userId))!.Handle);
		// The name that lost is free again: no claim, and somebody else can have it today.
		Assert.Null(await users.GetHandleClaimAsync("first"));
		var stranger = (await accounts.SignInAsync(Google("g-2"), Now)).UserId;
		Assert.Equal(
			UserAccountService.HandleOutcome.Ok,
			(await accounts.SetHandleAsync(stranger, "first", Now)).Outcome);
	}

	[Fact]
	public async Task Asking_for_the_same_name_twice_at_once_keeps_the_name()
	{
		// The request that lost must not give back a claim the account is wearing.
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var userId = (await accounts.SignInAsync(Google(), Now)).UserId;
		users.Before(nameof(IUserRepository.TryReplaceUserAsync), () => accounts.SetHandleAsync(userId, "ana", Now));

		await accounts.SetHandleAsync(userId, "ana", Now);

		Assert.Equal("ana", (await users.GetUserAsync(userId))!.Handle);
		Assert.Equal(userId, (await users.GetHandleClaimAsync("ana"))!.UserId);
	}

	[Fact]
	public async Task Two_players_reaching_for_the_same_cooled_down_name_cannot_both_get_it()
	{
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var former = (await accounts.SignInAsync(Google("g-0"), Now)).UserId;
		await accounts.SetHandleAsync(former, "prized", Now);
		await accounts.DeleteAccountAsync(former, Now);
		var later = Now + PlayerHandle.ReleaseCooldown + TimeSpan.FromDays(1);

		var ana = (await accounts.SignInAsync(Google("g-1"), later)).UserId;
		var berto = (await accounts.SignInAsync(Google("g-2"), later)).UserId;
		UserAccountService.HandleResult bertos = default;
		users.Before(nameof(IUserRepository.TryReplaceHandleClaimAsync), async () =>
			bertos = await accounts.SetHandleAsync(berto, "prized", later));

		var anas = await accounts.SetHandleAsync(ana, "prized", later);

		Assert.Equal(UserAccountService.HandleOutcome.Ok, bertos.Outcome);
		Assert.Equal(UserAccountService.HandleOutcome.Taken, anas.Outcome);
		Assert.Null((await users.GetUserAsync(ana))!.Handle);
		Assert.Equal(berto, (await users.GetHandleClaimAsync("prized"))!.UserId);
	}

	[Fact]
	public async Task Two_settings_saved_at_once_are_both_kept()
	{
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var userId = (await accounts.SignInAsync(Google(), Now)).UserId;
		users.Before(nameof(IUserRepository.TryReplaceUserAsync), () =>
			accounts.SetMessagePolicyAsync(userId, MessagePolicy.Nobody));

		await accounts.SetVisibilityAsync(userId, PresenceVisibility.Everyone);

		var account = await users.GetUserAsync(userId);
		Assert.Equal(PresenceVisibility.Everyone, account!.EffectiveVisibility);
		Assert.Equal(MessagePolicy.Nobody, account.EffectiveMessagePolicy);
	}

	[Fact]
	public async Task A_sign_in_landing_in_the_middle_of_a_removal_does_not_leave_a_method_that_opens_nothing()
	{
		// The removal has taken the login off the account and is about to delete its mapping. A
		// sign-in with that login finds a mapping the account does not list — which is also what an
		// interrupted LINK looks like — and records it again. Left there, the account would count a
		// way in that no longer exists, and the last-method guard would count it too.
		var (users, accounts, userId) = await AccountWithTwoMethodsAsync();
		users.Before(nameof(IUserRepository.DeleteIdentityLinkAsync), () => accounts.SignInAsync(Microsoft(), Now));

		var result = await accounts.UnlinkIdentityAsync(userId, AuthProviders.Microsoft, Now);

		Assert.Equal(UnlinkOutcome.Unlinked, result.Outcome);
		Assert.Equal(AuthProviders.Google, Assert.Single(result.User!.Identities).Issuer);
		Assert.Equal(AuthProviders.Google, Assert.Single((await users.GetUserAsync(userId))!.Identities).Issuer);
		Assert.Equal(
			UnlinkOutcome.WouldLockAccountOut,
			(await accounts.UnlinkIdentityAsync(userId, AuthProviders.Google, Now)).Outcome);
	}

	[Fact]
	public async Task A_sign_in_that_resolved_a_login_just_before_it_was_removed_opens_a_new_account()
	{
		// The other order: the mapping was read, then the whole removal ran. What the sign-in is
		// holding is a login that belongs to nobody now.
		var (users, accounts, userId) = await AccountWithTwoMethodsAsync();
		users.Before(nameof(IUserRepository.GetUserAsync), () =>
			accounts.UnlinkIdentityAsync(userId, AuthProviders.Microsoft, Now));

		var signedIn = await accounts.SignInAsync(Microsoft(), Now);

		Assert.NotEqual(userId, signedIn.UserId);
		Assert.Equal(AuthProviders.Google, Assert.Single((await users.GetUserAsync(userId))!.Identities).Issuer);
		Assert.Equal(
			signedIn.UserId,
			(await users.GetIdentityLinkAsync(IdentityKey.For(AuthProviders.Microsoft, "m-1")))!.UserId);
	}

	[Fact]
	public async Task Two_links_of_one_provider_at_once_leave_the_account_with_one()
	{
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var userId = (await accounts.SignInAsync(Google(), Now)).UserId;
		LinkResult? other = null;
		users.Before(nameof(IUserRepository.TryReplaceUserAsync), async () =>
			other = await accounts.LinkIdentityAsync(userId, Microsoft("m-other"), Now));

		var first = await accounts.LinkIdentityAsync(userId, Microsoft("m-1"), Now);

		Assert.Equal(LinkOutcome.Linked, other!.Outcome);
		Assert.Equal(LinkOutcome.ProviderAlreadyUsed, first.Outcome);
		var microsoft = Assert.Single((await users.GetUserAsync(userId))!.Identities, i => i.Issuer == AuthProviders.Microsoft);
		Assert.Equal("m-other", microsoft.Subject);
		// The login that lost is not left pointing at an account that does not list it.
		Assert.Null(await users.GetIdentityLinkAsync(IdentityKey.For(AuthProviders.Microsoft, "m-1")));
	}

	[Fact]
	public async Task A_change_that_keeps_losing_gives_up_without_writing()
	{
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var userId = (await accounts.SignInAsync(Google(), Now)).UserId;
		var attempts = 0;

		void Interfere() => users.Before(nameof(IUserRepository.TryReplaceUserAsync), async () =>
		{
			attempts++;
			Interfere();
			var current = await users.GetUserAsync(userId);
			await users.UpsertUserAsync(current!);
		});
		Interfere();

		await Assert.ThrowsAsync<AccountConcurrencyException>(() =>
			users.MutateUserAsync(userId, user => user with { Email = "never@example.test" }));

		Assert.Equal(UserRepositoryExtensions.MaxMutationAttempts, attempts);
		Assert.NotEqual("never@example.test", (await users.GetUserAsync(userId))!.Email);
	}

	[Fact]
	public async Task A_change_that_changes_nothing_writes_nothing()
	{
		var users = new InterleavingUserRepository();
		var accounts = AccountTestSupport.Service(users);
		var account = await accounts.SignInAsync(Google(), Now);

		var same = await users.MutateUserAsync(account.UserId, _ => null);

		Assert.Equal(account.ETag, same!.ETag);
		Assert.Null(await users.MutateUserAsync("nobody", user => user with { Email = "x" }));
	}
}
