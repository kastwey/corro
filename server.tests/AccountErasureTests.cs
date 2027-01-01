using CorroServer.Models;
using CorroServer.Services.Accounts;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// What erasing an account leaves behind, and for how long: as little as stops the erasure being
/// used as a trick, and nothing that names the account.
/// </summary>
public class AccountErasureTests
{
	private static readonly DateTime Now = new(2026, 9, 3, 12, 0, 0, DateTimeKind.Utc);

	private static ExternalIdentity Google(string subject = "g-1") =>
		new(AuthProviders.Google, subject, "ana@example.test");

	private static ExternalIdentity Microsoft(string subject = "m-1") =>
		new(AuthProviders.Microsoft, subject, "ana@example.test");

	private static (InMemoryUserRepository Users, UserAccountService Accounts) NewWorld()
	{
		var users = new InMemoryUserRepository();
		return (users, AccountTestSupport.Service(users));
	}

	[Fact]
	public async Task The_released_username_no_longer_points_at_the_erased_account()
	{
		var (users, accounts) = NewWorld();
		var account = await accounts.SignInAsync(Google(), Now);
		await accounts.SetHandleAsync(account.UserId, "ana", Now);

		await accounts.DeleteAccountAsync(account.UserId, Now.AddDays(40));

		var claim = await users.GetHandleClaimAsync("ana");
		Assert.Equal(string.Empty, claim!.UserId);
		Assert.Equal(Now.AddDays(40), claim.ReleasedAtUtc);
	}

	[Fact]
	public async Task A_name_released_by_an_erased_account_is_nobodys_for_its_cooldown()
	{
		// With no owner recorded, "the asker is the owner" must not be true of somebody who has no
		// account either: two blanks are not the same person.
		var (users, accounts) = NewWorld();
		var account = await accounts.SignInAsync(Google(), Now);
		await accounts.SetHandleAsync(account.UserId, "ana", Now);
		var erasedAt = Now.AddDays(40);
		await accounts.DeleteAccountAsync(account.UserId, erasedAt);

		Assert.Equal(
			SeatName.Outcome.Taken,
			(await SeatName.ResolveAsync(users, null, "ana", erasedAt.AddDays(1))).Outcome);
		Assert.Equal(
			SeatName.Outcome.Taken,
			(await SeatName.ResolveAsync(users, string.Empty, "ana", erasedAt.AddDays(1))).Outcome);
		Assert.False(PlayerHandle.CanTakeOver(new HandleClaim(string.Empty, erasedAt), string.Empty, erasedAt));
		Assert.False(PlayerHandle.CanTakeOver(new HandleClaim(string.Empty, erasedAt), null, erasedAt));

		var returning = await accounts.SignInAsync(Google(), erasedAt.AddDays(1));
		Assert.Equal(
			UserAccountService.HandleOutcome.Taken,
			(await accounts.SetHandleAsync(returning.UserId, "ana", erasedAt.AddDays(1))).Outcome);
		Assert.Equal(
			SeatName.Outcome.Ok,
			(await SeatName.ResolveAsync(users, null, "ana", erasedAt + PlayerHandle.ReleaseCooldown)).Outcome);
	}

	[Fact]
	public async Task Erasing_and_signing_in_again_does_not_reset_the_thirty_days()
	{
		// It used to: a new account has never changed its name. One login could take a new username
		// — and leave the old one untakeable for a month — every afternoon.
		var (_, accounts) = NewWorld();
		var account = await accounts.SignInAsync(Google(), Now);
		await accounts.SetHandleAsync(account.UserId, "first", Now);
		await accounts.DeleteAccountAsync(account.UserId, Now.AddDays(1));

		var returning = await accounts.SignInAsync(Google(), Now.AddDays(2));
		var tooSoon = await accounts.SetHandleAsync(returning.UserId, "second", Now.AddDays(2));
		var allowed = await accounts.SetHandleAsync(returning.UserId, "second", Now + PlayerHandle.ChangeInterval);

		Assert.NotEqual(account.UserId, returning.UserId);
		Assert.Equal(UserAccountService.HandleOutcome.TooSoon, tooSoon.Outcome);
		Assert.Equal(Now + PlayerHandle.ChangeInterval, tooSoon.ChangeableAtUtc);
		Assert.Equal(UserAccountService.HandleOutcome.Ok, allowed.Outcome);
	}

