import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** Ana against a bot in a real match of one board, up to its first turn. */
export async function startBotMatch(page: Page, board: string) {
	await page.goto('/');
	// The home buttons render before the lobby has registered their event handlers.
	await expect(page.locator('#your-games-empty, #your-games-list li').first()).toBeVisible();
	await page.locator('#go-create-btn').click();
	await page.locator('#board-selector').click();
	await page.locator(`#board-listbox [data-item-id="${board}"]`).click();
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
	await expect(page.locator('#more-game-actions')).toBeVisible();
}
