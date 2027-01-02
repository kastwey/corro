using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Accounts;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// Joining two accounts that turn out to be one person.
///
/// This does not weaken the (issuer, subject) rule; it rests on the same evidence that authorises
/// linking. The caller is signed into one account AND has just completed a login that opens the
/// other — holding both is what proves they own both. Nothing here is ever reached by asserting an
/// email address.
///
/// What these mostly pin is that NOTHING IS LOST: the seats change hands before anything is
/// deleted, and every table stays reachable at each step.
/// </summary>
public class AccountMergeTests
{
	private static ExternalIdentity Id(string issuer, string subject) =>
		new(issuer, subject, Email: "juanjo@example.test", EmailVerified: true);

	private static UserAccountService NewService(InMemoryUserRepository users) =>
		AccountTestSupport.Service(users);

	private static GameDocument TableFor(string gameId, string userId) => new()
	{
		Id = $"game-{gameId}",
		GameId = gameId,
		Status = GameStatus.WaitingForPlayers,
		HostId = "p1",
		InviteCode = gameId,
		Players = new List<LobbyPlayer>
		{
			new()
			{
				Id = "p1", Name = "Ana", Token = "disc", IsHost = true,
				PlayerSecretId = "secret", RejoinCode = "AAAABBBB", UserId = userId,
			},
		},
	};

	/// <summary>Two accounts for one person: an older one with a table, and a newer one.</summary>
	private static async Task<(InMemoryUserRepository Users, InMemoryGameRepository Games,
		UserAccountService Service, UserDocument Older, UserDocument Newer)> TwoAccountsAsync()
	{
		var users = new InMemoryUserRepository();
		var games = new InMemoryGameRepository();
		var service = NewService(users);

		var older = await service.SignInAsync(Id("google", "g-1"), new DateTime(2026, 1, 1));
		await games.CreateGameAsync(TableFor("OLD111", older.UserId));

		var newer = await service.SignInAsync(Id("microsoft", "m-1"), new DateTime(2026, 6, 1));
		return (users, games, service, older, newer);
	}

	[Fact]
	public async Task Proving_both_logins_joins_the_accounts_and_keeps_the_older_one()
	{
		var (users, games, service, older, newer) = await TwoAccountsAsync();

		var result = await service.MergeAccountsAsync(
			signedInUserId: newer.UserId,
			provenIdentity: Id("google", "g-1"),
			reassignSeats: TestFixtures.TablesOver(games).ReassignSeatsAsync,
			utcNow: DateTime.UtcNow);

		Assert.Equal(MergeOutcome.Merged, result.Outcome);
		Assert.Equal(older.UserId, result.User!.UserId);
		// Both logins now open it, which is the whole point.
		Assert.Equal(
			new[] { "google", "microsoft" },
			result.User.Identities.Select(i => i.Issuer).OrderBy(i => i));
		// …and the account that disappeared is gone rather than left as an unreachable shell.
		Assert.Null(await users.GetUserAsync(newer.UserId));
	}

	[Fact]
	public async Task Every_table_survives_and_answers_to_the_surviving_account()
	{
		// The table was the OLDER account's, so it must still be there; and a table belonging to the
		// account that disappears has to come across rather than vanish with it.
		var (_, games, service, older, newer) = await TwoAccountsAsync();
		await games.CreateGameAsync(TableFor("NEW222", newer.UserId));

		var result = await service.MergeAccountsAsync(
			newer.UserId, Id("google", "g-1"), TestFixtures.TablesOver(games).ReassignSeatsAsync, DateTime.UtcNow);

		Assert.Equal(1, result.SeatsMoved);
		var tables = await games.GetGamesForUserAsync(older.UserId, 10);
		Assert.Equal(new[] { "NEW222", "OLD111" }, tables.Select(t => t.GameId).OrderBy(g => g));
		Assert.Empty(await games.GetGamesForUserAsync(newer.UserId, 10));
	}

	[Fact]
	public async Task A_moved_seat_keeps_its_credentials_so_a_browser_mid_game_carries_on()
	{
		// Only the OWNER changes. Anything else would log somebody out of a game they are playing.
		var (_, games, service, older, newer) = await TwoAccountsAsync();
		await games.CreateGameAsync(TableFor("NEW222", newer.UserId));

		await service.MergeAccountsAsync(
			newer.UserId, Id("google", "g-1"), TestFixtures.TablesOver(games).ReassignSeatsAsync, DateTime.UtcNow);

		var seat = (await games.LoadGameAsync("NEW222"))!.Players.Single();
		Assert.Equal(older.UserId, seat.UserId);
		Assert.Equal("secret", seat.PlayerSecretId);
		Assert.Equal("AAAABBBB", seat.RejoinCode);
		Assert.Equal("p1", seat.Id);
	}

