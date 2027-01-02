// chessRules.ts — the pure half of the chess board: reading a position, naming squares and
// pieces, and turning what a player typed into one of the legal moves.
//
// The client never decides what is legal: the server publishes every legal move beside the
// position, and everything here looks moves up in that list. What it does work out is geometry
// (what attacks a square, why a choice was refused), because that is a question about the
// picture on the board, not a ruling.
//
// Squares are numbered 0 (a1) to 63 (h8), rank by rank. Pieces keep their lowercase FEN letter.

import { joinList } from './listFormat.js';
import type { ChessMoveOption, ChessMoveRecord, ChessState, GameState, WireGameState } from './models.js';

export type Translate = (key: string, vars?: Record<string, unknown>) => string;

export interface ChessPiece {
	/** Lowercase FEN letter: p n b r q k. */
	readonly letter: string;
	readonly white: boolean;
}

export interface ChessPosition {
	/** The 64 squares, a1 first. */
	readonly squares: readonly (ChessPiece | null)[];
	readonly whiteToMove: boolean;
}

const FILES = 'abcdefgh';

/** How every per-piece translation key ends, by FEN letter. */
const KEY_SUFFIX: Readonly<Record<string, string>> = {
	k: '_king', q: '_queen', r: '_rook', b: '_bishop', n: '_knight', p: '_pawn',
};
/** Most valuable first: the order in which the pieces of a side are listed. */
const LISTING_ORDER = ['k', 'q', 'r', 'b', 'n', 'p'];
const PIECE_VALUE: Readonly<Record<string, number>> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
/** What a pawn may become, strongest first: the order of the promotion dialog. */
export const PROMOTION_LETTERS = ['q', 'r', 'b', 'n'] as const;

// ── Squares ──────────────────────────────────────────────────────────────────

export const fileOf = (square: number): number => square % 8;
export const rankOf = (square: number): number => Math.floor(square / 8);

export function squareName(square: number): string {
	return `${FILES[fileOf(square)]}${rankOf(square) + 1}`;
}

/** The square with this name ("e4"), or -1. */
export function squareIndex(name: string): number {
	return /^[a-h][1-8]$/.test(name) ? FILES.indexOf(name[0]) + (Number(name[1]) - 1) * 8 : -1;
}

/** a1 is a dark square, and the colours alternate from there. */
export function isLightSquare(square: number): boolean {
	return (fileOf(square) + rankOf(square)) % 2 === 1;
}

/** The 64 squares in reading order (top-left first) as seen from one side of the board. */
export function visualOrder(whiteAtBottom: boolean): number[] {
	return Array.from({ length: 64 }, (_, cell) => {
		const row = Math.floor(cell / 8);
		const column = cell % 8;
		return whiteAtBottom ? (7 - row) * 8 + column : row * 8 + (7 - column);
	});
}

/** Follow a line as drawn to the first piece on it, or to the edge of the board when there is none:
 *  the square reached and how many empty ones were passed. Null when it starts at the edge. */
export function slideAlong(
	position: ChessPosition, square: number, dx: number, dy: number, whiteAtBottom: boolean,
): { square: number; empty: number } | null {
	let empty = 0;
	let here = square;
	for (;;) {
		const next = visualStep(here, dx, dy, whiteAtBottom);
		if (next === null) return empty === 0 ? null : { square: here, empty };
		if (position.squares[next]) return { square: next, empty };
		here = next;
		empty++;
	}
}

/** One step to the right (`dx`) and down (`dy`) AS DRAWN, or null past the edge. */
export function visualStep(square: number, dx: number, dy: number, whiteAtBottom: boolean): number | null {
	const sign = whiteAtBottom ? 1 : -1;
	return offset(square, dx * sign, -dy * sign);
}

function offset(square: number, files: number, ranks: number): number | null {
	const file = fileOf(square) + files;
	const rank = rankOf(square) + ranks;
	return file < 0 || file > 7 || rank < 0 || rank > 7 ? null : rank * 8 + file;
}

// ── The position ─────────────────────────────────────────────────────────────

export function parseFen(fen: string): ChessPosition {
	const [placement, side] = fen.split(' ');
	const squares: (ChessPiece | null)[] = new Array(64).fill(null);
	placement.split('/').forEach((row, index) => {
		let file = 0;
		for (const symbol of row) {
			if (/\d/.test(symbol)) { file += Number(symbol); continue; }
			const letter = symbol.toLowerCase();
			squares[(7 - index) * 8 + file] = { letter, white: symbol !== letter };
			file++;
		}
	});
	return { squares, whiteToMove: side !== 'b' };
}

export function kingSquare(position: ChessPosition, white: boolean): number {
	return position.squares.findIndex(piece => piece?.letter === 'k' && piece.white === white);
}

/** Whether this player has the white pieces. A spectator reads the board from White's side. */
export function playsWhite(chess: ChessState, playerId: string | null): boolean {
	return playerId !== chess.blackPlayerId;
}

/** Points of material White has over Black (negative when behind). */
export function materialBalance(position: ChessPosition): number {
	return position.squares.reduce((sum, piece) =>
		piece ? sum + (piece.white ? 1 : -1) * PIECE_VALUE[piece.letter] : sum, 0);
}

/**
 * Whether the piece on `from` attacks `to`: it could capture there if a rival stood on it. Pins
 * are ignored, as they are whenever players say a square is attacked or defended.
 */
