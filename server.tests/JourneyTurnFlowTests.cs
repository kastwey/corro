using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services.Commands;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// The journey turn flow on top of the pure rulebook: draw-then-act discipline, the secrecy
/// of the drawn card (identity ToPlayer only), the coup fourré (out of turn, until the next
/// draw, with a wait that gives nothing away), and the hand end → scoring → redeal → match end chain.
/// </summary>
public class JourneyTurnFlowTests
{
	private static List<JourneyCardDef> Deck() => new()
	{
		new() { Id = "distance-25", Type = "distance", Value = 25, Count = 10, NameKey = "cards.distance_25" },
		new() { Id = "stop", Type = "attack", Kind = "stop", HazardClass = "stopper", Count = 3, NameKey = "cards.stop" },
		new() { Id = "go", Type = "remedy", Kind = "stop", Count = 6, NameKey = "cards.go" },
		new() { Id = "gas", Type = "remedy", Kind = "stop", Count = 2, NameKey = "cards.gas", PlayedKey = "cards.gas_played" },
		new() { Id = "limit", Type = "attack", Kind = "speedLimit", HazardClass = "limiter", Count = 2, NameKey = "cards.limit", PlayedKey = "cards.limit_played" },
		new() { Id = "priority", Type = "immunity", ShieldsKinds = new() { "stop" }, NameKey = "cards.priority" },
	};

	private static JourneyCardInstance Inst(string cardId, int n = 0)
		=> new() { InstanceId = $"{cardId}#{n}", CardId = cardId };

	/// <summary>A running two-player journey game with hand-built hands (no dealing).</summary>
	private static (GameState State, GameContext Context) Game(
		JourneyRulesConfig? rules = null, params (string Id, string[] Cards)[] hands)
	{
		var journey = new JourneyState();
		foreach (var (id, cards) in hands)
		{
			var seat = new JourneySeatState
			{
				PlayerId = id,
				Members = new() { new JourneyMemberState { PlayerId = id } },
			};
			seat.Hazards.Add("stop");
			for (var i = 0; i < cards.Length; i++)
			{
				seat.Members[0].Hand.Add(Inst(cards[i], i));
			}

			journey.Seats.Add(seat);
		}
		JourneyRulebook.SyncCounts(journey);

		var state = TestFixtures.NewState(hands.Select(h => TestFixtures.NewPlayer(h.Id)).ToList());
		state.GameType = "journey";
		state.Journey = journey;
		state.JourneyDeck = Deck();

		var context = NewJourneyContext(state, rules ?? new JourneyRulesConfig());
		return (state, context);
	}

	private static GameContext NewJourneyContext(GameState state, JourneyRulesConfig rules)
	{
		var baseContext = TestFixtures.NewContext(state);
		return new GameContext
		{
			GameState = state,
			Helper = baseContext.Helper,
			Settings = baseContext.Settings,
			FamilyRuntime = new JourneyRuntime(JourneyRulebook.Catalog(Deck()), Deck(), rules),
			Random = baseContext.Random,
			Announce = baseContext.Announce,
			Announcer = baseContext.Announcer,
			Presenter = baseContext.Presenter,
		};
	}

	/// <summary>The base announcement keys, in order (the personalization convention splits
	/// every actorId line into a _self twin — asserting on the base sequence keeps the tests
	/// focused on WHAT was said, not on the split).</summary>
	private static string[] Keys(GameContext ctx)
		=> TestFixtures.Announcer(ctx).Sent
			.Where(a => !a.Key.EndsWith("_self"))
			.Select(d => d.Key).ToArray();

	// ── Teams: the seat is the victim, the team word is the name ──────────────

