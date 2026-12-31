// table.spec.ts — the table itself: what a group can do between games.
//
// A table outlives its matches (docs/tables.md), so the rules the NEXT one will be played with
// are the host's to change while nothing is running. The board-specific effect of each rule is
// covered by the server's rulebook tests; what matters here is that the change reaches the
// server and comes back — which is exactly what a reload proves.

import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { E2E_BASE_URL } from '../playwright.config';
import {
	appI18n, createGame, expectAnnouncement, joinGame, newPlayerPage, packageI18n, startGame,
} from '../helpers/game';
import { expectTargets } from '../helpers/touch';

const PROPERTY_BOARD = 'galactic-empire';
const TRACK_BOARD = 'snakes-and-ladders';

// Reported from a real session: creating a table landed on an empty board. The page focused the
// board container on load — a habit from when it only ever served matches — so a player who was
// merely sitting down at their table was parked inside a role="application" with nothing in it:
// nothing painted, nothing to arrow through, and no browse mode either, because NVDA builds no
// virtual buffer inside an application.
test('creating a table lands ON the table, with no empty board in sight', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', TRACK_BOARD);

	await expect(ana.locator('#table-view')).toBeVisible();
	await expect(ana.locator('#game-layout')).toBeHidden();
	await expect(ana.locator('#table-heading')).toBeFocused();

	// Reported from a real session: "Kastwey, game.token_stout_pint, (anfitrión)". A package's
	// piece names live in ITS bundle, which the table loads a moment after painting, so the
	// roster has to be rebuilt when those words arrive — and never print a key meanwhile.
	const roster = ana.locator('#table-players');
	await expect(roster).toContainText(packageI18n(TRACK_BOARD, 'es').tokens.star as string);
	await expect(roster).not.toContainText(/game\.token_|tokens\./);

	// And the copy is written for whoever reads it: the host is not waiting for the host.
	await expect(ana.locator('#table-intro')).toHaveText(appI18n('es').table.introHost as string);
	await expect(ana.locator('#table-start-btn')).toHaveText(appI18n('es').table.start as string);

	// The actions are a named ARIA toolbar: announced as one, so the reader knows the arrows mean
	// something here — which only holds if they really move. Nothing is hidden; an action that is
	// not on offer is simply not built.
	const actions = ana.getByRole('toolbar', { name: appI18n('es').table.actionsLabel as string });
	await expect(actions.getByRole('button')).toHaveCount(4); // start, back, leave, delete

	// Reported from a real session: reloading a table spoke the server's raw enum — "Esperando
	// para empezar. Estado: WaitingForPlayers" — untranslated in every language, and never on the
	// page, because it was only ever an announcement. The table itself answers that question now.
	// A negative assertion, so it is made after the state that used to trigger it has arrived.
	await ana.reload();
	await expect(ana.locator('#table-view')).toBeVisible();
	await expect(ana.locator('#table-intro')).toHaveText(appI18n('es').table.introHost as string);
	const heard: string[] = await ana.evaluate(() => (window as never as { __announcements?: string[] }).__announcements ?? []);
	expect(heard.filter(line => /WaitingForPlayers|waiting_for_start|Estado:/i.test(line))).toEqual([]);

	await ana.locator('#table-start-btn').focus();
	const focusedId = () => ana.evaluate(() => document.activeElement?.id);
	await ana.keyboard.press('ArrowRight');
	expect(await focusedId()).toBe('table-back');
	await ana.keyboard.press('End');
	expect(await focusedId()).toBe('table-delete');
	await ana.keyboard.press('Home');
	expect(await focusedId()).toBe('table-start-btn');
});

// A board's opponents belong to its world. The engine's own names are deliberately theme-less —
// they have to sit equally beside a mining game and a road trip — so a package declares its own
// (manifest botNames -> its own i18n) and the hat offers THOSE. Asserted against the package's own
// files, never a hardcoded string: the point is that the two agree.
test("the hat offers the BOARD's own bot names, in the reader's language", async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', 'the-mine');
	await expect(ana.locator('#table-view')).toBeVisible();

	const mineBots = Object.values(packageI18n('the-mine', 'es').bots as Record<string, string>);
	const engineBots = Object.values(appI18n('es').lobby.botNames as Record<string, string>);

	await ana.locator('#table-add-bot').click();
	const dialog = ana.locator('.game-dialog.dialog-bot-name');
	await expect(dialog).toBeVisible();
	const box = dialog.locator('#bot-name-input');

	// Rolled a few times: every name comes from the mine, and none from the engine's list.
	for (let roll = 0; roll < 6; roll++) {
		await dialog.locator('#bot-name-random').click();
		const offered = await box.inputValue();
		expect(mineBots).toContain(offered);
		expect(engineBots).not.toContain(offered);
	}
});