export function attacks(position: ChessPosition, from: number, to: number): boolean {
	const piece = position.squares[from];
	if (!piece || from === to) return false;
	const files = fileOf(to) - fileOf(from);
	const ranks = rankOf(to) - rankOf(from);
	const distance = Math.max(Math.abs(files), Math.abs(ranks));
	const straight = files === 0 || ranks === 0;
	const diagonal = Math.abs(files) === Math.abs(ranks);
	switch (piece.letter) {
		case 'p': return Math.abs(files) === 1 && ranks === (piece.white ? 1 : -1);
		case 'n': return Math.abs(files) * Math.abs(ranks) === 2;
		case 'k': return distance === 1;
		case 'b': if (!diagonal) return false; break;
		case 'r': if (!straight) return false; break;
		default: if (!straight && !diagonal) return false;
	}
	for (let step = 1; step < distance; step++) {
		if (position.squares[offset(from, Math.sign(files) * step, Math.sign(ranks) * step)!]) return false;
	}
	return true;
}

export function attackersOf(position: ChessPosition, square: number, white: boolean): number[] {
	return position.squares.flatMap((piece, from) =>
		piece?.white === white && attacks(position, from, square) ? [from] : []);
}

/** The pieces that could capture the one on `square`. `passed` is the square of a pawn that has just
 *  advanced two squares, which the pawns beside it may take en passant without attacking it. */
export function capturersOf(position: ChessPosition, square: number, passed: number | null): number[] {
	const white = !position.squares[square]!.white;
	const beside = square === passed ? [offset(square, -1, 0), offset(square, 1, 0)] : [];
	return attackersOf(position, square, white).concat(beside.filter((from): from is number =>
		from !== null && position.squares[from]?.letter === 'p' && position.squares[from]?.white === white));
}

/** The rival pieces the one on `from` could capture, and the pieces of its own side it defends. A
 *  king is never defended: it cannot be captured. */
export function targetsOf(
	position: ChessPosition, from: number, passed: number | null,
): { attacked: number[]; defended: number[] } {
	const { white } = position.squares[from]!;
	const attacked: number[] = [];
	const defended: number[] = [];
	position.squares.forEach((piece, square) => {
		if (!piece) return;
		if (piece.white !== white) {
			if (capturersOf(position, square, passed).includes(from)) attacked.push(square);
		} else if (piece.letter !== 'k' && attacks(position, from, square)) defended.push(square);
	});
	return { attacked, defended };
}

/** The rival piece that would attack the king if the one on `square` were not in the way, or null. */
export function pinnerOf(position: ChessPosition, square: number): number | null {
	const piece = position.squares[square];
	if (!piece || piece.letter === 'k') return null;
	const king = kingSquare(position, piece.white);
	if (king < 0) return null;
	const without = { ...position, squares: position.squares.map((held, at) => at === square ? null : held) };
	return attackersOf(without, king, !piece.white).find(from => !attacks(position, from, king)) ?? null;
}

/** The square of the pawn this move advanced two squares, or null. */
export function passedPawn(piece: string | undefined, uci: string): number | null {
	const { from, to } = moveSquares(uci);
	return piece === 'p' && Math.abs(to - from) === 16 ? to : null;
}

/** The board once a legal move has been played on it. */
export function afterMove(position: ChessPosition, uci: string): ChessPosition {
	const { from, to, promotion } = moveSquares(uci);
	const squares = [...position.squares];
	const piece = squares[from]!;
	if (piece.letter === 'p' && fileOf(from) !== fileOf(to) && !squares[to]) {
		squares[rankOf(from) * 8 + fileOf(to)] = null; // en passant
	}
	if (piece.letter === 'k' && Math.abs(to - from) === 2) {
		const rook = to > from ? from + 3 : from - 4;
		squares[(from + to) / 2] = squares[rook];
		squares[rook] = null;
	}
	squares[from] = null;
	squares[to] = promotion ? { ...piece, letter: promotion } : piece;
	return { squares, whiteToMove: !position.whiteToMove };
}

/** The match once a legal move has been played on it, as far as a board needs to show it. What only
 *  the server decides is left out: the rival's moves, check, the outcome, and the castling rights
 *  and counters of the FEN. */
export function playMove(chess: ChessState, uci: string): ChessState {
	const before = parseFen(chess.fen);
	const { from, to, promotion } = moveSquares(uci);
	const piece = before.squares[from]!;
	const enPassant = piece.letter === 'p' && fileOf(from) !== fileOf(to) && !before.squares[to];
	const castled = piece.letter === 'k' && Math.abs(to - from) === 2;
	const record: ChessMoveRecord = {
		uci, white: piece.white, piece: piece.letter, enPassant, promotion,
		san: chess.legalMoves.find(move => move.uci === uci)?.san ?? squareName(to),
		captured: enPassant ? 'p' : before.squares[to]?.letter ?? null,
		castling: castled ? (to > from ? 'short' : 'long') : null,
	};
	return {
		...chess,
		fen: `${placement(afterMove(before, uci))} ${piece.white ? 'b' : 'w'} - - 0 1`,
		moves: [...chess.moves, record], legalMoves: [], inCheck: false,
	};
}

/** The first field of a FEN: where every piece stands. */
function placement({ squares }: ChessPosition): string {
	return Array.from({ length: 8 }, (_, row) => squares.slice((7 - row) * 8, (8 - row) * 8)
		.map(piece => piece ? (piece.white ? piece.letter.toUpperCase() : piece.letter) : '1').join('')
		.replace(/1+/g, empty => String(empty.length))).join('/');
}

/** Whether a piece moves that way at all, leaving the safety of its own king aside. It tells a
 *  refusal apart: "a knight does not go there" from "that leaves your king in check". */
