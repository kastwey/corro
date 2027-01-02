using System.Text.Json;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;
using CorroServer.Services.Sounds;
using CorroServer.Tests.Doubles;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

/// <summary>
/// In chess the colour is who you are: nobody chooses a token, and every table a client is sent
/// says which colour each seat plays, or that it is still to be drawn.
/// </summary>
public class ChessSeatTests
{
	private const string White = ChessFamily.WhiteToken;
	private const string Black = ChessFamily.BlackToken;
	private const string Undecided = ChessFamily.UndecidedToken;

	private static Dictionary<string, JsonElement> Rule(string? white)
		=> white is null ? new() : new() { ["chessWhite"] = JsonSerializer.SerializeToElement(white) };

	private static LobbyPlayer Seat(string id) => new() { Id = id, Name = id, Token = "leftover", PlayerSecretId = "s" };

	private static GameDocument Table(string? white, string hostId = "ana") => new()
	{
		Id = "game-g1", GameId = "g1", Status = GameStatus.WaitingForPlayers, HostId = hostId, InviteCode = "INV",
		GameType = "chess", RuleValues = Rule(white), Players = new() { Seat("ana"), Seat("berto") },
	};

	private static string Seen(GameDocument table)
		=> string.Join(',', table.Sanitized().Players.Select(player => player.Token));

	[Theory]
	[InlineData("host", "ana", White, Black, Black)]
	[InlineData("guest", "ana", Black, White, White)]
	[InlineData("host", "berto", Black, White, Black)] // the colour follows the host, not the seat
	[InlineData("random", "ana", Undecided, Undecided, Undecided)]
	[InlineData("nonsense", "ana", Undecided, Undecided, Undecided)]
	[InlineData(null, "ana", Undecided, Undecided, Undecided)]
	public void A_waiting_table_says_what_the_rule_already_settles(
		string? rule, string host, string ana, string berto, string next)
	{
		var table = Table(rule, host);
		Assert.Equal($"{ana},{berto}", Seen(table));
		Assert.Equal(next, new ChessFamily().SeatToken(table, null));
	}

	[Fact]
	public void A_drawn_colour_is_known_while_the_match_lasts_and_forgotten_after_it()
	{
		// As the family starts a match: White seated first, each player holding their side as token.
		var match = new GameState
		{
			GameType = "chess",
			Chess = ChessRulebook.CreateInitialState("berto", "ana"),
			Players = new List<Player>
			{
				TestFixtures.NewPlayer("berto", token: White),
				TestFixtures.NewPlayer("ana", token: Black),
			},
		};
		var playing = Table("random") with { Status = GameStatus.Active, GameState = match };

		Assert.Equal($"{Black},{White}", Seen(playing));
		Assert.Equal($"{Undecided},{Undecided}", Seen(playing with { GameState = null, LastMatch = match }));
	}

	[Fact]
	public void Everywhere_else_a_seat_keeps_the_token_its_player_chose()
		=> Assert.Equal("leftover,leftover", Seen(Table("host") with { GameType = "track" }));

	[Fact]
	public void A_new_table_takes_the_rule_nobody_was_asked_from_the_package()
	{
		var definition = new GameDefinition
		{
			Manifest = new Manifest { ChessRules = new ChessRulesConfig { White = "guest" } }, Cards = new(),
		};
		string? Kept(Dictionary<string, JsonElement>? chosen)
			=> new ChessFamily().TableRuleValues(definition, chosen)["chessWhite"].GetString();

		Assert.Equal("guest", Kept(null));
		Assert.Equal("guest", Kept(Rule("nonsense")));
		Assert.Equal("host", Kept(Rule("host")));
	}

	// ── Through the hub ──────────────────────────────────────────────────────

	private static async Task<(Func<string, (GameHub Hub, FakeClients Clients)> Connect, InMemoryGameRepository Repository, string Token)>
		ServerAsync(string board)
	{
		var store = new CorroPackageStore(new CompositeSoundPackProvider(new DefaultSoundPackProvider()),
			Path.Combine(Path.GetTempPath(), "corro_seats_" + Guid.NewGuid().ToString("N")));
		var token = "staged-" + Guid.NewGuid().ToString("N");
		await store.StageFromDirectoryAsync(token, CorroTestPaths.PackageDir(board));
		store.SetOrigin(token, new PackageOrigin { ShippedId = board });
		var repository = new InMemoryGameRepository();
		var registry = new GameSessionRegistry(new FakeHubContext(), repository, new FakeAuctionTimer(), TestFixtures.NewPackageRestorer());
		return (connection =>
		{
			var clients = new FakeClients();
			return (new GameHub(repository, new FakeGameServiceFactory(), new FakeAuctionTimer(), store,
				TestFixtures.NewPackageRestorer(), registry, NullLogger<GameHub>.Instance)
			{
				Clients = clients,
				Context = new FakeCallerContext(connection),
				Groups = new FakeGroupManager(),
			}, clients);
		}, repository, token);
	}

