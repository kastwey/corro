import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { game, play, record, type Game } from './helpers/chess.js';
import { ChessClockView, clockFace, spokenTime } from '../src/chessClock.js';
import type { ChessClockState } from '../src/models.js';

/** The clocks as a player meets them: figures to look at, a sentence to ask for and few warnings. */

before(() => { setupDom(); installFakeI18next('en'); });

const clock = (over: Partial<ChessClockState> = {}): ChessClockState =>
	({ whiteMs: 300_000, blackMs: 185_000, incrementMs: 0, runningSince: '2026-01-01T00:00:00Z', elapsedMs: 0, ...over });

function make(initial: ChessClockState | null, me = 'w') {
	document.body.innerHTML = '<div id="board"></div>';
	const g: Game = game({ me });
	g.state.chess!.clock = initial;
	const heard: string[] = [];
	let now = 1000;
	const view = new ChessClockView(document.getElementById('board')!, {
		getMyPlayerId: () => g.me,
		tSync: (key, vars) => (globalThis as any).window.i18next.t(key, vars),
		announceLater: text => heard.push(text),
		now: () => now,
	});
	view.update(g.state);
	const strip = () => document.querySelector<HTMLElement>('.chess-clocks');
	return {
		g, view, heard, strip,
		faces: () => [...document.querySelectorAll('.chess-clock__time')].map(face => face.textContent),
		pass: (ms: number) => { now += ms; view.refresh(); },
	};
}

test('time is written as a clock shows it and said in whole words', () => {
	assert.deepEqual([0, 1, 9_000, 245_000, 3_723_000].map(clockFace), ['0:00', '0:01', '0:09', '4:05', '1:02:03']);
	assert.equal(spokenTime(245_000, 'en'), '4 minutes and 5 seconds');
	assert.equal(spokenTime(61_000, 'es'), '1 minuto y 1 segundo');
	assert.equal(spokenTime(5_400_000, 'en'), '1 hour and 30 minutes');
	assert.equal(spokenTime(0, 'en'), '0 seconds');
});

test('without a clock nothing is drawn, said or answered', () => {
	const h = make(null);
	h.pass(5000);
	assert.equal(h.strip(), null);
	assert.equal(h.view.sentence(), null);
	assert.deepEqual(h.heard, []);
});

test('only the side to move spends time, from what the server had already counted', () => {
	const h = make(clock({ elapsedMs: 10_000 }));
	assert.deepEqual(h.faces(), ['4:50', '3:05']);
	h.pass(20_000);
	assert.deepEqual(h.faces(), ['4:30', '3:05']);
	assert.equal(h.view.sentence(), 'You have 4 minutes and 30 seconds left. Berto has 3 minutes and 5 seconds left.');
	assert.ok(document.querySelector('.chess-clock--white.chess-clock--running'));
	assert.equal(document.querySelector('.chess-clock--black.chess-clock--running'), null);

	// The same state again (a settings change repaints the board) must not give the time back.
	h.view.update(h.g.state);
	assert.deepEqual(h.faces(), ['4:30', '3:05']);
	h.pass(1_000_000);
	assert.deepEqual(h.faces(), ['0:00', '3:05'], 'and it never goes below zero');
});

test('the strip is read as sentences and its figures are left to the eye', () => {
	const h = make(clock());
	assert.equal(h.strip()!.getAttribute('aria-label'), 'Clocks');
	assert.equal(h.strip()!.getAttribute('aria-live'), null);
	assert.deepEqual([...h.strip()!.querySelectorAll('.sr-only')].map(line => line.textContent),
		['You have 5 minutes left.', 'Berto has 3 minutes and 5 seconds left.']);
	for (const part of h.strip()!.querySelectorAll('.chess-clock__name, .chess-clock__time')) {
		assert.equal(part.getAttribute('aria-hidden'), 'true');
	}
});

test('before both first moves the clocks stand still, and the answer says why', () => {
	const h = make(clock({ runningSince: null }));
	h.pass(60_000);
	assert.deepEqual(h.faces(), ['5:00', '3:05']);
	assert.match(h.view.sentence()!, /The clocks start once each player has made a move\.$/);
	assert.equal(document.querySelector('.chess-clock--running'), null);
});

test('a player is warned about their own last minute, once per warning', () => {
	const h = make(clock({ whiteMs: 62_000 }));
	h.pass(1_000);
	assert.deepEqual(h.heard, []);
	h.pass(1_000);
	assert.deepEqual(h.heard, ['You have 1 minute left.']);
	h.pass(1_000);
	h.pass(29_500);
	assert.equal(h.heard.length, 2);
	assert.equal(h.heard[1], 'You have 30 seconds left.');

	// A move gains time back over the limit: the same warning is not repeated.
	play(h.g, record('e2e4', 'e4', 'p'), h.g.state.chess!.fen);
	h.g.state.chess!.clock = clock({ whiteMs: 33_000, elapsedMs: 1 });
	h.view.update(h.g.state);
	h.pass(5_000);
	assert.equal(h.heard.length, 2);
	h.pass(18_500);
	assert.equal(h.heard[2], 'You have 10 seconds left.');
	assert.ok(document.querySelector('.chess-clock--white.chess-clock--urgent'));
});

test('a browser that was asleep says one warning, not three', () => {
	const h = make(clock({ whiteMs: 62_000 }));
	h.pass(55_000);
	assert.deepEqual(h.heard, ['You have 7 seconds left.']);
});

test('nobody is warned about the opponent, nor on arriving already short of time', () => {
	const rival = make(clock({ whiteMs: 62_000 }), 'b');
	rival.pass(40_000);
	assert.deepEqual(rival.heard, []);
	assert.match(rival.view.sentence()!, /^You have 3 minutes and 5 seconds left\. Ana has 22 seconds left\.$/);

	const back = make(clock({ whiteMs: 25_000 }));
	back.pass(1_000);
	assert.deepEqual(back.heard, []);
});

test('the end of the match stops the count, and the next match warns again', () => {
	const h = make(clock({ whiteMs: 62_000 }));
	h.pass(3_000);
	h.g.state.isGameOver = true;
	h.g.state.chess!.clock = clock({ whiteMs: 62_000, elapsedMs: 3_000 });
	h.view.update(h.g.state);
	h.pass(30_000);
	assert.deepEqual(h.faces(), ['0:59', '3:05']);

	const next = game();
	next.state.chess!.clock = null;
	h.view.update(next.state);
	assert.equal(h.strip()!.hidden, true);
});
