// boardQueries.ts — the questions a game's surface answers, for whoever has no keyboard.
//
// Each one is a key the surface already listens to (S, D, R…). Declared once beside its key, it
// is also an entry of "More game actions", in the same words the shortcuts help uses.

import type { PopupMenuItem } from './popupMenu.js';

export interface BoardQuery {
	/** Stable identity of the entry in the menu and in the actions rotor. */
	actionKey: string;
	labelKey: string;
	/** The key that asks the same, as in keymap.json. */
	shortcut?: string;
	run: () => void;
}

/** The menu of one square: what it is about and what can be done from it. */
export interface SquareMenu {
	title: string;
	items: PopupMenuItem[];
}

/** The squares a key cycles through (the pieces, the barriers…), as a list to go to any of them. No
 *  entry when there are none. */
export function placeItems<T>(
	actionKey: string, label: string, places: readonly T[], describe: (place: T) => string, visit: (place: T) => void,
): PopupMenuItem[] {
	if (places.length === 0) return [];
	return [{ actionKey, label, submenu: { items: places.map(place => ({ label: describe(place), onSelect: () => visit(place) })) } }];
}

export function queryItems(queries: readonly BoardQuery[], tSync: (key: string) => string): PopupMenuItem[] {
	return queries.map(({ actionKey, labelKey, shortcut, run }) => ({ actionKey, label: tSync(labelKey), shortcut, onSelect: run }));
}
