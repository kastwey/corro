// chessBoard.ts — the 8×8 chess board: a grid of real buttons with one exploration cursor.
//
// Two ways in, one behaviour. On a keyboard the focus stays on the board container and a cursor
// (.focused) walks the squares, each one spoken; on a touch screen every square is a button with
// its whole description as its name, so a swipe reads it and a double tap activates it. Both end
// in activate(): the first activation picks a piece up, the second puts it on a square.
//
// My own move is drawn the moment it is chosen, without waiting for the server's answer: it is one
// of the legal moves the server sent. The answer then confirms it, or puts the piece back.
//
// The board never says what a move did. That sentence is the server's, and it reaches everyone.
// What is spoken here is what the player is looking at and why a choice was refused.

import type { BoardNavigator } from './keys.js';
import type { ChessState, GameState } from './models.js';
import type { HelpShortcut } from './shortcuts.js';
import { prefersTouchInteraction } from './browserCapabilities.js';
import { registerStatusKeys, playerName } from './cardBoardShell.js';
import { ChessClockView } from './chessClock.js';
import { chessPieceSvg } from './chessPieceArt.js';
import {
	afterMove, attackersOf, beforeLastMove, boardOverview, botStrengthLabel, capitalize, capturesEnPassant, castlingSide, destinationsFrom, fileOf, fileSentence, isLightSquare, kingSquare, lineChanges,
	localizedSan, materialLabel, movableSquares, moveAnnouncement, moveInWords, movesBetween, moveSquares,
	parseFen, parseTypedMove, passedPawn, pieceLabel, describePieceKey, pieceForKey, pieceLetter, pieceListing, pieceNoun, pieceNouns, piecesOfKind, piecesOfSide, playMove, playsWhite, PROMOTION_LETTERS,
	rankOf, rankSentence, reaches, reachSentence, safetySentence, slideAlong, squareIndex, squareName, squaresNamedIn, targetsSentence, visualOrder, visualStep, type ChessPosition,
} from './chessRules.js';
import { matchesCommandPrefix, spokenChord, takeNextKey, type CommandPrefixCue } from './commandPrefix.js';
import { installContextMenuTouch } from './contextMenuTouch.js';
import { dialogManager } from './dialogManager.js';
import { escapeHtml } from './escapeHtml.js';
import { joinList } from './listFormat.js';
import { popupMenu, type PopupMenuItem } from './popupMenu.js';
import { queryItems, type BoardQuery } from './boardQueries.js';

export interface ChessBoardDeps {
	getGameState: () => GameState | null;
	getMyPlayerId: () => string | null;
	announce: (text: string) => void;
	/** The same without cutting short what is being said. */
	announceLater: (text: string) => void;
	tSync: (key: string, vars?: Record<string, unknown>) => string;
	/** The piece-landing earcon, once per quiet move (a capture has a sound of its own). */
	onStep: () => void;
	/** The tones for a key that waits for another one, and for the end of the wait. */
	onModeCue: (kind: CommandPrefixCue) => void;
	motionDisabled: () => boolean;
	/** Whether this player wants a square's name before what is on it. */
	squareFirst: () => boolean;
	/** Open the menu of a square; `opener` is where the focus goes back to. */
	openSquareMenu: (cell: HTMLElement, opener: HTMLElement) => void;
	/** The game's menu names the square last visited. */
	onCursorMoved?: () => void;
	commands: {
		/** Send a move chosen when `ply` moves had been played; settles once the state that answers
		 *  it is in getGameState(), or once it is known that none will come. */
		move: (uci: string, ply: number) => Promise<void>;
	};
}

/** Past this many, a list of destinations is longer than walking them with D. */
const SPOKEN_DESTINATIONS = 8;

/** How long a closing dialog may take to hand the focus back. */
const QUIET_FOCUS_MS = 500;

const SHORTCUTS: readonly HelpShortcut[] = [
	{ keys: 'enter', descKey: 'game.help_cmd_chess_activate' },
	{ keys: 'space', descKey: 'game.help_cmd_chess_activate' },
	{ keys: 'd', descKey: 'game.help_cmd_chess_next_choice' },
	{ keys: 'shift+d', descKey: 'game.help_cmd_chess_prev_choice' },
	{ keys: 'escape', descKey: 'game.help_cmd_chess_put_back' },
	{ keys: 'g', descKey: 'game.help_cmd_chess_type_move' },
	{ keys: 'l', descKey: 'game.help_cmd_chess_last_move' },
	{ keys: 'shift+l', descKey: 'game.help_cmd_chess_line_changes' },
	{ keys: 'h', descKey: 'game.help_cmd_chess_move_list' },
	{ keys: 's', descKey: 'game.help_cmd_chess_status_mine' },
	{ keys: 'shift+s', descKey: 'game.help_cmd_chess_status_rival' },
	{ keys: 'p', descKey: 'game.help_cmd_chess_pieces_mine' },
	{ keys: 'shift+p', descKey: 'game.help_cmd_chess_pieces_rival' },
	{ keys: 'x', descKey: 'game.help_cmd_chess_attackers' },
	{ keys: 'shift+x', descKey: 'game.help_cmd_chess_targets' },
	{ keys: 'a', descKey: 'game.help_cmd_chess_reach' },
	{ keys: 'e', descKey: 'game.help_cmd_chess_go_to_mentioned' },
	{ keys: 'shift+e', descKey: 'game.help_cmd_chess_go_back' },
	{ keys: 'o', descKey: 'game.help_cmd_chess_go_to_piece' },
	{ keys: 'shift+f10', descKey: 'game.help_cmd_chess_square_menu' },
	{ keys: 'contextmenu', descKey: 'game.help_cmd_chess_square_menu' },
	{ keys: 'r', descKey: 'game.help_cmd_chess_rank' },
	{ keys: 'shift+r', descKey: 'game.help_cmd_chess_file' },
	{ keys: 'ranks', descKey: 'game.help_cmd_chess_any_rank' },
	{ keys: 'shift+ranks', descKey: 'game.help_cmd_chess_any_file' },
	{ keys: 'v', descKey: 'game.help_cmd_chess_overview' },
	{ keys: 'b', descKey: 'game.help_cmd_chess_square_colour' },
	{ keys: 'end', descKey: 'game.help_cmd_chess_row_end' },
	{ keys: 'u', descKey: 'game.help_cmd_chess_up_left' },
	{ keys: 'i', descKey: 'game.help_cmd_chess_up_right' },
	{ keys: 'j', descKey: 'game.help_cmd_chess_down_left' },
	{ keys: 'k', descKey: 'game.help_cmd_chess_down_right' },
	{ keys: 'shift+directions', descKey: 'game.help_cmd_chess_slide' },
];

type Directions = Readonly<Record<string, readonly [right: number, down: number]>>;
/** Only with Shift: the plain arrows are the engine's, which owns them on every board. */
const ARROWS: Directions = {
	arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1],
};
/** Four letters in a square, each on its own corner. The number pad belongs to the screen reader. */
const DIAGONALS: Directions = {
	u: [-1, -1], i: [1, -1], j: [-1, 1], k: [1, 1],
};

