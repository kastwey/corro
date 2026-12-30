import { startBotMatch } from '../helpers/botMatch';
import { test, expect } from '../helpers/nvdaTest';
import { heard } from '../helpers/speech';
import { bringWindowToFront } from '../helpers/windowFocus';

test('property actions: NVDA hears menu actions, focus return and the roll', async ({ page, nvda }) => {
	await startBotMatch(page, 'galactic-empire');
	const reset = await page.request.post('/e2e/reset');
	expect(reset.ok()).toBe(true);
	const dice = await page.request.post('/e2e/random', { data: { values: [1, 2] } });
	expect(dice.ok()).toBe(true);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();

	const opener = page.locator('#more-game-actions');
	await opener.focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.perform(nvda.keyboardCommands.reportCurrentFocus);
	expect(await heard(nvda)).toContain('more game actions');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const roll = page.getByRole('menuitem', { name: 'Roll dice' });
	await expect(roll).toBeFocused();
	expect(await heard(nvda)).toContain('roll dice');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Escape');
	await expect(opener).toBeFocused();
	expect(await heard(nvda)).toContain('more game actions');

	await nvda.press('Enter');
	await expect(roll).toBeFocused();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('[data-action-id="buyProperty"]')).toBeVisible();
	expect(await heard(nvda)).toContain('you rolled');
	await expect(opener).toBeFocused();
});