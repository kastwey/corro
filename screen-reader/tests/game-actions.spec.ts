import type { Page } from '@playwright/test';
import { startBotMatch } from '../helpers/botMatch';
import { test, expect } from '../helpers/nvdaTest';
import { heard } from '../helpers/speech';
import { bringWindowToFront } from '../helpers/windowFocus';

// "More game actions" outside property and chess: a board whose turn is one roll, and a hand of
// cards. Both are heard in the real match, since what matters is the voice after the menu closes.

async function readerOn(page: Page, nvda: { navigateToWebContent(): Promise<void> }): Promise<void> {
	expect((await page.request.post('/e2e/reset')).ok()).toBe(true);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();
}

test('track actions: NVDA hears the menu, the focus return and the roll', async ({ page, nvda }) => {
	await startBotMatch(page, 'snakes-and-ladders');
	await readerOn(page, nvda);
	expect((await page.request.post('/e2e/random', { data: { values: [3] } })).ok()).toBe(true);
	const opener = page.locator('#more-game-actions');
	await opener.focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const roll = page.getByRole('menuitem', { name: 'Roll dice' });
	await expect(roll).toBeFocused();
	expect(await heard(nvda)).toContain('roll dice');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Escape');
	await expect(opener).toBeFocused();
	expect(await heard(nvda)).toContain('more game actions');

	await nvda.press('Enter');
	await expect(roll).toBeFocused();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('.track-cell[data-square="3"] .track-piece')).toHaveCount(1);
	expect(await heard(nvda)).toContain('you roll a 3');
	await expect(opener).toBeFocused();
});

test('track ladder: NVDA hears the whole climb while the piece moves', async ({ page, nvda }) => {
	await startBotMatch(page, 'snakes-and-ladders');
	// The suite turns motion off; here the climb has to be heard with the piece on its way.
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await readerOn(page, nvda);
	expect((await page.request.post('/e2e/random', { data: { values: [4] } })).ok()).toBe(true);
	await page.locator('[data-action-id="rollDice"]').dispatchEvent('click');
	// Looked at on every frame, since a hop lasts 200 ms and a locator polls more slowly than that.
	// From square 1, three hops are left before the climb.
	await page.waitForFunction(() => document.querySelector('.track-cell[data-square="1"] .track-piece'));

	// The climb is said by itself, once the die has been counted. Guidepup keeps only what is said
	// in the wake of a key, so it arrives while NVDA reads the focus.
	await nvda.clearSpokenPhraseLog();
	await nvda.perform(nvda.keyboardCommands.reportCurrentFocus);
	expect(await heard(nvda)).toContain('you find a ladder and climb from square 4 to 14');
	await expect(page.locator('.track-cell[data-square="14"] .track-piece')).toHaveCount(1);
});

test('hand actions: NVDA hears my status from the menu, and the way to my cards', async ({ page, nvda }) => {
	await startBotMatch(page, 'four-colours');
	await readerOn(page, nvda);
	const opener = page.locator('#more-game-actions');
	await opener.focus();
	await nvda.press('Enter');
	const status = page.locator('.popup-menu [role="menuitem"]', { hasText: 'Announce your status' });
	await expect(status).toBeVisible();
	for (let i = 0; i < 12 && !(await status.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	await expect(status).toBeFocused();
	expect(await heard(nvda)).toMatch(/\b\d+ of \d+\b/);

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(opener).toBeFocused();
	expect(await heard(nvda)).toMatch(/cards/);

	await nvda.press('Enter');
	const hand = page.locator('.popup-menu [role="menuitem"]', { hasText: 'Move focus to my hand' });
	for (let i = 0; i < 12 && !(await hand.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	const card = page.locator('.hand-card:not(.hand-card--info)').first();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(card).toBeFocused();
	const name = (await card.getAttribute('aria-label'))!.split('.')[0].toLowerCase();
	expect(await heard(nvda)).toContain(name);
});