export class ChessBoard implements BoardNavigator {
	private cursor = -1;
	/** The square of the piece in hand, or null. */
	private held: number | null = null;
	/** Which side sits at the bottom; null until the squares exist. */
	private whiteAtBottom: boolean | null = null;
	/** The squares in reading order for that side. */
	private order: number[] = [];
	private readonly cells = new Map<number, HTMLButtonElement>();
	private lastPly = 0;
	private startFen = '';
	/** The colour I play is part of the first thing heard on the board, once per match. */
	private introduced = false;
	/** Until this moment, focus landing on the board follows a move, whose sentence must not be
	 *  talked over. A moment rather than a flag: a dialog may give focus back somewhere else. */
	private quietUntil = 0;
	/** The pieces named by the last thing said about the board, in the order they were heard. */
	private mentioned: { square: number; symbol: string }[] = [];
	/** Where a visit to other pieces began, and the last one reached. */
	private visit: { from: number; at: number } | null = null;
	/** The match with my move already played, while the server has not answered it. */
	private preview: ChessState | null = null;
	private readonly clock: ChessClockView;
	/** The questions about the match that a key answers, also offered in the game's menu. */
	private readonly queries: BoardQuery[];

	constructor(private readonly element: HTMLElement, private readonly deps: ChessBoardDeps) {
		this.clock = new ChessClockView(element, deps);
		element.addEventListener('keydown', event => this.handleKey(event));
		// Browsers click a focused button when Space is RELEASED, after the press was handled.
		element.addEventListener('keyup', event => {
			if (event.key === ' ' && this.squareOf(event.target) !== null) event.preventDefault();
		});
		// Before the click: the one that ends a long press must not pick the piece up.
		installContextMenuTouch(element, target => this.cellOf(target), cell => this.openMenuOn(cell, cell));
		element.addEventListener('contextmenu', event => {
			if (!this.chess()) return;
			event.preventDefault();
			this.openMenuAt(event.target);
		});
		element.addEventListener('click', event => this.handleClick(event));
		const [mine, rival] = registerStatusKeys(element, {
			getGameState: deps.getGameState,
			getMyPlayerId: deps.getMyPlayerId,
			announce: deps.announce,
			mine: (state, myId) => this.statusOf(state, myId, true),
			rivals: (state, myId) => {
				const rival = state.players.find(player => player.id !== myId);
				return rival ? this.statusOf(state, rival.id, false) : null;
			},
		});
		this.queries = [
			{ actionKey: 'lastMove', shortcut: 'l', labelKey: 'game.help_cmd_chess_last_move', run: () => this.speakLastMove() },
			{ ...mine, labelKey: 'game.help_cmd_chess_status_mine' },
			{ ...rival, labelKey: 'game.help_cmd_chess_status_rival' },
		];
	}

	/** Repaint from an authoritative state. Never speaks and never moves the cursor or the focus. */
	update(state: GameState): void {
		const chess = this.chess();
		if (!chess) return;
		this.clock.update(state);
		this.show(chess);
	}

	/** Draw a match: the one the server sent, or that one with my move already played. */
	private show(chess: ChessState): void {
		const white = playsWhite(chess, this.deps.getMyPlayerId());
		const ply = chess.moves.length;
		// A shorter history is the next match at the same table, possibly with the colours swapped.
		if (white !== this.whiteAtBottom || chess.startFen !== this.startFen || ply < this.lastPly) {
			this.startFen = chess.startFen;
			this.buildSquares(white);
			this.cursor = kingSquare(parseFen(chess.fen), white);
			this.held = null;
			this.introduced = false;
			this.lastPly = ply;
			this.mentioned = [];
			this.visit = null;
		}
		// A piece in hand belongs to the position it was picked up in.
		if (ply !== this.lastPly || !this.isMyTurn(chess)) this.held = null;

		const fresh = chess.moves.slice(this.lastPly);
		this.lastPly = ply;
		this.paint();
		for (const move of fresh.slice(-2)) this.slide(move.uci, move.castling ?? null);
		if (fresh.length === 0) return;
		const last = fresh[fresh.length - 1];
		this.mention([moveSquares(last.uci).to]); // the server is saying this move
		if (!last.captured) this.deps.onStep();
	}

	// ── The clock ────────────────────────────────────────────────────────────

	/** The server's tick, once a second while a clock runs. */
	tickClock(): void {
		this.clock.refresh();
	}

	/** T: whose turn it is and what each side has left. False without a clock, where the answer is
	 *  the one every game gives. */
	announceTurn(): boolean {
		const state = this.deps.getGameState();
		const times = this.clock.sentence();
		const chess = this.chess();
		if (!state || !chess || times === null) return false;
		this.deps.announce(state.isGameOver ? times : `${this.turnSentence(state, chess)} ${times}`);
		return true;
	}

	private turnSentence(state: GameState, chess: ChessState): string {
		const onTurn = parseFen(chess.fen).whiteToMove ? chess.whitePlayerId : chess.blackPlayerId;
		return onTurn === this.deps.getMyPlayerId() ? this.t('game.chess_turn_self')
			: this.t('game.chess_turn', { player: playerName(state, onTurn) });
	}

	// ── BoardNavigator ───────────────────────────────────────────────────────

	moveLeft(): boolean { return this.step(-1, 0); }
	moveRight(): boolean { return this.step(1, 0); }
	moveUp(): boolean { return this.step(0, -1); }
	moveDown(): boolean { return this.step(0, 1); }

	/** M: my king. */
	goToMe(): boolean {
		const position = this.position();
		return position ? this.moveCursor(kingSquare(position, this.playingWhite())) : false;
	}

	goToNextPiece(): boolean { return this.stepAmong(this.occupied(), 1); }
	goToPrevPiece(): boolean { return this.stepAmong(this.occupied(), -1); }
	/** Home: the first square of the row, as drawn. */
	goToStart(): boolean { return this.toRowEdge(-1); }
	goToMyStart(): boolean { return this.goToMe(); }
	getActiveIndex(): number { return this.cursor; }
	setActiveIndex(index: number, _triggerEvents?: boolean, announceMove = true): void {
		if (index < 0 || index > 63) return;
		this.cursor = index;
		this.paintCursor();
		this.deps.onCursorMoved?.();
		if (announceMove) this.speakCursor();
	}

	/** Focus arrived on the board itself: say where the cursor is. */
	announceFocus(resultPending = false): boolean {
		if (!this.chess()) return false;
		const quiet = resultPending || Date.now() < this.quietUntil;
		this.quietUntil = 0;
		// The board itself is nothing to stand on without a cursor: on to the square last visited.
		if (prefersTouchInteraction(document)) {
			this.cells.get(this.cursor)?.focus({ preventScroll: true });
			if (!quiet && !this.introduced) this.deps.announce(this.identity());
			this.introduced ||= !quiet;
			return true;
		}
		if (quiet) return true;
		const here = this.describe(this.cursor);
		this.deps.announce(this.introduced ? here : `${this.identity()} ${here}`);
		this.introduced = true;
		return true;
	}