	[Fact]
	public async Task It_works_from_either_side_and_still_keeps_the_older_account()
	{
		// The player may be signed into either one when they prove the other. Which account survives
		// is decided by age, not by which session happens to be open.
		var (users, games, service, older, newer) = await TwoAccountsAsync();

		var result = await service.MergeAccountsAsync(
			signedInUserId: older.UserId,
			provenIdentity: Id("microsoft", "m-1"),
			reassignSeats: TestFixtures.TablesOver(games).ReassignSeatsAsync,
			utcNow: DateTime.UtcNow);

		Assert.Equal(MergeOutcome.Merged, result.Outcome);
		Assert.Equal(older.UserId, result.User!.UserId);
		Assert.Null(await users.GetUserAsync(newer.UserId));
	}

	[Fact]
	public async Task A_login_nobody_else_holds_is_not_a_merge()
	{
		// The ordinary link case: adding a provider that belongs to no one. Nothing to join, and the
		// caller falls through to the normal linking path.
		var (_, games, service, _, newer) = await TwoAccountsAsync();

		var result = await service.MergeAccountsAsync(
			newer.UserId, Id("facebook", "f-1"), TestFixtures.TablesOver(games).ReassignSeatsAsync, DateTime.UtcNow);

		Assert.Equal(MergeOutcome.NothingToMerge, result.Outcome);
	}

	[Fact]
	public async Task Proving_a_login_the_account_already_has_changes_nothing()
	{
		var (_, games, service, _, newer) = await TwoAccountsAsync();

		var result = await service.MergeAccountsAsync(
			newer.UserId, Id("microsoft", "m-1"), TestFixtures.TablesOver(games).ReassignSeatsAsync, DateTime.UtcNow);

		Assert.Equal(MergeOutcome.NothingToMerge, result.Outcome);
	}

	[Fact]
	public async Task When_both_accounts_use_the_same_provider_the_survivor_keeps_its_own_login()
	{
		// An account holds at most one login per provider, so a duplicate provider cannot be
		// adopted. The absorbed one is dropped rather than left pointing at a deleted account.
		var users = new InMemoryUserRepository();
		var games = new InMemoryGameRepository();
		var service = NewService(users);
		var older = await service.SignInAsync(Id("google", "g-old"), new DateTime(2026, 1, 1));
		var newer = await service.SignInAsync(Id("google", "g-new"), new DateTime(2026, 6, 1));
		// Give them a shared second provider so there is something to prove.
		await service.LinkIdentityAsync(newer.UserId, Id("microsoft", "m-1"), DateTime.UtcNow);

		var result = await service.MergeAccountsAsync(
			older.UserId, Id("microsoft", "m-1"), TestFixtures.TablesOver(games).ReassignSeatsAsync, DateTime.UtcNow);

		Assert.Equal(MergeOutcome.Merged, result.Outcome);
		Assert.Equal(older.UserId, result.User!.UserId);
		// One Google, and it is the survivor's own.
		var google = Assert.Single(result.User.Identities, i => i.Issuer == "google");
		Assert.Equal("g-old", google.Subject);
		// The absorbed Google login resolves to nothing, rather than to an account that is gone.
		Assert.Null(await users.GetIdentityLinkAsync(IdentityKey.For("google", "g-new")));
	}

	// ── what the absorbed account had ─────────────────────────────────────────────────────────
	//
	// The newer account is usually empty, and not always: somebody may have chosen a username and
	// made friends on it before linking their old login. None of that may be left pointing at an
	// account that no longer exists.

	private static readonly DateTime Later = new(2026, 9, 1);

	private static Task<MergeResult> MergeAsync(
		UserAccountService service, InMemoryGameRepository games, UserDocument signedIn, string provenIssuer, string subject) =>
		service.MergeAccountsAsync(signedIn.UserId, Id(provenIssuer, subject), TestFixtures.TablesOver(games).ReassignSeatsAsync, Later);

	[Fact]
	public async Task The_absorbed_login_opens_the_surviving_account_afterwards()
	{
		// The mapping already existed, pointing at the account about to disappear, and it was
		// "re-pointed" with create-if-absent — which hands the existing mapping straight back. The
		// next sign-in with that login then resurrected the absorbed account, empty.
		var (users, games, service, older, newer) = await TwoAccountsAsync();

		await MergeAsync(service, games, newer, "google", "g-1");

		var viaMicrosoft = await service.SignInAsync(Id("microsoft", "m-1"), Later);
		var viaGoogle = await service.SignInAsync(Id("google", "g-1"), Later);
		Assert.Equal(older.UserId, viaMicrosoft.UserId);
		Assert.Equal(older.UserId, viaGoogle.UserId);
		Assert.Null(await users.GetUserAsync(newer.UserId));
	}

