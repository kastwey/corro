// commandPrefix.ts — reaching a shortcut from inside a text box.
//
// Corro's shortcuts are bare letters, which is what a screen-reader player wants everywhere
// EXCEPT inside a text box: there the letter types itself. The answer is a prefix — press
// Ctrl+Shift+Space, and the next keystroke is a command rather than a character.
//
// It works by REPLAYING that keystroke on the game surface, which is not a text box. So every
// existing handler — the global key layer, the family's own surface keys, the shared card
// status keys — answers it exactly as it would if the player had never been typing. There is
// no second table of what a key means while typing, and therefore nothing that can drift out
// of step with what the keys actually do.
//
// The mode lasts EXACTLY one keystroke. Nothing expires by time: a timer would make the
// mechanism unpredictable for the players who take longest to choose a key, and with a
// one-shot prefix there is nothing left to expire.

import { isTypingTarget } from './typingTarget.js';
import { normalizeKeyName, owningModalDialog } from './keys.js';
import { humanizeKeys } from './keyLabels.js';

/** What just happened to the prefix, for the non-speech cue: rising, then falling. */
export type CommandPrefixCue = 'armed' | 'released';

export interface CommandPrefixDeps {
	/** The game surface an armed keystroke is replayed on. Never a text box. */
	surface: () => HTMLElement | null;
	/** Speaks the mode change. The cue is instant but inaudible on mute or a braille display. */
	announce: (text: string) => void;
	t: (key: string, vars?: Record<string, unknown>) => string;
	/** Non-speech confirmation: it lands at once, where speech queues behind the live region. */
	cue: (kind: CommandPrefixCue) => void;
}

/**
 * Keys that are only a modifier being pressed on its own. An armed prefix must survive them:
 * a player heading for Shift+S presses Shift first, and that must not spend the prefix.
 */
const STANDALONE_MODIFIERS = new Set([
	'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock',
	'Dead', 'Process', 'Unidentified',
]);

/** An accent waiting for its letter is a modifier too, unless it sits on a number: some layouts put
 *  one on Shift+6, and a board that reads its numbers by position answers there. */
export function isStandaloneModifier(key: string, code = ''): boolean {
	return STANDALONE_MODIFIERS.has(key) && !(key === 'Dead' && code.startsWith('Digit'));
}

/** Whether an event is the prefix itself. Space reports as " "; older engines say "Spacebar". */
export function matchesCommandPrefix(event: Pick<KeyboardEvent,
	'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>): boolean {
	return event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
		&& (event.key === ' ' || event.key === 'Spacebar');
}

/** Whether some mode is waiting for its key. There is one keyboard, so there is one wait. */
let keyAwaited = false;

/**
 * Waits for ONE keystroke, wherever it is typed, and hands it over before anything else sees it.
 * The wait belongs to the element that had the focus, and ends with it. A key held down is still
 * one keystroke: its repeats neither answer the wait nor reach whatever comes after it.
 * Either callback returns true to keep waiting: for another key, or although the focus moved.
 * Returns a function that gives the wait up in silence.
 */
export function takeNextKey(options: {
	origin: Element;
	onKey: (event: KeyboardEvent) => boolean | void;
	onLeave: () => boolean | void;
}): () => void {
	let waiting = keyAwaited = true;
	/** onKey may send a keystroke of its own through the page, which is not another answer. */
	let handing = false;

	function onKeydown(event: KeyboardEvent): void {
		// Mid-composition (a dead key on the way to "á", an IME picking a candidate) the
		// keystroke belongs to the text being written, never to us.
		if (handing || event.isComposing) return;
		if (!waiting && !event.repeat) { stop(); return; }
		// Reaching for a modifier is not the answer yet.
		if (isStandaloneModifier(event.key, event.code)) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.repeat) return;
		waiting = keyAwaited = false;
		handing = true;
		try { if (options.onKey(event) === true) waiting = keyAwaited = true; } finally { handing = false; }
	}

	function onKeyup(): void {
		if (!waiting) stop();
	}

	function onFocusOut(event: FocusEvent): void {
		if (waiting && event.target === options.origin && options.onLeave() !== true) stop();
	}

	/** While another window has the keyboard, the focus moves here without a focusout. */
	function onFocusIn(event: FocusEvent): void {
		if (waiting && event.target !== options.origin && options.onLeave() !== true) stop();
	}

	function stop(): void {
		if (waiting) waiting = keyAwaited = false;
		window.removeEventListener('keydown', onKeydown, true);
		document.removeEventListener('keyup', onKeyup, true);
		document.removeEventListener('focusout', onFocusOut, true);
		document.removeEventListener('focusin', onFocusIn, true);
	}

	// On the window, ahead of what the page itself captures: the focus trap answers Tab from there.
	window.addEventListener('keydown', onKeydown, true);
	document.addEventListener('keyup', onKeyup, true);
	document.addEventListener('focusout', onFocusOut, true);
	document.addEventListener('focusin', onFocusIn, true);
	return stop;
}

