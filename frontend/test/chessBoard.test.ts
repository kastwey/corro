import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { ChessBoard } from '../src/chessBoard.js';
import { attachCommandPrefix } from '../src/commandPrefix.js';
import { dialogManager } from '../src/dialogManager.js';
import { ANNOUNCED } from './helpers/chess.js';
import { game, play, record, type Game } from './helpers/chess.js';

/**
 * The chess board as a keyboard and touch surface: what each square and refusal says, how a piece
 * is picked up and played, and that a move never moves the focus or repeats the server's voice.
 */

before(() => { setupDom(); installFakeI18next('en'); });
beforeEach(() => {
	squareFirst = false;
	installFakeI18next('en');
	document.querySelectorAll('dialog').forEach(dialog => (dialog as HTMLDialogElement).close());
	(globalThis as any).window.matchMedia = () => ({ matches: false });
});

/** The reading order the player asked for; each test starts on the default. */
let squareFirst = false;

interface Harness extends Game {
	board: ChessBoard;
	el: HTMLElement;
	spoken: string[];
	sent: [string, number][];
	menus: { square: string; opener: HTMLElement }[];
	cues: string[];
	steps: () => number;
	last: () => string | undefined;
	/** Let the pending command settle, as the server's answer does. */
	settle: () => Promise<void>;
	update: () => void;
}

function make(options: Parameters<typeof game>[0] = {}): Harness {
	const g = game(options);
	document.getElementById('board')?.remove();
	const el = document.createElement('div');
	el.id = 'board';
	el.tabIndex = 0;
	document.body.appendChild(el);
	const spoken: string[] = [];
	const sent: [string, number][] = [];
	const release: (() => void)[] = [];
	const menus: Harness['menus'] = [];
	const cues: string[] = [];
	let steps = 0;
	const board = new ChessBoard(el, {
		getGameState: () => g.state,
		getMyPlayerId: () => g.me,
		announce: text => spoken.push(text),
		announceLater: text => spoken.push(text),
		tSync: (key, vars) => (globalThis as any).window.i18next.t(key, vars),
		onStep: () => { steps++; },
		onModeCue: kind => { cues.push(kind); },
		motionDisabled: () => true,
		squareFirst: () => squareFirst,
		openSquareMenu: (at, opener) => { menus.push({ square: at.dataset.square!, opener }); },
		commands: { move: (uci, ply) => { sent.push([uci, ply]); return new Promise<void>(resolve => release.push(resolve)); } },
	});
	el.addEventListener('focus', () => board.announceFocus());
	board.update(g.state);
	return Object.assign(g, {
		board, el, spoken, sent, menus, cues, steps: () => steps, last: () => spoken[spoken.length - 1],
		settle: async () => { release.splice(0).forEach(done => done()); await new Promise(resolve => setTimeout(resolve)); },
		update: () => board.update(g.state),
	});
}

const cell = (h: Harness, name: string) => h.el.querySelector<HTMLButtonElement>(`[data-square="${name}"]`)!;
const cursor = (h: Harness) => h.el.querySelector<HTMLElement>('.chess-square.focused')?.dataset.square;
const label = (h: Harness, name: string) => cell(h, name).getAttribute('aria-label');

function press(target: Element, key: string, init: KeyboardEventInit = {}): boolean {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
	target.dispatchEvent(event);
	return event.defaultPrevented;
}

/** Walk the cursor there without speaking, then activate it. */
function enter(h: Harness, name: string): void {
	h.board.setActiveIndex('abcdefgh'.indexOf(name[0]) + (Number(name[1]) - 1) * 8, false, false);
	press(h.el, 'Enter');
}

const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');

// ── The squares ─────────────────────────────────────────────────────────────

test('64 named buttons in reading order, none of them a tab stop or hidden', () => {
	const h = make();
	const cells = [...h.el.querySelectorAll<HTMLButtonElement>('button')];
	assert.equal(cells.length, 64);
	assert.deepEqual([cells[0], cells[63]].map(c => c.dataset.square), ['a8', 'h1']);
	assert.ok(cells.every(c => c.type === 'button' && c.tabIndex === -1 && !c.closest('[aria-hidden]') && !c.disabled));
	assert.equal(label(h, 'e2'), 'White pawn, e2.');
	assert.equal(label(h, 'e4'), 'Empty, e4.');
	assert.ok([...cells[0].children].every(child => child.getAttribute('aria-hidden') === 'true'));
	assert.equal(h.el.getAttribute('aria-label'), 'Chess board');
	assert.equal(h.el.getAttribute('data-i18n-attr:aria-label'), 'game.chess_board_label');
});

test('the property grid\'s inline columns are dropped', () => {
	const g = game();
	const el = document.createElement('div');
	el.style.display = 'grid';
	el.style.gridTemplateColumns = 'repeat(11, 1px)';
	document.body.appendChild(el);
	new ChessBoard(el, {
		getGameState: () => g.state, getMyPlayerId: () => g.me, announce: () => undefined, tSync: key => key,
		onStep: () => undefined, onModeCue: () => undefined, motionDisabled: () => true, squareFirst: () => false, openSquareMenu: () => undefined,
		commands: { move: () => Promise.resolve() },
	}).update(g.state);
	assert.equal(el.style.gridTemplateColumns, '');
	assert.equal(el.style.display, '');
	el.remove();
});

test('Black sees the board turned around, and the arrows follow the picture', () => {
	const h = make({ me: 'b' });
	assert.equal(h.el.querySelector<HTMLElement>('button')!.dataset.square, 'h1');
	assert.equal(cursor(h), 'e8');
	h.board.moveUp();
	assert.equal(h.last(), 'Black pawn, e7.');
	h.board.moveRight();
	assert.equal(h.last(), 'Black pawn, d7.');
	h.board.goToStart();
	assert.equal(cursor(h), 'h7', 'the leftmost square of the row, as drawn');
	press(h.el, 'End');
	assert.equal(cursor(h), 'a7');
});

test('the first focus says the colour I play; later ones only the square', () => {
	const h = make();
	h.el.focus();
	assert.equal(h.last(), 'You play White. White king, e1.');
	h.el.blur();
	h.el.focus();
	assert.equal(h.last(), 'White king, e1.');
});

test('the edge of the board is said instead of falling silent', () => {
	const h = make();
	assert.equal(h.board.moveDown(), true);
	assert.equal(h.last(), 'Edge of the board.');
	assert.equal(cursor(h), 'e1');
});

// ── Picking up and playing ──────────────────────────────────────────────────

test('Enter picks a piece up, naming its destinations, and Enter on one plays it', async () => {
	const h = make();
	enter(h, 'g1');
	assert.equal(h.last(), 'White knight on g1 picked up, 2 destinations: f3 and h3.');
	assert.equal(label(h, 'g1'), 'White knight, picked up, g1.');
	assert.equal(label(h, 'f3'), 'Legal destination, empty, f3.');
	assert.ok(cell(h, 'f3').classList.contains('chess-square--legal'));
	const before = h.spoken.length;
	enter(h, 'f3');
	assert.deepEqual(h.sent, [['g1f3', 0]]);
	assert.equal(h.spoken.length, before, 'the server tells the move, not the board');
	assert.equal(cursor(h), 'f3');
	await h.settle();
});

test('a second activation while the move travels sends nothing and says that it is still going', async () => {
	const h = make();
	enter(h, 'g1');
	enter(h, 'f3');
	enter(h, 'b1');
	assert.equal(h.last(), 'Your last move is still being sent. Wait a moment.');
	press(h.el, 'g');
	assert.equal(dialog(), null);
	assert.equal(h.spoken.length, 3);
	enter(h, 'c3');
	assert.equal(h.sent.length, 1);
	await h.settle();
	enter(h, 'b1');
	enter(h, 'c3');
	assert.equal(h.sent.length, 2);
	await h.settle();
});

