// cardBoardShell.ts — the scaffolding EVERY card family's board shares (journey, assembly,
// draft, shedding, exploding): resetting #board from the property grid to a card surface,
// and wiring the shared reading keys. S speaks my own status, Shift+S surveys the rivals,
// and D reads the table piles on demand so deck information never becomes a card in the
// hand. Pure DOM/wiring — no family rules or i18n of its own. Lives once so the convention
// is fix-once; each board keeps its own visual region and words its own status text.

import { isTypingTarget } from './typingTarget.js';
import { owningModalDialog } from './keys.js';
import type { GameState } from './models.js';
import type { HelpShortcut } from './shortcuts.js';
import type { HandPanel } from './handPanel.js';
import { clearPropertyGrid } from './boardSquares.js';
import { queryItems, type BoardQuery } from './boardQueries.js';
import type { PopupMenuItem } from './popupMenu.js';

/** S / Shift+S — the card families' shared status keys (registerStatusKeys below). Declared
 *  right beside the routing so the shortcuts help can never drift from it; the wording is
 *  the same for every card family (each family's status LINE differs, the key's job doesn't). */
export const CARD_STATUS_SHORTCUTS: readonly HelpShortcut[] = [
	{ keys: 's', descKey: 'game.help_cmd_status_mine' },
	{ keys: 'shift+s', descKey: 'game.help_cmd_status_rivals' },
];

/** A card board's full shortcut list for the help dialog: its hand keys (in the family's
 *  words), the shared player-status keys and its localized D pile readout. Requiring the
 *  description here makes a new card family document D when it adopts the shared shell. */
export function cardBoardHelpShortcuts(hand: HandPanel, pileDescriptionKey: string): HelpShortcut[] {
	return [
		...hand.activeShortcuts(),
		...CARD_STATUS_SHORTCUTS,
		{ keys: 'd', descKey: pileDescriptionKey },
	];
}

/** What a card family adds to "More game actions": the draw, the way back to the hand and the
 *  questions its keys answer, so that none of them needs a keyboard. */
export function cardBoardMenuItems(
	hand: HandPanel, queries: readonly BoardQuery[], tSync: (key: string, vars?: Record<string, unknown>) => string,
): PopupMenuItem[] {
	const draw = hand.drawMenuItem();
	return [
		...(draw ? [draw] : []),
		{ actionKey: 'focusMyHand', label: tSync('game.actions.focus_my_hand'), onSelect: () => hand.focus() },
		...queryItems(queries, tSync),
	];
}

/**
 * Reset #board from the property grid to a card surface: app.ts sizes #board INLINE for
 * the property grid (display:grid + square columns), and inline beats any stylesheet — so
 * without clearing it the card layout collapses. Also drop the board's aria-label: these
 * families have no board, the hand LIST names itself, and a container label would read
 * twice (and the i18n binding goes too, or a language switch restores the board wording).
 */
export function resetCardBoard(element: HTMLElement, modeClass: string): void {
	element.classList.add(modeClass);
	clearPropertyGrid(element);
	element.removeAttribute('aria-label');
	element.removeAttribute('data-i18n-attr:aria-label');
	element.innerHTML = '';
}

export interface StatusKeysDeps {
	getGameState: () => GameState | null;
	getMyPlayerId: () => string | null;
	announce: (text: string) => void;
	/** "How am I doing?" (S) — my own status line. */
	mine: (gs: GameState, myId: string) => string | null;
	/** "How are the OTHERS doing?" (Shift+S) — my own is left out (S already covers it). */
	rivals: (gs: GameState, myId: string) => string | null;
}

/**
 * Wire the S / Shift+S status keys on a card surface. The convention is shared by every
 * card family (live-play request: "Shift+S reads only the others; S already tells me my status"),
 * so it lives here once — a change to the keys or the gating is fix-once.
 */
