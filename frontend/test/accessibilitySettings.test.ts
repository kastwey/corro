import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeI18next, setupDom } from './helpers/dom.js';
import { AccessibilityPreferences } from '../src/accessibilitySettings.js';
import { parseSession, SIGNED_OUT, type AccountSession, type SquareReading } from '../src/account.js';

/**
 * How the game is read: where a choice is kept, who wins when browser and account disagree, and the
 * dialog that asks. Each `openPage` is a page load.
 */

const KEY = 'corro.accessibility';

beforeEach(() => { setupDom(); installFakeI18next('en'); });

const openPage = () => new AccessibilityPreferences();

interface Call { url: string; method?: string; body: unknown }

function server(status = 200) {
	const calls: Call[] = [];
	const fetchImpl = (async (url: string, init?: RequestInit) => {
		calls.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
		if (status === 0) throw new Error('offline');
		return new Response('{}', { status });
	}) as unknown as typeof fetch;
	return { calls, fetchImpl };
}

const session = (reading: SquareReading | null): AccountSession => parseSession({
	signedIn: true, user: { userId: 'u1', accessibility: reading && { squareReading: reading } },
});
const kept = () => JSON.parse(localStorage.getItem(KEY)!);

test('a browser that was never told reads what is on the square first', async () => {
	const page = openPage();
	assert.equal(page.settings.squareReading, 'Content');
	for (const junk of ['not json', '{"squareReading":"Diagonal"}', 'null', '[]']) {
		localStorage.setItem(KEY, junk);
		assert.equal(openPage().settings.squareReading, 'Content', junk);
	}
});

test('without an account the choice stays in the browser', async () => {
	const { fetchImpl } = server(401);
	const page = openPage();
	await page.sync(fetchImpl, Promise.resolve(SIGNED_OUT));
	let changes = 0;
	page.onChange(() => { changes++; });

	assert.equal(await page.save(fetchImpl, { squareReading: 'Square' }), 'browser');
	assert.equal(changes, 1);
	assert.equal(await page.save(fetchImpl, { squareReading: 'Square' }), 'browser');
	assert.equal(changes, 1, 'the same answer again changes nothing');
	assert.equal(openPage().settings.squareReading, 'Square', 'it survives a reload');
});

test('signed in, the choice goes to the account', async () => {
	const { calls, fetchImpl } = server();
	const page = openPage();
	await page.sync(fetchImpl, Promise.resolve(session('Content')));
	assert.equal(await page.save(fetchImpl, { squareReading: 'Square' }), 'account');
	assert.deepEqual(calls, [{ url: '/api/auth/accessibility', method: 'PATCH', body: { squareReading: 'Square' } }]);
	assert.deepEqual(kept(), { squareReading: 'Square', fromAccount: true });
});

test('a choice the account did not take still applies, and says which of the two happened', async () => {
	for (const [status, outcome] of [[500, 'failed'], [0, 'failed'], [401, 'browser']] as const) {
		const page = openPage();
		assert.equal(await page.save(server(status).fetchImpl, { squareReading: 'Square' }), outcome);
		assert.equal(page.settings.squareReading, 'Square');
		assert.equal(kept().fromAccount, false);
	}
});

test('the account wins over the browser, and what is on screen is told', async () => {
	localStorage.setItem(KEY, '{"squareReading":"Content"}');
	const { calls, fetchImpl } = server();
	const page = openPage();
	let changes = 0;
	page.onChange(() => { changes++; });
	await page.sync(fetchImpl, Promise.resolve(session('Square')));
	assert.equal(page.settings.squareReading, 'Square');
	assert.equal(changes, 1);
	assert.deepEqual(calls, []);
});

test('an account that was never asked takes the browser’s own choice, but never another account’s', async () => {
	localStorage.setItem(KEY, '{"squareReading":"Square"}');
	const mine = server();
	await openPage().sync(mine.fetchImpl, Promise.resolve(session(null)));
	assert.deepEqual(mine.calls.map(call => call.body), [{ squareReading: 'Square' }]);
	assert.equal(kept().fromAccount, true);

	const theirs = server();
	await openPage().sync(theirs.fetchImpl, Promise.resolve(session(null)));
	assert.deepEqual(theirs.calls, [], 'the copy belonged to the account before this one');

	localStorage.removeItem(KEY);
	await openPage().sync(theirs.fetchImpl, Promise.resolve(session(null)));
	assert.deepEqual(theirs.calls, [], 'nothing was chosen here, so nothing is claimed');
});

test('a session that arrives late does not undo what was just chosen', async () => {
	const { fetchImpl } = server();
	const page = openPage();
	await page.save(fetchImpl, { squareReading: 'Square' });
	await page.sync(fetchImpl, Promise.resolve(session('Content')));
	assert.equal(page.settings.squareReading, 'Square');
});

test('a session that could not be read does not keep the choice from the account', async () => {
	const { calls, fetchImpl } = server();
	const page = openPage();
	await page.sync(fetchImpl, Promise.resolve(SIGNED_OUT)); // what a failed read looks like
	assert.equal(await page.save(fetchImpl, { squareReading: 'Square' }), 'account');
	assert.equal(calls.length, 1);
});