export function reaches(position: ChessPosition, from: number, to: number): boolean {
	const piece = position.squares[from];
	if (!piece || position.squares[to]?.white === piece.white) return false;
	if (piece.letter !== 'p') return attacks(position, from, to);
	if (position.squares[to]) return attacks(position, from, to);
	const forward = piece.white ? 1 : -1;
	const steps = (rankOf(to) - rankOf(from)) * forward;
	if (fileOf(from) !== fileOf(to)) return false;
	const fromHome = rankOf(from) === (piece.white ? 1 : 6);
	return steps === 1 || (steps === 2 && fromHome && !position.squares[from + 8 * forward]);
}

/** Whether these squares ask for an en passant capture of the pawn that has just passed. Read from
 *  the last move, because a FEN names the square only when the capture is legal. */
export function capturesEnPassant(
	position: ChessPosition, moves: readonly ChessMoveRecord[], from: number, to: number,
): boolean {
	const last = moves[moves.length - 1];
	if (last?.piece !== 'p' || position.squares[from]?.letter !== 'p' || position.squares[to]) return false;
	const passed = moveSquares(last.uci);
	return Math.abs(passed.to - passed.from) === 16 && (passed.to + passed.from) / 2 === to
		&& attacks(position, from, to);
}

/** When these squares are a king's castling step: the FEN letter of that right and the squares
 *  between the king and the rook. */
export function castlingSide(
	position: ChessPosition, from: number, to: number,
): { right: string; between: number[] } | null {
	const king = position.squares[from];
	if (king?.letter !== 'k' || from !== squareIndex(king.white ? 'e1' : 'e8')) return null;
	const short = to === from + 2;
	if (!short && to !== from - 2) return null;
	const right = short ? 'k' : 'q';
	return {
		right: king.white ? right.toUpperCase() : right,
		between: short ? [from + 1, from + 2] : [from - 1, from - 2, from - 3],
	};
}

// ── Legal moves ──────────────────────────────────────────────────────────────

/** A UCI move taken apart. */
export function moveSquares(uci: string): { from: number; to: number; promotion: string | null } {
	return { from: squareIndex(uci.slice(0, 2)), to: squareIndex(uci.slice(2, 4)), promotion: uci[4] ?? null };
}

/** The legal moves between two squares: none, one, or the four promotions. */
export function movesBetween(legal: readonly ChessMoveOption[], from: number, to: number): ChessMoveOption[] {
	const prefix = squareName(from) + squareName(to);
	return legal.filter(move => move.uci.startsWith(prefix));
}

/** Where the piece on `from` may go, without repeats, in the order given by `order`. */
export function destinationsFrom(legal: readonly ChessMoveOption[], from: number, order: readonly number[]): number[] {
	const reachable = new Set(legal.filter(move => move.uci.startsWith(squareName(from)))
		.map(move => moveSquares(move.uci).to));
	return order.filter(square => reachable.has(square));
}

/** The squares of the pieces that have a legal move, in the order given. */
export function movableSquares(legal: readonly ChessMoveOption[], order: readonly number[]): number[] {
	const movable = new Set(legal.map(move => moveSquares(move.uci).from));
	return order.filter(square => movable.has(square));
}

// ── Typed moves ──────────────────────────────────────────────────────────────

export type TypedMove =
	| { kind: 'move'; move: ChessMoveOption }
	/** It reads as a move, but it is not a legal one now. */
	| { kind: 'illegal' }
	/** It cannot be read as a move at all. */
	| { kind: 'unreadable' }
	/** Several pieces can do it. */
	| { kind: 'ambiguous'; from: number[] }
	/** A pawn promotes and the piece was not named. */
	| { kind: 'promotion' };

/** Piece letter as typed (uppercase) → FEN letter, in the player's language first. An English
 *  letter still works unless the language gives it to another piece: "R" is the king in Spanish,
 *  and must never quietly play the rook. */
function typedLetters(t: Translate): Map<string, string> {
	const letters = new Map<string, string>();
	for (const fen of Object.keys(KEY_SUFFIX)) {
		if (fen !== 'p') letters.set(pieceLetter(fen, t), fen);
	}
	for (const fen of 'KQRBN') if (!letters.has(fen)) letters.set(fen, fen.toLowerCase());
	return letters;
}

/** The piece a key names, by the letter it has in a typed move; the pawn, which has none there, by
 *  the initial of its name. Null when the key is no piece. */
export function pieceForKey(key: string, t: Translate): string | null {
	const typed = key.toUpperCase();
	return typedLetters(t).get(typed) ?? (typed === pieceLetter('p', t) ? 'p' : null);
}

/** What O and then this key would do, for the keyboard help; null when the key is no piece. */
export function describePieceKey(event: KeyboardEvent, t: Translate): string | null {
	const letter = event.ctrlKey || event.altKey || event.metaKey ? null : pieceForKey(event.key, t);
	if (!letter) return null;
	return t(event.shiftKey ? 'game.chess_help_find_rival' : 'game.chess_help_find_mine',
		{ piece: pieceNoun(letter, t), the_piece: t(`game.chess_the${KEY_SUFFIX[letter]}`) });
}

/**
 * Resolve typed text against the legal moves: coordinates ("e2e4", "e2 e4", "e7e8q") or notation
 * ("Nf3", "exd6", "O-O", "e8=Q"), in any case, with the piece letters of the player's language.
 */
