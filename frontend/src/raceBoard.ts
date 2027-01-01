// raceBoard.ts — visual + keyboard component of a race (parcheesi-style) board.
//
// Implements the same navigation surface as the property Board (moveLeft/Right/Up/Down,
// goToMe, goToStart…) so the keyboard layer works unchanged, but maps the arrows onto the
// race topology defined in raceGeometry.ts: ←/→ walk the current lane, ↑/↓ switch between
// the shared circuit and each seat's home/corridor/goal zone. The component is a single
// focusable application surface; the exploration cursor is visual (.focused) and voiced
// through the announcer, exactly like the property board. On a touch screen the squares are
// buttons instead (boardSquares.ts) and the ring folds into fewer, larger columns.

import { safeCssColor } from './safeColor.js';
import type { GameState, RaceBoardDef } from './models.js';
import { clearPropertyGrid, createSquare, installSquareMenus, nameSquare, offerSquare } from './boardSquares.js';
import { prefersTouchInteraction, surfaceRole } from './browserCapabilities.js';
import { placeItems, type SquareMenu } from './boardQueries.js';
import type { PopupMenuItem } from './popupMenu.js';
import {
	activeSeatIndices, barrierCursors, cursorNext, cursorPrev, cursorsEqual, cursorZone,
	describeCursor, goalCell, HOME_CELL, myPieceCursors, allPieceCursors, seatDisplayName,
	type RaceCursor, type RaceDescribeContext,
} from './raceGeometry.js';

export interface RaceBoardDeps {
	getGameState: () => GameState | null;
	getMyPlayerId: () => string | null;
	/** Instant cursor narration (interrupts, like the property board's square voice). */
	announce: (text: string) => void;
	/** Full-key translator (seat nameKeys are package keys). */
	tSync: (key: string, vars?: Record<string, unknown>) => string;
	/** Open the menu of a square; `opener` is where the focus goes back to. */
	openSquareMenu: (cell: HTMLElement, opener: HTMLElement) => void;
}

/** The narrowest square that is still easy to hit, with its gap. */
const MIN_TOUCH_COLUMN = 30;
/** Fewer columns than this leave no room for the home strips inside the ring. */
const MIN_RING_COLUMNS = 8;

const t = (deps: RaceBoardDeps, key: string, vars?: Record<string, unknown>) =>
	deps.tSync(`game.${key}`, vars);

/** Perimeter walk of a W×H grid, clockwise from the top-left: exactly the cell coordinates
 *  (col,row 1-based) for a ring of N squares. W/H are derived from N (2W+2H-4 = N), as square
 *  as possible within `maxCols`: a narrow screen trades width for height. */
export function ringPositions(n: number, maxCols = Infinity): { col: number; row: number }[] {
	// Closest to square: W ≈ H. Perimeter = 2(W+H) - 4 = n → W+H = n/2 + 2.
	const sum = Math.floor(n / 2) + 2;
	const w = Math.max(2, Math.min(Math.ceil(sum / 2), maxCols));
	const h = sum - w;
	const cells: { col: number; row: number }[] = [];
	for (let c = 1; c <= w; c++) cells.push({ col: c, row: 1 });
	for (let r = 2; r <= h; r++) cells.push({ col: w, row: r });
	for (let c = w - 1; c >= 1; c--) cells.push({ col: c, row: h });
	for (let r = h - 1; r >= 2; r--) cells.push({ col: 1, row: r });
	return cells.slice(0, n);
}

export class RaceBoard {
	private cursor: RaceCursor = { zone: 'circuit', square: 1 };
	/** Last circuit square, restored when zone-hopping back to the ring. */
	private lastCircuitSquare = 1;
	private rendered = false;
	/** Optional callback to get animated piece positions (from tokenAnimator). */
	private displayPosition: ((seatIndex: number, pieceIndex: number) => any) | null = null;
	private walking: () => boolean = () => false;
	/** Direct manipulation: pending move options to highlight + clickable destinations. */
	private moveOptions: { cursor: RaceCursor; pieceIndex: number; label?: string }[] | null = null;
	private onMoveSelected: ((pieceIndex: number) => void) | null = null;
	/** The option whose dialog button holds focus (its destination gets the strong ring). */
	private focusedOptionPiece: number | null = null;

