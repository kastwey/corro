// commands/DiceRolledHandler.ts - Handles dice roll responses

import type { CommandResponse, DiceRolledResponse } from '../models.js';
import type { ICommandHandler, CommandContext } from './index.js';

export class DiceRolledHandler implements ICommandHandler {
	readonly responseType = 'DICE_ROLLED';

	handle(response: CommandResponse, context: CommandContext): void {
		const data = response as unknown as DiceRolledResponse;
		if (!data) return;

		const isMe = data.playerId === context.myPlayerId;

		// Feed the visual dice control (decorative; the dice result and its
		// landing consequences are announced by the server). DICE_ROLLED reaches
		// every client (group broadcast), so spectators' trays paint too.
		context.emit('diceRolled', {
			playerId: data.playerId,
			die1: data.die1,
			die2: data.die2,
			isDoubles: data.isDoubles,
			bonusDie: data.bonusDie ?? undefined,
			bonusDieValue: data.bonusDieValue ?? undefined,
			isMe
		});

		// STEP 0: Holding handling. The server owns ALL holding voice (dice result,
		// escape by doubles, paid the release cost, "still in holding") and the next-turn
		// handover. When the player stays in holding there is no movement, so we
		// only refresh the visual turn indicator.
		if (data.stillHeld) {
			setTimeout(() => {
				this.emitTurnUpdate(context);
			}, 500);
			return;
		}

		// The authoritative state opens the reconnect-safe Bus choice. No token moves yet.
		if (data.requiresBusChoice) return;

		if (isMe) {
			// The response can outrun the roll's announcements and state. Arm the gate now,
			// but let the board follow each settled state rather than the response's final square.
			context.armForMove();

			// Refresh the turn indicator / action bar from the authoritative state after
			// a delay so it doesn't step on the dice announcement. A buyable landing
			// surfaces "Buy property" as an action (driven by gameState.pendingPurchase),
			// not a blocking prompt.
			setTimeout(() => {
				this.emitTurnUpdate(context);
			}, 600);
		} else {
			// Not me - just refresh the visual turn indicator for other players
			setTimeout(() => {
				this.emitTurnUpdate(context);
			}, 500);
		}

	}

	private emitTurnUpdate(context: CommandContext): void {
		if (context.gameState) {
			context.emit('gameStateUpdated', context.gameState);
		}
	}
}