test('requests go one at a time, so the last choice is the one the account keeps', async () => {
	localStorage.setItem(KEY, '{"squareReading":"Square"}');
	const sent: string[] = [];
	const answers: (() => void)[] = [];
	const fetchImpl = ((_url: string, init: RequestInit) => {
		sent.push(JSON.parse(String(init.body)).squareReading);
		return new Promise<Response>(resolve => answers.push(() => resolve(new Response('{}'))));
	}) as unknown as typeof fetch;
	const settle = () => new Promise(resolve => setTimeout(resolve));

	const page = openPage();
	const adopting = page.sync(fetchImpl, Promise.resolve(session(null)));
	await settle();
	const saving = page.save(fetchImpl, { squareReading: 'Content' });
	await settle();
	assert.deepEqual(sent, ['Square'], 'the save waits for the adoption');
	answers[0]();
	await adopting;
	await settle();
	assert.deepEqual(sent, ['Square', 'Content']);
	answers[1]();
	assert.equal(await saving, 'account');
	assert.deepEqual(kept(), { squareReading: 'Content', fromAccount: true });
});

test('the dialog: named choices, Enter saves, the focus returns and the outcome is said', async () => {
	const { initAccessibilityButton } = await import('../src/accessibilityDialog.js');
	const { accessibility } = await import('../src/accessibilitySettings.js');
	const spoken: string[] = [];
	const { calls, fetchImpl } = server();
	initAccessibilityButton(document.body, { announce: text => spoken.push(text), fetchImpl });
	const button = document.getElementById('accessibility-settings-btn')!;
	assert.equal(button.getAttribute('aria-label'), 'Accessibility settings');

	const dialog = () => document.querySelector<HTMLDialogElement>('#game-dialog')!;
	const radios = () => [...dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]')];
	button.focus();
	button.click();
	assert.equal(dialog().open, true);
	assert.equal(dialog().querySelector('legend')!.textContent, 'When moving through the squares, read first:');
	const section = dialog().querySelector('fieldset')!.parentElement!;
	assert.equal(section.getAttribute('role'), 'group');
	assert.equal(document.getElementById(section.getAttribute('aria-labelledby')!)!.outerHTML,
		'<h3 id="accessibility-chess" class="settings-game">Chess</h3>', 'the lobby says whose settings these are');
	assert.deepEqual(radios().map(radio => [radio.value, radio.checked]), [['Content', true], ['Square', false]]);
	assert.equal(document.getElementById(radios()[0].getAttribute('aria-describedby')!)!.textContent,
		'While you hold a piece, the first thing you hear is whether it can go there.');

	// Moving through the answers chooses nothing until it is saved.
	radios()[1].checked = true;
	[...dialog().querySelectorAll('button')].find(item => item.textContent === 'Cancel')!.click();
	assert.equal(dialog().open, false);
	assert.deepEqual([calls.length, spoken.length, accessibility.settings.squareReading], [0, 0, 'Content']);

	button.click();
	radios()[1].checked = true;
	radios()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	await new Promise(resolve => setTimeout(resolve, 5));
	assert.equal(dialog().open, false);
	assert.equal(document.activeElement, button);
	assert.deepEqual(spoken, ['Settings saved to your account.']);
	assert.equal(accessibility.settings.squareReading, 'Square');

	button.click();
	assert.equal(radios()[1].checked, true, 'it opens on what is in force');
});

test('a match offers the settings of its own game, and no button when there are none', async () => {
	const { initGameAccessibilityButton } = await import('../src/accessibilityDialog.js');
	const { dialogManager } = await import('../src/dialogManager.js');
	(dialogManager as any).dialog = null; // it keeps the element of the previous test's page
	const mount = document.createElement('div');
	document.body.append(mount);
	const showFor = initGameAccessibilityButton(mount, { announce: () => {}, fetchImpl: server().fetchImpl });
	const button = mount.querySelector('button')!;
	assert.equal(button.hidden, true, 'nothing is offered before the game is known');
	for (const gameType of ['property', 'journey', undefined]) {
		showFor(gameType);
		assert.equal(button.hidden, true, String(gameType));
	}

	showFor('chess');
	assert.equal(button.hidden, false);
	assert.equal(button.getAttribute('aria-label'), 'Chess accessibility settings');
	button.click();
	const dialog = document.querySelector<HTMLDialogElement>('#game-dialog')!;
	assert.equal(dialog.querySelector('.dialog-title')!.textContent, 'Chess accessibility settings');
	assert.equal(dialog.querySelector('h3'), null, 'the title already says the game');
	assert.equal(dialog.querySelectorAll('input[type="radio"]').length, 2);
	[...dialog.querySelectorAll('button')].find(item => item.textContent === 'Cancel')!.click();

	showFor('property');
	assert.equal(button.hidden, true, 'the table went on to another game');
});
