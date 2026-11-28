import { test, expect } from '../helpers/nvdaTest';
import { openStory } from '../helpers/galleryStory';
import { heard, NVDA } from '../helpers/speech';

test('dialogs: a modal question is a dialog with its title, the guide reads as a document', async ({ page, nvda }) => {
	await openStory(page, nvda, 'dialog', '#story-dialog-confirm');
	expect(await heard(nvda)).toContain('discard a card');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const opened = await heard(nvda);
	expect(opened, 'a native <dialog> is announced as a dialog').toMatch(NVDA.dialog);
	expect(opened, 'the title names the dialog').toContain('discard night train');
	expect(opened, 'the described-by message is read on entry').toContain('discard pile');
	expect(opened, 'focus lands on the expected answer').toContain('confirm');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowLeft');
	expect(await heard(nvda), 'the arrows walk the answers inside the application region').toContain('cancel');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Escape');
	expect(await heard(nvda), 'Escape returns to the opener').toContain('discard a card');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Tab');
	expect(await heard(nvda)).toContain('open the guide');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const guide = await heard(nvda);
	expect(guide).toMatch(NVDA.dialog);
	expect(guide, 'the reading dialog opens on its title').toContain('how to play');

	// In a document, Down reads the next line: NVDA is in browse mode, not stuck in focus mode.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	await nvda.press('ArrowDown');
	expect(await heard(nvda), 'browse mode walks the guide text').toContain('move your token');
});