	private touch = false;

	constructor(private readonly element: HTMLElement, private readonly deps: RaceBoardDeps) {
		installSquareMenus(element, {
			selector: '.race-cell',
			touch: () => this.touch,
			cursorCell: () => this.cellEl(this.cursor),
			select: cell => { this.cursor = this.cursorOf(cell); this.applyCursor(false); },
			choose: cell => this.chooseAt(cell),
			openMenu: deps.openSquareMenu,
		});
	}

	/** Set a callback to retrieve animated piece positions instead of using authoritative state. */
	setDisplayPositionCallback(cb: (seatIndex: number, pieceIndex: number) => any, walking: () => boolean = () => false): void {
		this.displayPosition = cb;
		this.walking = walking;
	}

	/** Direct manipulation: set available move destinations and the callback when one is clicked.
	 *  Each option's `label` is the SAME text its dialog button reads ("Piece 2: advances to
	 *  square 7. Captures Berto's counter"), so a screen reader exploring the board — by touch
	 *  or with the arrows — hears the move, not just the cell's contents. */
	setMoveOptions(
		options: { cursor: RaceCursor; pieceIndex: number; label?: string }[] | null,
		onSelect: ((pieceIndex: number) => void) | null,
	): void {
		this.moveOptions = options;
		this.onMoveSelected = onSelect;
		if (!options) this.focusedOptionPiece = null;
		this.updateHighlights();
	}

	/** Emphasizes ONE destination (the dialog option holding focus); null clears the emphasis. */
	setFocusedMoveOption(pieceIndex: number | null): void {
		this.focusedOptionPiece = pieceIndex;
		this.updateHighlights();
	}

	/** Build the static ring + seat zones once, then keep pieces in sync via update(). */
	update(gs: GameState): void {
		const board = gs.raceBoard;
		if (!board || !gs.race) return;
		if (!this.rendered) {
			this.renderStatic(board, gs);
			// Park the exploration cursor on MY start square, not an arbitrary "square 1":
			// it's the player's anchor on the ring (a first-time player took square 1 for
			// their entry point), and the first → press then walks their actual route.
			const start = this.mySeatDef(gs)?.startSquare;
			if (start) this.cursor = { zone: 'circuit', square: start };
		}
		this.renderDynamic(gs, board);
		this.nameSquares();
		this.applyCursor(false);
	}

	// ── navigation surface (same shape the keyboard layer drives on the property board) ──

	moveRight(): boolean { return this.moveCursor(c => cursorNext(this.board()!, c)); }
	moveLeft(): boolean { return this.moveCursor(c => cursorPrev(this.board()!, c)); }
	moveDown(): boolean { return this.moveCursor(c => cursorZone(this.board()!, c, 1, this.lastCircuitSquare, this.activeSeats())); }
	moveUp(): boolean { return this.moveCursor(c => cursorZone(this.board()!, c, -1, this.lastCircuitSquare, this.activeSeats())); }

	/** Board-seat indices taken by a player (vacant seats are dead geometry). */
	private activeSeats(): number[] {
		const gs = this.deps.getGameState();
		return gs?.raceBoard && gs.race ? activeSeatIndices(gs.raceBoard, gs.race) : [];
	}

	/** M / Shift+M cycle the exploration cursor through MY pieces, wherever they stand. */
	goToMe(forward = true): boolean {
		const gs = this.shown();
		if (!gs) return false;
		return this.stepAmong(myPieceCursors(gs, this.deps.getMyPlayerId()), forward ? 1 : -1);
	}

	/** B / Shift+B cycle the circuit's BARRIERS (anyone's), in ring order: the walls
	 *  that shape everybody's route. Silent no-op when none stand. */
	goToBarrier(forward = true): boolean {
		const gs = this.shown();
		if (!gs) return false;
		return this.stepAmong(barrierCursors(gs), forward ? 1 : -1);
	}

	/** Cycle to the next piece (mine or other players') on the board. */
	goToNextPiece(): boolean { return this.stepAmong(this.piecesCursors(), 1); }

	/** Cycle to the previous piece (mine or other players') on the board. */
	goToPrevPiece(): boolean { return this.stepAmong(this.piecesCursors(), -1); }

