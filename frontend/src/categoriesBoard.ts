import { RovingToolbarList } from './accessibleList.js';
import { resetCardBoard, registerStatusKeys, CARD_STATUS_SHORTCUTS } from './cardBoardShell.js';
import { queryItems, type BoardQuery } from './boardQueries.js';
import type { PopupMenuItem } from './popupMenu.js';
import { buildCategoriesRulesLines } from './rulesSummaries.js';
import {
	CATEGORIES_VERDICTS,
	categoriesAnswerLabel,
	categoriesCanWrite,
	categoriesDutyText,
	categoriesNowPlayingText,
	categoriesPlayerName,
	categoriesProgressText,
	categoriesRivalStatus,
	categoriesStatusText,
	categoriesSuggestedVerdicts,
	categoriesVerdictLabel,
} from './categoriesRules.js';
import { isTypingTarget } from './typingTarget.js';
import type {
	CategoriesEntry, CategoriesPromptState, CategoriesRoundState, CategoriesRuling,
	CategoriesVerdict, GameState,
} from './models.js';
import type { HelpShortcut } from './shortcuts.js';
import { prefersTouchInteraction, surfaceRole } from './browserCapabilities.js';
import { reconcileChildren } from './domReconcile.js';

export interface CategoriesBoardDeps {
	getGameState: () => GameState | null;
	getMyPlayerId: () => string | null;
	announce: (text: string) => void;
	/** Opens "More game actions" from the menu of an answer, and comes back to it. */
	openGameActions?: (opener: HTMLElement) => void;
	tSync: (key: string, vars?: Record<string, unknown>) => string;
	sounds: {
		playEvent: (eventKey: string) => void;
		startLoop: (eventKey: string) => void;
		stopLoop: (eventKey: string) => boolean;
	};
	commands: {
		startRound: (roundNumber: number) => void;
		write: (roundNumber: number, entries: CategoriesEntry[]) => void;
		finishWriting: (roundNumber: number) => void;
		rulePrompt: (roundNumber: number, promptIndex: number, rulings: CategoriesRuling[]) => void;
	};
	/** Deferred work, injectable so the save debounce is testable without real time. */
	setTimer?: (handler: () => void, ms: number) => number;
	clearTimer?: (handle: number) => void;
}

const TIMER_SOUND_EVENT = 'categories.tick';

/** How long typing pauses before the sheet is saved. Long enough not to send a command per
 *  keystroke, short enough that a clock running out never costs more than a word. */
const SAVE_DEBOUNCE_MS = 500;

/** Below this many seconds the debounce is abandoned and every change saves at once: the
 *  difference between a saved answer and a lost one is measured in exactly these seconds. */
const URGENT_SAVE_SECONDS = 5;

/**
 * How long the visible echo of a query stays on screen.
 *
 * It is an ANSWER TO A QUESTION, not a status line: "23 seconds remaining" is true when it is
 * asked and false a second later, and a stale answer left in place is worse for the player who
 * reads it than no answer at all. Long enough to read at leisure, short enough that nobody
 * takes it for the current state. The spoken half is unaffected: it was heard once, when asked.
 */
const ECHO_LIFETIME_MS = 12_000;

/** A button inside a hidden section cannot take the focus, whatever its own attribute says. */
const visible = (element: HTMLElement) => !element.closest('[hidden]');

/** Everybody's typing repaints everybody. Text put back as it was makes VoiceOver lose its place. */
function setText(element: HTMLElement, text: string): void {
	if (element.textContent !== text) element.textContent = text;
}

type Verdict = Exclude<CategoriesVerdict, 'pending'>;

export class CategoriesBoard {
	private readonly shell: HTMLElement;
	private readonly scoreList: HTMLOListElement;
	private readonly nowLine: HTMLElement;
	private readonly dutyLine: HTMLElement;
	private readonly progressLine: HTMLElement;
	private readonly echo: HTMLElement;
	private readonly timerPanel: HTMLElement;
	private readonly timerValue: HTMLElement;
	private readonly timerProgress: HTMLProgressElement;
	private readonly sheetSection: HTMLElement;
	private readonly sheetHeading: HTMLElement;
	private readonly sheetList: HTMLOListElement;
	private readonly startButton: HTMLButtonElement;
	private readonly finishButton: HTMLButtonElement;
	private readonly finishHint: HTMLElement;
	private readonly reviewSection: HTMLElement;
	private readonly reviewHeading: HTMLElement;
	private readonly reviewCategory: HTMLElement;
	private readonly reviewList: HTMLOListElement;
	private readonly confirmButton: HTMLButtonElement;
	private readonly lastRuling: HTMLElement;
	private readonly reviewNav: RovingToolbarList;
	private readonly touch = prefersTouchInteraction(document);

