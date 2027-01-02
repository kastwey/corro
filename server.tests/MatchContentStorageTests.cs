using System.Text;
using System.Text.Json;
using CorroServer.Extensions;
using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro.Families;
using CorroServer.Tests.Doubles;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace CorroServer.Tests;

/// <summary>
/// A match's content is STORED once, beside its table, and every write of the table's document
/// after that carries the state alone. These tests pin the split itself: what a stored state and
/// a stored content item really contain once the production serialiser has written them, that
/// the two put back together are the state the match was being played on, and what that saves.
/// How the hub and the registry use it is in <see cref="MatchContentPersistenceTests"/>.
/// </summary>
public class MatchContentStorageTests(ITestOutputHelper output)
{
	public static IEnumerable<object[]> Packages() => MatchContentTests.Packages();

	private static string Stored<T>(T value) => SerialisingStore.Json(value);

	private static T Read<T>(string json) => new SystemTextJsonCosmosSerializer().FromStream<T>(
		new MemoryStream(Encoding.UTF8.GetBytes(json)));

	private static string Wire(string name) => char.ToLowerInvariant(name[0]) + name[1..];

	private static List<string> TopLevelKeys(string json)
		=> JsonDocument.Parse(json).RootElement.EnumerateObject().Select(member => member.Name).ToList();

	private static readonly List<string> ContentKeys = MatchContentSplit.PublicContent
		.Concat(MatchContentSplit.ServerOnly).Select(Wire).ToList();

	/// <summary>A table's document around a state, with the seats a real one has.</summary>
	private static GameDocument DocumentAround(GameState? state) => new()
	{
		Id = "game-g1", GameId = "g1", Status = GameStatus.Active, HostId = "p0", InviteCode = "INV123",
		Players = (state?.Players ?? new()).Select(player => new LobbyPlayer
		{
			Id = player.Id, Name = player.Name, Token = player.Token,
			PlayerSecretId = Guid.NewGuid().ToString("N"), RejoinCode = "ABCD-EFGH",
		}).ToList(),
		GameState = state,
	};

	// ── What is stored, for every package on disk ────────────────────────────

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task A_stored_state_names_its_content_and_carries_none_of_it(string packageId)
	{
		var state = (await MatchContentTests.StartAsync(packageId)).GameState!;

		var json = Stored(state.ForStorage());

		Assert.Empty(TopLevelKeys(json).Intersect(ContentKeys));
		Assert.Equal(state.ContentId, JsonDocument.Parse(json).RootElement.GetProperty("contentId").GetString());
		// Art is the bulk of a package, and all of it is content.
		Assert.DoesNotContain("\"svg\"", json);
		// The match itself is untouched by having been stored: it is played on all of it.
		Assert.Null(state.SquareStates);
		Assert.Equal(Stored(MatchContentSplit.Of(state)), Stored(StoredMatchContent.Of("g1", state)!.Public));
	}

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task A_stored_state_keeps_every_seat_s_secrets(string packageId)
	{
		// Storing is not sending: the family's projection is never applied, so every hand, every
		// pile and every pending answer is still there when the match is picked up again.
		var state = (await MatchContentTests.StartAsync(packageId)).GameState!;
		var stored = Read<GameState>(Stored(state.ForStorage()));

		foreach (var member in typeof(GameState).GetProperties()
			.Where(member => !MatchContentSplit.PublicContent.Contains(member.Name)
				&& !MatchContentSplit.ServerOnly.Contains(member.Name)
				&& !MatchContentSplit.WireOnly.Contains(member.Name)))
		{
			Assert.Equal(Stored(member.GetValue(state) ?? "absent"), Stored(member.GetValue(stored) ?? "absent"));
		}
	}

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task A_stored_state_and_its_stored_content_put_back_together_are_the_state(string packageId)
	{
		var state = (await MatchContentTests.StartAsync(packageId)).GameState!;

		var restored = Read<GameState>(Stored(state.ForStorage()))
			.WithContent(Read<StoredMatchContent>(Stored(StoredMatchContent.Of("g1", state)!)));

		Assert.Equal(Stored(state), Stored(restored));
		Assert.Null(restored.SquareStates);
	}