test('Add a bot on a phone focuses the name once and does not describe the dialog with its form', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: { width: 375, height: 667 } });
	const labels = appI18n('es');
	await createGame(ana, 'Ana', PROPERTY_BOARD);
	const opener = ana.locator('#table-add-bot');
	await ana.evaluate(() => {
		const opener = document.getElementById('table-add-bot')!;
		document.addEventListener('focusin', event => {
			const target = event.target as HTMLElement;
			if (target.closest('dialog.dialog-bot-name')) {
				opener.dataset.dialogFocus = [opener.dataset.dialogFocus, target.id || target.textContent].filter(Boolean).join(',');
			}
		});
		opener.addEventListener('click', () => {
			const dialog = document.querySelector('dialog.dialog-bot-name');
			opener.dataset.focusAtOpen = dialog?.contains(document.activeElement)
				? document.activeElement?.id : '';
		});
	});
	await opener.tap();
	const dialog = ana.getByRole('dialog', { name: labels.lobby.botNameTitle });
	const input = dialog.getByRole('textbox', { name: labels.lobby.botNameLabel });
	await expect(dialog).toBeVisible();
	await expect(opener).toHaveAttribute('data-focus-at-open', 'bot-name-input');
	await expect(input).toBeFocused();
	await expect(dialog).not.toHaveAttribute('aria-describedby');
	await expect(dialog.getByRole('application')).toHaveCount(0);

	for (const theme of ['light', 'dark']) {
		await ana.locator('html').evaluate((html, value) => html.setAttribute('data-theme', value), theme);
		await flushAxeAudit(ana);
		await testInfo.attach(`bot-name-${theme}`, { body: await dialog.screenshot(), contentType: 'image/png' });
	}
	await expect(opener).toHaveAttribute('data-dialog-focus', 'bot-name-input');

	await input.fill('Test bot');
	await ana.keyboard.press('Tab');
	await expect(dialog.locator('#bot-name-random')).toBeFocused();
	await dialog.getByRole('button', { name: labels.common.cancel }).tap();
	await expect(dialog).toBeHidden();
	await expect(opener).toBeFocused();
});

test('joining a table lands there too, and the board only appears with a match in it', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);

	await joinGame(berto, code, 'Berto');
	await expect(berto.locator('#table-view')).toBeVisible();
	await expect(berto.locator('#game-layout')).toBeHidden();
	// A guest IS waiting for the host, and is told so instead of being given a dead button.
	await expect(berto.locator('#table-intro')).toHaveText(appI18n('es').table.introGuest as string);
	await expect(berto.locator('#table-start-btn')).toBeHidden();
	// …and the actions a guest is not offered are absent, not hidden: nothing to be counted.
	await expect(berto.getByRole('toolbar', { name: appI18n('es').table.actionsLabel as string })
		.getByRole('button')).toHaveCount(2); // back, leave — no start, no delete

	await ana.locator('#table-start-btn').click();
	for (const page of [ana, berto]) {
		await expect(page.locator('#game-layout')).toBeVisible();
		await expect(page.locator('#table-view')).toBeHidden();
		// …and the keyboard enters the game, which is the whole point of a board appearing.
		await expect(page.locator('#board')).toBeFocused();
	}
});

test('leaving a table passes the sceptre on, and the table hears both', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const carla = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');

	// Nobody but the host is offered the way to end the table for everyone.
	await expect(berto.locator('#table-delete')).toBeHidden();
	await expect(ana.locator('#table-delete')).toBeVisible();

	// The host leaves: the sceptre goes to the next person who arrived, not to the last.
	await ana.locator('#table-abandon').click();
	const confirm = ana.locator('.game-dialog.dialog-confirm, .game-dialog');
	await confirm.getByRole('button', { name: appI18n('es').table.abandonConfirmYes as string }).click();
	// The lobby is served per language (/ or /es/), so assert the PLACE, not the address.
	await expect(ana.locator('#view-home')).toBeVisible();

	for (const page of [berto, carla]) {
		await expect(page.locator('#table-players li')).toHaveCount(2);
		await expectAnnouncement(page, /Ana ha abandonado la mesa/i);
		await expectAnnouncement(page, /Berto es el anfitrión/i);
	}
	// And the sceptre is not just spoken: Berto can now start a match, Carla still cannot.
	await expect(berto.locator('#table-start-btn')).toBeVisible();
	await expect(carla.locator('#table-start-btn')).toBeHidden();
	await expect(berto.locator('#table-delete')).toBeVisible();
});