test('my move is on the board before the server answers, and the answer changes nothing more', async () => {
	const h = make();
	enter(h, 'g1');
	const spoken = h.spoken.length;
	enter(h, 'f3');
	assert.equal(label(h, 'f3'), 'White knight, f3.');
	assert.equal(label(h, 'g1'), 'Empty, g1.');
	assert.ok(cell(h, 'f3').classList.contains('chess-square--last'));
	assert.equal(h.el.querySelector('.chess-square--held, .chess-square--legal'), null);
	assert.equal(h.steps(), 1);
	h.update();
	assert.equal(label(h, 'f3'), 'White knight, f3.', 'a state from before the move does not undo it');
	assert.equal(h.spoken.length, spoken, 'only the server says the move');

	play(h, record('g1f3', 'Nf3', 'n'), 'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1');
	h.update();
	await h.settle();
	assert.equal(label(h, 'f3'), 'White knight, f3.');
	assert.equal(cursor(h), 'f3');
	assert.equal(h.steps(), 1, 'one move, one step');
});

test('a move the server refuses, or never receives, goes back to its square', async () => {
	const h = make();
	h.el.focus();
	enter(h, 'g1');
	enter(h, 'f3');
	await h.settle();
	assert.equal(label(h, 'g1'), 'White knight, g1.');
	assert.equal(label(h, 'f3'), 'Empty, f3.');
	assert.equal(cursor(h), 'f3', 'the cursor stays where the player left it');
	h.el.blur();
	h.el.focus();
	assert.equal(h.last(), 'Empty, f3.', 'it is still the same match');
	enter(h, 'g1');
	assert.equal(h.last(), 'White knight on g1 picked up, 2 destinations: f3 and h3.');
});

test('while my move travels, the board answers as if it were already played', async () => {
	const h = make();
	enter(h, 'g1');
	enter(h, 'f3');
	press(h.el, 'd');
	assert.equal(h.last(), "It's not your turn");
	press(h.el, 'l');
	assert.equal(h.last(), ANNOUNCED);
	await h.settle();
});

test('Space acts like Enter and never reaches the dice, and a held key acts once', () => {
	const h = make();
	let leaked = 0;
	const listener = () => { leaked++; };
	document.addEventListener('keydown', listener);
	h.board.setActiveIndex(6, false, false);
	assert.equal(press(h.el, ' '), true);
	assert.match(h.last()!, /picked up/);
	press(h.el, 'Enter', { repeat: true });
	assert.match(h.last()!, /picked up/, 'an auto-repeat does not put it back');
	h.me = 'b';
	assert.equal(press(h.el, ' '), true, 'consumed off turn too');
	document.removeEventListener('keydown', listener);
	assert.equal(leaked, 0);
});

test('Escape or the same square puts the piece back; Escape is left alone with empty hands', () => {
	const h = make();
	enter(h, 'g1');
	assert.equal(press(h.el, 'Escape'), true);
	assert.equal(h.last(), 'White knight back on g1.');
	assert.equal(label(h, 'f3'), 'Empty, f3.');
	assert.equal(press(h.el, 'Escape'), false);
	enter(h, 'g1');
	enter(h, 'g1');
	assert.equal(h.last(), 'White knight back on g1.');
});

test('another piece of mine replaces the one in hand', () => {
	const h = make();
	enter(h, 'g1');
	enter(h, 'e2');
	assert.equal(h.last(), 'White pawn on e2 picked up, 2 destinations: e4 and e3.');
	assert.equal(label(h, 'g1'), 'White knight, g1.');
});

test('D with empty hands walks the pieces that can move', () => {
	const h = make();
	press(h.el, 'd');
	assert.equal(h.last(), 'White knight, g1.');
	press(h.el, 'd');
	assert.equal(h.last(), 'White pawn, a2.', 'around the end, in reading order');
});

test('D with a piece in hand cycles both ways and wraps', () => {
	const h = make();
	enter(h, 'g1');
	press(h.el, 'd');
	assert.equal(cursor(h), 'f3');
	press(h.el, 'd');
	assert.equal(cursor(h), 'h3');
	press(h.el, 'd');
	assert.equal(cursor(h), 'f3');
	press(h.el, 'D', { shiftKey: true });
	assert.equal(h.last(), 'Legal destination, empty, h3.');
	assert.equal(h.sent.length, 0, 'looking is not playing');
});

test('more destinations than anyone wants listed are counted', () => {
	const h = make({
		fen: '4k3/8/8/8/3Q4/8/8/4K3 w - - 0 1',
		legal: 'd4d1 d4d2 d4d3 d4d5 d4d6 d4d7 d4d8 d4a4 d4b4 d4c4',
	});
	enter(h, 'd4');
	assert.equal(h.last(), 'White queen on d4 picked up, 10 destinations.');
});

test('each refusal gives its own reason', () => {
	const h = make();
	enter(h, 'e4');
	assert.equal(h.last(), 'There is no piece on e4 to pick up.');
	enter(h, 'e7');
	assert.equal(h.last(), 'You cannot move the black pawn on e7: it belongs to your opponent.');
	enter(h, 'a1');
	assert.equal(h.last(), 'White rook on a1 has no legal move.');
	enter(h, 'g1');
	enter(h, 'g5');
	assert.equal(h.last(), 'White knight on g1 cannot move to g5.');
	assert.equal(label(h, 'g1'), 'White knight, picked up, g1.', 'still in hand');
	assert.equal(h.sent.length, 0);

	const off = make({ me: 'b' });
	enter(off, 'e7');
	assert.equal(off.last(), "It's not your turn");
	press(off.el, 'd');
	assert.equal(off.last(), "It's not your turn");

	h.state.chess!.outcome = 'agreement';
	enter(h, 'e2');
	assert.equal(h.last(), 'This match is over.');
});

test('in check, the refusals say so', () => {
	const h = make({
		fen: '4k3/8/8/4r3/8/8/P2N4/R3K3 w - - 0 1', inCheck: true, legal: 'd2e4:Ne4 e1d1:Kd1',
	});
	assert.equal(label(h, 'e1'), 'White king, in check, e1.');
	assert.ok(cell(h, 'e1').classList.contains('chess-square--check'));
	enter(h, 'a2');
	assert.equal(h.last(), 'You are in check, and the white pawn on a2 cannot answer it.');
	enter(h, 'd2');
	enter(h, 'f3');
	assert.equal(h.last(), 'You are in check, and that move does not answer it.');
});

test('a pinned piece is told why it may not go there', () => {
	const h = make({ fen: '4k3/8/8/4r3/8/8/4R3/4K3 w - - 0 1', legal: 'e2e3:Re3' });
	enter(h, 'e2');
	assert.equal(h.last(), 'White rook on e2 picked up, 1 destination: e3.');
	enter(h, 'a2');
	assert.equal(h.last(), 'That move would leave your king in check.');
});

