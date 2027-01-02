/**
 * The commands that advance a turn (roll, end turn, buy, the two ways out of holding), as every
 * entry point sends them: held back while the move is still being told, confirmed when they
 * would forfeit a purchase, and never sent twice. Owns which of them is still travelling.
 */
import { endTurnForfeitGuard, rollForfeitGuard } from './actions/availableActions.js';
import { dialogManager } from './dialogManager.js';
import { gameManager } from './gameManager.js';
import { tSync } from './i18nBinder.js';
import { makeInFlightGuard } from './inFlightGuard.js';
import { makeSettleGuard } from './settleGuard.js';

/** What the turn commands need from the game page. */
export interface TurnCommandsDeps {
	/** True while this client is still telling the current action. */
	presentationSettling: () => boolean;
	/** The confirmation before buying the square the player stands on. */
	openBuyConfirm: () => void;
	/** Say a game line at once (its full translation key). */
	announce: (key: string) => void;
}

export interface TurnCommands {
	/** Wraps a command so that it waits for the move being told, with a spoken reason. */
	guardSettled: (fn: () => void) => () => void;
	rollDiceSettled: () => void;
	endTurnSettled: () => void;
	buyPropertySettled: () => void;
	payReleaseCostSettled: () => void;
	useReleasePassSettled: () => void;
	/** True while a roll or an end of turn is still travelling to the server. */
	advancing: () => boolean;
}

export function createTurnCommands(deps: TurnCommandsDeps): TurnCommands {
	// Turn-flow commands wait for the story to catch up: while this client is still playing
	// out the current action (token walking, queued segments), acting on the NEXT thing —
	// buying a square you haven't heard yourself land on — would run ahead of the narration.
	// The action bar already withholds these (movementSettling); the guard covers their
	// direct entry points (keyboard shortcuts, the dice button, action-bar activation) with
	// a spoken reason instead of a silent no-op. Ambient management commands (manage
	// properties, trades) are deliberately not guarded — they are not consequences of the
	// move being told.
	const guardSettled = makeSettleGuard(
	deps.presentationSettling,
	() => deps.announce('game.actions.wait_settling'),
	);
	// Standing on a buyable property you haven't bought? The turn-ADVANCING key forfeits it (auction or
	// plain discard, per the house rule) — players do it by mistake and lose the property, so confirm
	// first. The dialog opens focused on Cancel, so an accidental keypress never forfeits.
	//
	// One question at a time. The confirmation closes BEFORE its answer goes out (see
	// dialogManager), which hands focus back to the control that asked while the command is
	// still travelling — and the client's state still shows the pending purchase that made us
	// ask. A second activation in that window (Enter's key auto-repeat is enough) would be
	// decided against that stale state and ask the SAME question again, this time on top of
	// the auction the first answer just started: the page goes inert and the player is
	// stranded outside the auction, which is the very failure closing first exists to prevent.
	const forfeitCommands = makeInFlightGuard();
	const confirmForfeitBuyable = (onConfirm: () => Promise<void>) => {
	const gs = gameManager.getCurrentGameState();
	const pp = gs?.pendingPurchase ?? null;
	if (!pp) { void onConfirm(); return; }
	// Keyed by the square under the hammer: the same forfeit is never asked twice, while a
	// later one (the next turn, the next square) is never swallowed by a stale key.
	const key = `forfeit:${pp.squareIndex}`;
	if (forfeitCommands.busy(key)) return;
	const auctions = !!gs?.settings?.auctionOnDecline;
	dialogManager.showConfirm({
		title: tSync('game.actions.confirm_pass_title'),
		titleI18nKey: 'game.actions.confirm_pass_title',
		message: tSync(auctions ? 'game.actions.confirm_pass_auction' : 'game.actions.confirm_pass_discard',
		{ property: pp.squareName }),
		confirmI18nKey: 'game.actions.confirm_pass_yes',
		onConfirm: () => forfeitCommands.run(key, onConfirm),
	});
	};

	// Roll and end turn both advance play. Keep a gesture from choosing a second action
	// while the previous command and its state update are still travelling.
	const turnCommands = makeInFlightGuard();
	const sendRoll = () => turnCommands.run('advance', () => gameManager.rollDice());
	const sendEndTurn = () => turnCommands.run('advance', () => gameManager.endTurn());
	const rollDiceSettled = guardSettled(() => {
	const myId = gameManager.getMyPlayerId();
	if (!myId || turnCommands.busy('advance')) return;
	const gs = gameManager.getCurrentGameState();
	const pp = gs?.pendingPurchase ?? null;
	const mine = !!pp && pp.playerId === myId;
	// A doubles re-roll while standing on a property I haven't bought forfeits it — in the doubles
	// case ROLLING AGAIN (Space) is what advances the turn, so the confirm lives here, not on Enter.
	if (rollForfeitGuard(mine, !!gs?.mustRollAgain) === 'confirm') {
		confirmForfeitBuyable(sendRoll);
		return;
	}
	void sendRoll();
	});
	const endTurnSettled = guardSettled(() => {
	const myId = gameManager.getMyPlayerId();
	if (!myId || turnCommands.busy('advance')) return;
	const gs = gameManager.getCurrentGameState();
	const pp = gs?.pendingPurchase ?? null;
	const mine = !!pp && pp.playerId === myId;
	const guard = endTurnForfeitGuard(mine, !!gs?.mustRollAgain);
	// A doubles re-roll is owed: Enter can't end the turn — the buy is forfeited by rolling again
	// (Space), which carries the confirm. Speak the same reason the disabled "End turn" action gives.
	if (guard === 'blocked') {
		deps.announce('game.actions.cannot_end_must_roll');
		return;
	}
	// The turn really will end and I'm standing on a buyable property: confirm so an accidental
	// Enter never forfeits it.
	if (guard === 'confirm') {
		confirmForfeitBuyable(sendEndTurn);
		return;
	}
	void sendEndTurn();
	});
	const buyPropertySettled = guardSettled(() => deps.openBuyConfirm());
	const payReleaseCostSettled = guardSettled(() => gameManager.payReleaseCost());
	const useReleasePassSettled = guardSettled(() => gameManager.useReleasePass());

	return {
		guardSettled, rollDiceSettled, endTurnSettled, buyPropertySettled, payReleaseCostSettled, useReleasePassSettled,
		advancing: () => turnCommands.busy('advance'),
	};
}