export function parseTypedMove(
	text: string,
	legal: readonly ChessMoveOption[],
	position: ChessPosition,
	t: Translate,
): TypedMove {
	const compact = text.trim().replace(/[\s.,;:x×=+#!?()-]/gi, '')
		.replace(/([1-8])ep$/i, '$1'); // "exd6 e.p.", however it is spaced
	if (/^[o0]{2,3}$/i.test(compact)) {
		const san = compact.length === 2 ? 'O-O' : 'O-O-O';
		const move = legal.find(option => option.san.replace(/[+#]/g, '') === san);
		return move ? { kind: 'move', move } : { kind: 'illegal' };
	}

	const letters = typedLetters(t);
	const promotionOf = (typed: string | undefined) => typed ? letters.get(typed.toUpperCase()) ?? null : null;

	const coordinates = /^([a-h][1-8])([a-h][1-8])([a-z])?$/i.exec(compact);
	if (coordinates) {
		const from = squareIndex(coordinates[1].toLowerCase());
		const to = squareIndex(coordinates[2].toLowerCase());
		return choose(movesBetween(legal, from, to), coordinates[3], promotionOf(coordinates[3]));
	}

	// A leading letter may be a file or a piece ("b" is both a file and the bishop). Capitals
	// name pieces and lowercase names files, as in print. A lowercase letter that no pawn can
	// answer is tried as the piece, so somebody who never touches Shift can still play; a capital
	// is tried as a file only when it cannot be read as a piece at all ("B4").
	const readings: { letter: string; rest: string }[] = [];
	const asPiece = letters.get(compact[0]?.toUpperCase() ?? '');
	const piece = asPiece ? { letter: asPiece, rest: compact.slice(1) } : null;
	const pawn = { letter: 'p', rest: compact };
	if (piece && compact[0] === compact[0].toUpperCase()) readings.push(piece, pawn);
	else readings.push(pawn, ...(piece ? [piece] : []));

	let readable = false;
	for (const reading of readings) {
		const match = /^([a-h])?([1-8])?([a-h][1-8])([a-z])?$/i.exec(reading.rest);
		if (!match) continue;
		readable = true;
		const [, file, rank, target, promotion] = match;
		const to = squareIndex(target.toLowerCase());
		const found = legal.filter(option => {
			const move = moveSquares(option.uci);
			return move.to === to && position.squares[move.from]?.letter === reading.letter
				&& (!file || FILES[fileOf(move.from)] === file.toLowerCase())
				&& (!rank || rankOf(move.from) + 1 === Number(rank));
		});
		if (found.length === 0) {
			// The player named a piece: a pawn must never quietly move in its place.
			if (reading === piece && readings[0] === piece) return { kind: 'illegal' };
			continue;
		}
		const origins = [...new Set(found.map(option => moveSquares(option.uci).from))];
		if (origins.length > 1) return { kind: 'ambiguous', from: origins };
		return choose(found, promotion, promotionOf(promotion));
	}
	return { kind: readable ? 'illegal' : 'unreadable' };
}

/** Settle the moves between two squares on the promotion that was typed, if any. */
function choose(found: ChessMoveOption[], typed: string | undefined, promotion: string | null): TypedMove {
	if (found.length === 0) return { kind: 'illegal' };
	if (found.length === 1) return typed ? { kind: 'illegal' } : { kind: 'move', move: found[0] };
	if (!typed) return { kind: 'promotion' };
	const move = found.find(option => moveSquares(option.uci).promotion === promotion);
	return move ? { kind: 'move', move } : { kind: 'promotion' };
}

// ── Words ────────────────────────────────────────────────────────────────────

/** The letter a piece has in the notation of the player's language. */
export function pieceLetter(letter: string, t: Translate): string {
	return t(`game.chess_letter${KEY_SUFFIX[letter]}`);
}

/** "white knight". */
export function pieceLabel(piece: ChessPiece, t: Translate): string {
	return t(`game.chess_${piece.white ? 'white' : 'black'}${KEY_SUFFIX[piece.letter]}`);
}

/** "knight", for lines that already say whose it is. */
export function pieceNoun(letter: string, t: Translate): string {
	return t(`game.chess_noun${KEY_SUFFIX[letter]}`);
}

/** A sentence starts with a capital; the words it is built from do not. */
export function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The squares of one side's pieces of a kind, in the order they are always listed. */
export function piecesOfKind(position: ChessPosition, letter: string, white: boolean): number[] {
	return position.squares.flatMap((piece, square) => piece?.letter === letter && piece.white === white ? [square] : [])
		.sort((a, b) => squareName(a).localeCompare(squareName(b)));
}

/** Every piece of one side, most valuable first. */
export function piecesOfSide(position: ChessPosition, white: boolean): number[] {
	return LISTING_ORDER.flatMap(letter => piecesOfKind(position, letter, white));
}

/** "rooks", for a sentence that counts none. */
export function pieceNouns(letter: string, t: Translate): string {
	return t(`game.chess_nouns${KEY_SUFFIX[letter]}`);
}

/** "king e1 and rooks a1 and h1", for the given squares of one side. */
export function pieceListing(position: ChessPosition, squares: readonly number[], t: Translate): string {
	return joinList(LISTING_ORDER.flatMap(letter => {
		const names = squares.filter(square => position.squares[square]?.letter === letter).map(squareName).sort();
		if (names.length === 0) return [];
		const noun = names.length === 1 ? pieceNoun(letter, t) : pieceNouns(letter, t);
		return [`${noun} ${joinList(names)}`];
	}));
}

// ── The board in words ───────────────────────────────────────────────────────

/** How many like squares in a row are worth saying as a stretch, "a2 to d2". */
const STRETCH = 3;

/** A run of squares in the order given, empty ones and rows of pawns said together:
 *  "empty a4 to c4, white pawn d4, black pawn e4". */
function contentsOf(position: ChessPosition, squares: readonly number[], t: Translate): string {
	const kindOf = (square: number) => {
		const piece = position.squares[square];
		return piece ? pieceLabel(piece, t) : '';
	};
	const runs: number[][] = [];
	for (const square of squares) {
		const run = runs[runs.length - 1];
		if (run && kindOf(run[0]) === kindOf(square)) run.push(square);
		else runs.push([square]);
	}
	return runs.flatMap(run => {
		const piece = position.squares[run[0]];
		const ends = { from: squareName(run[0]), to: squareName(run[run.length - 1]) };
		if (!piece) {
			return [t(run.length === 1 ? 'game.chess_line_empty_one'
				: run.length < STRETCH ? 'game.chess_line_empty_two' : 'game.chess_line_empty', ends)];
		}
		if (piece.letter === 'p' && run.length >= STRETCH) {
			return [t(piece.white ? 'game.chess_line_white_pawns' : 'game.chess_line_black_pawns', ends)];
		}
		return run.map(square => `${pieceLabel(piece, t)} ${squareName(square)}`);
	}).join(', ');
}

/** One rank as drawn, left to right: "Rank 4: empty a4 to c4, white pawn d4, empty e4 to h4." */
export function rankSentence(position: ChessPosition, rank: number, whiteAtBottom: boolean, t: Translate): string {
	const squares = visualOrder(whiteAtBottom).filter(square => rankOf(square) === rank);
	const name = String(rank + 1);
	return squares.some(square => position.squares[square])
		? t('game.chess_rank', { rank: name, contents: contentsOf(position, squares, t) })
		: t('game.chess_rank_empty', { rank: name });
}

/** One file from the player's own side of the board to the far one. */
export function fileSentence(position: ChessPosition, file: number, whiteAtBottom: boolean, t: Translate): string {
	const squares = visualOrder(whiteAtBottom).filter(square => fileOf(square) === file).reverse();
	return squares.some(square => position.squares[square])
		? t('game.chess_file', { file: FILES[file], contents: contentsOf(position, squares, t) })
		: t('game.chess_file_empty', { file: FILES[file] });
}

/** The position by areas, what holds it together first and every rank last. Facts only: it never
 *  says what is good, weak or in danger. The side at the bottom goes first. */
export function boardOverview(
	position: ChessPosition, whiteAtBottom: boolean, t: Translate,
): { heading: string; lines: string[] }[] {
	const sides = [whiteAtBottom, !whiteAtBottom];
	const occupied = position.squares.flatMap((piece, square) => piece ? [square] : []);
	const pawns = occupied.filter(square => position.squares[square]!.letter === 'p');
	const isWhite = (square: number) => position.squares[square]!.white;

	const kings = sides.map(white => {
		const king = kingSquare(position, white);
		const beside = occupied.filter(square => attacks(position, king, square));
		const own = beside.filter(square => isWhite(square) === white);
		const rivals = beside.filter(square => isWhite(square) !== white);
		return [
			capitalize(t(own.length > 0 ? 'game.chess_overview_king' : 'game.chess_overview_king_alone', {
				king: pieceLabel({ letter: 'k', white }, t), square: squareName(king), pieces: pieceListing(position, own, t),
			})),
			...(rivals.length > 0 ? [t(white ? 'game.chess_overview_black_beside' : 'game.chess_overview_white_beside',
				{ pieces: pieceListing(position, rivals, t) })] : []),
		].join(' ');
	});
	const pawnLines = sides.map(white => {
		const names = pawns.filter(square => isWhite(square) === white).map(squareName).sort();
		return t(names.length > 0 ? 'game.chess_overview_pawns' : 'game.chess_overview_no_pawns',
			{ side: t(white ? 'game.chess_side_white' : 'game.chess_side_black'), squares: joinList(names) });
	});
	const order = visualOrder(whiteAtBottom);
	const centre = order.filter(square => [3, 4].includes(fileOf(square)) && [3, 4].includes(rankOf(square)));
	const open = [...FILES].filter((_, file) => !pawns.some(square => fileOf(square) === file));
	return [
		{ heading: t('game.chess_overview_kings'), lines: kings },
		{ heading: t('game.chess_overview_pawns_title'), lines: pawnLines },
		{
			heading: t('game.chess_overview_centre'),
			lines: [centre.slice(0, 2), centre.slice(2)].map(row => `${capitalize(contentsOf(position, row, t))}.`),
		},
		{
			heading: t('game.chess_overview_open_files'),
			lines: [open.length > 0 ? t('game.chess_overview_files_without_pawns', { files: joinList(open) })
				: t('game.chess_overview_no_open_files')],
		},
		{
			heading: t('game.chess_overview_ranks'),
			lines: order.filter((_, cell) => cell % 8 === 0).map(square => rankSentence(position, rankOf(square), whiteAtBottom, t)),
		},
	];
}

/** Who attacks and who defends a piece, and whether it is pinned. `subject` names the piece. */
export function safetySentence(
	position: ChessPosition, square: number, passed: number | null, subject: string, t: Translate,
): string {
	const { letter, white } = position.squares[square]!;
	const listed = (squares: number[], some: string, none: string) => squares.length === 0 ? t(none)
		: t(some, { pieces: pieceListing(position, squares, t) });
	const attackers = capturersOf(position, square, passed);
	const defenders = letter === 'k' ? null : attackersOf(position, square, white); // a king needs none
	const parts = [subject];
	if (attackers.length === 0 && defenders?.length === 0) parts.push(t('game.chess_left_alone'));
	else {
		parts.push(listed(attackers, 'game.chess_attacked_by', 'game.chess_not_attacked'));
		if (defenders) parts.push(listed(defenders, 'game.chess_defended_by', 'game.chess_undefended'));
	}
	const pinner = pinnerOf(position, square);
	const pin = pinner === null ? '' : ` ${t('game.chess_pinned', { piece: pieceListing(position, [pinner], t) })}`;
	return `${capitalize(parts.join(', '))}.${pin}`;
}

/** What a piece attacks and what it defends. `subject` names the piece. */
export function targetsSentence(
	position: ChessPosition, square: number, passed: number | null, subject: string, t: Translate,
): string {
	const { attacked, defended } = targetsOf(position, square, passed);
	const parts = [
		attacked.length > 0 && t('game.chess_attacking', { pieces: pieceListing(position, attacked, t) }),
		defended.length > 0 && t('game.chess_defending', { pieces: pieceListing(position, defended, t) }),
	].filter(Boolean);
	return `${capitalize([subject, ...(parts.length > 0 ? parts : [t('game.chess_no_targets')])].join(', '))}.`;
}

// ── Lines ────────────────────────────────────────────────────────────────────

/** The eight directions as drawn, clockwise from straight up. */
const DIRECTIONS = [
	{ name: 'up', dx: 0, dy: -1 }, { name: 'up_right', dx: 1, dy: -1 },
	{ name: 'right', dx: 1, dy: 0 }, { name: 'down_right', dx: 1, dy: 1 },
	{ name: 'down', dx: 0, dy: 1 }, { name: 'down_left', dx: -1, dy: 1 },
	{ name: 'left', dx: -1, dy: 0 }, { name: 'up_left', dx: -1, dy: -1 },
] as const;

/** One line of a queen, rook or bishop: the last square it gets to (null when it is shut at once)
 *  and the piece the line runs into, which it can capture when that is also the last square. */
interface PieceLine {
	readonly direction: string;
	readonly end: number | null;
	readonly blocker: number | null;
}

const slides = (letter: string): boolean => letter === 'q' || letter === 'r' || letter === 'b';

/** The lines of the piece on `square`, leaving out those that start at the edge of the board. */
function linesFrom(position: ChessPosition, square: number, whiteAtBottom: boolean): PieceLine[] {
	const { letter, white } = position.squares[square]!;
	return DIRECTIONS.flatMap(({ name, dx, dy }): PieceLine[] => {
		if (letter === 'r' && dx && dy || letter === 'b' && !(dx && dy)) return [];
		const reached = slideAlong(position, square, dx, dy, whiteAtBottom);
		if (!reached) return [];
		const there = position.squares[reached.square];
		if (there?.white !== white) return [{ direction: name, end: reached.square, blocker: there ? reached.square : null }];
		const end = reached.empty > 0 ? visualStep(reached.square, -dx, -dy, whiteAtBottom) : null;
		return [{ direction: name, end, blocker: reached.square }];
	});
}

/** "there is a white rook", for a sentence that finds it somewhere. */
function thereIs(position: ChessPosition, square: number, t: Translate): string {
	const { letter, white } = position.squares[square]!;
	return t(`game.chess_there_is_${white ? 'white' : 'black'}${KEY_SUFFIX[letter]}`);
}

/** "to a8, where there is a white rook", "to c5, because there is a black pawn on d5", "to a8". */
function runTo(position: ChessPosition, line: PieceLine & { end: number }, t: Translate): string {
	const to = squareName(line.end);
	if (line.blocker === null) return t('game.chess_run_edge', { to });
	const vars = { to, at: squareName(line.blocker), found: thereIs(position, line.blocker, t) };
	return t(line.blocker === line.end ? 'game.chess_run_capture' : 'game.chess_run_stopped', vars);
}

/** How far a piece gets: line by line for a queen, a rook or a bishop, square by square for the
 *  others. What it can capture comes first and the lines that are shut last. Like every question
 *  about the picture it leaves checks aside, but says when the piece is pinned. `castles` are the
 *  squares a king may castle to now, which the picture alone does not tell. */
export function reachSentence(
	position: ChessPosition, square: number, passed: number | null, subject: string,
	castles: readonly number[], whiteAtBottom: boolean, t: Translate,
): string {
	const { letter, white } = position.squares[square]!;
	const pinner = pinnerOf(position, square);
	const parts = [`${capitalize(subject)}.`,
		...(pinner === null ? [] : [t('game.chess_pinned', { piece: pieceListing(position, [pinner], t) })])];
	if (slides(letter)) {
		const order = ({ end, blocker }: PieceLine) => end === null ? 2 : end === blocker ? 0 : 1;
		parts.push(...linesFrom(position, square, whiteAtBottom).sort((a, b) => order(a) - order(b)).map(line => {
			const run = line.end === null
				? t('game.chess_run_shut', { at: squareName(line.blocker!), found: thereIs(position, line.blocker!, t) })
				: runTo(position, { ...line, end: line.end }, t);
			return `${capitalize(t(`game.chess_direction_${line.direction}`))}, ${run}.`;
		}));
		return parts.join(' ');
	}
	const { attacked } = targetsOf(position, square, passed);
	const rivalKing = attacked.find(to => position.squares[to]!.letter === 'k');
	const captures = safeFor(position, square, attacked.filter(to => to !== rivalKing));
	const free = safeFor(position, square, visualOrder(whiteAtBottom)
		.filter(to => !position.squares[to] && reaches(position, square, to)));
	if (rivalKing !== undefined) {
		parts.push(t(white ? 'game.chess_reach_checks_black' : 'game.chess_reach_checks_white', { square: squareName(rivalKing) }));
	}
	if (captures.length > 0) parts.push(t('game.chess_reach_captures', { pieces: pieceListing(position, captures, t) }));
	if (free.length > 0) parts.push(t('game.chess_reach_squares', { squares: joinList(free.map(squareName)) }));
	if (castles.length > 0) parts.push(t('game.chess_reach_castles', { squares: joinList(castles.map(squareName)) }));
	if (captures.length + free.length === 0) parts.push(t('game.chess_reach_nowhere'));
	return parts.join(' ');
}

/** A king never steps where it could be captured; no other piece is held back by that. */
function safeFor(position: ChessPosition, from: number, squares: number[]): number[] {
	const piece = position.squares[from]!;
	if (piece.letter !== 'k') return squares;
	return squares.filter(to => {
		const moved = { ...position, squares: position.squares.map((there, at) => at === to ? piece : at === from ? null : there) };
		return attackersOf(moved, to, !piece.white).length === 0;
	});
}

/** The board as it was before the last move, or null when none has been played. */
export function beforeLastMove(chess: ChessState): ChessPosition | null {
	return chess.moves.length === 0 ? null
		: chess.moves.slice(0, -1).reduce((position, move) => afterMove(position, move.uci), parseFen(chess.startFen));
}

/** Every line of a queen, rook or bishop that a move made longer or shorter, except those of the
 *  pieces that moved. The side at the bottom goes first, and longer lines before shorter ones. */
export function lineChanges(before: ChessPosition, after: ChessPosition, whiteAtBottom: boolean, t: Translate): string[] {
	const changes = visualOrder(whiteAtBottom).flatMap(square => {
		const piece = after.squares[square];
		const old = before.squares[square];
		if (!piece || !slides(piece.letter) || old?.letter !== piece.letter || old.white !== piece.white) return [];
		const lengthTo = (end: number | null) => end === null ? 0
			: Math.max(Math.abs(fileOf(end) - fileOf(square)), Math.abs(rankOf(end) - rankOf(square)));
		const previous = linesFrom(before, square, whiteAtBottom);
		return linesFrom(after, square, whiteAtBottom).flatMap((line, index) => {
			const grown = lengthTo(line.end) - lengthTo(previous[index].end);
			if (grown === 0) return [];
			const vars = { piece: pieceLabel(piece, t), square: squareName(square) };
			const text = line.end === null
				? t('game.chess_line_now_shut', {
					...vars, direction: t(`game.chess_direction_${line.direction}`),
					at: squareName(line.blocker!), found: thereIs(after, line.blocker!, t),
				})
				: t(grown > 0 ? 'game.chess_line_now_longer' : 'game.chess_line_now_shorter',
					{ ...vars, run: runTo(after, { ...line, end: line.end }, t) });
			return [{ text: capitalize(text), rank: (piece.white === whiteAtBottom ? 0 : 2) + (grown > 0 ? 0 : 1) }];
		});
	});
	return changes.sort((a, b) => a.rank - b.rank).map(change => change.text);
}

/** The squares a sentence names, in the order they are heard. Their names are the same in every
 *  language, and nothing else the board says looks like one. */
export function squaresNamedIn(text: string): number[] {
	return [...new Set([...text.matchAll(/\b[a-h][1-8]\b/g)].map(match => squareIndex(match[0])))];
}

/** What a side has captured so far: "a knight and 2 pawns", or null when nothing yet. */
export function capturedListing(chess: ChessState, white: boolean, t: Translate): string | null {
	const taken = chess.moves.filter(move => move.white === white && move.captured).map(move => move.captured!);
	const parts = LISTING_ORDER.flatMap(letter => {
		const count = taken.filter(item => item === letter).length;
		if (count === 0) return [];
		return [count === 1 ? pieceNoun(letter, t) : `${count} ${t(`game.chess_nouns${KEY_SUFFIX[letter]}`)}`];
	});
	return parts.length ? joinList(parts) : null;
}

/** Standard notation with the piece letters of the player's language. */
export function localizedSan(san: string, t: Translate): string {
	return san.startsWith('O') ? san : san.replace(/[KQRBN]/g, letter => pieceLetter(letter.toLowerCase(), t));
}

/** A move already played, in words: "knight from g1 captures pawn on e5, check". */
export function moveInWords(move: ChessMoveRecord, t: Translate): string {
	const vars = {
		piece: pieceNoun(move.piece, t),
		from: move.uci.slice(0, 2),
		to: move.uci.slice(2, 4),
		captured: move.captured ? pieceNoun(move.captured, t) : '',
	};
	const parts = [
		move.castling === 'short' ? t('game.chess_words_castled_short')
			: move.castling ? t('game.chess_words_castled_long')
			: move.enPassant ? t('game.chess_words_en_passant', vars)
			: move.captured ? t('game.chess_words_captured', vars)
			: t('game.chess_words_moved', vars),
	];
	if (move.promotion) parts.push(t('game.chess_words_promoted', { piece: pieceNoun(move.promotion, t) }));
	if (move.san.endsWith('#')) parts.push(t('game.chess_words_mate'));
	else if (move.san.endsWith('+')) parts.push(t('game.chess_words_check'));
	return parts.join(', ');
}

/** The sentence the server used for this move, to read it again word for word. */
export function moveAnnouncement(
	move: ChessMoveRecord, playerName: string, mine: boolean,
): { key: string; vars: Record<string, unknown> } {
	const base = move.castling === 'short' ? 'game.chess_castled_short'
		: move.castling ? 'game.chess_castled_long'
		: move.enPassant ? 'game.chess_captured_en_passant'
		: move.promotion && move.captured ? 'game.chess_captured_and_promoted'
		: move.promotion ? 'game.chess_promoted'
		: move.captured ? 'game.chess_captured'
		: 'game.chess_moved';
	return {
		key: mine ? `${base}_self` : base,
		vars: {
			player: playerName,
			piece: `game.chess_the${KEY_SUFFIX[move.piece]}`,
			from: move.uci.slice(0, 2),
			to: move.uci.slice(2, 4),
			...(move.captured && { captured: `game.chess_the${KEY_SUFFIX[move.captured]}` }),
			...(move.promotion && { promotion: `game.chess_a${KEY_SUFFIX[move.promotion]}` }),
		},
	};
}

const DRAW_REASONS: Readonly<Record<string, string>> = {
	stalemate: 'game.chess_draw_stalemate',
	repetition: 'game.chess_draw_repetition',
	fifty_moves: 'game.chess_draw_fifty_moves',
	insufficient_material: 'game.chess_draw_insufficient_material',
	agreement: 'game.chess_draw_agreement',
	timeout_draw: 'game.chess_draw_timeout',
};

/** Why a chess match was drawn, in the words the server announced; null for anything else. */
export function chessDrawReason(state: WireGameState, t: Translate): string | null {
	const chess = state.chess;
	const key = chess?.outcome ? DRAW_REASONS[chess.outcome] : undefined;
	if (!chess || !key) return null;
	const stuck = parseFen(chess.fen).whiteToMove ? chess.whitePlayerId : chess.blackPlayerId;
	return t(key, { player: state.players.find(player => player.id === stuck)?.name ?? '' });
}

/** How a chess match was won, in the sentences the server announced: the mating move and
 *  "Checkmate.", who ran out of time or who resigned. Null when nobody has won. */
export function chessWinReason(state: WireGameState, myPlayerId: string | null, t: Translate): string | null {
	const chess = state.chess;
	if (!chess || !state.winnerId) return null;
	const nameOf = (id: string) => state.players.find(player => player.id === id)?.name ?? '';
	if (chess.outcome === 'checkmate') {
		const mate = chess.moves[chess.moves.length - 1];
		if (!mate) return t('game.chess_checkmate');
		const mover = mate.white ? chess.whitePlayerId : chess.blackPlayerId;
		const { key, vars } = moveAnnouncement(mate, nameOf(mover), mover === myPlayerId);
		return `${t(key, vars)} ${t('game.chess_checkmate')}`;
	}
	const loser = state.winnerId === chess.whitePlayerId ? chess.blackPlayerId : chess.whitePlayerId;
	const mine = loser === myPlayerId;
	if (chess.outcome === 'timeout') {
		return t(mine ? 'game.chess_timeout_self' : 'game.chess_timeout', { player: nameOf(loser) });
	}
	// The server gives a resignation no outcome of its own: it is the only other way to lose.
	if (chess.outcome) return null;
	return t(mine ? 'game.chess_resigned_self' : 'game.chess_resigned', { player: nameOf(loser) });
}

/** Bots below this strength are weakened past what the engine measures. */
const MEASURED_ELO_FROM = 1320;

/** Whether a bot's strength is only a guide, and so has to be said to be one. */
export function isApproximateElo(elo: number): boolean {
	return elo < MEASURED_ELO_FROM;
}

/** The strength of a bot in words, or null for a person. */
export function botStrengthLabel(elo: number | null | undefined, t: Translate): string | null {
	if (elo === null || elo === undefined) return null;
	return t(isApproximateElo(elo) ? 'game.chess_bot_elo_approximate' : 'game.chess_bot_elo', { elo });
}

/** How a side stands on material: "3 points of material ahead". */
export function materialLabel(position: ChessPosition, white: boolean, t: Translate): string {
	const lead = materialBalance(position) * (white ? 1 : -1);
	if (lead === 0) return t('game.chess_material_even');
	const points = Math.abs(lead);
	if (points === 1) return t(lead > 0 ? 'game.chess_material_ahead_one' : 'game.chess_material_behind_one');
	return t(lead > 0 ? 'game.chess_material_ahead' : 'game.chess_material_behind', { points });
}

/** The players panel's line: colour, material, captures and, for a bot, its strength. */
export function chessIdentity(state: GameState, playerId: string, t: Translate): string | null {
	const chess = state.chess;
	if (!chess || (playerId !== chess.whitePlayerId && playerId !== chess.blackPlayerId)) return null;
	const white = playsWhite(chess, playerId);
	const captured = capturedListing(chess, white, t);
	const strength = botStrengthLabel(state.players.find(player => player.id === playerId)?.botElo, t);
	return [
		`${t(white ? 'game.chess_side_white' : 'game.chess_side_black')}, ${materialLabel(parseFen(chess.fen), white, t)}.`,
		...(captured ? [t('game.chess_captured_pieces', { pieces: captured })] : []),
		...(strength ? [`${strength}.`] : []),
	].join(' ');
}

/** Whether this player may offer a draw now; mirrors the server's rule so the button can explain
 *  itself. A refused offer cannot be repeated until that side has moved again. */
export function canOfferDraw(chess: ChessState, playerId: string): boolean {
	if (chess.outcome || chess.drawOfferedBy) return false;
	const white = playerId === chess.whitePlayerId;
	const offeredAt = white ? chess.whiteOfferedAt : chess.blackOfferedAt;
	return offeredAt === null || offeredAt === undefined
		|| chess.moves.slice(offeredAt).some(move => move.white === white);
}
