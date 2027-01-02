// match-lost.spec.ts — a stored match that can never be played on again is over, and every
// seat is told so once.
//
// A table can be left saying a match is running with nothing beside it to play that match on (a
// server stopped mid-match whose content did not survive, a match saved by an older server). The
// first seat to open such a table is what finds out: the server ends the match, the table goes
// back to rest with everyone still seated, and each human seat sees ONE native dialog it has to
// close. The server remembers who has closed it, so it is seen once per seat, whatever the device
// and however many times the page is loaded, and never again once the host starts another match.
//
// The stuck table is made by a test-only endpoint (`strandMatch`), since reaching it for real
// takes a server restart; everything after that is the real path, from the real pages.

import type { Browser, Page } from '../helpers/test';
import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	appI18n,
	createGame,
	expectAnnouncement,
	gameIdOf,
	gotoLobbyHome,
	joinGame,
	newPlayerPage,
	resetDice,
	startGame,
	strandMatch,
	switchTheme,
} from '../helpers/game';
import { PHONE, expectTargets } from '../helpers/touch';

const BOARD = 'snakes-and-ladders';

test.beforeEach(async () => {
	await resetDice();
});

const words = (lang: string) => appI18n(lang).table as Record<string, string>;
const notice = (page: Page, lang = 'es') => page.getByRole('dialog', { name: words(lang).matchLostTitle, exact: true });
const closeButton = (page: Page, lang = 'es') =>
	notice(page, lang).getByRole('button', { name: appI18n(lang).common.close as string, exact: true });

/**
 * Count the times this player's browser is ANSWERED after telling the server the notice is
 * closed. Closing the dialog sends that in the background, so a scenario that reloads or leaves
 * right after it has to wait for the answer first, or it would be racing its own page. Installed
 * before the first navigation and kept on the Node side, so the count survives the reloads.
 */
async function countAcknowledgements(page: Page): Promise<() => number> {
	let answered = 0;
	await page.context().exposeFunction('__noticeAcknowledged', () => { answered++; });
	await page.context().addInitScript(() => {
		let live: any;
		Object.defineProperty(window, '__corroConnection', {
			configurable: true,
			get: () => live,
			set: (connection: any) => {
				live = connection;
				const invoke = connection.invoke.bind(connection);
				connection.invoke = (method: string, ...args: unknown[]) => {
					const sent = invoke(method, ...args);
					if (method === 'AcknowledgeInterruptedMatch') {
						sent.then(() => (window as any).__noticeAcknowledged(), () => { /* the page sends it again */ });
					}
					return sent;
				};
			},
		});
	});
	return () => answered;
}

/** The table at rest, drawn from the document the server sent: the point after which a notice would be up. */
async function expectTableAtRest(page: Page, seats: number): Promise<void> {
	await expect(page.locator('#table-view')).toBeVisible();
	await expect(page.locator('#table-players li')).toHaveCount(seats);
}

/** Ana hosts a table where Berto sits too, and its match is lost before anybody looks. */
async function strandedTable(browser: Browser, locale = 'es-ES', options: Parameters<typeof newPlayerPage>[2] = {}) {
	const ana = await newPlayerPage(browser, locale, options);
	const berto = await newPlayerPage(browser, locale, options);
	const anaAnswered = await countAcknowledgements(ana);
	const bertoAnswered = await countAcknowledgements(berto);
	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await expectTableAtRest(ana, 2);
	const gameId = gameIdOf(ana);
	return { ana, berto, anaAnswered, bertoAnswered, gameId };
}

/** Type a re-entry code in the lobby and take the seat it names. */
async function claimSeat(page: Page, code: string): Promise<void> {
	await gotoLobbyHome(page);
	await page.click('#go-join-btn');
	await page.fill('#lobby-code-input', code);
	await page.click('#validate-code-button');
	await expect(page.locator('#rejoin-confirm')).toBeVisible();
	await expect(page.locator('#rejoin-confirm-warning')).toBeHidden();
	await page.click('#rejoin-confirm-enter');
	await page.waitForURL(/board\.html/);
}

/** Close the raw websocket under SignalR, as a network blip does. */
async function dropTransport(page: Page): Promise<void> {
	await page.evaluate(() => {
		const hub: any = (window as any).__corroConnection;
		const transport = (hub.connection ?? hub._connection)?.transport;
		// The minified bundle mangles the field name; find the socket by instance.
		const ws = Object.values(transport ?? {}).find((v): v is WebSocket => v instanceof WebSocket);
		if (!ws) throw new Error('websocket not found on the SignalR transport');
		ws.close();
	});
}

