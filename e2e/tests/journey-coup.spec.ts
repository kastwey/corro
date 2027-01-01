// journey-coup.spec.ts — an attack with two rivals to choose from, and the coup fourré that answers
// it from the hand, on the fixture deck "coup-at-once" (see fixtures/packages): Ana holds the
// immunity, Berto the attack, nobody has to wait for a green light, and an immunity played in one's
// own turn gives another one.

import { test, expect } from '../helpers/test';
import type { Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	createGame, expectAnnouncement, expectSpoken, forgetAnnouncements, joinGame, newPlayerPage, packageI18n, resetDice, spoken, startGame,
} from '../helpers/game';
import {
	entry, expectBesideOpener, expectTargets, labels, menu, moreActions, reviewThemes, startOnPhone,
} from '../helpers/touch';

const BOARD = 'coup-at-once';
const cards = packageI18n(BOARD, 'es').cards;
const WAIT = 'Espera un momento: todavía se puede responder al ataque';

test.beforeEach(async () => { await resetDice(); });

const card = (page: Page, name: string) => page.locator('.hand-card', { hasText: name }).first();
const heard = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__announcements ?? []);

test('on a phone: the victim is chosen by the card, and the immunity answers out of turn, with no hint', async ({ browser }, testInfo) => {
	const { ana, berto, others: [carla] } = await startOnPhone(browser, BOARD, { players: 3 });
	await ana.locator('.hand-panel__draw').tap();
	await expect(ana.locator('.hand-card')).toHaveCount(3);
	await card(ana, cards.distance_25).locator('.hand-card__main').tap();
	await expectAnnouncement(berto, /Es tu turno/);

	// ── Whom to attack: beside the card, with a way out that attacks nobody. ──
	await berto.locator('.hand-panel__draw').tap();
	await expect(berto.locator('.hand-card')).toHaveCount(3);
	const attack = card(berto, cards.flat_tyre).locator('.hand-card__main');
	await attack.tap();
	await expect(menu(berto)).toHaveAccessibleName(spoken('es', 'journey_pick_victim', { card: cards.flat_tyre }));
	await expectBesideOpener(menu(berto), attack);
	await expect(menu(berto).getByRole('menuitem')).toHaveText(['Ana', 'Carla', labels.actions.close_menu]);
	await expectTargets(menu(berto).getByRole('menuitem'), 44);
	await reviewThemes(berto, testInfo, 'touch-journey-victim');
	await entry(berto, labels.actions.close_menu).tap();
	await expect(menu(berto)).toHaveCount(0);
	await expectSpoken(berto, labels.pick_cancelled);
	await expect(attack).toBeFocused();
	await expect(attack).not.toHaveAttribute('aria-expanded');
	await expect(berto.locator('.hand-card')).toHaveCount(3);

	await attack.tap();
	await entry(berto, 'Ana').tap();
	await expect(berto.locator('.hand-card')).toHaveCount(2);

	// The one who attacked has played, and hears that the table waits. It says nothing of a hand.
	await card(berto, cards.distance_25).locator('.hand-card__main').tap();
	await expectSpoken(berto, WAIT);

	// ── Ana hears the attack and nothing else: whether to answer is hers to notice. ──
	await expectAnnouncement(ana, /¡Berto ataca a Ana!/);
	await expect(ana.locator('dialog[open]')).toHaveCount(0);
	for (const page of [ana, berto, carla]) expect((await heard(page)).join(' ')).not.toMatch(/golpe bajo|inmunidad/i);
	await flushAxeAudit(ana);
	// Carla is next and has not drawn, so the chance is still there.
	await card(ana, cards.solid_wheel).locator('.hand-card__main').tap();
	await expectAnnouncement(ana, /¡GOLPE BAJO! Anulas el ataque de Berto/);
	await expectAnnouncement(berto, /¡GOLPE BAJO! Ana anula el ataque de Berto/);
	await expect(ana.locator('.hand-card__main:focus')).toHaveCount(1);
	// The immunity left the hand and another card took its place, named to its owner alone.
	await expect(card(ana, cards.solid_wheel)).toHaveCount(0);
	await expect(ana.locator('.hand-card')).toHaveCount(2);
	await expectAnnouncement(ana, /Repones la inmunidad con .+\. Ahora roba para empezar tu turno/);
	expect((await heard(berto)).join(' ')).not.toMatch(/Repones/);
	await expect(ana.locator('.hand-panel__draw')).toBeVisible();
	await ana.locator('.hand-panel__draw').tap();
	await expect(ana.locator('.hand-card')).toHaveCount(3);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('with a keyboard: letting the attack pass reveals nothing, and the turn goes on', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	await ana.locator('#board').focus();
	await ana.keyboard.press(' ');
	await expect(ana.locator('.hand-card')).toHaveCount(3);
	await card(ana, cards.distance_50).press('Enter');
	await expectAnnouncement(berto, /Es tu turno/);
	await berto.locator('#board').focus();
	await berto.keyboard.press(' ');
	await expect(berto.locator('.hand-card')).toHaveCount(3);
	// One rival: there is nothing to choose.
	await card(berto, cards.flat_tyre).press('Enter');

	// Ana is next, so the turn is hers at once; drawing is what gives the chance away.
	await expectAnnouncement(ana, /Es tu turno/);
	await ana.keyboard.press('s');
	await expectAnnouncement(ana, new RegExp(`parado por ${cards.flat_tyre}`));
	await ana.keyboard.press(' ');
	await expect(ana.locator('.hand-card')).toHaveCount(3);
	for (const page of [ana, berto]) expect((await heard(page)).join(' ')).not.toMatch(/golpe bajo|inmunidad/i);

	// The immunity still protects, without the bonus, and here it gives another turn.
	await card(ana, cards.solid_wheel).press('Enter');
	await expectSpoken(ana, labels.journey_extra_turn_self);
	await expectAnnouncement(berto, /La inmunidad le da otro turno a Ana/);
	expect((await heard(ana)).join(' ')).not.toMatch(/golpe bajo/i);
	await ana.keyboard.press(' ');
	await expect(ana.locator('.hand-card')).toHaveCount(3);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('with three at the table: the turn waits, then passes, and the next draw ends the chance', async ({ browser }) => {
	const [ana, berto, carla] = [await newPlayerPage(browser), await newPlayerPage(browser), await newPlayerPage(browser)];
	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await startGame(ana, [ana, berto, carla]);

	await ana.locator('#board').focus();
	await ana.keyboard.press(' ');
	await expect(ana.locator('.hand-card')).toHaveCount(3);
	await card(ana, cards.distance_25).press('Enter');
	await expectAnnouncement(berto, /Es tu turno/);
	await berto.locator('#board').focus();
	await berto.keyboard.press(' ');
	await expect(berto.locator('.hand-card')).toHaveCount(3);
	await card(berto, cards.flat_tyre).press('Enter');
	await menu(berto).getByRole('menuitem', { name: 'Ana' }).press('Enter');
	await expect(berto.locator('.hand-card')).toHaveCount(2);

	// T says what the table waits for.
	await carla.locator('#board').focus();
	await carla.keyboard.press('t');
	await expectSpoken(carla, spoken('es', 'journey_turn_held', { player: 'Berto', target: 'Ana' }));
	await expectAnnouncement(carla, /Es tu turno/);
	await carla.keyboard.press(' ');
	await expect(carla.locator('.hand-card')).toHaveCount(3);

	await expectAnnouncement(ana, /Carla roba/);
	await card(ana, cards.solid_wheel).press('Enter');
	await expectSpoken(ana, labels.journey_not_your_turn);
	await expect(card(ana, cards.solid_wheel)).toHaveCount(1);
	for (const page of [ana, berto, carla]) await flushAxeAudit(page);
});
