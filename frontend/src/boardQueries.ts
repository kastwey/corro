// boardQueries.ts — the questions a game's surface answers, for whoever has no keyboard.
//
// Each one is a key the surface already listens to (S, D, R…). Declared once beside its key, it
// is also an entry of "More game actions", in the same words the shortcuts help uses.

import type { PopupMenuItem } from './popupMenu.js';

export interface BoardQuery {
	/** Stable identity of the entry in the menu and in the actions rotor. */
	actionKey: string;
	labelKey: string;
	run: () => void;
}

/** The menu of one square: what it is about and what can be done from it. */
export interface SquareMenu {
	title: string;
	items: PopupMenuItem[];
}

export function queryItems(queries: readonly BoardQuery[], tSync: (key: string) => string): PopupMenuItem[] {
	return queries.map(({ actionKey, labelKey, run }) => ({ actionKey, label: tSync(labelKey), onSelect: run }));
}
