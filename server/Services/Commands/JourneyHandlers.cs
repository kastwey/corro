using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;

namespace CorroServer.Services.Commands;

/// <summary>
/// Turn flow of the journey family, on top of the pure <see cref="JourneyRulebook"/>:
/// draw → play or discard, the coup fourré out of turn, the hand-end scoring + redeal, and the
/// match end. The SERVER owns the voice, with one secrecy rule: a PUBLIC card identity
/// (played/discarded) is announced as its own NameKey line right after the action sentence —
/// the two-line pattern of the property deck — while the PRIVATE draw identity goes ToPlayer
/// only, in a separate dispatch, so it never rides shared announcement vars.
/// </summary>
public static class JourneyTurnFlow
{
	public static async Task<ServerResponse> DrawAsync(Player player, GameContext context)
	{
		if (Gate(context, out var journey) is { } gateError)
		{
			return gateError;
		}

		if (journey.HasDrawn)
		{
			return new ErrorResponse { Message = "You already drew this turn", Code = "ALREADY_DREW" };
		}

		var result = JourneyRulebook.Draw(journey, player.Id);
		if (!result.Ok)
		{
			return new ErrorResponse { Message = result.ReasonKey ?? "empty", Code = "DECK_EMPTY" };
		}

		// Everyone hears THAT you drew; only you hear WHAT (two dispatches, never shared vars).
		// actorId makes the drawer's private batch flush before the hand repaint, rather than
		// letting the newly-added list row reach the screen reader before the draw announcement.
		await context.Announcer.ToAllExcept(player.Id, "game.journey_drew",
			VisualNarrativeVars.Add(new() { ["player"] = player.Name, ["actorId"] = player.Id },
				"card-draw", targetPlayerId: player.Id));
		await WhisperDrawnAsync(player, result.Card!, context);
		return new JourneyActionResponse { Action = "draw" };
	}

	/// <summary>Name a drawn card to its drawer alone.</summary>
	private static async Task WhisperDrawnAsync(Player player, JourneyCardInstance card, GameContext context)
	{
		var drawn = context.Family<JourneyRuntime>().Catalog.GetValueOrDefault(card.CardId);
		await context.Announcer.ToPlayer(player.Id, "game.journey_drew_self",
			VisualNarrativeVars.Add(new() { ["actorId"] = player.Id }, "card-draw",
				targetPlayerId: player.Id, cardId: card.CardId, cardType: drawn?.Type));
		if (drawn != null)
		{
			await context.Announcer.ToPlayer(player.Id, drawn.NameKey,
				VisualNarrativeVars.Add(new(), "detail"));
		}
	}

