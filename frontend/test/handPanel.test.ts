import test, { afterEach, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import { HandPanel, type HandCard, type HandPanelDeps } from '../src/handPanel.js';
import { dialogManager } from '../src/dialogManager.js';
import { armHandUpdateAfterAnnouncement, clearHandUpdatePacing } from '../src/handUpdatePacing.js';

/**
 * The accessible hand — the central surface of card families (approved spec): a roving
 * role=list where Enter plays, Space draws, Delete discards behind a modal yes/no,
 * and the Shift+F10 / Applications menu mirrors the per-card toolbar (play, discard,
 * sorting, and the mutually exclusive all/playable-first/only-playable display modes).
 * The panel speaks only UI mechanics; game outcomes are the server's voice.
 */

before(() => setupDom());

let panel: HandPanel;
let cards: HandCard[];
let played: string[];
let discarded: string[];
let drawn: number;
let canDraw: { ok: true } | { ok: false; reason: string };
let announced: string[];

function card(over: Partial<HandCard> & { id: string }): HandCard {
	return { label: over.id, typeKey: 'distance', value: 0, playable: true, ...over };
}

function key(target: EventTarget, keyName: string, opts: Record<string, unknown> = {}): void {
	const w = (globalThis as any).window;
	target.dispatchEvent(new w.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...opts }));
}

function rows(): HTMLElement[] {
	return Array.from(document.querySelectorAll<HTMLElement>('.hand-card'));
}

/** The open discard confirmation modal (dialogManager's yes/no). */
function confirmDialog(): HTMLElement | null {
	return document.querySelector<HTMLElement>('.game-dialog.dialog-confirm[open]');
}

function dialogButton(label: string): HTMLButtonElement {
	const btn = Array.from(confirmDialog()!.querySelectorAll<HTMLButtonElement>('button'))
		.find(b => b.textContent === label);
	assert.ok(btn, `dialog button '${label}' exists`);
	return btn!;
}

/** Confirming is async (the dialog awaits the action before closing): let it settle. */
const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function rowLabels(): string[] {
	return rows().map(r => r.getAttribute('aria-label') ?? '');
}

function rowNames(): string[] {
	return rows().map(r => r.querySelector<HTMLElement>('.hand-card__name')?.textContent ?? '');
}

/** The toolbar button with the given data-focus-id on the FOCUSED row. */
function actionOn(row: HTMLElement, action: string): HTMLElement {
	const btn = row.querySelector<HTMLElement>(`[data-focus-id="${action}"]`);
	assert.ok(btn, `toolbar button '${action}' exists`);
	return btn!;
}

/** A list-level tool (sort/display): painted ONCE in the tools toolbar, never on rows. */
function listAction(action: string): HTMLElement {
	const btn = document.querySelector<HTMLElement>(
		`.hand-panel__list-actions [data-focus-id="${action}"]`);
	assert.ok(btn, `list tool '${action}' exists`);
	return btn!;
}

beforeEach(() => {
	clearHandUpdatePacing();
	// The panel persists ordering/display preferences: start every test from the defaults.
	try { (globalThis as any).window.localStorage.removeItem('corro.handPreferences'); } catch { /* jsdom may ship no storage */ }
	document.body.innerHTML = '<div id="mount"></div>';
	// The body reset detached the dialog singleton's cached elements: drop the cache so
	// the discard confirmation rebuilds fresh (same convention as the chat panel tests).
	(dialogManager as any).dialog = null;
	(dialogManager as any).nonModalDialog = null;
	cards = [
		card({ id: 'c1', label: '25 km', typeKey: 'distance', value: 25 }),
		card({ id: 'c2', label: 'Stop', typeKey: 'attack', value: 0, playable: false, unplayableReason: 'No hay rival en marcha' }),
		card({ id: 'c3', label: '100 km', typeKey: 'distance', value: 100 }),
	];
	played = []; discarded = []; drawn = 0; announced = [];
	canDraw = { ok: true };
	panel = new HandPanel();
	panel.init(document.getElementById('mount')!, {
		getCards: () => cards,
		canDraw: () => canDraw,
		onDraw: () => { drawn++; },
		onPlay: c => { played.push(c.id); },
		onDiscard: c => { discarded.push(c.id); },
		announce: text => { announced.push(text); },
		t: (k, vars) => vars ? `${k}:${JSON.stringify(vars)}` : k,
		shortcutText: { play: 'game.help_cmd_play_card', draw: 'game.help_cmd_draw_card', discard: 'game.help_cmd_discard_card' },
	});
});

test('renders a roving list, value-ordered by default; only the unplayable row is tagged', () => {
	const items = rows();
	assert.equal(items.length, 3);
	// One tab stop (roving): the first row. Default order = biggest value first.
	assert.deepEqual(items.map(r => r.tabIndex), [0, -1, -1]);
	assert.equal(items[0].getAttribute('role'), 'listitem');
	assert.deepEqual(rowLabels().map(l => l.split('.')[0]), ['100 km', '25 km', 'Stop']);
	// The exception is spoken; the common case (playable) stays silent.
	assert.equal(items[2].getAttribute('aria-label'), 'Stop. game.hand_unplayable_tag');
	assert.ok(items[2].classList.contains('hand-card--unplayable'));
	// Each row carries ITS OWN actions only; the list-level sort/filter are painted once
	// in the tools toolbar, never duplicated per row.
	assert.deepEqual(
		Array.from(items[0].querySelectorAll<HTMLElement>('button')).map(b => b.dataset.focusId),
		['play', 'discard']);
	const tools = document.querySelector<HTMLElement>('.hand-panel__list-actions')!;
	assert.equal(tools.getAttribute('role'), 'toolbar');
	assert.deepEqual(
		Array.from(tools.querySelectorAll<HTMLElement>('button')).map(b => b.dataset.focusId),
		['sort-value', 'sort-value-asc', 'sort-type', 'sort-hand',
			'show-all-cards', 'prioritize-playable', 'filter-playable']);
	// One tab stop: the toolbar roves like any other.
	assert.deepEqual(
		Array.from(tools.querySelectorAll<HTMLElement>('button')).map(b => b.tabIndex),
		[0, -1, -1, -1, -1, -1, -1]);
});

test('arrows move between cards; Right enters the toolbar with play first', () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'ArrowDown');
	assert.equal(document.activeElement, items[1]);
	key(items[1], 'ArrowRight');
	assert.equal(document.activeElement, actionOn(items[1], 'play'));
});

test('Enter plays a playable card', () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'Enter');
	assert.deepEqual(played, ['c3']); // 100 km sits first under the default value order
});

test('Enter on an unplayable card offers to discard it (the only action left)', async () => {
	const items = rows();
	items[2].focus();
	key(items[2], 'Enter');
	assert.deepEqual(played, []);
	const dlg = confirmDialog();
	assert.ok(dlg, 'the discard offer opened');
	// One breath: the refusal reason, then the question.
	const msg = dlg!.querySelector('.dialog-content')!.textContent!;
	assert.match(msg, /No hay rival en marcha/);
	assert.match(msg, /hand_discard_question/);
	assert.match(msg, /Stop/);
	dialogButton('game.hand_discard').click();
	assert.deepEqual(discarded, ['c2']);
	await settled();
	assert.equal(confirmDialog(), null, 'the dialog closed itself');
});

