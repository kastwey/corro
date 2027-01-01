// hand-touch.spec.ts — the games with no board on a PHONE: a touch context (hover: none) of 393 by
// 727. The journey hand has more of its own in journey-touch.spec.ts.
//
// The page never scrolls sideways, every card is one button to a screen reader, and More game
// actions reaches everything the keyboard does.

import { test, expect, type Locator } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { createGame, expectAnnouncement, joinGame, newPlayerPage, resetDice, startGame, watchAnnouncementAndHandUpdate } from '../helpers/game';
import {
	PHONE, labels, startOnPhone, expectTargets, reviewThemes, menu, entry, moreActions, hold, expectPhoneReady, expectBesideOpener, pretendRotor, pressInRotor, rotorOf, shake,
} from '../helpers/touch';

test.beforeEach(async () => { await resetDice(); });

/** Every card of the hand offers the same, and no card was left with nothing. */
async function expectSameActions(faces: Locator): Promise<void> {
	for (const face of await faces.all()) {
		expect(await rotorOf(face), await face.getAttribute('aria-label') ?? '').toEqual(
			expect.arrayContaining([labels.hand_play, labels.hand_help, labels.actions.more]));
	}
}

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
		// To a screen reader each card is one button with its name: the painted ones are not there.
		const faces = cards.getByRole('button');
		await expect(faces).toHaveCount(await cards.count());
		await expect(faces.first()).toHaveAccessibleName(/\S/);
		await expect(faces.first()).toHaveAccessibleDescription(labels.square_touch_options_hint);
		await cards.first().scrollIntoViewIfNeeded();
		await reviewThemes(ana, testInfo, `touch-${name}`);

		// A long press opens the options of the card, whole on screen, with a way out.
		await hold(cards.first());
		const cardMenu = ana.locator('.hand-context-menu');
		await expectBesideOpener(cardMenu, faces.first());
		await expectTargets(cardMenu.locator('.hand-context-menu-item'), 44);
		const box = (await cardMenu.boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
		await flushAxeAudit(ana);
		await cardMenu.getByRole('menuitem', { name: labels.actions.close_menu }).tap();
		await expect(cardMenu).toHaveCount(0);
		await expect(faces.first()).toBeFocused();

		// The questions of the game are one more step from the card, and the focus comes back to it.
		await hold(cards.first());
		await cardMenu.getByRole('menuitem', { name: labels.actions.more }).tap();
		await expect(cardMenu).toHaveCount(0);
		await expect(entry(ana, labels.help_cmd_turn)).toBeVisible();
		await flushAxeAudit(ana);
		await entry(ana, labels.help_cmd_status_mine).tap();
		await expect(faces.first()).toBeFocused();

		// Between the player and the cards there is one button for every order and display.
		const view = ana.getByRole('button', { name: labels.hand_tools_label });
		await expect(ana.locator('.hand-panel__list-actions button[data-menu-group]')).toHaveCount(0);
		await view.tap();
		await expectBesideOpener(menu(ana), view);
		await expectTargets(menu(ana).locator('[role^="menuitem"]'), 44);
		await reviewThemes(ana, testInfo, `touch-${name}-view`);
		await menu(ana).getByRole('menuitem', { name: labels.hand_playability_group }).tap();
		await expect(ana.getByRole('menuitemradio', { name: labels.hand_show_all })).toBeChecked();
		await flushAxeAudit(ana);
		// There is no Escape nor left arrow: a submenu has its way back.
		await entry(ana, labels.actions.menu_back).tap();
		await expect(menu(ana).getByRole('menuitem', { name: labels.hand_playability_group })).toBeFocused();
		await menu(ana).getByRole('menuitem', { name: labels.hand_playability_group }).tap();
		await ana.getByRole('menuitemradio', { name: labels.hand_prioritize_playable }).tap();
		await expectAnnouncement(ana, labels.hand_prioritize_playable_applied);
		await expect(view).toBeFocused();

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
		await expect(ana.locator('.hand-card__main:focus')).toHaveCount(1);
		await flushAxeAudit(ana);
		await flushAxeAudit(seats.berto);
	});
}

