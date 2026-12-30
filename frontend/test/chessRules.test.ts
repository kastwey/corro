import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import type { ChessMoveOption, ChessMoveRecord, ChessState, GameState } from '../src/models.js';
import {
	afterMove, attackersOf, botStrengthLabel, capturersOf, passedPawn, pinnerOf, slideAlong, targetsOf, canOfferDraw, capturedListing, chessDrawReason, chessIdentity, chessWinReason, destinationsFrom,
	isLightSquare, kingSquare, localizedSan, materialBalance, materialLabel, movableSquares, moveAnnouncement,
	moveInWords, parseFen, parseTypedMove, pieceLabel, pieceLetter, pieceListing, pieceNoun, playMove, reaches, squareIndex,
	squareName, visualOrder, visualStep,
} from '../src/chessRules.js';

/** The pure half of the chess board: geometry, words and the reading of typed moves. */

const INITIAL = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

before(() => { setupDom(); installFakeI18next('en'); });

const t = (key: string, vars?: Record<string, unknown>): string => (globalThis as any).window.i18next.t(key, vars);
const at = squareIndex;
const legal = (list: string): ChessMoveOption[] => list.split(' ').map(entry => {
	const [uci, san] = entry.split(':');
	return { uci, san };
});

function inSpanish(run: () => void): void {
	installFakeI18next('es');
	try { run(); } finally { installFakeI18next('en'); }
}

function chess(partial: Partial<ChessState> = {}): ChessState {
	return {
		whitePlayerId: 'w', blackPlayerId: 'b', startFen: INITIAL, fen: INITIAL,
		legalMoves: [], inCheck: false, moves: [], ...partial,
	};
}

const record = (partial: Partial<ChessMoveRecord>): ChessMoveRecord =>
	({ uci: 'e2e4', san: 'e4', white: true, piece: 'p', ...partial });

test('squares convert both ways and refuse what is not a square', () => {
	assert.equal(squareName(0), 'a1');
	assert.equal(squareName(63), 'h8');
	for (let square = 0; square < 64; square++) assert.equal(at(squareName(square)), square);
	assert.equal(at('i9'), -1);
	assert.equal(isLightSquare(at('a1')), false);
	assert.equal(isLightSquare(at('h1')), true);
	assert.equal(isLightSquare(at('d1')), true);
});

test('the board is read top-left first, and Black sees it turned around', () => {
	const white = visualOrder(true).map(squareName);
	const black = visualOrder(false).map(squareName);
	assert.deepEqual([white[0], white[7], white[56], white[63]], ['a8', 'h8', 'a1', 'h1']);
	assert.deepEqual([black[0], black[7], black[56], black[63]], ['h1', 'a1', 'h8', 'a8']);
	assert.equal(new Set(black).size, 64);
});

test('a step follows the board as drawn and stops at its edges', () => {
	assert.equal(squareName(visualStep(at('e2'), 0, -1, true)!), 'e3');
	assert.equal(squareName(visualStep(at('e7'), 0, -1, false)!), 'e6');
	assert.equal(squareName(visualStep(at('e2'), 1, 0, false)!), 'd2');
	assert.equal(visualStep(at('h4'), 1, 0, true), null);
	assert.equal(visualStep(at('a1'), 0, 1, true), null);
});

test('a FEN is read with its side to move', () => {
	const position = parseFen('4k3/8/8/8/3p4/8/8/R3K2R b KQ - 0 1');
	assert.equal(position.whiteToMove, false);
	assert.deepEqual(position.squares[at('a1')], { letter: 'r', white: true });
	assert.deepEqual(position.squares[at('d4')], { letter: 'p', white: false });
	assert.equal(position.squares[at('b1')], null);
	assert.equal(kingSquare(position, false), at('e8'));
	assert.equal(materialBalance(position), 9);
});

