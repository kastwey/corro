import { test, expect, type Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { captureScreenshot } from '../helpers/screenshot';
import {
	appI18n,
	chessSquare,
	createGame,
	expectSpoken,
	gotoLobbyHome,
	joinGame,
	newPlayerPage,
	openHeaderMenu,
	resetDice,
	startGame,
	switchTheme,
} from '../helpers/game';

/**
 * How the game is read is each player's own choice: made in the lobby or in the middle of a match,
 * kept in the browser, and carried by the account when there is one.
 */

const es = appI18n('es').accessibility;
const PHONE = { width: 360, height: 740 };

const opener = (page: Page) => page.locator('#settings-button');
const item = (page: Page) => page.getByRole('menuitem', { name: es.title, exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: es.title });
const answer = (page: Page, name: string) => dialog(page).getByRole('radio', { name });

async function signIn(page: Page, subject: string): Promise<void> {
	await page.goto(`/api/auth/signin/e2e?returnUrl=%2F&subject=${subject}`);
	await expect(page.locator('#account-bar .account-status')).toBeVisible();
}

/** Choose by keyboard and save with Enter, from wherever the button is. */
async function chooseSquareFirst(page: Page): Promise<void> {
	await opener(page).focus();
	await page.keyboard.press('Enter');
	await item(page).press('Enter');
	await expect(answer(page, es.squareReadingContent)).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(answer(page, es.squareReadingSquare)).toBeChecked();
	await page.keyboard.press('Enter');
	await expect(dialog(page)).toBeHidden();
	await expect(opener(page)).toBeFocused();
}

test.beforeEach(async () => {
	await resetDice();
});

test('without an account the choice lives in the browser, and applies in the middle of a match', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	await gotoLobbyHome(ana);

	// Leaving without saving changes nothing.
	await opener(ana).click();
	await item(ana).click();
	await expect(answer(ana, es.squareReadingContent)).toBeChecked();
	await expect(answer(ana, es.squareReadingContent)).toHaveAccessibleDescription(es.squareReadingContentHint);
	await expect(dialog(ana)).toHaveAccessibleName(es.title);
	await expect(dialog(ana).getByRole('heading', { name: es.chess })).toBeVisible();
	await expect(dialog(ana).getByRole('group', { name: es.chess }).getByRole('group', { name: es.squareReading })).toBeVisible();
	await flushAxeAudit(ana);
	const box = (await dialog(ana).boundingBox())!;
	const { width, height } = ana.viewportSize()!;
	expect(Math.abs(box.x + box.width / 2 - width / 2), 'centred across').toBeLessThan(2);
	expect(Math.abs(box.y + box.height / 2 - height / 2), 'and down').toBeLessThan(2);
	await captureScreenshot(ana, testInfo, 'settings-first-theme.png');
	await ana.keyboard.press('ArrowDown');
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(dialog(ana)).toBeHidden();
	await expect(opener(ana)).toBeFocused();
	await switchTheme(ana);
	await opener(ana).click();
	await item(ana).click();
	await expect(answer(ana, es.squareReadingContent)).toBeChecked();
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'settings-second-theme.png');
	await ana.keyboard.press('Escape');

	await chooseSquareFirst(ana);
	await expect(ana.locator('#lobby-live')).toHaveText(es.savedBrowser);

	const code = await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });
	const offered = (page: Page) => page.getByRole('menuitem', { name: es.chessTitle });
	await openHeaderMenu(ana, 'settings');
	await expect(offered(ana), 'offered while waiting too').toBeVisible();
	await ana.keyboard.press('Escape');
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	await expect(chessSquare(ana, 'e2')).toHaveAccessibleName('e2, peón blanco.');
	await expect(chessSquare(berto, 'e2'), 'the rival hears it their own way').toHaveAccessibleName('Peón blanco, e2.');

	// And back, with a piece in hand: it stays there, and every square is said the new way.
	await ana.locator('#board').focus();
	await ana.keyboard.press('ArrowUp');
	await ana.keyboard.press('Enter');
	await expect(chessSquare(ana, 'e4')).toHaveAccessibleName('e4, vacía, destino legal.');
	await openHeaderMenu(ana, 'settings');
	await offered(ana).click();
	await expect(dialog(ana), 'only this game, which the title names').toHaveAccessibleName(es.chessTitle);
	await expect(dialog(ana).getByRole('heading', { name: es.chess, exact: true })).toHaveCount(0);
	await expect(answer(ana, es.squareReadingSquare)).toBeFocused();
	await flushAxeAudit(ana);
	// Tab goes round the dialog, from the answer in force to Save and back, and never out of it.
	await ana.keyboard.press('Shift+Tab');
	await expect(dialog(ana).getByRole('button', { name: es.save })).toBeFocused();
	await ana.keyboard.press('Tab');
	await expect(answer(ana, es.squareReadingSquare)).toBeFocused();
	await ana.keyboard.press('ArrowUp');
	await dialog(ana).getByRole('button', { name: es.save }).click();
	await expectSpoken(ana, es.savedBrowser);
	await expect(ana.locator('#settings-button')).toBeFocused();
	await expect(chessSquare(ana, 'e4')).toHaveAccessibleName('Destino legal, vacía, e4.');
	await expect(chessSquare(ana, 'e2')).toHaveAccessibleName('Peón blanco, en la mano, e2.');
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('the settings of a match offer nothing for a game with nothing to choose', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', 'galactic-empire');
	const menu = await openHeaderMenu(ana, 'settings');
	await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(2);
	await expect(menu.getByRole('menuitem')).toHaveCount(0);
	await flushAxeAudit(ana);
});