test('activating a card plays it, or asks about discarding the one that cannot be played', async ({ browser }) => {
	const { ana, berto } = await startOnPhone(browser, 'great-route');
	const faces = ana.locator('.hand-card__main');
	const stuck = ana.locator('.hand-card--unplayable .hand-card__main').first();
	const confirm = ana.locator('.game-dialog.dialog-confirm');

	// Before drawing there is nothing to ask yet: the answer is that a card has to be drawn.
	const count = await faces.count();
	await stuck.tap();
	await expectAnnouncement(ana, new RegExp(labels.journey_draw_first));
	await expect(confirm).toBeHidden();
	await expect(faces).toHaveCount(count);

	await ana.locator('.hand-panel__draw').tap();
	await expect(faces).toHaveCount(count + 1);
	const name = await stuck.getAttribute('aria-label');
	await stuck.tap();
	await expect(confirm).toContainText('¿Quieres descartar');
	await expect(confirm, 'iOS would read it before every button').not.toHaveAttribute('aria-describedby');
	await expect(confirm.locator('p')).toBeFocused();
	await flushAxeAudit(ana);
	await confirm.getByRole('button', { name: labels.hand_discard }).press('Escape');
	await expect(confirm).toBeHidden();
	await expect(stuck).toBeFocused();
	expect(await stuck.getAttribute('aria-label')).toBe(name);

	// A card that can be played goes to the table with one activation.
	// It takes the focus with it, which cuts VoiceOver short, so what happened is said after that.
	const finishPlay = await watchAnnouncementAndHandUpdate(ana, /[Cc]oronas/);
	await ana.locator('.hand-card:not(.hand-card--unplayable) .hand-card__main').first().tap();
	const { handUpdateAt, announcementAt } = await finishPlay();
	expect(announcementAt - handUpdateAt).toBeGreaterThan(300);
	await expect(faces).toHaveCount(count);
	await expect(ana.locator('.hand-card__main:focus')).toHaveCount(1);
	await expectAnnouncement(berto, /Ana se corona/);
	await flushAxeAudit(ana);
});