	// ── Squares ──────────────────────────────────────────────────────────────

	[Fact]
	public async Task What_happened_to_the_squares_is_stored_with_the_state_and_put_back_on_the_board()
	{
		var state = (await MatchContentTests.StartAsync("galactic-empire")).GameState!;
		var content = Read<StoredMatchContent>(Stored(StoredMatchContent.Of("g1", state)!));
		state.Squares[1].OwnerId = "p0";
		state.Squares[3].OwnerId = "p0";
		state.Squares[3].SmallBuildings = 2;
		state.Squares[6].OwnerId = "p1";
		state.Squares[6].Mortgaged = true;
		state.Squares[8].OwnerId = "p1";
		state.Squares[8].BigBuildings = 1;

		var json = Stored(state.ForStorage());
		var restored = Read<GameState>(json).WithContent(content);

		Assert.DoesNotContain("squares", TopLevelKeys(json));
		Assert.Equal(new[] { 1, 3, 6, 8 },
			JsonDocument.Parse(json).RootElement.GetProperty("squareStates").EnumerateArray()
				.Select(change => change.GetProperty("index").GetInt32()));
		Assert.Equal(Stored(state.Squares), Stored(restored.Squares));
		Assert.Equal(40, restored.Squares.Count);
	}

	[Fact]
	public async Task Playing_on_a_restored_match_does_not_write_into_the_content_it_was_restored_from()
	{
		// The in-memory store hands back the very item it was given. A restored board built out
		// of that item's own squares would be changed by the next purchase, and a second restore
		// would then start from a board somebody already owns.
		var state = (await MatchContentTests.StartAsync("galactic-empire")).GameState!;
		var content = StoredMatchContent.Of("g1", state)!;
		var untouched = Stored(content);

		var restored = state.ForStorage().WithContent(content);
		restored.Squares[1].OwnerId = "p0";
		restored.Squares[1].SmallBuildings = 3;

		Assert.Equal(untouched, Stored(content));
		Assert.Null(state.Squares[1].OwnerId);
	}

	[Fact]
	public async Task A_stored_last_match_is_sent_with_the_squares_it_ended_with()
	{
		// The result of a finished match is stored without its content, then sent to the table.
		// Its squares were taken out when it was stored: sending it must keep what it kept.
		var state = (await MatchContentTests.StartAsync("galactic-empire")).GameState!;
		state.Squares[1].OwnerId = "p0";
		state.Squares[1].SmallBuildings = 2;
		state.IsGameOver = true;
		var document = DocumentAround(null) with { Status = GameStatus.WaitingForPlayers, LastMatch = state.ForStorage() };

		foreach (var kept in new[] { document, Read<GameDocument>(Stored(document)) })
		{
			var sent = kept.Sanitized().LastMatch!;

			Assert.Equal(new[] { new SquareState(1, "p0", 2, 0, false) }, sent.SquareStates);
			Assert.Empty(TopLevelKeys(Stored(sent)).Intersect(ContentKeys));
		}
	}

	[Fact]
	public async Task A_family_without_squares_stores_no_square_key_at_all()
	{
		var state = (await MatchContentTests.StartAsync("four-colours")).GameState!;

		var keys = TopLevelKeys(Stored(state.ForStorage()));

		Assert.DoesNotContain("squares", keys);
		Assert.DoesNotContain("squareStates", keys);
	}

