import type { Page } from '@playwright/test';
import { startBotMatch } from '../helpers/botMatch';
import { heard } from '../helpers/speech';
import { expect, listen, press, readerOn, test } from '../helpers/voiceOverTest';

// What a player on an iPhone hears depends on VoiceOver, and this is the closest a machine gets.

/** The page a phone gets: what differs is the markup and the timing, so a coarse pointer is enough. */
async function asOnAPhone(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const real = window.matchMedia.bind(window);
		window.matchMedia = query => real(query === '(pointer: coarse)' ? 'all' : query);
	});
}

test('the settings menu: after its last entry comes what is next on screen, not the footer', async ({ page, voiceOver }) => {
	await startBotMatch(page, 'snakes-and-ladders');
	await readerOn(page, voiceOver);
	const opener = page.locator('#settings-button');
	await opener.focus();
	await voiceOver.clearSpokenPhraseLog();
	await press(voiceOver, 'Enter');
	const entries = page.locator('.popup-menu [role^="menuitem"]');
	await expect(entries.first()).toBeFocused();
	expect(await heard(voiceOver)).toContain((await entries.first().innerText()).trim().toLowerCase());

	await voiceOver.clearSpokenPhraseLog();
	for (let i = await entries.count(); i > 0; i--) await voiceOver.next();
	console.log(`[VoiceOver] walk: ${await heard(voiceOver)}`);
	expect(await heard(voiceOver)).not.toContain('powered by');
});

test('a hand of cards: each card is one button named after it', async ({ page, voiceOver }) => {
	await asOnAPhone(page);
	await startBotMatch(page, 'great-route');
	await readerOn(page, voiceOver);
	const card = page.locator('.hand-card__main').first();
	const name = (await card.getAttribute('aria-label'))!.split('.')[0].toLowerCase();
	const said = await listen(() => card.focus());
	expect(said.map(s => s.phrase).join(' ')).toContain(name);
});

for (const phone of [true, false]) {
	test(`playing a card ${phone ? 'on a phone' : 'on a computer'}: what happened is heard, and nothing cuts it`, async ({ page, voiceOver }) => {
		if (phone) await asOnAPhone(page);
		await startBotMatch(page, 'great-route');
		await readerOn(page, voiceOver);
		const cards = page.locator('.hand-card');
		const count = await cards.count();
		await page.locator('.hand-panel__draw').click();
		await expect(cards).toHaveCount(count + 1);
		const playable = page.locator('.hand-card:not(.hand-card--unplayable)').first();
		await (phone ? playable.locator('.hand-card__main') : playable).focus();
		await voiceOver.clearSpokenPhraseLog();

		const said = await listen(async () => {
			await press(voiceOver, 'Enter', { capture: false });
			await expect(cards).toHaveCount(count);
		});
		const story = said.findIndex(s => s.phrase.includes('driving ace'));
		expect(story, 'the story of the move is heard').toBeGreaterThanOrEqual(0);
		const label = await page.locator('.hand-panel__list :focus').getAttribute('aria-label');
		const next = label!.split('.')[0].toLowerCase();
		expect(said.slice(story + 1).map(s => s.phrase).join(' '), 'the next card does not talk over it').not.toContain(next);
	});
}
