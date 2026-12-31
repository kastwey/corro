import { startBotMatch } from '../helpers/botMatch';
import { expect, listen, press, readerOn, spoken, test } from '../helpers/voiceOverTest';

test('a pick on a phone: the order is heard, although the tray changes at once', async ({ page, voiceOver }) => {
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
		// The bot has already picked, so the tray passes as soon as the order is in.
		await expect(page.locator('.hand-card:not(.hand-card--info)')).toHaveCount(9);
	});
	expect(spoken(said)).toContain('you order');
});

test('the end of a round: VoiceOver lands on its screen, hears the results, and Ready leads to the new hand', async ({ page, voiceOver }) => {
	await startBotMatch(page, 'grand-tapas-feast');
	await readerOn(page, voiceOver);
	const cards = page.locator('.hand-card:not(.hand-card--info)');
	for (let left = 10; left > 1; left--) {
		await expect(cards).toHaveCount(left);
		await cards.first().locator('[data-focus-id="play"]').dispatchEvent('click');
	}
	await expect(cards).toHaveCount(1);
	expect((await page.request.post('/e2e/round-break/60')).ok()).toBe(true);
	const results = page.getByRole('dialog', { name: 'End of round 1' });
	const opening = spoken(await listen(async () => {
		await cards.first().locator('[data-focus-id="play"]').dispatchEvent('click');
		await expect(results.getByRole('heading')).toBeFocused();
	}, 12_000));
	expect(opening).toContain('end of round 1');
	expect(opening).toContain('you score');

	const start = spoken(await listen(async () => {
		await results.getByRole('button', { name: 'Ready' }).dispatchEvent('click');
		await expect(results).toHaveCount(0);
		await expect(page.locator('.hand-card:focus-within')).toHaveCount(1);
	}, 10_000));
	expect(start).toContain('round 2');
});