	public static async Task<ServerResponse> PlayAsync(JourneyPlayCommand command, Player player, GameContext context, IRandomSource random)
	{
		if (Gate(context, out var journey) is { } gateError)
		{
			return gateError;
		}

		if (MustDrawFirst(journey) is { } drawError)
		{
			return drawError;
		}

		var runtime = context.Family<JourneyRuntime>();
		var seat = JourneyRulebook.SeatOf(journey, player.Id);
		// Captured BEFORE the play so "you just got rolling" can be celebrated after it.
		var wasStopped = JourneyRulebook.IsStopped(seat, runtime.Catalog);

		var result = JourneyRulebook.Play(journey, player.Id, command.InstanceId, command.TargetId,
			runtime.Rules, runtime.Catalog);
		if (!result.Ok)
		{
			return new ErrorResponse { Message = result.ReasonKey ?? "illegal", Code = "JOURNEY_ILLEGAL_PLAY" };
		}

		var card = result.Card!;
		// The attack's victim is a SEAT: a lone player by name, a team by its colour word.
		var victimSeat = command.TargetId is { } tid ? JourneyRulebook.SeatOf(journey, tid) : null;
		var targetName = victimSeat != null ? SeatName(context, journey, victimSeat) : null;
		// Journey already animates the exact row to the centre and flashes/shakes attack targets
		// from authoritative state. Metadata supplies the persistent card face and sentence only;
		// it must not launch a second overlapping flight.
		const string visualKind = "card-existing-effect";
		var playVars = VisualNarrativeVars.Add(new Dictionary<string, object>
		{
			["player"] = player.Name,
			["actorId"] = player.Id,
			["tokenId"] = player.Token ?? string.Empty,
		}, visualKind, player.Id, victimSeat?.PlayerId, card.Id, card.Type,
			tone: card.Type == "attack" ? "loss" : "neutral");
		if (card.Type == "distance")
		{
			playVars["km"] = card.Value;
			playVars["total"] = seat.Km;
		}
		if (targetName != null)
		{
			playVars["target"] = targetName;
		}

		if (!string.IsNullOrEmpty(card.PlayedKey))
		{
			// The package themes this card's play in ONE line ("{{player}} llena el tanque de
			// su {{token}}"), replacing the generic sentence + card-name pair. The client
			// resolves tokenId into the piece's localized name as {{token}}.
			if (card.Type == "attack" && victimSeat != null)
			{
				// An attack has THREE audiences, one line each: the attacker ("You attack..."),
				// the VICTIM SEAT — every member of it, in team play, addressed in the
				// PLURAL ("{{player}} attacks your team...") — and the table. The client falls back
				// _victim_team → _victim → base when a package skips a variant.
				var victimIds = victimSeat.Members.Select(m => m.PlayerId).ToHashSet();
				var victimSuffix = victimSeat.Members.Count > 1 ? "_victim_team" : "_victim";
				await context.Announcer.ToPlayer(player.Id, card.PlayedKey + "_self", playVars);
				foreach (var victim in victimIds)
				{
					await context.Announcer.ToPlayer(victim, card.PlayedKey + victimSuffix, playVars);
				}

				foreach (var other in context.GameState.Players.Where(p => p.Id != player.Id && !victimIds.Contains(p.Id)))
				{
					await context.Announcer.ToPlayer(other.Id, card.PlayedKey, playVars);
				}
			}
			else
			{
				await context.Announce(card.PlayedKey, playVars);
			}
		}
		else
		{
			switch (card.Type)
			{
				case "distance":
					await context.Announce("game.journey_played_distance", playVars);
					break;

				case "attack":
					await context.Announce("game.journey_attacked", playVars);
					await context.Announce(card.NameKey,
						VisualNarrativeVars.Add(new() { ["actorId"] = player.Id }, "detail"));
					break;

				case "remedy":
					await context.Announce("game.journey_played_remedy", playVars);
					await context.Announce(card.NameKey,
						VisualNarrativeVars.Add(new() { ["actorId"] = player.Id }, "detail"));
					break;

				case "immunity":
					await context.Announce("game.journey_played_immunity", playVars);
					await context.Announce(card.NameKey,
						VisualNarrativeVars.Add(new() { ["actorId"] = player.Id }, "detail"));
					break;
			}
		}

		// The moment that matters at the table: a remedy/immunity that clears your LAST
		// stopper puts you back on the road — say so ("Rolling!"), not just the card.
		if (wasStopped && !JourneyRulebook.IsStopped(seat, runtime.Catalog))
		{
			await context.Announce("game.journey_now_rolling", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
			}, "detail", targetPlayerId: player.Id, tone: "gain"));
		}

		if (result.HandComplete || JourneyRulebook.HandOver(journey, runtime.Rules))
		{
			await EndHandAsync(context, result.HandComplete ? player : null, random);
			return new JourneyActionResponse { Action = "play", HandEnded = true, TurnEnded = true };
		}
		if (MustHoldTurn(context))
		{
			journey.OpenAttack!.HeldSince = DateTime.UtcNow;
			return new JourneyActionResponse { Action = "play", TurnEnded = false };
		}
		if (card.Type == "immunity" && runtime.Rules.ExtraTurnOnImmunity && CanAct(journey, player.Id))
		{
			journey.HasDrawn = false;
			await context.Announce("game.journey_extra_turn", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
			}, "detail", targetPlayerId: player.Id, tone: "gain"));
			return new JourneyActionResponse { Action = "play", TurnEnded = false };
		}
		await EndJourneyTurnAsync(context);
		return new JourneyActionResponse { Action = "play", TurnEnded = true };
	}

	public static async Task<ServerResponse> DiscardAsync(JourneyDiscardCommand command, Player player, GameContext context, IRandomSource random)
	{
		if (Gate(context, out var journey) is { } gateError)
		{
			return gateError;
		}

		if (MustDrawFirst(journey) is { } drawError)
		{
			return drawError;
		}

		var runtime = context.Family<JourneyRuntime>();
		var result = JourneyRulebook.Discard(journey, player.Id, command.InstanceId, runtime.Catalog);
		if (!result.Ok)
		{
			return new ErrorResponse { Message = result.ReasonKey ?? "illegal", Code = "JOURNEY_ILLEGAL_PLAY" };
		}

		// The discard pile is face-up: the identity is public, same two-line pattern.
		var discarded = result.Card;
		await context.Announce("game.journey_discarded", VisualNarrativeVars.Add(new()
		{
			["player"] = player.Name,
			["actorId"] = player.Id,
		}, "card-existing-effect", player.Id, cardId: discarded?.Id, cardType: discarded?.Type));
		if (result.Card is { } card)
		{
			await context.Announce(card.NameKey,
				VisualNarrativeVars.Add(new() { ["actorId"] = player.Id }, "detail"));
		}

		// Discarding the last card with an exhausted pile can end the hand.
		if (JourneyRulebook.HandOver(journey, runtime.Rules))
		{
			await EndHandAsync(context, completer: null, random);
			return new JourneyActionResponse { Action = "discard", HandEnded = true, TurnEnded = true };
		}
		await EndJourneyTurnAsync(context);
		return new JourneyActionResponse { Action = "discard", TurnEnded = true };
	}

	public static async Task<ServerResponse> CoupAsync(JourneyCoupCommand command, Player player, GameContext context)
	{
		var journey = context.GameState.Journey;
		if (journey == null)
		{
			return new ErrorResponse { Message = "Not a journey game", Code = "WRONG_FAMILY" };
		}

		var attackerId = journey.OpenAttack?.AttackerId; // captured before the rulebook clears it
		var runtime = context.Family<JourneyRuntime>();
		var result = JourneyRulebook.Coup(journey, player.Id, command.InstanceId, runtime.Catalog);
		if (!result.Ok)
		{
			return new ErrorResponse { Message = result.ReasonKey ?? "no coup", Code = "JOURNEY_NO_COUP" };
		}

		await context.Announce("game.journey_coup", VisualNarrativeVars.Add(new()
		{
			["player"] = player.Name,
			["attacker"] = context.GameState.Players.FirstOrDefault(p => p.Id == attackerId)?.Name ?? string.Empty,
			["actorId"] = player.Id,
		}, "milestone", player.Id, attackerId, tone: "gain"));
		await context.Announce(result.Card!.NameKey,
			VisualNarrativeVars.Add(new() { ["actorId"] = player.Id }, "detail"));

		// Two cards arrive one after the other, this one and the turn's own draw, so the line says
		// which one this is. Its name is the player's alone, like any other draw.
		if (result.Replacement is { } replacement)
		{
			var drawn = runtime.Catalog.GetValueOrDefault(replacement.CardId);
			await context.Announcer.ToPlayer(player.Id,
				journey.DrawPile.Count > 0 ? "game.journey_coup_refill" : "game.journey_coup_refill_last",
				VisualNarrativeVars.Add(new()
				{
					["card"] = drawn?.NameKey ?? replacement.CardId,
					["actorId"] = player.Id,
				}, "card-draw", targetPlayerId: player.Id, cardId: replacement.CardId, cardType: drawn?.Type));
		}

		// The coup may have played the last card of the hand, with a dry pile.
		if (JourneyRulebook.HandOver(journey, runtime.Rules))
		{
			await EndHandAsync(context, completer: null, context.Random);
			return new JourneyActionResponse { Action = "coup", HandEnded = true, TurnEnded = true };
		}

		// The classic reward: the turn passes to the coup's author, whose turn starts from its draw.
		journey.HasDrawn = false;
		context.GameState.CurrentTurn = player.Id;
		await SkipCardlessPlayersAsync(context);
		if (context.Helper.GetCurrentPlayer() is { } current)
		{
			await context.Announce("game.turn_of", new() { ["player"] = current.Name, ["actorId"] = current.Id });
		}

		return new JourneyActionResponse { Action = "coup", TurnEnded = true };
	}

	// ── Shared pieces ─────────────────────────────────────────────────────────

	/// <summary>Family + wait gate: the attacker has already played while the turn is held.</summary>
	private static ErrorResponse? Gate(GameContext context, out JourneyState journey)
	{
		journey = context.GameState.Journey!;
		if (context.GameState.Journey == null)
		{
			return new ErrorResponse { Message = "Not a journey game", Code = "WRONG_FAMILY" };
		}

		if (journey.OpenAttack?.HeldSince != null)
		{
			return new ErrorResponse { Message = "The attack can still be answered", Code = "ATTACK_CAN_BE_ANSWERED" };
		}

		return null;
	}

	/// <summary>The classic turn shape: with cards still in the pile you draw BEFORE acting.</summary>
	private static ErrorResponse? MustDrawFirst(JourneyState journey)
		=> !journey.HasDrawn && journey.DrawPile.Count > 0
			? new ErrorResponse { Message = "Draw a card first", Code = "DRAW_FIRST" }
			: null;

	/// <summary>A seat's spoken identity: the lone player's name, or — shared seat — the TEAM
	/// word, sent as the `__team:&lt;colorId&gt;` convention so each client localizes it into
	/// its own language ("Red team"); see the announcer's resolveTeamVars.</summary>
	private static string SeatName(GameContext context, JourneyState journey, JourneySeatState seat)
		=> seat.Members.Count > 1
			? $"__team:{EnginePalette.NameFor(journey.Seats.IndexOf(seat))}"
			: context.GameState.Players.FirstOrDefault(p => p.Id == seat.PlayerId)?.Name ?? seat.PlayerId;

	/// <summary>
	/// Go on after <paramref name="leaver"/> left (their cards are already on the discards): close
	/// the attack nobody can answer any more, end a hand that nobody can play any more, and pass the
	/// turn when it was theirs or when that attack was all that held it.
	/// </summary>
	public static async Task ContinueWithoutAsync(Player leaver, GameContext context)
	{
		var journey = context.GameState.Journey!;
		var turnIsOver = context.GameState.CurrentTurn == leaver.Id;
		if (journey.OpenAttack is { } attack)
		{
			var held = attack.HeldSince != null;
			if (!Answerers(context, attack).Any())
			{
				journey.OpenAttack = null; // the hazard stays where it fell
				turnIsOver |= held;
			}
			else if (held && !turnIsOver)
			{
				return; // it can still be answered, and the timer passes the turn
			}
		}

		if (journey.DrawPile.Count == 0 && journey.Seats.SelectMany(s => s.Members).All(m => m.Hand.Count == 0))
		{
			await EndHandAsync(context, completer: null, context.Random);
		}
		else if (turnIsOver)
		{
			await EndJourneyTurnAsync(context);
		}
	}

	/// <summary>Who could answer the attack, as far as the table knows: everybody in the attacked
	/// seat who is still playing and has cards, whatever those cards are.</summary>
	private static IEnumerable<string> Answerers(GameContext context, OpenJourneyAttack attack)
		=> JourneyRulebook.SeatOf(context.GameState.Journey!, attack.VictimId).Members
			.Where(m => m.Hand.Count > 0 && context.GameState.Players.Any(p => p.Id == m.PlayerId && p.Status == PlayerStatus.Active))
			.Select(m => m.PlayerId);

	/// <summary>
	/// Whether the turn has to wait after the play just made. The chance to answer an attack ends
	/// with the next draw, so somebody quick would take it away before a screen reader has finished
	/// the sentence. There is no wait when the only one who could answer is also the next to draw.
	/// </summary>
	private static bool MustHoldTurn(GameContext context)
		=> context.GameState.Journey!.OpenAttack is { } attack
			&& Answerers(context, attack).Any(id => id != NextToAct(context));

	/// <summary>Who takes the turn after the current player, without passing it.</summary>
	private static string? NextToAct(GameContext context)
	{
		var players = context.GameState.Players;
		var current = players.FindIndex(p => p.Id == context.GameState.CurrentTurn);
		return Enumerable.Range(1, players.Count)
			.Select(step => players[(current + step) % players.Count])
			.FirstOrDefault(p => p.Status == PlayerStatus.Active && CanAct(context.GameState.Journey!, p.Id))?.Id;
	}

	/// <summary>Whether a turn of this player could do anything: a card to draw, or one to play.</summary>
	private static bool CanAct(JourneyState journey, string playerId)
		=> journey.DrawPile.Count > 0 || JourneyRulebook.MemberOf(journey, playerId).Hand.Count > 0;

	/// <summary>The wait for an answer is over: the turn passes. The attack can still be answered
	/// until whoever has the turn now draws. Fired by the window timer, and directly by tests.</summary>
	public static async Task<ServerResponse> ReleaseTurnAsync(GameContext context)
	{
		if (context.GameState.Journey?.OpenAttack is { HeldSince: { } since } attack
			&& ReactionWindowService.Expired(since, context.Family<JourneyRuntime>().Rules.CoupWindowMillis, DateTime.UtcNow))
		{
			attack.HeldSince = null;
			await EndJourneyTurnAsync(context);
		}
		return new JourneyActionResponse { Action = "release", TurnEnded = true };
	}

	private static async Task EndJourneyTurnAsync(GameContext context)
	{
		context.GameState.Journey!.HasDrawn = false;
		if (context.GameState.Journey.OpenAttack is { } attack)
		{
			attack.HeldSince = null;
		}
		context.Helper.NextTurn();
		await SkipCardlessPlayersAsync(context);
		var next = context.Helper.GetCurrentPlayer();
		if (next != null)
		{
			await context.Announce("game.turn_of", new() { ["player"] = next.Name, ["actorId"] = next.Id });
		}
	}

	/// <summary>
	/// With the pile dry, an empty-handed player can neither draw, play nor discard: their
	/// turn would DEADLOCK the table (the hand only ends when EVERY hand is empty). Skip
	/// them aloud until someone who can act holds the turn. Bounded: if everyone were
	/// cardless the hand-over check would have ended the hand before reaching here.
	/// </summary>
	private static async Task SkipCardlessPlayersAsync(GameContext context)
	{
		var journey = context.GameState.Journey!;
		if (journey.DrawPile.Count > 0)
		{
			return;
		}

		var guard = context.GameState.Players.Count;
		while (guard-- > 0)
		{
			var current = context.Helper.GetCurrentPlayer();
			if (current == null)
			{
				return;
			}

			if (CanAct(journey, current.Id))
			{
				return;
			}

			await context.Announce("game.journey_no_cards_skip", VisualNarrativeVars.Add(new()
			{
				["player"] = current.Name,
				["actorId"] = current.Id,
			}, "outcome", targetPlayerId: current.Id, tone: "loss"));
			context.Helper.NextTurn();
		}
	}

	/// <summary>
	/// Score the finished hand (spoken per seat, best first), then either close the match
	/// (placings by score, end screen) or redeal the next hand of the same match.
	/// </summary>
	private static async Task EndHandAsync(GameContext context, Player? completer, IRandomSource random)
	{
		var runtime = context.Family<JourneyRuntime>();
		var journey = context.GameState.Journey!;

		if (completer != null)
		{
			// The SEAT completed the trip (the completer's team, when shared).
			var completerSeat = JourneyRulebook.SeatOf(journey, completer.Id);
			await context.Announce("game.journey_hand_won", VisualNarrativeVars.Add(new()
			{
				["player"] = SeatName(context, journey, completerSeat),
				["goal"] = runtime.Rules.GoalKm,
				["actorId"] = completer.Id,
			}, "milestone", targetPlayerId: completer.Id, tone: "gain"));
		}
		else
		{
			await context.Announce("game.journey_hand_exhausted",
				VisualNarrativeVars.Add(new(), "milestone"));
		}

		var scores = JourneyRulebook.ScoreHand(journey, runtime.Catalog, runtime.Rules);
		foreach (var score in scores.OrderByDescending(s => s.Total))
		{
			var seat = journey.Seats.First(s => s.PlayerId == score.PlayerId);
			await context.Announce("game.journey_hand_score", VisualNarrativeVars.Add(new()
			{
				["player"] = SeatName(context, journey, seat),
				["total"] = score.Total,
				["match"] = score.MatchScore,
				["actorId"] = score.PlayerId,
			}, "detail"));
		}

		if (JourneyRulebook.MatchOver(journey, runtime.Rules))
		{
			// Placings by match score (best first); the end screen reads FinishPlace/WinnerId
			// exactly like the race and track families. EVERY member of a seat shares its
			// place — partners win and lose together. A retired seat keeps the place it left with.
			var ordered = journey.Seats.Where(s => !s.Retired).OrderByDescending(s => s.Score).ToList();
			foreach (var (seat, index) in ordered.Select((s, i) => (s, i)))
			{
				foreach (var member in seat.Members)
				{
					var p = context.GameState.Players.FirstOrDefault(pl => pl.Id == member.PlayerId);
					if (p != null) { p.FinishPlace = index + 1; p.Status = PlayerStatus.Finished; }
				}
			}

			var winningSeat = ordered.FirstOrDefault();
			context.GameState.WinnerId = winningSeat?.PlayerId;
			context.GameState.IsGameOver = true;
			if (winningSeat != null)
			{
				await context.Announce("game.game_over", new()
				{
					["winner"] = SeatName(context, journey, winningSeat),
					["actorId"] = winningSeat.PlayerId,
				});
			}

			return;
		}

		// Same match, next hand: fresh deal, scores carried; the rotation simply continues.
		var left = context.GameState.Players.Where(p => p.IsBankrupt).Select(p => p.Id).ToHashSet();
		context.GameState.Journey = JourneyRulebook.StartNextHand(journey, runtime.Deck, runtime.Rules, random, left);
		context.Helper.NextTurn();
		await RoundBreaks.BeginAsync(context, journey.Round,
			context.GameState.Journey.Seats.Where(seat => !seat.Retired).OrderByDescending(seat => seat.Score)
				.Select(seat => new RoundBreakRow
				{
					MemberIds = seat.Members.Select(member => member.PlayerId).ToList(),
					TeamIndex = seat.Members.Count > 1 ? journey.Seats.FindIndex(s => s.PlayerId == seat.PlayerId) : null,
					Points = scores.FirstOrDefault(score => score.PlayerId == seat.PlayerId)?.Total ?? 0,
					Total = seat.Score,
				}),
			completer is null ? [] : JourneyRulebook.SeatOf(journey, completer.Id).Members.Select(member => member.PlayerId).ToArray());
	}

	/// <summary>The hand just dealt starts, with the player the turn passed to.</summary>
	public static async Task OpenRoundAsync(GameContext context)
	{
		await context.Announce("game.journey_new_hand", VisualNarrativeVars.Add(
			new() { ["round"] = context.GameState.Journey!.Round }, "deck-shuffle"));
		if (context.Helper.GetCurrentPlayer() is { } next)
		{
			await context.Announce("game.turn_of", new() { ["player"] = next.Name, ["actorId"] = next.Id });
		}
	}
}

