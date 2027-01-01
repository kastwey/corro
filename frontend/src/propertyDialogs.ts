/**
 * The dialogs of the property economy that a player opens on purpose: managing their own
 * properties, building a trade, a player's details, a square's details, and the confirmation
 * before buying the square they stand on. Owns which purchase is still travelling to the server.
 */
import { decideBuyConfirm } from './actions/buyConfirm.js';
import { dialogManager } from './dialogManager.js';
import { familyHasTrades, familySideRule } from './familyTraits.js';
import { playerDetailLines } from './gameFamilies.js';
import { gameManager } from './gameManager.js';
import { groupStatusMessage } from './groupStatus.js';
import { tSync } from './i18nBinder.js';
import { getTokenName } from './lobby/tokens.js';
import { managePropertiesDialog, buildManageableProperties as projectManageableProperties } from './managePropertiesDialog.js';
import type { ManageablePropertyItem } from './managePropertiesDialog.js';
import { playerDetailDialog, projectPlayerProperties } from './playerDetailDialog.js';
import { propertyInfoDialog, projectPropertyInfo } from './propertyInfoDialog.js';
import { tradeDialog } from './tradeDialog.js';

// Helper for game translations (prefix 'game.')
const t = (key: string, vars?: Record<string, any>): string => tSync(`game.${key}`, vars);

/** What these dialogs need from the game page. */
export interface PropertyDialogsDeps {
	/** The board container: where focus goes back to when nothing better opened the dialog. */
	board: HTMLElement;
	/** True when it is the local player's turn. */
	isMyTurn: () => boolean;
	/** Give focus back to what opened a dialog or a menu. */
	restoreActionFocus: (opener: HTMLElement) => void;
	/** Say an already translated line at once. */
	say: (text: string) => void;
	/** Say a game line at once (its full translation key). */
	announce: (key: string) => void;
}

export interface PropertyDialogs {
	openManageProperties: (opener?: HTMLElement) => void;
	openTradeBuilder: (preselectedTargetId?: string) => void;
	openPlayerDetail: (playerId: string) => void;
	openPropertyInfo: (index: number, opener: HTMLElement) => void;
	openBuyConfirm: (opener?: HTMLElement) => void;
}