test('attackers of both sides, blocked lines excluded and pawns only on their diagonals', () => {
	const position = parseFen('4k3/8/2n5/4p3/3P4/2N5/8/3RK2b w - - 0 1');
	const names = (square: string, white: boolean) => attackersOf(position, at(square), white).map(squareName);
	assert.deepEqual(names('d4', true), ['d1']);
	assert.deepEqual(names('d4', false), ['e5', 'c6']);
	assert.deepEqual(names('d5', true), ['c3'], 'the rook is behind its own pawn, which attacks sideways');
	assert.deepEqual(names('d5', false), ['h1']);
	assert.deepEqual(names('d8', true), []);
	assert.deepEqual(names('d8', false), ['c6', 'e8']);
});

test('reaches tells how a piece moves apart from whether its king allows it', () => {
	const position = parseFen(INITIAL);
	assert.equal(reaches(position, at('e2'), at('e4')), true);
	assert.equal(reaches(position, at('e2'), at('e5')), false);
	assert.equal(reaches(position, at('e2'), at('d3')), false);
	assert.equal(reaches(position, at('g1'), at('e2')), false, 'its own pawn stands there');
	assert.equal(reaches(position, at('a1'), at('a4')), false);
	const blocked = parseFen('4k3/8/8/8/8/4p3/4P3/4K3 w - - 0 1');
	assert.equal(reaches(blocked, at('e2'), at('e4')), false);
	assert.equal(reaches(blocked, at('e2'), at('e3')), false);
});

test('destinations and movable pieces follow the reading order without repeats', () => {
	const moves = legal('b7b8q:b8=Q b7b8n:b8=N b7c8q:bxc8=Q g1f1:Kf1');
	const order = visualOrder(true);
	assert.deepEqual(destinationsFrom(moves, at('b7'), order).map(squareName), ['b8', 'c8']);
	assert.deepEqual(movableSquares(moves, order).map(squareName), ['b7', 'g1']);
});

// ── Typed moves ─────────────────────────────────────────────────────────────

const ITALIAN = parseFen('r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4');
const ITALIAN_MOVES = legal('b5c6:Bxc6 b5a4:Ba4 b5d3:Bd3 f3e5:Nxe5 f3d4:Nd4 f3g1:Ng1 h1f1:Rf1 e1f1:Kf1 d1e2:Qe2 '
	+ 'b1c3:Nc3 e1g1:O-O b2b3:b3 b2b4:b4 d2d4:d4 c2c3:c3');
const typed = (text: string, moves = ITALIAN_MOVES, position = ITALIAN) => {
	const result = parseTypedMove(text, moves, position, t);
	return result.kind === 'move' ? result.move.uci : result.kind;
};

test('typed coordinates are accepted however they are spaced or cased', () => {
	for (const text of ['d2d4', 'd2 d4', 'D2-D4', ' d2  d4. ']) assert.equal(typed(text), 'd2d4', text);
	assert.equal(typed('d2d5'), 'illegal');
	assert.equal(typed('d2d4q'), 'illegal', 'nothing promotes there');
});

test('typed notation: pieces, captures, castling and either case', () => {
	assert.equal(typed('Nc3'), 'b1c3');
	assert.equal(typed('nc3'), 'b1c3');
	assert.equal(typed('Nxe5'), 'f3e5');
	assert.equal(typed('ne5+'), 'f3e5');
	assert.equal(typed('d4'), 'd2d4');
	assert.equal(typed('qe2'), 'd1e2');
	for (const text of ['O-O', '0-0', 'o-o', 'OO', '00']) assert.equal(typed(text), 'e1g1', text);
	assert.equal(typed('O-O-O'), 'illegal');
	assert.equal(typed('Nh8'), 'illegal');
	assert.equal(typed('hello'), 'unreadable');
	assert.equal(typed('?'), 'unreadable');
});

test('a "b" is the file first and the bishop when no pawn can do it', () => {
	assert.equal(typed('b3'), 'b2b3');
	assert.equal(typed('bc6'), 'b5c6');
	assert.equal(typed('Bc6'), 'b5c6');
	const both = parseFen('4k3/8/8/8/8/2n5/1P6/B3K3 w - - 0 1');
	const moves = legal('b2c3:bxc3 b2b3:b3');
	assert.equal(typed('bxc3', moves, both), 'b2c3');
	assert.equal(typed('Bxc3', moves, both), 'illegal', 'the bishop is behind its pawn');
});

