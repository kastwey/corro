using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;
using CorroServer.Extensions;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace CorroServer.Tests;

/// <summary>
/// A match's content (boards, card catalogues, rules, names, art) is sent once; every state after
/// that travels without it. These tests pin both halves of that: which member is which, and what
/// a serialised state and a serialised content really contain, for every package on disk.
/// </summary>
public class MatchContentTests
{
	/// <summary>
	/// The members of <see cref="GameState"/> that are match STATE: sent with every update. Listed
	/// by hand on purpose. A member added to <see cref="GameState"/> fails
	/// <see cref="Every_member_of_a_state_is_classified_exactly_once"/> until somebody decides
	/// whether it is resent on every move (here) or told once (<see cref="MatchContent"/>).
	/// </summary>
	private static readonly string[] State =
	{
		nameof(GameState.GameType), nameof(GameState.ContentId), nameof(GameState.PackageToken),
		nameof(GameState.VoiceChatEnabled), nameof(GameState.RoundBreak),
		nameof(GameState.Race), nameof(GameState.Track), nameof(GameState.Journey), nameof(GameState.Assembly),
		nameof(GameState.Draft), nameof(GameState.Shedding), nameof(GameState.Exploding), nameof(GameState.Trivia),
		nameof(GameState.Forbidden), nameof(GameState.Categories), nameof(GameState.Chess),
		nameof(GameState.Players), nameof(GameState.Ownership), nameof(GameState.CurrentTurn), nameof(GameState.Bank),
		nameof(GameState.HasRolledThisTurn), nameof(GameState.MustRollAgain), nameof(GameState.ConsecutiveDoubles),
		nameof(GameState.PendingPurchase), nameof(GameState.ActiveAuction), nameof(GameState.ActiveTrade),
		nameof(GameState.PendingBusChoice), nameof(GameState.PendingExpressMove), nameof(GameState.PendingDebts),
		nameof(GameState.PackageDecks),
		nameof(GameState.IsGameOver), nameof(GameState.WinnerId), nameof(GameState.WinnerName),
		nameof(GameState.FinalStandings),
	};

	/// <summary>Every package under server/Packages, the hidden ones included when they are linked.</summary>
	public static IEnumerable<object[]> Packages() => KeyIntegrityTests.ShippedBoards();

	/// <summary>The options the hub really serialises with, taken from the app's own registration
	/// so this cannot drift from it.</summary>
	private static readonly JsonSerializerOptions WireJson = new ServiceCollection()
		.AddLogging()
		.AddCorroServices(new ConfigurationBuilder().Build())
		.BuildServiceProvider()
		.GetRequiredService<IOptions<JsonHubProtocolOptions>>().Value.PayloadSerializerOptions;

	private static string Wire(string name) => char.ToLowerInvariant(name[0]) + name[1..];

	private static string Json(object value) => JsonSerializer.Serialize(value, WireJson);

	private static List<string> TopLevelKeys(string json)
		=> JsonDocument.Parse(json).RootElement.EnumerateObject().Select(member => member.Name).ToList();

