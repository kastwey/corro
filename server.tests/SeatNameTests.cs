using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Accounts;
using CorroServer.Services.Corro;
using CorroServer.Services.Sounds;
using CorroServer.Tests.Doubles;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// The name somebody sits at a table under. An account has ONE name, its username, and that is
/// what the table shows; everybody else still types a name, and playing never needs an account.
/// </summary>
public class SeatNameTests
{
	private static readonly DateTime Now = new(2026, 8, 5, 12, 0, 0, DateTimeKind.Utc);

	private static async Task<InMemoryUserRepository> UsersAsync(
		params (string UserId, string? Username)[] accounts)
	{
		var users = new InMemoryUserRepository();
		foreach (var (userId, username) in accounts)
		{
			await users.UpsertUserAsync(new UserDocument
			{
				Id = userId, UserId = userId, Handle = username, CreatedAtUtc = Now, LastSignInUtc = Now,
			});
			if (username is not null)
			{
				var normalized = PlayerHandle.Normalize(username);
				await users.CreateOrGetHandleClaimAsync(new HandleClaimDocument
				{
					Id = normalized, Handle = normalized, UserId = userId, ClaimedAtUtc = Now,
				});
			}
		}

		return users;
	}

	// ── the rule ──────────────────────────────────────────────────────────────────────────────

	[Theory]
	[InlineData("Somebody Else")]
	[InlineData("")]
	[InlineData(null)]
	public async Task An_account_with_a_username_sits_as_it_whatever_was_requested(string? requested)
	{
		// Not even an empty request is an error: the client hides the name field for these
		// players, and the server is the one that knows their name anyway.
		var users = await UsersAsync(("u-ana", "AnaRoja"));

		var seat = await SeatName.ResolveAsync(users, "u-ana", requested, Now);

		Assert.Equal(new SeatName.Result(SeatName.Outcome.Ok, "AnaRoja"), seat);
	}

	[Fact]
	public async Task An_account_without_a_username_sits_as_the_name_it_typed()
	{
		// Signing in must never make sitting down harder than it is without an account.
		var users = await UsersAsync(("u-new", null));

		var seat = await SeatName.ResolveAsync(users, "u-new", "  Núria  ", Now);

		Assert.Equal(new SeatName.Result(SeatName.Outcome.Ok, "Núria"), seat);
	}

	[Theory]
	[InlineData(null)]
	[InlineData("u-erased")]
	public async Task Somebody_without_an_account_sits_as_the_name_they_typed(string? callerUserId)
	{
		var users = await UsersAsync();

		var seat = await SeatName.ResolveAsync(users, callerUserId, "Berto", Now);

		Assert.Equal(new SeatName.Result(SeatName.Outcome.Ok, "Berto"), seat);
	}

	[Fact]
	public async Task A_server_without_accounts_takes_every_typed_name()
	{
		var seat = await SeatName.ResolveAsync(users: null, callerUserId: null, "kastwey", Now);

		Assert.Equal(new SeatName.Result(SeatName.Outcome.Ok, "kastwey"), seat);
	}

	[Theory]
	[InlineData("")]
	[InlineData("   ")]
	[InlineData(null)]
	[InlineData("a name well over twenty characters")]
	[InlineData("bell\u0007")]
	public async Task A_typed_name_still_has_to_be_a_usable_one(string? requested)
	{
		var users = await UsersAsync(("u-new", null));

		var seat = await SeatName.ResolveAsync(users, "u-new", requested, Now);

		Assert.Equal(SeatName.Outcome.Invalid, seat.Outcome);
	}

	[Theory]
	[InlineData(null)]
	[InlineData("u-berto")]
	public async Task Nobody_can_sit_as_a_username_that_is_somebody_elses(string? callerUserId)
	{
		// The table shows one name per seat and nothing beside it, so a guest seated as "anaroja"
		// would simply be Ana to everybody listening. Case does not get around it.
		var users = await UsersAsync(("u-ana", "AnaRoja"), ("u-berto", null));

		var seat = await SeatName.ResolveAsync(users, callerUserId, " ANAROJA ", Now);

		Assert.Equal(SeatName.Outcome.Taken, seat.Outcome);
	}