	private piecesCursors(): RaceCursor[] {
		const gs = this.shown();
		return gs ? allPieceCursors(gs) : [];
	}

	/**
	 * Every "cycle" key (M, N, S…) walks its squares RELATIVE TO THE CURSOR — like the
	 * property board's occupied-square navigation — not via a stored counter: a counter
	 * re-announced the square the cursor already stood on, and its next/prev pointers
	 * disagreed by one (N, N, Shift+N landed you back on the same square). Off-cycle, the
	 * key enters at the first square (forward) or the last (backward).
	 */
	private stepAmong(cursors: RaceCursor[], dir: 1 | -1): boolean {
		if (cursors.length === 0) return false;
		const at = cursors.findIndex(c => cursorsEqual(c, this.cursor));
		const index = at >= 0
			? (at + dir + cursors.length) % cursors.length
			: dir === 1 ? 0 : cursors.length - 1;
		this.cursor = cursors[index];
		this.applyCursor(true);
		return true;
	}

	/** Home convention: the beginning of the CURRENT lane — square 1 on the circuit,
	 *  or the first cell (the home box) of the seat zone being explored. */
	goToStart(): boolean {
		if (!this.board()) return false;
		this.cursor = this.cursor.zone === 'circuit'
			? { zone: 'circuit', square: 1 }
			: { ...this.cursor, cell: HOME_CELL };
		this.applyCursor(true);
		return true;
	}

	/** S / Shift+S survey the circuit landmarks of EVERY seat in play — each squadron's
	 *  start square and corridor entry, in ring order — so one key walks the anchors of
	 *  the whole table's routes, not just mine (each cell voices WHOSE landmark it is).
	 *  Vacant seats are dead geometry and stay out of the cycle. */
	goToMyStart(forward = true): boolean {
		return this.stepAmong(this.landmarkCursors(), forward ? 1 : -1);
	}

	private landmarkCursors(): RaceCursor[] {
		const board = this.board();
		if (!board) return [];
		const active = new Set(this.activeSeats());
		const squares = [...new Set(board.seats
			.filter((_, i) => active.has(i))
			.flatMap(s => [s.startSquare, s.corridorEntry]))]
			.sort((a, b) => a - b);
		return squares.map(square => ({ zone: 'circuit', square }));
	}

	// BoardNavigator compatibility: the ordinal is the circuit square for ring cells
	// (property-family callers that read it get something stable and harmless).
	getActiveIndex(): number { return this.cursor.zone === 'circuit' ? this.cursor.square : -1; }
	setActiveIndex(index: number, _triggerEvents = true, announceMove = true): void {
		const board = this.board();
		if (!board || index < 1 || index > board.circuitLength) return;
		this.cursor = { zone: 'circuit', square: index };
		this.applyCursor(announceMove);
	}

	focus(): void { this.element.focus(); }

	/** Announce the current cursor position (e.g. on board focus). */
	announceCursor(): void {
		const text = this.describe(this.cursor);
		if (text) this.deps.announce(text);
	}

	// ── direct manipulation ──────────────────────────────────────────────────

	private updateHighlights(): void {
		// Clear all highlights — and the button semantics we granted along with them
		// (cells are normally aria-hidden: the announcer speaks, cells stay silent).
		this.element.querySelectorAll('.race-cell--highlight').forEach(el => {
			el.classList.remove('race-cell--highlight', 'race-cell--highlight-focus');
			offerSquare(el as HTMLElement, null);
		});

		// Highlight destination squares. While an option is choosable its cell IS an
		// action: it leaves the aria-hidden curtain and gets role=button with the option's
		// text as its accessible name, so a touch screen reader exploring the board hears
		// the MOVE and can double-tap it.
		if (this.moveOptions) {
			for (const { cursor, pieceIndex, label } of this.moveOptions) {
				const cell = this.cellEl(cursor);
				if (!cell) continue;
				cell.classList.add('race-cell--highlight');
				if (pieceIndex === this.focusedOptionPiece) cell.classList.add('race-cell--highlight-focus');
				if (label) offerSquare(cell, label);
			}
		}
		this.nameSquares();
	}

