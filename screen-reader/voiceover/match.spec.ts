import type { Page } from '@playwright/test';
import { startBotMatch } from '../helpers/botMatch';
import { heard } from '../helpers/speech';
import { arriveAt, expect, listen, press, readerOn, spoken, test, walkOn } from '../helpers/voiceOverTest';

// What a player on an iPhone hears depends on VoiceOver, and this is the closest a machine gets.

/** The page a phone gets: what differs is the markup and the timing, so a coarse pointer is enough. */
async function asOnAPhone(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const real = window.matchMedia.bind(window);
		window.matchMedia = query => real(query === '(pointer: coarse)' ? 'all' : query);
	});
}

test('the settings menu: it is inside the toolbar that opened it, not down by the footer', async ({ page, voiceOver }) => {
	await startBotMatch(page, 'snakes-and-ladders');
	await readerOn(page, voiceOver);
	await arriveAt(page.locator('#settings-button'), voiceOver);
	const entries = page.locator('.popup-menu [role^="menuitem"]');
	const opened = await listen(async () => {
		await press(voiceOver, 'Enter', { capture: false });
		await expect(entries.first()).toBeFocused();
	});
	// The name of the entry goes by too fast to be sampled: its shortcut is a phrase of its own.
	expect(spoken(opened)).toContain('menu item');

	// From the first entry: the rest of them, and one step more. On a Mac that one stays in the menu
	// and says where the menu is, which is what an iPhone walks out into.
	const names = await entries.evaluateAll(all => all.map(entry => entry.firstChild!.textContent!.trim().toLowerCase()));
	const walk = (await walkOn(voiceOver, names.length)).join(' ');
	expect(walk).toContain(names.at(-1));
	expect(walk).toContain('inside of a toolbar');
	expect(walk).not.toContain('powered by');
});

test('a hand of cards: a flick from the one button above them reads a card, and the next one another card', async ({ page, voiceOver }) => {
	await asOnAPhone(page);
	await startBotMatch(page, 'great-route');
	await readerOn(page, voiceOver);
	await arriveAt(page.getByRole('button', { name: 'Sort and show cards' }), voiceOver);
	expect(await heard(voiceOver)).toContain('sort and show cards');
	const names = await page.locator('.hand-card__main').evaluateAll(cards =>
		cards.map(card => card.getAttribute('aria-label')!.split('.')[0].toLowerCase()));

	const walk = (await walkOn(voiceOver, 4)).join(' ');
	expect(walk).toContain(names[0]);
	expect(walk).toContain(names[1]);
	expect(walk, 'the painted buttons are not read').not.toContain('discard');
});

for (const phone of [true, false]) test(`a question ${phone ? 'on a phone' : 'on a Mac'}: it is read when the dialog opens, and not again on the next answer`, async ({ page, voiceOver }) => {
	if (phone) await asOnAPhone(page);
	await page.goto('/gallery.html?story=dialog');
	await readerOn(page, voiceOver);
	await arriveAt(page.locator('#story-dialog-confirm'), voiceOver);
	const opened = await listen(async () => {
		await press(voiceOver, 'Enter', { capture: false });
		await expect(page.locator('#game-dialog button', { hasText: 'Confirm' })).toBeFocused();
	});
	expect(spoken(opened)).toContain('discard pile');
	const next = await listen(() => press(voiceOver, 'ArrowLeft', { capture: false }));
	expect(spoken(next)).toContain('cancel');
	expect(spoken(next)).not.toContain('discard pile');
});

for (const phone of [true, false]) test(`playing a card on a ${phone ? 'phone' : 'Mac'}: what happened is said after the card that takes the focus`, async ({ page, voiceOver }) => {
	if (phone) await asOnAPhone(page);
	await startBotMatch(page, 'great-route');
	await readerOn(page, voiceOver);
	const cards = page.locator('.hand-card');
	const count = await cards.count();
	await page.locator('.hand-panel__draw').click();
	await expect(cards).toHaveCount(count + 1);
	await page.locator(`.hand-card:not(.hand-card--unplayable)${phone ? ' .hand-card__main' : ''}`).first().focus();

	const said = await listen(async () => {
		await press(voiceOver, 'Enter', { capture: false });
		await expect(cards).toHaveCount(count);
	});
	const story = said.findIndex(s => s.phrase.includes('driving ace'));
	expect(story, 'the story of the move is heard').toBeGreaterThanOrEqual(0);
	const label = await page.locator('.hand-panel__list :focus').getAttribute('aria-label');
	const next = label!.split('.')[0].toLowerCase();
	expect(spoken(said.slice(0, story)), 'the next card comes first').toContain(next);
	expect(spoken(said.slice(story + 1)), 'and does not come back over it').not.toContain(next);
});