/**
 * The spoken name of a key that turned out not to be a shortcut ("S", "Space", "Arrow up").
 * Borrowed from the labels the shortcuts table already uses, so the answer a player hears
 * names the key the same way the help they read does.
 */
export function spokenKeyName(key: string): string {
	return humanizeKeys([normalizeKeyName(key)]);
}

/** The same with the modifiers held down, for an answer that depends on them ("Ctrl + R"). */
export function spokenChord(event: KeyboardEvent): string {
	const held = [event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift', event.metaKey && 'meta'];
	// Shift turns a number into a symbol, but the player pressed a number.
	const number = event.shiftKey ? /^Digit([0-9])$/.exec(event.code)?.[1] : undefined;
	return humanizeKeys([...held.filter((key): key is string => !!key), number ?? normalizeKeyName(event.key)]);
}

/**
 * Wires the prefix. Returns a detach function.
 *
 * The listener captures, so it sees a keystroke before the global key layer and before the
 * family surfaces, and can take the keystroke away from the text box before anything types it.
 */
export function attachCommandPrefix(deps: CommandPrefixDeps): () => void {
	let giveUp: (() => void) | undefined;

	function cancel(): void {
		deps.cue('released');
		deps.announce(deps.t('game.typing_command_cancelled'));
	}

	/**
	 * Replays the keystroke on the surface. Returns whether anything acted on it: every
	 * handler in the app consumes the events it answers, so `defaultPrevented` IS the answer
	 * to "was that a shortcut?".
	 */
	function replay(event: KeyboardEvent): boolean {
		const surface = deps.surface();
		if (!surface) return false;
		const replayed = new KeyboardEvent('keydown', {
			key: event.key,
			code: event.code,
			ctrlKey: event.ctrlKey,
			shiftKey: event.shiftKey,
			altKey: event.altKey,
			metaKey: event.metaKey,
			bubbles: true,
			cancelable: true,
		});
		surface.dispatchEvent(replayed);
		return replayed.defaultPrevented;
	}

	/** Whatever this key is, it never reaches the field: the point of the prefix is that it
	 *  does not type. */
	function onCommand(event: KeyboardEvent): void {
		if (event.key === 'Escape' || matchesCommandPrefix(event)) {
			cancel();
			return;
		}
		const answered = replay(event);
		// A command that waits for a key of its own has just played the rising tones. The falling
		// ones on top of them would leave neither to be heard.
		if (!keyAwaited) deps.cue('released');
		if (!answered) {
			deps.announce(deps.t('game.typing_command_unknown', {
				key: spokenKeyName(event.key),
			}));
		}
	}

	function onKeydown(event: KeyboardEvent): void {
		if (keyAwaited || event.repeat || event.isComposing) return;
		if (!matchesCommandPrefix(event)) return;
		// Outside a text box every shortcut already works, so there is nothing to arm — and
		// arming there would let a bare board key act from a panel that deliberately ignores it.
		if (!isTypingTarget(event.target)) return;
		// A modal dialog answers only its own read-only queries (see the global key layer). The
		// prefix must not become a way around that, so it does not arm inside one.
		if (owningModalDialog(event.target)) return;
		event.preventDefault();
		event.stopPropagation();
		giveUp = takeNextKey({ origin: event.target as HTMLElement, onKey: onCommand, onLeave: cancel });
		deps.cue('armed');
		deps.announce(deps.t('game.typing_command_armed'));
	}

	document.addEventListener('keydown', onKeydown, true);

	return () => {
		giveUp?.();
		document.removeEventListener('keydown', onKeydown, true);
	};
}
