// match-content.spec.ts — what a match is played with is told ONCE, not with every move.
//
// Boards, card catalogues, the rules in effect and the package's names and art are the match's
// CONTENT: the server sends them in one `MatchContent` message when the match starts, and every
// `GameStateChanged` after that only names them (`contentId`). The client puts the two together
// again before anything draws or speaks. These scenarios stand at the moments where that could go
// wrong — a page opened mid-match (nothing was pushed to it: it has to ask), a transport that
// drops and comes back (it must NOT ask again), a second match at the same table (the old content
// must not be read into it) — and read the wire itself in a real browser, so the split is asserted
// where it travels and not only where it is composed.
//
// HONEST LIMIT: the squares' overlay is proved here with an OWNED and a MORTGAGED square. A BUILT
// one needs a whole colour group, which is a lap of scripted dice away; buildings ride the same
// `squareStates` entry and are asserted on the server (MatchContentTests).

import type { Page } from '../helpers/test';
import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	actionButton,
	appI18n,
	buyPendingProperty,
	createGame,
	expectAnnouncement,
	joinGame,
	newPlayerPage,
	packageI18n,
	resetDice,
	roll,
	spoken,
	startGame,
} from '../helpers/game';

/** One message seen on a player's SignalR connection, in the order it travelled. */
interface WireRecord {
	event: 'MatchContent' | 'GameStateChanged' | 'GetMatchContent';
	contentId?: string;
	/** Top-level keys of a state, or the keys of a content message's `content`. */
	keys: string[];
	/** UTF-8 size of the payload as JSON. */
	bytes: number;
	squareStates?: { index: number; ownerId?: string | null; smallBuildings: number; bigBuildings: number; mortgaged: boolean }[] | null;
}

/**
 * Listen to everything this player's browser is sent about a match, and to every time it asks for
 * the content. Installed before the first navigation and kept on the Node side, so the record
 * survives the reloads these scenarios are about. The client publishes its live connection as
 * `window.__corroConnection`; the listeners go on the moment it does, before it is started.
 */
