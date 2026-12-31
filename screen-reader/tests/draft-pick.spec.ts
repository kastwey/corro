import { startBotMatch } from '../helpers/botMatch';
import { test, expect } from '../helpers/nvdaTest';
import { heard } from '../helpers/speech';
import { bringWindowToFront } from '../helpers/windowFocus';

test('draft: NVDA hears what is missing to order two tapas, then the order', async ({ page, nvda }) => {
	await startBotMatch(page, 'grand-tapas-feast');
	expect((await page.request.post('/e2e/reset')).ok()).toBe(true);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();

	const cards = page.locator('.hand-card');
	await cards.first().focus();
	await nvda.press('Control+Space');
	await nvda.press('Space');
	await nvda.press('ArrowDown');
	await expect(cards.nth(1)).toBeFocused();
	await nvda.press('Space');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	expect(await heard(nvda)).toContain('you need serving tongs waiting on your table');

	await nvda.press('Space');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	expect(await heard(nvda)).toContain('you order');
});
