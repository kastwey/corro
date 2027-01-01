// board-touch.spec.ts — the race, track and trivia boards on a PHONE: a touch context (hover: none)
// of 393 by 727. Property and chess have specs of their own.
//
// The page never scrolls sideways, every square is a named button big enough to hit and clear of its
// neighbours, and More game actions reaches everything the keyboard does. The geometry is asserted
// by hand because no Axe rule does it.

import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { expectNoSidewaysScroll } from '../helpers/reflow';
import {
	actionButton, createGame, expectAnnouncement, gotoLobbyHome, joinGame, newPlayerPage, resetDice, scriptDice, startGame,
} from '../helpers/game';
import {
	labels, PHONE, startOnPhone, expectTargets, expectApart, reviewThemes, menu, entry, moreActions, hold, expectPhoneReady, expectBesideOpener, rotorOf, pretendRotor, shake,
} from '../helpers/touch';

test.beforeEach(async () => { await resetDice(); });

for (const { board, square, smallest, name } of [
	{ board: 'galactic-race', square: '.race-cell', smallest: 24, name: 'race' },
	{ board: 'snakes-and-ladders', square: '.track-cell', smallest: 24, name: 'track' },
	{ board: 'wheel-of-wits', square: '.trivia-cell', smallest: 24, name: 'trivia' },
]) {
	test(`${name}: the board fits a phone and every square is a button with its menu`, async ({ browser }, testInfo) => {
		const seats = await startOnPhone(browser, board);
		const { ana } = seats;
		await expect(ana.locator('#game-surface-intro')).toHaveText(labels.surface_intro.board_touch);
		await expectPhoneReady(seats, name);
		const squares = ana.locator(`#board ${square}`);
		await expectTargets(squares, smallest);
		await expectApart(squares);
		await expect(squares.nth(2)).toHaveRole('button');
		await expect(squares.nth(2)).toHaveAccessibleDescription(labels.square_touch_options_hint);
		await squares.nth(2).scrollIntoViewIfNeeded();
		await reviewThemes(ana, testInfo, `touch-${name}`);

		// A tap and a long press open the same menu, and leaving it goes back to the square.
		for (const open of [() => squares.nth(2).tap(), () => hold(squares.nth(2))]) {
			await open();
			await expectBesideOpener(menu(ana), squares.nth(2));
			await expectTargets(menu(ana).locator('[role^="menuitem"]'), 44);
			await flushAxeAudit(ana);
			await entry(ana, labels.actions.close_menu).tap();
			await expect(menu(ana)).toHaveCount(0);
			await expect(squares.nth(2)).toBeFocused();
		}

		// From a square to the whole game, and the turn is played from there.
		await squares.nth(2).tap();
		await entry(ana, labels.actions.more).tap();
		await expect(entry(ana, labels.actions.roll_dice)).toBeVisible();
		await flushAxeAudit(ana);
		await scriptDice(4);
		await entry(ana, labels.actions.roll_dice).tap();
		await expectAnnouncement(seats.berto, /Ana .*4/);
		await flushAxeAudit(ana);
		await flushAxeAudit(seats.berto);
	});
}