	/** On a touch screen each square's name says what the cursor would. */
	private nameSquares(): void {
		if (!this.touch) return;
		this.element.querySelectorAll<HTMLElement>('.race-cell').forEach(cell => nameSquare(cell, this.describe(this.cursorOf(cell)), this.walking()));
	}

	/** The move that ends on this square, while one has to be chosen. */
	private optionAt(cursor: RaceCursor) {
		return this.moveOptions?.find(option => cursorsEqual(option.cursor, cursor));
	}

	private chooseAt(cell: HTMLElement): boolean {
		const option = this.optionAt(this.cursorOf(cell));
		if (!option || !this.onMoveSelected) return false;
		this.onMoveSelected(option.pieceIndex);
		return true;
	}

	// ── menus ────────────────────────────────────────────────────────────────

	/** What can be done from one square: take the move that ends there, or go to my pieces. */
	squareMenu(cell: HTMLElement): SquareMenu {
		const cursor = this.cursorOf(cell);
		const option = this.optionAt(cursor);
		return {
			title: this.describe(cursor).split('. ')[0],
			items: [
				...(option?.label ? [{
					actionKey: 'move', label: option.label, onSelect: () => this.onMoveSelected?.(option.pieceIndex),
				}] : []),
				...this.myPiecesItem(),
			],
		};
	}

	/** What the keys M, N, B and S cycle through, each by the square it is on. */
	gameMenuItems(): PopupMenuItem[] {
		const gs = this.shown();
		return [
			...this.myPiecesItem(),
			...this.places('pieces', 'actions.focus_pieces', this.piecesCursors()),
			...this.places('barriers', 'actions.focus_barriers', gs ? barrierCursors(gs) : []),
			...this.places('landmarks', 'actions.focus_landmarks', this.landmarkCursors()),
		];
	}

	private myPiecesItem(): PopupMenuItem[] {
		const gs = this.shown();
		return this.places('myPieces', 'actions.focus_my_pieces', gs ? myPieceCursors(gs, this.deps.getMyPlayerId()) : []);
	}

	private places(actionKey: string, labelKey: string, cursors: RaceCursor[]): PopupMenuItem[] {
		return placeItems(actionKey, t(this.deps, labelKey), cursors, cursor => this.describe(cursor), cursor => this.visit(cursor));
	}

	/** Go to a square on request: the reader's own focus on a touch screen, the cursor elsewhere. */
	private visit(cursor: RaceCursor): void {
		this.cursor = cursor;
		this.applyCursor(false);
		if (this.touch) this.cellEl(cursor)?.focus();
		else if (document.activeElement === this.element) this.announceCursor();
		else this.element.focus(); // which says the square (see arrive)
	}

	/** The focus reached the board itself. A keyboard explores from the cursor; a touch screen has no
	 *  cursor, so the focus goes on to a square with a piece of mine. */
	arrive(quiet: boolean): boolean {
		if (!this.touch) {
			if (!quiet) this.announceCursor();
			return true;
		}
		const gs = this.shown();
		const mine = gs ? myPieceCursors(gs, this.deps.getMyPlayerId()) : [];
		this.visit(mine.find(cursor => cursorsEqual(cursor, this.cursor)) ?? mine[0] ?? this.cursor);
		return true;
	}

	// ── internals ────────────────────────────────────────────────────────────

	/** The state with every piece where it is painted: one that is still walking has not arrived. */
	private shown(): GameState | null {
		const gs = this.deps.getGameState();
		const board = gs?.raceBoard;
		if (!gs?.race || !board || !this.displayPosition) return gs;
		const seats = gs.race.seats.map(seat => {
			const seatIndex = board.seats.findIndex(s => s.id === seat.seatId);
			return { ...seat, pieces: seat.pieces.map((piece, i) => this.displayPosition!(seatIndex, i) ?? piece) };
		});
		return { ...gs, race: { ...gs.race, seats } };
	}

	private board(): RaceBoardDef | null { return this.deps.getGameState()?.raceBoard ?? null; }

	private mySeatDef(gs: GameState | null) {
		const myId = this.deps.getMyPlayerId();
		const seatId = gs?.race?.seats.find(s => s.playerId === myId)?.seatId;
		return gs?.raceBoard?.seats.find(s => s.id === seatId) ?? null;
	}

