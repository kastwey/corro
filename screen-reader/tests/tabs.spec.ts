import { test, expect } from '../helpers/nvdaTest';
import { openStory } from '../helpers/galleryStory';
import { heard, NVDA } from '../helpers/speech';

test('tabs: the strip is a tab list and the arrows select', async ({ page, nvda }) => {
	await openStory(page, nvda, 'tabs', '#story-tab-profile');
	const arrival = await heard(nvda);
	expect(arrival).toContain('profile');
	expect(arrival).toMatch(NVDA.tab);
	expect(arrival, 'the current tab is selected').toMatch(NVDA.selected);

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowRight');
	const next = await heard(nvda);
	expect(next).toContain('lobby notices');
	expect(next, 'the arrow both moves and selects').toMatch(NVDA.selected);
});
