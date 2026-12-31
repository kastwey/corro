import { startBotMatch } from '../helpers/botMatch';
import { expect, listen, press, readerOn, spoken, test } from '../helpers/voiceOverTest';

test('a pick on a phone: the order is heard, although the card changes its name under the cursor', async ({ page, voiceOver }) => {
	await page.addInitScript(() => {
		const real = window.matchMedia.bind(window);
		window.matchMedia = query => real(query === '(pointer: coarse)' ? 'all' : query);
	});
	await startBotMatch(page, 'grand-tapas-feast');
	await readerOn(page, voiceOver);
	const card = page.locator('.hand-card__main').first();
	await card.focus();
	const said = await listen(async () => {
		await press(voiceOver, 'Enter', { capture: false });
		await expect(page.locator('.hand-card__main[aria-label*="your current pick"]')).toHaveCount(1);
	});
	expect(spoken(said)).toContain('you order');
});