// Reported live: every host button on the roster was its own tab stop, so a table of eight people
// cost sixteen presses to walk past. The roster is now the SAME widget the match uses for its
// players panel: one tab stop, arrows between people, Right into a person's actions.
test('the roster is one tab stop, with a person\'s actions behind the arrow key', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await joinGame(berto, code, 'Berto');
	await expect(ana.locator('#table-players li')).toHaveCount(2);

	const tabIndexes = () => ana.evaluate(() => ({
		rows: [...document.querySelectorAll<HTMLElement>('#table-players .player-item')].map(r => r.tabIndex),
		actions: [...document.querySelectorAll<HTMLElement>('#table-players .player-item__actions button')]
			.map(b => b.tabIndex),
	}));
	expect(await tabIndexes()).toEqual({ rows: [0, -1], actions: [-1] });

	// Arriving at a person reads that person, as one line — not the row glued to its buttons.
	const rows = ana.locator('#table-players .player-item');
	await expect(rows.first()).toHaveAccessibleName(/^Ana, .+, .*anfitrión.*\.$/);

	await rows.first().focus();
	await ana.keyboard.press('ArrowDown');
	await expect(rows.nth(1)).toBeFocused();
	await ana.keyboard.press('ArrowRight');
	await expect(ana.locator('#table-players .player-item__make-host')).toBeFocused();
	await ana.keyboard.press('Escape');
	await expect(rows.nth(1)).toBeFocused();
	await flushAxeAudit(ana);

	// Shift+F10 mirrors the same action as a menu, for anyone who never learns the arrow.
	await ana.keyboard.press('Shift+F10');
	const menu = ana.getByRole('menu', { name: appI18n('es').table.playerMenuLabel as string });
	await expect(menu.getByRole('menuitem')).toHaveCount(1);
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(rows.nth(1)).toBeFocused();
});

test('the host can hand the sceptre over without leaving', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await joinGame(berto, code, 'Berto');

	await ana.locator('#table-players .player-item__make-host').click();

	await expect(berto.locator('#table-start-btn')).toBeVisible();
	await expect(ana.locator('#table-start-btn')).toBeHidden();
	// Ana is still sitting at her table — she gave the sceptre away, not her seat.
	await expect(ana.locator('#table-players li')).toHaveCount(2);
	await expectAnnouncement(ana, /Berto es el anfitrión/i);
});

test('the host deleting the table takes everyone home with it', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await joinGame(berto, code, 'Berto');

	await ana.locator('#table-delete').click();
	// Scoped to the dialog: its confirm button carries the same words as the one that opened it.
	await ana.locator('.game-dialog')
		.getByRole('button', { name: appI18n('es').table.deleteConfirmYes as string }).click();

	// Nobody is left staring at a page with nothing behind it, and Berto is told why before he goes.
	await expect(ana.locator('#view-home')).toBeVisible();
	const told = berto.getByRole('dialog', { name: appI18n('es').game.game_deleted_title as string });
	await expect(told).toContainText(appI18n('es').game.game_deleted_message as string);
	await flushAxeAudit(berto);
	await told.getByRole('button').first().click();
	await expect(berto.locator('#view-home')).toBeVisible();
	// …and it is gone from the list too, not offering a way back into nothing.
	await expect(berto.locator('#your-games-empty')).toBeVisible();
});

// Found while playing a table: the host, and only the host, heard the start announced twice —
// "La partida ha comenzado. La partida ha comenzado." in one breath, because the announcer merges
// two writes that land inside its clear gap. The hub was sending GameStarted to the lobby GROUP
// and then again to the CALLER, who is in that group, so the client announced what it received:
// twice. A guest, reached only by the broadcast, always heard it once — which is why nobody
// noticed. Both sides are asserted here: the count is only meaningful next to a working one.
test('starting the match is announced once — to the host as much as to a guest', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	const line = appI18n('es').game.game_has_started as string;
	// Wait for the line before counting, or an empty log would pass for "heard once, not twice".
	await expectAnnouncement(ana, new RegExp(line));
	await expectAnnouncement(berto, new RegExp(line));

	// Count the OCCURRENCES, not the entries: the two sends arrive close enough that the
	// announcer coalesces them into a single line holding the sentence twice, which is exactly
	// what a screen reader then reads out.
	const timesHeard = async (page: typeof ana) => await page.evaluate((sentence) => {
		const log: string[] = (window as any).__announcements ?? [];
		return log.join(' ').split(sentence).length - 1;
	}, line);

	expect(await timesHeard(ana), 'the host hears it once').toBe(1);
	expect(await timesHeard(berto), 'a guest hears it once').toBe(1);
});

