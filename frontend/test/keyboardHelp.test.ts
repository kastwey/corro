import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeI18next, setupDom } from './helpers/dom.js';
import { attachCommandPrefix } from '../src/commandPrefix.js';
import { describeShortcuts, type ShortcutOptions } from '../src/helpDialog.js';
import { createKeyboardHelp, describeCommonKeys } from '../src/keyboardHelp.js';
import { hasNumberedSquares, hiddenHelpCommands } from '../src/keys.js';
import { matchesShortcut } from '../src/shortcuts.js';
import { describePieceKey } from '../src/chessRules.js';

/** Alt+F1: every key says what it does, and does nothing else until Escape. */

const keyMap = JSON.parse(readFileSync(new URL('../../server/Config/keymap.json', import.meta.url), 'utf-8'));
const ALT_F1 = { key: 'F1', altKey: true };

beforeEach(() => {
	setupDom();
	installFakeI18next('en');
	document.body.innerHTML = '<main><div id="board" tabindex="0"></div><input id="box"></main>';
});

function make(family = 'property', extras: ShortcutOptions['extraShortcuts'] = [], matchStarted = true) {
	const spoken: string[] = [];
	const cues: string[] = [];
	/** Keys that got past the help to the page. */
	const acted: string[] = [];
	const board = document.getElementById('board')!;
	const main = document.querySelector('main')!;
	const onBoard = (event: Event) => { acted.push((event as KeyboardEvent).key); };
	main.addEventListener('keydown', onBoard);
	const help = createKeyboardHelp({
		mount: main,
		shortcuts: () => [
			...describeShortcuts(keyMap, {
				activeFamily: family, extraShortcuts: extras,
				hiddenCommands: hiddenHelpCommands(family), showNumberNav: hasNumberedSquares(family),
			}),
			...describeCommonKeys(family),
		],
		matchStarted: () => matchStarted,
		announce: text => { spoken.push(text); },
		cue: kind => { cues.push(kind); },
		goHome: () => board.focus(),
	});
	const strip = document.getElementById('keyboard-help')!;
	const press = (init: KeyboardEventInit) => {
		const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
		(document.activeElement ?? document.body).dispatchEvent(event);
		return event;
	};
	return { help, strip, board, spoken, cues, acted, press, last: () => spoken.at(-1) };
}

test('keys are explained and nothing acts, until Escape hands the focus back', () => {
	const h = make();
	h.board.focus();
	h.help.start();
	assert.equal(document.activeElement, h.strip);
	assert.equal(h.strip.getAttribute('role'), 'application', 'a reader in browse mode hands the letters over');
	assert.equal(h.strip.getAttribute('aria-label'),
		'Keyboard help on. Press a key to hear what it does, or Escape to leave.');
	assert.deepEqual([h.spoken, h.cues], [[], ['armed']], 'the focus says it, so nobody hears it twice');

	assert.equal(h.press({ key: 'c' }).defaultPrevented, true);
	assert.equal(h.last(), 'C: Announce your money.');
	assert.equal(h.strip.querySelector('.keyboard-help__answer')!.textContent, h.last(), 'on screen too');
	h.press({ key: 'Shift' });
	h.press({ key: 'c', repeat: true });
	assert.equal(h.spoken.length, 1, 'a modifier on its way and a key held down are not keys');
	h.press({ key: 'E', ctrlKey: true });
	assert.equal(h.last(), 'Ctrl + E: End your turn.');
	h.press({ key: '7', code: 'Digit7' });
	assert.equal(h.last(), '7: Jump to a square by typing its number.');
	h.press({ key: 'Tab', shiftKey: true });
	assert.equal(h.last(), 'Shift + Tab: Go to the previous control.');
	h.press({ key: '+' });
	assert.equal(h.last(), '+ is not a shortcut in this game.');
	h.press({ key: '/', code: 'Digit7', shiftKey: true });
	assert.equal(h.last(), 'Shift + 7 is not a shortcut in this game.');

	h.press({ key: 'Escape' });
	assert.equal(document.activeElement, h.board);
	assert.equal(h.strip.hidden, true);
	assert.equal(h.last(), 'Keyboard help off.');
	assert.deepEqual(h.cues, ['armed', 'released']);
	h.press({ key: 'Escape', repeat: true });
	assert.deepEqual(h.acted.filter(key => key !== 'Shift'), [], 'nor does Escape, held down, reach the game');
	h.acted.length = 0;
	document.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Escape' }));
	h.press({ key: 'c' });
	assert.deepEqual(h.acted, ['c'], 'and the keys play again');
});

