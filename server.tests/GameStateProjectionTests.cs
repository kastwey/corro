using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services.Commands;
using CorroServer.Services.Corro.Families;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// Hidden-information plumbing: families that hide nothing keep the historical whole-state
/// broadcast (identity projection, one group send), while a hiding family fans the state out
/// per player — each connection gets THAT player's projection and unauthenticated connections
/// get nothing. Persistence is out of scope here on purpose: it never projects, and stores
/// every seat's hand and pile.
/// </summary>
public class GameStateProjectionTests
{
	[Theory]
	[InlineData("race")]
	[InlineData("track")]
	[InlineData("chess")]
	public void Shipped_families_hide_nothing_and_project_identity(string gameType)
	{
		var family = GameFamilies.For(gameType);
		var state = TestFixtures.NewState(new[] { TestFixtures.NewPlayer("p1") });

		Assert.False(family.HasHiddenInformation);
		// The SAME instance goes out: no copy, no field left behind by a partial clone.
		Assert.Same(state, family.ProjectFor(state, "p1"));
		Assert.Same(state, family.ProjectFor(state, null));
		// And the fanout planner tells the caller to keep the single group broadcast.
		Assert.Null(GameStateFanout.PlanPerPlayer(state, family, _ => new[] { "c1" }));
	}

	[Fact]
	public void The_property_family_keeps_its_draw_piles_and_card_catalogue_at_home()
	{
		var family = GameFamilies.For("property");
		var state = TestFixtures.NewState(new[] { TestFixtures.NewPlayer("p1") });
		state.PackageCards = new List<CardDef> { new() { Id = "b7", Deck = "blackmarket" } };
		state.PackageDecks["blackmarket"] = new CardDeck();

		foreach (var viewer in new[] { "p1", null })
		{
			var seen = family.ProjectFor(state, viewer);
			Assert.Null(seen.PackageCards);
			Assert.Empty(seen.PackageDecks);
			Assert.Same(state.Players, seen.Players);
		}

		// The engine, and what is saved, still have them.
		Assert.NotNull(state.PackageCards);
		Assert.Single(state.PackageDecks);
	}

	[Fact]
	public void A_hiding_family_sends_each_connected_player_their_own_projection()
	{
		var state = TestFixtures.NewState(new[]
		{
			TestFixtures.NewPlayer("p1"), TestFixtures.NewPlayer("p2"), TestFixtures.NewPlayer("p3"),
		});
		var connections = new Dictionary<string, string[]>
		{
			["p1"] = new[] { "c1a", "c1b" }, // two tabs
			["p2"] = System.Array.Empty<string>(), // disconnected: nothing is sent for them
			["p3"] = new[] { "c3" },
		};

		var sends = GameStateFanout.PlanPerPlayer(state, new HidingFamily(),
			pid => connections[pid]);

		Assert.NotNull(sends);
		Assert.Collection(sends!,
			s =>
			{
				Assert.Equal(new[] { "c1a", "c1b" }, s.ConnectionIds);
				Assert.Equal("projected-for:p1", s.State.CurrentTurn);
			},
			s =>
			{
				Assert.Equal(new[] { "c3" }, s.ConnectionIds);
				Assert.Equal("projected-for:p3", s.State.CurrentTurn);
			});
	}

	[Fact]
	public void A_hiding_familys_projections_are_sent_without_the_match_content()
	{
		// Taking the content out is the step after the projection, and leaves what the projection
		// decided alone: each seat still gets the view made for it.
		var state = TestFixtures.NewState(new[] { TestFixtures.NewPlayer("p1") },
			squares: new List<Square> { new() { Id = 0, Name = "Go" }, new() { Id = 1, Name = "Baltic", OwnerId = "p1" } });
		state.ContentId = "match-1";
		state.CenterBrand = "CORRO";

		var send = Assert.Single(GameStateFanout.PlanPerPlayer(state, GameFamilies.For("property"), _ => new[] { "c1" })!);

		Assert.Equal("match-1", send.State.ContentId);
		Assert.Null(send.State.CenterBrand);
		Assert.Null(send.State.Squares);
		Assert.Equal(new[] { new SquareState(1, "p1", 0, 0, false) }, send.State.SquareStates);
		Assert.Same(state.Players, send.State.Players);
		// The state the server plays with is not the one that was sent.
		Assert.Equal("CORRO", state.CenterBrand);
		Assert.Equal(2, state.Squares.Count);
		Assert.Null(state.SquareStates);
	}

	[Fact]
	public void Sanitized_documents_carry_no_running_match_and_the_public_view_of_the_last_one()
	{
		var state = TestFixtures.NewState(new[] { TestFixtures.NewPlayer("p1") });
		state.GameType = "race";
		state.ContentId = "match-1";
		state.CenterBrand = "CORRO";
		var doc = new GameDocument
		{
			Id = "g1",
			GameId = "g1",
			Status = GameStatus.Active,
			HostId = "p1",
			InviteCode = "123456",
			GameState = state,
			LastMatch = state,
			Players = new List<LobbyPlayer>
			{
				new() { Id = "p1", Name = "Ana", Token = "disc", PlayerSecretId = "secret", RejoinCode = "ABCDEFGH" },
			},
		};

		var safe = doc.Sanitized();

		// Credentials always go, and so does the running match: a seat is sent that as
		// GameStateChanged, projected for it, never inside a document the whole table receives.
		Assert.Equal("", safe.Players[0].PlayerSecretId);
		Assert.Null(safe.Players[0].RejoinCode);
		Assert.Null(safe.GameState);
		// The last match keeps its result and names its content without carrying it.
		Assert.Equal("match-1", safe.LastMatch!.ContentId);
		Assert.Equal("p1", safe.LastMatch.CurrentTurn);
		Assert.Null(safe.LastMatch.CenterBrand);
		// The stored document still holds both, whole.
		Assert.Same(state, doc.GameState);
		Assert.Equal("CORRO", doc.LastMatch!.CenterBrand);
	}

	/// <summary>A family that hides information: the projection marks who it was made for, so
	/// the tests can assert each connection got its owner's view.</summary>
	private sealed class HidingFamily : IGameFamily
	{
		public string GameType => "hiding-test";
		public bool HasHiddenInformation => true;

		public GameState ProjectFor(GameState state, string? playerId)
			=> new() { Players = state.Players, CurrentTurn = $"projected-for:{playerId ?? "public"}" };

		// Only the projection contract is under test; the rest of the family surface is unused.
		public Task<GameDefinition> LoadDefinitionAsync(string packageDir, Manifest manifest,
			Dictionary<string, Dictionary<string, string>> i18n) => throw new NotSupportedException();
		public void ValidateDefinition(GameDefinition definition) => throw new NotSupportedException();
		public FamilyGame CreateGame(FamilyStartContext start) => throw new NotSupportedException();
		public IFamilyRuntime? CreateRuntime(GameDefinition definition) => throw new NotSupportedException();
		public IFamilyRuntime? RuntimeFromState(GameState state) => throw new NotSupportedException();
		public Task<ServerResponse>? ProcessRoll(Func<int> rollSingleDie, Player player, GameContext context)
			=> throw new NotSupportedException();
	}
}
