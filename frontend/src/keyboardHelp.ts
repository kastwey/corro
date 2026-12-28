// keyboardHelp.ts — learning the keys without playing them (Alt+F1).
//
// While it is on, every key says its name and what it does in the game being played, and does
// nothing else. The explanations are those of the shortcuts table (Ctrl+F1).
//
// The focus moves to a strip of its own, a role="application". A screen reader in browse mode keeps
// the letters for itself, and that is what makes it hand them over wherever the player was.

import { spokenChord, takeNextKey, type CommandPrefixCue } from './commandPrefix.js';
import type { DescribedShortcut } from './helpDialog.js';
import { tSync } from './i18nBinder.js';
import { familyHomeSurface } from './familyTraits.js';
import { matchesShortcut, TYPING_COMMAND_PREFIX } from './shortcuts.js';

export interface KeyboardHelpDeps {
	/** The landmark the strip belongs to. */
	mount: HTMLElement;
	/** Asked at every key, since the game may change what its keys do meanwhile. */
	shortcuts: () => readonly DescribedShortcut[];
	/** Whether the keys the game owns are already known, which they are once a match starts. */
	matchStarted: () => boolean;
	announce: (text: string) => void;
	cue: (kind: CommandPrefixCue) => void;
	/** Where the focus goes when the control it came from is gone. */
	goHome: () => void;
}

/** Keys that act but are nobody's shortcut, so the table leaves them out. */
export function describeCommonKeys(family: string | undefined): DescribedShortcut[] {
	const describe = (keys: string, key: string) => ({ keys, text: tSync(key) });
	const inHand = familyHomeSurface(family) === 'hand';
	return [
		...(family === 'property' ? [
			describe('shift+f10', 'game.help_key_square_menu'),
			describe('contextmenu', 'game.help_key_square_menu'),
		] : []),
		...(inHand ? [
			describe('arrowup', 'game.help_key_previous_card'),
			describe('arrowdown', 'game.help_key_next_card'),
			describe('arrowright', 'game.help_key_card_actions'),
			describe('arrowleft', 'game.help_key_back_to_card'),
			describe('home', 'game.help_key_first_card'),
			describe('end', 'game.help_key_last_card'),
			describe('shift+f10', 'game.help_key_card_menu'),
			describe('contextmenu', 'game.help_key_card_menu'),
		] : []),
		...(family === 'categories' ? [
			describe('home', 'game.help_key_first_answer'),
			describe('end', 'game.help_key_last_answer'),
			describe('shift+f10', 'game.help_key_answer_menu'),
			describe('contextmenu', 'game.help_key_answer_menu'),
		] : []),
		describe('tab', 'game.help_key_next_control'),
		describe('shift+tab', 'game.help_key_previous_control'),
		describe(TYPING_COMMAND_PREFIX, 'game.help_key_typing_prefix'),
	];
}

export function createKeyboardHelp(deps: KeyboardHelpDeps): { start: () => void } {
	const strip = document.createElement('div');
	strip.id = 'keyboard-help';
	strip.className = 'keyboard-help';
	strip.setAttribute('role', 'application');
	strip.tabIndex = -1;
	strip.hidden = true;
	const intro = document.createElement('p');
	const answer = document.createElement('p');
	answer.className = 'keyboard-help__answer';
	strip.append(intro, answer);
	deps.mount.append(strip);

	// On Windows the menu key opens the browser's menu when it is released.
	strip.addEventListener('contextmenu', event => event.preventDefault());

	/** What had the focus before the help. */
	let opener: HTMLElement | null = null;
	function goBack(): void {
		opener?.focus();
		if (document.activeElement !== opener || opener === document.body) deps.goHome();
	}
	// A dialog that opens meanwhile takes the strip for its opener, and hands the focus back to it.
	strip.focus = goBack;

	/** The last shortcut explained, when it waits for a second key, and how it was named. */
	let first: { key: string; next: NonNullable<DescribedShortcut['next']> } | null = null;

	function explain(event: KeyboardEvent): string {
		const key = spokenChord(event);
		const second = first?.next(event);
		const after = first?.key;
		first = null;
		if (second) return tSync('game.keyboard_help_second_key', { key, first: after, what: second });
		const shortcut = deps.shortcuts().find(({ keys, matches }) => matches ? matches(event) : matchesShortcut(keys, event));
		if (!shortcut) {
			return tSync(deps.matchStarted() ? 'game.keyboard_help_no_shortcut' : 'game.keyboard_help_no_shortcut_yet', { key });
		}
		if (shortcut.next) first = { key, next: shortcut.next };
		return tSync('game.keyboard_help_key', { key, what: shortcut.text });
	}

	function end(): void {
		strip.hidden = true;
		deps.cue('released');
		deps.announce(tSync('game.keyboard_help_off'));
	}

	return {
		start() {
			opener = document.activeElement as HTMLElement | null;
			first = null;
			intro.textContent = tSync('game.keyboard_help_on');
			strip.setAttribute('aria-label', intro.textContent);
			answer.textContent = '';
			strip.hidden = false;
			deps.cue('armed');
			// The focus says the label: announcing it too would say it twice.
			HTMLElement.prototype.focus.call(strip);
			takeNextKey({
				origin: strip,
				onKey: event => {
					if (event.key === 'Escape' || matchesShortcut('alt+f1', event)) {
						goBack();
						end();
						return false;
					}
					answer.textContent = explain(event);
					deps.announce(answer.textContent);
					return true;
				},
				// Another window took the keyboard, and gives it back here. Otherwise something in
				// the page needs the player, and its keys must work.
				onLeave: () => {
					if (document.activeElement === strip) return true;
					end();
					return false;
				},
			});
		},
	};
}