test('a capital names a piece and never plays the pawn instead', () => {
	const position = parseFen('4k3/8/8/8/8/8/1P6/2B1K3 w - - 0 1');
	const moves = legal('b2b3:b3 b2b4:b4 c1d2:Bd2');
	assert.equal(typed('Bb4', moves, position), 'illegal', 'no bishop reaches b4');
	assert.equal(typed('B4', moves, position), 'b2b4', 'not a piece move at all, so it can only be the file');
	assert.equal(typed('Bd2', moves, position), 'c1d2');
	inSpanish(() => {
		const pinned = parseFen('rnbqk1nr/ppp2ppp/4p3/3p4/1bPP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 0 1');
		const captures = legal('c4d5:cxd5 c4c5:c5');
		for (const text of ['Cxd5', 'Cd5', 'CXD5']) assert.equal(typed(text, captures, pinned), 'illegal', text);
		assert.equal(typed('C5', captures, pinned), 'c4c5');
		// With both captures legal, the case of the letter is what tells them apart.
		const both = legal('c4d5:cxd5 c3d5:Nxd5');
		assert.equal(typed('cxd5', both, pinned), 'c4d5');
		assert.equal(typed('Cxd5', both, pinned), 'c3d5');
	});
});

test('an ambiguous move names its pieces, and one more letter settles it', () => {
	const position = parseFen('4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1');
	const moves = legal('b1d2:Nbd2 f3d2:Nfd2');
	const result = parseTypedMove('Nd2', moves, position, t);
	assert.deepEqual(result, { kind: 'ambiguous', from: [at('b1'), at('f3')] });
	assert.equal(typed('Nbd2', moves, position), 'b1d2');
	assert.equal(typed('n3d2', moves, position), 'f3d2');
	assert.equal(typed('Nf3d2', moves, position), 'f3d2');
});

test('a promotion asks for its piece, in either notation', () => {
	const position = parseFen('2r3k1/1P6/8/3pP3/8/8/8/6K1 w - d6 0 1');
	const moves = legal('b7b8q:b8=Q b7b8n:b8=N b7c8q:bxc8=Q b7c8n:bxc8=N e5d6:exd6');
	assert.equal(typed('b8', moves, position), 'promotion');
	assert.equal(typed('b7b8', moves, position), 'promotion');
	assert.equal(typed('b8=Q', moves, position), 'b7b8q');
	assert.equal(typed('b7b8n', moves, position), 'b7b8n');
	assert.equal(typed('bxc8=N', moves, position), 'b7c8n');
	assert.equal(typed('b8=K', moves, position), 'promotion');
	for (const text of ['exd6 e.p.', 'exd6 ep', 'exd6ep', 'exd6e.p.', 'exd6+ e.p.', 'EXD6EP']) {
		assert.equal(typed(text, moves, position), 'e5d6', text);
	}
});

test('every example in the guide to typing a move works, in both languages', () => {
	const rooks = parseFen('4k3/4P3/8/8/4R3/8/8/K3R3 w - - 0 1');
	const rookMoves = legal('e1e2:R1e2 e4e2:R4e2');
	const knights = parseFen('4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1');
	const knightMoves = legal('b1d2:Nbd2 f3d2:Nfd2');
	const start = parseFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
	const first = legal('e2e4:e4 g1f3:Nf3');
	const pawns = parseFen('7k/4P3/8/3p4/4P3/8/8/K7 w - - 0 1');
	const pawnMoves = legal('e4d5:exd5 e7e8q:e8=Q e7e8n:e8=N');
	const check = (knight: string, bishop: string, rook: string, queen: string) => {
		for (const text of ['e2e4', 'e4']) assert.equal(typed(text, first, start), 'e2e4', text);
		assert.equal(typed(`${knight}f3`, first, start), 'g1f3');
		for (const text of [`${bishop}xc6`, `${bishop}c6`]) assert.equal(typed(text), 'b5c6', text);
		assert.equal(typed('exd5', pawnMoves, pawns), 'e4d5');
		for (const text of ['O-O', '0-0', 'e1g1']) assert.equal(typed(text), 'e1g1', text);
		assert.equal(typed('O-O-O', legal('e1c1:O-O-O')), 'e1c1');
		for (const text of [`e8${queen}`, `e7e8${queen}`, `e8=${queen}#`]) {
			assert.equal(typed(text, pawnMoves, pawns), 'e7e8q', text);
		}
		assert.equal(typed(`${knight}bd2`, knightMoves, knights), 'b1d2');
		assert.equal(typed(`${rook}e2`, rookMoves, rooks), 'ambiguous');
		assert.equal(typed(`${rook}1e2`, rookMoves, rooks), 'e1e2');
	};
	check('N', 'B', 'R', 'Q');
	inSpanish(() => {
		check('C', 'A', 'T', 'D');
		check('N', 'B', 'T', 'Q');
		assert.equal(typed('Kf1'), 'e1f1');
	});
	assert.equal(typed('Cf3', first, start), 'illegal', 'in English the C is only a file');
});