	helpShortcuts(): HelpShortcut[] {
		return SHORTCUTS.map(shortcut => shortcut.keys === 'o'
			? { ...shortcut, next: event => describePieceKey(event, this.t) } : shortcut);
	}

	/** "You play White." */
	private identity(): string {
		return this.t(this.playingWhite() ? 'game.chess_identity_white' : 'game.chess_identity_black');
	}

	// ── Keys and pointer ─────────────────────────────────────────────────────

	private handleKey(event: KeyboardEvent): void {
		this.quietUntil = 0;
		if (event.ctrlKey || event.altKey || event.metaKey || !this.chess()) return;
		const key = event.key.toLowerCase();
		const back = event.shiftKey ? -1 : 1;
		// By position, since Shift turns a number into a symbol that depends on the keyboard. The
		// number pad has codes of its own, and stays with the screen reader.
		const line = /^Digit([1-8])$/.exec(event.code);
		switch (key) {
			case 'enter':
			case ' ': {
				// Always ours: a bare Space means "roll the dice" to the layer behind this one.
				if (!event.repeat) {
					const target = this.squareOf(event.target);
					if (target !== null) this.setActiveIndex(target, false, false);
					this.activate(this.cursor);
				}
				break;
			}
			case 'escape':
				if (this.held === null) return;
				this.putBack();
				break;
			case 'd': this.cycleChoices(back); break;
			case 'g': this.openTypedMove(); break;
			case 'l': if (event.shiftKey) this.speakLineChanges(); else this.speakLastMove(); break;
			case 'h': this.openMoveList(); break;
			case 'p': this.speakPieces(!event.shiftKey); break;
			case 'x': if (event.shiftKey) this.speakTargets(); else this.speakAttackers(); break;
			case 'a': this.speakReach(); break;
			case 'e': if (event.shiftKey) this.goBack(); else this.goToMentioned(); break;
			case 'o': if (!event.repeat) this.askForPiece(); break;
			case 'b': this.speakSquareColour(); break;
			case 'end': this.toRowEdge(1); break;
			case 'r': this.speakLine(event.shiftKey, event.shiftKey ? fileOf(this.cursor) : rankOf(this.cursor)); break;
			case 'v': this.openOverview(); break;
			default: {
				if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { this.openMenuAt(event.target); break; }
				if (line) { this.speakLine(event.shiftKey, Number(line[1]) - 1); break; }
				const direction = DIAGONALS[key] ?? (event.shiftKey ? ARROWS[key] : undefined);
				if (!direction) return;
				if (event.shiftKey) this.slideTo(...direction);
				else this.step(...direction);
			}
		}
		event.preventDefault();
		event.stopPropagation();
	}

	private handleClick(event: Event): void {
		const square = this.squareOf(event.target);
		if (square === null) return;
		event.preventDefault();
		this.setActiveIndex(square, false, false);
		// A mouse click parks the browser's focus on the square; the keyboard's home is the board.
		// On a touch screen the focus is the reader's own and must stay where the finger is.
		if (!prefersTouchInteraction(document)) this.focusQuietly();
		this.activate(square);
	}

	private cellOf(target: EventTarget | null): HTMLElement | null {
		return (target as HTMLElement | null)?.closest?.<HTMLElement>('.chess-square') ?? null;
	}

	squareOf(target: EventTarget | null): number | null {
		const cell = this.cellOf(target);
		return cell ? squareIndex(cell.dataset.square ?? '') : null;
	}

	// ── The menu of a square ─────────────────────────────────────────────────

	/** Asked for with the menu key or the pointer: on the square under it, or else the cursor's. */
	private openMenuAt(target: EventTarget | null): void {
		const cell = this.cellOf(target);
		const touch = prefersTouchInteraction(document);
		this.openMenuOn(cell ?? this.cells.get(this.cursor)!, cell && touch ? cell : this.element);
	}

	private openMenuOn(cell: HTMLElement, opener: HTMLElement): void {
		this.setActiveIndex(this.squareOf(cell)!, false, false);
		this.deps.openSquareMenu(cell, opener);
	}

	/** The questions about a square, for its own menu, the actions rotor and the game's menu. What
	 *  cannot be answered stays in its place and says why. */
	squareMenuItems(square = this.cursor): PopupMenuItem[] {
		const nothing = () => this.askedAbout(square) ? undefined : this.t('game.chess_no_piece_here', { square: squareName(square) });
		// Asked again each time: a move may arrive while the menu is open.
		const item = (actionKey: string, shortcut: string, key: string, act: () => void, reason: () => string | undefined = () => undefined): PopupMenuItem => ({
			actionKey, shortcut, label: this.t(key), get disabled() { return !!reason(); }, get reason() { return reason(); },
			onSelect: () => { this.setActiveIndex(square, false, false); act(); },
		});
		return [
			item('attackers', 'x', 'game.chess_menu_attackers', () => this.speakAttackers()),
			item('targets', 'shift+x', 'game.chess_menu_targets', () => this.speakTargets(), nothing),
			item('reach', 'a', 'game.chess_menu_reach', () => this.speakReach(), nothing),
			item('mentioned', 'e', 'game.chess_menu_go_to_mentioned', () => this.goToMentioned(),
				() => this.mentioned.length === 0 ? this.t('game.chess_nothing_mentioned') : undefined),
			item('back', 'shift+e', 'game.chess_menu_go_back', () => this.goBack(),
				() => this.wayBack() === null ? this.noWayBack() : undefined),
		];
	}

	/** The square the cursor is on, as the name of a submenu or a menu item. */
	squareTitle(square = this.cursor): string {
		return this.describe(square).replace(/\.$/, '');
	}

	/** A menu closed with nothing chosen: on a keyboard, say again where the cursor is. */
	menuDismissed(): void {
		if (!prefersTouchInteraction(document)) this.speakCursor();
	}

	// ── The pieces mentioned ─────────────────────────────────────────────────

	/** Say something about the board and remember the pieces it names, to be able to go to them. */
	private tell(text: string, squares = squaresNamedIn(text)): void {
		this.mention(squares);
		this.deps.announce(text);
	}

	/** The same for an answer about the cursor, which may be about the board with the piece in hand
	 *  already played. Castling is the only move that takes another piece along: until it is played,
	 *  that rook is still in its corner. */
	private answer(text: string, position = this.position()): void {
		this.tell(text, squaresNamedIn(text).flatMap(square => {
			const piece = position?.squares[square];
			if (!piece || square === this.cursor) return [];
			if (this.cells.get(square)?.dataset.piece || this.held === null) return [square];
			return [this.cursor > this.held ? this.held + 3 : this.held - 4];
		}));
	}