	[Fact]
	public async Task An_attack_on_a_team_names_the_TEAM_and_reaches_both_members()
	{
		// Teams [A,C] (seat 0 → "red") vs [B,D] (seat 1): B attacks the red team via C.
		var journey = new JourneyState();
		journey.Seats.Add(new JourneySeatState
		{
			PlayerId = "A",
			Members = new() { new() { PlayerId = "A" }, new() { PlayerId = "C" } },
		});
		journey.Seats.Add(new JourneySeatState
		{
			PlayerId = "B",
			Members = new() { new() { PlayerId = "B" }, new() { PlayerId = "D" } },
		});
		journey.Seats[1].Members[0].Hand.Add(Inst("limit"));
		journey.Seats[1].Members[1].Hand.Add(Inst("distance-25")); // keeps the hand from ending
		journey.HasDrawn = true;
		JourneyRulebook.SyncCounts(journey);

		var state = TestFixtures.NewState(new List<Player>
		{
			TestFixtures.NewPlayer("A"), TestFixtures.NewPlayer("B"),
			TestFixtures.NewPlayer("C"), TestFixtures.NewPlayer("D"),
		});
		state.GameType = "journey";
		state.Journey = journey;
		state.JourneyDeck = Deck();
		state.CurrentTurn = "B";
		var context = NewJourneyContext(state, new JourneyRulesConfig());

		var response = await JourneyTurnFlow.PlayAsync(
			new JourneyPlayCommand { PlayerId = "B", InstanceId = "limit#0", TargetId = "C" },
			state.Players.First(p => p.Id == "B"), context, new ScriptedRandomSource());

		Assert.IsType<JourneyActionResponse>(response);
		Assert.Contains("speedLimit", journey.Seats[0].Hazards); // the SEAT took the hit

		var announcer = TestFixtures.Announcer(context);
		// The themed victim line reaches BOTH members of the attacked seat, in the PLURAL
		// variant ("Pepe attacks both of you"; the client falls back _victim_team → _victim → base)…
		Assert.True(announcer.Has(AnnouncementAudience.Player, "A", "cards.limit_played_victim_team"));
		Assert.True(announcer.Has(AnnouncementAudience.Player, "C", "cards.limit_played_victim_team"));
		// …the attacker's partner hears the table line…
		Assert.True(announcer.Has(AnnouncementAudience.Player, "D", "cards.limit_played"));
		// …and the target is named by the TEAM word (the __team convention: each client
		// localizes "red" into its own language).
		var line = announcer.Sent.First(a => a.Key == "cards.limit_played");
		Assert.Equal("__team:red", line.Vars["target"]);
	}

	// ── Draw ──────────────────────────────────────────────────────────────────

	[Fact]
	public async Task Draw_tells_everyone_THAT_and_only_you_WHAT()
	{
		var (state, ctx) = Game(hands: new[] { ("A", new[] { "go" }), ("B", new[] { "go" }) });
		state.Journey!.DrawPile.Add(Inst("distance-25", 9));
		JourneyRulebook.SyncCounts(state.Journey);

		var response = await new JourneyDrawHandler().HandleAsync(
			new JourneyDrawCommand { PlayerId = "A" }, ctx);

		Assert.IsType<JourneyActionResponse>(response);
		var dispatches = TestFixtures.Announcer(ctx).Sent;
		// The public line excludes the actor and never carries the card; the identity
		// (the card's own NameKey line) goes to the actor alone.
		var publicLine = dispatches.Single(d => d.Key == "game.journey_drew");
		Assert.Equal(AnnouncementAudience.AllExcept, publicLine.Audience);
		Assert.False(publicLine.Vars.ContainsKey("card"));
		Assert.Equal("card-draw", publicLine.Vars["visualKind"]);
		Assert.False(publicLine.Vars.ContainsKey("visualCardId"));
		var mine = dispatches.Single(d => d.Key == "game.journey_drew_self");
		Assert.Equal("A", mine.Vars["actorId"]); // own draw is voiced before the hand repaint
		Assert.Equal("distance-25", mine.Vars["visualCardId"]);
		var identity = dispatches.Single(d => d.Key == "cards.distance_25");
		Assert.Equal(AnnouncementAudience.Player, identity.Audience);
		Assert.Equal("A", identity.PlayerId);

		// Second draw in the same turn is refused.
		var again = await new JourneyDrawHandler().HandleAsync(new JourneyDrawCommand { PlayerId = "A" }, ctx);
		Assert.Equal("ALREADY_DREW", Assert.IsType<ErrorResponse>(again).Code);
	}

