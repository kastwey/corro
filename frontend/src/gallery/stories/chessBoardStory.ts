// gallery/stories/chessBoardStory.ts — the chess board (chessBoard.ts) over three positions.
//
// The board takes its legal moves from the server, so each position carries its own, and a move is
// answered here by a few lines that put the pieces where they go and stop: there is no opponent.
// Between them the positions reach every mark the board draws and both of its dialogs.

import { ChessBoard } from '../../chessBoard.js';
import { afterMove, moveAnnouncement, moveSquares, parseFen, squareName, type ChessPiece } from '../../chessRules.js';
import type { ChessMoveRecord, GameState } from '../../models.js';
import { popupMenu } from '../../popupMenu.js';
import { soundEvents } from '../../soundEvents.js';
import type { Story } from '../stories.js';

interface Setup {
	name: string;
	fen: string;
	inCheck: boolean;
	/** "uci:san" pairs. */
	legal: string;
	moves: ChessMoveRecord[];
}

const played = (list: string, records: Partial<ChessMoveRecord>[] = []): ChessMoveRecord[] =>
	list.split(' ').map((entry, index) => {
		const [uci, san, piece] = entry.split(':');
		return { uci, san, piece, white: index % 2 === 0, ...records[index] };
	});

const SETUPS: readonly Setup[] = [
	{
		name: 'Opening',
		fen: 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
		inCheck: false,
		legal: 'b5c6:Bxc6 b5a6:Bxa6 b5c4:Bc4 b5a4:Ba4 b5d3:Bd3 b5e2:Be2 b5f1:Bf1 f3g5:Ng5 f3e5:Nxe5 f3h4:Nh4 '
			+ 'f3d4:Nd4 f3g1:Ng1 h1g1:Rg1 h1f1:Rf1 e1e2:Ke2 e1f1:Kf1 d1e2:Qe2 b1c3:Nc3 b1a3:Na3 e1g1:O-O h2h3:h3 '
			+ 'g2g3:g3 d2d3:d3 c2c3:c3 b2b3:b3 a2a3:a3 h2h4:h4 g2g4:g4 d2d4:d4 c2c4:c4 b2b4:b4 a2a4:a4',
		moves: played('e2e4:e4:p e7e5:e5:p g1f3:Nf3:n b8c6:Nc6:n f1b5:Bb5:b a7a6:a6:p'),
	},
	{
		name: 'In check',
		fen: 'rnb1kbnr/ppp1pppp/8/4q3/8/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 4',
		inCheck: true,
		legal: 'c3e4:Ne4 c3e2:Nce2 g1e2:Nge2 f1e2:Be2 d1e2:Qe2',
		moves: played('e2e4:e4:p d7d5:d5:p e4d5:exd5:p d8d5:Qxd5:q b1c3:Nc3:n d5e5:Qe5+:q',
			[{}, {}, { captured: 'p' }, { captured: 'p' }]),
	},
	{
		name: 'Promotion',
		fen: '2r3k1/1P3ppp/8/3pP3/8/5N2/5PPP/6K1 w - d6 0 30',
		inCheck: false,
		legal: 'f3g5:Ng5 f3h4:Nh4 f3d4:Nd4 f3d2:Nd2 f3e1:Ne1 g1h1:Kh1 g1f1:Kf1 b7c8q:bxc8=Q# b7c8r:bxc8=R# '
			+ 'b7c8b:bxc8=B b7c8n:bxc8=N b7b8q:b8=Q b7b8r:b8=R b7b8b:b8=B b7b8n:b8=N e5e6:e6 h2h3:h3 g2g3:g3 '
			+ 'h2h4:h4 g2g4:g4 e5d6:exd6',
		moves: [],
	},
];

const ME = 'ana';
const RIVAL = 'berto';

/** Where every match begins; a position with no moves behind it begins at itself. */
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function stateFor(setup: Setup): GameState {
	return {
		gameType: 'chess',
		players: [{ id: ME, name: 'Ana' }, { id: RIVAL, name: 'Berto', botElo: 1200 }],
		currentTurn: ME,
		chess: {
			whitePlayerId: ME, blackPlayerId: RIVAL, startFen: setup.moves.length > 0 ? START : setup.fen, fen: setup.fen, inCheck: setup.inCheck,
			legalMoves: setup.legal.split(' ').map(entry => ({ uci: entry.split(':')[0], san: entry.split(':')[1] })),
			moves: setup.moves,
		},
	} as unknown as GameState;
}

/** The placement field of a FEN, from the 64 squares. */
function placement(squares: readonly (ChessPiece | null)[]): string {
	return Array.from({ length: 8 }, (_, row) => squares.slice((7 - row) * 8, (8 - row) * 8)
		.map(piece => piece ? (piece.white ? piece.letter.toUpperCase() : piece.letter) : '1').join('')
		.replace(/1+/g, run => String(run.length))).join('/');
}