	private mention(squares: readonly number[]): void {
		this.mentioned = squares.flatMap(square => {
			const symbol = this.cells.get(square)?.dataset.piece;
			return symbol ? [{ square, symbol }] : [];
		});
	}

	/** E: to the piece just mentioned, or to the one chosen from a menu when there were several. */
	private goToMentioned(): void {
		const { mentioned } = this;
		if (mentioned.length === 0) { this.deps.announce(this.t('game.chess_nothing_mentioned')); return; }
		if (mentioned.length === 1) { this.visitPiece(mentioned[0]); return; }
		const touch = prefersTouchInteraction(document);
		const anchor = this.cells.get(this.cursor)!;
		popupMenu.open({
			ariaLabel: this.t('game.chess_mentioned_title'),
			anchor,
			reflectAnchorExpansion: false,
			closeEntry: true,
			items: mentioned.map(piece => ({ label: this.squareTitle(piece.square), onSelect: () => this.visitPiece(piece) })),
			onClose: () => { if (touch) anchor.focus({ preventScroll: true }); else this.focusQuietly(); },
			onCancel: () => this.menuDismissed(),
		});
	}

	private visitPiece({ square, symbol }: { square: number; symbol: string }): void {
		// A move may have arrived while the menu was open.
		if (this.cells.get(square)?.dataset.piece !== symbol) {
			this.deps.announce(this.t('game.chess_mentioned_gone', { square: squareName(square) }));
			return;
		}
		this.visitSquare(square);
	}

	private visitSquare(square: number, text?: string): void {
		// From one piece to the next, the way back is still where the visit began.
		this.visit = { from: this.visit?.at === this.cursor ? this.visit.from : this.cursor, at: square };
		this.jumpTo(square, text);
	}

	private wayBack(): number | null {
		return this.visit && this.visit.from !== this.cursor ? this.visit.from : null;
	}

	private noWayBack(): string {
		return this.t(this.visit ? 'game.chess_already_back' : 'game.chess_no_way_back');
	}

	/** Shift+E: back to the square the visit began on. */
	private goBack(): void {
		const square = this.wayBack();
		if (square === null) { this.deps.announce(this.noWayBack()); return; }
		this.visit = null;
		this.jumpTo(square);
	}

	/** On a touch screen the reader's focus is the cursor, and reads the square it arrives at. */
	private jumpTo(square: number, text = this.describe(square)): void {
		this.setActiveIndex(square, false, false);
		if (prefersTouchInteraction(document)) { this.cells.get(square)!.focus(); return; }
		this.deps.announce(text);
		this.focusQuietly(); // asked for from the toolbar's menu
	}

	// ── To a piece by its letter ─────────────────────────────────────────────

	/** O: the next key says which piece to go to, mine or, with Shift, my opponent's. */
	private askForPiece(): void {
		const cancel = () => {
			this.deps.onModeCue('released');
			this.deps.announce(this.t('game.typing_command_cancelled'));
		};
		this.deps.onModeCue('armed');
		this.deps.announce(this.t('game.chess_which_piece'));
		takeNextKey({
			origin: document.activeElement ?? this.element,
			onLeave: cancel,
			onKey: event => {
				const chord = event.ctrlKey || event.altKey || event.metaKey;
				if (event.key === 'Escape' || matchesCommandPrefix(event) || (!chord && event.key.toLowerCase() === 'o')) { cancel(); return; }
				this.deps.onModeCue('released');
				const letter = chord ? null : pieceForKey(event.key, this.t);
				if (letter) this.goToKind(letter, !event.shiftKey);
				else this.say('game.chess_not_a_piece', { key: spokenChord(event) });
			},
		});
	}

	/** The first piece of that kind, or the next one when the cursor is already on one of them. */
	private goToKind(letter: string, mine: boolean): void {
		const position = this.position();
		if (!position) return;
		const squares = piecesOfKind(position, letter, this.playingWhite() === mine);
		if (squares.length === 0) {
			this.say(mine ? 'game.chess_none_left_self' : 'game.chess_none_left_rival', { pieces: pieceNouns(letter, this.t) });
			return;
		}
		const index = (squares.indexOf(this.cursor) + 1) % squares.length;
		const there = this.squareTitle(squares[index]);
		this.visitSquare(squares[index], squares.length === 1 ? undefined
			: this.t('game.chess_piece_of_several', { there, index: index + 1, count: squares.length }));
	}

	/** The last move and the state of each side, for the game's menu. */
	queryMenuItems(): PopupMenuItem[] {
		return queryItems(this.queries, this.t);
	}

	/** The same without a keyboard: every piece of each side, for the game's menu. */
	pieceMenus(): PopupMenuItem[] {
		const position = this.position();
		if (!position) return [];
		const menu = (actionKey: string, key: string, white: boolean): PopupMenuItem => ({
			actionKey,
			label: this.t(key),
			submenu: {
				items: piecesOfSide(position, white).map(square => {
					const symbol = this.cells.get(square)!.dataset.piece!;
					return { label: this.squareTitle(square), onSelect: () => this.visitPiece({ square, symbol }) };
				}),
			},
		});
		return [
			menu('myPieces', 'game.chess_menu_my_pieces', this.playingWhite()),
			menu('rivalPieces', 'game.chess_menu_rival_pieces', !this.playingWhite()),
		];
	}

	/** A dialog is about to hand the focus back, and something more important is being said. */
	expectQuietFocus(): void {
		this.quietUntil = Date.now() + QUIET_FOCUS_MS;
	}

	private focusQuietly(): void {
		if (document.activeElement === this.element) return;
		this.expectQuietFocus();
		this.element.focus({ preventScroll: true });
	}

	// ── Playing ──────────────────────────────────────────────────────────────

	/** Enter, Space, a click or a double tap on a square. */
	private activate(square: number): void {
		const chess = this.chess();
		const position = this.position();
		if (!chess || !position || this.stillSending()) return;
		const refusal = this.cannotPlay(chess);
		if (refusal) { this.deps.announce(refusal); return; }

		const piece = position.squares[square];
		const mine = piece?.white === position.whiteToMove;
		if (this.held === null) {
			if (!piece) this.deps.announce(this.t('game.chess_refuse_empty', { square: squareName(square) }));
			else if (!mine) this.deps.announce(this.t('game.chess_refuse_rival_piece', { piece: pieceLabel(piece, this.t), square: squareName(square) }));
			else this.pickUp(square, chess, position);
			return;
		}
		if (square === this.held) { this.putBack(); return; }

		const moves = movesBetween(chess.legalMoves, this.held, square);
		if (moves.length === 1) this.play(moves[0].uci);
		else if (moves.length > 1) this.choosePromotion(square, moves.map(move => move.uci));
		else if (mine) this.pickUp(square, chess, position);
		else this.deps.announce(this.explainRefusal(this.held, square, chess, position));
	}

	/** My last move is on its way, and says so: on a slow connection, silence reads as a dead board. */
	private stillSending(): boolean {
		if (this.preview) this.say('game.chess_move_sending');
		return !!this.preview;
	}