	[Fact]
	public async Task Taking_the_stored_copy_while_a_command_changes_the_board_never_fails()
	{
		// The background writer takes this copy of the LIVE state while commands go on changing
		// it. It reads the squares by position and enumerates nothing, so it has nothing to trip
		// over; this holds it to that. The other thread REPLACES squares, which is what makes the
		// list refuse to be enumerated (a changed property alone never would), and every square
		// it puts in is whole, so a copy may hold any mix of them but never half of one.
		var state = (await MatchContentTests.StartAsync("galactic-empire")).GameState!;
		var count = state.Squares.Count;
		using var stop = new CancellationTokenSource();
		var replaced = 0L;
		var playing = Task.Run(() =>
		{
			for (var turn = 0; !stop.IsCancellationRequested; turn++)
			{
				var index = turn % count;
				state.Squares[index] = turn % 3 == 0
					? state.Squares[index] with { OwnerId = null, SmallBuildings = 0, BigBuildings = 0, Mortgaged = false }
					: state.Squares[index] with { OwnerId = "p" + index, SmallBuildings = 3, BigBuildings = 0, Mortgaged = false };
				Interlocked.Increment(ref replaced);
			}
		});

		var owned = 0;
		var failure = await Record.ExceptionAsync(async () =>
		{
			for (var write = 0; write < 20_000 || owned == 0 || Interlocked.Read(ref replaced) < count; write++)
			{
				var overlay = state.ForStorage().SquareStates!;
				owned += overlay.Count;
				Assert.Equal(overlay.Select(square => square.Index).Order().Distinct(), overlay.Select(square => square.Index));
				Assert.All(overlay, square =>
					Assert.Equal(new SquareState(square.Index, "p" + square.Index, 3, 0, false), square));
				if (write % 1_000 == 0)
				{
					await Task.Yield();
				}
			}
		});
		stop.Cancel();
		await playing;

		Assert.Null(failure);
		Assert.True(owned > 0, "no copy ever saw a changed square");
	}

	// ── The content item ─────────────────────────────────────────────────────

	[Theory]
	[MemberData(nameof(Packages))]
	public async Task A_content_item_has_no_field_a_table_is_ever_looked_up_by(string packageId)
	{
		// Every lookup that crosses partitions tells a table by a top-level field of its document.
		// The content item shares a container with those documents, so it must share NONE of
		// their top-level fields but the two that place it: its own id and its partition key.
		var state = (await MatchContentTests.StartAsync(packageId)).GameState!;
		var item = StoredMatchContent.Of("g1", state)!;

		var itemKeys = TopLevelKeys(Stored(item));
		var documentKeys = typeof(GameDocument).GetProperties()
			.Select(member => member.GetCustomAttributes(typeof(System.Text.Json.Serialization.JsonPropertyNameAttribute), false)
				.Cast<System.Text.Json.Serialization.JsonPropertyNameAttribute>().SingleOrDefault()?.Name ?? Wire(member.Name));

		Assert.Equal(new[] { "gameId", "id" }, itemKeys.Intersect(documentKeys).Order(StringComparer.Ordinal));
		Assert.Equal("content-g1", item.Id);
		Assert.Equal(state.ContentId, item.ContentId);
		Assert.Empty(itemKeys.Except(new[]
		{
			"id", "gameId", "contentId", "public", "packageCards", "triviaDeck", "forbiddenDeck", "categoryDeck",
		}));
	}

	[Fact]
	public void A_state_that_was_never_given_a_content_id_has_no_content_item()
		=> Assert.Null(StoredMatchContent.Of("g1", new GameState()));

	// ── What it saves ────────────────────────────────────────────────────────

	/// <summary>The most a table's document may weigh while a match of any package has just
	/// started, with the fewest seats the package allows. It is written after every move; before
	/// the split the biggest package made it 131 KB, nearly all of it the same card art, again
	/// and again. Measured after it: 7.7 KB for that package and 8.5 KB for the heaviest state.</summary>
	private const int StoredDocumentBudget = 16_000;

	/// <summary>Cosmos refuses an item over 2 MB. The content item is written once, so its size is
	/// only a limit, never a cost per move; the room left is for a package bigger than any here.</summary>
	private const int ContentItemBudget = 1_000_000;

