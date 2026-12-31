using CorroServer.Models;
using CorroServer.Services.Corro.Families;
using CorroServer.Services.Rules;

namespace CorroServer.Services.Commands;

/// <summary>
/// Turn flow of the shedding family, on top of the pure <see cref="SheddingRulebook"/>:
/// play a matching card (wilds naming the colour), draw one and maybe play it, the
/// action effects, the automatic one-card-left shout (the SERVER speaks it — information
/// parity, never a reflex race), round scoring and the redeal. The server owns the
/// voice. Secrecy: a PLAYED card is public; a DRAWN card's identity goes ToPlayer only.
/// </summary>
public static class SheddingTurnFlow
{
	public static async Task<ServerResponse> PlayAsync(SheddingPlayCommand command, Player player,
		GameContext context, IRandomSource random)
	{
		if (Gate(context, out var shedding) is { } gateError)
		{
			return gateError;
		}

		var runtime = context.Family<SheddingRuntime>();
		var result = SheddingRulebook.Play(shedding, player.Id, command.InstanceId,
			command.ChosenColor, runtime.Rules, runtime.Catalog, command.ExtraInstanceIds);
		if (!result.Ok)
		{
			return new ErrorResponse { Message = result.ReasonKey ?? "illegal", Code = "SHEDDING_ILLEGAL_PLAY" };
		}

		// The last-card window closes the moment the next player acts: whoever was on the
		// hook is safe now (nobody caught them in time). A refused play is not acting.
		shedding.PendingLastCardCall = null;

		var card = result.Card!;
		// A doubles play (several identical cards at once) announces the count; a single
		// card keeps the classic line.
		if (result.Copies > 1)
		{
			await context.Announce("game.shedding_played_doubles", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
				["card"] = card.NameKey,
				["count"] = result.Copies,
			}, "card-play-discard", player.Id, cardId: card.Id, cardType: card.Type,
				count: result.Copies));
		}
		else
		{
			await context.Announce("game.shedding_played", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
				["card"] = card.NameKey,
			}, "card-play-discard", player.Id, cardId: card.Id, cardType: card.Type));
		}
		if (card.Type is "wild" or "wildDrawFour")
		{
			await context.Announce("game.shedding_color_chosen", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
				["color"] = $"colors.{result.ColorInForce}",
			}, "detail"));
		}
		if (result.Reversed)
		{
			await context.Announce("game.shedding_reversed", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
			}, "detail"));
		}

		// Deliberately NO one-card-left shout (design decision with Juanjo): hand counts
		// are ON-DEMAND information — S reads your own status, Shift+S every rival's
		// count and score — so noticing a short hand stays part of the game for
		// everyone, sighted or not.
		if (result.RoundWon)
		{
			var (roundEnded, gameEnded) = await EndRoundAsync(context, player, random);
			return new SheddingActionResponse
			{
				Action = "play",
				TurnEnded = true,
				RoundEnded = roundEnded,
				GameEnded = gameEnded,
			};
		}

		// Last-card rule: playing down to one card puts you on the hook — declare it (U) or be
		// caught until the next player acts. A BOT declares automatically (correct play, never
		// a free catch); a human must say it. Set before the effect branches so every exit
		// path carries the hook. (No auto-shout: WHO is exposed is on-demand — the watch key.)
		if (runtime.Rules.LastCardCall && SheddingRulebook.SeatOf(shedding, player.Id).Hand.Count == 1)
		{
			if (player.IsBot)
			{
				await AnnounceLastCardCalledAsync(context, player);
			}
			else
			{
				shedding.PendingLastCardCall = player.Id;
			}
		}

		// Stacking rule: the draw card piled onto the penalty instead of landing it. Hand
		// the growing total to the next player, who must stack again or draw it all.
		if (result.OpensPenaltyStack)
		{
			shedding.PendingPenalty = new SheddingPenalty
			{
				Amount = result.PenaltyDraws,
				LastType = card.Type,
			};
			var stackTarget = SheddingRulebook.NextVictim(shedding, player.Id);
			await context.Announce("game.shedding_stack", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
				["total"] = result.PenaltyDraws,
			}, "state-change", player.Id, stackTarget, count: result.PenaltyDraws, tone: "loss"));
			await AdvanceTurnAsync(context, shedding, player.Id, skipOne: false);
			return new SheddingActionResponse { Action = "play", TurnEnded = true };
		}

		// The victim suffers BEFORE the turn resolves: penalty draws (identities theirs
		// alone) and the lost turn are spoken in table order.
		if (result.PenaltyDraws > 0 || result.SkipsNext)
		{
			var victimId = SheddingRulebook.NextVictim(shedding, player.Id);
			var victim = context.GameState.Players.FirstOrDefault(p => p.Id == victimId);
			if (result.PenaltyDraws > 0 && victim != null)
			{
				var drawn = SheddingRulebook.DrawInto(
					shedding, SheddingRulebook.SeatOf(shedding, victimId), result.PenaltyDraws, random);
				await context.Announce("game.shedding_drew_penalty", VisualNarrativeVars.Add(new()
				{
					["player"] = victim.Name,
					["actorId"] = victimId,
					["count"] = drawn.Count,
				}, "card-draw", targetPlayerId: victimId, count: drawn.Count, tone: "loss"));
				await WhisperDrawnAsync(context, victimId, drawn, runtime);
			}
			if (result.SkipsNext && victim != null)
			{
				await context.Announce("game.shedding_skipped", VisualNarrativeVars.Add(new()
				{
					["player"] = victim.Name,
					["actorId"] = victimId,
				}, "detail", targetPlayerId: victimId, tone: "loss"));
			}
		}

		await AdvanceTurnAsync(context, shedding, player.Id, result.SkipsNext);
		return new SheddingActionResponse { Action = "play", TurnEnded = true };
	}

	public static async Task<ServerResponse> DrawAsync(Player player, GameContext context, IRandomSource random)
	{
		if (Gate(context, out var shedding) is { } gateError)
		{
			return gateError;
		}

		if (shedding.PendingDrawnPlay?.PlayerId == player.Id)
		{
			return new ErrorResponse { Message = "game.shedding_pending_decision", Code = "SHEDDING_ILLEGAL_PLAY" };
		}

		shedding.PendingLastCardCall = null; // This turn action closes any open declaration window.

		var runtime = context.Family<SheddingRuntime>();
		var seat = SheddingRulebook.SeatOf(shedding, player.Id);

		// Stacking rule: a penalty is on this player. Drawing means taking the WHOLE pile
		// (they chose not to stack) and losing the turn — no draw-and-play pause.
		if (shedding.PendingPenalty is { } pending)
		{
			var taken = SheddingRulebook.DrawInto(shedding, seat, pending.Amount, random);
			shedding.PendingPenalty = null;
			await context.Announce("game.shedding_drew_penalty", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
				["count"] = taken.Count,
			}, "card-draw", targetPlayerId: player.Id, count: taken.Count, tone: "loss"));
			await WhisperDrawnAsync(context, player.Id, taken, runtime);
			await AdvanceTurnAsync(context, shedding, player.Id, skipOne: false);
			return new SheddingActionResponse { Action = "draw", TurnEnded = true };
		}
		var drawn = SheddingRulebook.DrawInto(shedding, seat, 1, random);
		if (drawn.Count == 0)
		{
			// Nearly every card sits in hands: nothing to draw, the turn just passes.
			await context.Announce("game.shedding_deck_empty", VisualNarrativeVars.Add(new()
			{
				["player"] = player.Name,
				["actorId"] = player.Id,
			}, "outcome", targetPlayerId: player.Id, tone: "loss"));
			await AdvanceTurnAsync(context, shedding, player.Id, skipOne: false);
			return new SheddingActionResponse { Action = "draw", TurnEnded = true };
		}

		await context.Announcer.ToAllExcept(player.Id, "game.shedding_drew",
			VisualNarrativeVars.Add(new() { ["player"] = player.Name, ["actorId"] = player.Id },
				"card-draw", targetPlayerId: player.Id));

		var card = runtime.Catalog[drawn[0].CardId];
		var playable = runtime.Rules.DrawnCardPlayable
			&& SheddingRulebook.CanPlay(card, seat, shedding, runtime.Rules, runtime.Catalog).Ok;
		if (playable)
		{
			// The game pauses on the drawer's choice: play it (Enter) or keep it (Space).
			shedding.PendingDrawnPlay = new PendingDrawnPlay
			{
				PlayerId = player.Id,
				InstanceId = drawn[0].InstanceId,
			};
			await context.Announcer.ToPlayer(player.Id, "game.shedding_drew_playable",
				VisualNarrativeVars.Add(new() { ["card"] = card.NameKey, ["actorId"] = player.Id },
					"card-draw", targetPlayerId: player.Id, cardId: card.Id, cardType: card.Type));
			return new SheddingActionResponse { Action = "draw", TurnEnded = false };
		}

		await context.Announcer.ToPlayer(player.Id, "game.shedding_drew_unplayable",
			VisualNarrativeVars.Add(new() { ["card"] = card.NameKey, ["actorId"] = player.Id },
				"card-draw", targetPlayerId: player.Id, cardId: card.Id, cardType: card.Type));
		await AdvanceTurnAsync(context, shedding, player.Id, skipOne: false);
		return new SheddingActionResponse { Action = "draw", TurnEnded = true };
	}

	public static async Task<ServerResponse> KeepAsync(Player player, GameContext context)
	{
		if (Gate(context, out var shedding) is { } gateError)
		{
			return gateError;
		}

		if (shedding.PendingDrawnPlay?.PlayerId != player.Id)
		{
			return new ErrorResponse { Message = "game.shedding_nothing_pending", Code = "SHEDDING_ILLEGAL_PLAY" };
		}

		shedding.PendingLastCardCall = null; // This turn action closes any open declaration window.
		shedding.PendingDrawnPlay = null;
		await context.Announce("game.shedding_kept", VisualNarrativeVars.Add(new()
		{
			["player"] = player.Name,
			["actorId"] = player.Id,
		}, "outcome", targetPlayerId: player.Id));
		await AdvanceTurnAsync(context, shedding, player.Id, skipOne: false);
		return new SheddingActionResponse { Action = "keep", TurnEnded = true };
	}

	// ── Last-card declaration (house rule) ─────────────────────────────────────

	/// <summary>Declare the last card (the U key): clears the hook if it is on you. Off-turn — anyone
	/// on the hook may declare during the window.</summary>
	public static async Task<ServerResponse> DeclareLastCardAsync(Player player, GameContext context)
	{
		if (Gate(context, out var shedding) is { } gateError)
		{
			return gateError;
		}

		if (!context.Family<SheddingRuntime>().Rules.LastCardCall)
		{
			return new ErrorResponse { Message = "game.shedding_last_card_off", Code = "SHEDDING_ILLEGAL_PLAY" };
		}

		if (!SheddingRulebook.DeclareLastCard(shedding, player.Id))
		{
			return new ErrorResponse { Message = "game.shedding_last_card_nothing", Code = "SHEDDING_ILLEGAL_PLAY" };
		}

		await AnnounceLastCardCalledAsync(context, player);
		SheddingRulebook.SyncCounts(shedding);
		return new SheddingActionResponse { Action = "declareLastCard", TurnEnded = false };
	}

	/// <summary>Catch a rival who forgot the declaration (the catch key): they draw the penalty. Off-turn
	/// — anyone but the exposed player may call it, until the next player acts.</summary>
	public static async Task<ServerResponse> CatchLastCardAsync(Player player, GameContext context, IRandomSource random)
	{
		if (Gate(context, out var shedding) is { } gateError)
		{
			return gateError;
		}

		var runtime = context.Family<SheddingRuntime>();
		if (!runtime.Rules.LastCardCall)
		{
			return new ErrorResponse { Message = "game.shedding_last_card_off", Code = "SHEDDING_ILLEGAL_PLAY" };
		}

		var victimId = SheddingRulebook.CatchLastCard(shedding, player.Id);
		if (victimId == null)
		{
			return new ErrorResponse { Message = "game.shedding_last_card_no_target", Code = "SHEDDING_ILLEGAL_PLAY" };
		}

		var victim = context.GameState.Players.FirstOrDefault(p => p.Id == victimId);
		var drawn = SheddingRulebook.DrawInto(
			shedding, SheddingRulebook.SeatOf(shedding, victimId), runtime.Rules.LastCardPenalty, random);

		// Three audiences, one line each (the attack pattern): the catcher, the caught, the
		// table. The caught also hears WHICH cards they drew, privately.
		var vars = new Dictionary<string, object>
		{
			["catcher"] = player.Name,
			["victim"] = victim?.Name ?? victimId,
			["count"] = drawn.Count,
			["actorId"] = player.Id,
		};
		VisualNarrativeVars.Add(vars, "capture", player.Id, victimId, count: drawn.Count, tone: "loss");
		await context.Announcer.ToPlayer(player.Id, "game.shedding_last_card_caught_self", vars);
		await context.Announcer.ToPlayer(victimId, "game.shedding_last_card_caught_victim", vars);
		foreach (var other in context.GameState.Players
					 .Where(p => p.Id != player.Id && p.Id != victimId && !p.IsBot))
		{
			await context.Announcer.ToPlayer(other.Id, "game.shedding_last_card_caught", vars);
		}

		await WhisperDrawnAsync(context, victimId, drawn, runtime);

		return new SheddingActionResponse { Action = "catchLastCard", TurnEnded = false };
	}

	/// <summary>Announces the declaration in first person to the caller and third person to the table.</summary>
	private static async Task AnnounceLastCardCalledAsync(GameContext context, Player player)
		=> await context.Announce("game.shedding_last_card_called", VisualNarrativeVars.Add(new()
		{
			["player"] = player.Name,
			["actorId"] = player.Id,
		}, "milestone", targetPlayerId: player.Id));

	// ── Shared pieces ─────────────────────────────────────────────────────────

	private static ErrorResponse? Gate(GameContext context, out SheddingState shedding)
	{
		shedding = context.GameState.Shedding!;
		return context.GameState.Shedding == null
			? new ErrorResponse { Message = "Not a shedding game", Code = "WRONG_FAMILY" }
			: null;
	}

	/// <summary>A penalty's identities are the victim's alone: ONE line with the names
	/// nested in ($t-resolved per language), fixed slots per count — penalties are 2 or
	/// 4 in this genre, and a longer stacked one is said four cards at a time. The suffix
	/// trick keeps the base key a REAL key (the count-1 line), so the i18n scan sees an
	/// existing literal.</summary>
	private static async Task WhisperDrawnAsync(
		GameContext context, string victimId, IReadOnlyList<SheddingCardInstance> drawn, SheddingRuntime runtime)
	{
		foreach (var part in drawn.Where(i => runtime.Catalog.ContainsKey(i.CardId)).Chunk(4))
		{
			var suffix = part.Length == 1 ? "" : $"_{part.Length}";
			var vars = VisualNarrativeVars.Add(new Dictionary<string, object> { ["count"] = part.Length },
				"card-draw", targetPlayerId: victimId, count: part.Length, tone: "loss");
			for (var n = 0; n < part.Length; n++)
			{
				vars[$"card{n + 1}"] = runtime.Catalog[part[n].CardId].NameKey;
			}
			VisualNarrativeVars.AddPrivateCardIds(vars, part.Select(card => card.CardId));

			await context.Announcer.ToPlayer(victimId, $"game.shedding_penalty_cards{suffix}", vars);
		}
	}

	/// <summary>Direction-aware turn pass (skipping the victim when the play says so).</summary>
	private static async Task AdvanceTurnAsync(
		GameContext context, SheddingState shedding, string actorId, bool skipOne)
	{
		var nextId = SheddingRulebook.NextPlayer(shedding, actorId, skipOne);
		context.GameState.CurrentTurn = nextId;
		var next = context.GameState.Players.FirstOrDefault(p => p.Id == nextId);
		await context.Announce("game.turn_of", new()
		{
			["player"] = next?.Name ?? nextId,
			["actorId"] = nextId,
		});
	}

	/// <summary>The round just dealt starts: its opening card, and who leads.</summary>
	public static async Task OpenRoundAsync(GameContext context)
	{
		var shedding = context.GameState.Shedding!;
		var runtime = context.Family<SheddingRuntime>();
		await context.Announce("game.shedding_round_started", VisualNarrativeVars.Add(new()
		{
			["round"] = shedding.Round,
			["count"] = runtime.Rules.HandSize,
			["card"] = runtime.Catalog[shedding.DiscardPile[^1].CardId].NameKey,
		}, "deck-shuffle"));
		if (context.Helper.GetCurrentPlayer() is { } leader)
		{
			await context.Announce("game.turn_of", new() { ["player"] = leader.Name, ["actorId"] = leader.Id });
		}
	}

	/// <summary>The hand emptied: bank the points the round left in every hand — to the winner
	/// under "collect" scoring, against each holder under "penalty" — and either open the next
	/// round (the winner leads it either way) or close the match.</summary>
	private static async Task<(bool RoundEnded, bool GameEnded)> EndRoundAsync(
		GameContext context, Player winner, IRandomSource random)
	{
		var shedding = context.GameState.Shedding!;
		var runtime = context.Family<SheddingRuntime>();
		var round = shedding.Round;
		var penalty = runtime.Rules.Scoring == "penalty";

		var score = SheddingRulebook.ScoreRound(shedding, winner.Id, runtime.Catalog, runtime.Rules);
		if (penalty)
		{
			// Here winning the round means banking NOTHING: the points stay with whoever still
			// held them, so the winner's line and each rival's line are separate facts.
			await context.Announce("game.shedding_round_cleared", VisualNarrativeVars.Add(new()
			{
				["player"] = winner.Name,
				["actorId"] = winner.Id,
				["round"] = round,
				["total"] = score.Total,
			}, "milestone", targetPlayerId: winner.Id, tone: "gain"));

			foreach (var bank in score.Banked)
			{
				var holder = context.GameState.Players.FirstOrDefault(p => p.Id == bank.Seat.PlayerId);
				await context.Announce("game.shedding_round_banked", VisualNarrativeVars.Add(new()
				{
					["player"] = holder?.Name ?? bank.Seat.PlayerId,
					["actorId"] = bank.Seat.PlayerId,
					["points"] = bank.Points,
					["total"] = bank.Total,
				}, "detail", targetPlayerId: bank.Seat.PlayerId, tone: "loss"));
			}
		}
		else
		{
			await context.Announce("game.shedding_round_won", VisualNarrativeVars.Add(new()
			{
				["player"] = winner.Name,
				["actorId"] = winner.Id,
				["round"] = round,
				["points"] = score.Points,
				["total"] = score.Total,
			}, "milestone", targetPlayerId: winner.Id, tone: "gain"));
		}

		if (!SheddingRulebook.MatchOver(shedding, runtime.Rules))
		{
			shedding.Round++;
			SheddingRulebook.DealRound(shedding, runtime.Deck, runtime.Rules, random);
			context.GameState.CurrentTurn = winner.Id; // the round winner leads the next
			var ranked = shedding.Seats.Where(seat => context.GameState.Players.Any(p => p.Id == seat.PlayerId && !p.IsBankrupt));
			await RoundBreaks.BeginAsync(context, round,
				(penalty ? ranked.OrderBy(seat => seat.Score) : ranked.OrderByDescending(seat => seat.Score))
					.Select(seat => new RoundBreakRow
					{
						MemberIds = [seat.PlayerId],
						Points = seat.PlayerId == winner.Id ? score.Points
							: score.Banked.FirstOrDefault(bank => bank.Seat.PlayerId == seat.PlayerId)?.Points ?? 0,
						Total = seat.Score,
					}),
				winner.Id);
			return (true, false);
		}

		var placings = SheddingRulebook.Placings(shedding, runtime.Rules, winner.Id);
		foreach (var (seat, index) in placings.Select((s, i) => (s, i)))
		{
			var p = context.GameState.Players.FirstOrDefault(pl => pl.Id == seat.PlayerId);
			if (p != null) { p.FinishPlace = index + 1; p.Status = PlayerStatus.Finished; }
		}

		// The match goes to whoever heads the placings: the highest score under "collect", the
		// lowest under "penalty", a level score going to the hand that emptied. Under a TARGET
		// ending that head is still the round winner; a ROUNDS ending just stops at a fixed
		// round, so any seat can be in front of them. Reading it off the placings keeps WinnerId
		// and first place naming the same player either way.
		var champion = context.GameState.Players
			.FirstOrDefault(p => p.Id == placings.FirstOrDefault()?.PlayerId) ?? winner;

		// Only a match played TO the target can be lost by reaching it. Under a rounds ending the
		// target is not in force — the lobby doesn't even show it to the host, so it sits at the
		// package default — and a long penalty match crosses it on the way: the table would hear
		// "reaches 500 points and loses the match" and then, immediately, "Ana wins".
		if (penalty && runtime.Rules.EndMode != "rounds"
			&& placings.Count > 0 && placings[^1].Score >= runtime.Rules.TargetScore
			&& runtime.Rules.TargetScore > 0)
		{
			// Last place carries the highest total: those are the points that ended the match.
			var busted = placings[^1];
			var bustedPlayer = context.GameState.Players.FirstOrDefault(p => p.Id == busted.PlayerId);
			await context.Announce("game.shedding_match_lost", VisualNarrativeVars.Add(new()
			{
				["player"] = bustedPlayer?.Name ?? busted.PlayerId,
				["actorId"] = busted.PlayerId,
				["target"] = runtime.Rules.TargetScore,
				["total"] = busted.Score,
			}, "outcome", targetPlayerId: busted.PlayerId, tone: "loss"));
		}

		context.GameState.WinnerId = champion.Id;
		context.GameState.WinnerName = champion.Name; // populated alongside the id, as every other family does
		context.GameState.IsGameOver = true;
		await context.Announce("game.game_over", new()
		{
			["winner"] = champion.Name,
			["actorId"] = champion.Id,
		});
		return (true, true);
	}
}

