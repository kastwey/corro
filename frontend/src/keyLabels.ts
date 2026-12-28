// keyLabels.ts — how a key spec is SAID.
//
// One place, because the same key is named in several: the shortcuts table writes it, and whatever
// waits for a key (the command prefix, the chess board's O) speaks one it has no use for. Two spellings of
// "Ctrl + Shift + Space" would be one more thing that can drift.

import { tSync } from './i18nBinder.js';

/** Turns one part of a key spec ("ctrl", "arrowleft", "l") into a readable label. */
function humanizeKeyPart(part: string): string {
	switch (part) {
		case 'ctrl': return tSync('game.key_ctrl');
		case 'shift': return tSync('game.key_shift');
		case 'alt': return tSync('game.key_alt');
		case 'meta': return tSync('game.key_meta');
		case 'enter': return tSync('game.key_enter');
		case 'escape': return tSync('game.key_escape');
		case 'space': return tSync('game.key_space');
		case 'delete': return tSync('game.key_delete');
		case 'home': return tSync('game.key_home');
		case 'arrowup': return tSync('game.key_arrowup');
		case 'arrowdown': return tSync('game.key_arrowdown');
		case 'arrowleft': return tSync('game.key_arrowleft');
		case 'arrowright': return tSync('game.key_arrowright');
		case 'directions': return tSync('game.key_directions');
		case 'ranks': return tSync('game.key_ranks');
		case 'end': return tSync('game.key_end');
		case 'tab': return tSync('game.key_tab');
		case 'backspace': return tSync('game.key_backspace');
		case 'insert': return tSync('game.key_insert');
		case 'pageup': return tSync('game.key_pageup');
		case 'pagedown': return tSync('game.key_pagedown');
		case 'contextmenu': return tSync('game.key_contextmenu');
		default:
			if (/^f\d+$/.test(part)) return part.toUpperCase(); // F1, F2...
			return part.length === 1 ? part.toUpperCase() : part;
	}
}

/** Turns a key spec like "ctrl+p" or "ctrl+shift+space" into a readable label. */
export function humanizeKey(spec: string): string {
	return humanizeKeys(spec.split('+'));
}

/** The same for keys already apart, one of which may be the plus sign. */
export function humanizeKeys(keys: readonly string[]): string {
	return keys.map(humanizeKeyPart).join(' + ');
}