test('a shake draws the card when it is time to draw, and does nothing when it is not', async ({ browser }) => {
	const { ana, berto } = await startOnPhone(browser, 'great-route');
	const count = await ana.locator('.hand-card').count();
	for (const player of [ana, berto]) {
		await player.locator('#settings-button').tap();
		await menu(player).getByRole('menuitemcheckbox', { name: labels.actions.shake_default_action }).tap();
		await expectAnnouncement(player, new RegExp(labels.actions.shake_enabled));
		await flushAxeAudit(player);
		if (await menu(player).count()) await entry(player, labels.actions.close_menu).tap();
	}
	await shake(berto);
	await shake(ana);
	await expect(ana.locator('.hand-card')).toHaveCount(count + 1);
	await shake(ana);
	await expectAnnouncement(berto, /Ana roba/);
	await expect(ana.locator('.hand-card')).toHaveCount(count + 1);
	await expect(berto.locator('.hand-card')).toHaveCount(count);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('while cards are being marked, activating one marks it instead of playing it', async ({ browser }, testInfo) => {
	const { ana } = await startOnPhone(browser, 'grand-tapas-feast');
	const faces = ana.locator('.hand-card__main');
	const count = await faces.count();
	await ana.getByRole('button', { name: labels.hand_multi_toggle }).tap();
	await expectAnnouncement(ana, labels.hand_multi_on_touch);
	await faces.nth(1).tap();
	await expect(faces.nth(1)).toHaveAccessibleName(new RegExp(`, ${labels.hand_multi_marked_tag}$`));
	await expect(faces.nth(1)).toBeFocused();
	await expect(faces).toHaveCount(count);
	await reviewThemes(ana, testInfo, 'touch-draft-marking');
	await faces.nth(1).tap();
	await expect(faces.nth(1)).not.toHaveAccessibleName(new RegExp(`, ${labels.hand_multi_marked_tag}$`));
	await flushAxeAudit(ana);
});

test('exploding: the bomb waits for its place, whatever is touched, and the draw asks again', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser, 'the-mine');
	const draw = ana.locator('.hand-panel__draw');
	await draw.tap();
	await expect(menu(ana)).toBeVisible();
	await expectBesideOpener(menu(ana), draw);
	await expect(menu(ana)).toHaveAccessibleName(labels.exploding_pick_depth);
	await expectTargets(menu(ana).locator('[role="menuitem"]'), 44);
	await reviewThemes(ana, testInfo, 'touch-exploding-bomb');

	// A touch anywhere else answers nothing and leaves the question where it is.
	await ana.touchscreen.tap(5, 5);
	await expect(menu(ana)).toBeVisible();
	await entry(ana, labels.actions.close_menu).tap();
	await expect(menu(ana)).toHaveCount(0);
	await expectAnnouncement(ana, new RegExp(labels.exploding_bomb_waits.slice(0, 30)));
	await expect(draw).toHaveText(labels.exploding_choose_depth);
	await flushAxeAudit(ana);

	await moreActions(ana).tap();
	await entry(ana, labels.exploding_choose_depth).tap();
	await expect(menu(ana)).toHaveAccessibleName(labels.exploding_pick_depth);
	await entry(ana, labels.exploding_depth_bottom).tap();
	await expectAnnouncement(ana, /Escondes el gris/i);
	await expect(draw).toHaveText(labels.hand_draw);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('exploding: a favor names the hands to choose from, and whoever owes the card knows it', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser, 'the-mine', { players: 3 });
	await ana.locator('.hand-card__main', { hasText: 'Pico prestado' }).tap();
	await expect(menu(ana)).toHaveAccessibleName(/Pico prestado/);
	await expect(entry(ana, 'Carla, 8 cartas')).toBeVisible();
	await expectTargets(menu(ana).locator('[role="menuitem"]'), 44);
	await reviewThemes(ana, testInfo, 'touch-exploding-favor');
	await entry(ana, 'Berto, 8 cartas').tap();
	await expectAnnouncement(berto, /Ana te pide un favor/);

	// The request can be asked about, and its card is given, not played.
	await moreActions(berto).tap();
	await entry(berto, labels.help_cmd_turn).tap();
	await expectAnnouncement(berto, /Ana espera una carta tuya\. Elige cuál darle/);
	const cards = berto.locator('.hand-card:not(.hand-card--info)');
	await hold(cards.first());
	const cardMenu = berto.locator('.hand-context-menu');
	await expect(cardMenu.getByRole('menuitem', { name: labels.exploding_give, exact: true })).toBeVisible();
	await reviewThemes(berto, testInfo, 'touch-exploding-give');
	await cardMenu.getByRole('menuitem', { name: labels.actions.close_menu }).tap();

	await ana.locator('.hand-panel__draw').tap();
	await expectAnnouncement(ana, /Esperas una carta de Berto/);
	await cards.first().locator('.hand-card__main').tap();
	await expect(cards).toHaveCount(7);
	await expectAnnouncement(ana, /Berto te da/);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('assembly: a discard out of turn says so at once, and the hand is ordered by system', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser, 'galactic-workshop');
	await hold(berto.locator('.hand-card').first());
	await berto.locator('.hand-context-menu').getByRole('menuitem', { name: labels.hand_discard }).tap();
	await expectAnnouncement(berto, new RegExp(labels.assembly_not_your_turn));
	await expect(berto.locator('.game-dialog.dialog-confirm')).toHaveCount(0);

	const view = ana.getByRole('button', { name: labels.hand_tools_label });
	await view.tap();
	await menu(ana).getByRole('menuitem', { name: labels.hand_sort_group }).tap();
	const orders = ana.getByRole('menuitemradio');
	await expect(orders).toHaveText(['Sistema', labels.hand_sort_by_type, labels.hand_sort_hand]);
	await expect(orders.last()).toBeChecked();
	await reviewThemes(ana, testInfo, 'touch-assembly-orders');
	await orders.first().tap();
	await expectAnnouncement(ana, 'Ordenadas por sistema');
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('assembly: one discard takes the cards marked in its question', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser, 'galactic-workshop');
	const cards = ana.locator('.hand-card:not(.hand-card--info)');
	const held = await cards.evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.focusId));
	expect(held).toHaveLength(3);
	await hold(cards.first());
	await ana.locator('.hand-context-menu').getByRole('menuitem', { name: labels.hand_discard }).tap();
	const question = ana.locator('.game-dialog.dialog-confirm');
	const others = question.getByRole('group', { name: labels.hand_discard_also }).getByRole('checkbox');
	await expect(others).toHaveCount(2);
	await expect(question).toContainText(labels.hand_discard_more.replace('{{count}}', '2'));
	for (const row of await question.locator('.hand-discard-more label').all()) {
		const box = (await row.boundingBox())!;
		expect(box.height).toBeGreaterThanOrEqual(44);
		await row.tap();
	}
	await expect(others.first()).toBeChecked();
	await expect(others.last()).toBeChecked();
	await reviewThemes(ana, testInfo, 'touch-assembly-discard-several');
	await question.getByRole('button', { name: labels.hand_discard }).tap();
	await expectAnnouncement(ana, /Descartas 3 cartas boca abajo/);
	await expectAnnouncement(berto, /Ana descarta 3 cartas boca abajo/);
	for (const id of held) await expect(ana.locator(`.hand-card[data-focus-id="${id}"]`)).toHaveCount(0);
	await expect(cards).toHaveCount(3);
	// With every card gone, the focus is on one of the new ones.
	await expect(ana.locator('.hand-card__main:focus')).toHaveCount(1);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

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

