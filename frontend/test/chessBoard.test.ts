import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { ChessBoard } from '../src/chessBoard.js';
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
	let steps = 0;
	const board = new ChessBoard(el, {
		getGameState: () => g.state,
		getMyPlayerId: () => g.me,
		announce: text => spoken.push(text),
		tSync: (key, vars) => (globalThis as any).window.i18next.t(key, vars),
		onStep: () => { steps++; },
		motionDisabled: () => true,
		squareFirst: () => squareFirst,
		commands: { move: (uci, ply) => { sent.push([uci, ply]); return new Promise<void>(resolve => release.push(resolve)); } },
	});
	el.addEventListener('focus', () => board.announceFocus());
	board.update(g.state);
	return Object.assign(g, {
		board, el, spoken, sent, steps: () => steps, last: () => spoken[spoken.length - 1],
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
		onStep: () => undefined, motionDisabled: () => true, squareFirst: () => false, commands: { move: () => Promise.resolve() },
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

test('a second activation while the move travels sends nothing', async () => {
	const h = make();
	enter(h, 'g1');
	enter(h, 'f3');
	enter(h, 'b1');
	enter(h, 'c3');
	assert.equal(h.sent.length, 1);
	await h.settle();
	enter(h, 'b1');
	enter(h, 'c3');
	assert.equal(h.sent.length, 2);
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
	assert.equal(asks('f3'), 'White knight on f3, attacked by bishop g4, undefended.');
	assert.equal(asks('e2'), 'White knight on e2, attacked by rook e8, defended by king e1 and queen d1. It is pinned by rook e8, because it shields its king.');
	assert.equal(asks('g4'), 'Black bishop on g4, not attacked, undefended.');
	assert.equal(asks('e1'), 'White king on e1, not attacked.', 'nothing defends a king');
	assert.equal(asks('d4'), 'White attacks d4 with queen d1 and knights e2 and f3.');
	installFakeI18next('es');
	assert.equal(asks('f3'), 'Caballo blanco de f3, bajo ataque de alfil g4, sin defensa.');
	assert.match(asks('e2')!, /^Caballo blanco de e2, .*\. La pieza está clavada por torre e8, porque cubre a su propio rey\.$/);
});

test('X with a piece in hand answers for the square it would land on, only where it may go', () => {
	const h = make({ fen: '4k3/8/3p4/8/8/3P1N2/8/4K3 w - - 0 1', legal: 'f3e5 f3d4 f3g1' });
	enter(h, 'f3');
	go(h, 'e5');
	press(h.el, 'x');
	assert.equal(h.last(), 'White knight, if moved to e5, attacked by pawn d6, undefended.');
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
	assert.equal(king.last(), 'White king, if moved to d2, not attacked.');
});

test('X knows a pawn that advances two squares can be taken en passant', () => {
	const h = make({ fen: '4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1', legal: 'e2e3 e2e4' });
	enter(h, 'e2');
	go(h, 'e4');
	press(h.el, 'x');
	assert.equal(h.last(), 'White pawn, if moved to e4, attacked by pawn d4, undefended.');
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
	assert.equal(h.last(), 'White pawn, if moved to c8, not attacked, undefended.');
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
	for (const key of ['d', 'h', 'l', 's', 'p', 'g', 'x', 'u', 'i', 'j', 'k', 'ArrowUp', 'r', 'v']) {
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
		'u', 'i', 'j', 'k', 'shift+directions', 'r', 'shift+r', 'ranks', 'shift+ranks', 'v']) {
		assert.ok(documented.has(key), key);
	}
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