	/** Why nothing can be played now, or null when I am on turn. */
	private cannotPlay(chess: ChessState): string | null {
		if (chess.outcome || this.deps.getGameState()?.isGameOver) return this.t('game.chess_over');
		return this.isMyTurn(chess) ? null : this.t('game.not_your_turn');
	}

	private pickUp(square: number, chess: ChessState, position: ChessPosition): void {
		const piece = pieceLabel(position.squares[square]!, this.t);
		const vars = { piece, square: squareName(square) };
		const destinations = destinationsFrom(chess.legalMoves, square, this.order);
		if (destinations.length === 0) {
			this.say(chess.inCheck ? 'game.chess_refuse_piece_in_check' : 'game.chess_refuse_no_moves', vars);
			return;
		}
		this.held = square;
		this.paint();
		const list = joinList(destinations.map(to => position.squares[to]
			? this.t('game.chess_destination_capturing', { square: squareName(to) }) : squareName(to)));
		this.answer(capitalize(this.t(destinations.length === 1 ? 'game.chess_picked_up_one'
			: destinations.length <= SPOKEN_DESTINATIONS ? 'game.chess_picked_up' : 'game.chess_picked_up_many',
			{ ...vars, count: destinations.length, list })));
	}

	private putBack(): void {
		const square = this.held;
		const piece = square === null ? null : this.position()?.squares[square];
		if (square === null || !piece) return;
		this.held = null;
		this.paint();
		this.say('game.chess_put_back', { piece: pieceLabel(piece, this.t), square: squareName(square) });
	}

	private explainRefusal(from: number, to: number, chess: ChessState, position: ChessPosition): string {
		const castling = this.explainCastling(from, to, chess, position);
		if (castling) return this.t(castling);
		if (reaches(position, from, to) || capturesEnPassant(position, chess.moves, from, to)) {
			return this.t(chess.inCheck ? 'game.chess_refuse_answer_check' : 'game.chess_refuse_exposes_king');
		}
		return capitalize(this.t('game.chess_refuse_not_destination', {
			piece: pieceLabel(position.squares[from]!, this.t), from: squareName(from), to: squareName(to),
		}));
	}

	/** Why the king may not castle, when that is what these two squares ask for. */
	private explainCastling(from: number, to: number, chess: ChessState, position: ChessPosition): string | null {
		const side = castlingSide(position, from, to);
		if (!side) return null;
		if (chess.inCheck) return 'game.chess_refuse_castle_in_check';
		if (!chess.fen.split(' ')[2]?.includes(side.right)) return 'game.chess_refuse_castle_moved';
		if (side.between.some(square => position.squares[square])) return 'game.chess_refuse_castle_blocked';
		return 'game.chess_refuse_castle_attacked';
	}

	private play(uci: string): void {
		const chess = this.chess();
		if (!chess) return;
		this.preview = playMove(chess, uci);
		this.show(this.preview);
		void this.deps.commands.move(uci, chess.moves.length).finally(() => this.endPreview());
	}

	/** The move was answered. If the state still lacks it, it was refused or never arrived. */
	private endPreview(): void {
		const refused = this.chess() === this.preview;
		this.preview = null;
		if (!refused) return;
		this.lastPly--; // back to the same match, not on to a new one
		this.show(this.chess()!);
	}

	private choosePromotion(square: number, moves: string[]): void {
		const touch = prefersTouchInteraction(document);
		dialogManager.show({
			title: this.t('game.chess_promotion_title', { square: squareName(square) }),
			className: 'dialog-chess-promotion',
			plainButtons: true,
			describeContent: false,
			// Backing out keeps the pawn in hand: the way back is the square just chosen.
			returnFocusTo: touch ? this.cells.get(square) : this.element,
			buttons: [
				...PROMOTION_LETTERS.map(letter => ({
					label: capitalize(pieceNoun(letter, this.t)),
					variant: 'primary' as const,
					action: () => {
						this.expectQuietFocus();
						dialogManager.close();
						const uci = moves.find(move => moveSquares(move).promotion === letter);
						if (uci) this.playPromotion(uci);
					},
				})),
				{ label: this.t('game.chess_cancel'), variant: 'secondary' as const, action: () => dialogManager.close() },
			],
		});
	}

	/** The match may have moved on, or ended, while the dialog was open. */
	private playPromotion(uci: string): void {
		const chess = this.chess();
		if (!chess) return;
		const refusal = this.cannotPlay(chess)
			?? (chess.legalMoves.some(move => move.uci === uci) ? null : this.t('game.chess_typed_illegal', { move: uci }));
		if (refusal) this.deps.announce(refusal);
		else this.play(uci);
	}

	/** G and the toolbar button: write the move instead of walking to it. */
	openTypedMove(): void {
		const chess = this.chess();
		if (!chess || this.stillSending()) return;
		const refusal = this.cannotPlay(chess);
		if (refusal) { this.deps.announce(refusal); return; }

		const letters = Object.fromEntries((['k', 'q', 'r', 'b', 'n'] as const)
			.map(letter => [letter, pieceLetter(letter, this.t)]));
		const form = document.createElement('form');
		form.className = 'chess-typed-move';
		form.noValidate = true;
		form.innerHTML = `
			<label for="chess-typed-move">${escapeHtml(this.t('game.chess_typed_label'))}</label>
			<input type="text" id="chess-typed-move" autocomplete="off" autocapitalize="none" spellcheck="false"
				aria-describedby="chess-typed-move-error chess-typed-move-hint">
			<p id="chess-typed-move-hint" class="chess-typed-move__hint">${escapeHtml(this.t('game.chess_typed_hint', letters))}</p>
			<p id="chess-typed-move-error" class="chess-typed-move__error" hidden></p>`;
		const input = form.querySelector('input')!;
		const error = form.querySelector<HTMLElement>('#chess-typed-move-error')!;

		const submit = () => {
			const current = this.chess();
			const position = this.position();
			if (!current || !position) return;
			// A read-only query that outlived its turn: the match may have ended meanwhile.
			const problem = this.cannotPlay(current) ?? this.playTyped(input.value, current, position, letters);
			if (!problem) return;
			error.textContent = problem;
			error.hidden = false;
			input.setAttribute('aria-invalid', 'true');
			this.deps.announce(problem);
			input.focus();
			input.select();
		};
		form.addEventListener('submit', event => { event.preventDefault(); submit(); });

		dialogManager.show({
			title: this.t('game.chess_typed_title'),
			contentElement: form,
			className: 'dialog-chess-typed-move',
			describeContent: false,
			plainButtons: true,
			initialFocus: input,
			buttons: [
				{ label: this.t('game.chess_typed_play'), variant: 'primary', action: submit },
				{ label: this.t('game.chess_cancel'), variant: 'secondary', action: () => dialogManager.close() },
			],
		});
	}

