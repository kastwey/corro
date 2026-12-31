import test from 'node:test';
import assert from 'node:assert/strict';
import { CategoriesBoard } from '../src/categoriesBoard.js';
import type {
	CategoriesAnswerState, CategoriesEntry, CategoriesRoundPhase, CategoriesRuling, GameState,
} from '../src/models.js';
import { installFakeI18next, setupDom } from './helpers/dom.js';

setupDom();
installFakeI18next('en');
document.documentElement.lang = 'en';

const translate = (key: string, vars?: Record<string, unknown>) =>
	(globalThis as any).window.i18next.t(key, vars);

function player(id: string, name: string) {
	return { id, name, token: id, position: 0, money: 0, properties: [], releasePasses: 0 };
}

function answer(playerId: string, text: string, extra: Partial<CategoriesAnswerState> = {}): CategoriesAnswerState {
	return { playerId, text, verdict: 'pending', duplicateGroup: -1, matchesLetter: true, ...extra };
}

function gameState(phase: CategoriesRoundPhase = 'preparing'): GameState {
	return {
		gameType: 'categories',
		players: [player('p0', 'Ada'), player('p1', 'Berto'), player('p2', 'Cora')],
		bank: { money: 0 },
		currentTurn: 'p0',
		ownership: [],
		squares: [],
		categoriesRules: { roundSeconds: 120, categoriesPerRound: 2, pointsPerAnswer: 1, cycles: 1 },
		categories: {
			players: [
				{ playerId: 'p0', score: 0, roundsJudged: 0 },
				{ playerId: 'p1', score: 2, roundsJudged: 0 },
				{ playerId: 'p2', score: 1, roundsJudged: 0 },
			],
			cycle: 1,
			categoryCursor: 2,
			letterCursor: 1,
			round: {
				roundNumber: 1,
				judgeId: 'p0',
				// Exactly what the server projects: while the round is being prepared there IS no
				// letter on the wire, so a fixture that carried one would test a state no client
				// ever receives.
				letter: phase === 'preparing' ? '' : 'R',
				phase,
				startedAt: phase === 'writing' ? new Date().toISOString() : null,
				durationSeconds: 120,
				finishedWriterIds: [],
				reviewIndex: 0,
				prompts: [
					{
						categoryId: 'animal',
						name: 'An animal',
						answers: [answer('p1', ''), answer('p2', '')],
					},
					{
						categoryId: 'city',
						name: 'A city',
						answers: [answer('p1', ''), answer('p2', '')],
					},
				],
			},
		},
	} as unknown as GameState;
}

interface Harness {
	board: CategoriesBoard;
	element: HTMLElement;
	state: GameState;
	writes: { round: number; entries: CategoriesEntry[] }[];
	rulings: { round: number; promptIndex: number; rulings: CategoriesRuling[] }[];
	started: number[];
	finished: number[];
	announced: string[];
	loops: string[];
	/** What "More game actions" was opened from. */
	opened: HTMLElement[];
	runTimers: () => void;
	render: () => void;
}

function harness(myId: string, phase: CategoriesRoundPhase = 'preparing'): Harness {
	const element = document.createElement('div');
	element.id = 'board';
	document.body.innerHTML = '';
	document.body.appendChild(element);

	const state = gameState(phase);
	const writes: Harness['writes'] = [];
	const rulings: Harness['rulings'] = [];
	const started: number[] = [];
	const finished: number[] = [];
	const announced: string[] = [];
	const loops: string[] = [];
	const opened: HTMLElement[] = [];
	let pending: (() => void)[] = [];

	const board = new CategoriesBoard(element, {
		getGameState: () => state,
		getMyPlayerId: () => myId,
		announce: text => { announced.push(text); },
		openGameActions: opener => { opened.push(opener); },
		tSync: translate,
		sounds: {
			playEvent: key => { loops.push(`play:${key}`); },
			startLoop: key => { loops.push(`start:${key}`); },
			stopLoop: key => { loops.push(`stop:${key}`); return true; },
		},
		commands: {
			startRound: round => { started.push(round); },
			write: (round, entries) => { writes.push({ round, entries }); },
			finishWriting: round => { finished.push(round); },
			rulePrompt: (round, promptIndex, entries) => {
				rulings.push({ round, promptIndex, rulings: entries });
			},
		},
		setTimer: handler => { pending.push(handler); return pending.length; },
		clearTimer: () => { pending = []; },
	});
	const render = () => board.update(state);
	render();
	return {
		board, element, state, writes, rulings, started, finished, announced, loops, opened,
		runTimers: () => { const due = pending; pending = []; due.forEach(fn => fn()); },
		render,
	};
}