test('the play button is aria-disabled (never disabled) on an unplayable card', () => {
	const items = rows();
	const play = actionOn(items[2], 'play');
	assert.equal(play.getAttribute('aria-disabled'), 'true');
	assert.equal(play.hasAttribute('disabled'), false);
	(play as HTMLButtonElement).click();
	assert.deepEqual(played, []);
	assert.ok(confirmDialog(), 'clicking it opens the same discard offer');
	dialogButton('common.cancel').click();
	assert.deepEqual(discarded, []);
});

test('Space draws when the family allows it, and speaks the refusal otherwise', () => {
	const items = rows();
	items[0].focus();
	key(items[0], ' ');
	assert.equal(drawn, 1);

	canDraw = { ok: false, reason: 'No es tu turno' };
	key(items[0], ' ');
	assert.equal(drawn, 1);
	assert.deepEqual(announced, ['No es tu turno']);
});

test('keys the hand consumes never leak to the global keymap layer', () => {
	// Regression: Space is ALSO the global "roll dice" key — without stopPropagation a draw
	// bubbled up and fired a dice roll behind the player's back ("you draw… and roll the die!").
	const leaked: string[] = [];
	const spy = (e: KeyboardEvent) => { leaked.push(e.key); };
	document.addEventListener('keydown', spy);
	const items = rows();
	items[0].focus();
	key(items[0], ' ');      // draw
	key(items[0], 'Enter');  // play
	key(items[1], 'Delete'); // discard (opens the confirm dialog)
	document.removeEventListener('keydown', spy);
	assert.deepEqual(leaked, []);
	assert.equal(drawn, 1); // the keys still did their hand job
	assert.deepEqual(played, ['c3']);
	dialogButton('common.cancel').click(); // leave no dialog behind
});

test('Delete asks in a modal; confirming discards THAT card', async () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'Delete');
	assert.deepEqual(discarded, []);
	const dlg = confirmDialog();
	assert.ok(dlg, 'the yes/no dialog opened');
	const msg = dlg!.querySelector('.dialog-content')!.textContent!;
	assert.match(msg, /hand_discard_question/);
	assert.match(msg, /100 km/);

	// The player ASKED to discard: the initial focus lands on the ANSWER, not on Cancel.
	await new Promise(resolve => setTimeout(resolve, 60));
	assert.equal((document.activeElement as HTMLElement).textContent, 'game.hand_discard',
		'initial focus is the Descartar button');

	dialogButton('game.hand_discard').click();
	assert.deepEqual(discarded, ['c3']);
	await settled();
	assert.equal(confirmDialog(), null, 'the dialog closed itself');
});

// Regression (issue #23 follow-up): the confirmation closes BEFORE the discard command goes
// out, and focus comes straight back to the card — which is still in the hand, because the
// server has not answered yet. A repeat activation there (Enter's key auto-repeat is enough)
// used to ask about a card already on its way out and send the discard TWICE.
test('a repeat Delete while the discard is still travelling does not ask again', async () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'Delete');
	dialogButton('game.hand_discard').click();
	await settled();
	assert.deepEqual(discarded, ['c3']);

	// Focus is back on that same card, still listed: press Delete again, twice.
	const focused = document.activeElement as HTMLElement;
	assert.equal(focused.dataset.focusId, 'c3');
	key(focused, 'Delete');
	assert.equal(confirmDialog(), null, 'the question is not asked again');
	key(focused, 'Delete');
	assert.deepEqual(discarded, ['c3'], 'and the command went out exactly once');

	// Once the server has taken the card, the hand is free again — a card that came BACK
	// (a rejected command, a reconnect) must not be left permanently undiscardable.
	cards = cards.filter(c => c.id !== 'c3');
	panel.update();
	cards = [...cards, card({ id: 'c3', label: '100 km', typeKey: 'distance', value: 100 })];
	panel.update();
	const back = rows().find(r => r.dataset.focusId === 'c3')!;
	back.focus();
	key(back, 'Delete');
	assert.ok(confirmDialog(), 'the card can be asked about again');
	dialogButton('common.cancel').click();
});

test('a discard that never lands can be asked about again, and is never a silent key meanwhile', async (t) => {
	let answer!: () => void;
	const deps = (panel as any).deps as HandPanelDeps;
	deps.onDiscard = c => { discarded.push(c.id); return new Promise<void>((_, reject) => { answer = () => reject(new Error('lost')); }); };
	const press = (over = {}) => key(rows().find(r => r.dataset.focusId === 'c3')!, 'Delete', over);
	press();
	dialogButton('game.hand_discard').click();
	await settled();

	announced = [];
	press({ repeat: true });
	assert.deepEqual(announced, [], 'the key still held down says nothing');
	press();
	assert.equal(confirmDialog(), null);
	assert.deepEqual(announced, ['game.hand_discard_travelling:{"card":"100 km"}']);

	t.mock.timers.enable({ apis: ['setTimeout'] });
	const real = window.setTimeout;
	window.setTimeout = globalThis.setTimeout as unknown as typeof window.setTimeout;
	t.after(() => { window.setTimeout = real; });
	answer();
	await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
	t.mock.timers.tick(1000);
	press();
	assert.ok(confirmDialog(), 'refused or lost: the question is asked again');
	dialogButton('common.cancel').click();
});

test('a discard still travelling does not pass to the card with the same id in the next hand', () => {
	((panel as any).discardsInFlight as Set<string>).add('c3');
	cards = [card({ id: 'c3', label: '50 km', value: 50 }), card({ id: 'd1' }), card({ id: 'd2' })];
	panel.update();
	key(rows().find(r => r.dataset.focusId === 'c3')!, 'Delete');
	assert.ok(confirmDialog());
	dialogButton('common.cancel').click();
});

test('a discard the family did not send is not taken for one on its way', () => {
	((panel as any).deps as HandPanelDeps).onDiscard = () => false;
	for (let time = 0; time < 2; time++) {
		key(rows()[0], 'Delete');
		assert.ok(confirmDialog());
		dialogButton('game.hand_discard').click();
	}
});

test('cards that come back to an empty hand take the focus its message had', () => {
	const all = cards;
	cards = [];
	panel.update();
	panel.focus();
	assert.ok((document.activeElement as HTMLElement).classList.contains('hand-panel__empty'));
	cards = all;
	panel.update();
	assert.equal(document.activeElement, rows()[0]);
});

test('a key held down draws once', () => {
	key(rows()[0], ' ');
	key(rows()[0], ' ', { repeat: true });
	assert.equal(drawn, 1);
});

test('cancelling the discard keeps the card and returns focus to the hand', () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'Delete');
	dialogButton('common.cancel').click();
	assert.deepEqual(discarded, []);
	assert.equal(confirmDialog(), null);
	assert.equal((document.activeElement as HTMLElement).dataset.focusId, 'c3',
		'focus is back on the card the question was about');
});

test('the only-playable radio narrows the hand; selecting all cards restores it', () => {
	const all = listAction('show-all-cards');
	const filter = listAction('filter-playable');
	assert.equal(all.getAttribute('aria-pressed'), 'true');
	assert.equal(filter.getAttribute('aria-pressed'), 'false');

	(filter as HTMLButtonElement).click();
	assert.deepEqual(rowLabels(), ['100 km', '25 km']);
	assert.deepEqual(announced, ['game.hand_filter_applied:{"playable":2,"total":3}']);
	assert.equal(listAction('filter-playable').getAttribute('aria-pressed'), 'true');
	assert.equal(listAction('show-all-cards').getAttribute('aria-pressed'), 'false');

	(listAction('show-all-cards') as HTMLButtonElement).click();
	assert.equal(rows().length, 3);
	assert.deepEqual(announced.at(-1), 'game.hand_show_all_applied');
	assert.equal(listAction('show-all-cards').getAttribute('aria-pressed'), 'true');
	assert.equal(listAction('filter-playable').getAttribute('aria-pressed'), 'false');
});