	/** Play what was typed, or explain what is wrong with it. */
	private playTyped(text: string, chess: ChessState, position: ChessPosition, letters: Record<string, string>): string | null {
		const typed = text.trim();
		if (!typed) return this.t('game.chess_typed_empty');
		const result = parseTypedMove(typed, chess.legalMoves, position, this.t);
		switch (result.kind) {
			case 'move':
				this.expectQuietFocus();
				dialogManager.close();
				this.play(result.move.uci);
				return null;
			case 'unreadable': return this.t('game.chess_typed_unreadable', { move: typed });
			case 'illegal': return this.t(chess.inCheck ? 'game.chess_typed_illegal_in_check' : 'game.chess_typed_illegal', { move: typed });
			case 'promotion': return this.t('game.chess_typed_promotion', letters);
			case 'ambiguous': return this.t('game.chess_typed_ambiguous',
				{ move: typed, squares: joinList(result.from.map(squareName)) });
		}
	}

	// ── Reading the board ────────────────────────────────────────────────────

	/** H and the game's menu: every move so far, as a table to browse. */
	openMoveList(): void {
		const moves = this.chess()?.moves ?? [];
		if (moves.length === 0) { this.deps.announce(this.t('game.chess_no_moves')); return; }
		const cell = (index: number) => {
			const move = moves[index];
			return move ? `<td><strong>${escapeHtml(localizedSan(move.san, this.t))}</strong>: `
				+ `${escapeHtml(moveInWords(move, this.t))}.</td>` : '<td></td>';
		};
		const rows = Array.from({ length: Math.ceil(moves.length / 2) }, (_, row) =>
			`<tr><th scope="row">${row + 1}</th>${cell(row * 2)}${cell(row * 2 + 1)}</tr>`).join('');
		const heading = (key: string) => `<th scope="col">${escapeHtml(this.t(key))}</th>`;
		dialogManager.show({
			title: this.t('game.chess_move_list_title'),
			contentHtml: `<table class="chess-move-list"><thead><tr>${heading('game.chess_move_number')}`
				+ `${heading('game.chess_side_white')}${heading('game.chess_side_black')}</tr></thead><tbody>${rows}</tbody></table>`,
			// The help dialogs' scroll container, a keyboard stop of its own.
			className: 'dialog-help',
			documentMode: true,
			buttons: [{ label: this.t('game.help_close'), variant: 'primary', action: () => dialogManager.close() }],
		});
	}

	/** V and the game's menu: the position by areas, to read at one's own pace. */
	openOverview(): void {
		const position = this.position();
		if (!position || this.whiteAtBottom === null) return;
		dialogManager.show({
			title: this.t('game.chess_overview_title'),
			contentHtml: `<div class="chess-overview">${boardOverview(position, this.whiteAtBottom, this.t).map(({ heading, lines }) =>
				`<h3>${escapeHtml(heading)}</h3>${lines.map(line => `<p>${escapeHtml(line)}</p>`).join('')}`).join('')}</div>`,
			className: 'dialog-help',
			documentMode: true,
			buttons: [{ label: this.t('game.help_close'), variant: 'primary', action: () => dialogManager.close() }],
		});
	}

	/** R, Shift+R and the numbers: a whole rank or file, without moving the cursor. */
	private speakLine(file: boolean, index: number): void {
		const position = this.position();
		if (!position || this.whiteAtBottom === null) return;
		const text = (file ? fileSentence : rankSentence)(position, index, this.whiteAtBottom, this.t);
		// Every piece on it, since a row of pawns is said by its two ends.
		const line = this.order.filter(square => (file ? fileOf(square) : rankOf(square)) === index);
		this.tell(text, file ? line.reverse() : line);
	}

	private speakLastMove(): void {
		const state = this.deps.getGameState();
		const chess = this.chess();
		const move = chess?.moves[chess.moves.length - 1];
		if (!state || !chess || !move) { this.deps.announce(this.t('game.chess_no_moves')); return; }
		const mover = move.white ? chess.whitePlayerId : chess.blackPlayerId;
		const { key, vars } = moveAnnouncement(move, playerName(state, mover), mover === this.deps.getMyPlayerId());
		this.tell([this.t(key, vars), this.checkSentence(state, chess)].filter(Boolean).join(' '), [moveSquares(move.uci).to]);
	}

	/** Shift+L: which lines the last move opened or closed for the pieces that stayed where they were. */
	speakLineChanges(): void {
		const chess = this.chess();
		const position = this.position();
		if (!chess || !position || this.whiteAtBottom === null) return;
		const before = beforeLastMove(chess);
		if (!before) { this.deps.announce(this.t('game.chess_no_moves')); return; }
		const text = lineChanges(before, position, this.whiteAtBottom, this.t).join(' ') || this.t('game.chess_no_line_changes');
		this.tell(text);
	}

	/** The squares the king on `square` may castle to now; none for a king in hand or off turn. */
	private castlesFrom(square: number): number[] {
		const chess = this.chess();
		if (!chess || this.held !== null || this.position()?.squares[square]?.letter !== 'k') return [];
		return destinationsFrom(chess.legalMoves, square, this.order).filter(to => Math.abs(to - square) === 2);
	}

	/** A: how far the piece here gets, in each direction. */
	private speakReach(): void {
		const asked = this.askedAbout();
		this.answer(!asked ? this.t('game.chess_no_piece_here', { square: squareName(this.cursor) })
			: asked.promotes ? this.t('game.chess_reach_promotion', { square: squareName(this.cursor) })
			: reachSentence(asked.position, this.cursor, asked.passed, asked.subject, this.castlesFrom(this.cursor), this.whiteAtBottom!, this.t),
			asked?.position);
	}

	/** "You are in check." / "Ana is in check.", or nothing. */
	private checkSentence(state: GameState, chess: ChessState): string {
		if (chess.outcome) return chess.outcome === 'checkmate' ? this.t('game.chess_checkmate') : '';
		if (!chess.inCheck) return '';
		const checked = parseFen(chess.fen).whiteToMove ? chess.whitePlayerId : chess.blackPlayerId;
		return checked === this.deps.getMyPlayerId() ? this.t('game.chess_check_self')
			: this.t('game.chess_check', { player: playerName(state, checked) });
	}

	/** S / Shift+S: colour, material, whose turn it is, check and a waiting draw offer. */
	private statusOf(state: GameState, playerId: string, mine: boolean): string | null {
		const chess = this.chess();
		if (!chess) return null;
		const position = parseFen(chess.fen);
		const white = playsWhite(chess, playerId);
		const player = playerName(state, playerId);
		const material = materialLabel(position, white, this.t);
		const side = white ? 'white' : 'black';
		const strength = botStrengthLabel(state.players.find(item => item.id === playerId)?.botElo, this.t);
		const parts = [this.t(`game.chess_status_${side}${mine ? '_self' : ''}`, { player, material })];
		if (strength) parts.push(`${strength}.`);
		if (!chess.outcome && !state.isGameOver) {
			parts.push(this.turnSentence(state, chess));
			parts.push(this.checkSentence(state, chess));
			if (chess.drawOfferedBy) {
				parts.push(chess.drawOfferedBy === this.deps.getMyPlayerId() ? this.t('game.chess_draw_pending_self')
					: this.t('game.chess_draw_pending', { player: playerName(state, chess.drawOfferedBy) }));
			}
		}
		return parts.filter(Boolean).join(' ');
	}

