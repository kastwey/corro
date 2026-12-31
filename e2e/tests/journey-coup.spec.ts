// journey-coup.spec.ts — an attack with two rivals to choose from, and the coup fourré that answers
// it, on the fixture deck "coup-at-once" (see fixtures/packages): Ana holds the immunity, Berto the
// attack, and nobody has to wait for a green light.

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

test.beforeEach(async () => { await resetDice(); });

const card = (page: Page, name: string) => page.locator('.hand-card', { hasText: name }).first();
const question = (page: Page) => page.locator('dialog.dialog-journey-coup');
const heard = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__announcements ?? []);

test('on a phone: the victim is chosen by the card, and the coup can be left, found again and played', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser, BOARD, { players: 3 });
	await ana.locator('.hand-panel__draw').tap();
	await expect(ana.locator('.hand-card')).toHaveCount(3);
	await card(ana, cards.distance_25).locator('.hand-card__main').tap();
	await expectAnnouncement(berto, /Turno de Berto/);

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

	// ── The question says who and with what, and is read from its first line. ──
	await expect(question(ana)).toBeVisible();
	const body = question(ana).locator('p');
	await expect(body).toHaveText(spoken('es', 'journey_coup_body', { attacker: 'Berto', card: cards.flat_tyre }));
	await expect(body).toBeFocused();
	await expectAnnouncement(ana, /¡Berto ataca a Ana!/);
	await expectTargets(question(ana).getByRole('button'), 44);
	await reviewThemes(ana, testInfo, 'touch-journey-coup');

	// The attacker is told to wait, and not what for.
	await forgetAnnouncements(berto);
	await card(berto, cards.distance_25).locator('.hand-card__main').tap();
	await expectAnnouncement(berto, /Espera: antes tiene que decidir otra persona/);
	expect((await heard(berto)).join(' ')).not.toMatch(/golpe bajo|inmunidad/i);

	// ── The question can be left to look at the hand, which says what comes first. ──
	await card(ana, cards.solid_wheel).locator('.hand-card__main').press('Enter');
	await expectSpoken(ana, labels.journey_coup_pending);
	await expect(question(ana)).toBeVisible();
	await moreActions(ana).tap();
	await flushAxeAudit(ana);
	await entry(ana, spoken('es', 'actions.back_to_dialog', { title: labels.journey_coup_title })).tap();
	await expect(body).toBeFocused();

	await question(ana).getByRole('button', { name: labels.journey_coup_accept }).tap();
	await expect(question(ana)).toBeHidden();
	await expectAnnouncement(ana, /¡GOLPE BAJO! Anulas el ataque de Berto/);
	await expectAnnouncement(berto, /¡GOLPE BAJO! Ana anula el ataque de Berto/);
	await expect(ana.locator('.hand-card__main:focus')).toHaveCount(1);
	// The immunity left the hand and another card took its place, named to its owner alone.
	await expect(card(ana, cards.solid_wheel)).toHaveCount(0);
	await expect(ana.locator('.hand-card')).toHaveCount(2);
	await expectAnnouncement(ana, /Robas:/);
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
	await expectAnnouncement(berto, /Turno de Berto/);
	await berto.locator('#board').focus();
	await berto.keyboard.press(' ');
	await expect(berto.locator('.hand-card')).toHaveCount(3);
	// One rival: there is nothing to choose.
	await card(berto, cards.flat_tyre).press('Enter');

	await expect(question(ana)).toBeVisible();
	await expect(question(ana).getByRole('button', { name: labels.journey_coup_accept })).toBeFocused();
	await flushAxeAudit(ana);
	await forgetAnnouncements(ana);
	await ana.keyboard.press('ArrowDown');
	await ana.keyboard.press('Enter');
	await expect(question(ana)).toBeHidden();
	await expectAnnouncement(ana, /Turno de Ana/);
	await expect(ana.locator('.hand-card:focus')).toHaveCount(1);
	await ana.keyboard.press('s');
	await expectAnnouncement(ana, new RegExp(`parado por ${cards.flat_tyre}`));
	expect((await heard(berto)).join(' ')).not.toMatch(/golpe bajo|inmunidad/i);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});
