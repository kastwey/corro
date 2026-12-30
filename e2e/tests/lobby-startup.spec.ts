// lobby-startup.spec.ts — the home page is usable before it has finished loading, so whatever
// finishes later must leave the player where they are.

import { test, expect, type Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { appI18n, createGame, gotoLobbyHome, newPlayerPage } from '../helpers/game';

const es = appI18n('es').lobby;

/** Opens the lobby with its games held back, and returns what lets them through. */
async function openWhileLoading(page: Page, url = '/'): Promise<() => Promise<void>> {
	let release = () => {};
	const held = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/api/packages/shipped', async route => {
		await held;
		await route.continue();
	});
	await page.addInitScript(() => {
		const focused: string[] = [];
		(window as any).__focused = focused;
		document.addEventListener('focusin', event => focused.push((event.target as HTMLElement).id));
	});
	const asked = page.waitForRequest('**/api/packages/shipped');
	await page.goto(url);
	await asked;
	return async () => {
		release();
		if (url !== '/') return;
		// The list of tables is the last thing the startup fills in.
		await expect(page.locator('#your-games-empty')).not.toHaveClass(/hidden/);
	};
}

const focused = (page: Page) => page.evaluate(() => (window as any).__focused as string[]);

test('the home page never moves the focus while it finishes loading', async ({ browser }) => {
	const untouched = await newPlayerPage(browser);
	await (await openWhileLoading(untouched))();
	expect(await focused(untouched), 'nobody asked for the focus').toEqual([]);

	const reading = await newPlayerPage(browser);
	const finish = await openWhileLoading(reading);
	await reading.locator('#go-join-btn').focus();
	await finish();
	await expect(reading.locator('#go-join-btn')).toBeFocused();
	expect(await focused(reading)).toEqual(['go-join-btn']);
});

test('a form opened while the page loads stays open', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	const finish = await openWhileLoading(page);
	await page.locator('#go-create-btn').click();
	const name = page.locator('#host-name');
	await name.fill('Ana');
	await finish();
	await expect(page.locator('#view-create')).toBeVisible();
	await expect(page.locator('#view-home')).toBeHidden();
	await expect(name).toBeFocused();
	await expect(name).toHaveValue('Ana');
	await expect(page.locator('#board-selector'), 'and the games have arrived').not.toHaveValue('');
});

test('an invitation link opens the join page at once, and the form when the server has answered', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });

	const berto = await newPlayerPage(browser);
	const finish = await openWhileLoading(berto, `/?code=${code}`);
	await expect(berto.locator('#join-heading')).toBeFocused();
	await expect(berto.locator('#view-home')).toBeHidden();
	await expect(berto.locator('#join-opening')).toHaveText(es.openingInvite);
	await expect(berto.locator('#lobby-code-input'), 'nothing to type').toBeHidden();
	await flushAxeAudit(berto);
	await finish();
	const name = berto.locator('#player-name-step2');
	await expect(name).toBeFocused();
	await expect(berto.locator('#join-opening')).toBeHidden();
	expect(await focused(berto), 'one move on arrival, one to the form').toEqual(['join-heading', 'player-name-step2']);
	await flushAxeAudit(berto);

	// The page behind it is the home page, and the link does not come back with it.
	await berto.locator('#join-back-btn').click();
	await expect(berto.locator('#home-heading')).toBeFocused();
	expect(new URL(berto.url()).search).toBe('');
	await berto.locator('#go-join-btn').click();
	await expect(berto.locator('#lobby-code-input')).toBeFocused();
	await flushAxeAudit(berto);
	await flushAxeAudit(ana);
});

test('an invitation left before it opens does not come after the player', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	const finish = await openWhileLoading(page, '/?code=NOSUCH');
	await page.locator('#join-back-btn').click();
	await expect(page.locator('#home-heading')).toBeFocused();
	await page.locator('#go-create-btn').click();
	await page.locator('#host-name').focus();
	await finish();
	await expect(page.locator('#board-selector')).not.toHaveValue('');
	await expect(page.locator('#host-name')).toBeFocused();
	await expect(page.locator('#error-message')).toBeEmpty();
	await flushAxeAudit(page);
});

test('an invitation interrupted by the settings waits for the player, and opens again from the history', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });
	const berto = await newPlayerPage(browser);
	const finish = await openWhileLoading(berto, `/?code=${code}`);
	const name = berto.locator('#player-name-step2');
	const inMenu = berto.locator('.popup-menu__item').first();
	await berto.locator('#settings-button').click();
	await finish();
	await expect(name).toBeVisible();
	await expect(berto.locator('#lobby-live')).toHaveText(es.gameFound);
	await expect(inMenu, 'nobody is pulled out of a menu').toBeFocused();
	await flushAxeAudit(berto);
	await berto.keyboard.press('Escape');

	await berto.locator('#join-back-btn').click();
	await expect(berto.locator('#home-heading')).toBeFocused();
	await berto.goForward();
	await expect(name).toBeFocused();
	await expect(berto.locator('#lobby-code-input')).toBeHidden();
	await flushAxeAudit(berto);
	await flushAxeAudit(ana);
});

test('a link to a seat asks before entering, and leaves nothing behind when it is not taken', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });
	const code = await ana.evaluate(() => JSON.parse(localStorage.getItem('corro_games')!)[0].rejoinCode as string);
	const other = await newPlayerPage(browser);
	await other.goto(`/?code=${code}`);
	await expect(other.locator('#rejoin-confirm-title')).toBeFocused();
	await flushAxeAudit(other);
	await other.locator('#join-back-btn').click();
	await other.locator('#go-join-btn').click();
	await expect(other.locator('#lobby-code-input')).toBeFocused();
	await expect(other.locator('#rejoin-confirm')).toBeHidden();
	await flushAxeAudit(other);
	await flushAxeAudit(ana);
});

test('an invitation that opens nothing goes home and says why', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await page.goto('/?code=NOSUCH');
	await expect(page.locator('#error-message')).toHaveText(es.errors.invalidInviteCode);
	await expect(page.locator('#view-home')).toBeVisible();
	await expect(page.locator('#view-join')).toBeHidden();
	expect(await page.evaluate(() => history.state?.lobbyView), 'not a second home page').toBeUndefined();
	expect(new URL(page.url()).search).toBe('');
	await flushAxeAudit(page);
});

test('coming home while the page loads, the tables are drawn once', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await createGame(page, 'Ana', 'classic-chess', { side: 'white' });
	const finish = await openWhileLoading(page, '/?code=NOSUCH');
	await page.locator('#join-back-btn').click();
	await expect(page.locator('#home-heading')).toBeFocused();
	const resume = page.locator('.saved-game-resume');
	await expect(resume, 'none to land on before they are known').toHaveCount(0);
	await finish();
	await expect(resume).toHaveCount(1);
	await expect(page.locator('#home-heading')).toBeFocused();
	await flushAxeAudit(page);
});

test('a server that cannot be reached does not cost the player their tables', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await createGame(page, 'Ana', 'classic-chess', { side: 'white' });
	const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('corro_games')!).length as number);
	const rows = page.locator('#your-games-list .saved-game-item');
	await page.route('**/gamehub/**', route => route.abort());
	await gotoLobbyHome(page);
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText(es.savedGames.status.unknown);
	expect(await kept()).toBe(1);
	await flushAxeAudit(page);

	await page.unroute('**/gamehub/**');
	await gotoLobbyHome(page);
	await expect(rows).toContainText(es.savedGames.status.waiting_for_players);
	await rows.locator('.saved-game-resume').click();
	await expect(page.locator('#table-view')).toBeVisible();
	await flushAxeAudit(page);
});
