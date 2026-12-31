import test, { beforeEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { RaceBoard, ringPositions } from '../src/raceBoard.js';
import { TrackBoard } from '../src/trackBoard.js';
import { clockwise, TriviaBoard } from '../src/triviaBoard.js';
import { queryItems } from '../src/boardQueries.js';
import type { PopupMenuItem } from '../src/popupMenu.js';
import type { GameState } from '../src/models.js';

/**
 * The squares of the race, track and trivia boards on a phone: named buttons a swipe can read,
 * with the menu of each one; and silent cells under one cursor with a keyboard.
 */

const player = (id: string, name: string) => ({ id, name, token: 'star', color: '#e00', position: 0, money: 0, properties: [], releasePasses: 0 });
const base = { players: [player('A', 'Ana'), player('B', 'Berto')], bank: { money: 0 }, currentTurn: 'A', ownership: [], squares: [] };

const trackState = () => ({
	...base, gameType: 'track',
	trackBoard: { trackLength: 30, gridWidth: 6, effects: [{ from: 3, to: 12, kind: 'ladder' }] },
	track: { positions: [{ playerId: 'A', square: 4 }, { playerId: 'B', square: 0 }] },
}) as unknown as GameState;

const raceState = () => ({
	...base, gameType: 'race',
	raceBoard: {
		circuitLength: 68, corridorLength: 7, piecesPerPlayer: 4, safeSquares: [5],
		seats: [{ id: 'sa', color: '#e00', startSquare: 5, corridorEntry: 68 }, { id: 'sb', color: '#00e', startSquare: 39, corridorEntry: 34 }],
	},
	race: { seats: [
		{ playerId: 'A', seatId: 'sa', pieces: [{ location: 'circuit', square: 12 }, { location: 'home', square: 0 }] },
		{ playerId: 'B', seatId: 'sb', pieces: [{ location: 'home', square: 0 }] },
	] },
}) as unknown as GameState;

const triviaState = () => ({
	...base, gameType: 'trivia',
	triviaBoard: { spokeLength: 2, ring: Array.from({ length: 12 }, (_, k) => ({ category: Math.floor(k / 2), wedge: k % 2 === 0, rollAgain: false })),
		spokes: Array.from({ length: 6 }, (_, s) => [s, (s + 1) % 6]) },
	trivia: { players: [{ playerId: 'A', node: 'C', wedges: [] }, { playerId: 'B', node: 'R2', wedges: [] }], categoryCursors: [0, 0, 0, 0, 0, 0] },
}) as unknown as GameState;

let el: HTMLElement;
let spoken: string[];
let opened: { cell: HTMLElement; opener: HTMLElement }[];
let touch = true;

before(() => { setupDom(); installFakeI18next('en'); });
beforeEach(() => {
	touch = true;
	(globalThis as any).window.matchMedia = (query: string) => ({ matches: touch && query === '(pointer: coarse)' });
	document.body.innerHTML = '<div id="board"></div>';
	el = document.getElementById('board')!;
	spoken = [];
	opened = [];
});

const deps = (gs: GameState) => ({
	getGameState: () => gs,
	getMyPlayerId: () => 'A',
	announce: (text: string) => { spoken.push(text); },
	tSync: (key: string, vars?: Record<string, unknown>) => (globalThis as any).window.i18next.t(key, vars),
	openSquareMenu: (cell: HTMLElement, opener: HTMLElement) => { opened.push({ cell, opener }); },
});
const boards = {
	track: () => { const gs = trackState(); return { gs, board: new TrackBoard(el, deps(gs)) }; },
	race: () => { const gs = raceState(); return { gs, board: new RaceBoard(el, deps(gs)) }; },
	trivia: () => { const gs = triviaState(); return { gs, board: new TriviaBoard(el, deps(gs)) }; },
};
const byKey = (items: PopupMenuItem[], key: string) => {
	const item = items.find(i => i.actionKey === key);
	assert.ok(item, `the menu offers ${key}`);
	return item!;
};
const cells = (family: string) => [...el.querySelectorAll<HTMLElement>(`.${family}-cell`)];

for (const family of ['track', 'race', 'trivia'] as const) {
	test(`${family}: on a touch screen every square is a named button with its hint`, () => {
		const { gs, board } = boards[family]();
		board.update(gs);
		assert.ok(cells(family).length > 10);
		for (const cell of cells(family)) {
			assert.equal(cell.tagName, 'BUTTON');
			assert.ok(cell.id, 'the actions rotor needs an id');
			assert.ok(cell.getAttribute('aria-label'), `${cell.id} has a name`);
			assert.ok(!cell.hasAttribute('aria-hidden'));
			assert.equal(cell.getAttribute('aria-describedby'), 'square-touch-hint');
			assert.equal(cell.closest('[aria-hidden="true"]'), null, 'nothing above hides it');
		}
		assert.equal(new Set(cells(family).map(c => c.id)).size, cells(family).length, 'ids are unique');
	});

	test(`${family}: with a keyboard the squares stay silent cells`, () => {
		touch = false;
		const { gs, board } = boards[family]();
		board.update(gs);
		for (const cell of cells(family)) {
			assert.equal(cell.tagName, 'DIV');
			assert.equal(cell.getAttribute('aria-hidden'), 'true');
			assert.ok(!cell.hasAttribute('aria-label'));
		}
	});

	test(`${family}: the grid the property board left inline is cleared`, () => {
		// Regression: inline beats the stylesheet, so these boards were laid out on eleven columns
		// of the property board and ran off a phone.
		el.style.display = 'grid';
		el.style.gridTemplateColumns = 'repeat(11, 56px)';
		el.style.gridAutoRows = '56px';
		const { gs, board } = boards[family]();
		board.update(gs);
		assert.equal(el.style.display, '');
		assert.equal(el.style.gridTemplateColumns, '');
		assert.equal(el.style.gridAutoRows, '');
	});

	test(`${family}: a tap opens the menu of the square, and the focus will return to it`, () => {
		const { gs, board } = boards[family]();
		board.update(gs);
		const cell = cells(family)[3];
		cell.click();
		assert.equal(opened.length, 1);
		assert.equal(opened[0].cell, cell);
		assert.equal(opened[0].opener, cell);
		assert.deepEqual(spoken, [], 'the menu speaks for itself');
		assert.ok(board.squareMenu(cell).title);
		assert.ok(board.squareMenu(cell).items.length > 0);
	});

	test(`${family}: with a keyboard the menu key opens it for the square under the cursor`, () => {
		touch = false;
		const { gs, board } = boards[family]();
		board.update(gs);
		el.dispatchEvent(new (globalThis as any).window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		assert.equal(opened.length, 1);
		assert.ok(opened[0].cell.classList.contains('focused'));
		assert.equal(opened[0].opener, el);
		cells(family)[3].click();
		assert.equal(opened.length, 1, 'a plain click on a square does nothing with a mouse');
	});
}

test('track: a square says who stands on it, and the menu goes to my piece', () => {
	const { gs, board } = boards.track();
	board.update(gs);
	const mine = el.querySelector<HTMLElement>('[data-square="4"]')!;
	assert.match(mine.getAttribute('aria-label')!, /Ana's piece/);
	byKey(board.gameMenuItems(), 'focusMySquare').onSelect!();
	assert.equal(document.activeElement, mine);
	assert.deepEqual(spoken, [], 'the reader says the square it lands on');
});

test('track: the marked square follows my piece once it lands, without moving the focus', () => {
	const { gs, board } = boards.track();
	let drawn = 4;
	board.setDisplayPositionCallback(id => id === 'A' ? drawn : 0);
	board.update(gs);
	const read = el.querySelector<HTMLElement>('[data-square="20"]')!;
	read.focus();
	gs.track!.positions[0].square = 9;
	drawn = 6;
	board.update(gs);
	assert.equal(el.querySelector<HTMLElement>('.focused')!.dataset.square, '4', 'not while it walks');
	drawn = 9;
	board.update(gs);
	assert.equal(el.querySelector<HTMLElement>('.focused')!.dataset.square, '9');
	assert.equal(document.activeElement, read);
	assert.deepEqual(spoken, []);
});

test('race: my pieces are in the menu, and a destination is chosen with a tap', () => {
	const { gs, board } = boards.race();
	board.update(gs);
	const pieces = board.gameMenuItems().find(i => i.submenu)!.submenu!.items;
	assert.equal(pieces.length, 2);
	pieces[0].onSelect!();
	assert.ok((document.activeElement as HTMLElement).classList.contains('race-cell'));

	const picked: number[] = [];
	board.setMoveOptions([{ cursor: { zone: 'circuit', square: 15 }, pieceIndex: 0, label: 'Piece 1 to square 15' }], index => { picked.push(index); });
	const cell = el.querySelector<HTMLElement>('[data-square="15"]')!;
	assert.match(cell.getAttribute('aria-label')!, /Piece 1 to square 15/);
	cell.click();
	assert.deepEqual(picked, [0]);
	assert.equal(opened.length, 0, 'choosing does not open the menu as well');
	board.setMoveOptions(null, null);
	assert.doesNotMatch(cell.getAttribute('aria-label')!, /Piece 1/);
});

test('trivia: a landing is said in the name, chosen with a tap or from the game menu', () => {
	const { gs, board } = boards.trivia();
	board.update(gs);
	const picked: string[] = [];
	board.setMoveOptions(['R0', 'R4'], node => { picked.push(node); });
	const cell = el.querySelector<HTMLElement>('[data-node="R0"]')!;
	assert.match(cell.getAttribute('aria-label')!, /You can move here/);
	cell.click();
	byKey(board.squareMenu(cell).items, 'move').onSelect!();
	const destinations = board.gameMenuItems().find(i => i.submenu)!.submenu!.items;
	assert.equal(destinations.length, 2);
	destinations[1].onSelect!();
	assert.deepEqual(picked, ['R0', 'R0', 'R4']);

	board.setMoveOptions(null, null);
	assert.doesNotMatch(cell.getAttribute('aria-label')!, /You can move here/);
	assert.equal(board.squareMenu(cell).items.some(i => i.actionKey === 'move'), false);
	assert.equal(board.gameMenuItems().filter(i => i.submenu).length, 1, 'only the list of the pieces is left');
});

test('trivia: the menu answers what S and Shift+S answer', () => {
	const { gs, board } = boards.trivia();
	board.update(gs);
	byKey(board.gameMenuItems(), 'statusMine').onSelect!();
	byKey(board.gameMenuItems(), 'statusRivals').onSelect!();
	assert.equal(spoken.length, 2);
	assert.notEqual(spoken[0], spoken[1]);
});

test('the race ring stays a closed loop in as few columns as the screen has', () => {
	for (const n of [52, 68]) for (const max of [Infinity, 14, 11, 8]) {
		const ring = ringPositions(n, max);
		assert.equal(ring.length, n);
		assert.equal(new Set(ring.map(p => `${p.col},${p.row}`)).size, n, 'no two squares share a cell');
		assert.ok(Math.max(...ring.map(p => p.col)) <= max);
		ring.forEach((p, i) => {
			const next = ring[(i + 1) % n];
			assert.equal(Math.abs(p.col - next.col) + Math.abs(p.row - next.row), 1, `${i + 1} touches the next one`);
		});
	}
});

test('a query is a menu entry in the words of its key', () => {
	let ran = 0;
	const [item] = queryItems([{ actionKey: 'pile-d', labelKey: 'game.help', run: () => { ran++; } }], key => `<${key}>`);
	assert.equal(item.label, '<game.help>');
	assert.equal(item.actionKey, 'pile-d');
	item.onSelect!();
	assert.equal(ran, 1);
});

for (const [family, mine, cursor] of [
	['track', '4', 'Start. Off the board. Berto\'s piece'],
	['race', '12', /Square 5 of 68/],
	['trivia', 'C', /./],
] as const) {
	test(`${family}: the focus on the board itself goes to my square on a touch screen, and says the cursor on a keyboard`, () => {
		for (const onTouch of [true, false]) {
			touch = onTouch;
			document.body.innerHTML = '<div id="board"></div>';
			el = document.getElementById('board')!;
			spoken = [];
			const { gs, board } = boards[family]();
			board.update(gs);
			assert.equal(el.getAttribute('role'), onTouch ? 'group' : 'application');
			board.arrive(true);
			assert.deepEqual(spoken, [], 'never over a result');
			board.arrive(false);
			if (onTouch) {
				const focused = document.activeElement as HTMLElement;
				assert.equal(focused.dataset.square ?? focused.dataset.node, mine);
				assert.deepEqual(spoken, [], 'the screen reader reads the square it lands on');
			} else {
				assert.equal(spoken.length, 1);
				if (typeof cursor === 'string') assert.equal(spoken[0], cursor); else assert.match(spoken[0], cursor);
			}
		}
	});
}

const submenu = (items: PopupMenuItem[], label: string) => {
	const item = items.find(i => i.label === label);
	assert.ok(item?.submenu, `the menu has ${label}`);
	return item!.submenu!.items;
};

for (const [family, first, square] of [
	['track', /Berto's piece/, '0'],
	['race', /Ana|sa/, '12'],
	['trivia', /Ana's piece/, 'C'],
] as const) {
	test(`${family}: the game menu says where every piece is, and goes there`, () => {
		const { gs, board } = boards[family]();
		board.update(gs);
		const pieces = submenu(board.gameMenuItems(), 'Where the pieces are');
		assert.ok(pieces.length >= 2);
		const at = pieces.find(p => first.test(p.label));
		assert.ok(at, pieces.map(p => p.label).join(' | '));
		at!.onSelect!();
		const focused = document.activeElement as HTMLElement;
		assert.equal(focused.dataset.square ?? focused.dataset.node, square);
		assert.equal(focused.getAttribute('aria-label'), at!.label, 'the entry says what its square says');
	});
}

test('race: the barriers and the starts are in the game menu, and the menu of a square stays short', () => {
	const { gs, board } = boards.race();
	board.update(gs);
	const labels = () => board.gameMenuItems().map(i => i.label);
	assert.equal(labels().includes('Where the barriers are'), false, 'nothing to list yet');
	assert.equal(submenu(board.gameMenuItems(), 'Starts and corridor entrances').length, 4);

	gs.race!.seats[0].pieces = [{ location: 'circuit', square: 12 }, { location: 'circuit', square: 12 }] as any;
	board.update(gs);
	assert.equal(submenu(board.gameMenuItems(), 'Where the barriers are').length, 1);
	const cell = el.querySelector<HTMLElement>('[data-square="20"]')!;
	assert.deepEqual(board.squareMenu(cell).items.map(i => i.label), ['Move focus to one of my pieces']);
});

const nameOf = (selector: string) => el.querySelector<HTMLElement>(selector)!.getAttribute('aria-label')!;

test('race: a piece that is still walking is not said on the square it has not reached', () => {
	const { gs, board } = boards.race();
	let at = 12;
	board.setDisplayPositionCallback((seat, piece) => seat === 0 && piece === 0
		? { location: 'circuit', square: at } : { location: 'home', square: 0 }, () => at !== 15);
	board.update(gs);
	gs.race!.seats[0].pieces[0].square = 15;
	board.update(gs);
	assert.match(nameOf('[data-square="12"]'), /piece/i);
	assert.doesNotMatch(nameOf('[data-square="15"]'), /piece/i);
	at = 15;
	board.update(gs);
	assert.match(nameOf('[data-square="15"]'), /piece/i);
});

test('trivia: a piece that is still walking is not said on the square it has not reached', () => {
	const { gs, board } = boards.trivia();
	let at = 'C';
	board.setDisplayPositionCallback(id => id === 'A' ? at : 'R2', () => at !== 'R0');
	board.update(gs);
	gs.trivia!.players[0].node = 'R0';
	board.update(gs);
	assert.match(nameOf('[data-node="C"]'), /Ana/);
	assert.doesNotMatch(nameOf('[data-node="R0"]'), /Ana/);
	at = 'R0';
	board.update(gs);
	assert.match(nameOf('[data-node="R0"]'), /Ana/);
});

test('the square with the focus keeps its name until the piece has arrived', () => {
	const { gs, board } = boards.track();
	let walking = false;
	board.setDisplayPositionCallback(id => gs.track!.positions.find(p => p.playerId === id)!.square, () => walking);
	board.update(gs);
	const read = el.querySelector<HTMLElement>('[data-square="6"]')!;
	const before = read.getAttribute('aria-label');
	read.focus();
	walking = true;
	gs.track!.positions[0].square = 6;
	board.update(gs);
	assert.equal(read.getAttribute('aria-label'), before);
	walking = false;
	board.update(gs);
	assert.match(read.getAttribute('aria-label')!, /Ana/);
});

test('trivia: the menu says what the table waits for', () => {
	const { gs, board } = boards.trivia();
	board.update(gs);
	const ask = () => { spoken = []; byKey(board.gameMenuItems(), 'question').onSelect!(); return spoken[0]; };
	assert.equal(ask(), 'No question is waiting for an answer');
	gs.trivia!.pendingQuestion = { playerId: 'B', judgeId: 'A', questionId: 'q', category: 0, prompt: 'Capital of France?', choices: [] } as any;
	assert.match(ask(), /^Berto's .*question: Capital of France\?$/);
	(gs.trivia!.pendingQuestion as any).submitted = 'Paris';
	assert.match(ask(), /Capital of France\? Berto answers: Paris\. Waiting for Ana to judge\.$/);
	gs.trivia!.pendingQuestion = null as any;
	(gs.trivia as any).pendingJudgeSetup = true;
	assert.equal(ask(), 'Waiting for the host to choose a judge');
});

test('trivia: the landings go round the wheel, from twelve o\'clock and from the centre out', () => {
	const { gs } = boards.trivia();
	assert.deepEqual(clockwise(gs.triviaBoard!, ['R10', 'S3.1', 'R1', 'S0.2', 'C', 'R0', 'S0.1']),
		['C', 'S0.1', 'S0.2', 'R0', 'R1', 'S3.1', 'R10']);
});