test('signed in, the choice follows the player to another device', async ({ browser }) => {
	const subject = `reading-${Date.now()}`;
	const laptop = await newPlayerPage(browser);
	await signIn(laptop, subject);
	await gotoLobbyHome(laptop);
	await chooseSquareFirst(laptop);
	await expect(laptop.locator('#lobby-live')).toHaveText(es.savedAccount);
	await flushAxeAudit(laptop);

	const tablet = await newPlayerPage(browser);
	await signIn(tablet, subject);
	await gotoLobbyHome(tablet);
	await expect(async () => {
		await opener(tablet).click();
		await item(tablet).click();
		await expect(answer(tablet, es.squareReadingSquare)).toBeChecked({ timeout: 500 });
	}).toPass();
	await tablet.keyboard.press('Escape');
	await flushAxeAudit(tablet);
});

test('the choice made before signing in becomes the account’s', async ({ browser }) => {
	const subject = `adopting-${Date.now()}`;
	const page = await newPlayerPage(browser);
	await gotoLobbyHome(page);
	await chooseSquareFirst(page);
	await expect(page.locator('#lobby-live')).toHaveText(es.savedBrowser);
	const adopted = page.waitForResponse(response => response.url().endsWith('/api/auth/accessibility'));
	await signIn(page, subject);
	expect((await adopted).status()).toBe(200);
	const me = await (await page.request.get('/api/auth/me')).json();
	expect(me.user.accessibility).toEqual({ squareReading: 'Square' });
	await flushAxeAudit(page);
});

test('an account that cannot be reached is said, and the choice still applies', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await signIn(page, `unreachable-${Date.now()}`);
	await gotoLobbyHome(page);
	await page.route('**/api/auth/accessibility', route => route.abort());
	await chooseSquareFirst(page);
	await expect(page.locator('#lobby-live')).toHaveText(es.saveFailed);
	await opener(page).click();
	await item(page).click();
	await expect(answer(page, es.squareReadingSquare)).toBeChecked();
	await flushAxeAudit(page);
});

test('on a phone the button and every answer are easy to tap', async ({ browser }, testInfo) => {
	const page = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	await gotoLobbyHome(page);
	const size = async (locator: ReturnType<Page['locator']>, least: number) => {
		const box = (await locator.boundingBox())!;
		expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(least);
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
	};
	await size(opener(page), 24);
	await opener(page).tap();
	await size(item(page), 44);
	await item(page).tap();
	const answers = dialog(page).locator('.settings-choice__option');
	await expect(answers).toHaveCount(2);
	await size(answers.nth(0), 44);
	await size(answers.nth(1), 44);
	await size(dialog(page).getByRole('button', { name: es.save }), 24);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
	await flushAxeAudit(page);
	await captureScreenshot(page, testInfo, 'settings-phone.png');
	await answers.nth(1).tap();
	await dialog(page).getByRole('button', { name: es.save }).tap();
	await expect(page.locator('#lobby-live')).toHaveText(es.savedBrowser);
	await flushAxeAudit(page);
});