	private speakPieces(mine: boolean): void {
		const position = this.position();
		if (!position) return;
		const white = this.playingWhite() === mine;
		const squares = position.squares.flatMap((piece, square) => piece?.white === white ? [square] : []);
		const text = this.t(white ? 'game.chess_pieces_white' : 'game.chess_pieces_black',
			{ pieces: pieceListing(position, squares, this.t) });
		this.tell(text);
	}

	/** X: who attacks and defends the piece under the cursor, or the piece in hand if it were put
	 *  down here; on an empty square, every piece that attacks it, mine first. */
	private speakAttackers(): void {
		const position = this.position();
		if (!position) return;
		const asked = this.askedAbout();
		if (asked) {
			this.answer(safetySentence(asked.position, this.cursor, asked.passed, asked.subject, this.t), asked.position);
			return;
		}
		const square = squareName(this.cursor);
		const mineFirst = [this.playingWhite(), !this.playingWhite()];
		const lines = mineFirst.flatMap(white => {
			const attackers = attackersOf(position, this.cursor, white);
			return attackers.length === 0 ? []
				: [this.t(white ? 'game.chess_attacked_by_white' : 'game.chess_attacked_by_black',
					{ square, pieces: pieceListing(position, attackers, this.t) })];
		});
		this.answer(lines.join(' ') || this.t('game.chess_attacked_by_nobody', { square }));
	}

	/** Shift+X: the question the other way round, what that piece attacks and defends. */
	private speakTargets(): void {
		const asked = this.askedAbout();
		this.answer(!asked ? this.t('game.chess_no_piece_here', { square: squareName(this.cursor) })
			: asked.promotes ? this.t('game.chess_targets_promotion', { square: squareName(this.cursor) })
			: targetsSentence(asked.position, this.cursor, asked.passed, asked.subject, this.t), asked?.position);
	}

	/** The piece a question at the cursor is about, on the board it has to be answered on: the piece
	 *  in hand as if already played, where it may go; otherwise the one standing there. */
	private askedAbout(at = this.cursor): { position: ChessPosition; passed: number | null; subject: string; promotes: boolean } | null {
		const chess = this.chess();
		const position = this.position();
		if (!chess || !position) return null;
		const square = squareName(at);
		const [move] = this.held === null ? [] : movesBetween(chess.legalMoves, this.held, at);
		if (move) {
			const piece = position.squares[this.held!]!;
			return {
				position: afterMove(position, move.uci), passed: passedPawn(piece.letter, move.uci),
				subject: this.t('game.chess_piece_if_moved', { piece: pieceLabel(piece, this.t), square }),
				promotes: moveSquares(move.uci).promotion !== null,
			};
		}
		const piece = position.squares[at];
		const last = chess.moves[chess.moves.length - 1];
		return piece && {
			position, passed: last ? passedPawn(last.piece, last.uci) : null,
			subject: this.t('game.chess_piece_on', { piece: pieceLabel(piece, this.t), square }), promotes: false,
		};
	}

	private speakSquareColour(): void {
		this.deps.announce(this.t(isLightSquare(this.cursor) ? 'game.chess_square_light' : 'game.chess_square_dark',
			{ square: squareName(this.cursor) }));
	}

	/** One square as one sentence. What matters most comes first, so it can be cut short: whether the
	 *  piece in hand may go there, what is on it, and its name ("Legal capture, black pawn, e5."). What else a move
	 *  would do closes the sentence, or "the pawn promotes, black rook" would name the wrong piece.
	 *  Who asked for the square first hears "e5, black pawn, legal capture." */
	private describe(square: number, midSentence = false): string {
		const chess = this.chess();
		const position = this.position();
		if (!chess || !position) return '';
		const piece = position.squares[square];
		const parts = [piece ? pieceLabel(piece, this.t) : this.t('game.chess_empty')];
		if (piece?.letter === 'k' && chess.inCheck && piece.white === position.whiteToMove) {
			parts.push(this.t('game.chess_in_check'));
		}
		if (this.held === square) parts.push(this.t('game.chess_held'));
		const destination = this.held === null ? [] : this.describeDestination(this.held, square, chess, position);
		if (this.deps.squareFirst()) return `${[squareName(square), ...parts, ...destination].join(', ')}.`;
		const [verdict, ...effects] = destination;
		const sentence = `${[...(verdict ? [verdict] : []), ...parts, squareName(square), ...effects].join(', ')}.`;
		return midSentence ? sentence : capitalize(sentence);
	}

	private describeDestination(from: number, to: number, chess: ChessState, position: ChessPosition): string[] {
		const [move] = movesBetween(chess.legalMoves, from, to);
		if (!move) return [];
		const letter = position.squares[from]?.letter;
		const files = fileOf(to) - fileOf(from);
		const special = letter === 'k' && Math.abs(files) === 2
			? [this.t(files > 0 ? 'game.chess_words_castled_short' : 'game.chess_words_castled_long')]
			: letter === 'p' && files !== 0 && !position.squares[to] ? [this.t('game.chess_captures_en_passant')]
			: moveSquares(move.uci).promotion ? [this.t('game.chess_promotes')]
			: [];
		return [this.t(position.squares[to] ? 'game.chess_legal_capture' : 'game.chess_legal_destination'), ...special];
	}

	// ── The cursor ───────────────────────────────────────────────────────────

	private step(dx: number, dy: number): boolean {
		if (this.whiteAtBottom === null) return false;
		const next = visualStep(this.cursor, dx, dy, this.whiteAtBottom);
		if (next !== null) return this.moveCursor(next);
		this.deps.announce(this.t('game.chess_board_edge'));
		return true;
	}

	/** Shift and a direction: run along the line to the next piece, as a finger would. */
	private slideTo(dx: number, dy: number): void {
		const position = this.position();
		if (!position || this.whiteAtBottom === null) return;
		const reached = slideAlong(position, this.cursor, dx, dy, this.whiteAtBottom);
		if (!reached) { this.deps.announce(this.t('game.chess_board_edge')); return; }
		this.setActiveIndex(reached.square, false, false);
		const there = this.describe(reached.square, reached.empty > 0);
		const key = `game.chess_slide_${position.squares[reached.square] ? 'piece' : 'edge'}${reached.empty === 1 ? '_one' : ''}`;
		this.deps.announce(reached.empty === 0 ? there : this.t(key, { count: reached.empty, there }));
	}

	private toRowEdge(direction: 1 | -1): boolean {
		if (this.whiteAtBottom === null) return false;
		const rightmostFile = (direction === 1) === this.whiteAtBottom ? 7 : 0;
		return this.moveCursor(rankOf(this.cursor) * 8 + rightmostFile);
	}