test('track: my square is one tap away, and the mark follows my piece without moving the focus', async ({ browser }) => {
	const { ana } = await startOnPhone(browser, 'snakes-and-ladders');
	const square = (n: number) => ana.locator(`#track-square-${n}`);
	await scriptDice(3);
	await actionButton(ana, 'rollDice').tap();
	// The roll button goes away under the finger: the next control takes the focus.
	await expect(moreActions(ana)).toBeFocused();
	await expect(square(3)).toHaveClass(/focused/);
	await expect(square(3)).not.toBeFocused();
	await expect(square(3)).toHaveAccessibleName(/Ana/);
	await moreActions(ana).tap();
	await entry(ana, labels.actions.focus_my_square).tap();
	await expect(square(3)).toBeFocused();
	await flushAxeAudit(ana);

	// What was said can be read again, newest first, and heard again.
	await moreActions(ana).tap();
	await entry(ana, labels.actions.last_announcements).tap();
	const lines = menu(ana).last().getByRole('menuitem').filter({ hasText: /casilla 3/ });
	await expect(lines.first()).toBeVisible();
	await expectNoSidewaysScroll(ana, 'the last announcements on a phone');
	await flushAxeAudit(ana);
	const line = (await lines.first().textContent())!;
	await ana.evaluate(() => { (window as unknown as { __announcements: string[] }).__announcements.length = 0; });
	await lines.first().tap();
	await expectAnnouncement(ana, new RegExp(line.trim().replace(/[^\p{L}\d ]/gu, '.')));
	await expect(moreActions(ana)).toBeFocused();

	// The details of a player speak of this game, and give the focus back to their button.
	const info = ana.locator('.player-card__btn[data-action="info"]').first();
	await expect(info).toHaveAccessibleName(`${labels.player_info_action}: Ana`);
	await info.tap();
	const details = ana.locator('.player-detail-dialog');
	await expect(details).toContainText((labels.track_cell as string).replace('{{square}}', '3').replace('{{total}}', '100'));
	await expect(details).not.toContainText(labels.player_detail_no_properties);
	await expectTargets(details.getByRole('button'), 44);
	await flushAxeAudit(ana);
	await details.getByRole('button', { name: labels.player_detail_close }).tap();
	await expect(info).toBeFocused();

	// The board itself is nothing to stand on: the focus goes on to my square.
	await expect(ana.locator('#board')).toHaveAttribute('role', 'group');
	await ana.locator('#board').evaluate(el => el.focus());
	await expect(square(3)).toBeFocused();
});

test('race: my pieces are listed in the menu and take me to them', async ({ browser }) => {
	const { ana } = await startOnPhone(browser, 'galactic-race');
	await moreActions(ana).tap();
	await entry(ana, labels.actions.focus_my_pieces).tap();
	const pieces = menu(ana).last().getByRole('menuitem');
	await expect(pieces.first()).toBeVisible();
	await flushAxeAudit(ana);
	await pieces.first().tap();
	await expect(ana.locator('.race-zone__home:focus')).toHaveCount(1);
	await flushAxeAudit(ana);

	// So are everybody's, and the squares where they come out and turn off.
	for (const list of [labels.actions.focus_pieces, labels.actions.focus_landmarks]) {
		await moreActions(ana).tap();
		await entry(ana, list).tap();
		await expect(menu(ana).last().getByRole('menuitem').nth(1)).toBeVisible();
		await flushAxeAudit(ana);
		await entry(ana, labels.actions.close_menu).last().tap();
		await expect(menu(ana)).toHaveCount(0);
	}
});

test('race: the choice says the roll it comes from, and a tap on the board closes it', async ({ browser }) => {
	const { ana, berto } = await startOnPhone(browser, 'galactic-race');
	const roll = async (page: typeof ana, value: number) => {
		await scriptDice(value);
		await actionButton(page, 'rollDice').click();
	};
	const square = (n: number) => ana.locator(`.race-cell[data-square="${n}"]`);
	await roll(ana, 5);
	await roll(berto, 5);
	await roll(ana, 5);
	await expect(square(5).locator('.race-piece--barrier')).toHaveCount(2);
	await roll(berto, 1);

	await moreActions(ana).tap();
	await entry(ana, labels.actions.focus_barriers).tap();
	await flushAxeAudit(ana);
	await menu(ana).last().getByRole('menuitem').first().tap();
	await expect(square(5)).toBeFocused();

	await roll(ana, 6);
	const dialog = ana.locator('.game-dialog.dialog-race-choice');
	const reason = dialog.locator('p');
	await expect(reason).toHaveText('Sacas un 6.');
	await expect(reason).toBeFocused();
	await expectNoSidewaysScroll(ana, 'the choice of a piece on a phone');
	await flushAxeAudit(ana);
	await dialog.locator('.dialog-minimize').tap();
	await square(11).tap();
	await expect(dialog).toBeHidden();
	await expect(ana.locator('.race-cell--highlight')).toHaveCount(0);
	await expectAnnouncement(berto, /Ana avanza una ficha hasta la casilla 11/);
	expect(await ana.evaluate(() => document.activeElement === document.body)).toBe(false);
	await flushAxeAudit(ana);
});