test('playable-first is independent of every built-in order and preserves that order inside each tier', () => {
	cards = [
		card({ id: 'c1', label: '25 km', typeKey: 'distance', value: 25, colourOrder: 1 }),
		card({ id: 'c2', label: 'Stop', typeKey: 'attack', value: 0, colourOrder: 0, playable: false }),
		card({ id: 'c3', label: '100 km', typeKey: 'distance', value: 100, colourOrder: 0 }),
		card({ id: 'c4', label: '200 km', typeKey: 'distance', value: 200, playable: false }),
	];
	panel.update();

	const priority = listAction('prioritize-playable');
	assert.equal(listAction('show-all-cards').getAttribute('aria-pressed'), 'true');
	assert.equal(priority.getAttribute('aria-pressed'), 'false');
	(priority as HTMLButtonElement).click();
	assert.equal(listAction('prioritize-playable').getAttribute('aria-pressed'), 'true');
	assert.equal(listAction('show-all-cards').getAttribute('aria-pressed'), 'false');
	assert.equal(listAction('filter-playable').getAttribute('aria-pressed'), 'false');
	assert.deepEqual(announced, ['game.hand_prioritize_playable_applied']);

	const cases: [string, string[]][] = [
		['sort-value', ['100 km', '25 km', '200 km', 'Stop']],
		['sort-value-asc', ['25 km', '100 km', 'Stop', '200 km']],
		['sort-colour', ['100 km', '25 km', 'Stop', '200 km']],
		['sort-type', ['25 km', '100 km', 'Stop', '200 km']],
		['sort-hand', ['25 km', '100 km', 'Stop', '200 km']],
	];
	for (const [sort, expected] of cases) {
		(listAction(sort) as HTMLButtonElement).click();
		assert.deepEqual(rowNames(), expected, `${sort} remains the secondary ordering`);
		assert.equal(listAction('prioritize-playable').getAttribute('aria-pressed'), 'true');
	}

	// Selecting the neutral radio returns to the currently selected hand order.
	(listAction('show-all-cards') as HTMLButtonElement).click();
	assert.deepEqual(rowNames(), ['25 km', 'Stop', '100 km', '200 km']);
	assert.deepEqual(announced.at(-1), 'game.hand_show_all_applied');
});

test('playable-first re-partitions on playability changes and keeps focus on the same card', () => {
	(listAction('sort-hand') as HTMLButtonElement).click();
	(listAction('prioritize-playable') as HTMLButtonElement).click();
	assert.deepEqual(rowNames(), ['25 km', '100 km', 'Stop']);

	const stop = rows().find(row => row.dataset.focusId === 'c2')!;
	stop.focus();
	cards = cards.map(c => ({ ...c, playable: c.id === 'c2' }));
	panel.update();

	assert.deepEqual(rowNames(), ['Stop', '25 km', '100 km']);
	assert.equal((document.activeElement as HTMLElement).dataset.focusId, 'c2');
});

test('ordering/display preferences survive a reload (a fresh panel picks them up)', () => {
	// Change the ordering and select one card-display radio, as a player would…
	(listAction('sort-hand') as HTMLButtonElement).click();
	(listAction('filter-playable') as HTMLButtonElement).click();

	// …then "reload": a brand-new panel over the same mount reads the saved preferences.
	document.body.innerHTML = '<div id="mount"></div>';
	panel = new HandPanel();
	panel.init(document.getElementById('mount')!, {
		getCards: () => cards,
		canDraw: () => canDraw,
		onDraw: () => { drawn++; },
		onPlay: c => { played.push(c.id); },
		onDiscard: c => { discarded.push(c.id); },
		announce: text => { announced.push(text); },
		t: (k, vars) => vars ? `${k}:${JSON.stringify(vars)}` : k,
	});

	// Hand order + only-playable, exactly as left: c1 then c3 (c2 filtered out).
	assert.deepEqual(rowLabels(), ['25 km', '100 km']);
	assert.equal(listAction('show-all-cards').getAttribute('aria-pressed'), 'false');
	assert.equal(listAction('prioritize-playable').getAttribute('aria-pressed'), 'false');
	assert.equal(listAction('filter-playable').getAttribute('aria-pressed'), 'true');
	assert.equal(listAction('sort-hand').getAttribute('aria-pressed'), 'true');
	assert.deepEqual(JSON.parse((globalThis as any).window.localStorage.getItem('corro.handPreferences')), {
		sort: 'hand', playabilityMode: 'only',
	});
});

test('legacy checkbox preferences migrate to one radio mode; only-playable wins a conflict', () => {
	(globalThis as any).window.localStorage.setItem('corro.handPreferences', JSON.stringify({
		sort: 'hand', playableFirst: true, onlyPlayable: true,
	}));
	document.body.innerHTML = '<div id="mount"></div>';
	panel = new HandPanel();
	panel.init(document.getElementById('mount')!, {
		getCards: () => cards,
		onPlay: () => {}, announce: text => announced.push(text), t: key => key,
		shortcutText: { play: 'game.help_cmd_play_card' },
	});

	assert.deepEqual(rowLabels(), ['25 km', '100 km']);
	assert.equal(listAction('show-all-cards').getAttribute('aria-pressed'), 'false');
	assert.equal(listAction('prioritize-playable').getAttribute('aria-pressed'), 'false');
	assert.equal(listAction('filter-playable').getAttribute('aria-pressed'), 'true');

	// The next choice writes the canonical format and can never preserve both old flags.
	(listAction('prioritize-playable') as HTMLButtonElement).click();
	assert.equal(rows().length, 3);
	assert.deepEqual(JSON.parse((globalThis as any).window.localStorage.getItem('corro.handPreferences')), {
		sort: 'hand', playabilityMode: 'first',
	});
});

test('corrupted preferences fall back to the defaults', () => {
	(globalThis as any).window.localStorage.setItem('corro.handPreferences', '{not json');
	document.body.innerHTML = '<div id="mount"></div>';
	panel = new HandPanel();
	panel.init(document.getElementById('mount')!, {
		getCards: () => cards,
		canDraw: () => canDraw,
		onDraw: () => {}, onPlay: () => {}, onDiscard: () => {},
		announce: () => {}, t: k => k,
	});
	assert.deepEqual(rowLabels().map(l => l.split('.')[0]), ['100 km', '25 km', 'Stop']); // value default
});

test('modified arrows are left to other layers (Ctrl+Down walks the history, not the list)', () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'ArrowDown', { ctrlKey: true });
	assert.equal(document.activeElement, items[0]); // the roving cursor did not move
});