	[Fact]
	public async Task A_released_username_stays_off_limits_for_its_cooldown_and_no_longer()
	{
		var users = await UsersAsync(("u-ana", "AnaRoja"));
		var claim = await users.GetHandleClaimAsync("anaroja");
		await users.TryReplaceHandleClaimAsync(claim! with { ReleasedAtUtc = Now });

		var during = await SeatName.ResolveAsync(
			users, null, "anaroja", Now + PlayerHandle.ReleaseCooldown - TimeSpan.FromMinutes(1));
		var after = await SeatName.ResolveAsync(
			users, null, "anaroja", Now + PlayerHandle.ReleaseCooldown);

		Assert.Equal(SeatName.Outcome.Taken, during.Outcome);
		Assert.Equal(new SeatName.Result(SeatName.Outcome.Ok, "anaroja"), after);
	}

	[Fact]
	public async Task A_name_nobody_holds_is_free_even_when_it_looks_like_a_username()
	{
		var users = await UsersAsync(("u-ana", "AnaRoja"));

		var seat = await SeatName.ResolveAsync(users, null, "Berto", Now);

		Assert.Equal(new SeatName.Result(SeatName.Outcome.Ok, "Berto"), seat);
	}

	// ── names that only LOOK different ────────────────────────────────────────────────────────
	//
	// A username's narrow alphabet is what makes it unforgeable, and a guest's name has no such
	// alphabet. A guest name that was not itself username-shaped used to skip the check entirely,
	// so the defence the alphabet pays for was one Cyrillic letter away from useless.

	[Theory]
	[InlineData("kаstwey")] // Cyrillic а
	[InlineData("κastwey")] // Greek κ
	[InlineData("KАSТWЕY")] // Cyrillic А, Т, Е among Latin capitals
	[InlineData("kastwey.")] // stuck-on punctuation
	[InlineData("«kastwey»")]
	[InlineData("kastwey\u00A0")] // no-break space at the end
	[InlineData("ｋａｓｔｗｅｙ")] // full-width letters
	[InlineData("𝐤𝐚𝐬𝐭𝐰𝐞𝐲")] // mathematical bold letters
	[InlineData("kástwey")] // an accent
	[InlineData("ka\u0301stwey")] // the same accent as a combining mark
	public async Task A_look_alike_of_somebody_elses_username_is_refused(string typed)
	{
		var users = await UsersAsync(("u-kastwey", "kastwey"));

		var seat = await SeatName.ResolveAsync(users, null, typed, Now);

		Assert.Equal(SeatName.Outcome.Taken, seat.Outcome);
	}

	/// <summary>A name carrying characters that do not show is not a name at all: it is refused
	/// before anybody's username is looked at, whoever it would have resembled.</summary>
	[Theory]
	[InlineData("kastwey\u200B")] // zero-width space
	[InlineData("kast\u200Dwey")] // zero-width joiner in the middle
	[InlineData("\u202Ekastwey")] // right-to-left override
	public async Task A_look_alike_made_of_invisible_characters_is_not_a_name(string typed)
	{
		var users = await UsersAsync(("u-kastwey", "kastwey"));

		var seat = await SeatName.ResolveAsync(users, null, typed, Now);

		Assert.Equal(SeatName.Outcome.Invalid, seat.Outcome);
	}

	[Theory]
	[InlineData("Ana María")]
	[InlineData("kast wey")] // visibly and audibly two words
	[InlineData("kastwey2")]
	[InlineData("李雷")]
	[InlineData("Кирилл")] // a Cyrillic name that folds to no username anybody holds
	[InlineData("!!!")] // folds to nothing at all
	public async Task A_name_that_cannot_be_mistaken_for_a_username_is_still_anybodys(string typed)
	{
		var users = await UsersAsync(("u-kastwey", "kastwey"), ("u-ana", "anamaria"));

		var seat = await SeatName.ResolveAsync(users, null, typed, Now);

		Assert.Equal(new SeatName.Result(SeatName.Outcome.Ok, typed), seat);
	}