test('a card that is drawn has its actions in the rotor, and one that goes moves no other', async ({ browser }) => {
	const { ana } = await startOnPhone(browser, 'great-route', { prepare: pretendRotor });
	const faces = ana.locator('.hand-card__main');
	const dealt = await faces.count();
	// A row that arrives is detached and attached again a moment later, for VoiceOver to find it.
	const cameBack = ana.evaluate(() => new Promise<void>(resolve => {
		const seen = new Set<Node>();
		new MutationObserver((records, observer) => {
			for (const { addedNodes } of records) for (const row of addedNodes) {
				if (seen.has(row)) { observer.disconnect(); resolve(); }
				seen.add(row);
			}
		}).observe(document.querySelector('.hand-card')!.parentElement!, { childList: true });
	}));
	await ana.locator('.hand-panel__draw').tap();
	await expect(faces).toHaveCount(dealt + 1);
	await cameBack;
	await expectSameActions(faces);

	// Regression: without the first card all the others were put in the page again, and VoiceOver
	// skips what arrives in the list it is in.
	const ids = () => ana.locator('.hand-card').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.focusId));
	const [first, ...others] = await ids();
	await ana.evaluate(() => {
		const arrived: string[] = (window as any).__arrived = [];
		new MutationObserver(records => {
			for (const { addedNodes } of records) for (const row of addedNodes) arrived.push((row as HTMLElement).dataset.focusId!);
		}).observe(document.querySelector('.hand-card')!.parentElement!, { childList: true });
	});
	await ana.locator(`.hand-card[data-focus-id="${first}"] [data-focus-id="discard"]`).tap();
	await ana.locator('.game-dialog.dialog-confirm').getByRole('button', { name: labels.hand_discard }).tap();
	await expect.poll(ids).toEqual(others);
	await ana.waitForTimeout(1000); // longer than the wait before a row is attached again
	expect(await ana.evaluate(() => (window as any).__arrived)).toEqual([]);
	await flushAxeAudit(ana);
});

test('every card has its actions in the rotor after the hand is sorted', async ({ browser }) => {
	const { ana } = await startOnPhone(browser, 'four-colours', { prepare: pretendRotor });
	const faces = ana.locator('.hand-card__main');
	const order = () => faces.evaluateAll(all => all.map(face => face.closest<HTMLElement>('.hand-card')!.dataset.focusId).join());
	const before = await order();
	await ana.getByRole('button', { name: labels.hand_tools_label }).tap();
	await menu(ana).getByRole('menuitem', { name: labels.hand_sort_group }).tap();
	await ana.getByRole('menuitemradio', { name: labels.hand_sort_by_value_asc }).tap();
	await expect.poll(order).not.toBe(before);
	await expectSameActions(faces);
	await flushAxeAudit(ana);
});