	/** The sheet as this player has typed it, keyed by category id. It is the client's own copy:
	 *  the server's projection of my answers can lag a keystroke behind, and re-rendering from it
	 *  would yank text out from under the cursor. */
	private readonly sheet = new Map<string, string>();
	/** The judge's verdicts for the category under review, keyed by player id. */
	private verdicts = new Map<string, Verdict>();
	private verdictsForPrompt = '';
	private saveHandle: number | null = null;
	/** The pending expiry of the visible echo, if one is on screen. */
	private echoHandle: number | null = null;
	/** The round and phase the echo was answered in; it goes stale when either moves on. */
	private echoContext: string | null = null;
	/** The round whose sheet is currently built, so typing is never re-rendered out from under
	 *  the caret. */
	private sheetRound = -1;
	/** The box last written in, which is where "your answers" are for this player. */
	private lastBox: HTMLInputElement | null = null;
	/** "<round>:<prompt>" of the review rows currently built, for the same reason. */
	private reviewKey = '';
	private timerStartedAt: string | null = null;
	/** The questions this surface answers by key, also offered in the game's menu. */
	private queries: BoardQuery[] = [];
	private secondsRemaining = 0;
	private lastTick = -1;

	constructor(private readonly element: HTMLElement, private readonly deps: CategoriesBoardDeps) {
		resetCardBoard(element, 'categories-board');
		element.setAttribute('aria-label', this.t('categories_surface_label'));
		element.setAttribute('role', surfaceRole(document));

		this.shell = document.createElement('div');
		this.shell.className = 'categories-shell';
		this.shell.tabIndex = -1;
		this.shell.innerHTML = `
			<!-- The round's letter die. Decoration, and aria-hidden on purpose: the same letter
			     is spoken in the round headline, printed in the sheet heading and answered by T,
			     so a player who never sees this loses nothing. -->
			<div class="categories-die" aria-hidden="true">
				<span class="categories-die__face"></span>
				<span class="categories-die__letter"></span>
			</div>
			<div class="categories-headline">
				<h2 class="categories-title"></h2>
				<p class="categories-subtitle"></p>
			</div>
			<section class="categories-now" aria-labelledby="categories-now-title">
				<h3 id="categories-now-title"></h3>
				<p class="categories-now__line"></p>
				<p class="categories-duty"></p>
				<p class="categories-progress"></p>
				<!-- Entirely aria-hidden, like the forbidden clock: a progress bar that moves every
				     second and runs BACKWARDS is sonified by NVDA over the top of the game. Nothing
				     here is the only copy of anything — the clock is heard as the ticking loop, and
				     R says the seconds on demand. -->
				<div class="categories-timer" aria-hidden="true" hidden>
					<span class="categories-timer__value"></span>
					<progress class="categories-timer__progress"></progress>
				</div>
				<div class="categories-controls">
					<button type="button" class="btn btn--primary categories-start"></button>
				</div>
				<!-- The answer to a shortcut this player pressed. Personal (it never leaves this
				     browser), aria-hidden (the live region already said it), self-replacing, and
				     short-lived: an answer that outlives the question it answered is a wrong one. -->
				<p class="categories-echo" aria-hidden="true" hidden></p>
			</section>
			<section class="categories-sheet" aria-labelledby="categories-sheet-title" hidden>
				<h3 id="categories-sheet-title"></h3>
				<!-- ONE named group for the whole sheet: these twelve boxes are one set of related
				     controls with one name, not twelve sets of one. It WRAPS the list rather than
				     replacing it — role="group" on the <ol> would strip its list semantics and
				     orphan every <li> — and it borrows the heading's own words instead of
				     paraphrasing them, so entering the sheet does not say the same fact twice in
				     two nearly identical sentences. -->
				<div class="categories-sheet-group" role="group" aria-labelledby="categories-sheet-title">
					<ol class="categories-sheet-list"></ol>
				</div>
				<div class="categories-controls">
					<button type="button" class="btn categories-finish"></button>
				</div>
				<p id="categories-finish-hint" class="categories-control-hint" hidden></p>
			</section>
			<section class="categories-review" aria-labelledby="categories-review-title" hidden>
				<h3 id="categories-review-title"></h3>
				<p class="categories-review__category"></p>
				<ol class="categories-review-list"></ol>
				<div class="categories-controls">
					<button type="button" class="btn btn--primary categories-confirm"></button>
				</div>
				<!-- What the judge just decided, for players who are watching rather than
				     listening. Purely visual and aria-hidden on purpose: the ruling is already
				     spoken to the table as a summary and to each writer as their own result, and
				     this must never read a third time over the next category. -->
				<div class="categories-last-ruling" aria-hidden="true" hidden></div>
			</section>
			<section class="categories-scoreboard" aria-labelledby="categories-score-title">
				<h3 id="categories-score-title"></h3>
				<ol class="categories-score-list"></ol>
			</section>
		`;
		element.appendChild(this.shell);

		this.scoreList = this.required('.categories-score-list');
		this.nowLine = this.required('.categories-now__line');
		this.dutyLine = this.required('.categories-duty');
		this.progressLine = this.required('.categories-progress');
		this.echo = this.required('.categories-echo');
		this.timerPanel = this.required('.categories-timer');
		this.timerValue = this.required('.categories-timer__value');
		this.timerProgress = this.required('.categories-timer__progress');
		this.sheetSection = this.required('.categories-sheet');
		this.sheetHeading = this.required('#categories-sheet-title');
		this.sheetList = this.required('.categories-sheet-list');
		this.startButton = this.required('.categories-start');
		this.finishButton = this.required('.categories-finish');
		this.finishHint = this.required('#categories-finish-hint');
		this.reviewSection = this.required('.categories-review');
		this.reviewHeading = this.required('#categories-review-title');
		this.reviewCategory = this.required('.categories-review__category');
		this.reviewList = this.required('.categories-review-list');
		this.confirmButton = this.required('.categories-confirm');
		this.lastRuling = this.required('.categories-last-ruling');

		this.reviewNav = new RovingToolbarList({
			list: this.reviewList,
			itemSelector: this.touch ? '.categories-answer__main' : '.categories-answer',
			rowSelector: this.touch ? '.categories-answer' : undefined,
			toolbarButtonSelector: '.categories-verdict',
			menuLabel: () => this.t('categories_answer_menu'),
			closeLabel: () => this.deps.tSync('game.actions.close_menu'),
			moreActions: deps.openGameActions && { label: () => this.deps.tSync('game.actions.more'), open: deps.openGameActions },
			menuClass: 'categories-answer-context-menu',
			menuItemClass: 'categories-answer-context-menu-item',
			fallbackFocus: () => (visible(this.confirmButton) ? this.confirmButton : this.shell),
		});

		this.startButton.addEventListener('click', () => {
			const round = this.round();
			if (round) this.deps.commands.startRound(round.roundNumber);
		});
		this.finishButton.addEventListener('click', () => {
			if (this.finishButton.getAttribute('aria-disabled') === 'true') {
				// Spoken only. The reason is already ON SCREEN in the hint this button points at
				// with aria-describedby, so echoing it would print the same sentence twice.
				this.deps.announce(this.finishHint.textContent ?? '');
				return;
			}
			this.finishWriting();
		});
		this.confirmButton.addEventListener('click', () => this.confirmPrompt());

		this.sheetList.addEventListener('input', event => {
			const input = event.target;
			if (!(input instanceof HTMLInputElement)) return;
			this.sheet.set(input.dataset.categoryId ?? '', input.value);
			this.scheduleSave();
		});
		this.sheetList.addEventListener('focusin', event => {
			if (event.target instanceof HTMLInputElement) this.lastBox = event.target;
		});
		// Leaving a field is a decision: never let the debounce outlive it.
		this.sheetList.addEventListener('focusout', () => this.saveNow());
		this.sheetList.addEventListener('keydown', event => this.onSheetKeydown(event));

		this.element.addEventListener('keydown', event => this.onSurfaceKeydown(event));

		const status = registerStatusKeys(element, {
			getGameState: deps.getGameState,
			getMyPlayerId: deps.getMyPlayerId,
			announce: deps.announce,
			mine: (gs, id) => categoriesStatusText(gs, id, deps.tSync),
			rivals: (gs, id) => categoriesRivalStatus(gs, id, deps.tSync),
		});
		this.queries = [
			{ actionKey: 'letter', shortcut: 'l', labelKey: 'game.help_cmd_categories_letter', run: () => this.sayLetter() },
			{ actionKey: 'timer', shortcut: 'r', labelKey: 'game.help_cmd_categories_timer', run: () => this.sayTimer() },
			...status,
		];
	}

