import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import type { Square } from '../src/models.js';

// Regression (stored XSS for everybody at a table): an uploaded package's translations are merged
// OVER the app's, so a package can reword any `game.*` string — and several of those strings were
// interpolated into innerHTML as they came. Each test here plays such a package (the `extra`
// strings of installFakeI18next stand for its merged bundle) and looks at the real surface.
// htmlSinks.test.ts is the guard that keeps NEW sinks from appearing; these pin the known ones.

const attack = '<img src=x onerror="globalThis.pwned=true">';

let Board: typeof import('../src/board.js').Board;
let cardFlight: typeof import('../src/cardFlight.js').cardFlight;
let dialogManager: typeof import('../src/dialogManager.js').dialogManager;
let showHelpDialog: typeof import('../src/helpDialog.js').showHelpDialog;

before(async () => {
	setupDom();
	installFakeI18next('en', {
		'game.free_parking_label': attack,
		'game.card_deck_community': attack,
		'game.card_deck_chance': attack,
		'game.help_col_key': attack,
		'game.help_col_action': attack,
		'game.forfeit_confirm_message': attack,
	});
	({ Board } = await import('../src/board.js'));
	({ cardFlight } = await import('../src/cardFlight.js'));
	({ dialogManager } = await import('../src/dialogManager.js'));
	({ showHelpDialog } = await import('../src/helpDialog.js'));
});

beforeEach(() => {
	document.body.innerHTML = '';
	(dialogManager as any).dialog = null;
	(dialogManager as any).nonModalDialog = null;
	dialogManager.init();
});

test('the board centre shows reworded deck and pot labels as text', () => {
	const el = document.createElement('div');
	document.body.appendChild(el);
	const squares = Array.from({ length: 5 }, (_, i) => ({ id: i, name: `S${i}`, type: 'property', x: i, y: 0 } as Square));
	const board = new Board(el, 11, () => [], () => squares, {
		getFreeParkingPot: () => 50,
		isFreeParkingJackpot: () => true,
		getDecks: () => [],
	} as any);

	board.render();

	assert.equal(el.querySelector('img'), null, 'a translation was parsed as markup');
	assert.equal(el.querySelector('.free-parking__label')!.textContent, attack);
	assert.equal(el.querySelector('.deck--community .deck__label')!.textContent, attack);
	assert.equal(el.querySelector('.deck--chance .deck__label')!.textContent, attack);
});

test('the flying card shows a reworded deck name as text', async () => {
	// jsdom has no Web Animations API, so the card is removed at once: look at it as it is added.
	let flown: HTMLElement | null = null;
	const append = document.body.appendChild.bind(document.body);
	document.body.appendChild = (<T extends Node>(node: T): T => {
		flown = (node as unknown as HTMLElement).cloneNode(true) as HTMLElement;
		return append(node);
	}) as typeof document.body.appendChild;
	try {
		const rect = { left: 0, top: 0, width: 10, height: 10 };
		await cardFlight.play({ deckType: 'chance' } as any, rect, rect);
	} finally {
		document.body.appendChild = append;
	}

	assert.ok(flown, 'the flight never put its card in the page');
	assert.equal((flown as HTMLElement).querySelector('img'), null, 'the deck name was parsed as markup');
	assert.equal((flown as HTMLElement).querySelector('.card-flight__label')!.textContent, attack);
	assert.equal((flown as HTMLElement).getAttribute('aria-hidden'), 'true');
});

test('the shortcuts help shows reworded column headings as text', () => {
	showHelpDialog({});

	const dialog = document.getElementById('game-dialog')!;
	assert.equal(dialog.querySelector('img'), null, 'a heading was parsed as markup');
	assert.deepEqual([...dialog.querySelectorAll('th[scope="col"]')].map(th => th.textContent), [attack, attack]);
});

test('a dialog message is one paragraph of text, whatever it says', () => {
	// The leave-table, delete-table and reconnect dialogs pass their translated message this way.
	dialogManager.show({ title: 'Leave?', message: attack, buttons: [] });

	const content = document.querySelector('#game-dialog .dialog-content')!;
	assert.equal(content.querySelector('img'), null, 'the message was parsed as markup');
	assert.deepEqual([...content.children].map(child => child.tagName), ['P']);
	assert.equal(content.textContent, attack);
});

test('a confirmation built from a translation key shows a reworded message as text', () => {
	dialogManager.showForfeitConfirm({
		titleKey: 'game.forfeit_confirm_title',
		messageKey: 'game.forfeit_confirm_message',
		confirmKey: 'game.forfeit_confirm_yes',
		onConfirm: () => {},
	});

	const content = document.querySelector('#game-dialog .dialog-content')!;
	assert.equal(content.querySelector('img'), null);
	assert.equal(content.querySelector('p')!.textContent, attack);
});

test('markup reaches a dialog only through the option that says so', () => {
	dialogManager.show({ title: 'Guide', contentHtml: '<p class="trusted">Escaped by the caller</p>', buttons: [] });
	assert.equal(document.querySelector('#game-dialog .dialog-content .trusted')!.textContent, 'Escaped by the caller');

	// The next dialog replaces it: nothing of the previous content is left behind.
	dialogManager.show({ title: 'Plain', message: 'Only text', buttons: [] });
	assert.equal(document.querySelector('#game-dialog .dialog-content .trusted'), null);
	assert.equal(document.querySelector('#game-dialog .dialog-content')!.textContent, 'Only text');
});