	private moveCursor(step: (c: RaceCursor) => RaceCursor): boolean {
		if (!this.board()) return false;
		this.cursor = step(this.cursor);
		this.applyCursor(true);
		return true;
	}

	private applyCursor(announce: boolean): void {
		// Remember the ring position however the cursor got there (arrows, goTo…, jumps),
		// so zone-hopping always returns to the player's place on the circuit.
		if (this.cursor.zone === 'circuit') this.lastCircuitSquare = this.cursor.square;
		this.element.querySelector('.race-cell.focused')?.classList.remove('focused');
		this.cellEl(this.cursor)?.classList.add('focused');
		if (announce) {
			const text = this.describe(this.cursor);
			if (text) this.deps.announce(text);
		}
	}

	private cellEl(cursor: RaceCursor): HTMLElement | null {
		return cursor.zone === 'circuit'
			? this.element.querySelector<HTMLElement>(`.race-cell[data-square="${cursor.square}"]`)
			: this.element.querySelector<HTMLElement>(`.race-cell[data-seat="${cursor.seatIndex}"][data-cell="${cursor.cell}"]`);
	}

	private cursorOf(cell: HTMLElement): RaceCursor {
		return cell.dataset.square !== undefined
			? { zone: 'circuit', square: Number(cell.dataset.square) }
			: { zone: 'seat', seatIndex: Number(cell.dataset.seat), cell: Number(cell.dataset.cell) };
	}

	private describe(cursor: RaceCursor): string {
		const gs = this.shown();
		if (!gs?.race || !gs.raceBoard) return '';
		const ctx: RaceDescribeContext = {
			board: gs.raceBoard,
			race: gs.race,
			playerName: id => gs.players.find(p => p.id === id)?.name ?? null,
			seatName: i => seatDisplayName(gs.raceBoard!, i, k => this.deps.tSync(k)),
			t: (key, vars) => t(this.deps, key, vars),
		};
		const base = describeCursor(cursor, ctx);
		// While a move choice is open, arrowing onto a destination also voices the MOVE it
		// offers, so the board exploration is a full alternative to the choice dialog.
		const option = this.optionAt(cursor);
		return option?.label ? `${base}. ${option.label}` : base;
	}

	/** The ring + the per-seat zones (home / corridor / goal). Structure only; no pieces.
	 *  Vacant seats (no player) render neither a zone strip nor a start-colour band. */
	private renderStatic(board: RaceBoardDef, gs: GameState): void {
		const occupied = new Set(gs.race!.seats.map(st => st.seatId));
		this.touch = prefersTouchInteraction(document);

		clearPropertyGrid(this.element);
		this.element.classList.add('race-board');
		this.element.setAttribute('role', surfaceRole(document));
		this.element.setAttribute('aria-label', t(this.deps, 'race_board_label'));
		this.element.tabIndex = 0;
		this.element.innerHTML = '';

		for (let square = 1; square <= board.circuitLength; square++) {
			const cell = createSquare(`race-square-${square}`, 'race-cell race-cell--circuit', this.touch);
			cell.dataset.square = String(square);
			if (board.safeSquares.includes(square)) cell.classList.add('race-cell--safe');
			const seatIdx = board.seats.findIndex(s => s.startSquare === square);
			if (seatIdx >= 0 && occupied.has(board.seats[seatIdx].id)) {
				cell.classList.add('race-cell--start');
				cell.style.setProperty('--seat-color', safeCssColor(board.seats[seatIdx].color));
			}
			this.element.appendChild(cell);
		}

		// Seat zones live in the ring's hollow centre: one row per seat.
		const center = document.createElement('div');
		center.className = 'race-center';
		board.seats.forEach((seat, seatIndex) => {
			if (!occupied.has(seat.id)) return; // vacant squadron: no zone strip
			const zone = document.createElement('div');
			zone.className = 'race-zone';
			zone.style.setProperty('--seat-color', safeCssColor(seat.color));
			for (let c = HOME_CELL; c <= goalCell(board); c++) {
				const part = c === HOME_CELL ? 'home' : c === goalCell(board) ? 'goal' : 'corridor';
				const cell = createSquare(`race-zone-${seatIndex}-${c}`, `race-cell race-zone__${part}`, this.touch);
				cell.dataset.seat = String(seatIndex);
				cell.dataset.cell = String(c);
				zone.appendChild(cell);
			}
			center.appendChild(zone);
		});
		this.element.appendChild(center);
		this.layoutRing(board);
		if (this.touch) window.addEventListener('resize', () => this.layoutRing(board));
		this.rendered = true;
	}