	/// <summary>A started match of a package, with as many seats as its manifest asks for at least.</summary>
	internal static async Task<GameService> StartAsync(string packageId, bool bots = false, string lang = "en")
	{
		var definition = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir(packageId));
		var family = GameFamilies.For(definition.Manifest.GameType);
		var teams = family.RequiredTeamsUnder(null);
		var seats = Math.Max(definition.Manifest.Players.Min, (teams ?? 1) * 2);
		var tokens = definition.Manifest.Tokens.Select(token => token.Id).ToList();
		var players = Enumerable.Range(0, seats).Select(seat => new Player
		{
			Id = $"p{seat}",
			Name = $"Player {seat}",
			Token = seat < tokens.Count ? tokens[seat] : "none",
			IsBot = bots,
			Money = 1500,
		}).ToList();
		var service = new GameService(new CorroRulebook(), new AuctionRulebook());
		await service.InitializeFromDefinitionAsync(players, definition, lang,
			teams: teams is { } count
				? Enumerable.Range(0, count)
					.Select(team => players.Where((_, seat) => seat % count == team).Select(player => player.Id).ToList())
					.ToList()
				: null,
			hostId: players[0].Id);
		return service;
	}

	// ── Which member is which ────────────────────────────────────────────────

	[Fact]
	public void Every_member_of_a_state_is_classified_exactly_once()
	{
		var classified = MatchContentSplit.PublicContent
			.Concat(MatchContentSplit.ServerOnly)
			.Concat(MatchContentSplit.WireOnly)
			.Concat(State)
			.ToList();
		var members = typeof(GameState).GetProperties(BindingFlags.Public | BindingFlags.Instance)
			.Select(property => property.Name)
			.ToList();

		Assert.Empty(classified.GroupBy(name => name).Where(group => group.Count() > 1).Select(group => group.Key));
		// A new member is either resent with every move or told once per match. Neither may be by accident.
		Assert.Empty(members.Except(classified));
		Assert.Empty(classified.Except(members));
	}

	[Fact]
	public void Content_keeps_the_name_and_type_each_member_has_on_the_state()
	{
		foreach (var member in typeof(MatchContent).GetProperties(BindingFlags.Public | BindingFlags.Instance))
		{
			var onState = typeof(GameState).GetProperty(member.Name);
			Assert.True(onState is not null, $"GameState has no member named {member.Name}.");
			Assert.Equal(onState.PropertyType, member.PropertyType);
		}
	}

	[Fact]
	public void The_client_takes_out_and_puts_back_exactly_the_members_the_server_does()
	{
		var repositoryRoot = Directory.GetParent(Directory.GetParent(CorroTestPaths.PackagesRoot())!.FullName)!.FullName;
		var models = File.ReadAllText(Path.Combine(repositoryRoot, "frontend", "src", "models.ts"));
		var tuple = Regex.Match(models, @"MATCH_CONTENT_KEYS\s*=\s*\[(.*?)\]", RegexOptions.Singleline);
		Assert.True(tuple.Success, "models.ts declares no MATCH_CONTENT_KEYS tuple.");

		var clientKeys = Regex.Matches(tuple.Groups[1].Value, @"'(\w+)'").Select(match => match.Groups[1].Value);

		Assert.Equal(
			MatchContentSplit.PublicContent.Select(Wire).Order(StringComparer.Ordinal),
			clientKeys.Order(StringComparer.Ordinal));
	}

	// ── What is really sent, for every package on disk ───────────────────────

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task A_sent_state_carries_the_content_id_and_none_of_the_content(string packageId)
	{
		var state = (await StartAsync(packageId)).GameState!;
		var family = GameFamilies.For(state.GameType);
		var absent = MatchContentSplit.PublicContent.Concat(MatchContentSplit.ServerOnly).Select(Wire).ToList();

		foreach (var viewer in state.Players.Select(player => player.Id).Append<string?>(null))
		{
			var json = Json(family.ProjectFor(state, viewer).ForWire());

			Assert.Empty(TopLevelKeys(json).Intersect(absent));
			Assert.Equal(state.ContentId, JsonDocument.Parse(json).RootElement.GetProperty("contentId").GetString());
			// Art is the bulk of a package, and all of it is content.
			Assert.DoesNotContain("\"svg\"", json);
		}
	}

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task The_content_message_carries_exactly_the_content_and_nothing_secret(string packageId)
	{
		var state = (await StartAsync(packageId)).GameState!;

		var message = MatchContentSplit.MessageFor(state)!;
		var json = Json(message);

		Assert.Equal(new[] { "contentId", "content" }, TopLevelKeys(json));
		Assert.Equal(state.ContentId, message.ContentId);
		var contentKeys = TopLevelKeys(JsonDocument.Parse(json).RootElement.GetProperty("content").GetRawText());
		Assert.Empty(contentKeys.Except(MatchContentSplit.PublicContent.Select(Wire)));
		Assert.Empty(contentKeys.Intersect(MatchContentSplit.ServerOnly.Select(Wire)));
	}

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task Content_and_a_sent_state_put_together_are_the_projected_state(string packageId)
	{
		// The split loses nothing: what a client composes is what it used to be sent whole.
		var state = (await StartAsync(packageId)).GameState!;
		var projected = GameFamilies.For(state.GameType).ProjectFor(state, state.Players[0].Id);

		Assert.Equal(Json(projected), Json(Composed(projected.ForWire(), MatchContentSplit.Of(state))));
	}

	/// <summary>What the client does with a sent state and the content it names
	/// (<c>composeState</c> in matchContent.ts), so the server's half can be checked against it.</summary>
	private static GameState Composed(GameState wire, MatchContent content)
	{
		var composed = wire with { SquareStates = null };
		foreach (var member in typeof(MatchContent).GetProperties())
		{
			typeof(GameState).GetProperty(member.Name)!.SetValue(composed, member.GetValue(content));
		}

		var changes = (wire.SquareStates ?? new()).ToDictionary(change => change.Index);
		composed.Squares = content.Squares
			.Select((square, index) => changes.TryGetValue(index, out var change)
				? square with
				{
					OwnerId = change.OwnerId,
					SmallBuildings = change.SmallBuildings,
					BigBuildings = change.BigBuildings,
					Mortgaged = change.Mortgaged,
				}
				: square)
			.ToList();
		return composed;
	}

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task A_sent_state_is_a_fraction_of_what_it_was(string packageId)
	{
		// A budget, not a benchmark: the state of a match that has just started, which used to be
		// sent whole on every move. The biggest package was 118 KB of it.
		var state = (await StartAsync(packageId)).GameState!;
		var family = GameFamilies.For(state.GameType);

		var sent = state.Players.Max(player => Json(family.ProjectFor(state, player.Id).ForWire()).Length);

		Assert.InRange(sent, 1, 12_000);
	}

	// ── Sanitised documents ──────────────────────────────────────────────────

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task A_document_sent_to_clients_has_no_running_match_and_a_last_match_without_content(string packageId)
	{
		var state = (await StartAsync(packageId)).GameState!;
		var document = new GameDocument
		{
			Id = "game-g1", GameId = "g1", Status = GameStatus.Active, HostId = "p0", InviteCode = "INV",
			GameState = state,
			LastMatch = state,
		};

		var safe = document.Sanitized();
		var json = Json(safe);

		Assert.Null(safe.GameState);
		Assert.DoesNotContain("\"gameState\"", json);
		Assert.DoesNotContain("\"svg\"", json);
		var lastMatch = JsonDocument.Parse(json).RootElement.GetProperty("lastMatch");
		Assert.Empty(TopLevelKeys(lastMatch.GetRawText())
			.Intersect(MatchContentSplit.PublicContent.Concat(MatchContentSplit.ServerOnly).Select(Wire)));
		Assert.Equal(state.ContentId, lastMatch.GetProperty("contentId").GetString());
		// The stored document is untouched: the server goes on playing with all of it.
		Assert.Same(state, document.GameState);
	}

	// ── Squares ──────────────────────────────────────────────────────────────

	[Fact]
	public async Task A_sent_state_lists_only_the_squares_something_has_happened_to()
	{
		var state = (await StartAsync("galactic-empire")).GameState!;
		Assert.Empty(state.ForWire().SquareStates!); // a board nobody has touched

		state.Squares[1].OwnerId = "p0";
		state.Squares[3].OwnerId = "p0";
		state.Squares[3].SmallBuildings = 2;
		state.Squares[6].OwnerId = "p1";
		state.Squares[6].Mortgaged = true;
		state.Squares[8].OwnerId = "p1";
		state.Squares[8].BigBuildings = 1;

		Assert.Equal(new[]
		{
			new SquareState(1, "p0", 0, 0, false),
			new SquareState(3, "p0", 2, 0, false),
			new SquareState(6, "p1", 0, 0, true),
			new SquareState(8, "p1", 0, 1, false),
		}, state.ForWire().SquareStates);

		// Traded away, then given back to the bank: the square stops being listed.
		state.Squares[1].OwnerId = "p1";
		state.Squares[6].OwnerId = null;
		state.Squares[6].Mortgaged = false;

		Assert.Equal(new[] { 1, 3, 8 }, state.ForWire().SquareStates!.Select(change => change.Index));
		Assert.Equal("p1", state.ForWire().SquareStates![0].OwnerId);
		// In memory nothing changed shape: the squares are whole and there is no overlay.
		Assert.Null(state.SquareStates);
		Assert.Equal(40, state.Squares.Count);
	}

	[Fact]
	public async Task Content_squares_are_the_board_with_nobody_on_it_whatever_has_happened_since()
	{
		var state = (await StartAsync("galactic-empire")).GameState!;
		var untouched = Json(MatchContentSplit.Of(state));

		state.Squares[1].OwnerId = "p0";
		state.Squares[1].SmallBuildings = 4;
		state.Squares[3].Mortgaged = true;

		Assert.Equal(untouched, Json(MatchContentSplit.Of(state)));
	}

	[Fact]
	public async Task A_family_without_squares_sends_no_square_key_at_all()
	{
		var state = (await StartAsync("four-colours")).GameState!;

		var keys = TopLevelKeys(Json(GameFamilies.For(state.GameType).ProjectFor(state, "p0").ForWire()));

		Assert.DoesNotContain("squares", keys);
		Assert.DoesNotContain("squareStates", keys);
	}

	// ── Content never changes during a match ─────────────────────────────────

	/// <summary>Families a bot can play, so a real match can be run from the first move on.</summary>
	public static IEnumerable<object[]> PackagesBotsCanPlay()
		=> Packages().Where(package => package[0] is string id
			&& BotPolicies.For(ManifestGameType(id)) is not null
			// A chess bot needs its engine process; the families below cover the split without it.
			&& ManifestGameType(id) != "chess");

	/// <summary>What the store gives back of a value: written and read by the production serialiser.</summary>
	private static T AsStored<T>(T value)
	{
		var serializer = new SystemTextJsonCosmosSerializer();
		using var stream = serializer.ToStream(value);
		return serializer.FromStream<T>(stream);
	}

	private static string ManifestGameType(string packageId)
		=> JsonDocument.Parse(File.ReadAllText(Path.Combine(CorroTestPaths.PackageDir(packageId), "manifest.json")))
			.RootElement.GetProperty("gameType").GetString()!;

	[Theory]
	[MemberData(nameof(PackagesBotsCanPlay))]
	public async Task Content_is_the_same_after_every_move_of_a_real_match(string packageId)
	{
		// The whole design rests on this: what is told once must never change. Bots play the match
		// through the real command pipeline, and after every state change the content is compared
		// with the one the match started with, and the sent state is put back together with it.
		//
		// The store is told once as well, and of more: the decks no client ever sees. So the state
		// as it is stored after each move, read back and put together with the content item that
		// was written when the match started, must be the state the match is being played on.
		var service = await StartAsync(packageId, bots: true);
		var atStart = Json(MatchContentSplit.Of(service.GameState!));
		var storedAtStart = AsStored(StoredMatchContent.Of("g1", service.GameState!)!);
		var moves = 0;
		string? drift = null;
		service.OnGameStateChanged += state =>
		{
			moves++;
			var content = MatchContentSplit.Of(state);
			if (Json(content) != atStart)
			{
				drift ??= $"content changed at state change {moves}";
			}
			else if (Json(Composed(state.ForWire(), content)) != Json(state))
			{
				drift ??= $"content and sent state no longer make up the state at state change {moves}";
			}
			else if (Json(AsStored(state.ForStorage()).WithContent(storedAtStart)) != Json(state))
			{
				drift ??= $"the stored state and the content stored at the start no longer make up the state at state change {moves}";
			}
			return Task.CompletedTask;
		};

		var driver = new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero });
		driver.Attach("g1", service);
		var deadline = DateTime.UtcNow.AddSeconds(4);
		while (service.GameState is { IsGameOver: false } && moves < 400 && DateTime.UtcNow < deadline)
		{
			await Task.Delay(20);
		}
		// Whatever is left of the match is not needed, and a finished match is what stops the driver.
		// A match the bots played to its end was really played, however short: a lucky deal wins
		// an assembly match in seven state changes.
		var playedOut = service.GameState!.IsGameOver;
		service.GameState.IsGameOver = true;

		Assert.Null(drift);
		Assert.True(playedOut || moves >= 10, $"the bots made only {moves} state changes; the match was not really played");
	}

	// ── What the split must not touch ────────────────────────────────────────

	[Theory]
	[MemberData(nameof(PackagesBotsCanPlay))]
	public async Task A_bot_still_sees_the_catalogue_and_the_rules_it_plays_by(string packageId)
	{
		// The bot's view is the family's projection and nothing more (BotDriver.ViewFor): taking the
		// content out is a step for the wire, applied after it and never to this.
		var state = (await StartAsync(packageId, bots: true)).GameState!;

		var view = GameFamilies.For(state.GameType).ProjectFor(state, state.Players[0].Id);

		Assert.Equal(Json(MatchContentSplit.Of(state)), Json(MatchContentSplit.Of(view)));
		Assert.Null(view.SquareStates);
	}

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task Taking_the_content_out_changes_nothing_a_seat_is_shown_of_the_match_itself(string packageId)
	{
		// Each seat's secrets (its own hand, nobody else's) are decided by the projection. The step
		// after it must leave every state member exactly as the projection made it.
		var state = (await StartAsync(packageId)).GameState!;
		var family = GameFamilies.For(state.GameType);

		foreach (var player in state.Players)
		{
			var projected = family.ProjectFor(state, player.Id);
			var sent = projected.ForWire();

			foreach (var member in State.Concat(MatchContentSplit.ServerOnly).Select(name => typeof(GameState).GetProperty(name)!))
			{
				Assert.Equal(Json(member.GetValue(projected) ?? "absent"), Json(member.GetValue(sent) ?? "absent"));
			}
		}
	}

	/// <summary>
	/// Being in a table's group is not proof of a seat: a family with hidden information tells
	/// its content, like its states, only to the connections that hold a seat right now.
	/// </summary>
	[Fact]
	public void A_family_with_hidden_information_tells_its_content_to_seats_and_not_to_the_group()
	{
		var state = new GameState
		{
			Players = new List<Player>
			{
				new() { Id = "a", Name = "Ana", Token = "disc" },
				new() { Id = "b", Name = "Berto", Token = "star" },
				new() { Id = "c", Name = "Carla", Token = "ring" },
			},
		};
		IReadOnlyList<string> Connections(string player) => player switch
		{
			"a" => new[] { "a-phone", "a-laptop" },
			"b" => new[] { "b-phone" },
			_ => Array.Empty<string>(),
		};

		Assert.Equal(new[] { "a-phone", "a-laptop", "b-phone" },
			GameStateFanout.ContentRecipients(state, GameFamilies.For("shedding"), Connections));
		Assert.Null(GameStateFanout.ContentRecipients(state, GameFamilies.For("track"), Connections));
	}
}
