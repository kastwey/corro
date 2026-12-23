// test/helpers/chess.ts — a chess match as the server describes it, for the board's tests.

import type { ChessMoveRecord, GameState } from '../../src/models.js';

const INITIAL = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const OPENING_MOVES = [...'abcdefgh'].flatMap(file => [`${file}2${file}3`, `${file}2${file}4`])
	.concat('b1a3', 'b1c3', 'g1f3', 'g1h3').join(' ');

/** The server's own sentence for "g1f3", with its nested piece key as the fake i18n leaves it. */
export const ANNOUNCED = 'You move $t(game.chess_the_knight) from g1 to f3.';

export interface Game {
	state: GameState;
	me: string;
}

/** Ana ("w") has White and Berto ("b") Black. `legal` is "uci" or "uci:san", space-separated. */
export function game(options: {
	fen?: string; legal?: string; me?: string; inCheck?: boolean; moves?: ChessMoveRecord[];
} = {}): Game {
	const fen = options.fen ?? INITIAL;
	return {
		me: options.me ?? 'w',
		state: {
			gameType: 'chess', isGameOver: false, currentTurn: 'w', squares: [],
			players: [{ id: 'w', name: 'Ana' }, { id: 'b', name: 'Berto' }],
			chess: {
				whitePlayerId: 'w', blackPlayerId: 'b', startFen: fen, fen, inCheck: options.inCheck ?? false,
				legalMoves: (options.legal ?? (options.fen ? '' : OPENING_MOVES)).split(' ').filter(Boolean)
					.map(entry => ({ uci: entry.split(':')[0], san: entry.split(':')[1] ?? entry })),
				moves: options.moves ?? [],
			},
		} as unknown as GameState,
	};
}

export function record(uci: string, san: string, piece: string, white = true): ChessMoveRecord {
	return { uci, san, piece, white };
}

/** Advance the match by one move, as the next authoritative state would. */
export function play(target: Game, move: ChessMoveRecord, fen: string): void {
	const chess = target.state.chess!;
	Object.assign(chess, { fen, moves: [...chess.moves, move], legalMoves: [] });
}