	/** Place the ring on the grid. A phone gets as many columns as fit at a size a finger can hit,
	 *  and the ring grows downwards instead; turning the phone folds it again. */
	private layoutRing(board: RaceBoardDef): void {
		// The frame, not the board: the board's own width depends on the columns chosen here.
		const width = this.touch ? this.element.parentElement?.clientWidth ?? 0 : 0;
		const maxCols = width > 0 ? Math.max(MIN_RING_COLUMNS, Math.floor(width / MIN_TOUCH_COLUMN)) : Infinity;
		const positions = ringPositions(board.circuitLength, maxCols);
		const cols = Math.max(...positions.map(p => p.col));
		const rows = Math.max(...positions.map(p => p.row));
		this.element.style.setProperty('--race-cols', String(cols));
		this.element.style.setProperty('--race-rows', String(rows));
		positions.forEach((pos, i) => {
			const cell = this.cellEl({ zone: 'circuit', square: i + 1 });
			if (!cell) return;
			cell.style.gridColumn = String(pos.col);
			cell.style.gridRow = String(pos.row);
		});
		const center = this.element.querySelector<HTMLElement>('.race-center');
		if (!center) return;
		center.style.gridColumn = `2 / ${cols}`;
		center.style.gridRow = `2 / ${rows}`;
	}

	/** Pieces + counts, rebuilt on every state update (cells themselves survive). */
	private renderDynamic(gs: GameState, board: RaceBoardDef): void {
		this.element.querySelectorAll('.race-piece, .race-count').forEach(n => n.remove());

		const seatColor = new Map(board.seats.map(s => [s.id, s.color]));
		for (const seat of gs.race!.seats) {
			const color = safeCssColor(seatColor.get(seat.seatId));
			const seatIndex = board.seats.findIndex(s => s.id === seat.seatId);

			const circuitCounts = new Map<number, number>();
			let home = 0, goal = 0;
			const corridor = new Map<number, number>();

			for (let pieceIndex = 0; pieceIndex < seat.pieces.length; pieceIndex++) {
				const piece = seat.pieces[pieceIndex];
				// Use animated position if available, otherwise use authoritative position
				const displayPos = this.displayPosition?.(seatIndex, pieceIndex) ?? piece;
				const location = displayPos.location ?? piece.location;
				const square = displayPos.square ?? piece.square;

				if (location === 'circuit') circuitCounts.set(square, (circuitCounts.get(square) ?? 0) + 1);
				else if (location === 'corridor') corridor.set(square, (corridor.get(square) ?? 0) + 1);
				else if (location === 'home') home++;
				else goal++;
			}

			for (const [square, count] of circuitCounts) {
				this.addPieces(this.cellEl({ zone: 'circuit', square }), color, count, seat.playerId);
			}
			for (const [cell, count] of corridor) {
				this.addPieces(this.cellEl({ zone: 'seat', seatIndex, cell }), color, count, seat.playerId);
			}
			this.addCount(this.cellEl({ zone: 'seat', seatIndex, cell: HOME_CELL }), home);
			this.addCount(this.cellEl({ zone: 'seat', seatIndex, cell: goalCell(board) }), goal);
		}
	}

	private addPieces(cell: HTMLElement | null, color: string, count: number, playerId: string): void {
		if (!cell) return;
		for (let i = 0; i < count; i++) {
			const dot = document.createElement('span');
			dot.className = 'race-piece' + (count >= 2 ? ' race-piece--barrier' : '');
			dot.dataset.playerId = playerId;
			dot.style.background = color;
			cell.appendChild(dot);
		}
	}

	private addCount(cell: HTMLElement | null, count: number): void {
		if (!cell) return;
		const el = document.createElement('span');
		el.className = 'race-count';
		el.textContent = String(count);
		cell.appendChild(el);
	}
}