for (const board of ['great-route', 'galactic-workshop', 'grand-tapas-feast', 'four-colours', 'the-mine']) {
	test(`${board}: what the menu of a card offers is in its actions rotor`, async ({ browser }) => {
		const { ana } = await startOnPhone(browser, board, { prepare: pretendRotor });
		const face = ana.locator('.hand-card__main').first();
		const card = ana.locator('.hand-card').first();
		await hold(card);
		const offered = ana.locator('.hand-context-menu [role^="menuitem"]');
		const entries = await offered.allTextContents();
		expect(entries).toContain(labels.hand_play);
		expect(entries).toContain(labels.actions.more);
		expect(await rotorOf(face)).toEqual(entries.filter(name => name !== labels.actions.close_menu));
		await flushAxeAudit(ana);
		await offered.filter({ hasText: labels.actions.close_menu }).tap();

		await pressInRotor(face, labels.actions.more);
		await expect(entry(ana, labels.help_cmd_turn)).toBeVisible();
		await flushAxeAudit(ana);
		await entry(ana, labels.actions.close_menu).tap();
		await expect(face).toBeFocused();

		await pressInRotor(face, labels.hand_help);
		const dialog = ana.locator('.dialog-card-help');
		await expect(dialog).toBeVisible();
		await flushAxeAudit(ana);
		await dialog.locator('.dialog-buttons button').tap();
		await expect(face).toBeFocused();
		await flushAxeAudit(ana);
	});

	test(`${board}: with a keyboard the menu of a card says its keys and leads to the actions of the game`, async ({ browser }, testInfo) => {
		const ana = await newPlayerPage(browser, 'es-ES');
		const berto = await newPlayerPage(browser, 'es-ES');
		const code = await createGame(ana, 'Ana', board);
		await joinGame(berto, code, 'Berto');
		await startGame(ana, [ana, berto]);
		const card = ana.locator('.hand-card:not(.hand-card--info)').first();
		const cardMenu = ana.locator('.hand-context-menu');
		const more = cardMenu.getByRole('menuitem', { name: labels.actions.more, exact: true });
		await card.focus();
		await ana.keyboard.press('Shift+F10');
		await expect(cardMenu.getByRole('menuitem', { name: labels.hand_play, exact: true })).toHaveAttribute('aria-keyshortcuts', 'Enter');
		await expect(cardMenu.getByRole('menuitem', { name: labels.hand_help, exact: true })).toHaveAttribute('aria-keyshortcuts', 'Shift+F1');
		await expect(cardMenu.getByRole('menuitem', { name: labels.actions.close_menu })).toHaveCount(0);
		await reviewThemes(ana, testInfo, `keys-card-${board}`);
		await ana.keyboard.press('End');
		await expect(more).toBeFocused();
		await ana.keyboard.press('Enter');

		const mine = entry(ana, labels.help_cmd_status_mine);
		await expect(mine).toHaveAttribute('aria-keyshortcuts', 'S');
		await expect(entry(ana, labels.help_cmd_turn)).toHaveAttribute('aria-keyshortcuts', 'T');
		await reviewThemes(ana, testInfo, `keys-game-${board}`);
		await ana.keyboard.press('Escape');
		await expect(menu(ana)).toHaveCount(0);
		await expect(card).toBeFocused();

		// The same way again, and now the key of an entry instead of walking to it.
		await ana.keyboard.press('Shift+F10');
		await ana.keyboard.press('End');
		await ana.keyboard.press('Enter');
		await expect(mine).toBeVisible();
		await ana.keyboard.press('Control+p');
		await expect(menu(ana)).toHaveCount(0);
		await expect(ana.locator('#players-panel, .players-panel').locator(':focus')).toHaveCount(1);
		await flushAxeAudit(ana);
		await flushAxeAudit(berto);
	});
}