/**
 * Write down the title of every dialog the page opens from now on. The reconnection dialog is
 * gone again in the time of one round trip, so what was on screen, and in what order, is read
 * afterwards from here.
 */
async function recordDialogTitles(page: Page): Promise<() => Promise<string[]>> {
	await page.evaluate(() => {
		const seen: string[] = ((window as any).__dialogTitles = []);
		const note = () => {
			const title = document.querySelector('dialog[open] .dialog-title')?.textContent;
			if (title && seen[seen.length - 1] !== title) seen.push(title);
		};
		new MutationObserver(note).observe(document.body, {
			attributes: true, attributeFilter: ['open'], childList: true, characterData: true, subtree: true,
		});
	});
	return () => page.evaluate(() => (window as any).__dialogTitles as string[]);
}

test('a match that cannot be recovered ends: each seat closes one dialog, once, and the host can start another', async ({ browser }) => {
	const { ana, berto, anaAnswered, bertoAnswered, gameId } = await strandedTable(browser);
	const status = appI18n('es').lobby.savedGames.status as Record<string, string>;

	await strandMatch(gameId);

	// Nothing happens until somebody opens the table: from the lobby it still reads as a match
	// in progress.
	await gotoLobbyHome(ana);
	const row = ana.locator('#your-games-list li');
	await expect(row).toHaveCount(1);
	await expect(row).toContainText(status.active);

	// Ana goes back in. There is no match to go back to, so she is at the table, being told why.
	await row.locator('.saved-game-resume').click();
	await ana.waitForURL(/board\.html/);
	await expectTableAtRest(ana, 2);
	await expect(notice(ana)).toBeVisible();
	await expect(notice(ana)).toContainText(words('es').matchLostMessageHost);
	await expect(notice(ana).getByRole('button')).toHaveCount(1);
	await expect(closeButton(ana)).toBeFocused();
	await expect(ana.locator('dialog[open]')).toHaveCount(1);
	await expect(ana.locator('#game-layout')).toBeHidden();
	await flushAxeAudit(ana);

	// Berto never left the table and did nothing: he is told the moment it happens, in the words
	// of somebody who cannot start the next match himself.
	await expect(notice(berto)).toBeVisible();
	await expect(notice(berto)).toContainText(words('es').matchLostMessageGuest);
	await expect(notice(berto)).not.toContainText(words('es').matchLostMessageHost);
	await expect(closeButton(berto)).toBeFocused();
	await expect(berto.locator('dialog[open]')).toHaveCount(1);
	await flushAxeAudit(berto);

	// It is a dialog to close, not one to work around: the keyboard help does not open over it.
	await ana.keyboard.press('Control+F1');
	await ana.keyboard.press('F1');
	await expect(ana.locator('dialog[open]')).toHaveCount(1);
	await expect(notice(ana)).toBeVisible();
	await expect(closeButton(ana)).toBeFocused();
	expect(anaAnswered(), 'nothing is answered before the dialog is closed').toBe(0);

	// Escape closes it as much as the button does, and both leave the player on the table's heading.
	await ana.keyboard.press('Escape');
	await expect(notice(ana)).toBeHidden();
	await expect(ana.locator('#table-heading')).toBeFocused();
	await closeButton(berto).click();
	await expect(notice(berto)).toBeHidden();
	await expect(berto.locator('#table-heading')).toBeFocused();
	await expect.poll(anaAnswered).toBe(1);
	await expect.poll(bertoAnswered).toBe(1);

	// The shortcut the dialog kept out is a live one here: it was the dialog that stopped it.
	await ana.keyboard.press('Control+F1');
	const help = ana.getByRole('dialog', { name: appI18n('es').game.help_title as string });
	await expect(help).toBeVisible();
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(help).toBeHidden();

	// Told once: the table opens at rest from now on, with nothing to close.
	for (const page of [ana, berto]) {
		await page.reload();
		await expectTableAtRest(page, 2);
		await expect(page.locator('#table-heading')).toBeFocused();
		await expect(page.locator('dialog[open]')).toHaveCount(0);
	}
	expect(anaAnswered(), 'a seat that owes nothing sends nothing').toBe(1);
	expect(bertoAnswered()).toBe(1);

	// The lobby tells the truth now too.
	await gotoLobbyHome(ana);
	await expect(row).toContainText(status.waiting_for_players);
	await row.locator('.saved-game-resume').click();
	await ana.waitForURL(/board\.html/);
	await expectTableAtRest(ana, 2);
	await expect(ana.locator('dialog[open]')).toHaveCount(0);

	// And the table is a table again: the host starts the next match, and it is a match.
	await startGame(ana, [ana, berto]);
	for (const page of [ana, berto]) {
		await expect(page.locator('#game-layout')).toBeVisible();
		await expect(page.locator('#table-view')).toBeHidden();
		await expect(page.locator('dialog[open]')).toHaveCount(0);
	}
});