test('a filter with no matches is a plain zero-item list — no extra message or paragraph', () => {
	cards = [card({ id: 'c9', label: 'Stop', playable: false })];
	panel.update();
	(listAction('filter-playable') as HTMLButtonElement).click();

	assert.equal(rows().length, 0);
	const list = document.querySelector<HTMLElement>('.hand-panel__list')!;
	assert.equal(list.hidden, false); // the list stays, visibly empty
	assert.equal(list.getAttribute('role'), 'list');
	assert.equal(list.getAttribute('aria-describedby'), null,
		'the zero-item list semantics are sufficient and do not trigger a redundant phrase');
	assert.equal(document.querySelector('.hand-panel .sr-only'), null,
		'the empty result has no hidden explanatory message');
	assert.equal(document.querySelector<HTMLElement>('.hand-panel__empty')!.hidden, true);
	// Focus still has somewhere to land so its list name and zero-item count can be read.
	panel.focus();
	assert.equal(document.activeElement, list);

	// The context menu must STILL open from the empty list (there is no row toolbar to
	// mirror) — or the filter could never be lifted. Keyboard…
	key(list, 'F10', { shiftKey: true });
	let menu = document.querySelector<HTMLElement>('.hand-context-menu');
	assert.ok(menu, 'list-level menu opened with Shift+F10');
	const entryQuery = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';
	const displayGroup = Array.from(menu!.querySelectorAll<HTMLElement>(entryQuery))
		.find(mi => mi.textContent === 'game.hand_playability_group')!;
	assert.equal(displayGroup.getAttribute('aria-haspopup'), 'menu');
	displayGroup.click();
	const filterEntry = Array.from(menu!.querySelectorAll<HTMLElement>(entryQuery))
		.find(mi => mi.textContent === 'game.hand_filter_playable')!;
	assert.equal(filterEntry.getAttribute('role'), 'menuitemradio');
	assert.equal(filterEntry.getAttribute('aria-checked'), 'true');
	const allEntry = Array.from(menu!.querySelectorAll<HTMLElement>(entryQuery))
		.find(mi => mi.textContent === 'game.hand_show_all')!;
	allEntry.click(); // selecting the neutral mode restores the hand
	assert.equal(rows().length, 1);

	// …and right-click on the emptied list too.
	(listAction('filter-playable') as HTMLButtonElement).click();
	assert.equal(rows().length, 0);
	const w = (globalThis as any).window;
	list.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	menu = document.querySelector<HTMLElement>('.hand-context-menu');
	assert.ok(menu, 'list-level menu opened with right-click');
});

test('the sort radios: value-desc is the default; ascending, original and type all apply', () => {
	// Value (highest first) is checked from the start (the default), the others not.
	assert.equal(listAction('sort-value').getAttribute('aria-pressed'), 'true');
	assert.equal(listAction('sort-hand').getAttribute('aria-pressed'), 'false');

	// The same value order, reversed: smallest first for players building up.
	(listAction('sort-value-asc') as HTMLButtonElement).click();
	assert.deepEqual(rowLabels().map(l => l.split('.')[0]), ['Stop', '25 km', '100 km']);
	assert.deepEqual(announced, ['game.hand_sorted_valueAsc']);
	assert.equal(listAction('sort-value-asc').getAttribute('aria-pressed'), 'true');
	assert.equal(listAction('sort-value').getAttribute('aria-pressed'), 'false');

	(listAction('sort-hand') as HTMLButtonElement).click();
	assert.deepEqual(rowLabels().map(l => l.split('.')[0]), ['25 km', 'Stop', '100 km']);
	assert.deepEqual(announced.at(-1), 'game.hand_sorted_hand');
	assert.equal(listAction('sort-hand').getAttribute('aria-pressed'), 'true');

	(listAction('sort-type') as HTMLButtonElement).click();
	// attack < distance alphabetically; c1 before c3 (hand order preserved within a group).
	assert.deepEqual(rowLabels().map(l => l.split('.')[0]), ['Stop', '25 km', '100 km']);
});

test('applySort is the keyboard door to the orderings, and it refuses one not offered', () => {
	// A family binds a key to an ordering (shedding: Shift+N). It must reach the same code the
	// toolbar does — announcement included, or the reorder is silent to a screen reader — and
	// must refuse an id the hand does not offer, which would strand the list in a mode with no
	// button to leave it by.
	assert.equal(panel.currentSort(), 'value', 'the generic default');

	assert.equal(panel.applySort('valueAsc'), true);
	assert.equal(panel.currentSort(), 'valueAsc');
	assert.deepEqual(rowLabels().map(l => l.split('.')[0]), ['Stop', '25 km', '100 km']);
	assert.deepEqual(announced, ['game.hand_sorted_valueAsc'], 'spoken like a toolbar click');
	assert.equal(listAction('sort-value-asc').getAttribute('aria-pressed'), 'true');

	announced.length = 0;
	assert.equal(panel.applySort('by-vibes'), false, 'an unknown ordering is refused');
	assert.equal(panel.currentSort(), 'valueAsc', 'and changes nothing');
	assert.deepEqual(announced, [], 'nor does it say anything happened');
});

test('a family can replace meaningless generic sort axes with scoped semantic orderings', () => {
	const preferenceKey = 'corro.handPreferences.test-family';
	(globalThis as any).window.localStorage.removeItem(preferenceKey);
	document.body.innerHTML = '<div id="mount"></div>';
	cards = [
		card({ id: 'pair-b', label: 'Zebra', typeKey: 'pair' }),
		card({ id: 'guard', label: 'Guard', typeKey: 'guard' }),
		card({ id: 'pair-a', label: 'Ant', typeKey: 'pair' }),
		card({ id: 'attack', label: 'Blast', typeKey: 'attack' }),
	];
	const byName = (a: HandCard, b: HandCard) => a.label.localeCompare(b.label);
	const typeFirst = (typeKey: string) => (a: HandCard, b: HandCard) =>
		Number(b.typeKey === typeKey) - Number(a.typeKey === typeKey) || byName(a, b);
	panel = new HandPanel();
	panel.init(document.getElementById('mount')!, {
		getCards: () => cards,
		onPlay: () => {}, announce: text => announced.push(text), t: key => key,
		shortcutText: { play: 'game.help_cmd_play_card' },
		sorting: {
			preferenceScope: 'test-family', defaultId: 'pairs',
			options: [
				{ id: 'pairs', labelKey: 'sort.pairs', announcementKey: 'sorted.pairs', compare: typeFirst('pair') },
				{ id: 'attacks', labelKey: 'sort.attacks', announcementKey: 'sorted.attacks', compare: typeFirst('attack') },
				{ id: 'name', labelKey: 'sort.name', announcementKey: 'sorted.name', compare: byName },
				{ id: 'hand', labelKey: 'sort.hand', announcementKey: 'sorted.hand', compare: () => 0 },
			],
		},
	});

	assert.deepEqual(rowLabels(), ['Ant', 'Zebra', 'Blast', 'Guard'],
		'the default priority group and every tie are alphabetical');
	const tools = Array.from(document.querySelectorAll<HTMLElement>(
		'.hand-panel__list-actions button')).map(button => button.dataset.focusId);
	assert.deepEqual(tools,
		['sort-pairs', 'sort-attacks', 'sort-name', 'sort-hand',
			'show-all-cards', 'prioritize-playable', 'filter-playable']);
	assert.ok(!tools.includes('sort-value'), 'the family does not expose a meaningless value axis');

	(listAction('sort-attacks') as HTMLButtonElement).click();
	assert.deepEqual(rowLabels(), ['Blast', 'Ant', 'Guard', 'Zebra']);
	assert.deepEqual(announced, ['sorted.attacks']);
	assert.equal((globalThis as any).window.localStorage.getItem('corro.handPreferences'), null,
		'the family preference does not overwrite the generic hand preference');
	assert.deepEqual(JSON.parse((globalThis as any).window.localStorage.getItem(preferenceKey)), {
		sort: 'attacks', playabilityMode: 'all',
	});

	// The independent priority composes with the family's selected attack-first comparator.
	cards = cards.map(c => ({ ...c, playable: c.id === 'pair-b' || c.id === 'guard' }));
	panel.update();
	(listAction('prioritize-playable') as HTMLButtonElement).click();
	assert.deepEqual(rowNames(), ['Guard', 'Zebra', 'Blast', 'Ant']);
	assert.deepEqual(JSON.parse((globalThis as any).window.localStorage.getItem(preferenceKey)), {
		sort: 'attacks', playabilityMode: 'first',
	});
});