	[Fact]
	public async Task The_holder_of_a_username_is_not_refused_their_own_look_alike()
	{
		var users = await UsersAsync(("u-kastwey", null));
		await users.CreateOrGetHandleClaimAsync(new HandleClaimDocument
		{
			Id = "kastwey", Handle = "kastwey", UserId = "u-kastwey", ClaimedAtUtc = Now,
		});

		var seat = await SeatName.ResolveAsync(users, "u-kastwey", "kástwey", Now);

		Assert.Equal(SeatName.Outcome.Ok, seat.Outcome);
	}

	[Theory]
	[InlineData("Ｋastwey", "kastwey")]
	[InlineData("  Ana  María ", "ana  maria")]
	[InlineData("ŁÓDŹ", "lodz")]
	[InlineData("ﬁn", "fin")] // a ligature
	[InlineData("a_b", "a_b")] // the underscore is part of a username, not decoration
	[InlineData("a-b.c", "abc")]
	[InlineData("\u200B\u200C", "")]
	[InlineData(null, "")]
	public void The_skeleton_is_what_a_name_looks_like(string? typed, string skeleton)
		=> Assert.Equal(skeleton, NameSkeleton.Of(typed));

	// ── the answer gives nothing else away ────────────────────────────────────────────────────
	//
	// Refusing a name somebody holds tells the asker that somebody holds it. That is inherent —
	// the alternative is letting them sit under it — and it is all the answer may say.

	[Theory]
	[InlineData(PresenceVisibility.Nobody)]
	[InlineData(PresenceVisibility.Friends)]
	[InlineData(PresenceVisibility.Everyone)]
	public async Task A_held_username_is_refused_the_same_way_whatever_its_holder_chose_about_being_seen(
		PresenceVisibility visibility)
	{
		var users = await UsersAsync(("u-ana", "AnaRoja"));
		var ana = await users.GetUserAsync("u-ana");
		await users.UpsertUserAsync(ana! with
		{
			Visibility = visibility,
			MessagePolicy = MessagePolicy.Nobody,
		});

		var exact = await SeatName.ResolveAsync(users, null, "anaroja", Now.AddDays(1));
		var lookAlike = await SeatName.ResolveAsync(users, null, "anarоja", Now.AddDays(1)); // Cyrillic о

		Assert.Equal(new SeatName.Result(SeatName.Outcome.Taken, string.Empty), exact);
		Assert.Equal(exact, lookAlike);
	}

	// ── a claim nobody is wearing ─────────────────────────────────────────────────────────────

	[Fact]
	public async Task A_claim_whose_holder_no_longer_exists_or_wears_another_name_locks_nothing()
	{
		// What an interrupted change, or a merge before merges released names, left behind. Read
		// from the claim alone it is "held" for ever; the account is the truth.
		var users = await UsersAsync(("u-ana", "AnaRoja"), ("u-berto", "Berto"));
		await users.DeleteUserAsync("u-ana");
		var berto = await users.GetUserAsync("u-berto");
		await users.UpsertUserAsync(berto! with { Handle = "Alberto" });

		var later = Now + PlayerHandle.ClaimSettleTime;

		Assert.Equal(SeatName.Outcome.Ok, (await SeatName.ResolveAsync(users, null, "anaroja", later)).Outcome);
		Assert.Equal(SeatName.Outcome.Ok, (await SeatName.ResolveAsync(users, null, "berto", later)).Outcome);
		var accounts = AccountTestSupport.Service(users);
		Assert.True(await accounts.IsHandleAvailableAsync("anaroja", "u-somebody", later));
		await users.UpsertUserAsync(new UserDocument { Id = "u-carla", UserId = "u-carla" });
		Assert.Equal(
			UserAccountService.HandleOutcome.Ok,
			(await accounts.SetHandleAsync("u-carla", "AnaRoja", later)).Outcome);
	}