	[Fact]
	public async Task The_absorbed_username_is_released_under_the_cooldown_not_burned()
	{
		// It used to keep its claim with the deleted account as holder: untakeable by anybody, the
		// survivor included, for ever.
		var (users, games, service, older, newer) = await TwoAccountsAsync();
		await service.SetHandleAsync(older.UserId, "keeper", new DateTime(2026, 2, 1));
		await service.SetHandleAsync(newer.UserId, "spare", new DateTime(2026, 6, 2));

		var result = await MergeAsync(service, games, newer, "google", "g-1");

		Assert.Equal("keeper", result.User!.Handle);
		var claim = await users.GetHandleClaimAsync("spare");
		Assert.Equal(Later, claim!.ReleasedAtUtc);
		Assert.Equal(older.UserId, claim.UserId);

		// A stranger waits out the cooldown like for any released name…
		var stranger = await service.SignInAsync(Id("google", "g-stranger"), Later);
		Assert.Equal(
			UserAccountService.HandleOutcome.Taken,
			(await service.SetHandleAsync(stranger.UserId, "spare", Later.AddDays(1))).Outcome);
		Assert.Equal(
			UserAccountService.HandleOutcome.Ok,
			(await service.SetHandleAsync(
				stranger.UserId, "spare", Later + PlayerHandle.ReleaseCooldown)).Outcome);
	}

	[Fact]
	public async Task The_survivor_may_take_the_absorbed_username_back_because_it_was_theirs()
	{
		var (_, games, service, older, newer) = await TwoAccountsAsync();
		await service.SetHandleAsync(older.UserId, "keeper", new DateTime(2026, 2, 1));
		await service.SetHandleAsync(newer.UserId, "spare", new DateTime(2026, 6, 2));
		await MergeAsync(service, games, newer, "google", "g-1");

		var result = await service.SetHandleAsync(older.UserId, "spare", Later.AddDays(1));

		Assert.Equal(UserAccountService.HandleOutcome.Ok, result.Outcome);
	}

	[Fact]
	public async Task A_survivor_with_no_username_takes_over_the_absorbed_one()
	{
		var (users, games, service, older, newer) = await TwoAccountsAsync();
		var chosen = new DateTime(2026, 8, 20);
		await service.SetHandleAsync(newer.UserId, "Juanjo", chosen);

		var result = await MergeAsync(service, games, newer, "google", "g-1");

		Assert.Equal("Juanjo", result.User!.Handle);
		// The date it was last changed comes with it, so a merge is not a way to change name early.
		Assert.Equal(chosen, result.User.HandleChangedAtUtc);
		var claim = await users.GetHandleClaimAsync("juanjo");
		Assert.Equal(older.UserId, claim!.UserId);
		Assert.Null(claim.ReleasedAtUtc);
	}

	[Fact]
	public async Task Friendships_of_the_absorbed_account_follow_it()
	{
		var (users, games, service, older, newer) = await TwoAccountsAsync();
		var friendships = new FriendshipService(users);
		var berto = await service.SignInAsync(Id("google", "g-berto"), new DateTime(2026, 3, 1));
		await service.SetHandleAsync(berto.UserId, "berto", new DateTime(2026, 3, 1));
		await service.SetVisibilityAsync(berto.UserId, PresenceVisibility.Everyone);
		await service.SetHandleAsync(newer.UserId, "juanjo", new DateTime(2026, 6, 2));
		await friendships.RequestAsync(newer.UserId, "berto", new DateTime(2026, 6, 3));
		await friendships.RespondAsync(berto.UserId, "juanjo", accept: true, new DateTime(2026, 6, 4));

		await MergeAsync(service, games, newer, "google", "g-1");

		// Berto still has his friend, under the account that survived — and nothing names the one
		// that is gone.
		var bertos = await friendships.RelationshipsForAsync(berto.UserId);
		Assert.Equal(FriendshipService.Relationship.Friends, bertos[older.UserId]);
		Assert.DoesNotContain(newer.UserId, bertos.Keys);
		Assert.Empty(await users.FriendshipsOfAsync(newer.UserId));
		Assert.Equal("juanjo", Assert.Single(await friendships.ListAsync(berto.UserId)).Handle);
	}

