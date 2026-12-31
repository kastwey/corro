/**
 * The screen between two rounds: who won, what everybody scored, how long is left, and "Ready". It is a
 * page to read at one's own pace, so the countdown is written and not spoken, but for one warning near
 * the end. The server owns the time and starts the round when every person is ready.
 */

import { dialogManager } from './dialogManager.js';
import { sideName } from './endScreen.js';
import { tSync } from './i18nBinder.js';
import { joinList } from './listFormat.js';
import type { GameState, RoundBreak } from './models.js';

const CLASS_NAME = 'dialog-round-break';
const WAITING_ID = 'round-break-waiting';
const WARNING_SECONDS = 5;

const t = (key: string, vars?: Record<string, any>): string => tSync(`game.${key}`, vars);

export interface RoundBreakDeps {
	getMyPlayerId(): string | null;
	ready(round: number): void;
	/** Something this page says by itself: the time running out. */
	announce(text: string): void;
	/** The answer to a tap. */
	answer(text: string): void;
	/** The round starts and the screen is gone: the focus has to go to the game. */
	onClosed(): void;
}

function paragraph(className: string, text = ''): HTMLParagraphElement {
	const p = document.createElement('p');
	p.className = className;
	p.textContent = text;
	return p;
}

function cell(tag: 'th' | 'td', text: string, scope?: string): HTMLElement {
	const element = document.createElement(tag);
	element.textContent = text;
	if (scope) element.setAttribute('scope', scope);
	return element;
}

/** Whoever the round still waits for, not counting this player or the bots. */
export function waitingFor(state: GameState, pause: RoundBreak, myId: string | null): string[] {
	return state.players
		.filter(p => p.id !== myId && !p.isBot && !p.isBankrupt && !pause.readyIds.includes(p.id))
		.map(p => p.name);
}

export function resultsTable(state: GameState, pause: RoundBreak, myId: string | null): HTMLTableElement {
	const table = document.createElement('table');
	table.className = 'end-screen__standings round-break__results';
	const withPoints = pause.rows.some(row => row.points != null);
	const teams = pause.rows.every(row => row.memberIds.length > 1);

	const head = table.createTHead().insertRow();
	head.append(cell('th', t(teams ? 'end_col_team' : 'end_col_player'), 'col'));
	if (withPoints) head.append(cell('th', t('round_break_col_points'), 'col'));
	head.append(cell('th', t('round_break_col_total'), 'col'));

	const body = table.createTBody();
	for (const row of pause.rows) {
		const line = body.insertRow();
		if (row.memberIds.some(id => pause.winnerIds.includes(id))) line.className = 'end-screen__winner-row';
		const mine = !!myId && row.memberIds.includes(myId);
		const name = sideName(state, row.memberIds, row.teamIndex);
		line.append(cell('th', mine ? `${name} ${t(row.memberIds.length > 1 ? 'end_your_team' : 'end_you')}` : name, 'row'));
		if (withPoints) line.append(cell('td', row.points == null ? t('round_break_no_points') : String(row.points)));
		line.append(cell('td', String(row.total)));
	}
	return table;
}

export class RoundBreakScreen {
	private shownRound: number | null = null;
	private warned = false;
	private countdown: HTMLElement | null = null;
	private waiting: HTMLElement | null = null;

	constructor(private readonly deps: RoundBreakDeps) {}

	/** Follow the state: open with the break, keep who is ready up to date, close when the round starts. */
	update(state: GameState): void {
		const pause = state.isGameOver ? null : state.roundBreak ?? null;
		if (!pause) {
			if (this.shownRound === null) return;
			this.shownRound = null;
			if (this.dialog()) dialogManager.close();
			if (!state.isGameOver) this.deps.onClosed();
			return;
		}
		if (this.shownRound !== pause.round || !this.dialog()) this.open(state, pause);
		this.refresh(state, pause);
	}

	/** One second less, by the server's clock. */
	tick(secondsRemaining: number): void {
		if (this.shownRound === null || !this.countdown) return;
		this.writeCountdown(secondsRemaining);
		if (secondsRemaining > WARNING_SECONDS || this.warned) return;
		this.warned = true;
		if (secondsRemaining > 0) this.deps.announce(this.countdown.textContent!);
	}

	private dialog(): HTMLElement | null {
		return document.querySelector<HTMLElement>(`dialog.${CLASS_NAME}[open]`);
	}

	private open(state: GameState, pause: RoundBreak): void {
		const myId = this.deps.getMyPlayerId();
		const content = document.createElement('div');
		content.className = 'end-screen';
		if (pause.winnerIds.length) {
			const won = !!myId && pause.winnerIds.includes(myId);
			const side = pause.rows.find(row => row.memberIds.some(id => pause.winnerIds.includes(id)));
			content.append(paragraph(`end-screen__banner${won ? ' end-screen__banner--win' : ''}`, won
				? t('round_break_won_self')
				: t('round_break_won', { player: sideName(state, side?.memberIds ?? pause.winnerIds, side?.teamIndex) })));
		}
		this.countdown = paragraph('round-break__countdown');
		this.waiting = paragraph('round-break__waiting');
		this.waiting.id = WAITING_ID;
		content.append(resultsTable(state, pause, myId), this.countdown, this.waiting);
		if (this.shownRound !== pause.round) this.warned = false;
		this.shownRound = pause.round;
		this.writeCountdown(pause.durationSeconds);

		dialogManager.show({
			title: t('round_break_title', { round: pause.round }),
			contentElement: content,
			className: CLASS_NAME,
			documentMode: true,
			// Behind it there is a round that has not started: Escape has nowhere to go.
			dismissable: false,
			buttons: [{ label: t('round_break_ready'), variant: 'primary', action: () => this.pressReady(pause.round) }],
		});
	}

	private pressReady(round: number): void {
		if (this.button()?.getAttribute('aria-disabled') === 'true') this.deps.answer(this.waiting!.textContent!);
		else this.deps.ready(round);
	}

	private button(): HTMLElement | null {
		return this.dialog()?.querySelector<HTMLElement>('.dialog-buttons button') ?? null;
	}

	private refresh(state: GameState, pause: RoundBreak): void {
		const myId = this.deps.getMyPlayerId();
		const names = waitingFor(state, pause, myId);
		const text = names.length ? t('round_break_waiting', { players: joinList(names) }) : '';
		if (this.waiting!.textContent !== text) this.waiting!.textContent = text;
		this.waiting!.hidden = !text;
		const button = this.button();
		if (!button || !myId || !pause.readyIds.includes(myId)) return;
		button.setAttribute('aria-disabled', 'true');
		button.setAttribute('aria-describedby', WAITING_ID);
	}

	private writeCountdown(seconds: number): void {
		this.countdown!.textContent = t(seconds === 1 ? 'round_break_countdown_one' : 'round_break_countdown',
			{ round: this.shownRound! + 1, seconds });
	}
}
