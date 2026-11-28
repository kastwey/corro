import { test, expect } from '../helpers/nvdaTest';
import { openStory } from '../helpers/galleryStory';
import { heard, NVDA } from '../helpers/speech';

test('toolbar: a tool bar whose refused action is unavailable and explains itself', async ({ page, nvda }) => {
	// Start outside the toolbar. Reporting an already-focused button won't repeat the
	// toolbar context; NVDA speaks that context when Tab actually enters the toolbar.
	await openStory(page, nvda, 'toolbar', '#gallery-stories li:last-child a');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Tab');
	await expect(page.getByRole('button', { name: 'Roll the dice' })).toBeFocused();
	const arrival = await heard(nvda);
	expect(arrival, 'entering says tool bar, which is what makes the arrows mean something').toMatch(NVDA.toolbar);
	expect(arrival).toContain('turn actions');
	expect(arrival).toContain('roll the dice');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowRight');
	const onBuy = await heard(nvda);
	expect(onBuy).toContain('buy');
	expect(onBuy).toMatch(NVDA.unavailable);
	expect(onBuy).toContain('not standing on a square for sale');
});
