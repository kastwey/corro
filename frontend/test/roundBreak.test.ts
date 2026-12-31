import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import type { GameState, RoundBreak } from '../src/models.js';

/** The screen between rounds: results to read at one's own pace, a written countdown, and Ready. */

let RoundBreakScreen: typeof import('../src/roundBreak.js').RoundBreakScreen;
let screen: InstanceType<typeof RoundBreakScreen>;
let ready: number[];
let said: string[];
let answered: string[];
let closed: number;

before(async () => {
	setupDom();
	({ RoundBreakScreen } = await import('../src/roundBreak.js'));
});

beforeEach(() => {
	document.querySelectorAll('dialog[open]').forEach(d => (d as HTMLDialogElement).close());
	ready = []; said = []; answered = []; closed = 0;
	screen = new RoundBreakScreen({
		getMyPlayerId: () => 'me',
		ready: round => { ready.push(round); },
		announce: text => { said.push(text); },
		answer: text => { answered.push(text); },
		onClosed: () => { closed++; },
	});
});

const pauseOf = (over: Partial<RoundBreak> = {}): RoundBreak => ({
	round: 1, winnerIds: ['me'], startedAt: '', durationSeconds: 30, readyIds: [],
	rows: [{ memberIds: ['me'], points: 40, total: 40 }, { memberIds: ['b'], points: null, total: 5 }], ...over,
});
const stateOf = (roundBreak: RoundBreak | null, over: Partial<GameState> = {}): GameState => ({
	players: [
		{ id: 'me', name: 'Ana' }, { id: 'b', name: 'Berto' }, { id: 'bot', name: 'Nitro', isBot: true },
		{ id: 'out', name: 'Gone', isBankrupt: true },
	], roundBreak, ...over,
} as unknown as GameState);
const dialog = () => document.querySelector<HTMLDialogElement>('dialog.dialog-round-break[open]');
const button = () => dialog()!.querySelector<HTMLButtonElement>('.dialog-buttons button')!;

test('it opens as a page to read, on its title, with a real table of results', () => {
	screen.update(stateOf(pauseOf()));
	assert.equal(dialog()!.querySelector('[autofocus]')?.className, 'dialog-title');
	assert.equal(dialog()!.querySelector('[role="application"]'), null);
	const rows = [...dialog()!.querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent));
	assert.deepEqual(rows, [['Ana game.end_you', '40', '40'], ['Berto', 'game.round_break_no_points', '5']]);
	assert.ok(dialog()!.textContent!.includes('game.round_break_won_self'));
});

test('a game that keeps only totals has no empty column', () => {
	screen.update(stateOf(pauseOf({ winnerIds: [], rows: [{ memberIds: ['me'], total: 3 }] })));
	assert.equal(dialog()!.querySelectorAll('thead th').length, 2);
	assert.equal(dialog()!.querySelector('.end-screen__banner'), null);
});

test('ready is sent once; afterwards the button says who is missing, and bots are not', () => {
	screen.update(stateOf(pauseOf()));
	button().click();
	assert.deepEqual(ready, [1]);
	screen.update(stateOf(pauseOf({ readyIds: ['me'] })));
	assert.equal(button().getAttribute('aria-disabled'), 'true');
	assert.equal(button().hasAttribute('disabled'), false);
	const reason = document.getElementById(button().getAttribute('aria-describedby')!)!;
	assert.equal(reason.hidden, false);
	button().click();
	assert.deepEqual(ready, [1]);
	assert.deepEqual(answered, [reason.textContent]);
});

test('playing against bots alone, nobody else is waited for', () => {
	const state = stateOf(pauseOf());
	state.players = state.players.filter(p => p.id !== 'b');
	screen.update(state);
	assert.equal(dialog()!.querySelector<HTMLElement>('.round-break__waiting')!.hidden, true);
});

test('the countdown is written every second and spoken once, near the end', () => {
	screen.update(stateOf(pauseOf()));
	for (let left = 29; left >= 0; left--) screen.tick(left);
	assert.equal(said.length, 1);
	assert.equal(dialog()!.querySelector('.round-break__countdown')!.closest('[aria-live]'), null);
});

test('somebody else being ready does not open the screen again nor move the focus', () => {
	screen.update(stateOf(pauseOf()));
	button().focus();
	const table = dialog()!.querySelector('table');
	screen.update(stateOf(pauseOf({ readyIds: ['b'] })));
	assert.equal(dialog()!.querySelector('table'), table);
	assert.equal(document.activeElement, button());
});

test('it closes when the round starts, hands the focus to the game, and only then', () => {
	screen.update(stateOf(null));
	assert.equal(closed, 0);
	screen.update(stateOf(pauseOf()));
	screen.update(stateOf(null));
	assert.equal(dialog(), null);
	assert.equal(closed, 1);
	screen.tick(3);
	assert.deepEqual(said, []);
});

test('a match that ends meanwhile leaves its place to the end screen', () => {
	screen.update(stateOf(pauseOf()));
	screen.update(stateOf(pauseOf(), { isGameOver: true }));
	assert.equal(dialog(), null);
	assert.equal(closed, 0);
});