test('Alt+F1 again leaves, to the board when what had the focus is gone', () => {
	const h = make();
	const button = document.createElement('button');
	document.querySelector('main')!.append(button);
	button.focus();
	h.help.start();
	button.remove();
	h.press(ALT_F1);
	assert.equal(document.activeElement, h.board);
	assert.equal(h.last(), 'Keyboard help off.');
});

test('it ends when something in the page takes the focus, but not when another window does', () => {
	const h = make();
	h.help.start();
	h.strip.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
	assert.equal(h.strip.hidden, false, 'the strip still has the focus of its page');
	h.press({ key: 't' });
	assert.match(h.last()!, /^T: /);

	document.getElementById('box')!.focus();
	assert.equal(h.strip.hidden, true);
	assert.equal(h.last(), 'Keyboard help off.');
	assert.equal(h.press({ key: 'c' }).defaultPrevented, false, 'what took it can be used at once');
});

test('Tab is explained, although the page keeps a focus trap of its own', async () => {
	const { FocusTrap } = await import('../src/focusTrap.js');
	const h = make();
	const trap = new FocusTrap({ getRoot: () => document.body, scopeToOpenModal: true });
	trap.activate();
	h.help.start();
	h.press({ key: 'Tab' });
	assert.equal(h.last(), 'Tab: Go to the next control.');
	assert.equal(document.activeElement, h.strip);
	trap.deactivate();
});

test('before the match, a key that will be the game’s own is not said to be nothing', () => {
	const h = make('shedding', [], false);
	h.help.start();
	h.press({ key: 's' });
	assert.equal(h.last(), 'S is not a shortcut until the match starts.');
	h.press({ key: 't' });
	assert.match(h.last()!, /^T: /);
});

test('a dialog that opened meanwhile hands the focus back to where the player was', () => {
	const h = make();
	h.board.focus();
	h.help.start();
	const dialogOpener = document.activeElement as HTMLElement; // what every dialog remembers
	document.getElementById('box')!.focus();
	assert.equal(h.last(), 'Keyboard help off.');
	dialogOpener.focus();
	assert.equal(document.activeElement, h.board);
});

test('a dialog that opened behind another window ends the help on the way back', () => {
	const h = make();
	h.help.start();
	// Without the keyboard, the page moves the focus and tells nobody until it comes back.
	const untold = (event: Event) => event.stopImmediatePropagation();
	window.addEventListener('focusout', untold, true);
	document.getElementById('box')!.focus();
	window.removeEventListener('focusout', untold, true);
	assert.equal(h.strip.hidden, true);
	assert.equal(h.press({ key: '5' }).defaultPrevented, false);
});

test('the menu key opens no menu when it is released either', () => {
	const h = make();
	h.help.start();
	h.press({ key: 'ContextMenu' });
	assert.equal(h.last(), "Menu key: Open the square's menu.");
	const menu = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
	h.strip.dispatchEvent(menu);
	assert.equal(menu.defaultPrevented, true);
});

test('the prefix for text boxes is explained, not armed', () => {
	const h = make();
	const detach = attachCommandPrefix({
		surface: () => h.board, announce: text => { h.spoken.push(text); }, cue: kind => { h.cues.push(kind); },
		t: (key, vars) => (globalThis as any).window.i18next.t(key, vars),
	});
	document.getElementById('box')!.focus();
	h.help.start();
	h.press({ key: ' ', ctrlKey: true, shiftKey: true });
	assert.deepEqual(h.spoken, ['Ctrl + Shift + Space: From a text box, use the next key as a shortcut.']);
	assert.deepEqual(h.cues, ['armed']);
	h.press({ key: 'Escape' });
	assert.equal(document.activeElement!.id, 'box');
	detach();
});

