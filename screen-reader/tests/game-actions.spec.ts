import type { Page } from '@playwright/test';
import { startBotMatch, startRivalMatch } from '../helpers/botMatch';
import { test, expect } from '../helpers/nvdaTest';
import { heard, heardDuring, NVDA } from '../helpers/speech';
import { bringWindowToFront } from '../helpers/windowFocus';

// "More game actions" outside property and chess: a board whose turn is one roll, and a hand of
// cards. Both are heard in the real match, since what matters is the voice after the menu closes.

async function readerOn(page: Page, nvda: { navigateToWebContent(): Promise<void> }): Promise<void> {
	expect((await page.request.post('/e2e/reset')).ok()).toBe(true);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();
}

test('track actions: NVDA hears the menu, the focus return and the roll', async ({ page, nvda }) => {
	await startBotMatch(page, 'snakes-and-ladders');
	await readerOn(page, nvda);
	expect((await page.request.post('/e2e/random', { data: { values: [3] } })).ok()).toBe(true);
	const opener = page.locator('#more-game-actions');
	await opener.focus();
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
	await expect(page.locator('.track-cell[data-square="3"] .track-piece')).toHaveCount(1);
	expect(await heard(nvda)).toContain('you roll a 3');
	await expect(opener).toBeFocused();

	// The same line, looked up afterwards: read in the list, and said again from it.
	await nvda.press('Enter');
	const last = page.locator('.popup-menu [role="menuitem"]', { hasText: 'Last announcements' });
	await expect(last).toBeVisible();
	for (let i = 0; i < 12 && !(await last.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	await nvda.press('Enter');
	const line = page.locator('.popup-menu [role="menuitem"]', { hasText: 'You roll a 3' }).first();
	await expect(line).toBeVisible();
	await nvda.clearSpokenPhraseLog();
	for (let i = 0; i < 12 && !(await line.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	await expect(line).toBeFocused();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	expect(await heard(nvda)).toContain('you roll a 3');
	await expect(opener).toBeFocused();
});

test('track ladder: NVDA hears the roll and then the whole climb while the piece moves', async ({ page, nvda }) => {
	await startBotMatch(page, 'snakes-and-ladders');
	// The suite turns motion off; here the climb has to be heard with the piece on its way.
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await readerOn(page, nvda);
	expect((await page.request.post('/e2e/random', { data: { values: [4] } })).ok()).toBe(true);
	const spoken = await heardDuring(nvda, async () => {
		await page.locator('[data-action-id="rollDice"]').dispatchEvent('click');
		await expect(page.locator('.track-cell[data-square="14"] .track-piece')).toHaveCount(1);
	});
	expect(spoken).toMatch(/you roll a 4\. you advance to square 4.*you find a ladder and climb from square 4 to 14/);
});

test('race choice: NVDA hears the roll once and then the question, and the menu says where the pieces are', async ({ page, nvda }) => {
	const rival = await startRivalMatch(page, 'galactic-race');
	await readerOn(page, nvda);
	const roll = page.locator('[data-action-id="rollDice"]');
	// Two pieces out on the same square, with the rival rolling a 1 in between: a barrier.
	expect((await page.request.post('/e2e/random', { data: { values: [5, 1, 5, 1, 2] } })).ok()).toBe(true);
	const pieces = page.locator('.race-cell[data-square="5"] .race-piece');
	for (const out of [1, 2]) {
		await expect(roll).toBeVisible();
		await roll.dispatchEvent('click');
		await expect(pieces).toHaveCount(out);
		await rival.locator('[data-action-id="rollDice"]').dispatchEvent('click');
	}
	await expect(roll).toBeVisible();

	const opener = page.locator('#more-game-actions');
	await opener.focus();
	await nvda.press('Enter');
	const where = page.locator('.popup-menu [role="menuitem"]', { hasText: 'Where the pieces are' });
	await expect(where).toBeVisible();
	for (let i = 0; i < 12 && !(await where.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	expect(await heard(nvda)).toMatch(/square 5 of 68.*ana's barrier/);
	await nvda.press('Escape');
	await nvda.press('Escape');

	const dialog = page.locator('.dialog-race-choice');
	await expect(roll).toBeVisible();
	const spoken = await heardDuring(nvda, async () => {
		await roll.dispatchEvent('click');
		await expect(dialog.locator('.dialog-buttons button').first()).toBeFocused();
	});
	expect(spoken).toMatch(/you roll a 2.*choose which piece moves 2/);
	expect(spoken.match(/you roll a 2/g), 'the dialog does not repeat what NVDA has just said').toHaveLength(1);
});

test('hand actions: NVDA hears my status from the menu, and the way to my cards', async ({ page, nvda }) => {
	await startBotMatch(page, 'four-colours');
	await readerOn(page, nvda);
	const opener = page.locator('#more-game-actions');
	await opener.focus();
	await nvda.press('Enter');
	const status = page.locator('.popup-menu [role="menuitem"]', { hasText: 'Announce your status' });
	await expect(status).toBeVisible();
	for (let i = 0; i < 12 && !(await status.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	await expect(status).toBeFocused();
	expect(await heard(nvda)).toMatch(/\b\d+ of \d+\b/);

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(opener).toBeFocused();
	expect(await heard(nvda)).toMatch(/cards/);

	await nvda.press('Enter');
	const hand = page.locator('.popup-menu [role="menuitem"]', { hasText: 'Move focus to my hand' });
	for (let i = 0; i < 12 && !(await hand.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	const card = page.locator('.hand-card:not(.hand-card--info)').first();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(card).toBeFocused();
	const name = (await card.getAttribute('aria-label'))!.split('.')[0].toLowerCase();
	expect(await heard(nvda)).toContain(name);
});

test('touch hand: NVDA hears each card as one button, and why the one just activated stays', async ({ page, nvda }) => {
	// The hand a phone gets: what differs is the markup, so a coarse pointer is all it takes.
	await page.addInitScript(() => {
		const real = window.matchMedia.bind(window);
		window.matchMedia = query => real(query === '(pointer: coarse)' ? 'all' : query);
	});
	await startBotMatch(page, 'great-route');
	await readerOn(page, nvda);
	const view = page.getByRole('button', { name: 'Sort and show cards' });
	await view.focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('.popup-menu [role="menuitem"]').first()).toBeFocused();
	const orders = await heard(nvda);
	expect(orders, 'the orders wait in one menu, which says the one in force').toContain('sort by. now');
	expect(orders).toMatch(NVDA.submenu);
	await nvda.press('Escape');
	await expect(view).toBeFocused();

	const stuck = page.locator('.hand-card--unplayable .hand-card__main').first();
	const count = await page.locator('.hand-card').count();
	await stuck.focus();
	await nvda.clearSpokenPhraseLog();
	// The log keeps what a key caused, not a focus moved by the page: ask for the card.
	await nvda.perform(nvda.keyboardCommands.reportCurrentFocus);
	const name = (await stuck.getAttribute('aria-label'))!.split('.')[0].toLowerCase();
	const spoken = await heard(nvda);
	expect(spoken).toContain(name);
	expect(spoken).toContain('button');
	expect(spoken, 'the painted buttons are not read').not.toContain('discard');

	// The first turn starts with a draw, so the answer is that, and the card stays.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	expect(await heard(nvda)).toContain('draw a card first');
	await expect(stuck).toBeFocused();
	await expect(page.locator('.hand-card')).toHaveCount(count);
});

test('end of a round: NVDA lands on the results, reads them at its own pace, and Ready starts the next round', async ({ page, nvda }) => {
	await startBotMatch(page, 'grand-tapas-feast');
	await readerOn(page, nvda);
	const cards = page.locator('.hand-card:not(.hand-card--info)');
	await expect(cards).toHaveCount(10);
	for (let left = 9; left > 0; left--) {
		await cards.first().locator('[data-focus-id="play"]').dispatchEvent('click');
		await expect(cards).toHaveCount(left);
	}
	expect((await page.request.post('/e2e/round-break/60')).ok()).toBe(true);
	const results = page.getByRole('dialog', { name: 'End of round 1' });
	const opening = await heardDuring(nvda, async () => {
		await cards.first().locator('[data-focus-id="play"]').dispatchEvent('click');
		await expect(results.getByRole('heading')).toBeFocused();
	});
	expect(opening).toContain('end of round 1');
	expect(opening).toMatch(/round 1: you score/);
	expect(opening, 'the next round is not announced yet').not.toContain('round 2:');

	await nvda.press('Tab');
	const ready = results.getByRole('button', { name: 'Ready' });
	await expect(ready).toBeFocused();
	const start = await heardDuring(nvda, async () => {
		await ready.dispatchEvent('click');
		await expect(results).toHaveCount(0);
		await expect(page.locator('.hand-card:focus-within')).toHaveCount(1);
	});
	expect(start).toMatch(/round 2: 10 .*dealt/);
	await expect(cards).toHaveCount(10);
});

test('bomb picker: NVDA hears that leaving it hides nothing, and the draw asks again', async ({ page, nvda }) => {
	// The deck of the test server is not shuffled: the first card drawn is the bomb.
	await startBotMatch(page, 'the-mine');
	await readerOn(page, nvda);
	await page.locator('.hand-card:not(.hand-card--info)').first().focus();
	await nvda.press('Space');
	const top = page.getByRole('menuitem', { name: 'On top (drawn next)' });
	await expect(top).toBeFocused();

	const left = await heardDuring(nvda, async () => {
		await page.keyboard.press('Escape');
		await expect(top).toHaveCount(0);
	});
	expect(left).toContain('the bomb still has no place');

	const again = await heardDuring(nvda, async () => {
		await page.keyboard.press('Space');
		await expect(top).toBeFocused();
	});
	expect(again).toContain('where do you hide the bomb');
	await nvda.press('Enter');
	await expect(page.locator('.hand-panel__draw')).toHaveText('Draw a card');
});

test('coup fourré: NVDA hears the attack with no hint, and then what the answer from the hand does', async ({ page, nvda }) => {
	// A deck of the tests: Ana holds the immunity and Berto the attack. Berto is a person here, who attacks
	// once Ana is on the next card: a bot of the tests plays within the moment the focus takes to move.
	const berto = await startRivalMatch(page, 'coup-at-once');
	await readerOn(page, nvda);
	const turn = page.locator('#turn-indicator .turn-indicator__name');
	const card = (name: string, of = page) => of.locator('.hand-card', { hasText: name });
	await page.locator('.hand-panel__draw').dispatchEvent('click');
	await expect(page.locator('.hand-card')).toHaveCount(3);
	await card('50 kilometres').locator('[data-focus-id="play"]').dispatchEvent('click');
	await expect(turn).toHaveText('Berto');
	await expect(page.locator('.hand-card')).toHaveCount(2);
	await expect(page.locator('.hand-card:focus')).toHaveCount(1);
	await berto.locator('.hand-panel__draw').dispatchEvent('click');
	await expect(berto.locator('.hand-card')).toHaveCount(3);
	const attacked = await heardDuring(nvda, async () => {
		await card('Flat tyre', berto).locator('[data-focus-id="play"]').dispatchEvent('click');
		await expect(turn).toHaveText('Ana');
	});
	expect(attacked).toContain('berto attacks ana');
	expect(attacked).toContain('flat tyre');
	expect(attacked).not.toMatch(/immunity|coup/);
	await expect(page.locator('dialog[open]')).toHaveCount(0);

	const answer = card('Solid wheel').first();
	await answer.focus();
	const answered = await heardDuring(nvda, async () => {
		await page.keyboard.press('Enter');
		await expect(answer).toHaveCount(0);
	});
	expect(answered).toContain('you cancel berto');
	expect(answered).toContain('you replace the immunity with');
	expect(answered).toContain('now draw to start your turn');
});

test('drawn card: NVDA hears that it waits for an answer, and my status says so again', async ({ page, nvda }) => {
	// A deck of the tests: the first card drawn is a red 9 and there is a red 3 on the table.
	await startBotMatch(page, 'one-play-match');
	await readerOn(page, nvda);
	await page.locator('.hand-card').first().focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Space');
	await expect(page.locator('.hand-panel__draw')).toHaveText('Keep the card and pass');
	expect(await heard(nvda)).toContain('enter plays it, space keeps it');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('s');
	expect(await heard(nvda)).toContain('deciding whether to play red 9');
});

test('exploding hand: NVDA hears the bomb, where it goes, and who pays an attack', async ({ page, nvda }) => {
	await startBotMatch(page, 'the-mine');
	await readerOn(page, nvda);
	const card = page.locator('.hand-card').first();
	await card.focus();
	const drawn = await heardDuring(nvda, async () => {
		await page.keyboard.press('Space');
		await expect(page.locator('.popup-menu [role="menuitem"]').first()).toBeFocused();
	});
	expect(drawn).toContain('cut the fuse in time');
	expect(drawn).toContain('where do you hide the bomb');

	// At the bottom, so that the bot meets no bomb and the turn comes back.
	const bottom = page.locator('.popup-menu [role="menuitem"]', { hasText: 'At the very bottom' });
	for (let i = 0; i < 3 && !(await bottom.evaluate(el => el === document.activeElement)); i++) await nvda.press('ArrowDown');
	await expect(bottom).toBeFocused();
	const hidden = await heardDuring(nvda, async () => {
		await page.keyboard.press('Enter');
		await expect(page.locator('.hand-card:focus')).toHaveCount(1);
	});
	expect(hidden).toMatch(/you tuck the firedamp back into the gallery, \d+ cards from the mouth/);
	await expect(page.locator('.exploding-seat--turn .exploding-seat__name')).toHaveText('Ana', { timeout: 15_000 });

	// An attack says who draws and how many.
	const attack = page.locator('.hand-card', { hasText: 'Cave-in' }).first();
	await attack.focus();
	const held = await page.locator('.hand-card').count();
	const attacked = await heardDuring(nvda, async () => {
		await page.keyboard.press('Enter');
		await expect(page.locator('.hand-card')).toHaveCount(held - 1);
		// The attack counts once nobody has cancelled it, and then the bot draws in no time.
		await expect(page.locator('.visual-narrative')).toContainText('You play Cave-in');
		await expect(page.locator('.visual-narrative')).toContainText('Berto draws a card');
	});
	expect(attacked).toMatch(/you trigger a cave-in: berto must dig 2 cards/);
});

test('assembly hand: NVDA hears the order by system', async ({ page, nvda }) => {
	await startBotMatch(page, 'galactic-workshop');
	await readerOn(page, nvda);
	const order = page.locator('.hand-panel__list-actions [data-focus-id="sort-piece"]');
	expect(await heardDuring(nvda, () => order.focus())).toContain('system');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	expect(await heard(nvda)).toContain('sorted by system');
});

test('assembly discard: NVDA hears that more cards can go, marks one, and hears how many went', async ({ page, nvda }) => {
	await startBotMatch(page, 'galactic-workshop');
	await readerOn(page, nvda);
	const card = page.locator('.hand-card').first();
	await card.focus();
	const question = page.locator('.dialog-confirm');
	const confirm = question.getByRole('button', { name: 'Discard' });
	const asked = await heardDuring(nvda, async () => {
		await page.keyboard.press('Delete');
		await expect(confirm).toBeFocused();
	});
	expect(asked).toMatch(/you can mark up to 2 more cards/);

	const box = question.getByRole('checkbox').last();
	expect(await heardDuring(nvda, () => box.focus())).toMatch(/check ?box.*not checked/);
	await nvda.press('Space');
	await expect(box).toBeChecked();

	const discarded = await heardDuring(nvda, async () => {
		await confirm.focus();
		await page.keyboard.press('Enter');
		await expect(question).toBeHidden();
	});
	expect(discarded).toContain('you discard 2 cards face-down');
});

test('card menu: NVDA hears the key of an entry, the way to the game and the return to the card', async ({ page, nvda }) => {
	await startBotMatch(page, 'four-colours');
	await readerOn(page, nvda);
	const card = page.locator('.hand-card:not(.hand-card--info)').first();
	const name = (await card.getAttribute('aria-label'))!.split('.')[0].toLowerCase();
	await card.focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+F10');
	const play = page.locator('.hand-context-menu [role="menuitem"]', { hasText: 'Play' }).first();
	await expect(play).toBeFocused();
	expect(await heard(nvda)).toMatch(/play.*enter/);

	const more = page.locator('.hand-context-menu [role="menuitem"]', { hasText: 'More game actions' });
	await nvda.clearSpokenPhraseLog();
	await nvda.press('End');
	await expect(more).toBeFocused();
	expect(await heard(nvda)).toContain('more game actions');
	await nvda.press('Enter');
	const status = page.locator('.popup-menu [role="menuitem"]', { hasText: 'Announce your status' });
	await expect(status).toBeVisible();

	// Escape goes back to the card, and from there the key of an entry answers with the menu open.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Escape');
	await expect(card).toBeFocused();
	expect(await heard(nvda)).toContain(name);
	await nvda.press('Shift+F10');
	await nvda.press('End');
	await nvda.press('Enter');
	await expect(status).toBeVisible();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('s');
	await expect(card).toBeFocused();
	expect(await heard(nvda)).toMatch(/cards/);
});