test('the notice follows the seat, not the browser: another device shows it until the seat has closed it', async ({ browser }) => {
	const { ana, berto, anaAnswered, gameId } = await strandedTable(browser);
	const bertoCode = (await berto.locator('#table-rejoin-mount .invite-code__value').textContent())!.trim();
	expect(bertoCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);

	await strandMatch(gameId);
	await ana.reload();
	await expect(notice(ana)).toBeVisible();
	await flushAxeAudit(ana);
	await closeButton(ana).click();
	await expect(ana.locator('#table-heading')).toBeFocused();
	await expect.poll(anaAnswered).toBe(1);

	// Berto is shown it where he sits, and leaves WITHOUT closing it: his seat still owes it.
	await expect(notice(berto)).toBeVisible();
	await flushAxeAudit(berto);
	await berto.context().close();

	// A browser that has never seen this table takes Berto's seat with his re-entry code. Nothing
	// in it remembers anything, and the server does: the notice is waiting for him.
	const secondDevice = await newPlayerPage(browser);
	const secondAnswered = await countAcknowledgements(secondDevice);
	await expect(async () => {
		// The seat is free once the server has seen the first browser go.
		await claimSeat(secondDevice, bertoCode);
	}).toPass();
	await expectTableAtRest(secondDevice, 2);
	await expect(notice(secondDevice)).toBeVisible();
	await expect(notice(secondDevice)).toContainText(words('es').matchLostMessageGuest);
	await expect(closeButton(secondDevice)).toBeFocused();
	await flushAxeAudit(secondDevice);
	await closeButton(secondDevice).click();
	await expect(secondDevice.locator('#table-heading')).toBeFocused();
	await expect.poll(secondAnswered).toBe(1);

	// Closed there, it is closed for the seat: a third browser is shown the table and no dialog.
	await flushAxeAudit(secondDevice);
	await secondDevice.context().close();
	const thirdDevice = await newPlayerPage(browser);
	await expect(async () => {
		await claimSeat(thirdDevice, bertoCode);
	}).toPass();
	await expectTableAtRest(thirdDevice, 2);
	await expect(thirdDevice.locator('#table-heading')).toBeFocused();
	await expect(thirdDevice.locator('dialog[open]')).toHaveCount(0);

	// Ana saw none of that as news: her table never asked her again.
	await expect(ana.locator('dialog[open]')).toHaveCount(0);
	expect(anaAnswered()).toBe(1);
});

test('the notice in English and in the other theme, in the words of each seat', async ({ browser }) => {
	const { ana, berto, gameId } = await strandedTable(browser, 'en-US');
	const startedIn = await ana.locator('html').getAttribute('data-theme');
	await switchTheme(ana);
	await switchTheme(berto);
	await expect(ana.locator('html')).not.toHaveAttribute('data-theme', startedIn ?? '');

	await strandMatch(gameId);
	await ana.reload();

	await expect(notice(ana, 'en')).toBeVisible();
	await expect(notice(ana, 'en')).toContainText(words('en').matchLostMessageHost);
	await expect(closeButton(ana, 'en')).toBeFocused();
	await flushAxeAudit(ana);
	await expect(notice(berto, 'en')).toBeVisible();
	await expect(notice(berto, 'en')).toContainText(words('en').matchLostMessageGuest);
	await expect(closeButton(berto, 'en')).toBeFocused();
	await flushAxeAudit(berto);

	await ana.keyboard.press('Enter');
	await expect(notice(ana, 'en')).toBeHidden();
	await expect(ana.locator('#table-heading')).toBeFocused();
	// Berto was somewhere when it opened over him (the settings button, after changing the theme),
	// and that is where closing it puts him back: the heading is for whoever was nowhere.
	await berto.keyboard.press('Escape');
	await expect(notice(berto, 'en')).toBeHidden();
	await expect(berto.locator('#settings-button')).toBeFocused();
});