const inputs = (h: Harness) =>
	Array.from(h.element.querySelectorAll<HTMLInputElement>('.categories-sheet-input'));
const rows = (h: Harness) =>
	Array.from(h.element.querySelectorAll<HTMLElement>('.categories-answer'));
const visible = (selector: string, h: Harness) => {
	const found = h.element.querySelector<HTMLElement>(selector);
	return !!found && !found.hidden;
};

function type(input: HTMLInputElement, value: string): void {
	input.value = value;
	input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

test('the sheet is one labelled text box per category, and the judge is given none', () => {
	const writer = harness('p1');
	const judge = harness('p0');

	assert.equal(inputs(writer).length, 2);
	for (const input of inputs(writer)) {
		const label = writer.element.querySelector<HTMLLabelElement>(`label[for="${input.id}"]`);
		assert.ok(label && label.textContent, 'every field is named by a real label');
	}
	assert.equal(visible('.categories-sheet', judge), false);
	assert.equal(visible('.categories-start', judge), true, 'the judge starts the clock');
	assert.equal(visible('.categories-start', writer), false);
});

test('the letter die shows the round letter and re-rolls only when a new round deals one', () => {
	const h = harness('p1', 'writing');
	const die = h.element.querySelector<HTMLElement>('.categories-die')!;

	assert.equal(die.getAttribute('aria-hidden'), 'true', 'the die is decoration, never the only copy');
	assert.equal(h.element.querySelector('.categories-die__letter')!.textContent, 'R');
	assert.equal(die.classList.contains('categories-die--rolling'), true);

	// A repaint for any other reason must not re-roll a die that is already sitting there.
	die.classList.remove('categories-die--rolling');
	h.render();
	assert.equal(die.classList.contains('categories-die--rolling'), false);

	h.state.categories!.round = {
		...h.state.categories!.round,
		roundNumber: 2,
		letter: 'M',
	};
	h.render();
	assert.equal(h.element.querySelector('.categories-die__letter')!.textContent, 'M');
	assert.equal(die.classList.contains('categories-die--rolling'), true);
});

test('the whole sheet is ONE named group, named by the heading it sits under', () => {
	const h = harness('p1', 'writing');

	const group = h.element.querySelector<HTMLElement>('.categories-sheet-group')!;
	const heading = h.element.querySelector<HTMLElement>('#categories-sheet-title')!;

	assert.equal(group.getAttribute('role'), 'group');
	// Borrowed, not paraphrased: a second sentence saying the same thing in slightly other
	// words is read out immediately after this one, and one of them has to go.
	assert.equal(group.getAttribute('aria-labelledby'), 'categories-sheet-title');
	assert.equal(group.getAttribute('aria-label'), null);
	assert.match(heading.textContent!, /\bR\b/, 'and the name still carries the round letter');
	// One group for twelve related fields, not twelve groups of one. Scoped to the sheet: what
	// the rest of the page does with groups is not this test's business.
	assert.equal(h.element.querySelectorAll('.categories-sheet [role="group"]').length, 1);
	// It WRAPS the list: role="group" on the <ol> itself would orphan every <li> inside it.
	assert.ok(group.querySelector('ol.categories-sheet-list'), 'the list keeps its own semantics');
	assert.equal(inputs(h).length, 2, 'and the fields still live inside it');
});

test('L says the letter and R the clock, and neither steals a keystroke from an answer', () => {
	const h = harness('p1', 'writing');
	h.board.handleTimerTick(42);
	const [first] = inputs(h);

	const press = (target: EventTarget, key: string) => {
		const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
		target.dispatchEvent(event);
		return event;
	};

	// Bare letters, from anywhere that is not a text box.
	press(h.element, 'l');
	assert.match(h.announced.at(-1)!, /\bR\b/);
	press(h.element, 'r');
	assert.match(h.announced.at(-1)!, /42/);

	// Inside a field they type instead of acting. Reaching them from there is the command
	// prefix's job (Ctrl+Shift+Space, then the letter), which replays the keystroke on the
	// surface — the very case covered above — so this handler needs no form of its own.
	h.announced.length = 0;
	first.focus();
	for (const key of ['l', 'r']) {
		assert.equal(press(first, key).defaultPrevented, false, key);
	}
	assert.deepEqual(h.announced, []);
});

const ask = (h: Harness, key: string) =>
	h.element.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

test('a personal answer is also shown, quietly, and never twice to a screen reader', () => {
	const h = harness('p1', 'writing');
	const echo = h.element.querySelector<HTMLElement>('.categories-echo')!;

	assert.equal(echo.hidden, true, 'nothing to echo before anything is asked');

	ask(h, 'l');

	assert.equal(echo.hidden, false);
	assert.equal(echo.textContent, h.announced.at(-1));
	// The live region already said it; showing it must not make it speak again.
	assert.equal(echo.getAttribute('aria-hidden'), 'true');

	ask(h, 'r');
	assert.equal(echo.textContent, h.announced.at(-1), 'it replaces itself instead of stacking');
});

test('a shown answer expires on its own, and speaks no second time when it goes', () => {
	const h = harness('p1', 'writing');
	const echo = h.element.querySelector<HTMLElement>('.categories-echo')!;
	ask(h, 'r');
	const spoken = h.announced.length;

	h.runTimers();

	// "23 seconds remaining" was true when it was asked and false a second later; left on
	// screen it would be read as the current state.
	assert.equal(echo.hidden, true);
	assert.equal(echo.textContent, '');
	assert.equal(h.announced.length, spoken, 'the visible half is visual only, coming AND going');
});

test('a new round takes the previous round\'s answer off the screen', () => {
	const h = harness('p1', 'writing');
	const echo = h.element.querySelector<HTMLElement>('.categories-echo')!;
	ask(h, 'l');
	assert.equal(echo.hidden, false);

	// The letter of round 1 is not an old answer once round 2 has its own: it is a wrong one.
	(h.state as any).categories.round.roundNumber += 1;
	(h.state as any).categories.round.letter = 'M';
	h.render();

	assert.equal(echo.hidden, true);
	assert.equal(echo.textContent, '');
});

test('a phase change clears it too', () => {
	const h = harness('p1', 'writing');
	const echo = h.element.querySelector<HTMLElement>('.categories-echo')!;
	ask(h, 'l');

	(h.state as any).categories.round.phase = 'review';
	h.render();

	assert.equal(echo.hidden, true, 'the duty it answered is over');
});

test('an answer with nothing in it draws nothing at all', () => {
	const h = harness('p1', 'writing');
	const echo = h.element.querySelector<HTMLElement>('.categories-echo')!;
	const finish = h.element.querySelector<HTMLElement>('.categories-finish')!;
	finish.setAttribute('aria-disabled', 'true');
	h.element.querySelector<HTMLElement>('#categories-finish-hint')!.textContent = '';

	finish.click();

	// An empty bordered box reads as a rendering bug to the player it was drawn for.
	assert.equal(echo.hidden, true);
});

test('the surface declares both queries to the shortcuts help', () => {
	const h = harness('p1');

	const shortcuts = h.board.helpShortcuts();

	assert.ok(shortcuts.find(s => s.keys === 'l'), 'the round letter');
	assert.ok(shortcuts.find(s => s.keys === 'r'), 'the clock');
});

test('the round heading names the letter every answer has to start with', () => {
	const writer = harness('p1', 'writing');

	const heading = writer.element.querySelector('#categories-sheet-title')!.textContent!;

	assert.match(heading, /\bR\b/);
});

test('while the clock is stopped the surface has no letter to give away', () => {
	// The categories are on screen to be read — that is what the preparing phase is for — but a
	// writer who knew the letter early would have all the time in the world to think of answers,
	// and the clock would stop measuring anything.
	const h = harness('p1');

	assert.equal(h.element.querySelector('.categories-die__letter')!.textContent, '?');
	const heading = h.element.querySelector('#categories-sheet-title')!.textContent!;
	assert.doesNotMatch(heading, /\bR\b/, 'the heading promises no letter it has not been dealt');
	assert.equal(inputs(h).length, 2, 'the categories themselves are still there to read');

	ask(h, 'l');

	// It answers the question that was asked instead of saying "the letter is" and stopping.
	assert.match(h.announced.at(-1)!, /clock/i);
	assert.doesNotMatch(h.announced.at(-1)!, /\bR\b/);
});

test('typing saves the WHOLE sheet once, after the pause, and never a command per keystroke', () => {
	const h = harness('p1', 'writing');
	const [first] = inputs(h);

	type(first, 'r');
	type(first, 'ra');
	type(first, 'rabbit');
	assert.deepEqual(h.writes, [], 'nothing is sent while the writer is still typing');

	h.runTimers();

	assert.equal(h.writes.length, 1);
	assert.equal(h.writes[0].round, 1);
	assert.deepEqual(h.writes[0].entries, [
		{ categoryId: 'animal', text: 'rabbit' },
		{ categoryId: 'city', text: '' },
	]);
});

test('leaving a field saves it immediately: a decision never waits out the debounce', () => {
	const h = harness('p1', 'writing');

	type(inputs(h)[0], 'rabbit');
	h.element.querySelector('.categories-sheet-list')!
		.dispatchEvent(new window.Event('focusout', { bubbles: true }));

	assert.equal(h.writes.length, 1);
	assert.equal(h.writes[0].entries[0].text, 'rabbit');
});

test('with the clock nearly out every change saves at once, so the last word is not lost', () => {
	const h = harness('p1', 'writing');
	h.board.handleTimerTick(3);

	type(inputs(h)[0], 'rabbit');

	assert.equal(h.writes.length, 1, 'no debounce is left to outlive the deadline');
});

test('Enter walks the sheet and stops on "I have finished" without pressing it', () => {
	const h = harness('p1', 'writing');
	const [first, second] = inputs(h);
	first.focus();

	first.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	assert.equal(document.activeElement, second);

	second.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	const finish = h.element.querySelector<HTMLButtonElement>('.categories-finish')!;
	assert.equal(document.activeElement, finish);
	assert.deepEqual(h.finished, [], 'ending the round early is never an accident of Enter');

	finish.click();
	assert.deepEqual(h.finished, [1]);
});

test('the letters the board uses as commands are typed, not swallowed, inside the sheet', () => {
	const h = harness('p1', 'writing');
	const [first] = inputs(h);
	first.focus();

	for (const key of ['r', 's', 'S']) {
		const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
		first.dispatchEvent(event);
		assert.equal(event.defaultPrevented, false, key);
	}
	assert.deepEqual(h.announced, []);
});

test('R says the time remaining from outside a text field, and says so when nothing is running', () => {
	const h = harness('p1', 'writing');
	h.board.handleTimerTick(42);

	h.element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
	assert.match(h.announced.at(-1)!, /42/);

	const idle = harness('p1', 'preparing');
	idle.element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
	assert.match(idle.announced.at(-1)!, /not running/i);
});

test('the clock is entirely aria-hidden, and its loop follows the phase', () => {
	const h = harness('p1', 'writing');

	const timer = h.element.querySelector<HTMLElement>('.categories-timer')!;
	assert.equal(timer.getAttribute('aria-hidden'), 'true');
	assert.equal(timer.hidden, false);
	assert.ok(h.loops.some(entry => entry === 'start:categories.tick'));

	h.state.categories!.round.phase = 'review';
	h.render();
	assert.equal(h.element.querySelector<HTMLElement>('.categories-timer')!.hidden, true);
	assert.equal(h.loops.at(-1), 'stop:categories.tick');
});

test('a finished writer keeps the control, with a spoken reason instead of a vanished button', () => {
	const h = harness('p1', 'writing');
	h.state.categories!.round.finishedWriterIds = ['p1'];
	h.render();

	const finish = h.element.querySelector<HTMLButtonElement>('.categories-finish')!;
	assert.equal(finish.hidden, false);
	assert.equal(finish.hasAttribute('disabled'), false, 'the disabled attribute is never used');
	assert.equal(finish.getAttribute('aria-disabled'), 'true');
	const hint = h.element.querySelector<HTMLElement>(`#${finish.getAttribute('aria-describedby')}`)!;
	assert.equal(hint.hidden, false);

	finish.click();
	assert.deepEqual(h.finished, [], 'the control explains itself instead of acting');
	assert.equal(h.announced.at(-1), hint.textContent);
});

// ── Review ────────────────────────────────────────────────────────────────────

function reviewHarness(myId: string): Harness {
	const h = harness(myId, 'review');
	const prompt = h.state.categories!.round.prompts[0];
	prompt.answers = [
		answer('p1', 'rabbit'),
		answer('p2', 'cat', { matchesLetter: false }),
	];
	h.render();
	return h;
}

test('every answer is one focus stop whose label reads the whole line and its verdict', () => {
	const h = reviewHarness('p0');

	const [first, second] = rows(h);
	assert.equal(first.tabIndex, 0, 'the list is a single tab stop');
	assert.equal(second.tabIndex, -1);
	assert.match(first.getAttribute('aria-label')!, /Berto wrote rabbit\./);
	assert.match(first.getAttribute('aria-label')!, /Valid/);
	assert.match(second.getAttribute('aria-label')!, /does not start with R/i);
	assert.match(second.getAttribute('aria-label')!, /Invalid/);
});

test('the judge opens each category pre-filled with the hints, and can overrule any of them', () => {
	const h = reviewHarness('p0');
	const [first, second] = rows(h);

	const pressed = (row: HTMLElement) => Array.from(row.querySelectorAll<HTMLButtonElement>('.categories-verdict'))
		.filter(button => button.getAttribute('aria-pressed') === 'true')
		.map(button => button.dataset.verdict);
	assert.deepEqual(pressed(first), ['accepted']);
	assert.deepEqual(pressed(second), ['rejected'], 'the wrong initial opens rejected');

	second.querySelector<HTMLButtonElement>('.categories-verdict[data-verdict="accepted"]')!.click();
	assert.deepEqual(pressed(second), ['accepted'], 'the judge has the last word, not the hint');
	assert.match(h.announced.at(-1)!, /Cora/);

	h.element.querySelector<HTMLButtonElement>('.categories-confirm')!.click();
	assert.equal(h.rulings.length, 1);
	assert.deepEqual(h.rulings[0].rulings, [
		{ playerId: 'p1', verdict: 'accepted' },
		{ playerId: 'p2', verdict: 'accepted' },
	]);
});

test('a writer reads the same answers under review but is given no verdict to press', () => {
	const h = reviewHarness('p1');

	assert.equal(rows(h).length, 2);
	assert.equal(h.element.querySelectorAll('.categories-verdict').length, 0);
	assert.equal(visible('.categories-confirm', h), false);
	assert.equal(visible('.categories-sheet', h), false);
	// A hint is not a ruling: nobody but the judge is told a verdict the judge has not made.
	for (const row of rows(h)) {
		assert.doesNotMatch(row.getAttribute('aria-label')!, /Currently marked/i);
	}
});

test('the category just ruled stays on screen, visual-only, with each verdict in words', () => {
	const h = harness('p0', 'review');
	const round = h.state.categories!.round;
	round.prompts[0].answers = [
		{ ...answer('p1', 'rabbit'), verdict: 'accepted' },
		{ ...answer('p2', 'rat'), verdict: 'duplicate' },
	];
	round.prompts[1].answers = [answer('p1', 'Rome'), answer('p2', 'Reus')];
	round.reviewIndex = 1;
	h.render();

	const strip = h.element.querySelector<HTMLElement>('.categories-last-ruling')!;
	assert.equal(strip.hidden, false);
	// It never speaks: the ruling is already announced to the table and to each writer.
	assert.equal(strip.getAttribute('aria-hidden'), 'true');
	assert.match(strip.textContent!, /An animal/);
	assert.match(strip.textContent!, /Berto wrote rabbit: Valid\./);
	assert.match(strip.textContent!, /Cora wrote rat: Repeated\./);

	// Nothing has been ruled yet in a fresh review, so there is nothing to show.
	const fresh = harness('p0', 'review');
	assert.equal(fresh.element.querySelector<HTMLElement>('.categories-last-ruling')!.hidden, true);
});

test('a blank answer carries no verdict buttons and never reaches the ruling', () => {
	const h = harness('p0', 'review');
	h.state.categories!.round.prompts[0].answers = [answer('p1', 'rabbit'), answer('p2', '  ')];
	h.render();

	const [, blank] = rows(h);
	assert.equal(blank.querySelectorAll('.categories-verdict').length, 0);
	assert.match(blank.getAttribute('aria-label')!, /nothing/i);

	h.element.querySelector<HTMLButtonElement>('.categories-confirm')!.click();
	assert.deepEqual(h.rulings[0].rulings, [{ playerId: 'p1', verdict: 'accepted' }]);
});

test('moving to the next category rebuilds the rows and re-arms the suggestions', () => {
	const h = reviewHarness('p0');
	h.element.querySelector<HTMLButtonElement>('.categories-confirm')!.click();

	h.state.categories!.round.reviewIndex = 1;
	h.state.categories!.round.prompts[1].answers = [answer('p1', 'Rome'), answer('p2', 'Reus')];
	h.render();

	assert.match(h.element.querySelector('.categories-review__category')!.textContent!, /A city/);
	assert.equal(rows(h).length, 2);
	assert.equal(
		rows(h)[0].querySelector<HTMLButtonElement>('.categories-verdict[aria-pressed="true"]')!.dataset.verdict,
		'accepted');
});

test('focus never falls off the surface when a phase change hides what was focused', () => {
	const h = harness('p1', 'writing');
	inputs(h)[0].focus();

	h.state.categories!.round.phase = 'review';
	h.state.categories!.round.prompts[0].answers = [answer('p1', 'rabbit'), answer('p2', 'rat')];
	h.render();

	assert.ok(h.element.contains(document.activeElement), 'focus stayed inside the family surface');
	assert.ok(document.activeElement?.classList.contains('categories-answer'));
});

test('T answers with the round headline and this player\'s own job', () => {
	const h = harness('p1', 'writing');

	assert.equal(h.board.announceTurn(), true);
	assert.match(h.announced.at(-1)!, /Round 1/);
	assert.match(h.announced.at(-1)!, /Write one answer/i);
});

test('More game actions: the letter, the clock and the scores, as the keys say them', () => {
	const { board, element, announced } = harness('p1', 'writing');
	const items = board.gameMenuItems();
	for (const [actionKey, key, shiftKey] of [['letter', 'l', false], ['timer', 'r', false], ['statusMine', 's', false], ['statusRivals', 'S', true]] as const) {
		announced.length = 0;
		element.dispatchEvent(new (globalThis as any).window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
		items.find(i => i.actionKey === actionKey)!.onSelect!();
		assert.equal(announced.length, 2, actionKey);
		assert.equal(announced[0], announced[1], `${actionKey} says what the key says`);
	}
	items.find(i => i.actionKey === 'focusMyTask')!.onSelect!();
	assert.ok(element.contains(document.activeElement));
});

// ── Phone, and the place of whoever is reading or writing ─────────────────────

function onTouch(run: () => void): void {
	const real = window.matchMedia;
	window.matchMedia = ((media: string) => ({ media, matches: media === '(pointer: coarse)' })) as typeof window.matchMedia;
	try { run(); } finally { window.matchMedia = real; }
}

const nextCategory = (h: Harness) => {
	h.state.categories!.round.reviewIndex = 1;
	h.state.categories!.round.prompts[1].answers = [answer('p1', 'Rome'), answer('p2', 'Reus')];
	h.render();
};

test('on a touch screen each answer to rule on is one button, and it opens its verdicts', () => onTouch(() => {
	const h = reviewHarness('p0');
	const faces = Array.from(h.element.querySelectorAll<HTMLElement>('.categories-review-list [role="button"]'));
	assert.equal(faces.length, 2);
	assert.match(faces[0].getAttribute('aria-label')!, /Berto wrote rabbit\. Currently marked Valid/);
	assert.equal(rows(h)[0].hasAttribute('aria-label'), false);
	for (const button of Array.from(h.element.querySelectorAll('.categories-verdict'))) {
		assert.ok(button.closest('[aria-hidden="true"]'), 'the painted verdicts are not read');
	}

	faces[1].click();
	const menu = h.element.querySelector<HTMLElement>('[role="menu"]')!;
	const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
	assert.deepEqual(items.map(item => item.textContent), ['Valid', 'Invalid', 'Repeated', 'More game actions', 'Close menu']);
	assert.equal(items[1].getAttribute('aria-checked'), 'true');
	items[0].click();
	assert.match(faces[1].getAttribute('aria-label')!, /Currently marked Valid/);
	assert.match(h.announced.at(-1)!, /Cora: Valid/);
	assert.equal(document.activeElement, faces[1]);

	const painted = rows(h)[0].querySelector<HTMLButtonElement>('[data-verdict="rejected"]')!;
	painted.focus();
	painted.click();
	assert.equal(document.activeElement, faces[0], 'a finger does not leave the focus on a hidden button');

	faces[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	assert.ok(h.element.querySelector('[role="menu"]'), 'a keyboard on a tablet opens it too');
}));

test('the menu of an answer leads to More game actions, and comes back to the answer', () => onTouch(() => {
	const h = reviewHarness('p0');
	const face = h.element.querySelector<HTMLElement>('.categories-review-list [role="button"]')!;
	face.click();
	Array.from(h.element.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent === 'More game actions')!.click();
	assert.deepEqual(h.opened, [face]);
}));

test('on a touch screen an answer with nothing to rule on is plain text', () => onTouch(() => {
	const h = reviewHarness('p1');
	assert.equal(h.element.querySelectorAll('.categories-review-list [role="button"], .categories-review-list [aria-label]').length, 0);
	assert.match(rows(h)[0].textContent!, /Berto wrote rabbit/);
	h.board.focusHand();
	assert.ok(rows(h)[0].contains(document.activeElement));
}));

for (const touch of [false, true]) test(`the next category keeps the reader on the same player's answer (${touch ? 'touch' : 'keys'})`, () => {
	const run = () => {
		const h = reviewHarness('p1');
		(touch ? rows(h)[1].querySelector<HTMLElement>('.categories-answer__main')! : rows(h)[1]).focus();
		nextCategory(h);
		assert.equal(document.activeElement!.closest<HTMLElement>('.categories-answer')?.dataset.playerId, 'p2');
		assert.match(document.activeElement!.textContent!, /Reus/);
	};
	if (touch) onTouch(run); else run();
});

test('after "I have finished" the boxes take no more writing, and say why', () => {
	const h = harness('p1', 'writing');
	assert.equal(inputs(h)[0].readOnly, false);
	h.state.categories!.round.finishedWriterIds = ['p1'];
	h.render();
	for (const input of inputs(h)) {
		assert.equal(input.readOnly, true);
		assert.match(h.element.querySelector(`#${input.getAttribute('aria-describedby')}`)!.textContent!, /already finished/);
	}
	h.state.categories!.round = { ...h.state.categories!.round, roundNumber: 2, finishedWriterIds: [] };
	h.render();
	assert.ok(inputs(h).every(input => !input.readOnly && !input.hasAttribute('aria-describedby')));
});

test('the way back to my answers is the box I was writing in, until the round changes', () => {
	const h = harness('p1', 'writing');
	inputs(h)[1].focus();
	h.element.querySelector<HTMLElement>('.categories-shell')!.focus();
	h.board.focusHand();
	assert.equal(document.activeElement, inputs(h)[1]);
	h.state.categories!.round = { ...h.state.categories!.round, roundNumber: 2 };
	h.render();
	h.board.focusHand();
	assert.equal(document.activeElement, inputs(h)[0]);
});

test('a judge who starts the first clock is left on the round, not on a button of a hidden section', () => {
	const h = harness('p0');
	h.element.querySelector<HTMLElement>('.categories-start')!.focus();
	h.state.categories!.round.phase = 'writing';
	h.render();
	assert.equal(document.activeElement, h.element.querySelector('.categories-shell'));
});

test('a repaint that changes nothing touches nothing, so nobody loses their place', async () => {
	const h = harness('p1', 'writing');
	const seen: MutationRecord[] = [];
	const observer = new window.MutationObserver(records => { seen.push(...records); });
	observer.observe(h.element, { childList: true, subtree: true, characterData: true });
	h.render();
	await new Promise(resolve => setTimeout(resolve, 0));
	const spoken = seen.filter(record => !(record.target as Element).closest?.('[aria-hidden="true"]'));
	observer.disconnect();
	assert.deepEqual(spoken.map(record => (record.target as Element).className), []);
});