	private static async Task<List<GameDocument>> TablesAsync(InMemoryGameRepository repository)
	{
		var tables = new List<GameDocument>();
		await foreach (var gameId in repository.GetGameIdsLastUpdatedBeforeAsync(DateTime.MaxValue, maxCount: 10))
		{
			tables.Add((await repository.LoadGameAsync(gameId))!);
		}
		return tables;
	}

	private static CreateGameRequest Create(string package, string? token, string? white) => new()
	{
		HostName = "Ana", HostToken = token, Board = "Board", PackageToken = package, MaxPlayers = 2, RuleValues = Rule(white),
	};

	[Fact]
	public async Task A_chess_table_is_created_and_joined_without_choosing_a_token()
	{
		var (connect, repository, package) = await ServerAsync("classic-chess");
		var (host, hostClients) = connect("c1");
		await host.CreateGameLobby(Create(package, token: null, white: "guest"));
		Assert.Null(hostClients.Caller.LastError());
		var table = Assert.Single(await TablesAsync(repository));

		// What the joiner is offered: no tokens, and the colour that is left.
		var offer = JsonSerializer.SerializeToElement(await host.GetGameByInviteCode(table.InviteCode));
		Assert.Equal(White, offer.GetProperty("openSeatToken").GetString());
		Assert.Equal(Black, offer.GetProperty("players")[0].GetProperty("token").GetString());

		var (guest, guestClients) = connect("c2");
		await guest.JoinGameLobby(new JoinGameRequest { GameId = table.GameId, PlayerName = "Berto" });
		Assert.Null(guestClients.Caller.LastError());
		Assert.Equal($"{Black},{White}", Seen((await repository.LoadGameAsync(table.GameId))!));
	}

	[Fact]
	public async Task A_page_loaded_before_the_change_may_still_send_the_same_token_twice()
	{
		var (connect, repository, package) = await ServerAsync("classic-chess");
		await connect("c1").Hub.CreateGameLobby(Create(package, "laurel", white: null));
		var table = Assert.Single(await TablesAsync(repository));

		var (guest, clients) = connect("c2");
		await guest.JoinGameLobby(new JoinGameRequest { GameId = table.GameId, PlayerName = "Berto", PlayerToken = "laurel" });

		Assert.Null(clients.Caller.LastError());
		Assert.Equal($"{Undecided},{Undecided}", Seen((await repository.LoadGameAsync(table.GameId))!));
	}

	[Fact]
	public async Task Where_players_choose_a_token_one_is_still_required()
	{
		var (connect, repository, package) = await ServerAsync("great-route");
		var (host, hostClients) = connect("c1");
		await host.CreateGameLobby(Create(package, token: null, white: null));
		Assert.Equal("INVALID_LOBBY_REQUEST", hostClients.Caller.LastError());
		Assert.Empty(await TablesAsync(repository));

		await host.CreateGameLobby(Create(package, "mine", white: null));
		var table = Assert.Single(await TablesAsync(repository));
		var offer = JsonSerializer.SerializeToElement(await host.GetGameByInviteCode(table.InviteCode));
		Assert.Equal(JsonValueKind.Null, offer.GetProperty("openSeatToken").ValueKind);

		var (guest, clients) = connect("c2");
		await guest.JoinGameLobby(new JoinGameRequest { GameId = table.GameId, PlayerName = "Berto" });
		Assert.Equal("INVALID_LOBBY_REQUEST", clients.Caller.LastError());
		await guest.JoinGameLobby(new JoinGameRequest { GameId = table.GameId, PlayerName = "Berto", PlayerToken = "mine" });
		Assert.Equal("TOKEN_IN_USE", clients.Caller.LastError());
	}

	[Fact]
	public async Task The_table_list_and_the_way_back_in_say_the_colour_too()
	{
		var (connect, repository, package) = await ServerAsync("classic-chess");
		var hub = connect("c1").Hub;
		await hub.CreateGameLobby(Create(package, token: null, white: "guest"));
		var table = Assert.Single(await TablesAsync(repository));

		Assert.Equal(Black, Assert.Single((await hub.GetGamesInfo(new() { table.GameId })).Single().Players).Token);
		var code = table.Players[0].RejoinCode!;
		var seat = JsonSerializer.SerializeToElement(await hub.ResolveJoinCode(code));
		Assert.Equal(Black, seat.GetProperty("token").GetString());
		var claimed = await RejoinService.ClaimAsync(code, repository, StoreWrites.To(repository), _ => Array.Empty<string>());
		Assert.Equal(Black, claimed.Session!.Token);
	}

	[Fact]
	public async Task Saving_the_table_rules_keeps_what_the_package_settles_on_its_own()
	{
		var (connect, repository, package) = await ServerAsync("classic-chess");
		var hub = connect("c1").Hub;
		await hub.CreateGameLobby(Create(package, token: null, white: "host"));
		var table = Assert.Single(await TablesAsync(repository));

		// A panel that does not offer the rule sends nothing about it.
		await hub.SetTableRules(new SetTableRulesRequest { GameId = table.GameId, HostId = table.HostId, RuleValues = new() });

		var kept = (await repository.LoadGameAsync(table.GameId))!.RuleValues!;
		Assert.Equal("random", kept["chessWhite"].GetString()); // the package's own value
	}
}
