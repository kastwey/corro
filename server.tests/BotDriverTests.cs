using System.Text.Json;
using CorroServer.Hubs;
using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Corro;
using CorroServer.Services.Rules;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// The driver plays REAL games from outside the engine through the very same GameService
/// pipeline a human's commands take: it completes a journey bot's whole turn and makes an
/// exploding bot answer an off-turn Favor without wedging the table.
/// </summary>
public class BotDriverTests
{
	private static async Task<GameService> StartHumanVsBotAsync()
	{
		var def = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir("great-route"));
		var svc = new GameService(new CorroRulebook(), new AuctionRulebook());
		await svc.InitializeFromDefinitionAsync(new List<Player>
		{
			new() { Id = "a", Name = "Ana", Token = "car" },
			new() { Id = "b", Name = "Bot 1", Token = "motorbike", IsBot = true },
		}, def, "es");
		return svc;
	}

	private static async Task<GameService> StartHumanVsSheddingBotAsync()
	{
		var def = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir("four-colours"));
		var svc = new GameService(new CorroRulebook(), new AuctionRulebook());
		await svc.InitializeFromDefinitionAsync(new List<Player>
		{
			new() { Id = "a", Name = "Ana", Token = "disc" },
			new() { Id = "b", Name = "Bot 1", Token = "star", IsBot = true },
		}, def, "es");
		return svc;
	}

	private static async Task<GameService> StartHumanVsExplodingBotAsync()
	{
		var def = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir("the-mine"));
		var svc = new GameService(new CorroRulebook(), new AuctionRulebook());
		await svc.InitializeFromDefinitionAsync(new List<Player>
		{
			new() { Id = "a", Name = "Ana", Token = "mine-cart" },
			new() { Id = "b", Name = "Bot 1", Token = "helmet", IsBot = true },
		}, def, "es");
		return svc;
	}

	/// <summary>
	/// Wait for something the bot driver does on its own thread.
	///
	/// The deadline is generous on purpose. It is not a performance budget — the bot finishes in
	/// about 300 ms on an idle machine — it is only the point at which "still working" becomes
	/// "never going to happen". Five seconds looked like plenty until the pre-push hook ran this
	/// straight after a full build and the suite failed on a machine that was merely busy, which
	/// is a false alarm about somebody's unrelated change. A hung driver still fails, just later.
	/// </summary>
	private static async Task WaitUntilAsync(Func<bool> condition, string what, int timeoutMs = 30_000)
	{
		var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
		while (!condition() && DateTime.UtcNow < deadline)
		{
			await Task.Delay(25);
		}

		Assert.True(condition(), $"timed out waiting for: {what}");
	}

	[Fact]
	public async Task The_bot_completes_its_whole_turn_and_hands_the_turn_back()
	{
		var svc = await StartHumanVsBotAsync();
		var driver = new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero });
		driver.Attach("g1", svc);

		// The HUMAN's turn, played by hand: draw, then discard the first card.
		Assert.Equal("a", svc.GameState!.CurrentTurn);
		await svc.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = "a" });
		var myCard = JourneyRulebook.MemberOf(svc.GameState.Journey!, "a").Hand[0].InstanceId;
		await svc.ExecuteCommandAsync(new JourneyDiscardCommand { PlayerId = "a", InstanceId = myCard });

		// The state change wakes the driver: the bot must draw AND play/discard, then the
		// turn returns to the human — a full unattended bot turn.
		await WaitUntilAsync(() => svc.GameState.CurrentTurn == "a", "the turn to come back to the human");
		// Deterministic traces, whatever the (shuffled) bot hand held: two draws left the
		// pile, and the bot's hand is back to size after playing or discarding one card.
		var journey = svc.GameState.Journey!;
		Assert.Equal(94 - 2, journey.DrawCount); // 106 − 12 dealt − the human's draw − the bot's
		Assert.Equal(6, JourneyRulebook.MemberOf(journey, "b").Hand.Count);
	}

	/// <summary>
	/// Rig the deal so the bot's turn is an attack the human can answer: the bot holds one speed
	/// limit and otherwise distance it cannot play while stopped, the human holds the right of way
	/// (which shields the speed limit) at the back of their hand, and the next two cards of the pile
	/// are distance too, so neither draw hands anybody a better play. Every card stays in the game:
	/// the hands are refilled from the pool and the rest goes back on the pile.
	/// </summary>
	private static void DealASpeedLimitIntoTheRightOfWay(GameService svc)
	{
		var journey = svc.GameState!.Journey!;
		var human = JourneyRulebook.MemberOf(journey, "a").Hand;
		var bot = JourneyRulebook.MemberOf(journey, "b").Hand;
		var pool = human.Concat(bot).Concat(journey.DrawPile).ToList();
		human.Clear();
		bot.Clear();
		journey.DrawPile.Clear();

		JourneyCardInstance Take(string cardId)
		{
			var card = pool.First(c => c.CardId == cardId);
			pool.Remove(card);
			return card;
		}

		bot.Add(Take("speed-limit"));
		for (var i = 0; i < 5; i++) bot.Add(Take("distance-25"));
		for (var i = 0; i < 5; i++) human.Add(Take("distance-25"));
		human.Add(Take("right-of-way"));
		var nextDraws = new[] { Take("distance-50"), Take("distance-50") };
		journey.DrawPile.AddRange(pool);
		journey.DrawPile.AddRange(nextDraws); // top last: the human draws one, the bot the other
		JourneyRulebook.SyncCounts(journey);
	}

	// The human is the next to draw, so the turn passes at once, and nobody hurries them: the attack
	// stays open until they draw, and the driver must neither act again nor answer for them.
	[Theory]
	[InlineData(false)]
	[InlineData(true)]
	public async Task The_human_may_answer_the_bots_attack_until_they_draw(bool answers)
	{
		var svc = await StartHumanVsBotAsync();
		DealASpeedLimitIntoTheRightOfWay(svc);
		var driver = new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero });
		driver.Attach("g1", svc);

		await svc.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = "a" });
		var journey = svc.GameState!.Journey!;
		var hand = JourneyRulebook.MemberOf(journey, "a").Hand;
		await svc.ExecuteCommandAsync(new JourneyDiscardCommand { PlayerId = "a", InstanceId = hand[0].InstanceId });

		await WaitUntilAsync(() => journey.OpenAttack != null && svc.GameState.CurrentTurn == "a", "the bot's speed limit to land");
		var attack = journey.OpenAttack!;
		Assert.Equal(("b", "a", "speedLimit"), (attack.AttackerId, attack.VictimId, attack.HazardKind));
		await Task.Delay(200);
		Assert.Same(attack, journey.OpenAttack);
		Assert.Equal(94 - 2, journey.DrawCount);

		var humanSeat = JourneyRulebook.SeatOf(journey, "a");
		if (answers)
		{
			var shield = hand.Single(c => c.CardId == "right-of-way").InstanceId;
			Assert.IsType<JourneyActionResponse>(await svc.ExecuteCommandAsync(new JourneyCoupCommand { PlayerId = "a", InstanceId = shield }));
			Assert.DoesNotContain("speedLimit", humanSeat.Hazards);
			Assert.Equal(1, humanSeat.CoupFourres);
		}
		else
		{
			await svc.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = "a" });
			Assert.Contains("speedLimit", humanSeat.Hazards);
		}
		Assert.Null(journey.OpenAttack);
		Assert.Equal("a", svc.GameState.CurrentTurn);
		Assert.Equal(94 - 3, journey.DrawCount);
	}

	[Fact]
	public async Task A_bot_move_runs_the_callers_after_command_work_exactly_like_a_human_one()
	{
		// Reported from play: a one-round game of Four Colours won by the BOT left the table
		// believing a match was still running, so the group could not start another. The driver
		// broadcast the new state — copied from the hub — but not what the hub does next, which is
		// where a finished match is retired. Anything the caller does after a command must run for
		// a bot's command too; the engine cannot tell the two apart, and neither should the table.
		var svc = await StartHumanVsBotAsync();
		var afterCommand = 0;
		var driver = new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero });
		driver.Attach("g1", svc, () => { Interlocked.Increment(ref afterCommand); return Task.CompletedTask; });

		await svc.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = "a" });
		var myCard = JourneyRulebook.MemberOf(svc.GameState!.Journey!, "a").Hand[0].InstanceId;
		await svc.ExecuteCommandAsync(new JourneyDiscardCommand { PlayerId = "a", InstanceId = myCard });

		await WaitUntilAsync(() => Volatile.Read(ref afterCommand) > 0, "the bot's move to run the after-command work");
	}

	[Fact]
	public async Task A_match_the_BOT_ends_leaves_the_table_ready_to_play_again()
	{
		// The test above proves the wiring: the driver runs whatever the caller handed it. This one
		// proves the CONSEQUENCE the wiring exists for, which is what was actually reported — the
		// table going back to waiting. They are two claims, and only the second one bit: a table
		// whose match the bot won answered "the game has already started" for good.
		//
		// So the callback here is the real one both hub sites pass, against a real registry, rather
		// than a counter.
		var svc = await StartHumanVsSheddingBotAsync();

		// One card from going out, with a score that its win carries past the 500-point target: the
		// command that ends the MATCH is then the bot's own, which is the whole point.
		var shedding = svc.GameState!.Shedding!;
		var bot = SheddingRulebook.SeatOf(shedding, "b");
		bot.Score = 495;
		bot.Hand.Clear();
		bot.Hand.Add(new SheddingCardInstance { InstanceId = "red-7#99", CardId = "red-7" });
		shedding.DiscardPile.Clear();
		shedding.DiscardPile.Add(new SheddingCardInstance { InstanceId = "red-3#98", CardId = "red-3" });
		shedding.CurrentColor = "red";
		SheddingRulebook.SyncCounts(shedding);
		svc.GameState.CurrentTurn = "b";

		var repo = new GameSessionRegistryTests.RecordingRepo();
		repo.Documents["g1"] = new GameDocument
		{
			Id = "game-g1", GameId = "g1", Status = GameStatus.Active, HostId = "a", InviteCode = "INV",
		};
		var registry = new GameSessionRegistry(
			new GameSessionRegistryTests.NoopHubContext(), repo,
			new GameSessionRegistryTests.RecordingTimer(), TestFixtures.NewPackageRestorer());
		registry.RegisterService("g1", svc);

		var driver = new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero });
		driver.Attach("g1", svc, () => registry.CleanupIfGameOverAsync("g1", svc));

		await WaitUntilAsync(() => repo.Documents["g1"].Status == GameStatus.WaitingForPlayers,
			"the table to go back to waiting after the bot's winning move");

		var table = repo.Documents["g1"];
		Assert.Null(table.GameState);              // no match running: the host may start another
		Assert.True(table.LastMatch!.IsGameOver);  // …and the result outlived the game
		Assert.Equal("b", table.LastMatch.WinnerId);
	}

	[Fact]
	public async Task The_exploding_bot_pays_a_pending_favor_through_the_command_pipeline()
	{
		var svc = await StartHumanVsExplodingBotAsync();
		var exploding = svc.GameState!.Exploding!;
		var catalog = ExplodingRulebook.Catalog(svc.GameState.ExplodingDeck!);
		var human = ExplodingRulebook.SeatOf(exploding, "a");
		var bot = ExplodingRulebook.SeatOf(exploding, "b");
		var defuse = bot.Hand.Single(card => ExplodingRulebook.IsDefuse(catalog[card.CardId]));
		var expectedGift = bot.Hand.First(card => !ExplodingRulebook.IsDefuse(catalog[card.CardId]));
		exploding.PendingFavor = new PendingExplodingFavor { RequesterId = "a", TargetId = "b" };

		var driver = new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero });
		driver.Attach("exploding-favor", svc);

		await WaitUntilAsync(() => exploding.PendingFavor == null, "the bot to pay the Favor");

		Assert.Contains(expectedGift, human.Hand);
		Assert.DoesNotContain(expectedGift, bot.Hand);
		Assert.Contains(defuse, bot.Hand);
	}

	[Fact]
	public async Task Attach_is_a_safe_no_op_without_bots_or_without_a_policy()
	{
		var def = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir("great-route"));
		var svc = new GameService(new CorroRulebook(), new AuctionRulebook());
		await svc.InitializeFromDefinitionAsync(new List<Player>
		{
			new() { Id = "a", Name = "Ana", Token = "car" },
			new() { Id = "b", Name = "Berto", Token = "motorbike" },
		}, def, "es");

		var driver = new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero });
		driver.Attach("g2", svc); // no bot seats: nothing to do, nothing to break

		await svc.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = "a" });
		await Task.Delay(100);
		Assert.Equal("a", svc.GameState!.CurrentTurn); // nobody played for Berto
	}
}
