import { test, expect } from '../helpers/nvdaTest';
import { openStory } from '../helpers/galleryStory';
import { heard, NVDA } from '../helpers/speech';

test('popup menu: a menu, its submenu, a refused entry with its reason, and the way back', async ({ page, nvda }) => {
	await openStory(page, nvda, 'popup-menu', '#story-menu-opener');
	expect(await heard(nvda), 'the opener is a button').toMatch(NVDA.button);
	expect(await heard(nvda)).toContain('open menu');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const opened = await heard(nvda);
	expect(opened).toContain('rename');
	expect(opened, 'the entry is counted inside a menu').toMatch(NVDA.position(1, 4));

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	const onSubmenuEntry = await heard(nvda);
	expect(onSubmenuEntry).toContain('sort by');
	expect(onSubmenuEntry, 'an entry that opens a submenu says so').toMatch(NVDA.submenu);

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	const onRefused = await heard(nvda);
	expect(onRefused).toContain('build a house');
	expect(onRefused, 'a refused entry is unavailable, never gone').toMatch(NVDA.unavailable);
	expect(onRefused, 'the described-by reason is read with the entry').toContain('own every square');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	expect(await heard(nvda), 'activating the refused entry speaks its reason through the live log')
		.toContain('own every square of the group first');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowUp');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowRight');
	const inSubmenu = await heard(nvda);
	expect(inSubmenu).toContain('name');
	expect(inSubmenu, 'the submenu is a set with one option checked').toMatch(NVDA.checked);
	expect(inSubmenu).toMatch(NVDA.position(1, 2));

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	const onPrice = await heard(nvda);
	expect(onPrice).toContain('price');
	expect(onPrice).toMatch(NVDA.notChecked);

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Escape');
	await nvda.press('Escape');
	const back = await heard(nvda);
	expect(back, 'Escape twice returns to the opener').toContain('open menu');
	expect(back).toMatch(NVDA.button);
});
