import type { Page } from '@playwright/test';
import { test, expect } from '../helpers/nvdaTest';
import { heard } from '../helpers/speech';
import { bringWindowToFront } from '../helpers/windowFocus';

async function startPropertyMatch(page: Page) {
	await page.goto('/');
	// The home buttons render before the lobby has registered their event handlers.
	await expect(page.locator('#your-games-empty, #your-games-list li').first()).toBeVisible();
	await page.locator('#go-create-btn').click();
	await page.locator('#board-selector').click();
	await page.locator('#board-listbox [data-item-id="galactic-empire"]').click();
	await expect(page.locator('#create-form')).not.toHaveAttribute('aria-busy', 'true');
	await page.locator('#host-name').fill('Ana');
	await page.locator('.token-list:not(#join-token-list) input.token-radio').first().dispatchEvent('click');
	await page.locator('#create-button').click();
	await expect(page.locator('#table-code')).not.toBeEmpty();
	await page.locator('#table-add-bot').click();
	const bot = page.locator('dialog.dialog-bot-name');
	await bot.locator('#bot-name-input').fill('Berto');
	await bot.locator('.btn-primary').click();
	await expect(page.locator('#table-players')).toContainText('Berto');
	await page.locator('#table-start-btn').click();
	await expect(page.locator('#property-game-actions')).toBeVisible();
}

test('property actions: NVDA hears menu actions, focus return and the roll', async ({ page, nvda }) => {
	await startPropertyMatch(page);
	const reset = await page.request.post('/e2e/reset');
	expect(reset.ok()).toBe(true);
	const dice = await page.request.post('/e2e/random', { data: { values: [1, 2] } });
	expect(dice.ok()).toBe(true);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();

	const opener = page.locator('#property-game-actions');
	await opener.focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.perform(nvda.keyboardCommands.reportCurrentFocus);
	expect(await heard(nvda)).toContain('more game actions');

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
	await expect(page.locator('[data-action-id="buyProperty"]')).toBeVisible();
	expect(await heard(nvda)).toContain('you rolled');
	await expect(opener).toBeFocused();
});