test('trivia: a landing says so and is chosen with a tap', async ({ browser }) => {
	const { ana, berto } = await startOnPhone(browser, 'wheel-of-wits');
	await scriptDice(4);
	await actionButton(ana, 'rollDice').tap();
	const dialog = ana.locator('#game-dialog-nonmodal');
	await expect(dialog).toBeVisible();
	await expect(dialog.locator('p')).toHaveText('Sacas un 4');
	await expect(dialog.locator('p')).toBeFocused();
	// The landings go round the wheel from twelve o'clock.
	const hours = (await dialog.locator('.dialog-buttons button').allTextContents()).map(text => Number(/a las (\d+)/.exec(text)?.[1]));
	expect(hours).toEqual([12, 2, 4, 6, 8, 10]);
	await expectNoSidewaysScroll(ana, 'the choice of a landing on a phone');
	await flushAxeAudit(ana);
	const minimize = dialog.locator('.dialog-minimize');
	await expectTargets(minimize, 44);
	expect(await minimize.evaluate(button => button.previousElementSibling?.className)).toBe('dialog-title');
	// A phone on its side: every landing can be scrolled to, inside the dialog.
	await ana.setViewportSize({ width: 727, height: 200 });
	const last = dialog.locator('.dialog-buttons button').last();
	await last.scrollIntoViewIfNeeded();
	await expect(last).toBeInViewport({ ratio: 0.9 });
	await flushAxeAudit(ana);
	await ana.setViewportSize(PHONE);
	await minimize.scrollIntoViewIfNeeded();
	await minimize.tap();
	// The question waits for an answer: nothing rolls again, and the menu goes back to it.
	await moreActions(ana).tap();
	await expect(entry(ana, labels.actions.roll_dice)).toHaveCount(0);
	await flushAxeAudit(ana);
	await entry(ana, (labels.actions.back_to_dialog as string).replace('{{title}}', labels.trivia_choose_destination)).tap();
	// Where it opened: on the line that says why it asks.
	await expect(dialog.locator('.dialog-content [autofocus]')).toBeFocused();
	await dialog.locator('.dialog-minimize').tap();
	const landing = ana.locator('.trivia-cell[data-node="R0"]');
	await expect(landing).toHaveAccessibleName(new RegExp(labels.trivia_cell_destination));
	await flushAxeAudit(ana);
	await landing.tap();
	await expectAnnouncement(berto, /Ana cae en la casa de Geografía/);

	// The question says what it is worth, and an empty answer is refused out loud.
	const question = ana.locator('#game-dialog');
	const answer = question.locator('input[type="text"]');
	await expect(answer).toBeFocused();
	await expect(answer).toHaveAccessibleDescription('Por el quesito de Geografía.');
	await question.getByRole('button', { name: labels.trivia_answer_submit }).tap();
	await expectAnnouncement(ana, /Escribe una respuesta primero/);
	await expect(answer).toBeFocused();
	await flushAxeAudit(ana);

	// Whoever waits can ask what for.
	await berto.locator('#more-game-actions').click();
	await entry(berto, labels.actions.trivia_question).click();
	await expectAnnouncement(berto, /Pregunta de Geografía para Ana/);
	await flushAxeAudit(berto);
});