/**
 * The second way in for a surface's READ-ONLY keys: while a modal dialog owns the keyboard.
 *
 * The engine's own queries already survive an open dialog — `DIALOG_READONLY_COMMANDS` in
 * keys.ts exists so "a blind player can check their situation without first dismissing the
 * dialog". A card family's queries never did: they hang off the surface element, and a dialog
 * takes the focus off it. That was covered by accident while C (AnnounceMyStatus) still routed
 * through the engine, and the gap showed the moment it stopped.
 *
 * Only handlers that ANNOUNCE belong here. A key that acts would fire on a game whose player is
 * looking at a yes/no they have not answered yet.
 *
 * A screen reader in browse mode intercepts letters before the page sees them, so inside a
 * reading dialog this works once the reader is switched to focus mode — the user's half of the
 * bargain, and the same one every engine query already asks of them.
 */
function whileAModalDialogHasTheKeyboard(answer: (e: KeyboardEvent) => void): void {
	document.addEventListener('keydown', (e) => {
		if (!owningModalDialog(e.target)) return;
		answer(e);
	});
}

export function registerStatusKeys(element: HTMLElement, deps: StatusKeysDeps): BoardQuery[] {
	const statusOf = (which: 'mine' | 'rivals'): string | null => {
		const gs = deps.getGameState();
		const myId = deps.getMyPlayerId();
		return gs && myId ? deps[which](gs, myId) : null;
	};
	const answer = (e: KeyboardEvent): void => {
		if (e.key !== 's' && e.key !== 'S') return;
		if (e.ctrlKey || e.altKey || e.metaKey) return;
		// A surface with a text field on it (the categories sheet) types its own letters.
		if (isTypingTarget(e.target)) return;
		const status = statusOf(e.shiftKey ? 'rivals' : 'mine');
		if (!status) return;
		e.preventDefault();
		e.stopPropagation();
		deps.announce(status);
	};
	element.addEventListener('keydown', answer);
	whileAModalDialogHasTheKeyboard(answer);
	const say = (text: string | null): void => { if (text) deps.announce(text); };
	return [
		{ actionKey: 'statusMine', shortcut: 's', labelKey: 'game.help_cmd_status_mine', run: () => say(statusOf('mine')) },
		{ actionKey: 'statusRivals', shortcut: 'shift+s', labelKey: 'game.help_cmd_status_rivals', run: () => say(statusOf('rivals')) },
	];
}

export interface PileStatusKeyDeps {
	announce: (text: string) => void;
	/** What the key does, in the words of the shortcuts help. */
	descKey: string;
	/** The localized pile sentence for the current authoritative state. */
	read: () => string | null;
	/** The letter to bind; defaults to the family-wide D. */
	key?: string;
}

/**
 * Wire a one-letter table readout on a card surface — D everywhere (the shared pile query),
 * or whichever letter the board hands over for a reading of its own (Four Colours gives C
 * the card on the table). Deliberately surface-local: trivia already uses D for destinations,
 * while card games have no spatial destination cursor. Modified chords are ignored so
 * Ctrl+D remains the global "focus open dialog" command.
 */
export function registerPileStatusKey(element: HTMLElement, deps: PileStatusKeyDeps): BoardQuery {
	const letter = (deps.key ?? 'd').toLowerCase();
	const answer = (e: KeyboardEvent): void => {
		if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
		if (e.key.toLowerCase() !== letter) return;
		if (isTypingTarget(e.target)) return;
		const text = deps.read();
		if (!text) return;
		e.preventDefault();
		e.stopPropagation();
		deps.announce(text);
	};
	element.addEventListener('keydown', answer);
	whileAModalDialogHasTheKeyboard(answer);
	return {
		actionKey: `pile-${letter}`,
		shortcut: letter,
		labelKey: deps.descKey,
		run: () => {
			const text = deps.read();
			if (text) deps.announce(text);
		},
	};
}

/** A player's display name (falls back to the id). */
export function playerName(gs: GameState, playerId: string): string {
	return gs.players.find(p => p.id === playerId)?.name ?? playerId;
}