	[Fact]
	public async Task Playing_before_drawing_is_refused_while_the_pile_has_cards()
	{
		var (state, ctx) = Game(hands: new[] { ("A", new[] { "go" }), ("B", System.Array.Empty<string>()) });
		state.Journey!.DrawPile.Add(Inst("distance-25", 9));
		JourneyRulebook.SyncCounts(state.Journey);

		var response = await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "go#0" }, ctx);

		Assert.Equal("DRAW_FIRST", Assert.IsType<ErrorResponse>(response).Code);
	}

	[Fact]
	public async Task Rolling_dice_is_refused_in_a_card_game()
	{
		// Regression: ProcessRoll returning null meant "use the shared property flow" — the
		// server rolled two real dice in a journey game (with the dice announcement and all).
		var (_, ctx) = Game(hands: new[] { ("A", new[] { "go" }), ("B", new[] { "go" }) });

		var response = await new RollDiceHandler(new CorroRulebook()).HandleAsync(
			new RollDiceCommand { PlayerId = "A" }, ctx);

		var error = Assert.IsType<ErrorResponse>(response);
		Assert.Equal("NO_DICE_IN_FAMILY", error.Code);
		Assert.Empty(TestFixtures.Announcer(ctx).Sent); // no dice line, no movement narration
	}

	// ── Play + turn ───────────────────────────────────────────────────────────

	[Fact]
	public async Task A_played_card_is_announced_with_its_identity_and_the_turn_passes()
	{
		var (state, ctx) = Game(hands: new[] { ("A", new[] { "go" }), ("B", new[] { "go" }) });
		state.Journey!.HasDrawn = true; // empty pile → no draw needed anyway

		var response = await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "go#0" }, ctx);

		var action = Assert.IsType<JourneyActionResponse>(response);
		Assert.True(action.TurnEnded);
		// Curing your LAST stopper is the moment that matters: "You are moving!" follows the card.
		Assert.Equal(new[] { "game.journey_played_remedy", "cards.go", "game.journey_now_rolling", "game.turn_of" }, Keys(ctx));
		Assert.Equal("B", state.CurrentTurn);
		Assert.False(state.Journey.HasDrawn); // reset for the next player's turn
		Assert.Empty(state.Journey.Seats[0].Hazards); // the green light cured the initial stop
	}

	[Fact]
	public async Task A_themed_playedKey_replaces_the_generic_pair_and_names_the_piece()
	{
		var (state, ctx) = Game(hands: new[] { ("A", new[] { "gas" }), ("B", new[] { "go" }) });
		state.Journey!.HasDrawn = true;

		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "gas#0" }, ctx);

		// ONE themed line instead of "plays a remedy:" + the card name — plus the rolling
		// celebration (it cured the last stopper) and the turn handover.
		Assert.Equal(new[] { "cards.gas_played", "game.journey_now_rolling", "game.turn_of" }, Keys(ctx));
		var themed = TestFixtures.Announcer(ctx).Sent.First(a => a.Key == "cards.gas_played");
		// The client resolves tokenId into the piece's localized name ({{token}}).
		Assert.Equal("disc", themed.Vars["tokenId"]);
		Assert.Equal("A", themed.Vars["player"]);
	}

	[Fact]
	public async Task A_themed_attack_speaks_to_three_audiences()
	{
		var (state, ctx) = Game(hands: new[]
		{
			("A", new[] { "limit" }), ("B", System.Array.Empty<string>()), ("C", System.Array.Empty<string>()),
		});
		state.Journey!.HasDrawn = true;

		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "limit#0", TargetId = "B" }, ctx);

		// One line each: the attacker's, the VICTIM's (their own flavored variant) and the
		// table's — never the whole-table base to someone with a dedicated line.
		var sent = TestFixtures.Announcer(ctx).Sent.Where(a => a.Key.StartsWith("cards.limit_played")).ToList();
		Assert.Contains(sent, a => a.Key == "cards.limit_played_self" && a.Audience == AnnouncementAudience.Player && a.PlayerId == "A");
		Assert.Contains(sent, a => a.Key == "cards.limit_played_victim" && a.Audience == AnnouncementAudience.Player && a.PlayerId == "B");
		Assert.Contains(sent, a => a.Key == "cards.limit_played" && a.Audience == AnnouncementAudience.Player && a.PlayerId == "C");
		Assert.Equal(3, sent.Count);
		Assert.All(sent, a => Assert.Equal("B", a.Vars["target"])); // the target's NAME travels
	}

	[Fact]
	public async Task An_illegal_play_returns_the_reason_key()
	{
		var (state, ctx) = Game(hands: new[] { ("A", new[] { "distance-25" }), ("B", new[] { "go" }) });
		state.Journey!.HasDrawn = true; // still stopped: distance is illegal

		var response = await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "distance-25#0" }, ctx);

		var error = Assert.IsType<ErrorResponse>(response);
		Assert.Equal("JOURNEY_ILLEGAL_PLAY", error.Code);
		Assert.Equal("game.journey_stopped", error.Message);
	}

	// ── Coup fourré ───────────────────────────────────────────────────────────

	/// <summary>A attacks B, who holds the shield. C, when there is one, draws after A.</summary>
	private static async Task<(GameState, GameContext)> AttackIntoShield(bool withThird, string held = "priority")
	{
		var hands = new List<(string, string[])> { ("A", new[] { "stop", "go" }), ("B", new[] { held, "go" }) };
		if (withThird) hands.Insert(1, ("C", new[] { "go" }));
		var (state, ctx) = Game(hands: hands.ToArray());
		state.Journey!.HasDrawn = true;
		state.Journey.DrawPile.AddRange(new[] { Inst("distance-25", 8), Inst("gas", 7) });
		state.Journey.Seats.Single(s => s.PlayerId == "B").Hazards.Clear(); // B is rolling (attackable)
		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "stop#0", TargetId = "B" }, ctx);
		return (state, ctx);
	}

	private static Task<ServerResponse> Coup(GameContext ctx, string player = "B", string card = "priority#0")
		=> new JourneyCoupHandler().HandleAsync(new JourneyCoupCommand { PlayerId = player, InstanceId = card }, ctx);

	private static Task<ServerResponse> Release(GameContext ctx)
		=> new JourneyReleaseTurnHandler().HandleAsync(new JourneyReleaseTurnCommand { PlayerId = "A" }, ctx);

	[Theory]
	[InlineData("priority")]
	[InlineData("go")]
	public async Task The_turn_waits_when_somebody_else_draws_next_and_nobody_is_told_why(string held)
	{
		var (state, ctx) = await AttackIntoShield(withThird: true, held);

		Assert.Equal("A", state.CurrentTurn);
		Assert.NotNull(state.Journey!.OpenAttack!.HeldSince);
		Assert.DoesNotContain(TestFixtures.Announcer(ctx).Sent, a => a.Key.Contains("coup") || a.Key == "cards.priority");
		var gated = await new JourneyDiscardHandler().HandleAsync(
			new JourneyDiscardCommand { PlayerId = "A", InstanceId = "go#1" }, ctx);
		Assert.Equal("ATTACK_CAN_BE_ANSWERED", Assert.IsType<ErrorResponse>(gated).Code);

		// A timer that fires too early passes nothing.
		await Release(ctx);
		Assert.Equal("A", state.CurrentTurn);

		state.Journey.OpenAttack.HeldSince = DateTime.UtcNow.AddSeconds(-7);
		await Release(ctx);
		Assert.Equal("C", state.CurrentTurn);
		Assert.Contains("game.turn_of", Keys(ctx));
		Assert.Null(state.Journey.OpenAttack!.HeldSince);
	}

	[Fact]
	public async Task The_chance_lasts_until_the_next_player_draws()
	{
		var (state, ctx) = await AttackIntoShield(withThird: true);
		state.Journey!.OpenAttack!.HeldSince = DateTime.UtcNow.AddSeconds(-7);
		await Release(ctx);
		await new JourneyDrawHandler().HandleAsync(new JourneyDrawCommand { PlayerId = "C" }, ctx);

		Assert.Equal("JOURNEY_NO_COUP", Assert.IsType<ErrorResponse>(await Coup(ctx)).Code);
		Assert.Equal("C", state.CurrentTurn);
	}

	[Theory]
	[InlineData(false)] // while the turn is held
	[InlineData(true)] // after it has passed to somebody who has not drawn yet
	public async Task The_coup_works_out_of_turn_cancels_the_attack_and_takes_the_turn(bool released)
	{
		var (state, ctx) = await AttackIntoShield(withThird: true);
		if (released)
		{
			state.Journey!.OpenAttack!.HeldSince = DateTime.UtcNow.AddSeconds(-7);
			await Release(ctx);
		}

		Assert.IsType<JourneyActionResponse>(await Coup(ctx));

		var seat = state.Journey!.Seats.Single(s => s.PlayerId == "B");
		Assert.Null(state.Journey.OpenAttack);
		Assert.Empty(seat.Hazards);
		Assert.Equal(new[] { "priority" }, seat.Immunities);
		Assert.Equal("B", state.CurrentTurn); // the classic reward: the turn is theirs
		Assert.False(state.Journey.HasDrawn);
		Assert.Contains("game.journey_coup", Keys(ctx));
		// The card that replaces the immunity is named to its player alone, and called what it is.
		var refill = TestFixtures.Announcer(ctx).Sent.Single(a => a.Key == "game.journey_coup_refill");
		Assert.Equal((AnnouncementAudience.Player, "B"), (refill.Audience, refill.PlayerId));
		Assert.Equal("cards.gas", refill.Vars["card"]);
		// The timer that was about to fire finds nothing to pass.
		await Release(ctx);
		Assert.Equal("B", state.CurrentTurn);
	}

	[Fact]
	public async Task When_the_victim_is_next_the_turn_passes_at_once_and_the_coup_needs_no_hurry()
	{
		var (state, ctx) = await AttackIntoShield(withThird: false);

		Assert.Equal("B", state.CurrentTurn);
		Assert.Null(state.Journey!.OpenAttack!.HeldSince);

		await Coup(ctx);
		Assert.Equal(1, state.Journey.Seats[1].CoupFourres);
		Assert.Equal("B", state.CurrentTurn);
	}

	[Fact]
	public async Task The_last_card_of_the_pile_replaces_the_immunity_without_asking_for_another_draw()
	{
		var (state, ctx) = await AttackIntoShield(withThird: false);
		state.Journey!.DrawPile.RemoveAt(0);

		await Coup(ctx);

		Assert.Contains(TestFixtures.Announcer(ctx).Sent, a => a.Key == "game.journey_coup_refill_last");
		Assert.DoesNotContain(TestFixtures.Announcer(ctx).Sent, a => a.Key == "game.journey_coup_refill");
	}

	[Fact]
	public async Task A_coup_with_the_very_last_card_ends_the_hand()
	{
		var (state, ctx) = Game(hands: new[] { ("A", new[] { "stop" }), ("B", new[] { "priority" }) });
		state.Journey!.Seats[1].Hazards.Clear();
		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "stop#0", TargetId = "B" }, ctx);

		await Coup(ctx);

		Assert.Equal(2, state.Journey!.Round);
	}

	[Theory]
	[InlineData(false)]
	[InlineData(true)]
	public async Task A_partner_gets_the_same_wait_when_another_member_draws_next(bool partnerHasCards)
	{
		var (state, ctx) = Game(hands: new[] { ("A", new[] { "stop", "go" }), ("B", new[] { "go" }) });
		state.Journey!.Seats[1].Hazards.Clear();
		state.Journey.Seats[1].Members.Add(new JourneyMemberState { PlayerId = "D" });
		if (partnerHasCards) state.Journey.Seats[1].Members[1].Hand.Add(Inst("priority"));
		state.Players.Add(TestFixtures.NewPlayer("D"));
		state.Journey.HasDrawn = true;
		state.Journey.DrawPile.Add(Inst("gas", 7));

		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "stop#0", TargetId = "B" }, ctx);

		Assert.Equal(partnerHasCards ? "A" : "B", state.CurrentTurn);
	}

	// ── An immunity in your own turn ──────────────────────────────────────────

	[Theory]
	[InlineData(false)]
	[InlineData(true)]
	public async Task An_immunity_gives_another_turn_only_with_the_house_rule(bool extraTurn)
	{
		var (state, ctx) = Game(new JourneyRulesConfig { ExtraTurnOnImmunity = extraTurn },
			("A", new[] { "priority", "go" }), ("B", new[] { "go" }));
		state.Journey!.HasDrawn = true;
		state.Journey.DrawPile.Add(Inst("gas", 7));

		await new JourneyPlayHandler().HandleAsync(new JourneyPlayCommand { PlayerId = "A", InstanceId = "priority#0" }, ctx);

		Assert.Equal(extraTurn ? "A" : "B", state.CurrentTurn);
		Assert.False(state.Journey.HasDrawn); // another turn starts from its draw
		Assert.Equal(extraTurn, Keys(ctx).Contains("game.journey_extra_turn"));
	}

	[Fact]
	public async Task There_is_no_extra_turn_with_nothing_left_to_draw_or_play()
	{
		var (state, ctx) = Game(new JourneyRulesConfig { ExtraTurnOnImmunity = true },
			("A", new[] { "priority" }), ("B", new[] { "go" }));

		await new JourneyPlayHandler().HandleAsync(new JourneyPlayCommand { PlayerId = "A", InstanceId = "priority#0" }, ctx);

		Assert.Equal("B", state.CurrentTurn);
	}

	// ── Hand end → scoring → redeal / match end ───────────────────────────────

	[Fact]
	public async Task Completing_the_goal_scores_the_hand_and_redeals_the_next_one()
	{
		var (state, ctx) = Game(
			rules: new JourneyRulesConfig { GoalKm = 25, TargetScore = 5000 },
			hands: new[] { ("A", new[] { "distance-25" }), ("B", new[] { "go" }) });
		var journey = state.Journey!;
		journey.HasDrawn = true;
		journey.Seats[0].Hazards.Clear(); // rolling: the 25 completes the 25 km goal

		var response = await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "distance-25#0" }, ctx);

		var action = Assert.IsType<JourneyActionResponse>(response);
		Assert.True(action.HandEnded);
		var keys = Keys(ctx);
		Assert.Contains("game.journey_hand_won", keys);
		Assert.Equal(2, keys.Count(k => k == "game.journey_hand_score"));
		Assert.Contains("game.journey_new_hand", keys);
		Assert.False(state.IsGameOver);
		// A fresh hand of the same match: new deal, scores carried, round advanced.
		Assert.Equal(2, state.Journey!.Round);
		Assert.NotSame(journey, state.Journey);
		Assert.True(state.Journey.Seats[0].Score > 0);
		Assert.All(state.Journey.Seats, s => Assert.Equal(6, s.Members[0].Hand.Count));
	}

	[Fact]
	public async Task Crossing_the_target_score_closes_the_match_with_placings()
	{
		var (state, ctx) = Game(
			rules: new JourneyRulesConfig { GoalKm = 25, TargetScore = 100 },
			hands: new[] { ("A", new[] { "distance-25" }), ("B", new[] { "go" }) });
		var journey = state.Journey!;
		journey.HasDrawn = true;
		journey.Seats[0].Hazards.Clear();

		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "distance-25#0" }, ctx);

		Assert.True(state.IsGameOver);
		Assert.Equal("A", state.WinnerId);
		Assert.Equal(1, state.Players.First(p => p.Id == "A").FinishPlace);
		Assert.Equal(2, state.Players.First(p => p.Id == "B").FinishPlace);
		Assert.Contains("game.game_over", Keys(ctx));

		// One row per seat with its match score. Individual play seats one player each, so no row
		// claims to be a team.
		var standings = new JourneyFamily().FinalStandings(state);
		StandingsSanity.AssertSane(state, standings);
		Assert.Equal(new[] { "A", "B" }, standings!.Sides.Select(side => side.MemberIds.Single()));
		Assert.Equal(journey.Seats.Select(seat => seat.Score), standings.Sides.Select(side => side.Value));
		Assert.All(standings.Sides, side => Assert.Null(side.TeamIndex));
	}

	[Fact]
	public async Task A_team_match_ends_with_one_row_per_TEAM_naming_both_partners()
	{
		// Teams [A,C] and [B,D], the same seating as the attack test above. Four players who
		// played as two sides read as two rows: four separate lines would never say who drove
		// with whom, and would print the same seat score twice.
		var journey = new JourneyState();
		journey.Seats.Add(new JourneySeatState
		{
			PlayerId = "A",
			Members = new() { new() { PlayerId = "A" }, new() { PlayerId = "C" } },
		});
		journey.Seats.Add(new JourneySeatState
		{
			PlayerId = "B",
			Members = new() { new() { PlayerId = "B" }, new() { PlayerId = "D" } },
		});
		journey.Seats[0].Members[0].Hand.Add(Inst("distance-25"));
		journey.Seats[1].Members[0].Hand.Add(Inst("go"));
		journey.HasDrawn = true;
		JourneyRulebook.SyncCounts(journey);

		var state = TestFixtures.NewState(new List<Player>
		{
			TestFixtures.NewPlayer("A"), TestFixtures.NewPlayer("B"),
			TestFixtures.NewPlayer("C"), TestFixtures.NewPlayer("D"),
		});
		state.GameType = "journey";
		state.Journey = journey;
		state.JourneyDeck = Deck();
		var ctx = NewJourneyContext(state, new JourneyRulesConfig { GoalKm = 25, TargetScore = 100 });

		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "distance-25#0" }, ctx);

		Assert.True(state.IsGameOver);

		var standings = new JourneyFamily().FinalStandings(state);
		StandingsSanity.AssertSane(state, standings);
		Assert.Equal(2, standings!.Sides.Count);
		Assert.Equal(new[] { "A", "C" }, standings.Sides[0].MemberIds);
		Assert.Equal(new[] { "B", "D" }, standings.Sides[1].MemberIds);
		// A seat of two IS a team here, and the row is named from the same palette the game
		// already speaks with ("__team:red" in the attack lines above).
		Assert.Equal(0, standings.Sides[0].TeamIndex);
		Assert.Equal(1, standings.Sides[1].TeamIndex);
		Assert.Equal(journey.Seats[0].Score, standings.Sides[0].Value);
	}

	[Fact]
	public async Task A_single_hand_game_ends_the_match_with_the_hand()
	{
		var (state, ctx) = Game(
			rules: new JourneyRulesConfig { GoalKm = 25, TargetScore = 0 },
			hands: new[] { ("A", new[] { "distance-25" }), ("B", new[] { "go" }) });
		state.Journey!.HasDrawn = true;
		state.Journey.Seats[0].Hazards.Clear();

		await new JourneyPlayHandler().HandleAsync(
			new JourneyPlayCommand { PlayerId = "A", InstanceId = "distance-25#0" }, ctx);

		Assert.True(state.IsGameOver);
		Assert.Equal("A", state.WinnerId);
	}

	[Fact]
	public async Task A_cardless_player_is_skipped_aloud_instead_of_deadlocking_the_table()
	{
		// Pile dry, B already played out their hand: B can neither draw, play nor discard —
		// their turn used to freeze the game (the hand only ends when EVERY hand is empty).
		var (state, ctx) = Game(hands: new[]
		{
			("A", new[] { "go", "go" }), ("B", System.Array.Empty<string>()), ("C", new[] { "go" }),
		});
		state.Journey!.HasDrawn = true;

		await new JourneyDiscardHandler().HandleAsync(
			new JourneyDiscardCommand { PlayerId = "A", InstanceId = "go#0" }, ctx);

		// B is skipped: the table hears it, B hears the first-person line, C gets the turn.
		var announcer = TestFixtures.Announcer(ctx);
		Assert.True(announcer.Has(AnnouncementAudience.AllExcept, "B", "game.journey_no_cards_skip"));
		Assert.True(announcer.Has(AnnouncementAudience.Player, "B", "game.journey_no_cards_skip_self"));
		Assert.Equal("C", state.CurrentTurn);
	}

	[Fact]
	public async Task Discarding_the_last_card_of_an_exhausted_hand_ends_it_too()
	{
		var (state, ctx) = Game(
			rules: new JourneyRulesConfig { TargetScore = 0 },
			hands: new[] { ("A", new[] { "go" }), ("B", System.Array.Empty<string>()) });
		// Empty pile: no draw required; discarding A's only card empties the table.

		var response = await new JourneyDiscardHandler().HandleAsync(
			new JourneyDiscardCommand { PlayerId = "A", InstanceId = "go#0" }, ctx);

		var action = Assert.IsType<JourneyActionResponse>(response);
		Assert.True(action.HandEnded);
		Assert.Contains("game.journey_hand_exhausted", Keys(ctx));
		Assert.True(state.IsGameOver); // single-hand game: exhausted hand closes the match
	}

	// ── Leaving the match ─────────────────────────────────────────────────────

	private static Task Leave(GameState state, GameContext context, string id)
		=> new CorroRulebook().DeclareBankruptcyAsync(state.Players.First(p => p.Id == id), context);

	[Fact]
	public async Task A_player_who_left_is_dealt_nothing_in_the_next_hand_and_cannot_win()
	{
		var (state, context) = Game(null, ("a", new[] { "distance-25" }), ("b", new[] { "go" }), ("c", new[] { "go" }));
		state.CurrentTurn = "a";
		state.Journey!.Seats[1].Score = 4900;
		state.Journey.DrawPile.Add(Inst("stop", 9));
		await Leave(state, context, "b");
		state.Journey.DrawPile.Clear();
		state.Journey.Seats[2].Members[0].Hand.Clear();
		state.Journey.HasDrawn = true;

		await JourneyTurnFlow.DiscardAsync(
			new JourneyDiscardCommand { PlayerId = "a", InstanceId = "distance-25#0" },
			state.Players[0], context, new ScriptedRandomSource());

		Assert.Equal(2, state.Journey!.Round);
		var gone = state.Journey.Seats.First(s => s.PlayerId == "b");
		Assert.True(gone.Retired);
		Assert.Empty(gone.Members[0].Hand);
		Assert.Equal(4900, gone.Score);
		Assert.NotEmpty(state.Journey.Seats.First(s => s.PlayerId == "a").Members[0].Hand);
	}

	[Fact]
	public async Task The_winner_of_the_match_is_somebody_who_stayed()
	{
		var (state, context) = Game(new JourneyRulesConfig { TargetScore = 100 },
			("a", new[] { "distance-25" }), ("b", new[] { "go" }), ("c", new[] { "go" }));
		state.CurrentTurn = "a";
		state.Journey!.Seats[0].Score = 200;
		state.Journey.Seats[1].Score = 900;
		state.Journey.DrawPile.Add(Inst("stop", 9));
		await Leave(state, context, "b");
		state.Journey.DrawPile.Clear();
		state.Journey.Seats[2].Members[0].Hand.Clear();
		state.Journey.HasDrawn = true;

		await JourneyTurnFlow.DiscardAsync(
			new JourneyDiscardCommand { PlayerId = "a", InstanceId = "distance-25#0" },
			state.Players[0], context, new ScriptedRandomSource());

		Assert.True(state.IsGameOver);
		Assert.Equal("a", state.WinnerId);
		Assert.Equal(3, state.Players[1].FinishPlace); // the place they left with
	}

	[Fact]
	public async Task The_turn_of_somebody_who_left_skips_players_with_no_cards()
	{
		var (state, context) = Game(null, ("a", new[] { "go" }), ("b", System.Array.Empty<string>()), ("c", new[] { "go" }));
		state.CurrentTurn = "a";

		await Leave(state, context, "a");

		Assert.Equal("c", state.CurrentTurn);
	}

	[Fact]
	public async Task The_hand_ends_when_the_only_player_with_cards_leaves()
	{
		var (state, context) = Game(null,
			("a", new[] { "go" }), ("b", System.Array.Empty<string>()), ("c", System.Array.Empty<string>()));
		state.CurrentTurn = "a";

		await Leave(state, context, "a");

		Assert.Equal(2, state.Journey!.Round);
		Assert.NotEqual("a", state.CurrentTurn);
	}

	[Theory]
	[InlineData("a")] // the attacker
	[InlineData("b")] // the victim
	public async Task Leaving_while_the_turn_is_held_passes_it(string leaver)
	{
		var (state, context) = Game(null,
			("a", new[] { "stop", "go" }), ("b", new[] { "priority", "go" }), ("c", new[] { "go" }));
		state.CurrentTurn = "a";
		state.Journey!.DrawPile.Add(Inst("stop", 9));
		state.Journey.HasDrawn = true;
		state.Journey.OpenAttack = new OpenJourneyAttack
		{
			AttackerId = "a", VictimId = "b", HazardKind = "stop", HeldSince = DateTime.UtcNow,
		};

		await Leave(state, context, leaver);

		// Without its attacker the attack can still be answered; without its victim it cannot.
		Assert.Equal(leaver == "a", state.Journey.OpenAttack != null);
		Assert.Null(state.Journey.OpenAttack?.HeldSince);
		Assert.False(state.Journey.HasDrawn);
		// The attack already spent the attacker's turn, whoever goes.
		Assert.Equal(leaver == "a" ? "b" : "c", state.CurrentTurn);
	}

	[Fact]
	public async Task A_third_player_leaving_leaves_the_attack_open()
	{
		var (state, context) = Game(null,
			("a", new[] { "go" }), ("b", new[] { "priority" }), ("c", new[] { "go" }));
		state.CurrentTurn = "a";
		state.Journey!.OpenAttack = new OpenJourneyAttack
		{
			AttackerId = "a", VictimId = "b", HazardKind = "stop", HeldSince = DateTime.UtcNow,
		};

		await Leave(state, context, "c");

		Assert.NotNull(state.Journey.OpenAttack);
		Assert.Equal("a", state.CurrentTurn);
	}
}
