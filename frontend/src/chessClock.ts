// chessClock.ts — the two clocks of a chess match: what is left, how it is said and how it is drawn.
//
// The server owns the time and decides when it is over. It sends what each side had when the turn
// began and how long that turn has lasted, so the count continues here from the moment a state
// arrives and never depends on the hour this computer believes it is. What makes the clock move is
// the server's own tick, which reaches a tab in the background as well.
//
// The numbers change every second and are never spoken for it. A player asks (T, or the actions
// menu), and only the last minute of their own time speaks by itself.

import { i18nBinder } from './i18nBinder.js';
import { joinList } from './listFormat.js';
import type { ChessClockState, ChessState, GameState } from './models.js';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

/** Seconds left at which a player is warned about their own clock, once each per match. */
const WARNINGS = [10, 30, 60];
const URGENT_BELOW = 30;

/** What a side has left, `sinceArrival` milliseconds after the state was received. */
export function remainingMs(chess: ChessState, white: boolean, sinceArrival: number): number {
	const clock = chess.clock!;
	const banked = white ? clock.whiteMs : clock.blackMs;
	const whiteToMove = chess.fen.split(' ')[1] === 'w';
	return clock.runningSince && whiteToMove === white ? Math.max(0, banked - clock.elapsedMs - sinceArrival) : banked;
}

const secondsOf = (ms: number): number => Math.ceil(ms / 1000);

/** "4:05", or "1:02:03" from an hour up. */
export function clockFace(ms: number): string {
	const total = secondsOf(ms);
	const [hours, minutes, seconds] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
	const two = (value: number) => String(value).padStart(2, '0');
	return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
}

/** "4 minutes and 5 seconds", in the player's language. */
export function spokenTime(ms: number, language = i18nBinder.getCurrentLanguage()): string {
	const total = secondsOf(ms);
	const parts = ([['hour', Math.floor(total / 3600)], ['minute', Math.floor(total / 60) % 60], ['second', total % 60]] as const)
		.filter(([unit, value]) => value > 0 || (unit === 'second' && total === 0))
		.map(([unit, value]) => new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(value));
	return joinList(parts, language);
}

export interface ChessClockDeps {
	getMyPlayerId: () => string | null;
	tSync: Translate;
	/** Say something without cutting short what is being said. */
	announceLater: (text: string) => void;
	now?: () => number;
}

export class ChessClockView {
	private readonly strip = document.createElement('div');
	private state: GameState | null = null;
	/** The clock these milliseconds are counted from, and when it arrived. */
	private received = '';
	private receivedAt = 0;
	private plies = 0;
	private mineBefore: number | null = null;
	private readonly warned = new Set<number>();

	constructor(private readonly board: HTMLElement, private readonly deps: ChessClockDeps) {
		this.strip.className = 'chess-clocks';
		this.strip.setAttribute('role', 'group');
		this.strip.hidden = true;
	}

	/** Take a new authoritative state. The same one may come twice, and must not give time back. */
	update(state: GameState): void {
		this.state = state;
		const chess = state.chess;
		if (!chess?.clock) {
			this.strip.hidden = true;
			return;
		}
		const received = clockKey(chess.clock);
		if (received !== this.received) {
			this.received = received;
			this.receivedAt = this.now();
		}
		if (chess.moves.length < this.plies) {
			this.warned.clear();
			this.mineBefore = null;
		}
		this.plies = chess.moves.length;
		if (!this.strip.isConnected) this.board.before(this.strip);
		this.strip.hidden = false;
		this.refresh();
	}

	/** Once a second while a clock runs. */
	refresh(): void {
		const chess = this.state?.chess;
		if (!chess?.clock) return;
		this.paint(chess);
		this.warn(chess);
	}

	/** "You have 4 minutes left. Berto has 3 minutes left.", my own first; null without clocks. */
	sentence(): string | null {
		const chess = this.state?.chess;
		if (!chess?.clock) return null;
		const mineIsWhite = chess.blackPlayerId !== this.deps.getMyPlayerId();
		return [
			this.timeLeft(chess, mineIsWhite),
			this.timeLeft(chess, !mineIsWhite),
			...(this.playing() && !chess.clock.runningSince ? [this.deps.tSync('game.chess_clocks_waiting')] : []),
		].join(' ');
	}

	private playing(): boolean {
		return !this.state?.isGameOver && !this.state?.chess?.outcome;
	}

	private left(chess: ChessState, white: boolean): number {
		// Resigning leaves the clock as it was: nothing more is counted after the end.
		return remainingMs(chess, white, this.playing() ? this.now() - this.receivedAt : 0);
	}

	private timeLeft(chess: ChessState, white: boolean): string {
		const id = white ? chess.whitePlayerId : chess.blackPlayerId;
		return this.deps.tSync(id === this.deps.getMyPlayerId() ? 'game.chess_time_left_self' : 'game.chess_time_left',
			{ player: this.nameOf(id), time: spokenTime(this.left(chess, white)) });
	}

	private nameOf(id: string): string {
		return this.state?.players.find(player => player.id === id)?.name ?? '';
	}

	private warn(chess: ChessState): void {
		const white = chess.whitePlayerId === this.deps.getMyPlayerId();
		if (!white && chess.blackPlayerId !== this.deps.getMyPlayerId()) return;
		const left = secondsOf(this.left(chess, white));
		const before = this.mineBefore;
		this.mineBefore = left;
		if (before === null || left === 0 || !this.playing()) return;
		const crossed = WARNINGS.filter(limit => before > limit && left <= limit && !this.warned.has(limit));
		if (crossed.length === 0) return;
		crossed.forEach(limit => this.warned.add(limit));
		this.deps.announceLater(this.timeLeft(chess, white));
	}

	private paint(chess: ChessState): void {
		this.strip.setAttribute('aria-label', this.deps.tSync('game.chess_clock_strip'));
		const running = this.playing() && !!chess.clock!.runningSince;
		const whiteToMove = chess.fen.split(' ')[1] === 'w';
		if (this.strip.children.length === 0) this.strip.append(clockElement('white'), clockElement('black'));
		[true, false].forEach((white, index) => {
			const element = this.strip.children[index] as HTMLElement;
			const left = this.left(chess, white);
			element.classList.toggle('chess-clock--running', running && whiteToMove === white);
			element.classList.toggle('chess-clock--urgent', secondsOf(left) <= URGENT_BELOW);
			const [name, time, words] = Array.from(element.children) as HTMLElement[];
			setText(name, this.nameOf(white ? chess.whitePlayerId : chess.blackPlayerId));
			setText(time, clockFace(left));
			setText(words, this.timeLeft(chess, white));
		});
	}

	private now(): number {
		return this.deps.now?.() ?? performance.now();
	}
}

const clockKey = (clock: ChessClockState): string =>
	[clock.whiteMs, clock.blackMs, clock.runningSince ?? '', clock.elapsedMs].join('|');

/** The name and the figures for the eye, and one sentence for the ear. */
function clockElement(side: 'white' | 'black'): HTMLElement {
	const element = document.createElement('p');
	element.className = `chess-clock chess-clock--${side}`;
	for (const className of ['chess-clock__name', 'chess-clock__time', 'sr-only']) {
		const part = document.createElement('span');
		part.className = className;
		if (className !== 'sr-only') part.setAttribute('aria-hidden', 'true');
		element.append(part);
	}
	return element;
}

function setText(element: HTMLElement, text: string): void {
	if (element.textContent !== text) element.textContent = text;
}