	// ── Keyboard ──────────────────────────────────────────────────────────────

	/**
	 * Enter walks the sheet: the next field, and from the last one to "I have finished" — which it
	 * FOCUSES rather than presses. Ending your round early is not something an Enter aimed at the
	 * next word should ever do by accident.
	 */
	private onSheetKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
		const inputs = Array.from(this.sheetList.querySelectorAll<HTMLInputElement>('.categories-sheet-input'));
		const index = inputs.findIndex(input => input === document.activeElement);
		if (index < 0) return;
		event.preventDefault();
		event.stopPropagation();
		this.saveNow();
		const next = inputs[index + 1];
		if (next) next.focus();
		else if (visible(this.finishButton)) this.finishButton.focus();
	}

	/**
	 * The surface's two queries: L for the round's letter, R for the clock ("reloj" in Spanish,
	 * "remaining" in English).
	 *
	 * Both are bare letters, which inside an answer box type themselves — that is what the
	 * command prefix is for (Ctrl+Shift+Space, then the letter), and it arrives here as a
	 * replay on the surface, so this handler needs no second form of its own.
	 */
	private onSurfaceKeydown(event: KeyboardEvent): void {
		if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat) return;
		const key = event.key.toLowerCase();
		if (isTypingTarget(event.target)) return;

		// Escape comes back to whatever this player's job is, the way Escape leaves a menu and
		// lands where the menu was opened from.
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			this.focusHand();
			return;
		}

		if ((key !== 'l' && key !== 'r') || !this.round()) return;
		event.preventDefault();
		event.stopPropagation();
		if (key === 'l') this.sayLetter();
		else this.sayTimer();
	}

	private sayLetter(): void {
		const letter = this.round()?.letter;
		// There is no letter yet while the clock is stopped, and the server does not send one:
		// saying "the letter is" followed by nothing would read as a bug.
		this.say(letter
			? this.t('categories_letter_label', { letter })
			: this.t('categories_letter_waiting'));
	}

	private sayTimer(): void {
		this.say(this.round()?.phase === 'writing'
			? this.t('categories_timer_label', { seconds: this.secondsRemaining })
			: this.t('categories_timer_not_running'));
	}

	/** What this game adds to "More game actions": the way back to this player's job, and the
	 *  questions the keys answer. */
	gameMenuItems(): PopupMenuItem[] {
		return [
			{ actionKey: 'focusMyTask', label: this.deps.tSync('game.help_cmd_categories_home'), onSelect: () => this.focusHand() },
			...queryItems(this.queries, this.deps.tSync),
		];
	}

	/**
	 * Speak a personal answer, and show it too. The spoken half already reaches whoever pressed
	 * the key; the visible half exists because a sighted player pressing the same shortcut got
	 * nothing at all. It is aria-hidden and replaces itself: the live region has already said
	 * this, and hearing it twice would be worse than not seeing it.
	 *
	 * What it shows always expires — on its own after a few seconds, and at once when the round
	 * or the phase moves on. An answer nobody can tell is out of date is a lie in slow motion:
	 * the round's letter is only this round's, and the seconds remaining were only ever true at
	 * the instant they were asked for.
	 */
	private say(text: string): void {
		this.deps.announce(text);
		this.showEcho(text);
	}

	private showEcho(text: string): void {
		this.cancelEcho();
		// Nothing to show is not the same as something blank: an empty bordered box reads as a
		// rendering bug to the player it was drawn for.
		if (!text.trim()) return;
		this.echo.textContent = text;
		this.echo.hidden = false;
		this.echoContext = this.echoContextKey();
		const setTimer = this.deps.setTimer ?? ((handler, ms) => window.setTimeout(handler, ms));
		this.echoHandle = setTimer(() => {
			this.echoHandle = null;
			this.clearEcho();
		}, ECHO_LIFETIME_MS);
	}

	/** Takes the answer off the screen. Purely visual: nothing here is ever spoken again. */
	private clearEcho(): void {
		this.cancelEcho();
		this.echoContext = null;
		this.echo.textContent = '';
		this.echo.hidden = true;
	}

	/** What an on-screen answer is only true FOR: this round, in this phase. */
	private echoContextKey(): string | null {
		const round = this.round();
		return round ? `${round.roundNumber}:${round.phase}` : null;
	}

	private cancelEcho(): void {
		if (this.echoHandle === null) return;
		const clearTimer = this.deps.clearTimer ?? ((handle: number) => window.clearTimeout(handle));
		clearTimer(this.echoHandle);
		this.echoHandle = null;
	}

	// ── Commands ──────────────────────────────────────────────────────────────

	private scheduleSave(): void {
		this.cancelSave();
		// In the last seconds the debounce is the difference between an answer and nothing.
		if (this.secondsRemaining > 0 && this.secondsRemaining <= URGENT_SAVE_SECONDS) {
			this.saveNow();
			return;
		}
		const setTimer = this.deps.setTimer ?? ((handler, ms) => window.setTimeout(handler, ms));
		this.saveHandle = setTimer(() => {
			this.saveHandle = null;
			this.saveNow();
		}, SAVE_DEBOUNCE_MS);
	}

	private cancelSave(): void {
		if (this.saveHandle === null) return;
		const clearTimer = this.deps.clearTimer ?? ((handle: number) => window.clearTimeout(handle));
		clearTimer(this.saveHandle);
		this.saveHandle = null;
	}

	/** Send the WHOLE sheet. It is idempotent, so a dropped message costs nothing. */
	private saveNow(): void {
		this.cancelSave();
		const round = this.round();
		const myId = this.deps.getMyPlayerId();
		if (!round || !myId || !categoriesCanWrite(round, myId) || this.sheet.size === 0) return;
		this.deps.commands.write(
			round.roundNumber,
			round.prompts.map(prompt => ({
				categoryId: prompt.categoryId,
				text: this.sheet.get(prompt.categoryId) ?? '',
			})),
		);
	}

	private finishWriting(): void {
		const round = this.round();
		if (!round) return;
		this.saveNow();
		this.deps.commands.finishWriting(round.roundNumber);
	}

	private confirmPrompt(): void {
		const round = this.round();
		if (!round || round.phase !== 'review') return;
		const prompt = round.prompts[round.reviewIndex];
		if (!prompt) return;
		const rulings: CategoriesRuling[] = prompt.answers
			.filter(answer => answer.text.trim().length > 0)
			.map(answer => ({
				playerId: answer.playerId,
				verdict: this.verdicts.get(answer.playerId) ?? 'rejected',
			}));
		this.deps.commands.rulePrompt(round.roundNumber, round.reviewIndex, rulings);
	}

	// ── Rendering ─────────────────────────────────────────────────────────────

	update(gs: GameState): void {
		const state = gs.categories;
		const myId = this.deps.getMyPlayerId();
		if (!state || !myId) return;
		const focusedInside = this.element.contains(document.activeElement);
		const round = state.round;
		const judging = round.judgeId === myId;

		// A shown answer belongs to the round and phase it was asked in. Once either moves on it
		// is not an old answer, it is a wrong one — the letter is another letter now.
		if (this.echoContext !== null && this.echoContext !== `${round.roundNumber}:${round.phase}`) {
			this.clearEcho();
		}

		this.localizeStatic();
		this.renderScores(gs);
		setText(this.nowLine, categoriesNowPlayingText(gs, myId, this.deps.tSync) ?? '');
		setText(this.dutyLine, categoriesDutyText(gs, myId, this.deps.tSync) ?? '');
		setText(this.progressLine, categoriesProgressText(gs, this.deps.tSync) ?? '');
		this.renderDie(round.letter, round.roundNumber);

		// The sheet is the writers' surface; the judge never has one. Both are hidden during
		// review, when the answers themselves are the only thing on the table.
		const writingPhase = round.phase === 'preparing' || round.phase === 'writing';
		this.sheetSection.hidden = !(writingPhase && !judging);
		this.reviewSection.hidden = round.phase !== 'review';
		this.startButton.hidden = !(round.phase === 'preparing' && judging);
		// Finishing stays on offer once used, saying why it no longer does anything, rather than
		// vanishing from under the hand that just pressed it.
		const writer = writingPhase && !judging;
		this.finishButton.hidden = !(writer && round.phase === 'writing');
		this.availability(
			this.finishButton,
			categoriesCanWrite(round, myId),
			this.finishHint,
			this.t('categories_already_finished'),
		);

		if (!this.sheetSection.hidden) this.renderSheet(gs);
		if (!this.reviewSection.hidden) this.renderReview(gs, judging);

		this.renderTimer(round.startedAt ?? null, round.durationSeconds, round.phase === 'writing');

		// A timeout or a phase change can hide whatever currently owns focus. Keep keyboard and
		// screen-reader users on the family surface instead of dropping them on body.
		const focusedAfterUpdate = document.activeElement;
		if (focusedInside && (!(focusedAfterUpdate instanceof HTMLElement)
			|| !this.element.contains(focusedAfterUpdate)
			|| focusedAfterUpdate.closest('[hidden]'))) {
			this.focusHand();
		}
	}

	/**
	 * The die shows the round's letter. Re-stamping the round NUMBER (not the letter) restarts
	 * the roll, so two rounds that happen to draw the same letter still read as two rolls — and
	 * a repaint for any other reason never re-rolls a die that is already sitting there.
	 *
	 * Before the clock starts there is no letter to show, and the die is a die: it shows a
	 * question mark rather than a blank face, which reads as a die that failed to draw.
	 */
	private renderDie(letter: string, roundNumber: number): void {
		const face = this.required<HTMLElement>('.categories-die');
		this.required<HTMLElement>('.categories-die__letter').textContent = letter || '?';
		if (face.dataset.round === String(roundNumber)) return;
		face.dataset.round = String(roundNumber);
		// Restart the CSS animation: removing the class and forcing a reflow is the only way to
		// replay it on an element that never leaves the DOM.
		face.classList.remove('categories-die--rolling');
		void face.offsetWidth;
		face.classList.add('categories-die--rolling');
	}

	/**
	 * The sheet is built ONCE per round and then left alone: rebuilding it on every state update
	 * would destroy the field the writer is typing in, and with it their caret and their word.
	 */
	private renderSheet(gs: GameState): void {
		const round = gs.categories!.round;
		// The sheet is on screen during the preparing phase so the categories can be READ before
		// the clock runs, which is the whole point of that phase. Its heading cannot promise a
		// letter that has not been dealt, so until then it says what it is waiting for.
		setText(this.sheetHeading, round.letter
			? this.t('categories_sheet_title', { letter: round.letter })
			: this.t('categories_sheet_title_waiting'));
		if (this.sheetRound !== round.roundNumber) this.buildSheet(round);
		this.lockSheet(round.phase === 'writing' && !categoriesCanWrite(round, this.deps.getMyPlayerId() ?? ''));
	}

	/** What is written after "I have finished" is never sent, so the boxes stop taking it. */
	private lockSheet(locked: boolean): void {
		for (const input of Array.from(this.sheetList.querySelectorAll<HTMLInputElement>('.categories-sheet-input'))) {
			input.readOnly = locked;
			if (locked) input.setAttribute('aria-describedby', this.finishHint.id);
			else input.removeAttribute('aria-describedby');
		}
	}

	private buildSheet(round: CategoriesRoundState): void {
		this.sheetRound = round.roundNumber;
		this.lastBox = null;
		this.sheet.clear();
		this.sheetList.innerHTML = '';
		const myId = this.deps.getMyPlayerId();
		for (const prompt of round.prompts) {
			const mine = prompt.answers.find(answer => answer.playerId === myId);
			this.sheet.set(prompt.categoryId, mine?.text ?? '');

			const item = document.createElement('li');
			item.className = 'categories-sheet-item';
			const inputId = `categories-answer-${prompt.categoryId}`;
			const label = document.createElement('label');
			label.className = 'categories-sheet-label';
			label.htmlFor = inputId;
			label.textContent = prompt.name;
			const input = document.createElement('input');
			input.type = 'text';
			input.id = inputId;
			input.className = 'categories-sheet-input';
			input.dataset.categoryId = prompt.categoryId;
			input.value = mine?.text ?? '';
			input.autocomplete = 'off';
			input.spellcheck = false;
			input.setAttribute('autocorrect', 'off');
			input.setAttribute('enterkeyhint', 'next');
			input.maxLength = 60;
			item.append(label, input);
			this.sheetList.appendChild(item);
		}
	}

	/**
	 * One category at a time, with every answer to it. The judge's rows carry the three verdicts
	 * as toolbar buttons (Right enters, Left leaves), so a category is walked with Up/Down and
	 * ruled without ever leaving the list. Everyone else gets the same rows to read, with no
	 * actions on them: the answers under discussion are the table's, not a secret of the judge's.
	 */
	private renderReview(gs: GameState, judging: boolean): void {
		const round = gs.categories!.round;
		const prompt = round.prompts[round.reviewIndex];
		if (!prompt) return;

		setText(this.reviewHeading, this.t('categories_review_title'));
		setText(this.reviewCategory, this.t('categories_review_category', {
			category: prompt.name,
			position: round.reviewIndex + 1,
			count: round.prompts.length,
			letter: round.letter,
		}));
		this.confirmButton.hidden = !judging;
		setText(this.confirmButton, this.t('categories_confirm_button'));
		this.renderLastRuling(gs, round);

		// The answers themselves are part of the key. They are frozen when the review opens, but
		// a surface that keyed on the category alone would keep the verdicts it worked out from
		// the rivals' answers while they were still hidden — which is every one of them blank.
		const key = [
			round.roundNumber,
			round.reviewIndex,
			prompt.answers.map(entry => `${entry.playerId}=${entry.text}`).join('|'),
		].join(':');
		if (this.verdictsForPrompt !== key) {
			// The judge opens the category pre-filled with the hints, so agreeing with all of
			// them is one confirmation and disagreeing with one is one button. Nobody ELSE is
			// given a verdict to read: a suggestion is not a ruling, and telling a writer their
			// answer is "invalid" before the judge has said so is simply wrong.
			this.verdicts = judging ? categoriesSuggestedVerdicts(prompt) : new Map();
			this.verdictsForPrompt = key;
		}
		if (this.reviewKey === key) {
			this.refreshVerdictButtons(gs, prompt, round.letter);
			return;
		}
		this.reviewKey = key;

		// Whoever is reading the answers stays on those of the same player in the next category.
		const readingId = document.activeElement?.closest<HTMLElement>('.categories-answer')?.dataset.playerId;
		this.reviewList.innerHTML = '';
		for (const answer of prompt.answers) {
			const item = document.createElement('li');
			item.className = 'categories-answer';
			item.dataset.playerId = answer.playerId;
			const judged = judging && answer.text.trim().length > 0;
			// VoiceOver does not read the name of a list item that has buttons inside, so on a touch
			// screen the answer is itself the one button, as a card of the hand is.
			let face: HTMLElement = item;
			if (this.touch) {
				face = document.createElement('div');
				face.className = 'categories-answer__main';
				if (judged) this.opensVerdicts(face);
				item.appendChild(face);
			}
			face.tabIndex = -1;

			const text = document.createElement('span');
			text.className = 'categories-answer__text';
			text.textContent = categoriesAnswerLabel(gs, answer, round.letter, this.deps.tSync);
			face.appendChild(text);

			// A blank answer has nothing to rule on, so it carries no actions: the judge walks
			// past it instead of being asked a question with one possible answer.
			if (judged) {
				const actions = document.createElement('span');
				actions.className = 'categories-answer__actions';
				if (this.touch) actions.setAttribute('aria-hidden', 'true');
				for (const verdict of CATEGORIES_VERDICTS) {
					const button = document.createElement('button');
					button.type = 'button';
					button.className = 'btn btn--small categories-verdict';
					button.dataset.verdict = verdict;
					button.tabIndex = -1;
					button.textContent = categoriesVerdictLabel(verdict, this.deps.tSync);
					button.addEventListener('click', () => {
						this.verdicts.set(answer.playerId, verdict);
						if (this.touch) face.focus(); // never left on a button hidden from the screen reader
						this.refreshVerdictButtons(gs, prompt, round.letter);
						// Spoken only. The judge can SEE which verdict is in force — the buttons
						// carry it — and what a category finally decided has its own panel. The
						// echo answers questions this player asked, not actions they just took.
						this.deps.announce(this.t('categories_verdict_set', {
							player: categoriesPlayerName(gs, answer.playerId),
							verdict: categoriesVerdictLabel(verdict, this.deps.tSync),
						}));
					});
					actions.appendChild(button);
				}
				item.appendChild(actions);
			}
			this.reviewList.appendChild(item);
		}
		this.refreshVerdictButtons(gs, prompt, round.letter);
		const items = this.reviewNav.getItems();
		this.reviewNav.setRovingItem(items, Math.max(0,
			items.findIndex(item => item.closest<HTMLElement>('.categories-answer')!.dataset.playerId === readingId)));
		this.reviewNav.syncRotor();
	}

	/** Not a native button: its painted verdicts are beside it, and it takes its keys from here. */
	private opensVerdicts(face: HTMLElement): void {
		face.setAttribute('role', 'button');
		face.setAttribute('aria-haspopup', 'menu');
		const open = () => {
			const items = this.reviewNav.getItems();
			this.reviewNav.setRovingItem(items, items.indexOf(face));
			this.reviewNav.openContextMenu(face);
		};
		face.addEventListener('click', open);
		face.addEventListener('keydown', event => {
			if ((event.key !== 'Enter' && event.key !== ' ') || event.repeat) return;
			event.preventDefault();
			event.stopPropagation();
			open();
		});
	}

	/**
	 * The category the judge has just closed, laid out answer by answer with the verdict each
	 * one got. The review moves on the instant it is confirmed, so without this a player who is
	 * watching the screen sees the next category appear and never learns what happened to the
	 * last one.
	 */
	private renderLastRuling(gs: GameState, round: CategoriesRoundState): void {
		const previous = round.prompts[round.reviewIndex - 1];
		this.lastRuling.hidden = !previous;
		this.lastRuling.innerHTML = '';
		if (!previous) return;

		const heading = document.createElement('p');
		heading.className = 'categories-last-ruling__title';
		heading.textContent = this.t('categories_last_ruling', { category: previous.name });
		this.lastRuling.appendChild(heading);

		const list = document.createElement('ul');
		list.className = 'categories-last-ruling__list';
		for (const answer of previous.answers) {
			const item = document.createElement('li');
			item.className = `categories-last-ruling__item categories-last-ruling__item--${answer.verdict}`;
			item.textContent = this.t('categories_last_ruling_line', {
				player: categoriesPlayerName(gs, answer.playerId),
				answer: answer.text.trim() || this.t('categories_last_ruling_blank'),
				verdict: categoriesVerdictLabel(answer.verdict, this.deps.tSync),
			});
			list.appendChild(item);
		}
		this.lastRuling.appendChild(list);
	}

	/** Each row says its own verdict, and each verdict button says whether it is the one in
	 *  force. Colour alone never carries that: pressed state is the announcement. */
	private refreshVerdictButtons(gs: GameState, prompt: CategoriesPromptState, letter: string): void {
		for (const item of Array.from(this.reviewList.querySelectorAll<HTMLElement>('.categories-answer'))) {
			const playerId = item.dataset.playerId ?? '';
			const answer = prompt.answers.find(entry => entry.playerId === playerId);
			if (!answer) continue;
			const verdict = this.verdicts.get(playerId);
			const line = categoriesAnswerLabel(gs, answer, letter, this.deps.tSync);
			// On a touch screen a row with no verdict to give is plain text, and that is its name.
			const named = this.touch ? item.querySelector<HTMLElement>('.categories-answer__main[role="button"]') : item;
			named?.setAttribute('aria-label', answer.text.trim() && verdict
				? `${line} ${this.t('categories_verdict_in_force', { verdict: categoriesVerdictLabel(verdict, this.deps.tSync) })}`
				: line);
			for (const button of Array.from(item.querySelectorAll<HTMLButtonElement>('.categories-verdict'))) {
				button.setAttribute('aria-pressed', String(button.dataset.verdict === verdict));
			}
		}
	}

	private renderScores(gs: GameState): void {
		const ranked = (gs.categories?.players ?? []).slice().sort((a, b) => b.score - a.score);
		reconcileChildren(this.scoreList, {
			items: ranked,
			key: player => player.playerId,
			keyOf: item => (item as HTMLElement).dataset.scorePlayer,
			create: player => {
				const item = document.createElement('li');
				item.className = 'categories-score';
				item.dataset.scorePlayer = player.playerId;
				setText(item, this.scoreLine(gs, player));
				return item;
			},
			update: (item, player) => setText(item, this.scoreLine(gs, player)),
		});
	}

	private scoreLine(gs: GameState, player: { playerId: string; score: number }): string {
		return this.t('categories_score_line', {
			player: categoriesPlayerName(gs, player.playerId),
			score: player.score,
		});
	}

	// ── Clock ─────────────────────────────────────────────────────────────────

	handleTimerTick(secondsRemaining: number): void {
		if (this.round()?.phase !== 'writing') {
			this.syncTimerSound(0, false);
			return;
		}
		// startLoop is idempotent, so every authoritative tick safely retries a start that may
		// have raced the package sound download without ever stacking another clock.
		this.syncTimerSound(secondsRemaining, true);
		if (secondsRemaining === 10 && this.lastTick !== 10) {
			this.deps.sounds.playEvent('categories.warning');
		}
		this.lastTick = secondsRemaining;
		this.updateTimer(secondsRemaining);
		// The clock is nearly out: stop batching, so the last word typed is the last word saved.
		if (secondsRemaining <= URGENT_SAVE_SECONDS && this.saveHandle !== null) this.saveNow();
	}

	private renderTimer(startedAt: string | null, duration: number, active: boolean): void {
		this.timerPanel.hidden = !active;
		this.timerProgress.max = duration;
		if (!active) {
			this.syncTimerSound(0, false);
			this.timerStartedAt = null;
			this.lastTick = -1;
			return;
		}
		if (startedAt !== this.timerStartedAt) {
			this.timerStartedAt = startedAt;
			this.lastTick = -1;
			const deadline = startedAt ? Date.parse(startedAt) + duration * 1000 : Date.now() + duration * 1000;
			this.secondsRemaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
		}
		const seconds = startedAt ? this.secondsRemaining : duration;
		this.updateTimer(seconds);
		this.syncTimerSound(seconds, true);
	}

	private syncTimerSound(secondsRemaining: number, active: boolean): void {
		if (active && secondsRemaining > 0) {
			this.deps.sounds.startLoop(TIMER_SOUND_EVENT);
			return;
		}
		this.deps.sounds.stopLoop(TIMER_SOUND_EVENT);
	}

	private updateTimer(seconds: number): void {
		this.secondsRemaining = Math.max(0, seconds);
		this.timerValue.textContent = this.t('categories_timer_value', { seconds: this.secondsRemaining });
		this.timerProgress.value = this.secondsRemaining;
		this.timerPanel.dataset.urgent = String(this.secondsRemaining <= 10);
	}

	// ── Family chassis ────────────────────────────────────────────────────────

	/** T answers with the round headline and this player's own job, which is exactly what the
	 *  round card shows — hearing it and reading it can never diverge. */
	announceTurn(): boolean {
		const gs = this.deps.getGameState();
		const myId = this.deps.getMyPlayerId();
		if (!gs || !myId) return false;
		const now = categoriesNowPlayingText(gs, myId, this.deps.tSync);
		if (!now) return false;
		const duty = categoriesDutyText(gs, myId, this.deps.tSync);
		this.deps.announce(duty ? `${now} ${duty}` : now);
		return true;
	}

	/** Home is wherever this player's job is: the sheet while writing, the answers while ruling. */
	focusHand(): void {
		if (visible(this.reviewSection) && this.reviewNav.focusItem()) return;
		const input = this.lastBox ?? this.sheetList.querySelector<HTMLInputElement>('.categories-sheet-input');
		if (visible(this.sheetSection) && input) {
			input.focus();
			return;
		}
		const action = [this.startButton, this.finishButton, this.confirmButton].find(visible);
		(action ?? this.shell).focus();
	}

	helpShortcuts(): HelpShortcut[] {
		return [
			...CARD_STATUS_SHORTCUTS,
			{ keys: 'enter', descKey: 'game.help_cmd_categories_next_field' },
			{ keys: 'escape', descKey: 'game.help_cmd_categories_home' },
			{ keys: 'l', descKey: 'game.help_cmd_categories_letter' },
			{ keys: 'r', descKey: 'game.help_cmd_categories_timer' },
			{ keys: 'up/down', descKey: 'game.help_cmd_categories_answers' },
			{ keys: 'right/left', descKey: 'game.help_cmd_categories_verdicts' },
		];
	}

	rulesSummary(): string[] {
		return buildCategoriesRulesLines(this.deps.getGameState()?.categoriesRules, this.deps.tSync);
	}

	// ── Helpers ───────────────────────────────────────────────────────────────

	private round() {
		return this.deps.getGameState()?.categories?.round ?? null;
	}

	private localizeStatic(): void {
		setText(this.required('.categories-title'), this.t('categories_title'));
		setText(this.required('.categories-subtitle'), this.t('categories_subtitle'));
		setText(this.required('#categories-score-title'), this.t('categories_scores_title'));
		setText(this.required('#categories-now-title'), this.t('categories_now_title'));
		setText(this.startButton, this.t('categories_start_button'));
		setText(this.finishButton, this.t('categories_finish_button'));
	}

	private availability(button: HTMLButtonElement, available: boolean, hint: HTMLElement, reason: string): void {
		if (button.hidden) {
			hint.hidden = true;
			hint.textContent = '';
			button.removeAttribute('aria-describedby');
			return;
		}
		button.setAttribute('aria-disabled', String(!available));
		hint.hidden = available;
		setText(hint, available ? '' : reason);
		if (available) button.removeAttribute('aria-describedby');
		else button.setAttribute('aria-describedby', hint.id);
	}

	private t(key: string, vars?: Record<string, unknown>): string {
		return this.deps.tSync(`game.${key}`, vars);
	}

	private required<T extends HTMLElement>(selector: string): T {
		const found = this.shell?.querySelector<T>(selector) ?? this.element.querySelector<T>(selector);
		if (!found) throw new Error(`CategoriesBoard missing ${selector}`);
		return found;
	}
}
