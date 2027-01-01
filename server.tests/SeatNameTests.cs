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
		await users.ReplaceHandleClaimAsync(claim! with { ReleasedAtUtc = Now });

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