/// <summary>Shedding: play a matching card (wilds carry the chosen colour). Penalty draws
/// may reshuffle the buried discards, so this reads the game's randomness from the context.</summary>
public class SheddingPlayHandler : PlayerCommandHandler<SheddingPlayCommand>
{
	protected override Task<ServerResponse> HandleAsync(SheddingPlayCommand command, Player player, GameContext context)
		=> SheddingTurnFlow.PlayAsync(command, player, context, context.Random);
}

/// <summary>Shedding: draw one card — and maybe get the play-it-or-keep-it pause.</summary>
public class SheddingDrawHandler : PlayerCommandHandler<SheddingDrawCommand>
{
	protected override Task<ServerResponse> HandleAsync(SheddingDrawCommand command, Player player, GameContext context)
		=> SheddingTurnFlow.DrawAsync(player, context, context.Random);
}

/// <summary>Shedding: keep the just-drawn card and pass the turn.</summary>
public class SheddingKeepHandler : PlayerCommandHandler<SheddingKeepCommand>
{
	protected override Task<ServerResponse> HandleAsync(SheddingKeepCommand command, Player player, GameContext context)
		=> SheddingTurnFlow.KeepAsync(player, context);
}

/// <summary>Shedding: declare the last card. Off-turn.</summary>
public class SheddingDeclareLastCardHandler : PlayerCommandHandler<SheddingDeclareLastCardCommand>
{
	protected override Task<ServerResponse> HandleAsync(SheddingDeclareLastCardCommand command, Player player, GameContext context)
		=> SheddingTurnFlow.DeclareLastCardAsync(player, context);
}

/// <summary>Shedding: catch a rival who forgot the last-card declaration. Off-turn.</summary>
public class SheddingCatchLastCardHandler : PlayerCommandHandler<SheddingCatchLastCardCommand>
{
	protected override Task<ServerResponse> HandleAsync(SheddingCatchLastCardCommand command, Player player, GameContext context)
		=> SheddingTurnFlow.CatchLastCardAsync(player, context, context.Random);
}
