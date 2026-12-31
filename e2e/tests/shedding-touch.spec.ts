// shedding-touch.spec.ts — the house rules of Four Colours on a PHONE: drawing a card that can be
// played, a stacked penalty and the last-card call. The deal is the one shedding.spec.ts tells: both
// hands are the same, with 0 yellow on the table, and the first cards drawn are the two blue 2.

import { test, expect } from '../helpers/test';
import type { Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	createGame, expectAnnouncement, expectSpoken, forgetAnnouncements, joinGame, newPlayerPage, packageI18n, resetDice, spoken, startGame,
} from '../helpers/game';
import { PHONE, entry, expectTargets, labels, menu, moreActions, reviewThemes } from '../helpers/touch';

const cards = packageI18n('four-colours', 'es').cards;

test.beforeEach(async () => { await resetDice(); });

test('on a phone: the draw says what it does, the penalty how much it is, and no line names a key', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	const berto = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	const code = await createGame(ana, 'Ana', 'four-colours', {
		houseRules: { sheddingStacking: 'sameType', sheddingLastCardCall: true, sheddingAllowDoubles: true },
	});
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// ── The last-card buttons stand apart, and the menu has them too. ──
	const toolbar = ana.locator('.shedding-toolbar button');
	await expect(toolbar).toHaveText([labels.shedding_last_card_button, labels.shedding_catch_button, labels.shedding_watch_button]);
	await expectTargets(toolbar, 44);
	const boxes = await toolbar.evaluateAll(all => all.map(b => { const r = b.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }));
	for (let i = 1; i < boxes.length; i++) {
		const [a, b] = [boxes[i - 1], boxes[i]];
		expect(b.left - a.right >= 6 || b.top - a.bottom >= 6, 'a finger tells Declare from Catch').toBe(true);
	}
	await moreActions(ana).tap();
	await expect(menu(ana).getByRole('menuitem').filter({ hasText: labels.shedding_catch_button })).toHaveCount(1);
	await reviewThemes(ana, testInfo, 'touch-shedding-last-card-menu');
	await entry(ana, labels.shedding_last_card_button).tap();
	await expectSpoken(ana, labels.shedding_last_card_nothing);

	// ── Marking ONE card and sending it plays it. ──
	const play = async (page: Page, name: string, rival: Page) => {
		await page.locator('.hand-card', { hasText: name }).first().locator('.hand-card__main').tap();
		await expectAnnouncement(rival, new RegExp(`(Ana|Berto) juega un ${name}`));
	};
	await ana.getByRole('button', { name: labels.hand_multi_toggle }).tap();
	await ana.locator('.hand-card', { hasText: cards.yellow_7 }).locator('.hand-card__main').tap();
	await ana.getByRole('button', { name: spoken('es', 'hand_multi_send', { count: 1 }) }).tap();
	await expectAnnouncement(berto, /Ana juega un 7 amarillo/);
	await ana.getByRole('button', { name: labels.hand_multi_toggle }).tap();

	await play(berto, cards.green_7, ana);
	await play(ana, cards.green_7, berto);
	await play(berto, cards.green_2, ana);
	await play(ana, cards.green_2, berto);

	// ── A drawn card that fits: play it, or keep it with the same button. ──
	const draw = berto.locator('.hand-panel__draw');
	await draw.tap();
	await expectAnnouncement(berto, /Robas un 2 azul: puedes jugarla, o quedártela y pasar/);
	await expect(draw).toHaveText(labels.shedding_keep_and_pass);
	await berto.locator('.hand-card--unplayable .hand-card__main').first().tap();
	await expectSpoken(berto, labels.shedding_only_drawn_touch);
	expect((await berto.evaluate(() => (window as any).__announcements as string[])).join(' ')).not.toMatch(/Intro|Espacio/);
	await reviewThemes(berto, testInfo, 'touch-shedding-drawn');
	await play(berto, cards.blue_2, ana);

	// ── The penalty: how many cards, on the button, in the refusal and in the questions. ──
	await play(ana, cards.blue_draw_two, berto);
	await expect(draw).toHaveText(spoken('es', 'shedding_draw_penalty', { count: 2 }));
	await berto.locator('.hand-card', { hasText: cards.blue_5 }).locator('.hand-card__main').tap();
	await expectSpoken(berto, spoken('es', 'shedding_must_stack_count', { count: 2 }));
	await reviewThemes(berto, testInfo, 'touch-shedding-penalty');
	await play(berto, cards.blue_draw_two, ana);

	await forgetAnnouncements(ana);
	await moreActions(ana).tap();
	await flushAxeAudit(ana);
	await entry(ana, labels.help_cmd_status_mine).tap();
	await expectSpoken(ana, spoken('es', 'shedding_status_penalty', { count: 4 }));
	const before = await ana.locator('.hand-card').count();
	await moreActions(ana).tap();
	await entry(ana, spoken('es', 'shedding_draw_penalty', { count: 4 })).tap();
	await expect(ana.locator('.hand-card')).toHaveCount(before + 4);
	await expect(ana.locator('.hand-panel__draw')).toHaveText(labels.hand_draw);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});
