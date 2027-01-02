import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** Ana sits down at a new table for one board, still alone. */
export async function openTable(page: Page, board: string) {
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
}

/** Ana against a bot in a real match of one board, up to its first turn. */
export async function startBotMatch(page: Page, board: string) {
	await openTable(page, board);
	await page.locator('#table-add-bot').click();
	const bot = page.locator('dialog.dialog-bot-name');
	await bot.locator('#bot-name-input').fill('Berto');
	await bot.locator('.btn-primary').click();
	await expect(page.locator('#table-players')).toContainText('Berto');
	await page.locator('#table-start-btn').click();
	await expect(page.locator('#more-game-actions')).toBeVisible();
}

/** Ana against Berto, who has a window of their own, for the boards where no bot can sit. */
export async function startRivalMatch(page: Page, board: string): Promise<Page> {
	await openTable(page, board);
	const code = (await page.locator('#table-code').textContent())!.trim();
	const context = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, locale: 'en-US', reducedMotion: 'reduce' });
	const rival = await context.newPage();
	await rival.goto('/');
	await expect(rival.locator('#your-games-empty, #your-games-list li').first()).toBeVisible();
	await rival.locator('#go-join-btn').click();
	await rival.locator('#lobby-code-input').fill(code);
	await rival.locator('#validate-code-button').click();
	await rival.locator('#player-name-step2').fill('Berto');
	await rival.locator('#join-token-list input.token-radio:not([data-taken])').first().dispatchEvent('click');
	await rival.locator('#join-final-button').click();
	await expect(page.locator('#table-players')).toContainText('Berto');
	await page.locator('#table-start-btn').click();
	for (const seat of [page, rival]) await expect(seat.locator('#more-game-actions')).toBeVisible();
	// The reader is sent to its window by the title.
	await rival.evaluate(() => { document.title = 'Rival'; });
	return rival;
}
