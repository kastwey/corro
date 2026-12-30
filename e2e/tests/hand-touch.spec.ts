// hand-touch.spec.ts — the games with no board on a PHONE: a touch context (hover: none) of 393 by
// 727. The journey hand has more of its own in journey-touch.spec.ts.
//
// The page never scrolls sideways, every card carries its buttons on its own line, and More game
// actions reaches everything the keyboard does.

import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { resetDice } from '../helpers/game';
import {
	PHONE, labels, startOnPhone, expectTargets, reviewThemes, menu, entry, moreActions, hold, expectPhoneReady, pretendRotor,
} from '../helpers/touch';

test.beforeEach(async () => { await resetDice(); });

for (const { board, name, draws } of [
	{ board: 'great-route', name: 'journey', draws: true },
	{ board: 'galactic-workshop', name: 'assembly', draws: false },
	{ board: 'grand-tapas-feast', name: 'draft', draws: false },
	{ board: 'four-colours', name: 'shedding', draws: true },
	{ board: 'the-mine', name: 'exploding', draws: true },
]) {
	test(`${name}: the hand and its questions are all reachable by touch`, async ({ browser }, testInfo) => {
		const seats = await startOnPhone(browser, board);
		const { ana } = seats;
		await expect(ana.locator('#game-surface-intro')).toHaveText(labels.surface_intro.hand_touch);
		await expectPhoneReady(seats, name);
		const cards = ana.locator('.hand-card:not(.hand-card--info)');
		await expectTargets(ana.locator('.hand-card__btn:visible, .hand-panel__draw:visible, .shedding-toolbar button, .exploding-toolbar button'), 44);
		// One card per line: each row starts below the one before it.
		const tops = await cards.evaluateAll(rows => rows.map(row => { const r = row.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }));
		for (let i = 1; i < tops.length; i++) expect(tops[i].top).toBeGreaterThanOrEqual(tops[i - 1].bottom - 0.5);
		await cards.first().scrollIntoViewIfNeeded();
		await reviewThemes(ana, testInfo, `touch-${name}`);

		// A long press opens the options of the card, whole on screen, with a way out.
		await hold(cards.first());
		const cardMenu = ana.locator('.hand-context-menu');
		await expect(cardMenu).toBeVisible();
		await expectTargets(cardMenu.locator('.hand-context-menu-item'), 44);
		const box = (await cardMenu.boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
		await flushAxeAudit(ana);
		await cardMenu.getByRole('menuitem', { name: labels.actions.close_menu }).tap();
		await expect(cardMenu).toHaveCount(0);
		await expect(cards.first()).toBeFocused();

		// The questions the keys answer are in the menu, and so is the draw, where the game has one.
		await moreActions(ana).tap();
		await expect(entry(ana, labels.help_cmd_status_mine)).toBeVisible();
		await expect(entry(ana, labels.help_cmd_status_rivals)).toBeVisible();
		await expect(entry(ana, labels.hand_draw)).toHaveCount(draws ? 1 : 0);
		await reviewThemes(ana, testInfo, `touch-${name}-menu`);
		await entry(ana, labels.help_cmd_status_mine).tap();
		await expect(moreActions(ana)).toBeFocused();
		await moreActions(ana).tap();
		await entry(ana, labels.actions.focus_my_hand).tap();
		await expect(ana.locator('.hand-card:focus')).toHaveCount(1);
		await flushAxeAudit(ana);
		await flushAxeAudit(seats.berto);
	});
}

test('a draw refused from the menu says why and leaves the player where they were', async ({ browser }) => {
	const { berto } = await startOnPhone(browser, 'great-route');
	await moreActions(berto).tap();
	const draw = menu(berto).getByRole('menuitem', { name: labels.hand_draw });
	await expect(draw).toHaveAttribute('aria-disabled', 'true');
	await expect(draw).toHaveAccessibleDescription(/\S/);
	await flushAxeAudit(berto);
	const hand = await berto.locator('.hand-card:not(.hand-card--info)').count();
	await draw.tap({ force: true }); // unavailable, yet still there to be touched
	await expect(berto.locator('.hand-card:not(.hand-card--info)')).toHaveCount(hand);
	await flushAxeAudit(berto);
});

for (const { board, name, players, teams, questions } of [
	{ board: 'forbidden-words', name: 'forbidden', players: 4, teams: true, questions: ['help_cmd_forbidden_timer', 'help_cmd_status_mine'] },
	{ board: 'letter-rush', name: 'categories', players: 3, teams: false, questions: ['help_cmd_categories_letter', 'help_cmd_categories_timer', 'help_cmd_status_mine'] },
]) {
	test(`${name}: the round fits a phone and answers its questions from the menu`, async ({ browser }, testInfo) => {
		const seats = await startOnPhone(browser, board, { players, teams });
		await expectPhoneReady(seats, name);
		await expect(seats.ana.locator('#game-surface-intro')).toHaveText(labels.surface_intro.activity_touch);
		await moreActions(seats.ana).tap();
		for (const key of questions) await expect(entry(seats.ana, labels[key])).toBeVisible();
		await reviewThemes(seats.ana, testInfo, `touch-${name}-menu`);
		await entry(seats.ana, labels[questions[0]]).tap();
		await expect(moreActions(seats.ana)).toBeFocused();
		await flushAxeAudit(seats.ana);
		await flushAxeAudit(seats.berto);
	});
}

test('the actions rotor finds the buttons of a card', async ({ browser }) => {
	const { ana } = await startOnPhone(browser, 'great-route', { prepare: pretendRotor });
	const actions = await ana.locator('.hand-card:not(.hand-card--info)').first()
		.evaluate(el => (el as unknown as { ariaActionsElements: Element[] }).ariaActionsElements.map(b => (b as HTMLElement).dataset.focusId));
	expect(actions).toContain('play');
	await flushAxeAudit(ana);
});