test('a shake takes the roll in a game whose whole turn is the die, and says no more than that', async ({ browser }) => {
	const { ana, berto } = await startOnPhone(browser, 'snakes-and-ladders');
	await ana.locator('#settings-button').tap();
	const toggle = menu(ana).getByRole('menuitemcheckbox', { name: labels.actions.shake_default_action });
	await expect(toggle).toHaveAttribute('aria-checked', 'false');
	await toggle.tap();
	await expectAnnouncement(ana, new RegExp(labels.actions.shake_enabled));
	await flushAxeAudit(ana);
	if (await menu(ana).count()) await entry(ana, labels.actions.close_menu).tap();
	await scriptDice(5);
	await shake(ana);
	await expectAnnouncement(berto, /Ana .*5/);
	await flushAxeAudit(ana);
});

test('the shake turned on in the lobby is on at the table', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	await gotoLobbyHome(ana);
	const settings = ana.locator('#settings-button');
	const toggle = ana.getByRole('menuitemcheckbox', { name: labels.actions.shake_default_action });
	await settings.tap();
	await expect(toggle).not.toBeChecked();
	await expectTargets(menu(ana).locator('[role^="menuitem"]'), 44);
	await toggle.tap();
	await expect(ana.locator('#lobby-live')).toHaveText(labels.actions.shake_enabled);
	await settings.tap();
	await expect(toggle).toBeChecked();
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');

	const code = await createGame(ana, 'Ana', 'snakes-and-ladders');
	const berto = await newPlayerPage(browser);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	await settings.tap();
	await expect(toggle).toBeChecked();
	await flushAxeAudit(ana);
});

test('back from the background, the next tap gives the sounds a new audio context', async ({ browser }) => {
	const { ana } = await startOnPhone(browser, 'snakes-and-ladders', { prepare: page => page.addInitScript(() => {
		const contexts: AudioContext[] = [];
		const Native = window.AudioContext;
		window.AudioContext = class extends Native { constructor() { super(); contexts.push(this); } };
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			// The one-sample buffer only opens the output.
			if (this.buffer!.length > 1) document.documentElement.dataset.soundedIn = String(contexts.indexOf(this.context as AudioContext));
			return start.apply(this, args);
		};
		Object.assign(window, { audioStates: () => contexts.map(context => context.state) });
	}) });
	const states = () => ana.evaluate(() => (window as unknown as { audioStates(): string[] }).audioStates());
	await moreActions(ana).tap();
	await expect.poll(states).toEqual(['running']);
	await entry(ana, labels.actions.close_menu).tap();
	await ana.evaluate(() => {
		for (const hidden of [true, false]) {
			Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
			document.dispatchEvent(new Event('visibilitychange'));
		}
	});
	await moreActions(ana).tap();
	await expect.poll(states).toEqual(['closed', 'running']);
	await flushAxeAudit(ana);
	await scriptDice(5);
	await entry(ana, labels.actions.roll_dice).tap();
	await expect(ana.locator('html')).toHaveAttribute('data-sounded-in', '1');
	await flushAxeAudit(ana);
});

for (const [board, square] of [
	['snakes-and-ladders', '#track-square-3'],
	['galactic-race', '.race-cell.board-cell--touch'],
	['wheel-of-wits', '.board-cell--touch'],
	['classic-chess', '#chess-square-g1'],
	['galactic-empire', '#property-square-1'],
]) {
	test(`${board}: the menus of a square and of the game are in the actions rotor`, async ({ browser }) => {
		const { ana } = await startOnPhone(browser, board, { prepare: pretendRotor });
		for (const thing of [ana.locator(square).first(), moreActions(ana)]) {
			const offered = await rotorOf(thing);
			await hold(thing);
			await expect(menu(ana)).toBeVisible();
			const entries = await menu(ana).locator('[role^="menuitem"]').allTextContents();
			expect(offered).toEqual(entries.filter(name => name !== labels.actions.close_menu));
			await flushAxeAudit(ana);
			await entry(ana, labels.actions.close_menu).first().tap();
			await expect(menu(ana)).toHaveCount(0);
			expect(await rotorOf(thing), 'and still there once the menu is closed').toEqual(offered);
		}
	});
}