test('a castling refused says which of its conditions fails', () => {
	const refusal = (fen: string, to: string, options: { inCheck?: boolean; me?: string } = {}) => {
		const king = options.me === 'b' ? 'e8' : 'e1';
		const h = make({ fen, legal: `${king}f${king[1]}`, ...options });
		enter(h, king);
		enter(h, to);
		assert.equal(h.sent.length, 0);
		return h.last();
	};
	const attacked = 'You cannot castle: the king would cross or land on an attacked square.';
	const moved = 'You can no longer castle on that side: the king or that rook has already moved, or the rook was captured.';
	assert.equal(refusal('4k3/8/8/4r3/8/8/8/R3K2R w KQ - 0 1', 'g1', { inCheck: true }), 'You cannot castle while you are in check.');
	assert.equal(refusal('4k3/8/8/8/8/8/8/R3K2R w Q - 0 1', 'g1'), moved);
	assert.equal(refusal('4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1', 'c1'),
		'You cannot castle: there are pieces between the king and the rook.', 'the knight on b1 is in the way of the rook');
	assert.equal(refusal('3rk3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'c1'), attacked);
	assert.equal(refusal('r3k2r/8/8/8/8/8/8/3RK3 b q - 0 1', 'c8', { me: 'b' }), attacked);
	assert.equal(refusal('r3k2r/8/8/8/8/8/8/3RK3 b q - 0 1', 'g8', { me: 'b' }), moved, 'White\'s rights are not Black\'s');
	assert.equal(refusal('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e3'), 'White king on e1 cannot move to e3.');
});

test('an en passant capture that exposes the king says so, though the FEN no longer names it', () => {
	const fen = '4k3/8/8/K2pP2r/8/8/8/8 w - - 0 2';
	const h = make({ fen, legal: 'e5e6', moves: [record('d7d5', 'd5', 'p', false)] });
	enter(h, 'e5');
	enter(h, 'd6');
	assert.equal(h.last(), 'That move would leave your king in check.');
	enter(h, 'f6');
	assert.equal(h.last(), 'White pawn on e5 cannot move to f6.');
	// A single step, or any other last move, leaves nothing to capture in passing.
	for (const last of [record('d6d5', 'd5', 'p', false), record('d8d5', 'Qd5', 'q', false)]) {
		const other = make({ fen, legal: 'e5e6', moves: [last] });
		enter(other, 'e5');
		enter(other, 'd6');
		assert.equal(other.last(), 'White pawn on e5 cannot move to d6.');
	}
});

test('captures, en passant and castling are told apart on their squares', () => {
	const h = make({
		fen: '4k3/8/8/3pP2p/8/8/8/4K2R w K d6 0 1', legal: 'e5d6:exd6 e5e6:e6 h1h5:Rxh5+ e1g1:O-O e1f1:Kf1',
	});
	enter(h, 'e5');
	assert.equal(label(h, 'd6'), 'Legal destination, empty, d6, captures the pawn en passant.');
	enter(h, 'h1');
	assert.equal(h.last(), 'White rook on h1 picked up, 1 destination: h5 capturing.');
	assert.equal(label(h, 'h5'), 'Legal capture, black pawn, h5.');
	assert.ok(cell(h, 'h5').classList.contains('chess-square--capture'));
	enter(h, 'e1');
	assert.equal(label(h, 'g1'), 'Legal destination, empty, g1, short castling.');
	assert.equal(label(h, 'f1'), 'Legal destination, empty, f1.');
});

// ── Touch and pointer ───────────────────────────────────────────────────────

test('a mouse click plays the same way and gives the focus back to the board', () => {
	const h = make();
	cell(h, 'g1').focus();
	cell(h, 'g1').click();
	assert.equal(document.activeElement, h.el);
	assert.deepEqual(h.spoken, ['White knight on g1 picked up, 2 destinations: f3 and h3.'], 'the click is not narrated twice');
	cell(h, 'f3').click();
	assert.deepEqual(h.sent, [['g1f3', 0]]);
});

test('on a touch screen the focus stays on the square', () => {
	(globalThis as any).window.matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)' });
	const h = make();
	cell(h, 'g1').focus();
	cell(h, 'g1').click();
	assert.equal(document.activeElement, cell(h, 'g1'));
	assert.match(h.last()!, /picked up/);
});

test('on a touch screen the focus on the board itself goes on to the square last visited', () => {
	(globalThis as any).window.matchMedia = () => ({ matches: true });
	const h = make();
	cell(h, 'g1').click();
	const spoken = h.spoken.length;
	h.board.announceFocus(true);
	assert.equal(document.activeElement, cell(h, 'g1'));
	assert.equal(h.spoken.length, spoken, 'the square is read by the screen reader, not said as well');
});

test('Enter on a focused square acts once, on that square', () => {
	const h = make();
	cell(h, 'b1').focus();
	assert.equal(press(cell(h, 'b1'), 'Enter'), true, 'the native click is suppressed');
	assert.equal(h.last(), 'White knight on b1 picked up, 2 destinations: a3 and c3.');
});

// ── After a move ────────────────────────────────────────────────────────────

test('a new state repaints in silence and moves neither the cursor nor the focus', () => {
	const h = make();
	h.el.focus();
	const spoken = h.spoken.length;
	play(h, record('e2e4', 'e4', 'p'), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
	h.update();
	assert.equal(h.spoken.length, spoken);
	assert.equal(cursor(h), 'e1');
	assert.equal(document.activeElement, h.el);
	assert.equal(label(h, 'e4'), 'White pawn, e4.');
	assert.ok(cell(h, 'e2').classList.contains('chess-square--last') && cell(h, 'e4').classList.contains('chess-square--last'));
	assert.equal(h.steps(), 1);
	h.update();
	assert.equal(h.steps(), 1, 'the same state again is not another move');
});

test('a capture has its own sound, so the hop is left out; joining mid-match is silent', () => {
	const h = make({ moves: [record('e2e4', 'e4', 'p')] });
	assert.equal(h.steps(), 0);
	play(h, { ...record('d7d5', 'd5', 'p', false), captured: 'p' }, h.state.chess!.fen);
	h.update();
	assert.equal(h.steps(), 0);
});

test('the next match at the table starts over, colours swapped', () => {
	const h = make({ moves: [record('e2e4', 'e4', 'p')] });
	h.el.focus();
	Object.assign(h.state.chess!, { whitePlayerId: 'b', blackPlayerId: 'w', moves: [] });
	h.update();
	assert.equal(cursor(h), 'e8');
	assert.equal(h.el.querySelector<HTMLElement>('button')!.dataset.square, 'h1');
	h.el.blur();
	h.el.focus();
	assert.equal(h.last(), 'You play Black. Black king, e8.');
});

// ── Dialogs ─────────────────────────────────────────────────────────────────

const PROMOTION = { fen: '2r3k1/1P6/8/8/8/8/8/6K1 w - - 0 1', legal: 'b7b8q b7b8r b7b8b b7b8n b7c8q b7c8r b7c8b b7c8n' };

test('a promotion asks for the piece; the answer sends the whole move', async () => {
	const h = make(PROMOTION);
	h.el.focus();
	enter(h, 'b7');
	assert.equal(h.last(), 'White pawn on b7 picked up, 2 destinations: b8 and c8 capturing.');
	enter(h, 'b8');
	assert.equal(dialog()!.querySelector('h2')!.textContent, 'Promotion on b8: choose a piece');
	const buttons = [...dialog()!.querySelectorAll('button')];
	assert.deepEqual(buttons.map(b => b.textContent), ['Queen', 'Rook', 'Bishop', 'Knight', 'Cancel']);
	const spoken = h.spoken.length;
	buttons[3].click();
	assert.deepEqual(h.sent, [['b7b8n', 0]]);
	assert.equal(dialog(), null);
	assert.equal(h.spoken.length, spoken, 'the returning focus does not talk over the move');
	await h.settle();
});

test('a piece chosen after the match moved on, or ended, promotes nothing and says why', () => {
	const stale = make(PROMOTION);
	enter(stale, 'b7');
	enter(stale, 'b8');
	stale.state.chess!.legalMoves = [];
	dialog()!.querySelector('button')!.click();
	assert.equal(stale.last(), '“b7b8q” is not a legal move now.');

	const over = make(PROMOTION);
	enter(over, 'b7');
	enter(over, 'b8');
	over.state.chess!.outcome = 'time';
	dialog()!.querySelector('button')!.click();
	assert.equal(over.last(), 'This match is over.');

	for (const h of [stale, over]) {
		assert.equal(h.sent.length, 0);
		assert.equal(h.steps(), 0);
		assert.match(label(h, 'b7')!, /^White pawn/);
	}
});

test('backing out of the promotion keeps the pawn in hand', () => {
	const h = make(PROMOTION);
	h.el.focus();
	enter(h, 'b7');
	enter(h, 'c8');
	dialog()!.querySelector('button')!.focus();
	(dialog()!.querySelectorAll('button')[4]).click();
	assert.equal(h.sent.length, 0);
	assert.equal(document.activeElement, h.el);
	assert.equal(label(h, 'b7'), 'White pawn, picked up, b7.');
	assert.equal(h.last(), 'Legal capture, black rook, c8, the pawn promotes.');
});

test('a resignation is confirmed without the board reading its square again', () => {
	const h = make();
	h.el.focus();
	h.board.moveUp();
	const button = document.body.appendChild(document.createElement('button'));
	button.focus();
	const spoken = h.spoken.length;
	h.board.expectQuietFocus();
	h.el.focus();
	assert.equal(h.spoken.length, spoken, 'the dialog handed the focus back in silence');
	button.focus();
	h.el.focus();
	assert.equal(h.last(), 'White pawn, e2.', 'only that once');
	button.remove();
});

async function typeMove(h: Harness, text: string): Promise<HTMLInputElement> {
	if (!dialog()) press(h.el, 'g');
	const input = dialog()!.querySelector('input')!;
	input.value = text;
	dialog()!.querySelector('form')!.dispatchEvent(new (globalThis as any).window.Event('submit', { cancelable: true }));
	await Promise.resolve();
	return input;
}

test('G takes a typed move and stays open, explaining, until it is a legal one', async () => {
	const h = make();
	h.el.focus();
	const input = await typeMove(h, 'Nd5');
	assert.equal(h.last(), '\u201cNd5\u201d is not a legal move now.');
	assert.ok(dialog());
	assert.equal(input.getAttribute('aria-invalid'), 'true');
	assert.equal(dialog()!.querySelector('#chess-typed-move-error')!.textContent, h.last());
	assert.match(input.getAttribute('aria-describedby')!, /^chess-typed-move-error /, 'the reason before the long hint');
	await typeMove(h, '  ');
	assert.equal(h.last(), 'Type a move first.');
	await typeMove(h, 'castle!');
	assert.equal(h.last(), '\u201ccastle!\u201d does not read as a move.');
	const spoken = h.spoken.length;
	await typeMove(h, 'nf3');
	assert.deepEqual(h.sent, [['g1f3', 0]]);
	assert.equal(dialog(), null);
	assert.equal(h.spoken.length, spoken);
	assert.equal(cursor(h), 'e1', 'the cursor stays where it was');
	await h.settle();
});

test('typed moves: which piece, which promotion, and off turn', async () => {
	const two = make({ fen: '4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1', legal: 'b1d2:Nbd2 f3d2:Nfd2' });
	await typeMove(two, 'Nd2');
	assert.equal(two.last(), '\u201cNd2\u201d could be the piece on b1 and f3. Type both squares instead.');
	dialogManager.close();
	const pawn = make(PROMOTION);
	await typeMove(pawn, 'b7b8');
	assert.equal(pawn.last(), 'That pawn promotes: add the piece at the end, Q, R, B or N.');
	dialogManager.close();
	const off = make({ me: 'b' });
	press(off.el, 'g');
	assert.equal(dialog(), null);
	assert.equal(off.last(), "It's not your turn");
});

test('H reads every move as a numbered table, or says there is none', () => {
	const h = make();
	press(h.el, 'h');
	assert.equal(h.last(), 'No moves have been played yet.');
	assert.equal(dialog(), null);
	const played = make({ moves: [record('e2e4', 'e4', 'p'), record('e7e5', 'e5', 'p', false), record('g1f3', 'Nf3', 'n')] });
	press(played.el, 'h');
	const rows = [...dialog()!.querySelectorAll('tbody tr')].map(row => row.textContent);
	assert.deepEqual(rows, ['1e4: pawn from e2 to e4.e5: pawn from e7 to e5.', '2Nf3: knight from g1 to f3.']);
	assert.equal(dialog()!.querySelector('[role="application"]'), null, 'a document to browse');
	dialogManager.close();
});

// ── Asking about the position ───────────────────────────────────────────────

test('S and Shift+S: colour, material, turn, check, bot strength and a waiting offer', () => {
	const h = make({ fen: '4k3/8/8/4r3/8/8/8/4K3 w - - 0 1', inCheck: true });
	h.state.players[1].botElo = 800;
	press(h.el, 's');
	assert.equal(h.last(), 'You play White, 5 points of material behind. It is your turn. You are in check.');
	h.state.chess!.drawOfferedBy = 'b';
	press(h.el, 'S', { shiftKey: true });
	assert.equal(h.last(), 'Berto plays Black, 5 points of material ahead. Approximate ELO 800. '
		+ 'It is your turn. You are in check. Berto offers a draw.');
});

test('S still answers from inside a dialog, but not from its text field', async () => {
	const h = make();
	press(h.el, 'g');
	const input = dialog()!.querySelector('input')!;
	const spoken = h.spoken.length;
	press(input, 's');
	assert.equal(h.spoken.length, spoken, 'the letter is being typed');
	press(dialog()!.querySelector('button')!, 's');
	assert.match(h.last()!, /^You play White/);
	dialogManager.close();
});

test('L asks for the server\'s sentence again', () => {
	const h = make();
	press(h.el, 'l');
	assert.equal(h.last(), 'No moves have been played yet.');
	const played = make({ moves: [record('g1f3', 'Nf3', 'n')] });
	press(played.el, 'l');
	assert.equal(played.last(), ANNOUNCED);
});

test('P, X, B, M and N answer about pieces and squares', () => {
	const h = make({ fen: '4k3/8/2n5/8/3P4/8/8/3RK3 w - - 0 1' });
	press(h.el, 'p');
	assert.equal(h.last(), 'White: king e1, rook d1, and pawn d4.');
	press(h.el, 'P', { shiftKey: true });
	assert.equal(h.last(), 'Black: king e8 and knight c6.');
	h.board.goToPrevPiece();
	assert.equal(h.last(), 'White rook, d1.');
	h.board.goToPrevPiece();
	assert.equal(h.last(), 'White pawn, d4.');
	press(h.el, 'x');
	assert.equal(h.last(), 'White pawn on d4, attacked by knight c6, defended by rook d1.');
	press(h.el, 'b');
	assert.equal(h.last(), 'd4 is a dark square.');
	h.board.goToMe();
	assert.equal(h.last(), 'White king, e1.');
	h.board.goToNextPiece();
	assert.equal(h.last(), 'Black king, e8.', 'around the end');
	h.board.setActiveIndex(56);
	press(h.el, 'x');
	assert.equal(h.last(), 'No piece attacks a8.');
});

const go = (h: Harness, name: string) => h.board.setActiveIndex('abcdefgh'.indexOf(name[0]) + (Number(name[1]) - 1) * 8, false, false);

test('X on a piece: attackers, defenders and a pin; on an empty square, both sides', () => {
	const h = make({ fen: '4r1k1/8/8/8/6b1/5N2/4N3/3QK3 w - - 0 1' });
	const asks = (name: string) => { go(h, name); press(h.el, 'x'); return h.last(); };
	assert.equal(asks('f3'), 'White knight on f3, attacked by bishop g4, nobody defends it.');
	assert.equal(asks('e2'), 'White knight on e2, attacked by rook e8, defended by king e1 and queen d1. It is pinned by rook e8, because it shields its king.');
	assert.equal(asks('g4'), 'Black bishop on g4, nobody attacks or defends this piece.');
	assert.equal(asks('e1'), 'White king on e1, nobody attacks this piece.', 'nothing defends a king');
	assert.equal(asks('d4'), 'White attacks d4 with queen d1 and knights e2 and f3.');
	installFakeI18next('es');
	assert.equal(asks('f3'), 'Caballo blanco de f3, bajo ataque de alfil g4, nadie la defiende.');
	assert.match(asks('e2')!, /^Caballo blanco de e2, .*\. La pieza está clavada por torre e8, porque cubre a su propio rey\.$/);
});

test('X with a piece in hand answers for the square it would land on, only where it may go', () => {
	const h = make({ fen: '4k3/8/3p4/8/8/3P1N2/8/4K3 w - - 0 1', legal: 'f3e5 f3d4 f3g1' });
	enter(h, 'f3');
	go(h, 'e5');
	press(h.el, 'x');
	assert.equal(h.last(), 'White knight, if moved to e5, attacked by pawn d6, nobody defends it.');
	press(h.el, 'X', { shiftKey: true });
	assert.equal(h.last(), 'White knight, if moved to e5, defending pawn d3.');
	go(h, 'c5');
	press(h.el, 'x');
	assert.equal(h.last(), 'Black attacks c5 with pawn d6.', 'not a destination: the board as it stands');
	assert.equal(h.sent.length, 0);
	press(h.el, 'Escape');
	assert.equal(h.last(), 'White knight back on f3.', 'asking keeps it in hand');
});

test('a line opened by the piece in hand counts against it', () => {
	const h = make({ fen: '3rk3/8/8/3p4/3P4/8/8/3RK3 w - - 0 1', legal: 'd1d3 d1b1' });
	enter(h, 'd1');
	go(h, 'd3');
	press(h.el, 'X', { shiftKey: true });
	assert.equal(h.last(), 'White rook, if moved to d3, defending pawn d4.');
	const king = make({ fen: '4k3/8/8/8/r7/3K4/8/8 w - - 0 1', legal: 'd3d2' });
	enter(king, 'd3');
	go(king, 'd2');
	press(king.el, 'x');
	assert.equal(king.last(), 'White king, if moved to d2, nobody attacks this piece.');
});

test('X knows a pawn that advances two squares can be taken en passant', () => {
	const h = make({ fen: '4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1', legal: 'e2e3 e2e4' });
	enter(h, 'e2');
	go(h, 'e4');
	press(h.el, 'x');
	assert.equal(h.last(), 'White pawn, if moved to e4, attacked by pawn d4, nobody defends it.');
	const passed = make({ fen: '4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 1', moves: [record('e7e5', 'e5', 'p', false)] });
	go(passed, 'd5');
	press(passed.el, 'X', { shiftKey: true });
	assert.equal(passed.last(), 'White pawn on d5, attacking pawn e5.');
});

test('Shift+X: what a piece attacks and defends, nothing at all, an empty square and a promotion', () => {
	const h = make({ fen: '2r3k1/1P6/8/4p3/8/5N2/3P4/6K1 w - - 0 1', legal: 'b7c8q b7c8n' });
	const asks = (name: string) => { go(h, name); press(h.el, 'X', { shiftKey: true }); return h.last(); };
	assert.equal(asks('f3'), 'White knight on f3, attacking pawn e5, defending pawn d2.');
	assert.equal(asks('d2'), 'White pawn on d2, attacking and defending no other piece.');
	assert.equal(asks('a4'), 'There is no piece on a4.');
	enter(h, 'b7');
	assert.equal(asks('c8'), 'The pawn promotes on c8, so what it attacks depends on the piece you choose.');
	press(h.el, 'x');
	assert.equal(h.last(), 'White pawn, if moved to c8, nobody attacks or defends this piece.');
});

test('U, I, J and K walk the diagonals as drawn, for either side', () => {
	const h = make({ fen: '4k3/8/8/8/8/8/8/4K3 w - - 0 1' });
	go(h, 'd4');
	const walk = (keys: string) => [...keys].map(key => { press(h.el, key); return cursor(h); });
	assert.deepEqual(walk('uikj'), ['c5', 'd6', 'e5', 'd4']);
	assert.equal(h.last(), 'Empty, d4.');
	go(h, 'a8');
	assert.equal(press(h.el, 'u'), true);
	assert.equal(h.last(), 'Edge of the board.');
	assert.equal(cursor(h), 'a8');
	const black = make({ me: 'b' });
	go(black, 'd4');
	press(black.el, 'u');
	assert.equal(cursor(black), 'e3');
});

test('Shift and a direction runs to the next piece, or to the edge', () => {
	const h = make({ fen: '4k3/6b1/8/8/3P4/8/8/4K3 w - - 0 1' });
	const run = (from: string, key: string) => {
		go(h, from);
		const spoken = h.spoken.length;
		assert.equal(press(h.el, key, { shiftKey: true }), true);
		assert.equal(h.spoken.length, spoken + 1, 'one line');
		return [cursor(h), h.last()];
	};
	assert.deepEqual(run('d4', 'I'), ['g7', '2 empty squares, then black bishop, g7.']);
	assert.deepEqual(run('e5', 'I'), ['g7', '1 empty square, then black bishop, g7.']);
	assert.deepEqual(run('f6', 'I'), ['g7', 'Black bishop, g7.']);
	assert.deepEqual(run('d4', 'U'), ['a7', '3 empty squares to the edge: empty, a7.']);
	assert.deepEqual(run('g7', 'I'), ['h8', '1 empty square to the edge: empty, h8.']);
	assert.deepEqual(run('h8', 'I'), ['h8', 'Edge of the board.']);
	assert.deepEqual(run('d1', 'ArrowUp'), ['d4', '2 empty squares, then white pawn, d4.']);
	assert.deepEqual(run('d4', 'ArrowDown'), ['d1', '3 empty squares to the edge: empty, d1.']);
	assert.deepEqual(run('d4', 'J'), ['a1', '3 empty squares to the edge: empty, a1.']);
	assert.deepEqual(run('d4', 'K'), ['g1', '3 empty squares to the edge: empty, g1.']);
	assert.deepEqual(run('d4', 'ArrowLeft'), ['a4', '3 empty squares to the edge: empty, a4.']);
	assert.deepEqual(run('d4', 'ArrowRight'), ['h4', '4 empty squares to the edge: empty, h4.']);
	go(h, 'd4');
	assert.equal(press(h.el, 'ArrowUp'), false, 'the plain arrows are the engine\'s');
});

test('modified chords are left to the browser and the engine', () => {
	const h = make();
	for (const key of ['d', 'h', 'l', 's', 'p', 'g', 'x', 'u', 'i', 'j', 'k', 'ArrowUp', 'r', 'v', 'a', 'e', 'l']) {
		assert.equal(press(h.el, key, { ctrlKey: true }), false, key);
	}
	assert.equal(press(h.el, '4', { code: 'Digit4', ctrlKey: true }), false, 'a browser tab');
	assert.equal(h.spoken.length, 0);
});

test('every key the board answers is in the shortcuts help, in both languages', () => {
	const h = make();
	for (const lang of ['es', 'en'] as const) {
		installFakeI18next(lang);
		for (const shortcut of h.board.helpShortcuts()) {
			assert.notEqual((globalThis as any).window.i18next.t(shortcut.descKey), shortcut.descKey, shortcut.keys);
		}
	}
	const documented = new Set(h.board.helpShortcuts().map(s => s.keys));
	for (const key of ['enter', 'space', 'd', 'shift+d', 'escape', 'g', 'l', 'h', 's', 'shift+s', 'p', 'shift+p', 'x', 'shift+x', 'b', 'end',
		'u', 'i', 'j', 'k', 'shift+directions', 'r', 'shift+r', 'ranks', 'shift+ranks', 'v', 'a', 'o', 'e', 'shift+e', 'shift+l', 'shift+f10', 'contextmenu']) {
		assert.ok(documented.has(key), key);
	}
	const { next } = h.board.helpShortcuts().find(shortcut => shortcut.keys === 'o')!;
	assert.equal(next!(new window.KeyboardEvent('keydown', { key: 'N' })), 'Find your knight', 'O waits for a piece');
	assert.equal(next!(new window.KeyboardEvent('keydown', { key: 'z' })), null);
});

test('a player who asks for the square first hears it first, everywhere', () => {
	squareFirst = true;
	const h = make();
	h.el.focus();
	assert.equal(h.last(), 'You play White. e1, white king.');
	assert.equal(label(h, 'e4'), 'e4, empty.', 'the name is not capitalized');
	enter(h, 'g1');
	assert.equal(label(h, 'f3'), 'f3, empty, legal destination.');
	assert.equal(label(h, 'g1'), 'g1, white knight, picked up.');

	// Changed in the middle of a match, with a piece in hand.
	squareFirst = false;
	h.update();
	assert.equal(label(h, 'f3'), 'Legal destination, empty, f3.');
	assert.equal(label(h, 'g1'), 'White knight, picked up, g1.');
});

const MIDDLEGAME = 'r4rk1/ppp2ppp/8/3qp3/3P4/5N2/PP3PPP/R4RK1 w - - 0 1';

test('R and Shift+R read a whole line as drawn, and the numbers read any of them', () => {
	const h = make({ fen: MIDDLEGAME });
	const asks = (key: string, init: KeyboardEventInit = {}) => { assert.ok(press(h.el, key, init)); return h.last(); };
	const number = (digit: number, shiftKey = false) => asks(shiftKey ? '!' : '&', { code: `Digit${digit}`, shiftKey });
	go(h, 'f4');
	assert.equal(asks('r'), 'Rank 4: empty a4 to c4, white pawn d4, empty e4 to h4.');
	assert.equal(asks('R', { shiftKey: true }), 'File f: white rook f1, white pawn f2, white knight f3, empty f4 to f6, black pawn f7, black rook f8.');
	assert.equal(number(6), 'Rank 6, empty.');
	assert.equal(number(7), 'Rank 7: black pawns a7 to c7, empty d7 and e7, black pawns f7 to h7.');
	assert.equal(number(2), 'Rank 2: white pawn a2, white pawn b2, empty c2 to e2, white pawns f2 to h2.');
	assert.equal(number(3, true), 'File c: empty c1 to c6, black pawn c7, empty c8.');
	assert.equal(cursor(h), 'f4', 'asking never moves the cursor');
	const before = h.spoken.length;
	press(h.el, '4', { code: 'Numpad4' });
	press(h.el, '9', { code: 'Digit9' });
	assert.equal(h.spoken.length, before, 'the number pad belongs to the screen reader');

	const empty = make({ fen: '4k3/8/8/8/8/8/8/4K3 w - - 0 1' });
	press(empty.el, '!', { code: 'Digit1', shiftKey: true });
	assert.equal(empty.last(), 'File a, empty.');
});

test('Black hears each line from their own side of the board, and Spanish has its own words', () => {
	installFakeI18next('es');
	const h = make({ fen: MIDDLEGAME, me: 'b' });
	press(h.el, '4', { code: 'Digit4' });
	assert.equal(h.last(), 'Fila 4: vacías de h4 a e4, peón blanco d4, vacías de c4 a a4.');
	press(h.el, '!', { code: 'Digit4', shiftKey: true });
	assert.equal(h.last(), 'Columna d: vacías de d8 a d6, dama negra d5, peón blanco d4, vacías de d3 a d1.');
});

const overview = () => {
	const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
	const sections: Record<string, string[]> = {};
	let current: string[] = [];
	dialog.querySelectorAll('.chess-overview > *').forEach(node => {
		if (node.tagName === 'H3') sections[node.textContent!] = current = [];
		else current.push(node.textContent!);
	});
	return sections;
};

test('V opens the position by areas, my side first and every rank at the end', () => {
	const h = make({ fen: MIDDLEGAME });
	assert.ok(press(h.el, 'v'));
	const sections = overview();
	assert.deepEqual(Object.keys(sections), ['Kings', 'Pawns', 'Centre', 'Open files', 'Rank by rank']);
	assert.deepEqual(sections.Kings, [
		'White king on g1, next to rook f1 and pawns f2, g2, and h2.',
		'Black king on g8, next to rook f8 and pawns f7, g7, and h7.',
	]);
	assert.deepEqual(sections.Pawns, ['White: a2, b2, d4, f2, g2, and h2.', 'Black: a7, b7, c7, e5, f7, g7, and h7.']);
	assert.deepEqual(sections.Centre, ['Black queen d5, black pawn e5.', 'White pawn d4, empty e4.']);
	assert.deepEqual(sections['Open files'], ['None, there are pawns on every file.']);
	assert.equal(sections['Rank by rank'].length, 8);
	assert.match(sections['Rank by rank'][0], /^Rank 8: black rook a8, /);
	assert.equal(h.sent.length, 0);
});

test('the overview: bare kings, a rival at the king’s side, open files and the board from Black', () => {
	installFakeI18next('es');
	const h = make({ fen: '8/8/8/3p4/8/4k3/4R3/4K3 b - - 0 1', me: 'b' });
	h.board.openOverview();
	const sections = overview();
	assert.deepEqual(sections['Los reyes'], [
		'Rey negro en e3, sin piezas de su color al lado. A su lado, del bando blanco: torre e2.',
		'Rey blanco en e1, junto a torre e2.',
	]);
	assert.deepEqual(sections['Los peones'], ['Negras: d5.', 'Blancas, sin peones.']);
	assert.deepEqual(sections['El centro'], ['Vacías e4 y d4.', 'Vacía e5, peón negro d5.']);
	assert.match(sections['Columnas abiertas'][0], /^Sin ningún peón: a, b, c, e, f, g\b.* h\.$/, 'the joining word follows the page, not this fake');
	assert.equal(sections['Fila a fila'][0], 'Fila 1: vacías de h1 a f1, rey blanco e1, vacías de d1 a a1.');
});

// ── How far a piece gets, and going to the pieces mentioned ─────────────────

/** A black queen on a5 with a rook to take above, its own pieces beside it and a free diagonal. */
const QUEEN = 'R3k3/8/8/q2p4/p7/8/8/4K3 b - - 0 1';
const menuLabels = () => [...document.querySelectorAll('.popup-menu [role^="menuitem"]')].map(item => item.textContent);

test('A says how far a queen gets, line by line: captures first, shut lines last', () => {
	const h = make({ fen: QUEEN });
	go(h, 'a5');
	press(h.el, 'a');
	assert.equal(h.last(), 'Black queen on a5. Up, as far as a8, where there is a white rook. '
		+ 'Down and to the right, as far as e1, where there is the white king. Up and to the right, as far as d8. '
		+ 'Right, as far as c5, because there is a black pawn on d5. '
		+ 'Down, no way through, because there is a black pawn on a4.');
	installFakeI18next('es');
	press(h.el, 'a');
	assert.match(h.last()!, /Arriba, hasta a8, donde hay una torre blanca\. .*Abajo, sin paso, porque en a4 hay un peón negro\.$/);
});

test('A follows the picture for Black, and answers for the piece in hand where it would land', () => {
	const black = make({ fen: QUEEN, me: 'b' });
	go(black, 'a5');
	press(black.el, 'a');
	assert.match(black.last()!, /^Black queen on a5\. Down, as far as a8, where/);
	const h = make({ fen: '4k3/8/8/8/8/8/8/R3K3 w - - 0 1', legal: 'a1a3' });
	enter(h, 'a1');
	go(h, 'a3');
	press(h.el, 'a');
	assert.match(h.last()!, /^White rook, if moved to a3\. Up, as far as a8\./);
});

test('A for the pieces that do not run along lines', () => {
	const h = make({ fen: '4k3/8/8/3p4/4P3/6n1/4r3/4K2R w - - 0 1' });
	const asks = (name: string) => { go(h, name); press(h.el, 'a'); return h.last(); };
	assert.equal(asks('g3'), 'Black knight on g3. It can capture rook h1 and pawn e4. It can go to f5, h5, and f1.');
	assert.equal(asks('e4'), 'White pawn on e4. It can capture pawn d5. It can go to e5.');
	assert.equal(asks('e1'), 'White king on e1. It can go to d1.', 'the knight guards the rook on e2 and f1');
	assert.equal(asks('b6'), 'There is no piece on b6.');
	const corner = make({ fen: '4k3/8/8/8/8/1p6/1P6/K7 w - - 0 1' });
	go(corner, 'b2');
	press(corner.el, 'a');
	assert.equal(corner.last(), 'White pawn on b2. It cannot go anywhere.');
	const pinned = make({ fen: '4r1k1/8/8/8/8/8/4N3/4K3 w - - 0 1' });
	go(pinned, 'e2');
	press(pinned.el, 'a');
	assert.match(pinned.last()!, /^White knight on e2\. It is pinned by rook e8/);
	const promoting = make(PROMOTION);
	enter(promoting, 'b7');
	go(promoting, 'c8');
	press(promoting.el, 'a');
	assert.equal(promoting.last(), 'The pawn promotes on c8, so how far it gets depends on the piece you choose.');
});

test('E goes to the only piece mentioned, and Shift+E back to where the visit began', () => {
	const h = make({ fen: '4k3/8/8/8/r7/8/8/R3K3 w - - 0 1' });
	press(h.el, 'e');
	assert.equal(h.last(), 'The last thing you heard about the board mentions no other piece.');
	press(h.el, 'E', { shiftKey: true });
	assert.equal(h.last(), 'You have not jumped to another piece, so there is nowhere to go back to.');
	go(h, 'a4');
	press(h.el, 'x');
	press(h.el, 'e');
	assert.equal(h.last(), 'White rook, a1.');
	assert.equal(cursor(h), 'a1');
	press(h.el, 'x'); // attacked by the rook on a4, defended by nobody
	press(h.el, 'e');
	assert.equal(cursor(h), 'a4');
	press(h.el, 'E', { shiftKey: true });
	assert.equal(cursor(h), 'a4', 'the visit began here');
	assert.equal(h.last(), 'You are already on the square where you began.');
	go(h, 'e1');
	press(h.el, 'p');
	press(h.el, 'l', { shiftKey: true });
	assert.equal(h.last(), 'No moves have been played yet.');
});

test('E with several pieces opens a menu in the order they were heard', () => {
	const h = make({ fen: QUEEN });
	go(h, 'a5');
	press(h.el, 'a');
	press(h.el, 'e');
	assert.deepEqual(menuLabels(), ['White rook, a8', 'White king, e1', 'Black pawn, d5', 'Black pawn, a4']);
	press(document.activeElement!, 'Escape');
	assert.equal(document.querySelector('.popup-menu'), null);
	assert.equal(h.last(), 'Black queen, a5.', 'dismissed: where the cursor still is');
	press(h.el, 'e');
	press(document.activeElement!, 'End');
	press(document.activeElement!, 'Enter');
	assert.equal(h.last(), 'Black pawn, a4.');
	assert.equal(document.activeElement, h.el);
	press(h.el, 'e');
	press(document.activeElement!, 'Enter');
	assert.equal(cursor(h), 'a8', 'from one to the next without asking again');
	press(h.el, 'E', { shiftKey: true });
	assert.equal(h.last(), 'Black queen, a5.');
});

test('on a touch screen the menu of the pieces mentioned has a way out', () => {
	(globalThis as any).window.matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)' });
	const h = make({ fen: QUEEN });
	go(h, 'a5');
	const items = h.board.squareMenuItems();
	items.find(item => item.actionKey === 'reach')!.onSelect!();
	items.find(item => item.actionKey === 'mentioned')!.onSelect!();
	assert.equal(menuLabels().at(-1), 'Close menu');
	const close = [...document.querySelectorAll<HTMLElement>('.popup-menu [role="menuitem"]')].at(-1)!;
	close.click();
	assert.equal(document.querySelector('.popup-menu'), null);
	assert.equal(document.activeElement, cell(h, 'a5'));
});

test('the last move and the state of each side are in the menu too, in the words of their keys', () => {
	const h = make();
	play(h, record('e2e4', 'e4', 'p'), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
	h.update();
	const items = h.board.queryMenuItems();
	assert.deepEqual(items.map(item => item.label),
		['Hear the last move again', 'Your colour and material, whose turn it is and check', 'The same for your opponent']);
	[['l', {}], ['s', {}], ['S', { shiftKey: true }]].forEach(([key, init], index) => {
		press(h.el, key as string, init as KeyboardEventInit);
		const byKey = h.last();
		const before = h.spoken.length;
		items[index].onSelect!();
		assert.equal(h.spoken.length, before + 1);
		assert.equal(h.last(), byKey);
	});
});

test('a whole rank mentions every piece on it, even a row of pawns said by its ends', () => {
	const h = make();
	press(h.el, '2', { code: 'Digit2' });
	press(h.el, 'e');
	assert.equal(menuLabels().length, 8);
	press(document.activeElement!, 'Escape');
});

test('a move just played is what was mentioned; a piece gone from under the menu is not visited', () => {
	const h = make();
	go(h, 'e1');
	press(h.el, 'p');
	press(h.el, 'e');
	const pawn = [...document.querySelectorAll<HTMLElement>('.popup-menu button')].find(item => item.textContent === 'White pawn, e2')!;
	play(h, record('e2e4', 'e4', 'p'), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
	h.update();
	pawn.click();
	assert.equal(h.last(), 'The piece that was on e2 is no longer there.');
	press(h.el, 'e');
	assert.equal(h.last(), 'White pawn, e4.');
});

test('a piece in hand stays there while it goes to what it can capture', () => {
	const h = make({ fen: '4k3/8/8/8/p7/8/8/R3K3 w - - 0 1', legal: 'a1a2 a1a3 a1a4' });
	enter(h, 'a1');
	press(h.el, 'e');
	assert.equal(h.last(), 'Legal capture, black pawn, a4.');
	press(h.el, 'Enter');
	assert.deepEqual(h.sent, [['a1a4', 0]]);
});

test('Shift+L: the lines a move opened and closed, mine first, and the pieces to go to', () => {
	const h = make({ fen: '4k3/6p1/8/8/8/2N5/1B6/3RK3 w - - 0 1' });
	const lines = () => { press(h.el, 'L', { shiftKey: true }); return h.last(); };
	play(h, record('c3d5', 'Nd5', 'n'), '4k3/6p1/8/3N4/8/8/1B6/3RK3 b - - 1 1');
	h.update();
	assert.equal(lines(), 'White bishop on b2 now gets as far as g7, where there is a black pawn. '
		+ 'White rook on d1 now only gets as far as d4, because there is a white knight on d5.');
	press(h.el, 'e');
	assert.deepEqual(menuLabels(), ['White bishop, b2', 'Black pawn, g7', 'White rook, d1', 'White knight, d5']);
	press(document.activeElement!, 'Escape');
	play(h, record('e8f8', 'Kf8', 'k', false), '5k2/6p1/8/3N4/8/8/1B6/3RK3 w - - 2 2');
	h.update();
	assert.equal(lines(), 'The last move opens or closes no line for the other pieces.');
	play(h, record('e1d2', 'Kd2', 'k'), '5k2/6p1/8/3N4/8/8/1B1K4/3R4 b - - 3 2');
	h.update();
	assert.match(lines()!, /White rook on d1 now gets as far as h1\..*White rook on d1 no longer has a way up, because there is the white king on d2\./);
});

test('the menu key, Shift+F10 and a right click open the menu of a square', () => {
	const h = make();
	press(h.el, 'ContextMenu');
	press(h.el, 'F10', { shiftKey: true });
	assert.equal(press(h.el, 'F10'), false, 'on its own it belongs to the browser');
	const click = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
	cell(h, 'g1').dispatchEvent(click);
	assert.equal(click.defaultPrevented, true);
	assert.deepEqual(h.menus.map(menu => menu.square), ['e1', 'e1', 'g1']);
	assert.ok(h.menus.every(menu => menu.opener === h.el), 'the keyboard’s home is the board');
	assert.equal(cursor(h), 'g1');
	(globalThis as any).window.matchMedia = () => ({ matches: true });
	cell(h, 'b1').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	assert.equal(h.menus[3].opener, cell(h, 'b1'), 'on a touch screen the focus is the finger’s');
});

test('the items of a square: always the same five, refusing with a reason', () => {
	const h = make();
	const reasons = (name: string) => h.board.squareMenuItems(h.board.squareOf(cell(h, name))!).map(item => item.reason);
	assert.deepEqual(reasons('e4'), [undefined, 'There is no piece on e4.', 'There is no piece on e4.',
		'The last thing you heard about the board mentions no other piece.',
		'You have not jumped to another piece, so there is nowhere to go back to.']);
	const items = h.board.squareMenuItems(h.board.squareOf(cell(h, 'g1'))!);
	items.find(item => item.actionKey === 'reach')!.onSelect!();
	assert.equal(h.last(), 'White knight on g1. It can go to f3 and h3.');
	assert.equal(cursor(h), 'g1', 'the square asked about is the one the cursor stays on');
});

test('on a touch screen the reader’s focus goes to the piece and reads it, with nothing said twice', () => {
	(globalThis as any).window.matchMedia = () => ({ matches: true });
	const h = make({ fen: '4k3/8/8/8/r7/8/8/R3K3 w - - 0 1' });
	assert.equal(cell(h, 'a4').getAttribute('aria-describedby'), 'square-touch-hint');
	const items = () => h.board.squareMenuItems(h.board.squareOf(cell(h, 'a4'))!);
	items().find(item => item.actionKey === 'attackers')!.onSelect!();
	const said = h.spoken.length;
	items().find(item => item.actionKey === 'mentioned')!.onSelect!();
	assert.equal(document.activeElement, cell(h, 'a1'));
	assert.equal(h.spoken.length, said);
});

test('A on a king adds where it may castle, and a check is not a capture', () => {
	const h = make({ fen: 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', legal: 'e1g1 e1c1 e1e2' });
	go(h, 'e1');
	press(h.el, 'a');
	assert.match(h.last()!, /It can castle by going to c1 and g1\.$/);
	const check = make({ fen: '4k3/8/3N4/8/8/8/8/4K3 b - - 0 1' });
	go(check, 'd6');
	press(check.el, 'a');
	assert.match(check.last()!, /^White knight on d6\. It gives check to the black king on e8\. It can go to /);
	installFakeI18next('es');
	const met = make({ fen: '4k3/8/8/8/8/8/8/4RK2 b - - 0 1' });
	go(met, 'e1');
	press(met.el, 'a');
	assert.match(met.last()!, /Arriba, hasta e8, donde está el rey negro\..*porque en f1 está el rey blanco\.$/);
});

test('a king in hand over its castling square names a rook that is still in its corner', () => {
	const h = make({ fen: '4k3/8/8/8/8/8/8/4K2R w K - 0 1', legal: 'e1g1' });
	enter(h, 'e1');
	go(h, 'g1');
	press(h.el, 'X', { shiftKey: true });
	assert.equal(h.last(), 'White king, if moved to g1, defending rook f1.');
	press(h.el, 'e');
	assert.equal(h.last(), 'White rook, h1.');
	go(h, 'g1');
	press(h.el, 'a'); // names h1 as a free square
	press(h.el, 'e');
	assert.match(h.last()!, /mentions no other piece/);
});

test('a refusal in an open menu follows the game', () => {
	const h = make();
	const back = h.board.squareMenuItems().find(item => item.actionKey === 'mentioned')!;
	assert.equal(back.disabled, true);
	play(h, record('e2e4', 'e4', 'p'), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
	h.update();
	assert.equal(back.disabled, false);
	assert.equal(back.reason, undefined);
});

// ── To a piece by its letter ────────────────────────────────────────────────

/** O and then the key of a piece, both pressed on the board. */
function goByLetter(h: Harness, key: string, init: KeyboardEventInit = {}): void {
	press(h.el, 'o');
	press(h.el, key, init);
}

test('O and a letter go to that piece, one after another, and Shift+E comes back', () => {
	const h = make();
	h.el.focus();
	go(h, 'e4');
	press(h.el, 'o');
	assert.equal(h.last(), 'Which piece?');
	assert.deepEqual(h.cues, ['armed']);
	assert.equal(cursor(h), 'e4');
	press(h.el, 'r');
	assert.equal(h.last(), 'White rook, a1, 1 of 2.');
	assert.deepEqual(h.cues, ['armed', 'released']);
	goByLetter(h, 'r');
	assert.equal(h.last(), 'White rook, h1, 2 of 2.');
	goByLetter(h, 'R', { shiftKey: true });
	assert.equal(h.last(), 'Black rook, a8, 1 of 2.');
	goByLetter(h, 'q');
	assert.equal(h.last(), 'White queen, d1.', 'the only one is not counted');
	goByLetter(h, 'p');
	assert.equal(h.last(), 'White pawn, a2, 1 of 8.');
	press(h.el, 'E', { shiftKey: true });
	assert.equal(cursor(h), 'e4', 'the way back is where the visits began');
	// Without the prefix, the same letter is the board's own.
	press(h.el, 'r');
	assert.match(h.last()!, /^Rank 4/);
});

test('O waits for exactly one key: modifiers and a key held down are not it', () => {
	const h = make();
	h.el.focus();
	go(h, 'e4');
	press(h.el, 'o');
	press(h.el, 'o', { repeat: true });
	press(h.el, 'Shift', { shiftKey: true });
	assert.deepEqual(h.cues, ['armed'], 'still waiting');
	press(h.el, 'n');
	const heard = h.spoken.length;
	assert.ok(press(h.el, 'n', { repeat: true }), 'held down, it does not go on to mean something else');
	assert.equal(h.spoken.length, heard);
	h.el.dispatchEvent(new KeyboardEvent('keyup', { key: 'n', bubbles: true }));
	for (const key of ['Escape', 'o']) {
		h.cues.length = 0;
		goByLetter(h, key);
		assert.equal(h.last(), 'Cancelled.');
		assert.deepEqual(h.cues, ['armed', 'released']);
	}
	goByLetter(h, 'x');
	assert.equal(h.last(), 'X is not a piece.');
	goByLetter(h, 'r', { ctrlKey: true });
	assert.match(h.last()!, /^(Ctrl|Control) \+ R is not a piece\.$/);
	assert.equal(cursor(h), 'b1');
	press(h.el, 'o');
	const elsewhere = document.createElement('button');
	document.body.append(elsewhere);
	elsewhere.focus();
	assert.equal(h.last(), 'Cancelled.', 'the wait ends when the focus leaves');
	assert.ok(!press(elsewhere, 'r'));
	elsewhere.remove();
});

test('O from a text box: one wait at a time, with the tones that tell it is still waiting', () => {
	const h = make();
	const box = document.createElement('input');
	document.body.append(box);
	const detach = attachCommandPrefix({
		surface: () => h.el, announce: text => { h.spoken.push(text); }, cue: kind => { h.cues.push(kind); },
		t: (key, vars) => (globalThis as any).window.i18next.t(key, vars),
	});
	const prefix = () => press(box, ' ', { ctrlKey: true, shiftKey: true });
	box.focus();
	prefix();
	press(box, 'o');
	assert.equal(h.last(), 'Which piece?');
	assert.deepEqual(h.cues, ['armed', 'armed'], 'no falling tones over the rising ones');
	prefix();
	assert.equal(h.last(), 'Cancelled.', 'the prefix again backs out of everything');
	assert.deepEqual(h.cues, ['armed', 'armed', 'released']);
	assert.ok(!press(box, 'h'), 'and the next letter is typed');
	prefix();
	press(box, 'o');
	press(box, 'q');
	assert.equal(h.last(), 'White queen, d1.');
	assert.equal(document.activeElement, h.el);
	detach();
	box.remove();
});

test('coming round to the first piece again is being back already', () => {
	const h = make();
	h.el.focus();
	go(h, 'a1');
	goByLetter(h, 'r');
	goByLetter(h, 'r');
	assert.equal(cursor(h), 'a1');
	press(h.el, 'E', { shiftKey: true });
	assert.equal(h.last(), 'You are already on the square where you began.');
});

test('O says when none is left, keeps the piece in hand, and takes the letters of the language', () => {
	const h = make({ fen: '4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1', legal: 'c3d5' });
	h.el.focus();
	enter(h, 'c3');
	goByLetter(h, 'Q', { shiftKey: true });
	assert.equal(h.last(), 'Legal capture, black queen, d5.');
	press(h.el, 'Enter');
	assert.deepEqual(h.sent, [['c3d5', 0]]);
	goByLetter(h, 'q');
	assert.equal(h.last(), 'You have no queens left.');
	goByLetter(h, 'N', { shiftKey: true });
	assert.equal(h.last(), 'Your opponent has no knights left.');
	assert.equal(cursor(h), 'd5');
	installFakeI18next('es');
	goByLetter(h, 'r');
	assert.equal(h.last(), 'Rey blanco, e1.', 'R is the king in Spanish');
	goByLetter(h, 'c');
	assert.match(h.last()!, /aballo blanco/);
	goByLetter(h, 't');
	assert.equal(h.last(), 'No te quedan torres.');
});

test('the menu lists the pieces of each side, and a piece gone since says so', () => {
	const h = make();
	const [mine, rival] = h.board.pieceMenus();
	assert.equal(mine.submenu!.items.length, 16);
	assert.deepEqual(mine.submenu!.items.slice(0, 4).map(item => item.label),
		['White king, e1', 'White queen, d1', 'White rook, a1', 'White rook, h1']);
	assert.equal(rival.submenu!.items[0].label, 'Black king, e8');
	rival.submenu!.items[1].onSelect!();
	assert.equal(h.last(), 'Black queen, d8.');
	const pawn = mine.submenu!.items.find(item => item.label === 'White pawn, e2')!;
	play(h, record('e2e4', 'e4', 'p'), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
	h.update();
	pawn.onSelect!();
	assert.equal(h.last(), 'The piece that was on e2 is no longer there.');
});

test('T adds the time of both sides to whose turn it is, and leaves the answer to the game without a clock', () => {
	const h = make();
	assert.equal(h.board.announceTurn(), false);
	assert.deepEqual(h.spoken, []);
	h.state.chess!.clock = { whiteMs: 60_000, blackMs: 120_000, incrementMs: 0, runningSince: null, elapsedMs: 0 };
	h.update();
	assert.equal(h.board.announceTurn(), true);
	assert.equal(h.last(), 'It is your turn. You have 1 minute left. Berto has 2 minutes left. '
		+ 'The clocks start once each player has made a move.');
	h.state.isGameOver = true;
	h.update();
	h.board.announceTurn();
	assert.equal(h.last(), 'You have 1 minute left. Berto has 2 minutes left.');
});