test('sort by colour: only shows with coloured cards; groups by colour, value within, wilds last', () => {
	// The default hand carries no colour, so the colour order never appears.
	assert.throws(() => listAction('sort-colour'));
	// A colour-matching hand: colourOrder is the deck's colour order (0 = red, 1 = green); wilds
	// carry none.
	cards = [
		card({ id: 'g5', label: 'green 5', value: 5, colourOrder: 1 }),
		card({ id: 'r2', label: 'red 2', value: 2, colourOrder: 0 }),
		card({ id: 'r9', label: 'red 9', value: 9, colourOrder: 0 }),
		card({ id: 'wild', label: 'wild', value: 10 }),
	];
	panel.update();
	(listAction('sort-colour') as HTMLButtonElement).click();
	assert.deepEqual(announced.at(-1), 'game.hand_sorted_colour');
	// Red group first (highest value within), then green, then the colourless wild last.
	assert.deepEqual(rowLabels().map(l => l.split('.')[0]), ['red 9', 'red 2', 'green 5', 'wild']);
	assert.equal(listAction('sort-colour').getAttribute('aria-pressed'), 'true');
});

test('update() preserves focus on the same card by id when the hand changes', () => {
	const items = rows();
	items[2].focus(); // c2 ("Stop") sits last under the value order
	assert.equal((document.activeElement as HTMLElement).dataset.focusId, 'c2');

	cards = [cards[1], cards[2], card({ id: 'c4', label: 'Circule' })]; // c1 left, c4 arrived
	panel.update();
	assert.equal((document.activeElement as HTMLElement).dataset.focusId, 'c2');
	assert.equal(rows().length, 3);
});

test('a newly held card settles visually into an already-rendered hand', () => {
	assert.equal(rows().some(row => row.classList.contains('hand-card--arriving')), false,
		'opening deal does not animate card by card');
	cards.push(card({ id: 'c4', label: 'Repair', typeKey: 'remedy', value: 0 }));
	panel.update();
	const arriving = rows().find(row => row.dataset.focusId === 'c4');
	assert.ok(arriving?.classList.contains('hand-card--arriving'));
});

test('when the focused card leaves the hand, focus lands on the first remaining card', () => {
	const items = rows();
	items[0].focus(); // c3 ("100 km")
	cards = cards.filter(c => c.id !== 'c3'); // …and it gets played
	panel.update();
	assert.equal((document.activeElement as HTMLElement).dataset.focusId, 'c1');
});

test('a server announcement gets a lead before the focused card leaves the hand', async () => {
	const items = rows();
	items[0].focus();
	armHandUpdateAfterAnnouncement(40);
	cards = cards.filter(c => c.id !== 'c3');
	panel.update();
	assert.equal(rows().length, 3, 'the old list remains during the narration lead');
	assert.equal(document.activeElement, items[0], 'focus never leaves the hand');

	await new Promise(resolve => setTimeout(resolve, 70));
	assert.equal(rows().length, 2, 'the latest authoritative cards render after the lead');
	assert.equal((document.activeElement as HTMLElement).dataset.focusId, 'c1');
});

test('an empty hand shows the empty message and Space still draws from it', () => {
	cards = [];
	panel.update();
	const empty = document.querySelector<HTMLElement>('.hand-panel__empty')!;
	assert.equal(empty.hidden, false);
	assert.equal(empty.textContent, 'game.hand_empty');

	panel.focus();
	assert.equal(document.activeElement, empty);
	key(empty, ' ');
	assert.equal(drawn, 1);
});

test('Shift+F10 menu: sorting and card display are separate radio submenus', () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'F10', { shiftKey: true });
	const entryQuery = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';
	const entries = () => Array.from(document.querySelector<HTMLElement>('.hand-context-menu')
		?.querySelectorAll<HTMLElement>(entryQuery) ?? []);
	assert.ok(document.querySelector('.hand-context-menu'), 'context menu opened');
	assert.equal(document.querySelector('.hand-context-menu')?.parentElement, items[0], 'in its own card');

	// Root, each with its key: play, discard, and one submenu for each independent radio choice.
	assert.deepEqual(entries().map(mi => mi.textContent), [
		'game.hand_playgame.key_enter', 'game.hand_discardgame.key_delete', 'game.hand_sort_group',
		'game.hand_playability_group',
	]);
	const sortGroup = entries().find(mi => mi.textContent === 'game.hand_sort_group')!;
	assert.equal(sortGroup.getAttribute('aria-haspopup'), 'menu');
	const displayGroup = entries().find(mi => mi.textContent === 'game.hand_playability_group')!;
	assert.equal(displayGroup.getAttribute('aria-haspopup'), 'menu');

	// Opening the submenu shows the four orderings as a radio set, value-desc checked (default).
	sortGroup.click();
	const radios = entries();
	assert.deepEqual(radios.map(mi => [mi.textContent, mi.getAttribute('role'), mi.getAttribute('aria-checked')]), [
		['game.hand_sort_by_value', 'menuitemradio', 'true'],
		['game.hand_sort_by_value_asc', 'menuitemradio', 'false'],
		['game.hand_sort_by_type', 'menuitemradio', 'false'],
		['game.hand_sort_hand', 'menuitemradio', 'false'],
	]);

	// Escape backs out to the root (refocusing the group entry), not out of the menu.
	key(document.activeElement!, 'Escape');
	assert.ok(document.querySelector('.hand-context-menu'), 'menu still open');
	assert.equal((document.activeElement as HTMLElement).textContent, 'game.hand_sort_group');

	// The display submenu starts with exactly one checked radio: the neutral all-cards mode.
	entries().find(mi => mi.textContent === 'game.hand_playability_group')!.click();
	assert.deepEqual(entries().map(mi => [mi.textContent, mi.getAttribute('role'), mi.getAttribute('aria-checked')]), [
		['game.hand_show_all', 'menuitemradio', 'true'],
		['game.hand_prioritize_playable', 'menuitemradio', 'false'],
		['game.hand_filter_playable', 'menuitemradio', 'false'],
	]);

	// Choosing one mode deselects the previous one; choosing only-playable next also
	// deselects playable-first rather than leaving two display modes active.
	entries().find(mi => mi.textContent === 'game.hand_prioritize_playable')!.click();
	key(rows()[0], 'F10', { shiftKey: true });
	entries().find(mi => mi.textContent === 'game.hand_playability_group')!.click();
	assert.deepEqual(entries().map(mi => [mi.textContent, mi.getAttribute('aria-checked')]), [
		['game.hand_show_all', 'false'],
		['game.hand_prioritize_playable', 'true'],
		['game.hand_filter_playable', 'false'],
	]);
	entries().find(mi => mi.textContent === 'game.hand_filter_playable')!.click();
	assert.deepEqual(rowLabels(), ['100 km', '25 km']);
	key(rows()[0], 'F10', { shiftKey: true });
	entries().find(mi => mi.textContent === 'game.hand_playability_group')!.click();
	assert.deepEqual(entries().map(item => [item.textContent, item.getAttribute('aria-checked')]), [
		['game.hand_show_all', 'false'],
		['game.hand_prioritize_playable', 'false'],
		['game.hand_filter_playable', 'true'],
	]);
});