	[Fact]
	public async Task A_request_the_absorbed_account_sent_stays_a_request_from_the_survivor()
	{
		var (users, games, service, older, newer) = await TwoAccountsAsync();
		var friendships = new FriendshipService(users);
		var berto = await service.SignInAsync(Id("google", "g-berto"), new DateTime(2026, 3, 1));
		await service.SetHandleAsync(berto.UserId, "berto", new DateTime(2026, 3, 1));
		await service.SetVisibilityAsync(berto.UserId, PresenceVisibility.Everyone);
		await friendships.RequestAsync(newer.UserId, "berto", new DateTime(2026, 6, 3));

		await MergeAsync(service, games, newer, "google", "g-1");

		var mine = await friendships.RelationshipsForAsync(older.UserId);
		Assert.Equal(FriendshipService.Relationship.RequestSent, mine[berto.UserId]);
	}

	[Fact]
	public async Task A_friendship_between_the_two_accounts_themselves_is_dropped()
	{
		var (users, games, service, older, newer) = await TwoAccountsAsync();
		var friendships = new FriendshipService(users);
		await service.SetHandleAsync(newer.UserId, "spare", new DateTime(2026, 6, 2));
		await friendships.RequestFromTableAsync(older.UserId, newer.UserId, Later);
		Assert.NotEmpty(await users.FriendshipsOfAsync(older.UserId));

		await MergeAsync(service, games, newer, "google", "g-1");

		Assert.Empty(await users.FriendshipsOfAsync(older.UserId));
	}

	[Fact]
	public async Task When_both_knew_the_same_person_a_friendship_beats_a_request()
	{
		var (users, games, service, older, newer) = await TwoAccountsAsync();
		var friendships = new FriendshipService(users);
		var berto = await service.SignInAsync(Id("google", "g-berto"), new DateTime(2026, 3, 1));
		await service.SetHandleAsync(berto.UserId, "berto", new DateTime(2026, 3, 1));
		await service.SetVisibilityAsync(berto.UserId, PresenceVisibility.Everyone);
		await service.SetHandleAsync(newer.UserId, "juanjo", new DateTime(2026, 6, 2));
		// The survivor only ever asked; the absorbed account was accepted.
		await friendships.RequestAsync(older.UserId, "berto", new DateTime(2026, 4, 1));
		await friendships.RequestAsync(newer.UserId, "berto", new DateTime(2026, 6, 3));
		await friendships.RespondAsync(berto.UserId, "juanjo", accept: true, new DateTime(2026, 6, 4));

		await MergeAsync(service, games, newer, "google", "g-1");

		var mine = await friendships.RelationshipsForAsync(older.UserId);
		Assert.Equal(FriendshipService.Relationship.Friends, mine[berto.UserId]);
		Assert.Single(await users.FriendshipsOfAsync(berto.UserId));
	}

	[Fact]
	public async Task Unlock_codes_of_both_accounts_are_kept()
	{
		var (_, games, service, older, newer) = await TwoAccountsAsync();
		await service.AddUnlockCodesAsync(older.UserId, new[] { "shared", "old-board" });
		await service.AddUnlockCodesAsync(newer.UserId, new[] { "new-board", "shared" });

		var result = await MergeAsync(service, games, newer, "google", "g-1");

		Assert.Equal(
			new[] { "new-board", "old-board", "shared" },
			result.User!.UnlockCodes.OrderBy(code => code, StringComparer.Ordinal));
	}

	[Fact]
	public async Task The_survivors_own_settings_stand()
	{
		var (_, games, service, older, newer) = await TwoAccountsAsync();
		await service.SetVisibilityAsync(older.UserId, PresenceVisibility.Nobody);
		await service.SetMessagePolicyAsync(older.UserId, MessagePolicy.Nobody);
		await service.SetVisibilityAsync(newer.UserId, PresenceVisibility.Everyone);
		await service.SetMessagePolicyAsync(newer.UserId, MessagePolicy.Anyone);
		await service.SetAccessibilityAsync(newer.UserId, new AccessibilitySettings { SquareReading = SquareReading.Square });

		var result = await MergeAsync(service, games, newer, "google", "g-1");

		// Nobody who hid is published by joining their accounts.
		Assert.Equal(PresenceVisibility.Nobody, result.User!.EffectiveVisibility);
		Assert.Equal(MessagePolicy.Nobody, result.User.EffectiveMessagePolicy);
		// A choice the survivor never made is the one thing taken from the other side.
		Assert.Equal(SquareReading.Square, result.User.Accessibility!.SquareReading);
	}
}