	[Fact]
	public async Task A_claim_made_a_moment_ago_is_believed_before_the_account_shows_it()
	{
		// The claim is written BEFORE the account. In that gap it must not look abandoned, or two
		// players could each be handed the name.
		var users = await UsersAsync(("u-ana", null));
		await users.CreateOrGetHandleClaimAsync(new HandleClaimDocument
		{
			Id = "anaroja", Handle = "anaroja", UserId = "u-ana", ClaimedAtUtc = Now,
		});

		var justAfter = Now + PlayerHandle.ClaimSettleTime - TimeSpan.FromSeconds(1);

		Assert.Equal(SeatName.Outcome.Taken, (await SeatName.ResolveAsync(users, null, "anaroja", justAfter)).Outcome);
	}

	// ── the hub applies it ────────────────────────────────────────────────────────────────────

	private static async Task<(GameHub Hub, FakeClients Clients, InMemoryGameRepository Games)> JoiningHubAsync(
		InMemoryUserRepository users, string? signedInUserId)
	{
		var games = new InMemoryGameRepository();
		await games.CreateGameAsync(new GameDocument
		{
			Id = "game-t1", GameId = "t1", HostId = "p0", InviteCode = "CODEt1",
			Status = GameStatus.WaitingForPlayers, MaxPlayers = 4,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "p0", Name = "Host", Token = "red_star", PlayerSecretId = "s0", IsHost = true },
			},
		});

		var restorer = TestFixtures.NewPackageRestorer();
		var clients = new FakeClients();
		var hub = new GameHub(
			games,
			new FakeGameServiceFactory(),
			new FakeAuctionTimer(),
			new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider())),
			restorer,
			new GameSessionRegistry(new FakeHubContext(), games, new FakeAuctionTimer(), restorer),
			NullLogger<GameHub>.Instance,
			users: users)
		{
			Clients = clients,
			Groups = new FakeGroupManager(),
		};
		hub.Context = new FakeCallerContext(
			"c-1", signedInUserId is null ? null : SessionPrincipal.For(signedInUserId));
		return (hub, clients, games);
	}

	[Fact]
	public async Task Joining_with_a_username_takes_the_seat_under_it()
	{
		var users = await UsersAsync(("u-ana", "AnaRoja"));
		var (hub, _, games) = await JoiningHubAsync(users, "u-ana");

		await hub.JoinGameLobby(new JoinGameRequest
		{
			GameId = "t1", PlayerName = "Ana García López", PlayerToken = "blue_moon",
		});

		var table = await games.LoadGameAsync("t1");
		Assert.Equal(new[] { "Host", "AnaRoja" }, table!.Players.Select(p => p.Name));
	}

	[Fact]
	public async Task Joining_as_somebody_elses_username_is_refused_and_takes_no_seat()
	{
		var users = await UsersAsync(("u-ana", "AnaRoja"));
		var (hub, clients, games) = await JoiningHubAsync(users, signedInUserId: null);

		await hub.JoinGameLobby(new JoinGameRequest
		{
			GameId = "t1", PlayerName = "anaroja", PlayerToken = "blue_moon",
		});

		Assert.Equal("PLAYER_NAME_TAKEN", clients.Caller.LastError());
		Assert.Single((await games.LoadGameAsync("t1"))!.Players);
	}

	[Fact]
	public async Task Joining_without_an_account_still_needs_a_name()
	{
		var users = await UsersAsync();
		var (hub, clients, games) = await JoiningHubAsync(users, signedInUserId: null);

		await hub.JoinGameLobby(new JoinGameRequest { GameId = "t1", PlayerName = " ", PlayerToken = "blue_moon" });

		Assert.Equal("INVALID_PLAYER_NAME", clients.Caller.LastError());
		Assert.Single((await games.LoadGameAsync("t1"))!.Players);
	}
}