	private moveCursor(square: number): boolean {
		if (square < 0) return false;
		this.setActiveIndex(square);
		return true;
	}

	private speakCursor(): void {
		this.deps.announce(this.describe(this.cursor));
	}

	private occupied(): number[] {
		const position = this.position();
		return position ? this.order.filter(square => position.squares[square]) : [];
	}

	private stepAmong(squares: number[], direction: 1 | -1): boolean {
		if (squares.length === 0) return false;
		// From wherever the cursor stands: the next one in reading order, wrapping around.
		const here = this.order.indexOf(this.cursor);
		const ahead = direction === 1
			? squares.find(square => this.order.indexOf(square) > here)
			: [...squares].reverse().find(square => this.order.indexOf(square) < here);
		return this.moveCursor(ahead ?? squares[direction === 1 ? 0 : squares.length - 1]);
	}

	/** D: the destinations of the piece in hand, or the pieces that can move when it is empty. */
	private cycleChoices(direction: 1 | -1): void {
		const chess = this.chess();
		if (!chess) return;
		const refusal = this.cannotPlay(chess);
		if (refusal) { this.deps.announce(refusal); return; }
		this.stepAmong(this.held === null
			? movableSquares(chess.legalMoves, this.order)
			: destinationsFrom(chess.legalMoves, this.held, this.order), direction);
	}

	// ── Painting ─────────────────────────────────────────────────────────────

	private buildSquares(whiteAtBottom: boolean): void {
		const { element } = this;
		this.whiteAtBottom = whiteAtBottom;
		this.order = visualOrder(whiteAtBottom);
		element.classList.add('chess-board');
		// app.ts sizes the shared container inline for the property grid.
		for (const property of ['display', 'grid-template-columns', 'grid-auto-rows']) element.style.removeProperty(property);
		element.setAttribute('data-i18n-attr:aria-label', 'game.chess_board_label');
		this.cells.clear();
		const touch = prefersTouchInteraction(document);
		element.replaceChildren(...this.order.map((square, cell) => {
			const button = document.createElement('button');
			button.type = 'button';
			button.tabIndex = -1;
			button.id = `chess-square-${squareName(square)}`;
			button.dataset.square = squareName(square);
			if (touch) button.setAttribute('aria-describedby', 'square-touch-hint');
			button.className = `chess-square chess-square--${isLightSquare(square) ? 'light' : 'dark'}`;
			if (cell % 8 === 0) button.append(coordinate('rank', String(rankOf(square) + 1)));
			if (cell >= 56) button.append(coordinate('file', squareName(square)[0]));
			this.cells.set(square, button);
			return button;
		}));
	}

	private paint(): void {
		const chess = this.chess();
		const position = this.position();
		if (!chess || !position) return;
		this.element.setAttribute('aria-label', this.t('game.chess_board_label'));
		const last = chess.moves[chess.moves.length - 1];
		const lastSquares = last ? moveSquares(last.uci) : null;
		const targets = new Set(this.held === null ? []
			: destinationsFrom(chess.legalMoves, this.held, this.order));
		const checked = chess.inCheck ? kingSquare(position, position.whiteToMove) : -1;

		for (const [square, cell] of this.cells) {
			const piece = position.squares[square];
			const symbol = piece ? (piece.white ? piece.letter.toUpperCase() : piece.letter) : '';
			if ((cell.dataset.piece ?? '') !== symbol) {
				cell.dataset.piece = symbol;
				cell.querySelector('.chess-piece')?.remove();
				if (piece) cell.append(pieceElement(piece.letter, piece.white));
			}
			const legal = targets.has(square);
			cell.classList.toggle('chess-square--held', square === this.held);
			cell.classList.toggle('chess-square--legal', legal);
			cell.classList.toggle('chess-square--capture', legal && !!piece);
			cell.classList.toggle('chess-square--last', square === lastSquares?.from || square === lastSquares?.to);
			cell.classList.toggle('chess-square--check', square === checked);
			const label = this.describe(square);
			if (cell.getAttribute('aria-label') !== label) cell.setAttribute('aria-label', label);
		}
		this.paintCursor();
	}

	private paintCursor(): void {
		this.element.querySelector('.chess-square.focused')?.classList.remove('focused');
		this.cells.get(this.cursor)?.classList.add('focused');
	}

	/** Slide the piece into the square it has already reached. Purely visual: the state, the
	 *  voice and the keyboard are all there before it starts. */
	private slide(uci: string, castling: string | null): void {
		if (this.deps.motionDisabled()) return;
		const { from, to } = moveSquares(uci);
		this.slidePiece(from, to);
		if (castling) {
			const short = castling === 'short';
			this.slidePiece(rankOf(to) * 8 + (short ? 7 : 0), to + (short ? -1 : 1));
		}
	}

	private slidePiece(from: number, to: number): void {
		const piece = this.cells.get(to)?.querySelector<HTMLElement>('.chess-piece');
		if (!piece) return;
		const sign = this.whiteAtBottom ? 1 : -1;
		piece.style.setProperty('--from-x', String((fileOf(from) - fileOf(to)) * sign));
		piece.style.setProperty('--from-y', String((rankOf(to) - rankOf(from)) * sign));
		piece.classList.add('chess-piece--arriving');
		piece.addEventListener('animationend', () => piece.classList.remove('chess-piece--arriving'), { once: true });
	}

	// ── State ────────────────────────────────────────────────────────────────

	private chess(): ChessState | null {
		const chess = this.deps.getGameState()?.chess ?? null;
		return chess && this.preview && chess.moves.length < this.preview.moves.length ? this.preview : chess;
	}

	private position(): ChessPosition | null {
		const chess = this.chess();
		return chess ? parseFen(chess.fen) : null;
	}

	private playingWhite(): boolean {
		const chess = this.chess();
		return !chess || playsWhite(chess, this.deps.getMyPlayerId());
	}

	private isMyTurn(chess: ChessState): boolean {
		const onTurn = parseFen(chess.fen).whiteToMove ? chess.whitePlayerId : chess.blackPlayerId;
		return onTurn === this.deps.getMyPlayerId();
	}

	private readonly t = (key: string, vars?: Record<string, unknown>): string => this.deps.tSync(key, vars);

	private say(key: string, vars?: Record<string, unknown>): void {
		this.deps.announce(capitalize(this.t(key, vars)));
	}
}

function coordinate(axis: 'rank' | 'file', text: string): HTMLElement {
	const label = document.createElement('span');
	label.className = `chess-square__${axis}`;
	label.setAttribute('aria-hidden', 'true');
	label.textContent = text;
	return label;
}

function pieceElement(letter: string, white: boolean): HTMLElement {
	const piece = document.createElement('span');
	piece.className = `chess-piece chess-piece--${white ? 'light' : 'dark'}`;
	piece.setAttribute('aria-hidden', 'true');
	piece.innerHTML = chessPieceSvg(letter);
	return piece;
}