	[Fact]
	public async Task A_stored_document_is_a_fraction_of_what_it_was_for_every_package()
	{
		var sizes = new List<(string Package, int Whole, int Stored, int Content)>();
		foreach (var package in Packages().Select(row => (string)row[0]))
		{
			var state = (await MatchContentTests.StartAsync(package)).GameState!;
			sizes.Add((package,
				Encoding.UTF8.GetByteCount(Stored(DocumentAround(state))),
				Encoding.UTF8.GetByteCount(Stored(DocumentAround(state.ForStorage()))),
				Encoding.UTF8.GetByteCount(Stored(StoredMatchContent.Of("g1", state)!))));
		}

		foreach (var (package, whole, stored, content) in sizes.OrderByDescending(size => size.Whole))
		{
			output.WriteLine($"{package,-20} whole document {whole,8:N0} B   stored document {stored,7:N0} B   content item {content,8:N0} B");
		}

		Assert.All(sizes, size =>
		{
			Assert.InRange(size.Stored, 1, StoredDocumentBudget);
			Assert.InRange(size.Content, 1, ContentItemBudget);
		});
		// The biggest package is where it matters most: every write of its table was the whole of it.
		var biggest = sizes.MaxBy(size => size.Whole);
		Assert.True(biggest.Whole > 100_000, $"{biggest.Package} is expected to be a big package, and weighs {biggest.Whole} B");
		Assert.True(biggest.Stored * 10 < biggest.Whole,
			$"{biggest.Package}: {biggest.Stored} B stored of {biggest.Whole} B is not a tenth");
	}

	// ── Where it is stored ───────────────────────────────────────────────────

	[Fact]
	public void The_content_store_is_the_repository_the_application_chose()
	{
		// One instance under two interfaces: a table and the content of its match are never kept
		// in two different stores.
		var services = new ServiceCollection()
			.AddLogging()
			.AddCorroServices(new ConfigurationBuilder().Build())
			.BuildServiceProvider();

		Assert.Same(services.GetRequiredService<IGameRepository>(), services.GetRequiredService<IMatchContentStore>());
		Assert.IsType<InMemoryGameRepository>(services.GetRequiredService<IMatchContentStore>());
	}

	[Fact]
	public void The_content_store_follows_the_repository_the_browser_suite_replaces_it_with()
	{
		var services = new ServiceCollection()
			.AddLogging()
			.AddCorroServices(new ConfigurationBuilder().Build())
			.AddE2ETestMode()
			.BuildServiceProvider();

		Assert.Same(services.GetRequiredService<IGameRepository>(), services.GetRequiredService<IMatchContentStore>());
	}

	[Fact]
	public void The_content_store_is_the_cosmos_repository_when_cosmos_is_configured()
	{
		var services = new ServiceCollection()
			.AddLogging()
			.AddCorroServices(new ConfigurationBuilder()
				.AddInMemoryCollection(new Dictionary<string, string?>
				{
					["ConnectionStrings:CosmosDB"] = Emulators.CosmosConnectionString,
				})
				.Build())
			.BuildServiceProvider();

		Assert.Same(services.GetRequiredService<IGameRepository>(), services.GetRequiredService<IMatchContentStore>());
		Assert.IsType<CosmosGameRepository>(services.GetRequiredService<IMatchContentStore>());
	}

	[Fact]
	public async Task The_registry_stores_content_where_it_stores_tables_when_it_is_told_nothing_else()
	{
		// Every slim construction of the registry hands it a repository and nothing more. With
		// either real repository that must still be one store, not a second one made on the side.
		var repository = new InMemoryGameRepository();
		var registry = new Hubs.GameSessionRegistry(new FakeHubContext(), repository, new FakeAuctionTimer(),
			TestFixtures.NewPackageRestorer());
		var state = new GameState { ContentId = "match-1" };

		await registry.SaveMatchContentAsync("g1", state);

		Assert.Equal("match-1", (await repository.LoadAsync("g1"))!.ContentId);
	}
}