test('Spanish letters: C, A, T, D and R, without R ever playing the rook', () => {
	inSpanish(() => {
		assert.equal(typed('Cc3'), 'b1c3');
		assert.equal(typed('Axc6'), 'b5c6');
		assert.equal(typed('De2'), 'd1e2');
		assert.equal(typed('Tf1'), 'h1f1');
		assert.equal(typed('Rf1'), 'e1f1', 'R is the king');
		assert.equal(typed('Nc3'), 'b1c3', 'an English letter Spanish does not use still works');
		assert.equal(typed('c3'), 'c2c3');
		assert.equal(typed('Rf1', ITALIAN_MOVES.filter(move => move.uci !== 'e1f1')), 'illegal');
		assert.equal(localizedSan('Nxe5+', t), 'Cxe5+');
		assert.equal(localizedSan('b8=Q', t), 'b8=D');
		assert.equal(localizedSan('O-O', t), 'O-O');
	});
});

// ── Words ───────────────────────────────────────────────────────────────────

test('the pieces of a side are listed by value, each kind once', () => {
	const position = parseFen(INITIAL);
	const squares = position.squares.flatMap((piece, square) => piece?.white ? [square] : []);
	assert.equal(pieceListing(position, squares, t),
		'king e1, queen d1, rooks a1 and h1, bishops c1 and f1, knights b1 and g1, and '
		+ 'pawns a2, b2, c2, d2, e2, f2, g2, and h2');
});

test('a played move in words, for each kind of move', () => {
	assert.equal(moveInWords(record({}), t), 'pawn from e2 to e4');
	assert.equal(moveInWords(record({ uci: 'g1e5', san: 'Nxe5+', piece: 'n', captured: 'p' }), t),
		'knight from g1 captures pawn on e5, check');
	assert.equal(moveInWords(record({ uci: 'b7c8q', san: 'bxc8=Q#', captured: 'r', promotion: 'q' }), t),
		'pawn from b7 captures rook on c8, promoting to queen, checkmate');
	assert.equal(moveInWords(record({ uci: 'e5d6', san: 'exd6', captured: 'p', enPassant: true }), t),
		'pawn from e5 captures pawn en passant, moving to d6');
	assert.equal(moveInWords(record({ uci: 'e1c1', san: 'O-O-O', piece: 'k', castling: 'long' }), t), 'long castling');
});

test('the last move is asked for with the server\'s own key and variables', () => {
	assert.deepEqual(moveAnnouncement(record({ uci: 'g1f3', piece: 'n' }), 'Ana', false),
		{ key: 'game.chess_moved', vars: { player: 'Ana', piece: 'game.chess_the_knight', from: 'g1', to: 'f3' } });
	const keys = [
		record({ castling: 'short' }), record({ castling: 'long' }), record({ captured: 'p', enPassant: true }),
		record({ captured: 'q', promotion: 'n' }), record({ promotion: 'q' }), record({ captured: 'q' }),
	].map(move => moveAnnouncement(move, 'Ana', true).key);
	assert.deepEqual(keys, ['game.chess_castled_short_self', 'game.chess_castled_long_self',
		'game.chess_captured_en_passant_self', 'game.chess_captured_and_promoted_self',
		'game.chess_promoted_self', 'game.chess_captured_self']);
});