/// <summary>Journey: draw the top card (the start of your turn).</summary>
public class JourneyDrawHandler : PlayerCommandHandler<JourneyDrawCommand>
{
	protected override Task<ServerResponse> HandleAsync(JourneyDrawCommand command, Player player, GameContext context)
		=> JourneyTurnFlow.DrawAsync(player, context);
}

/// <summary>Journey: play a card (attacks carry the victim). Ending a hand redeals through
/// the context's randomness (identity shuffle in E2E).</summary>
public class JourneyPlayHandler : PlayerCommandHandler<JourneyPlayCommand>
{
	protected override Task<ServerResponse> HandleAsync(JourneyPlayCommand command, Player player, GameContext context)
		=> JourneyTurnFlow.PlayAsync(command, player, context, context.Random);
}

/// <summary>Journey: discard instead of playing (may exhaust the hand → redeal too).</summary>
public class JourneyDiscardHandler : PlayerCommandHandler<JourneyDiscardCommand>
{
	protected override Task<ServerResponse> HandleAsync(JourneyDiscardCommand command, Player player, GameContext context)
		=> JourneyTurnFlow.DiscardAsync(command, player, context, context.Random);
}

/// <summary>Journey: an attack answered with its immunity, in turn or out of it.</summary>
public class JourneyCoupHandler : PlayerCommandHandler<JourneyCoupCommand>
{
	protected override Task<ServerResponse> HandleAsync(JourneyCoupCommand command, Player player, GameContext context)
		=> JourneyTurnFlow.CoupAsync(command, player, context);
}

/// <summary>Journey: the turn held after an attack passes.</summary>
public class JourneyReleaseTurnHandler : ICommandHandler<JourneyReleaseTurnCommand>
{
	public Task<ServerResponse> HandleAsync(JourneyReleaseTurnCommand command, GameContext context)
		=> JourneyTurnFlow.ReleaseTurnAsync(context);
}