async function recordWire(page: Page): Promise<WireRecord[]> {
	const wire: WireRecord[] = [];
	await page.context().exposeFunction('__recordWire', (record: WireRecord) => { wire.push(record); });
	await page.context().addInitScript(() => {
		const report = (record: unknown) => (window as any).__recordWire(record);
		const bytes = (payload: unknown) => new TextEncoder().encode(JSON.stringify(payload)).length;
		let live: any;
		Object.defineProperty(window, '__corroConnection', {
			configurable: true,
			get: () => live,
			set: (connection: any) => {
				live = connection;
				connection.on('MatchContent', (message: any) => report({
					event: 'MatchContent', contentId: message.contentId, keys: Object.keys(message.content), bytes: bytes(message),
				}));
				connection.on('GameStateChanged', (state: any) => report({
					event: 'GameStateChanged', contentId: state.contentId, keys: Object.keys(state), bytes: bytes(state),
					squareStates: state.squareStates,
				}));
				const invoke = connection.invoke.bind(connection);
				connection.invoke = (method: string, ...args: unknown[]) => {
					if (method === 'GetMatchContent') report({ event: 'GetMatchContent', keys: [], bytes: 0 });
					return invoke(method, ...args);
				};
			},
		});
	});
	return wire;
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

const count = (wire: WireRecord[], event: WireRecord['event']) => wire.filter(record => record.event === event).length;
const states = (wire: WireRecord[]) => wire.filter(record => record.event === 'GameStateChanged');

/** Every state names the content and carries none of it. */
function expectStatesWithoutContent(wire: WireRecord[], content: WireRecord): void {
	expect(states(wire).length, 'at least one state was sent').toBeGreaterThan(0);
	for (const state of states(wire)) {
		expect(state.contentId, 'a state names the content it is played with').toBe(content.contentId);
		expect(state.keys.filter(key => content.keys.includes(key)), 'a state carries no content key').toEqual([]);
		expect(state.bytes, 'a state is a fraction of its content').toBeLessThan(12_000);
	}
}

/** The lines of the active-rules dialog (Ctrl+Shift+F1), read and closed again. */
async function rulesLines(page: Page): Promise<string[]> {
	await page.locator('#board').focus();
	await page.keyboard.press('Control+Shift+F1');
	const dialog = page.locator('.game-dialog.dialog-game-rules');
	await expect(dialog.locator('.game-rules-list li').first()).toBeVisible();
	const lines = await dialog.locator('.game-rules-list li').allTextContents();
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	return lines;
}

test.beforeEach(async () => {
	await resetDice();
});

test('a property match is told its content once: a reconnect reuses it, a reload asks for it', async ({ browser }, testInfo) => {
	const BOARD = 'galactic-empire';
	const pkg = packageI18n(BOARD, 'es');
	const app = appI18n('es');

	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const anaWire = await recordWire(ana);
	const bertoWire = await recordWire(berto);

	// A house rule away from the board's default, so the rules read later can only come from the
	// content of THIS match and not from a fallback.
	const code = await createGame(ana, 'Ana', BOARD, { houseRules: { auctionOnDecline: false } });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// ── Start: one content message per seat, and it comes before the first state. ──
	for (const wire of [anaWire, bertoWire]) {
		await expect.poll(() => count(wire, 'GameStateChanged')).toBeGreaterThan(0);
		expect(count(wire, 'MatchContent'), 'the content is pushed once at start').toBe(1);
		expect(count(wire, 'GetMatchContent'), 'a seat that was told does not ask').toBe(0);
		expect(wire.findIndex(r => r.event === 'MatchContent')).toBeLessThan(wire.findIndex(r => r.event === 'GameStateChanged'));
	}
	const content = anaWire.find(record => record.event === 'MatchContent')!;
	expect(content.keys).toEqual(expect.arrayContaining(['squares', 'settings', 'decks', 'tokens', 'groups', 'currency', 'terminology']));

	// ── Ana buys square 3 and mortgages it; Berto buys square 6. ──
	await roll(ana, 1, 2);
	await buyPendingProperty(ana);
	await expect(actionButton(ana, 'buyProperty')).toHaveCount(0);
	await actionButton(ana, 'manageProperties').click();
	const manage = ana.locator('dialog.manage-dialog');
	const row = manage.locator('.manage-item').first();
	await expect(row).toHaveAttribute('aria-label', new RegExp(`60 ${pkg.currency.name}`));
	await manage.locator('.manage-item__btn', { hasText: /hipotecar/i }).first().click();
	await expect(row).toHaveAttribute('aria-label', new RegExp(app.game.manage_state_mortgaged));
	await manage.locator('.manage-panel__close').click();
	await expect(manage).toBeHidden();
	await actionButton(ana, 'endTurn').click();
	await expect(actionButton(berto, 'rollDice')).toBeVisible();
	await roll(berto, 2, 4);
	await buyPendingProperty(berto);
	await expect(ana.locator('.square[data-index="6"] .owner-badge')).toBeVisible();

	// ── On the wire: every state names the content and carries none of it; the squares travel as
	// the two something has happened to, by position. ──
	for (const wire of [anaWire, bertoWire]) {
		expectStatesWithoutContent(wire, content);
		expect(count(wire, 'MatchContent'), 'moves do not resend the content').toBe(1);
	}
	await expect.poll(() => states(anaWire).at(-1)!.squareStates?.map(square => square.index)).toEqual([3, 6]);
	const [third, sixth] = states(anaWire).at(-1)!.squareStates!;
	expect(third).toMatchObject({ index: 3, smallBuildings: 0, bigBuildings: 0, mortgaged: true });
	expect(sixth).toMatchObject({ index: 6, smallBuildings: 0, bigBuildings: 0, mortgaged: false });
	expect(third.ownerId).toBeTruthy();
	expect(sixth.ownerId).toBeTruthy();
	expect(third.ownerId).not.toBe(sixth.ownerId);

	const boardIsIntact = async (page: Page) => {
		await expect(page.locator('#board .square')).toHaveCount(pkgSquareCount);
		await expect(page.locator('.square[data-index="3"] .owner-badge')).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('.square[data-index="6"] .owner-badge')).toBeVisible();
		await expect(page.locator('.square[data-index="3"]')).toHaveAccessibleName(new RegExp(pkg.squares['3']));
		await expect(page.locator('.square[data-index="3"]')).toHaveAccessibleName(new RegExp(app.game.mortgaged_label));
		await expect(page.locator('.square[data-index="6"]')).not.toHaveAccessibleName(new RegExp(app.game.mortgaged_label));
		await expect(page.locator('.player-token')).toHaveCount(2);
	};
	const pkgSquareCount = await berto.locator('#board .square').count();
	expect(pkgSquareCount).toBeGreaterThan(0);
	await boardIsIntact(ana);
	const rulesBefore = await rulesLines(ana);
	expect(rulesBefore).toContain(spoken('es', 'property_rules_auction', { state: app.game.rules_off }));

	// ── A transport blip: the state is sent again, the content is neither pushed nor asked for. ──
	const beforeDrop = states(anaWire).length;
	await dropTransport(ana);
	await expectAnnouncement(berto, /Ana se ha desconectado/);
	await expectAnnouncement(berto, /Ana se ha vuelto a conectar/);
	await expect.poll(() => states(anaWire).length, 'the rejoin sends a fresh state').toBeGreaterThan(beforeDrop);
	expect(count(anaWire, 'MatchContent'), 'a reconnect is not told the content again').toBe(1);
	expect(count(anaWire, 'GetMatchContent'), 'a warm cache does not ask for the content').toBe(0);
	expectStatesWithoutContent(anaWire, content);
	await boardIsIntact(ana);
	expect(await rulesLines(ana)).toEqual(rulesBefore);

	// ── A reload: nothing is pushed to the new page, so it asks — once — and draws the same board. ──
	const beforeReload = anaWire.length;
	await ana.reload();
	await boardIsIntact(ana);
	const sinceReload = anaWire.slice(beforeReload);
	expect(count(sinceReload, 'GetMatchContent'), 'a cold page asks for the content once').toBe(1);
	expect(count(sinceReload, 'MatchContent'), 'the content is not pushed on a rejoin').toBe(0);
	expectStatesWithoutContent(sinceReload, content);
	expect(await rulesLines(ana)).toEqual(rulesBefore);
	// The currency wording comes from the content as well.
	await actionButton(ana, 'manageProperties').click();
	await expect(manage.locator('.manage-item').first()).toHaveAttribute('aria-label', new RegExp(`60 ${pkg.currency.name}`));
	await expect(manage.locator('.manage-item').first()).toHaveAttribute('aria-label', new RegExp(app.game.manage_state_mortgaged));
	await flushAxeAudit(ana);
	await manage.locator('.manage-panel__close').click();

	// And the match goes on from the reloaded page: Berto ends his turn, Ana rolls.
	await actionButton(berto, 'endTurn').click();
	await expect(actionButton(ana, 'rollDice')).toBeVisible();
	await roll(ana, 1, 3);
	await expectAnnouncement(berto, /Ana tiró 1 \+ 3 = 4/);

	await testInfo.attach('wire-sizes.json', {
		contentType: 'application/json',
		body: JSON.stringify({
			board: BOARD,
			contentBytes: content.bytes,
			stateBytes: states(anaWire).map(state => state.bytes),
		}),
	});
});