test('a card FACE renders aria-hidden and repaints when the label changes (late i18n)', () => {
	cards = [{ ...card({ id: 'c9', label: 'cards.raw' }), art: '<span class="jcard">RAW</span>' }];
	panel.update();
	const row = rows()[0];
	const art = row.querySelector('.hand-card__art')!;
	assert.equal(art.getAttribute('aria-hidden'), 'true'); // decoration only
	assert.ok(row.classList.contains('hand-card--visual'));
	assert.match(art.innerHTML, /RAW/);

	// The package i18n merge repaints labels: the face must follow (same card id).
	cards = [{ ...card({ id: 'c9', label: 'Reparación' }), art: '<span class="jcard">NICE</span>' }];
	panel.update();
	assert.match(art.innerHTML, /NICE/);
	assert.equal(rows()[0].getAttribute('aria-label'), 'Reparación'); // the ACCESSIBLE card
});

test('discarding via the menu goes through the SAME modal confirmation', () => {
	const items = rows();
	items[0].focus();
	key(items[0], 'F10', { shiftKey: true });
	const discardItem = Array.from(document.querySelectorAll<HTMLElement>('.hand-context-menu [role="menuitem"]'))
		.find(mi => mi.textContent!.startsWith('game.hand_discard'))!;
	discardItem.click();
	assert.deepEqual(discarded, []);
	assert.ok(confirmDialog(), 'the yes/no dialog opened from the menu');
	dialogButton('game.hand_discard').click();
	assert.deepEqual(discarded, ['c3']);
});

// activeShortcuts() is the SINGLE source for the shortcuts help: the hand declares its keys
// once (Enter/Space/Delete/Ctrl+Space, mirroring onKeydown) with the family's own wording,
// and lists exactly the affordances that are wired — never a key the hand can't perform.
test('activeShortcuts lists one row per wired affordance, in the family words', () => {
	// The beforeEach hand wires play + draw + discard (journey-shaped); no card carries help.
	assert.deepEqual(panel.activeShortcuts(), [
		{ keys: 'enter', descKey: 'game.help_cmd_play_card' },
		{ keys: 'space', descKey: 'game.help_cmd_draw_card' },
		{ keys: 'delete', descKey: 'game.help_cmd_discard_card' },
	]);
});

test('activeShortcuts adds Shift+F1 (card help) when a card carries help', () => {
	cards = [card({ id: 'h1', label: 'Skip', help: 'Skips the next player.' })];
	panel.update();
	assert.deepEqual(panel.activeShortcuts().at(-1), { keys: 'shift+f1', descKey: 'game.help_cmd_card_help' });
});

test('Shift+F1 on a card opens its help reading dialog; a helpless card is left alone', () => {
	cards = [
		card({ id: 'h1', label: 'Skip', help: 'Skips the next player.' }),
		card({ id: 'h2', label: 'Plain' }), // no help
	];
	panel.update();
	const items = rows();

	items[0].focus();
	key(items[0], 'F1', { shiftKey: true });
	const dlg = document.querySelector('.game-dialog.dialog-card-help[open]');
	assert.ok(dlg, 'the card help dialog opened');
	assert.ok(dlg!.textContent!.includes('Skips the next player'));
	dialogManager.close();

	// A card without help does nothing (and never crashes).
	items[1].focus();
	assert.doesNotThrow(() => key(items[1], 'F1', { shiftKey: true }));
	assert.equal(document.querySelector('.dialog-card-help[open]'), null);
});

test('activeShortcuts drops the keys whose callback is not wired', () => {
	// A shedding-shaped hand: play + draw, no discard, no multi-select.
	const p = new HandPanel();
	document.body.innerHTML = '<div id="m2"></div>';
	p.init(document.getElementById('m2')!, {
		getCards: () => [],
		canDraw: () => ({ ok: true }),
		onDraw: () => {},
		onPlay: () => {},
		announce: () => {},
		t: k => k,
		shortcutText: { play: 'game.help_cmd_play_card', draw: 'game.help_cmd_shedding_draw', discard: 'game.help_cmd_discard_card' },
	});
	// Delete is dropped (no onDiscard) even though its text was supplied; Ctrl+Space too.
	assert.deepEqual(p.activeShortcuts(), [
		{ keys: 'enter', descKey: 'game.help_cmd_play_card' },
		{ keys: 'space', descKey: 'game.help_cmd_shedding_draw' },
	]);
});

test('activeShortcuts includes Ctrl+Space only when multi-select is opted in', () => {
	// A draft-shaped hand: pick + multi-select, no draw, no discard.
	const p = new HandPanel();
	document.body.innerHTML = '<div id="m3"></div>';
	p.init(document.getElementById('m3')!, {
		getCards: () => [],
		onPlay: () => {},
		multiSelect: { validate: () => ({ ok: true }), submit: () => {} },
		announce: () => {},
		t: k => k,
		shortcutText: { play: 'game.help_cmd_pick_card', multiSelect: 'game.help_cmd_multi_select' },
	});
	assert.deepEqual(p.activeShortcuts(), [
		{ keys: 'enter', descKey: 'game.help_cmd_pick_card' },
		{ keys: 'ctrl+space', descKey: 'game.help_cmd_multi_select' },
	]);

	// While cards are being marked, the same keys do something else.
	(p as any).toggleModeByUser();
	assert.deepEqual(p.activeShortcuts(), [
		{ keys: 'enter', descKey: 'game.help_cmd_send_marked' },
		{ keys: 'space', descKey: 'game.help_cmd_mark_card' },
		{ keys: 'ctrl+space', descKey: 'game.help_cmd_multi_select' },
	]);
});

test('the draw is offered to the game menu, refused with the reason the button gives', () => {
	const item = panel.drawMenuItem()!;
	assert.equal(item.label, 'game.hand_draw');
	assert.equal(item.disabled, false);
	item.onSelect!();
	assert.equal(drawn, 1);

	canDraw = { ok: false, reason: 'Not your turn' };
	const refused = panel.drawMenuItem()!;
	assert.equal(refused.disabled, true);
	assert.equal(refused.reason, 'Not your turn');
});

test('a hand that refills itself offers no draw', () => {
	const other = new HandPanel();
	document.body.insertAdjacentHTML('beforeend', '<div id="other"></div>');
	other.init(document.getElementById('other')!, {
		getCards: () => cards, onPlay: () => {}, announce: () => {}, t: k => k,
		shortcutText: { play: 'game.help_cmd_play_card' },
	});
	assert.equal(other.drawMenuItem(), null);
});

// ── On a touch screen ────────────────────────────────────────────────────────

/** The same hand rebuilt for a phone; one card to a button. */
function touchHand(over: Partial<HandPanelDeps> = {}): { faces: () => HTMLElement[]; face: (name: string) => HTMLElement } {
	const w = (globalThis as any).window;
	w.matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)' });
	document.getElementById('mount')!.innerHTML = '';
	panel = new HandPanel();
	panel.init(document.getElementById('mount')!, {
		getCards: () => cards, onPlay: c => { played.push(c.id); }, onDiscard: c => { discarded.push(c.id); },
		canDraw: () => canDraw, onDraw: () => { drawn++; },
		announce: text => { announced.push(text); }, t: k => k,
		shortcutText: { play: 'p', draw: 'd', discard: 'x' }, ...over,
	});
	const faces = () => [...document.querySelectorAll<HTMLElement>('.hand-card__main')];
	return { faces, face: name => faces().find(f => f.getAttribute('aria-label')!.startsWith(name))! };
}
afterEach(() => { delete (globalThis as any).window.matchMedia; });