test('the host changes the board rules for the next match, and the change sticks', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', PROPERTY_BOARD);
	await expect(ana.locator('#table-view')).toBeVisible();

	const rules = ana.locator('#table-rules');
	await expect(rules).toBeVisible();
	await rules.evaluate(el => { (el as HTMLDetailsElement).open = true; });
	await flushAxeAudit(ana);

	// Reported from a real session: "al expandir las reglas, todas aparecen con sus claves de
	// traducción". The panel is built from the package's rule CATALOGUE, which arrives before its
	// WORDS do — and it is built once, so the labels have to be re-resolved where they stand. The
	// previous test only read checkbox states, which are just as true in a panel full of keys.
	const fields = ana.locator('#table-rules-fields');
	const packageWords = packageI18n(PROPERTY_BOARD, 'es').rules;
	await expect(fields).toContainText(packageWords.group.auctions as string);
	await expect(fields).toContainText(packageWords.startingMoney as string);
	await expect(fields).not.toContainText(/rules\./);

	// The panel opens on the board's own default; flipping one is saved for the next match.
	const auction = ana.locator('#table-rules-fields [data-rule-id="auctionOnDecline"]');
	await expect(auction).toBeChecked();
	await auction.dispatchEvent('click');
	await expectAnnouncement(ana, /reglas guardadas/i);

	// The proof it reached the server: a reload rebuilds the panel from the table, not from the
	// board's defaults.
	await ana.reload();
	await expect(ana.locator('#table-view')).toBeVisible();
	await ana.locator('#table-rules').evaluate(el => { (el as HTMLDetailsElement).open = true; });
	await expect(ana.locator('#table-rules-fields [data-rule-id="auctionOnDecline"]')).not.toBeChecked();
});

test('a guest is not offered the rules, and a board that declares none offers them to nobody', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);

	// A board with no declared house rules: not even the host gets a panel.
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await expect(ana.locator('#table-view')).toBeVisible();
	await expect(ana.locator('#table-rules')).toBeHidden();

	// And the rules are the host's to set: a guest reads the game's own guide instead.
	await joinGame(berto, code, 'Berto');
	await expect(berto.locator('#table-view')).toBeVisible();
	await expect(berto.locator('#table-rules')).toBeHidden();
});

// The board does not load forms.css, so until now nothing dressed its fields: the table's invite
// box and its language picker came out in the BROWSER's colours — pure black ink on white here,
// #3b3b3b in the dark theme — beside panels wearing the app's. Axe says nothing, because the
// browser's own pairing contrasts perfectly well; it is simply not this application's.
test('the table\'s own fields are dressed by the theme, not by the browser', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'es-ES');
	await createGame(ana, 'Ana', TRACK_BOARD);
	await expect(ana.locator('#table-view')).toBeVisible();

	// What the page says a field should be, read from the theme itself rather than pinned to a
	// hex that a palette change would turn into a lie.
	const token = (name: string) => ana.evaluate((property) => {
		const probe = document.createElement('div');
		probe.style.color = `var(${property})`;
		document.body.appendChild(probe);
		const painted = getComputedStyle(probe).color;
		probe.remove();
		return painted;
	}, name);
	const ink = await token('--text');
	const edge = await token('--border-strong');

	for (const field of ['#table-invite-handle', '#table-content-language']) {
		const paint = await ana.locator(field).evaluate(el => {
			const style = getComputedStyle(el);
			return { ink: style.color, border: style.borderColor };
		});
		expect(paint.ink, `${field} writes in the theme's ink`).toBe(ink);
		expect(paint.border, `${field} is edged by the theme`).toBe(edge);
	}
	await flushAxeAudit(ana);
});

test('on a phone, somebody arriving does not take the focus away from the roster', async ({ browser }) => {
	const phone = { touch: true, viewport: { width: 393, height: 727 } };
	const ana = await newPlayerPage(browser, 'es-ES', phone);
	const berto = await newPlayerPage(browser);
	const carla = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await joinGame(berto, code, 'Berto');
	const makeHost = ana.locator('.player-item__make-host');
	await makeHost.focus();
	await joinGame(carla, code, 'Carla');
	await expect(ana.locator('#table-players > li')).toHaveCount(3);
	await expect(makeHost.first()).toBeFocused();
	await expectTargets(makeHost, 44);
	await expect(ana.locator('.table-view__players-surface')).toHaveAttribute('role', 'group');
	await flushAxeAudit(ana);
});