test('a card match reloaded mid-game keeps its card art, its hand and its rules', async ({ browser }, testInfo) => {
	const BOARD = 'four-colours';
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const bertoWire = await recordWire(berto);

	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	await expect.poll(() => count(bertoWire, 'GameStateChanged')).toBeGreaterThan(0);
	const content = bertoWire.find(record => record.event === 'MatchContent')!;
	expect(content, 'the content is pushed at start').toBeTruthy();
	expect(content.keys).toEqual(expect.arrayContaining(['sheddingDeck', 'sheddingRules']));

	// Mid-match: Ana has played a card, and the turn is Berto's.
	const hand = (page: Page) => page.locator('.hand-card:not(.hand-card--info)');
	await ana.locator('.hand-card:not(.hand-card--info)', { hasText: /7 amarillo/ }).first().focus();
	await ana.keyboard.press('Enter');
	await expectAnnouncement(berto, /Ana juega un 7 amarillo/);
	await expect(hand(ana)).toHaveCount(6);
	await expect(hand(berto)).toHaveCount(7);
	await expect(hand(berto).locator('[data-card-art="package"]')).toHaveCount(7);
	const namesBefore = await hand(berto).allTextContents();
	const rulesBefore = await rulesLines(berto);
	expect(rulesBefore.length).toBeGreaterThan(0);
	expectStatesWithoutContent(bertoWire, content);
	expect(count(bertoWire, 'MatchContent')).toBe(1);
	expect(count(bertoWire, 'GetMatchContent')).toBe(0);

	// ── Berto reloads. The deck catalogue, with every card's name and art, is content: nothing
	// pushes it to the new page, so the first state makes it ask. ──
	const beforeReload = bertoWire.length;
	await berto.reload();
	await expect(hand(berto)).toHaveCount(7, { timeout: 15_000 });
	await expect(hand(berto).locator('[data-card-art="package"]')).toHaveCount(7);
	await expect(berto.locator('.shedding-discard [data-card-art="package"]')).toBeVisible();
	expect(await hand(berto).allTextContents()).toEqual(namesBefore);
	expect(await rulesLines(berto)).toEqual(rulesBefore);
	const sinceReload = bertoWire.slice(beforeReload);
	expect(count(sinceReload, 'GetMatchContent'), 'a cold page asks for the content once').toBe(1);
	expect(count(sinceReload, 'MatchContent'), 'the content is not pushed on a rejoin').toBe(0);
	expectStatesWithoutContent(sinceReload, content);

	// The reloaded hand is playable: Berto answers the 7 by value.
	await berto.locator('#board').focus();
	await berto.locator('.hand-card:not(.hand-card--info)', { hasText: /7 verde/ }).first().focus();
	await berto.keyboard.press('Enter');
	await expectAnnouncement(ana, /Berto juega un 7 verde/);
	await expect(hand(berto)).toHaveCount(6);
	await flushAxeAudit(berto);

	await testInfo.attach('wire-sizes.json', {
		contentType: 'application/json',
		body: JSON.stringify({
			board: BOARD,
			contentBytes: content.bytes,
			stateBytes: states(bertoWire).map(state => state.bytes),
		}),
	});
});

