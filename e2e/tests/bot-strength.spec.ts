// bot-strength.spec.ts — seating a bot whose strength the host chooses.
//
// Only a family whose package declares a `botStrength` grows the extra field; what the dialog is
// for everybody else is table.spec.ts. No engine is involved here: this is the table's side of it,
// up to the roster saying which strength was seated.

import { test, expect } from '../helpers/test';
import type { Locator, Page, TestInfo } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { appI18n, createGame, newPlayerPage } from '../helpers/game';

const BOARD = 'classic-chess';
const labels = appI18n('es').lobby;

/** The strings under test with their blanks filled, straight from the shipped locale. */
const worded = (text: string, vars: Record<string, string | number>) =>
	text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name]));

async function reviewThemes(page: Page, dialog: Locator, testInfo: TestInfo, name: string): Promise<void> {
	for (const theme of ['light', 'dark']) {
		await page.locator('html').evaluate((html, value) => html.setAttribute('data-theme', value), theme);
		await flushAxeAudit(page);
		await testInfo.attach(`${name}-${theme}`, { body: await dialog.screenshot(), contentType: 'image/png' });
	}
}

test('the host seats a bot at the strength they typed, and a wrong one is explained', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', BOARD);
	const chair = ana.locator('#table-add-bot');
	await chair.press('Enter');

	const dialog = ana.getByRole('dialog', { name: labels.botStrengthTitle });
	const name = dialog.getByRole('textbox', { name: labels.botNameLabel });
	const strength = dialog.getByRole('spinbutton', { name: labels.botStrengthLabel });
	await expect(name).toBeFocused();
	await expect(strength).toHaveValue('1200');
	await expect(strength).toHaveAccessibleDescription(/400.*3190.*1320/);
	await reviewThemes(ana, dialog, testInfo, 'bot-strength');

	await name.fill('Ada');
	await ana.keyboard.press('Tab'); // the hat
	await ana.keyboard.press('Tab');
	await expect(strength).toBeFocused();
	await strength.fill('5000');
	await ana.keyboard.press('Enter');
	const refusal = worded(labels.botStrengthRange, { min: 400, max: 3190 });
	await expect(dialog.getByRole('alert')).toHaveText(refusal);
	await expect(strength).toBeFocused();
	await expect(strength).toHaveAttribute('aria-invalid', 'true');
	await expect(strength).toHaveAccessibleDescription(new RegExp(`^${refusal}`));
	await reviewThemes(ana, dialog, testInfo, 'bot-strength-refused');

	await strength.fill('1850');
	await expect(dialog.getByRole('alert')).toBeHidden();
	await ana.keyboard.press('ArrowUp');
	await expect(strength).toHaveValue('1860');
	await ana.keyboard.press('Enter');
	await expect(dialog).toBeHidden();

	const seated = worded(labels.playerBotElo, { elo: 1860 });
	const row = ana.locator('#table-players .player-item').filter({ hasText: 'Ada' });
	await expect(row).toContainText(seated);
	await expect(row).toHaveAttribute('aria-label', new RegExp(`${seated.replace(/[()]/g, '\\$&')}\\.$`));

	// Sent away and seated again: the table remembers how strong the last one was.
	await row.locator('.player-item__remove-bot').dispatchEvent('click');
	await expect(chair).toBeVisible();
	await chair.press('Enter');
	await expect(strength).toHaveValue('1860');

	// Below what the engine measures, the roster calls the number what it is: approximate.
	await strength.fill('1310');
	await ana.keyboard.press('Enter');
	await expect(dialog).toBeHidden();
	const approximate = worded(labels.playerBotEloApproximate, { elo: 1310 });
	const weak = ana.locator('#table-players .player-item').nth(1);
	await expect(weak).toContainText(approximate);
	await expect(weak).toHaveAttribute('aria-label', new RegExp(`${approximate.replace(/[()]/g, '\\$&')}\\.$`));
	await flushAxeAudit(ana);
	await weak.locator('.player-item__remove-bot').dispatchEvent('click');
	await expect(chair).toBeVisible();
	await chair.press('Enter');
	await expect(strength).toHaveValue('1310');
	await ana.keyboard.press('Escape');
	await expect(chair).toBeFocused();
});

for (const viewport of [{ width: 393, height: 851 }, { width: 740, height: 360 }]) {
	test(`the strength fits a phone of ${viewport.width} by ${viewport.height}`, async ({ browser }, testInfo) => {
		const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport });
		await createGame(ana, 'Ana', BOARD);
		await ana.locator('#table-add-bot').tap();
		const dialog = ana.getByRole('dialog', { name: labels.botStrengthTitle });
		await expect(dialog).toBeVisible();
		const strength = dialog.locator('#bot-strength-input');
		await strength.fill('1205');
		const add = dialog.getByRole('button', { name: labels.botNameAdd, exact: true });
		await add.tap();
		await expect(dialog.getByRole('alert')).toHaveText(
			worded(labels.botStrengthStep, { step: 10, lower: 1200, upper: 1210 }));
		await reviewThemes(ana, dialog, testInfo, `bot-strength-${viewport.width}`);

		// Everything can be scrolled into view, nothing sideways, and every target is big enough.
		for (const control of [dialog.locator('#bot-name-random'), strength, add]) {
			await control.scrollIntoViewIfNeeded();
			const box = (await control.boundingBox())!;
			expect(box.height).toBeGreaterThanOrEqual(24);
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
		}
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
	});
}