test('a shortcut of two keys explains the second one, once', () => {
	const t = (key: string, vars?: Record<string, unknown>) => (globalThis as any).window.i18next.t(key, vars);
	const h = make('chess', [
		{ keys: 'o', descKey: 'game.help_cmd_chess_go_to_piece', next: event => describePieceKey(event, t) },
	]);
	h.help.start();
	h.press({ key: 'o' });
	assert.match(h.last()!, /^O: Go to a piece/);
	h.press({ key: 'r' });
	assert.equal(h.last(), 'R, after O: Find your rook.');
	h.press({ key: 'o' });
	h.press({ key: 'Q', shiftKey: true });
	assert.equal(h.last(), "Shift + Q, after O: Find your opponent's queen.");
	h.press({ key: 'o' });
	h.press({ key: 't' });
	assert.match(h.last()!, /^T: /, 'a key that is no piece is explained by itself');
});

test('a hand of cards explains its own keys, and those of a list', () => {
	const h = make('shedding', [{ keys: 'shift + 0 – 9', descKey: 'game.help_cmd_shedding_number_jump_back' }]);
	h.help.start();
	h.press({ key: 'ArrowDown' });
	assert.equal(h.last(), 'Down arrow: Go to the next card.');
	h.press({ key: 'ArrowRight' });
	assert.equal(h.last(), "Right arrow: Go to the card's actions.");
	h.press({ key: 'ArrowUp', code: 'Numpad8' });
	assert.equal(h.last(), 'Up arrow: Go to the previous card.', 'the number pad without numbers');
	h.press({ key: '%', code: 'Digit5', shiftKey: true });
	assert.match(h.last()!, /^Shift \+ 5: /);
	h.press({ key: 'c' });
	assert.equal(h.last(), 'C is not a shortcut in this game.', 'the board of another family would answer it');
});

test('a numbered board reads the number each keyboard writes', () => {
	const h = make('race');
	h.help.start();
	h.press({ key: '1', code: 'Digit1', shiftKey: true }); // a French keyboard
	assert.match(h.last()!, /Jump to a square by typing its number\.$/);
	h.press({ key: '&', code: 'Digit1' });
	assert.equal(h.last(), '& is not a shortcut in this game.');
	h.press({ key: 'PageUp', code: 'Numpad9' });
	assert.equal(h.last(), 'Page up is not a shortcut in this game.');
});

test('the wheel of questions explains its own keys, and has no numbers to jump to', async () => {
	const { TriviaBoard } = await import('../src/triviaBoard.js');
	const h = make('trivia', TriviaBoard.prototype.helpShortcuts());
	h.help.start();
	for (const [init, expected] of [
		[{ key: 'e' }, 'E: Go to the centre.'],
		[{ key: 'c' }, 'C: Announce your piece and colour.'],
		[{ key: 'G', shiftKey: true }, 'Shift + G: Go to the previous square of that colour.'],
		[{ key: '4', code: 'Digit4' }, '4 is not a shortcut in this game.'],
	] as const) {
		h.press(init);
		assert.equal(h.last(), expected);
	}
});

test('every form a shortcut is written in is recognised', () => {
	const key = (init: KeyboardEventInit) => new window.KeyboardEvent('keydown', init);
	for (const [spec, init, expected] of [
		['shift + r / g / b / y', { key: 'G', shiftKey: true }, true],
		['r / g / b / y', { key: 'G', shiftKey: true }, false],
		['up/down', { key: 'ArrowUp' }, true],
		['right/left', { key: 'ArrowUp' }, false],
		['ranks', { key: '3', code: 'Digit3' }, true],
		['ranks', { key: '3', code: 'Numpad3' }, false],
		['ranks', { key: '9', code: 'Digit9' }, false],
		['shift+directions', { key: 'U', shiftKey: true }, true],
		['0 – 9', { key: '4', code: 'Numpad4' }, true],
		['0 – 9', { key: 'ArrowLeft', code: 'Numpad4' }, false],
		['space', { key: ' ' }, true],
		['ctrl+shift+a', { key: 'A', ctrlKey: true, shiftKey: true }, true],
		['ctrl+shift+a', { key: 'A', ctrlKey: true, shiftKey: true, altKey: true }, false],
	] as const) assert.equal(matchesShortcut(spec, key(init)), expected, `${spec} ${JSON.stringify(init)}`);
});