test('material and captures read from each side', () => {
	const position = parseFen('4k3/8/8/8/8/8/8/R3K3 w - - 0 1');
	assert.equal(materialLabel(position, true, t), '5 points of material ahead');
	assert.equal(materialLabel(position, false, t), '5 points of material behind');
	assert.equal(materialLabel(parseFen(INITIAL), true, t), 'level on material');
	assert.equal(materialLabel(parseFen('4k3/8/8/8/8/8/P7/4K3 w - - 0 1'), false, t), '1 point of material behind');
	const state = chess({ moves: [
		record({ captured: 'p' }), record({ white: false, captured: 'q' }), record({ captured: 'n' }), record({ captured: 'p' }),
	] });
	assert.equal(capturedListing(state, true, t), 'knight and 2 pawns');
	assert.equal(capturedListing(state, false, t), 'queen');
	assert.equal(capturedListing(chess(), true, t), null);
});

test('the players panel says colour, material and a bot\'s strength, flagging the approximate ones', () => {
	const state = { players: [{ id: 'w', name: 'Ana' }, { id: 'b', name: 'Bot', botElo: 800 }], chess: chess() } as unknown as GameState;
	assert.equal(chessIdentity(state, 'w', t), 'White, level on material.');
	assert.equal(chessIdentity(state, 'b', t), 'Black, level on material. Approximate ELO 800.');
	assert.equal(chessIdentity(state, 'nobody', t), null);
	assert.equal(botStrengthLabel(1320, t), 'ELO 1320');
	assert.equal(botStrengthLabel(null, t), null);
});