test('a rematch after the host changes a rule is played with the new content', async ({ browser }) => {
	const BOARD = 'classic-chess';
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const anaWire = await recordWire(ana);
	const bertoWire = await recordWire(berto);

	const code = await createGame(ana, 'Ana', BOARD, { side: 'white' });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// The first match has no clock, and its rules say so on both screens.
	const noClock = spoken('es', 'chess_rules_clock');
	const timed = spoken('es', 'chess_rules_clock_increment', { time: '5 minutos', increment: '3 segundos' });
	for (const page of [ana, berto]) {
		const lines = await rulesLines(page);
		expect(lines).toContain(noClock);
		expect(lines).not.toContain(timed);
	}
	const first = anaWire.find(record => record.event === 'MatchContent')!;
	expect(first, 'the content is pushed at start').toBeTruthy();

	// Berto resigns; both go back to the table.
	await berto.locator('#board').focus();
	await berto.keyboard.press('q');
	await berto.getByRole('dialog', { name: spoken('es', 'chess_resign_confirm_title') })
		.getByRole('button', { name: spoken('es', 'chess_resign_confirm_yes') }).click();
	for (const page of [ana, berto]) {
		await expect(page.locator('.end-screen__banner')).toBeVisible();
		await flushAxeAudit(page);
		await page.keyboard.press('Escape');
		await expect(page.locator('#table-view')).toBeVisible();
	}

	// The host gives the next match a clock.
	await ana.locator('#table-rules').evaluate(details => { (details as HTMLDetailsElement).open = true; });
	await ana.locator('#table-rules-fields [data-rule-id="chessClock"][value="5+3"]').dispatchEvent('click');
	await expectAnnouncement(ana, /reglas guardadas/i);
	await flushAxeAudit(ana);
	await ana.locator('#table-start-btn').click();
	for (const page of [ana, berto]) {
		await expect(page.locator('#table-view')).toBeHidden();
		await expect(page.locator('.chess-square[data-piece]:not([data-piece=""])')).toHaveCount(32);
	}

	// ── The second match was told its own content, under a new id, and every state since names it. ──
	for (const wire of [anaWire, bertoWire]) {
		await expect.poll(() => count(wire, 'MatchContent')).toBe(2);
		const second = wire.filter(record => record.event === 'MatchContent')[1];
		expect(second.contentId).not.toBe(first.contentId);
		expect(count(wire, 'GetMatchContent'), 'a seat that was told does not ask').toBe(0);
		const sinceSecond = () => wire.slice(wire.indexOf(second) + 1);
		await expect.poll(() => states(sinceSecond()).length).toBeGreaterThan(0);
		expectStatesWithoutContent(sinceSecond(), second);
	}

	// ── And it is read with it: the rules of this match say its clock, on both screens. ──
	for (const page of [ana, berto]) {
		const lines = await rulesLines(page);
		expect(lines.join(' ')).toContain(timed);
		expect(lines).not.toContain(noClock);
		await expect(page.locator('.chess-clock--white .chess-clock__time')).toHaveText('5:00');
	}
});
