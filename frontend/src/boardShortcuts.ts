/**
 * Which key does what on the board being played, as its menus and its help need to know it.
 * Pure: the keymap and the facts about the game come in as arguments, so it owns no state.
 */
import type { ShortcutOptions } from './helpDialog.js';
import { hasNumberedSquares, hiddenHelpCommands } from './keys.js';
import type { PopupMenuItem } from './popupMenu.js';
import type { HelpShortcut } from './shortcuts.js';

/** The key of a command; of its two directions, the forward one, which comes first. */
export function keyOfCommand(keyMap: Record<string, any>, command: string): string | undefined {
	return Object.keys(keyMap).find(key => (keyMap[key]?.cmd ?? keyMap[key]) === command);
}

/** The entries of these menus that a key of the keymap does as well. */
const ITEM_COMMANDS: Readonly<Record<string, string>> = {
	turn: 'AnnounceTurn', players: 'FocusPlayers', identity: 'AnnounceMyStatus', money: 'AnnounceMyStatus',
	releasePasses: 'AnnounceCurrentPlayerReleasePasses', auction: 'AnnounceAuction', pot: 'AnnounceFreeParkingPot',
	bankBuildings: 'AnnounceBankBuildingInventory', focusMySquare: 'GoToMe', manageProperties: 'ManageProperties',
	nextOwned: 'OwnedNext', nextUnowned: 'UnownedNext', nextOccupied: 'NextOccupied',
	info: 'ShowPropertyInfo', buy: 'BuyProperty',
};

/** Writes on each entry the key that does the same, where the keymap has one and the entry names none. */
export function withCommandKeys(items: PopupMenuItem[], keyOf: (command: string) => string | undefined): PopupMenuItem[] {
	for (const item of items) {
		if (!item.shortcut && item.actionKey && ITEM_COMMANDS[item.actionKey]) item.shortcut = keyOf(ITEM_COMMANDS[item.actionKey]);
	}
	return items;
}

/** What the help of a game depends on. */
export interface BoardShortcutFacts {
	/** The family of the game being played, or about to be. */
	family: string;
	/** Whether this deployment has voice at all. */
	voiceAvailable: boolean;
	/** The keys the active board declares for itself. */
	extraShortcuts: readonly HelpShortcut[];
	matchStarted: boolean;
}

/** The shortcuts of the game being played, for the table (Ctrl+F1) and the keyboard help (Alt+F1). */
export function boardShortcutOptions(facts: BoardShortcutFacts): ShortcutOptions {
	const { family } = facts;
	// Card families have no spatial board: they hide the movement/dice/economy keymap
	// rows and the "0–9 jump to a square" row, and add their own hand/status keys (which
	// live outside keymap.json). A board family's own keys, if any, are added the same way.
	const hiddenCommands = hiddenHelpCommands(family);
	if (!facts.voiceAvailable) {
		hiddenCommands.add('ToggleVoicePanel');
		hiddenCommands.add('ToggleVoiceMute');
		hiddenCommands.add('AnnounceVoiceSpeakers');
	}
	return {
		hiddenCommands,
		// Bindings tagged with another family (e.g. "s" = route landmarks, family "race")
		// are inert here — and their letters may be shadowed by package group keys — so
		// their rows don't belong in this game's help.
		activeFamily: family,
		// The card families' hand/status keys live outside keymap.json; the active board
		// is their single source of truth (it declares them where it routes them).
		extraShortcuts: facts.extraShortcuts,
		showNumberNav: hasNumberedSquares(family),
		beforeMatch: !facts.matchStarted && family !== 'property',
	};
}