	[Fact]
	public async Task The_marker_holds_a_hash_and_a_date_and_nothing_else_about_the_account()
	{
		var (users, accounts) = NewWorld();
		var account = await accounts.SignInAsync(Google("1234567890"), Now);
		await accounts.SetHandleAsync(account.UserId, "first", Now);

		await accounts.DeleteAccountAsync(account.UserId, Now.AddDays(1));

		var markerId = IdentityKey.ErasureMarkerFor(AuthProviders.Google, "1234567890");
		var marker = await users.GetErasureMarkerAsync(markerId);
		Assert.NotNull(marker);
		Assert.Equal(Now, marker.HandleChangedAtUtc);
		Assert.Equal(Now + PlayerHandle.ChangeInterval, marker.ExpiresAtUtc);
		Assert.Equal((int)(PlayerHandle.ChangeInterval - TimeSpan.FromDays(1)).TotalSeconds, marker.Ttl);
		Assert.DoesNotContain("1234567890", marker.Id);
		Assert.DoesNotContain(account.UserId, marker.Id);
		// Never mistaken for a login: those keys always contain a colon, and this never does.
		Assert.DoesNotContain(':', marker.Id);
		Assert.Contains(':', IdentityKey.For(AuthProviders.Google, "1234567890"));
		// The same login always gives the same marker, and another login another.
		Assert.Equal(markerId, IdentityKey.ErasureMarkerFor(AuthProviders.Google, "1234567890"));
		Assert.NotEqual(markerId, IdentityKey.ErasureMarkerFor(AuthProviders.Microsoft, "1234567890"));
	}

	[Fact]
	public async Task Nothing_is_kept_when_there_is_no_interval_left_to_protect()
	{
		var (users, accounts) = NewWorld();
		var never = await accounts.SignInAsync(Google("g-never"), Now);
		var longAgo = await accounts.SignInAsync(Google("g-long-ago"), Now);
		await accounts.SetHandleAsync(longAgo.UserId, "oldname", Now);

		await accounts.DeleteAccountAsync(never.UserId, Now.AddDays(1));
		await accounts.DeleteAccountAsync(longAgo.UserId, Now + PlayerHandle.ChangeInterval);

		Assert.Null(await users.GetErasureMarkerAsync(IdentityKey.ErasureMarkerFor(AuthProviders.Google, "g-never")));
		Assert.Null(await users.GetErasureMarkerAsync(IdentityKey.ErasureMarkerFor(AuthProviders.Google, "g-long-ago")));
	}

	[Fact]
	public async Task The_marker_is_used_once_and_removed()
	{
		var (users, accounts) = NewWorld();
		var account = await accounts.SignInAsync(Google(), Now);
		await accounts.SetHandleAsync(account.UserId, "first", Now);
		await accounts.DeleteAccountAsync(account.UserId, Now.AddDays(1));

		var returning = await accounts.SignInAsync(Google(), Now.AddDays(2));

		Assert.Equal(Now, returning.HandleChangedAtUtc);
		Assert.Null(await users.GetErasureMarkerAsync(IdentityKey.ErasureMarkerFor(AuthProviders.Google, "g-1")));
	}

	[Fact]
	public async Task A_marker_that_has_run_out_means_nothing()
	{
		var (users, accounts) = NewWorld();
		var account = await accounts.SignInAsync(Google(), Now);
		await accounts.SetHandleAsync(account.UserId, "first", Now);
		await accounts.DeleteAccountAsync(account.UserId, Now.AddDays(1));

		var returning = await accounts.SignInAsync(Google(), Now + PlayerHandle.ChangeInterval);

		Assert.Null(returning.HandleChangedAtUtc);
		Assert.Null(await users.GetErasureMarkerAsync(IdentityKey.ErasureMarkerFor(AuthProviders.Google, "g-1")));
	}

	[Fact]
	public async Task Every_login_of_the_erased_account_is_covered_and_so_is_one_removed_first()
	{
		// Otherwise the way round would be to link a second provider, and come back through that.
		var (_, accounts) = NewWorld();
		var account = await accounts.SignInAsync(Google(), Now);
		await accounts.LinkIdentityAsync(account.UserId, Microsoft(), Now);
		await accounts.LinkIdentityAsync(account.UserId, new ExternalIdentity(AuthProviders.Apple, "a-1", null), Now);
		await accounts.SetHandleAsync(account.UserId, "first", Now);

		await accounts.UnlinkIdentityAsync(account.UserId, AuthProviders.Apple, Now.AddDays(1));
		await accounts.DeleteAccountAsync(account.UserId, Now.AddDays(1));

		foreach (var identity in new[] { Microsoft(), new ExternalIdentity(AuthProviders.Apple, "a-1", null) })
		{
			var returning = await accounts.SignInAsync(identity, Now.AddDays(2));
			Assert.Equal(
				UserAccountService.HandleOutcome.TooSoon,
				(await accounts.SetHandleAsync(returning.UserId, "second", Now.AddDays(2))).Outcome);
		}
	}
}