test('every kind of draw has its reason, and a win has none', () => {
	const state = (outcome: string | null) => ({
		players: [{ id: 'w', name: 'Ana' }, { id: 'b', name: 'Berto' }],
		chess: chess({ outcome, fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1' }),
	}) as unknown as GameState;
	assert.equal(chessDrawReason(state('stalemate'), t),
		'The match is a draw by stalemate: Berto has no legal move and is not in check.');
	for (const outcome of ['repetition', 'fifty_moves', 'insufficient_material', 'agreement', 'timeout_draw']) {
		assert.match(chessDrawReason(state(outcome), t)!, /^The match is a draw/, outcome);
	}
	assert.equal(chessDrawReason(state('checkmate'), t), null);
	assert.equal(chessDrawReason(state(null), t), null);
});

test('a won match says how: the mating move, or who resigned', () => {
	const ended = (winnerId: string | null, partial: Partial<ChessState>) => ({
		players: [{ id: 'w', name: 'Ana' }, { id: 'b', name: 'Berto' }], winnerId, chess: chess(partial),
	}) as unknown as GameState;
	const mate = ended('b', { outcome: 'checkmate', moves: [record({ uci: 'd8h4', san: 'Qh4#', piece: 'q', white: false })] });
	assert.equal(chessWinReason(mate, 'w', t), 'Berto moves $t(game.chess_the_queen) from d8 to h4. Checkmate.');
	assert.equal(chessWinReason(mate, 'b', t), 'You move $t(game.chess_the_queen) from d8 to h4. Checkmate.');
	const resigned = ended('w', {});
	assert.equal(chessWinReason(resigned, 'w', t), 'Berto resigns the match.');
	assert.equal(chessWinReason(resigned, 'b', t), 'You resign the match.');
	const late = ended('w', { outcome: 'timeout' });
	assert.equal(chessWinReason(late, 'w', t), 'Berto runs out of time.');
	assert.equal(chessWinReason(late, 'b', t), 'You run out of time.');
	inSpanish(() => {
		assert.equal(chessWinReason(mate, 'w', t), 'Berto mueve $t(game.chess_the_queen) de d8 a h4. Jaque mate.');
		assert.equal(chessWinReason(resigned, 'w', t), 'Berto abandona la partida.');
	});
	assert.equal(chessWinReason(ended(null, { outcome: 'stalemate' }), 'w', t), null);
	assert.equal(chessWinReason({ players: [], winnerId: 'w' } as unknown as GameState, 'w', t), null);
});

test('a refused draw offer waits for that side\'s next move, as on the server', () => {
	assert.equal(canOfferDraw(chess(), 'w'), true);
	assert.equal(canOfferDraw(chess({ drawOfferedBy: 'b' }), 'w'), false);
	assert.equal(canOfferDraw(chess({ outcome: 'agreement' }), 'w'), false);
	const refused = { whiteOfferedAt: 1, moves: [record({})] };
	assert.equal(canOfferDraw(chess(refused), 'w'), false);
	assert.equal(canOfferDraw(chess({ ...refused, moves: [record({}), record({ white: false })] }), 'w'), false);
	assert.equal(canOfferDraw(chess({ ...refused, moves: [record({}), record({ white: false }), record({})] }), 'w'), true);
	assert.equal(canOfferDraw(chess(refused), 'b'), true);
});

// The keys built from a piece letter are invisible to the static translation test.
test('every key composed from a piece exists in both languages', () => {
	const check = () => {
		for (const letter of 'kqrbnp') {
			const words = [pieceLabel({ letter, white: true }, t), pieceLabel({ letter, white: false }, t), pieceNoun(letter, t)];
			if (letter !== 'p') words.push(pieceLetter(letter, t));
			const position = parseFen(`${letter}6${letter}/8/8/8/8/8/8/8 w - - 0 1`);
			words.push(pieceListing(position, [at('a8'), at('h8')], t));
			for (const word of words) assert.doesNotMatch(word, /game\./);
			for (const captured of [null, letter]) {
				const { vars } = moveAnnouncement(record({ piece: letter, captured }), 'Ana', true);
				assert.notEqual(t(String(vars.piece)), vars.piece);
			}
		}
	};
	check();
	inSpanish(check);
});

test('what a piece attacks and defends, the kings apart', () => {
	const position = parseFen('4k3/8/8/4p3/8/5N2/3P3P/4K3 w - - 0 1');
	const names = ({ attacked, defended }: ReturnType<typeof targetsOf>) => [attacked.map(squareName), defended.map(squareName)];
	assert.deepEqual(names(targetsOf(position, at('f3'), null)), [['e5'], ['d2', 'h2']], 'e1 is reached too, but no king is defended');
	assert.deepEqual(names(targetsOf(position, at('e1'), null)), [[], ['d2']]);
	const check = parseFen('4k3/8/8/8/8/8/8/K3R3 w - - 0 1');
	assert.deepEqual(names(targetsOf(check, at('e1'), null)), [['e8'], []], 'a rival king is attacked');
});

test('a pawn that has just advanced two squares can be captured by the pawns beside it', () => {
	const position = parseFen('4k3/8/8/2pPp3/8/8/8/4K3 w - - 0 1');
	assert.deepEqual(capturersOf(position, at('e5'), null), []);
	assert.deepEqual(capturersOf(position, at('e5'), at('e5')).map(squareName), ['d5']);
	assert.deepEqual(capturersOf(position, at('c5'), at('e5')), [], 'only the one that passed');
	assert.deepEqual(targetsOf(position, at('d5'), at('e5')).attacked.map(squareName), ['e5']);
	const edge = parseFen('4k3/8/7p/P7/7p/8/8/4K3 w - - 0 1');
	assert.deepEqual(capturersOf(edge, at('a5'), at('a5')), [], 'the board does not wrap around');
	assert.equal(passedPawn('p', 'e7e5'), at('e5'));
	assert.equal(passedPawn('p', 'e7e6'), null);
	assert.equal(passedPawn('r', 'e7e5'), null);
	assert.equal(passedPawn(undefined, 'e7e5'), null);
});

test('a pin is told from a blocked line, a plain attack and a check already given', () => {
	const pinner = (fen: string, square: string) => {
		const found = pinnerOf(parseFen(fen), at(square));
		return found === null ? null : squareName(found);
	};
	assert.equal(pinner('4r1k1/8/8/8/8/8/4N3/4K3 w - - 0 1', 'e2'), 'e8');
	assert.equal(pinner('6k1/8/8/8/1b6/8/3N4/4K3 w - - 0 1', 'd2'), 'b4');
	assert.equal(pinner('4r1k1/8/8/4P3/8/8/4N3/4K3 w - - 0 1', 'e2'), null, 'two pieces in the way');
	assert.equal(pinner('4n1k1/8/8/8/8/8/4N3/4K3 w - - 0 1', 'e2'), null);
	assert.equal(pinner('4r1k1/8/8/8/8/8/3N4/4K3 w - - 0 1', 'd2'), null, 'the check does not come through it');
	assert.equal(pinner('4r1k1/8/8/8/8/8/8/4K3 w - - 0 1', 'e1'), null, 'a king is not pinned');
	assert.equal(pinner('4k3/4n3/8/8/8/8/8/4R1K1 b - - 0 1', 'e7'), 'e1', 'for either side');
});

test('the board after a move, with its special cases', () => {
	const look = (fen: string, uci: string, ...names: string[]) => {
		const { squares } = afterMove(parseFen(fen), uci);
		return names.map(name => { const piece = squares[at(name)]; return piece ? (piece.white ? piece.letter.toUpperCase() : piece.letter) : '-'; }).join('');
	};
	assert.equal(look('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6', 'e5', 'd5', 'd6'), '--P');
	assert.equal(look('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1g1', 'e1', 'f1', 'g1', 'h1'), '-RK-');
	assert.equal(look('r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1', 'e8c8', 'a8', 'c8', 'd8', 'e8'), '-kr-');
	assert.equal(look('2r1k3/1P6/8/8/8/8/8/4K3 w - - 0 1', 'b7c8n', 'b7', 'c8'), '-N');
	assert.equal(afterMove(parseFen(INITIAL), 'e2e4').whiteToMove, false);
});

test('a line is followed to the first piece or to the edge, as the side sees it', () => {
	const position = parseFen('4k3/6b1/8/8/3P4/8/8/4K3 w - - 0 1');
	const slide = (from: string, dx: number, dy: number, white = true) => {
		const reached = slideAlong(position, at(from), dx, dy, white);
		return reached && [squareName(reached.square), reached.empty];
	};
	assert.deepEqual(slide('d4', 1, -1), ['g7', 2]);
	assert.deepEqual(slide('d4', -1, -1), ['a7', 3]);
	assert.deepEqual(slide('g7', 1, -1), ['h8', 1]);
	assert.deepEqual(slide('h8', -1, 1), ['g7', 0]);
	assert.equal(slide('h8', 1, -1), null);
	assert.deepEqual(slide('g7', 1, -1, false), ['d4', 2], 'turned around for Black');
});

test('a played move leaves the pieces, the turn and its record as the server will send them', () => {
	const cases: [fen: string, uci: string, san: string, placement: string, record: Partial<ChessMoveRecord>][] = [
		['4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', 'e2e4', 'e4', '4k3/8/8/8/4P3/8/8/4K3 b', { piece: 'p', white: true }],
		['4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'e4d5', 'exd5', '4k3/8/8/3P4/8/8/8/4K3 b', { piece: 'p', captured: 'p' }],
		['4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6', 'exd6', '4k3/8/3P4/8/8/8/8/4K3 b', { captured: 'p', enPassant: true }],
		['r3k3/8/8/8/8/8/8/4K3 b q - 0 1', 'e8c8', 'O-O-O', '2kr4/8/8/8/8/8/8/4K3 w', { piece: 'k', white: false, castling: 'long' }],
		['2r1k3/1P6/8/8/8/8/8/4K3 w - - 0 1', 'b7c8n', 'bxc8=N', '2N1k3/8/8/8/8/8/8/4K3 b', { piece: 'p', captured: 'r', promotion: 'n' }],
	];
	for (const [fen, uci, san, placement, expected] of cases) {
		const before = { fen, legalMoves: [{ uci, san }], moves: [], inCheck: true } as unknown as ChessState;
		const after = playMove(before, uci);
		assert.ok(after.fen.startsWith(`${placement} `), `${san}: ${after.fen}`);
		assert.deepEqual([after.legalMoves, after.inCheck, before.moves], [[], false, []], san);
		const [move] = after.moves;
		assert.equal(move.san, san);
		for (const [key, value] of Object.entries(expected)) assert.equal(move[key as keyof ChessMoveRecord], value, `${san}: ${key}`);
	}
});