test('touch: a screen reader finds one button per card, named after it, and nothing else', () => {
	// Regression: VoiceOver skipped the name of the row and read only "Play, Discard, Help".
	const { faces } = touchHand();
	assert.deepEqual(faces().map(f => f.getAttribute('aria-label')), ['100 km', '25 km', 'Stop. game.hand_unplayable_tag']);
	for (const row of rows()) {
		assert.equal(row.getAttribute('role'), 'listitem');
		assert.ok(!row.hasAttribute('aria-label') && !row.hasAttribute('tabindex'));
		const exposed = [...row.querySelectorAll('button, [role]')].filter(el => !el.closest('[aria-hidden="true"]'));
		assert.deepEqual(exposed, [row.querySelector('.hand-card__main')]);
		assert.equal(exposed[0].getAttribute('role'), 'button');
		assert.equal(exposed[0].querySelector('button'), null, 'no button inside a button');
	}
	assert.deepEqual(faces().map(f => f.tabIndex), [0, -1, -1]);
});

test('touch: activating a card plays it; one that cannot be played says why and offers the discard', () => {
	const { face } = touchHand();
	face('25 km').click();
	assert.deepEqual(played, ['c1']);
	face('Stop').click();
	assert.deepEqual(played, ['c1']);
	assert.match(confirmDialog()!.textContent!, /No hay rival en marcha game.hand_discard_question/);
	dialogButton('common.cancel').click();
	assert.equal(document.activeElement, face('Stop'), 'back on the card that was asked about');
	assert.deepEqual(discarded, []);
});

test('touch: while discarding is not allowed, or the game has none, the answer is the reason', () => {
	touchHand({ canDiscard: () => ({ ok: false, reason: 'Draw first' }) }).face('Stop').click();
	assert.equal(confirmDialog(), null);
	assert.deepEqual(announced, ['Draw first']);
	touchHand({ onDiscard: undefined }).face('Stop').click();
	assert.equal(confirmDialog(), null);
	assert.deepEqual(announced, ['Draw first', 'No hay rival en marcha']);
});

test('touch: the menu of a card has its actions and returns to it', () => {
	const { face } = touchHand();
	const w = (globalThis as any).window;
	face('25 km').dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	const entries = [...document.querySelectorAll<HTMLElement>('.hand-context-menu-item')];
	assert.deepEqual(entries.slice(0, 2).map(e => e.textContent), ['game.hand_play', 'game.hand_discard']);
	entries.at(-1)!.click();
	assert.equal(document.activeElement, face('25 km'));
});

test('touch: the menu of a card leads to the actions of the game, right before the way out', () => {
	const opened: HTMLElement[] = [];
	const { face } = touchHand({ openGameActions: opener => { opened.push(opener); } });
	const w = (globalThis as any).window;
	face('25 km').dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	const entries = [...document.querySelectorAll<HTMLElement>('.hand-context-menu-item')];
	assert.deepEqual(entries.slice(-2).map(e => e.textContent), ['game.actions.more', 'game.actions.close_menu']);
	entries.at(-2)!.click();
	assert.equal(document.querySelector('.hand-context-menu'), null, 'one menu at a time');
	assert.deepEqual(opened, [face('25 km')], 'and the focus has a card to come back to');
});

test('touch: a connected keyboard keeps the keys of the hand and never enters the hidden buttons', () => {
	const { faces } = touchHand();
	faces()[0].focus();
	key(faces()[0], 'ArrowRight');
	assert.equal(document.activeElement, faces()[0]);
	key(faces()[0], 'ArrowDown');
	assert.equal(document.activeElement, faces()[1]);
	key(faces()[1], ' ');
	assert.equal(drawn, 1);
	key(faces()[1], 'Enter');
	assert.deepEqual(played, ['c1']);
});

test('touch: while cards are being marked, activating one marks it and plays nothing', () => {
	const { face } = touchHand({ multiSelect: { validate: () => ({ ok: true }), submit: () => {} } });
	listAction('multi-toggle').click();
	face('25 km').click();
	assert.deepEqual(played, []);
	assert.equal(face('25 km').getAttribute('aria-label'), '25 km, game.hand_multi_marked_tag');
	assert.ok(announced.includes('game.hand_multi_on_touch'), 'told without keys');
});

test('touch: a painted button does its job and hands the focus to its card', async () => {
	const { face } = touchHand();
	const button = rows()[1].querySelector<HTMLElement>('[data-focus-id="play"]')!;
	button.focus();
	button.click();
	assert.deepEqual(played, ['c1']);
	await settled();
	assert.equal(document.activeElement, face('25 km'));
});