export function createPropertyDialogs(deps: PropertyDialogsDeps): PropertyDialogs {
	const { board, isMyTurn, restoreActionFocus } = deps;

	// Build the list of my properties for the manage-properties dialog. A property
	// can be built on only when I own the full color group; the server enforces
	// the rest (even-build, building shortage, mortgaged neighbours, turn).
	function buildManageableProperties(): ManageablePropertyItem[] {
	const me = gameManager.getMyPlayer();
	if (!me) return [];
	return projectManageableProperties(gameManager.getSquares(), new Set(me.properties));
	}

	function openManageProperties(opener = board): void {
	if (managePropertiesDialog.isOpen()) return;
	managePropertiesDialog.open({
		getProperties: buildManageableProperties,
		onBuild: (i) => gameManager.build(i, 1),
		onSell: (i) => gameManager.sellBuildings(i, 1),
		onMortgage: (i) => gameManager.mortgageProperty(i),
		onUnmortgage: (i) => gameManager.unmortgageProperty(i),
		onClose: () => restoreActionFocus(opener),
		announce: (text) => deps.say(text),
	});
	}

	function openTradeBuilder(preselectedTargetId?: string): void {
	// Proposing a trade is turn-bound (server rule), so this is a no-op off-turn. The action
	// bar and players panel already hide the affordance; this also guards the global Ctrl+T
	// shortcut — speak a brief reason instead of opening a dialog the server would reject.
	if (!isMyTurn()) {
		deps.announce('game.not_your_turn');
		return;
	}
	const me = gameManager.getMyPlayer();
	if (!me) return;
	const others = gameManager.getAllPlayers().filter(p => p.id !== me.id);
	tradeDialog.openBuilder({
		myPlayer: me,
		others,
		squares: gameManager.getSquares(),
		preselectedTargetId,
		// Live reads so the builder's caps track the game while it's open (a partner who mortgages
		// to raise cash mid-build now shows the higher "request money" cap).
		getPlayers: () => gameManager.getAllPlayers(),
		getSquares: () => gameManager.getSquares(),
		onPropose: async (targetId, offered, requested) => {
		await gameManager.proposeTrade(targetId, offered, requested);
		}
	});
	}

	// Open the read-only player-detail modal (money, position, holding, properties).
	function openPlayerDetail(playerId: string): void {
	const player = gameManager.getPlayer(playerId);
	if (!player) return;
	const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
		? document.activeElement : board;
	playerDetailDialog.open({
		getData: () => {
		const p = gameManager.getPlayer(playerId)!;
		const squares = gameManager.getSquares();
		return {
			name: p.name,
			// Resolve the board's own token name (its package nameKey, a full key) with a fallback, not
			// the removed game.token_* keys. Uses tSync (full keys), not the game-prefixed t.
			// Where the token IS the side played, the family's own lines already say it.
			tokenName: familySideRule(gameManager.getCurrentGameState()?.gameType) ? null
				: getTokenName(p.token, (key, fallback) => {
			const v = tSync(key);
			return v && v !== key ? v : (fallback ?? key);
			}),
			money: p.money,
			positionName: squares[p.position]?.name ?? '',
			held: !!p.isHeld,
			releasePasses: p.releasePasses ?? 0,
			isBankrupt: !!p.isBankrupt,
			properties: projectPlayerProperties(squares, p.properties),
			// A family that is not the property economy describes its own players: money,
			// board position and owned squares mean nothing in a game that has none of them.
			familyLines: playerDetailLines(gameManager.getCurrentGameState(), playerId, id => gameManager.getPlayer(id)),
		};
		},
		canProposeTrade: isMyTurn() && playerId !== gameManager.getMyPlayerId()
			&& familyHasTrades(gameManager.getCurrentGameState()?.gameType),
		onProposeTrade: () => openTradeBuilder(playerId),
		onClose: () => restoreActionFocus(opener),
		announce: (text) => deps.say(text),
	});
	}

	// Open the read-only property-info modal for a board square (colour, price, owner,
	// buildings, mortgage and rent table). Triggered by clicking a square or Shift+I.
	function openPropertyInfo(index: number, opener: HTMLElement): void {
	if (index < 0) return;
	const squares = gameManager.getSquares();
	if (!squares[index]) return;
	propertyInfoDialog.open({
		getData: () => projectPropertyInfo(
		gameManager.getSquares(),
		index,
		gameManager.getAllPlayers(),
		gameManager.getMyPlayerId() ?? undefined,
		)!,
		onClose: () => restoreActionFocus(opener),
		announce: (text) => deps.say(text),
	});
	}

	// === Helper function to compute group status message ===
	function computeGroupStatusMessage(squareIndex: number): string {
	const squares = gameManager.getSquares();
	// Pure builder (groupStatus.ts); package keys resolve top-level via tSync, app templates via t.
	return groupStatusMessage(squares[squareIndex], {
		squares,
		players: gameManager.getAllPlayers(),
		myId: gameManager.getMyPlayerId(),
		t,
		pkg: tSync,
	});
	}

	// === Property purchase (buy as a turn action) ===
	// Buying is no longer a blocking modal. When I land on an unowned property the
	// server records a pending purchase in the game state, which surfaces a "Buy"
	// action in the toolbar. Activating it opens a Yes/No confirmation showing the
	// group-ownership context; leaving it pending lets me mortgage/trade and buy
	// later, or end the turn to decline (auctioned if the house rule is enabled).
	//
	// The client state is server-authoritative and arrives over the network, so it
	// can lag behind a buy I just confirmed. While a buy for the current pending
	// purchase is in flight we refuse to open a second confirmation or send another
	// command, so a stray activation during the lag window can't trigger a
	// duplicate buy that the server rejects as NO_PENDING_PURCHASE.
	let buyInFlightSquare: number | null = null;
	function openBuyConfirm(opener = board): void {
	const gs = gameManager.getCurrentGameState();
	const myId = gameManager.getMyPlayerId();
	const pp = gs?.pendingPurchase ?? null;
	const me = gameManager.getMyPlayer();
	const decision = decideBuyConfirm({
		pendingPurchase: pp,
		myId,
		myMoney: me?.money ?? 0,
		inFlightSquare: buyInFlightSquare,
	});
	if (decision === 'cannotAfford') {
		// Reached via the keyboard shortcut while I can't afford it: speak the reason.
		deps.announce('game.actions.cannot_buy_no_money');
		return;
	}
	if (decision !== 'open' || !pp) return;

	const groupStatusMessage = computeGroupStatusMessage(pp.squareIndex);
	const localizedSquareName = gameManager.getSquares()[pp.squareIndex]?.name || pp.squareName;
	dialogManager.showBuyConfirm({
		squareName: localizedSquareName,
		price: pp.price,
		groupStatusMessage,
		onConfirm: async () => {
		buyInFlightSquare = pp.squareIndex;
		try {
			await gameManager.buyProperty(pp.squareIndex);
		} finally {
			buyInFlightSquare = null;
		}
		},
		onCancel: () => restoreActionFocus(opener),
	});
	}

	return { openManageProperties, openTradeBuilder, openPlayerDetail, openPropertyInfo, openBuyConfirm };
}