test('on a phone the notice fits the screen and its button can be hit', async ({ browser }) => {
	const { ana, berto, gameId } = await strandedTable(browser, 'es-ES', { touch: true, viewport: PHONE });

	await strandMatch(gameId);
	await ana.reload();

	for (const page of [ana, berto]) {
		await expect(notice(page)).toBeVisible();
		// Whole on screen, both ways: a dialog wider or taller than a phone hides its own way out.
		const box = (await notice(page).boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
		expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
		await expectTargets(closeButton(page), 24);
		const button = (await closeButton(page).boundingBox())!;
		expect(button.y, 'the button is inside the dialog').toBeGreaterThanOrEqual(box.y);
		expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height);
		await flushAxeAudit(page);
	}

	await closeButton(ana).tap();
	await expect(notice(ana)).toBeHidden();
	await closeButton(berto).tap();
	await expect(notice(berto)).toBeHidden();
	for (const page of [ana, berto]) await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('a seat whose connection drops and comes back onto a lost match is told once the reconnection dialog is gone', async ({ browser }) => {
	const { ana, berto, anaAnswered, bertoAnswered, gameId } = await strandedTable(browser);
	const game = appI18n('es').game as Record<string, string>;

	await strandMatch(gameId);
	const titles = await recordDialogTitles(berto);

	// Nobody reloads. Berto's connection drops under him and the page joins again by itself,
	// with the reconnection dialog up: that join is what finds the match lost, so the table
	// carrying the notice arrives while another dialog holds the page.
	await dropTransport(berto);

	await expect(notice(berto)).toBeVisible();
	await expect(notice(berto)).toContainText(words('es').matchLostMessageGuest);
	await expect(closeButton(berto)).toBeFocused();
	await expect(berto.locator('dialog[open]')).toHaveCount(1);
	expect(await titles(), 'the reconnection dialog first, and the notice after it, once')
		.toEqual([game.reconnect_modal_title, words('es').matchLostTitle]);
	expect(bertoAnswered(), 'a dialog nobody closed answers nothing').toBe(0);
	await expectTableAtRest(berto, 2);
	await flushAxeAudit(berto);

	// Ana was at the table all along and is told live, as ever.
	await expect(notice(ana)).toBeVisible();
	await flushAxeAudit(ana);

	await closeButton(berto).click();
	await expect(notice(berto)).toBeHidden();
	await expect(berto.locator('#table-heading')).toBeFocused();
	await expect.poll(bertoAnswered).toBe(1);
	await ana.keyboard.press('Escape');
	await expect.poll(anaAnswered).toBe(1);

	for (const page of [ana, berto]) {
		await page.reload();
		await expectTableAtRest(page, 2);
		await expect(page.locator('dialog[open]')).toHaveCount(0);
	}
	expect(bertoAnswered()).toBe(1);
});

test('a notice still open when the host starts the next match goes away by itself, and the keyboard enters the game', async ({ browser }) => {
	const { ana, berto, anaAnswered, bertoAnswered, gameId } = await strandedTable(browser);

	await strandMatch(gameId);
	await ana.reload();
	await expect(notice(ana)).toBeVisible();
	await flushAxeAudit(ana);
	await closeButton(ana).click();
	await expect.poll(anaAnswered).toBe(1);

	// Berto reads his and leaves it there.
	await expect(notice(berto)).toBeVisible();
	await expect(closeButton(berto)).toBeFocused();
	await flushAxeAudit(berto);

	await startGame(ana, [ana, berto]);

	// Nothing stands over Berto's board, and he is in the match as if the dialog had never been:
	// a modal left open would have kept the page behind it out of reach.
	await expect(berto.locator('dialog[open]')).toHaveCount(0);
	await expect(berto.locator('#table-view')).toBeHidden();
	await expect(berto.locator('#game-layout')).toBeVisible();
	await expect(berto.locator('#board')).toBeFocused();
	await berto.keyboard.press('t');
	await expectAnnouncement(berto, /Ana/);
	await flushAxeAudit(berto);
	// He closed nothing, so he answered nothing: the start is what cleared it, for every seat.
	expect(bertoAnswered()).toBe(0);

	await berto.reload();
	await expect(berto.locator('#game-layout')).toBeVisible();
	await expect(berto.locator('#table-view')).toBeHidden();
	await expect(berto.locator('dialog[open]')).toHaveCount(0);
	expect(bertoAnswered()).toBe(0);
	expect(anaAnswered()).toBe(1);
});

// The start is told to the table's group, and a seat whose connection is down is not in it: it
// finds the new match when it joins again, as a state and nothing else. (A page that was IN the
// lost match, with one of its dialogs open, cannot be staged here: `strandMatch` needs a table at
// rest, where no page is in a match. `tableRoomNotice.test.ts` covers that one.)
for (const told of [true, false]) {
	const when = told ? 'with the notice open in front of it' : 'before the match was found lost';
	test(`a seat that lost its connection ${when} comes back onto the next match, and is shown the board and no notice`, async ({ browser }) => {
		const { ana, berto, anaAnswered, bertoAnswered, gameId } = await strandedTable(browser);
		const game = appI18n('es').game as Record<string, string>;
		const negotiate = /\/gamehub\/negotiate/;
		let refused = 0;
		const loseConnection = async () => {
			await berto.route(negotiate, route => { refused++; return route.abort('internetdisconnected'); });
			await dropTransport(berto);
			// Down for good once a new connection has been refused: nothing said from here on reaches him.
			await expect.poll(() => refused).toBeGreaterThan(0);
		};
		const endLostMatch = async () => {
			await ana.reload();
			await expect(notice(ana)).toBeVisible();
			await flushAxeAudit(ana);
			await closeButton(ana).click();
			await expect.poll(anaAnswered).toBe(1);
		};

		await strandMatch(gameId);
		let titles: () => Promise<string[]>;
		if (told) {
			await endLostMatch();
			await expect(notice(berto)).toBeVisible();
			await expect(closeButton(berto)).toBeFocused();
			await flushAxeAudit(berto);
			titles = await recordDialogTitles(berto);
			await loseConnection();
		} else {
			titles = await recordDialogTitles(berto);
			await loseConnection();
			await endLostMatch();
		}

		// Ana starts the next match while Berto hears nothing of it.
		await startGame(ana, [ana]);
		await berto.unroute(negotiate);

		// He is back in a match: the board, nothing over it, and the keyboard playing.
		await expect(berto.locator('#game-layout')).toBeVisible();
		await expect(berto.locator('#table-view')).toBeHidden();
		await expect(berto.locator('#board .track-cell').first()).toBeVisible();
		await expect(berto.locator('dialog[open]')).toHaveCount(0);
		await berto.keyboard.press('t');
		await expectAnnouncement(berto, /Ana/);
		// A notice raised late would have come after the reconnection dialog closed: by now it
		// would be up, and written down.
		await expect(berto.locator('dialog[open]')).toHaveCount(0);
		expect((await titles()).at(-1), 'the reconnection dialog was the last one up: no notice after it').toBe(game.reconnect_modal_title);
		expect(bertoAnswered(), 'he closed nothing, so he answered nothing').toBe(0);
		await flushAxeAudit(berto);

		await berto.reload();
		await expect(berto.locator('#game-layout')).toBeVisible();
		await expect(berto.locator('dialog[open]')).toHaveCount(0);
		expect(bertoAnswered()).toBe(0);
		expect(anaAnswered()).toBe(1);
	});
}

test('a notice that arrives under another dialog waits for it, and is shown when that one is closed', async ({ browser }) => {
	const { ana, berto, bertoAnswered, gameId } = await strandedTable(browser);
	const help = berto.getByRole('dialog', { name: appI18n('es').game.help_title as string });

	await strandMatch(gameId);
	// Berto is reading the keyboard help when Ana opens the table and the match is found lost.
	await berto.keyboard.press('Control+F1');
	await expect(help).toBeVisible();
	await ana.reload();
	await expect(notice(ana)).toBeVisible();
	await flushAxeAudit(ana);

	// The table behind the help is the one that carries the notice by now (the server sends the
	// ended match to every seat at once), and the help is still what Berto has in front of him.
	await expect(notice(berto)).toBeHidden();
	await expect(help).toBeVisible();
	await expect(berto.locator('dialog[open]')).toHaveCount(1);
	await flushAxeAudit(berto);

	await berto.keyboard.press('Escape');
	await expect(help).toBeHidden();
	await expect(notice(berto)).toBeVisible();
	await expect(notice(berto)).toContainText(words('es').matchLostMessageGuest);
	await expect(closeButton(berto)).toBeFocused();
	await expect(berto.locator('dialog[open]')).toHaveCount(1);
	expect(bertoAnswered(), 'closing the help answers nothing').toBe(0);
	await flushAxeAudit(berto);

	await berto.keyboard.press('Enter');
	await expect(notice(berto)).toBeHidden();
	await expect(berto.locator('dialog[open]')).toHaveCount(0);
	await expect.poll(bertoAnswered).toBe(1);
	await berto.reload();
	await expectTableAtRest(berto, 2);
	await expect(berto.locator('dialog[open]')).toHaveCount(0);
});