test('touch: where the browser has an actions rotor, the card points at its own buttons', () => {
	const proto = (globalThis as any).window.HTMLElement.prototype;
	Object.defineProperty(proto, 'ariaActionsElements', { configurable: true, get: () => [] });
	try {
		const opened: HTMLElement[] = [];
		const { faces } = touchHand({
			openGameActions: card => { opened.push(card); },
			multiSelect: { validate: () => ({ ok: true }), submit: () => {} },
		});
		const linked = () => faces()[0].getAttribute('aria-actions')!.split(' ').map(id => document.getElementById(id)!);
		const entries = () => {
			faces()[0].dispatchEvent(new (globalThis as any).window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
			const labels = [...document.querySelectorAll('.hand-context-menu button')].map(b => b.textContent);
			key(document.querySelector<HTMLElement>('.hand-context-menu button')!, 'Escape');
			return labels;
		};
		// The rule: what the menu of a card has is in its rotor, and the other way round.
		const expectSame = () => assert.deepEqual([...linked().map(b => b.textContent), 'game.actions.close_menu'], entries());
		expectSame();
		assert.deepEqual(linked().map(b => b.textContent),
			['game.hand_play', 'game.hand_discard', 'game.hand_multi_toggle', 'game.actions.more']);
		const more = linked().at(-1)!;
		assert.equal(more.getAttribute('aria-hidden'), 'true');
		assert.equal(more.tabIndex, -1);
		more.click();
		assert.deepEqual(opened, [faces()[0]], 'the focus can come back to this card');

		linked().find(b => b.textContent === 'game.hand_multi_toggle')!.click();
		assert.equal(linked().length, 5, 'sending the marked cards is there as well');
		expectSame();
	} finally {
		delete proto.ariaActionsElements;
	}
});

/** The rows put in the page while `change` happens, and then until the second attachment is over. */
async function arrivals(change: () => void): Promise<{ atOnce: string[]; later: string[] }> {
	const w = (globalThis as any).window;
	const names: string[] = [];
	const read = (records: MutationRecord[]) => {
		for (const { addedNodes } of records) {
			for (const node of addedNodes) names.push((node as HTMLElement).dataset.focusId!);
		}
	};
	const watch = new w.MutationObserver(read);
	watch.observe(rows()[0].parentElement!, { childList: true });
	change();
	read(watch.takeRecords());
	const atOnce = names.splice(0);
	await new Promise(resolve => setTimeout(resolve, 800));
	watch.disconnect();
	return { atOnce, later: names };
}

test('touch: playing a card moves none of the others, and what arrives or moves is attached again', async () => {
	// Regression: playing the first card put all the others in the page again. VoiceOver on iOS skips
	// what arrives in the list it is in, so it offered six cards of seven and said "4 of 7" on the first.
	touchHand();
	const names = () => rows().map(row => row.dataset.focusId);
	const [first, second, third] = names();
	const all = cards;
	assert.deepEqual(await arrivals(() => { cards = all.filter(c => c.id !== first); panel.update(); }), { atOnce: [], later: [] });
	assert.deepEqual(names(), [second, third]);

	// Back in its place, it is the only one that arrives.
	assert.deepEqual(await arrivals(() => { cards = all; panel.update(); }), { atOnce: [first], later: [first] });
	assert.deepEqual(names(), [first, second, third]);

	// A change of value that takes one card elsewhere: that one, already known, has to be found too.
	assert.deepEqual(await arrivals(() => {
		cards = all.map(c => c.id === first ? { ...c, value: -1 } : c);
		panel.update();
	}), { atOnce: [first], later: [first] });
	assert.deepEqual(names(), [second, third, first]);
});

test('touch: a row that is moved or attached again has its actions linked again', async () => {
	// Regression: WebKit forgets the actions of a row that leaves the page, so a drawn card, which is
	// detached and attached again for VoiceOver to find it, had none in the rotor.
	const w = (globalThis as any).window;
	Object.defineProperty(w.HTMLElement.prototype, 'ariaActionsElements', { configurable: true, get: () => [] });
	try {
		const { faces } = touchHand();
		await settled(); // the rows have just arrived
		const list = rows()[0].parentElement!;
		const linked: string[] = [];
		const watch = new w.MutationObserver((records: MutationRecord[]) => {
			for (const { target } of records) {
				const face = target as HTMLElement;
				if (face.hasAttribute('aria-actions')) linked.push(face.getAttribute('aria-label')!);
			}
		});
		watch.observe(list, { subtree: true, attributes: true, attributeFilter: ['aria-actions'] });
		const [first, second] = faces();
		const actions = first.getAttribute('aria-actions');
		list.insertBefore(rows()[0], null);
		await settled();
		watch.disconnect();
		assert.ok(linked.includes('100 km'), 'written again, which is what links them');
		assert.equal(first.getAttribute('aria-actions'), actions, 'and they are the same');
		assert.ok(!linked.includes(second.getAttribute('aria-label')!), 'a row that stayed is left alone');
	} finally {
		delete w.HTMLElement.prototype.ariaActionsElements;
	}
});

test('the menu of a card says the key of each entry, which works there too, and leads to the actions of the game', () => {
	const opened: HTMLElement[] = [];
	document.getElementById('mount')!.innerHTML = '';
	panel = new HandPanel();
	panel.init(document.getElementById('mount')!, {
		getCards: () => cards, onPlay: c => { played.push(c.id); }, onDiscard: c => { discarded.push(c.id); },
		announce: text => { announced.push(text); }, t: k => k, openGameActions: card => { opened.push(card); },
		shortcutText: { play: 'p', discard: 'x' },
	});
	const menu = () => document.querySelector<HTMLElement>('.hand-context-menu');
	const open = () => { rows()[0].focus(); key(rows()[0], 'F10', { shiftKey: true }); return [...menu()!.querySelectorAll<HTMLElement>('button')]; };
	const entries = open();
	assert.deepEqual(entries.slice(0, 2).map(b => b.getAttribute('aria-keyshortcuts')), ['Enter', 'Delete']);
	assert.equal(entries.at(-1)!.textContent, 'game.actions.more', 'without "Close menu": there is an Escape key');
	entries.at(-1)!.click();
	assert.deepEqual(opened, [rows()[0]]);
	assert.equal(menu(), null);

	const again = open();
	again.at(-1)!.focus();
	key(again.at(-1)!, 'Enter'); // it belongs to the entry under the focus, not to "Play"
	assert.deepEqual(played, []);
	key(again.at(-1)!, 'Delete');
	assert.ok(confirmDialog(), 'the key of the entry');
	assert.equal(menu(), null);
	dialogButton('common.cancel').click();
});

test('touch: every order and display of the hand is behind one button', () => {
	touchHand({ t: (k, vars) => vars?.choice ? `${vars.group}=${vars.choice}` : k });
	const tools = () => [...document.querySelectorAll<HTMLElement>('.hand-panel__list-actions button')];
	const entries = () => [...document.querySelectorAll<HTMLElement>('.popup-menu__item')];
	assert.deepEqual(tools().map(b => b.textContent), ['game.hand_tools_label'], 'one flick, not eight');
	assert.equal(tools()[0].getAttribute('aria-haspopup'), 'menu');
	assert.equal(document.querySelector('.hand-panel__list-actions')!.hasAttribute('role'), false);

	tools()[0].click();
	assert.equal(tools()[0].getAttribute('aria-expanded'), 'true');
	assert.equal(tools()[0].nextElementSibling, document.querySelector('.popup-menu'));
	assert.deepEqual(entries().map(e => e.textContent), [
		'game.hand_sort_group=game.hand_sort_by_value', 'game.hand_playability_group=game.hand_show_all', 'game.actions.close_menu',
	]);
	entries()[0].click();
	assert.deepEqual(entries().filter(e => e.getAttribute('aria-checked') === 'true').map(e => e.textContent), ['game.hand_sort_by_value']);
	entries().find(e => e.textContent === 'game.hand_sort_by_type')!.click();
	assert.equal(panel.currentSort(), 'type');
	assert.deepEqual(announced, ['game.hand_sorted_type']);
	assert.equal(document.activeElement, tools()[0]);

	tools()[0].click();
	assert.equal(entries()[0].textContent, 'game.hand_sort_group=game.hand_sort_by_type');
	tools()[0].click();
	assert.equal(document.querySelector('.popup-menu'), null, 'the same button closes it');
});

test('touch: with no card left to show, the button that brings them back is still there', () => {
	cards = cards.map(card => ({ ...card, playable: false }));
	const { faces } = touchHand();
	const button = document.querySelector<HTMLElement>('[data-focus-id="view-menu"]')!;
	const pick = (text: string) => [...document.querySelectorAll<HTMLElement>('.popup-menu__item')].find(e => e.textContent === text)!.click();
	const show = (text: string) => { button.click(); document.querySelectorAll<HTMLElement>('.popup-menu__item')[1].click(); pick(text); };
	show('game.hand_filter_playable');
	assert.equal(faces().length, 0);
	assert.equal(document.activeElement, button);
	show('game.hand_show_all');
	assert.equal(faces().length, 3);
});

test('touch: a card that arrives is attached a second time, for the VoiceOver that skipped it', async () => {
	const { faces } = touchHand();
	faces()[0].focus();
	cards.splice(1, 0, card({ id: 'c4', label: 'Repair', value: 50 }));
	panel.update();
	const order = rowNames();
	const moved: string[] = [];
	const watch = new (globalThis as any).window.MutationObserver((changes: MutationRecord[]) => {
		for (const change of changes) for (const node of change.addedNodes) moved.push((node as HTMLElement).dataset.focusId!);
	});
	watch.observe(document.querySelector('.hand-panel__list')!, { childList: true });
	await new Promise(resolve => setTimeout(resolve, 800));
	watch.disconnect();
	assert.deepEqual(moved, ['c4'], 'the new card, once, and no other');
	assert.deepEqual(rowNames(), order, 'in the same place');
	assert.equal(document.activeElement, faces()[0], 'the focus stays');
	assert.equal(rows().some(row => row.classList.contains('hand-card--arriving')), false, 'its arrival is not drawn again');

	cards = [card({ id: 'n1' }), card({ id: 'n2' }), card({ id: 'n3' })];
	panel.update();
	moved.length = 0;
	watch.observe(document.querySelector('.hand-panel__list')!, { childList: true });
	await new Promise(resolve => setTimeout(resolve, 800));
	watch.disconnect();
	assert.deepEqual(moved, [], 'a hand dealt anew stays still under the story of the round');
});