/** Put a move on the board, well enough for a page with no server behind it. */
function answer(state: GameState, uci: string): ChessMoveRecord {
	const chess = state.chess!;
	const before = parseFen(chess.fen);
	const { from, to, promotion } = moveSquares(uci);
	const piece = before.squares[from]!;
	const enPassant = piece.letter === 'p' && from % 8 !== to % 8 && !before.squares[to];
	const captured = enPassant ? 'p' : before.squares[to]?.letter ?? null;
	const castling = piece.letter === 'k' && Math.abs(to - from) === 2 ? (to > from ? 'short' : 'long') : null;
	const record: ChessMoveRecord = {
		uci, white: piece.white, piece: piece.letter, captured, enPassant, castling, promotion,
		san: chess.legalMoves.find(move => move.uci === uci)?.san ?? squareName(to),
	};
	state.currentTurn = piece.white ? chess.blackPlayerId : chess.whitePlayerId;
	Object.assign(chess, {
		fen: `${placement(afterMove(before, uci).squares)} ${piece.white ? 'b' : 'w'} - - 0 1`,
		moves: [...chess.moves, record], legalMoves: [], inCheck: false,
	});
	return record;
}

export const chessBoardStory: Story = {
	id: 'chess-board',
	title: 'Chess board',
	description: 'The arrows walk the squares and each one is spoken. Enter picks a piece up, D visits where '
		+ 'it can go, Enter plays and Escape puts it back. G types a move, H lists them, S reads the status, P '
		+ 'the pieces, X what attacks a square and Shift+X what its piece attacks. U, I, J and K are the diagonals, and '
		+ 'Shift with any direction runs to the next piece. A says how far a piece gets, Shift+L what the last move opened, '
		+ 'T says the time left when there is a clock, E goes to the piece just mentioned and Shift+E back, O and the letter of a piece go to it, and the menu key opens the menu of the square. A position is played once: choose it again to start over.',
	mount(host, context) {
		const positions = document.createElement('div');
		positions.className = 'gallery-list__sort';
		host.appendChild(positions);

		const surface = document.createElement('div');
		// The id is the one the board has in a match: the stylesheet is written against it.
		surface.id = 'board';
		surface.tabIndex = 0;
		surface.setAttribute('role', 'application');
		surface.setAttribute('aria-label', context.t('game.chess_board_label'));
		host.appendChild(surface);

		let state = stateFor(SETUPS[0]);
		let myId = ME;
		const board = new ChessBoard(surface, {
			getGameState: () => state,
			getMyPlayerId: () => myId,
			announce: context.announce,
			announceLater: context.announce,
			tSync: context.t,
			onStep: () => undefined,
			onModeCue: kind => soundEvents.playModeCue(kind === 'armed'),
			motionDisabled: () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true,
			squareFirst: () => false,
			openSquareMenu: (cell, opener) => popupMenu.open({
				ariaLabel: context.t('game.actions_for', { name: board.squareTitle() }),
				anchor: cell,
				reflectAnchorExpansion: false,
				items: board.squareMenuItems(),
				announce: context.announce,
				onClose: () => { board.expectQuietFocus(); opener.focus(); },
				onCancel: () => board.menuDismissed(),
			}),
			commands: {
				move: uci => {
					const record = answer(state, uci);
					const { key, vars } = moveAnnouncement(record, 'Ana', true);
					context.announce(context.t(key, vars));
					board.update(state);
					return Promise.resolve();
				},
			},
		});
		surface.addEventListener('focus', () => board.announceFocus());
		// In a match these come from the engine's keymap (keys.ts), the same for every board.
		const engineKeys: Record<string, () => boolean> = {
			arrowleft: () => board.moveLeft(), arrowright: () => board.moveRight(),
			arrowup: () => board.moveUp(), arrowdown: () => board.moveDown(),
			home: () => board.goToStart(), m: () => board.goToMe(),
			t: () => board.announceTurn(), n: () => board.goToNextPiece(), 'shift+n': () => board.goToPrevPiece(),
		};
		surface.addEventListener('keydown', event => {
			const key = `${event.shiftKey ? 'shift+' : ''}${event.key.toLowerCase()}`;
			if (!event.ctrlKey && !event.altKey && !event.metaKey && engineKeys[key]?.()) event.preventDefault();
		});

		const button = (id: string, label: string, act: () => void) => {
			const element = document.createElement('button');
			element.type = 'button';
			element.className = 'btn';
			element.id = id;
			element.textContent = label;
			element.addEventListener('click', act);
			positions.appendChild(element);
		};
		let ticking: ReturnType<typeof setInterval> | undefined;
		const open = (setup: Setup, player: string) => {
			clearInterval(ticking);
			myId = player;
			state = stateFor(setup);
			board.update(state);
		};
		SETUPS.forEach((setup, index) => button(`story-chess-${index}`, setup.name, () => open(setup, ME)));
		button('story-chess-clock', 'With a clock', () => {
			open(SETUPS[0], ME);
			state.chess!.clock = { whiteMs: 62_000, blackMs: 185_000, incrementMs: 0, runningSince: new Date().toISOString(), elapsedMs: 0 };
			board.update(state);
			// In a match the server ticks.
			ticking = setInterval(() => board.tickClock(), 1000);
		});
		button('story-chess-black', 'Seen by Black', () => open(SETUPS[0], RIVAL));
		board.update(state);
	},
};
