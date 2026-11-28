import { test, expect } from '../helpers/nvdaTest';
import { openStory } from '../helpers/galleryStory';
import { heard, NVDA } from '../helpers/speech';

test('combobox: speaks the count and active suggestions without committing them', async ({ page, nvda }) => {
	await openStory(page, nvda, 'combobox', '#story-combo-input');
	expect(await heard(nvda)).toMatch(NVDA.comboBox);
	const field = page.locator('#story-combo-input');

	await nvda.clearSpokenPhraseLog();
	await nvda.type('harb');
	// The live count waits half a second for the typing to pause, then NVDA reads it — inside
	// the capture window of the typing, which closes only after a second of silence.
	expect(await heard(nvda), 'the result count is spoken after the typing pauses').toMatch(/(?:one|1) matching game/);

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	expect(await heard(nvda), 'Down speaks the match through virtual focus').toContain('harbour lights');
	await nvda.press('Enter');
	await expect(field).toHaveValue('Harbour Lights');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	expect(await heard(nvda)).toContain('ancient trails');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	const suggestion = await heard(nvda);
	expect(suggestion).toContain('capital streets');
	expect(suggestion).not.toMatch(/(?:not|un)selected|not selected/);
	await expect(field).toBeFocused();
	await expect(field).toHaveValue('Harbour Lights');

	// NVDA takes Escape for itself in automatic focus mode. Pass just that key through,
	// as a player can with NVDA+F2, to exercise the page's Escape without switching modes.
	await nvda.perform(nvda.keyboardCommands.ignoreNextKeyCombination);
	// Capturing speech would make Guidepup send Control first, using up the pass-through.
	await nvda.press('Escape', { capture: false });
	await expect(field).toHaveAttribute('aria-expanded', 'false');
	await expect(field).toBeFocused();
	await expect(field).toHaveValue('Harbour Lights');

	// Leaving the field also cancels, without needing a screen-reader command.
	await nvda.type('cap');
	await expect(field).toHaveValue('cap');
	await expect(field).toHaveAttribute('aria-expanded', 'true');
	await nvda.press('Shift+Tab');
	await expect(field).not.toBeFocused();
	await expect(field).toHaveAttribute('aria-expanded', 'false');
	await expect(field).toHaveValue('Harbour Lights');
	await nvda.press('Tab');
	await expect(field).toBeFocused();

	await nvda.press('ArrowDown');
	await nvda.press('ArrowDown');
	await nvda.press('Enter');
	await expect(field).toHaveValue('Capital Streets');
	await expect(field).toHaveAttribute('aria-expanded', 'false');
});
