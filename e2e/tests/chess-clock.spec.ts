// chess-clock.spec.ts — a chess match against the clock.
//
// The time is real: the test endpoint only leaves a side with little of it, and from there the
// server's own timer warns, expires and ends the match. Ana reads Spanish and Berto English.

import { test, expect } from '../helpers/test';
import type { Browser, Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { captureScreenshot } from '../helpers/screenshot';
import { expectNoSidewaysScroll } from '../helpers/reflow';
import {
	appI18n,
	chessSquare,
	chooseBoard,
	createGame,
	expectAnnouncement,
	expectSpoken,
	gameIdOf,
	gotoLobbyHome,
	joinGame,
	newPlayerPage,
	packageI18n,
	resetDice,
	setChessClock,
	setChessPosition,
	spoken,
	startGame,
	typeChessMove,
} from '../helpers/game';

const BOARD = 'classic-chess';
const es = (key: string, vars?: Record<string, string | number>) => spoken('es', key, vars);
const en = (key: string, vars?: Record<string, string | number>) => spoken('en', key, vars);
const face = (page: Page, side: 'white' | 'black') => page.locator(`.chess-clock--${side} .chess-clock__time`);

test.beforeEach(async () => {
	await resetDice();
});

async function startTimed(browser: Browser, clock = '5+3', phone = false): Promise<{ ana: Page; berto: Page }> {
	const ana = await newPlayerPage(browser, 'es-ES', phone ? { touch: true, viewport: { width: 393, height: 727 } } : undefined);
	const berto = await newPlayerPage(browser, 'en-US');
	const code = await createGame(ana, 'Ana', BOARD, { side: 'white', houseRules: { chessClock: clock } });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	return { ana, berto };
}

async function openingMoves(ana: Page, berto: Page): Promise<void> {
	await typeChessMove(ana, 'e2e4');
	await expect(chessSquare(berto, 'e4')).toHaveAttribute('data-piece', 'P');
	await typeChessMove(berto, 'e7e5');
	await expect(chessSquare(ana, 'e5')).toHaveAttribute('data-piece', 'p');
}

test('the host chooses the clock, and asks for its two numbers only when it is a custom one', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	await gotoLobbyHome(ana);
	await ana.click('#go-create-btn');
	await chooseBoard(ana, BOARD);
	await ana.locator('#rules-details').evaluate(details => { (details as HTMLDetailsElement).open = true; });
	const rules = ana.locator('#package-rules');
	const texts = packageI18n(BOARD, 'es').rules;
	await expect(rules.getByRole('radio', { name: texts.chessClockNone })).toBeChecked();
	const minutes = rules.getByLabel(texts.chessClockMinutes);
	await expect(minutes).toBeHidden();
	await rules.getByRole('radio', { name: texts.chessClockCustom }).dispatchEvent('click');
	await expect(minutes).toBeVisible();
	await expect(rules.getByLabel(texts.chessClockIncrement)).toBeVisible();
	await flushAxeAudit(ana);
});

test('the clocks wait for both first moves, T tells the time, and the flag ends the match', async ({ browser }, testInfo) => {
	const { ana, berto } = await startTimed(browser);
	await expect(face(ana, 'white')).toHaveText('5:00');
	await expect(ana.locator('.chess-clock--running')).toHaveCount(0);
	await ana.locator('#board').focus();
	await ana.keyboard.press('t');
	await expectSpoken(ana, `${es('chess_turn_self')} ${es('chess_time_left_self', { time: '5 minutos' })} `
		+ `${es('chess_time_left', { player: 'Berto', time: '5 minutos' })} ${es('chess_clocks_waiting')}`);

	await openingMoves(ana, berto);
	for (const [page, text] of [[ana, es('chess_clock_started')], [berto, en('chess_clock_started')]] as const) {
		await expectSpoken(page, text);
		await expect(page.locator('.chess-clock--white')).toHaveClass(/chess-clock--running/);
		await expect(face(page, 'white')).toHaveText(/^4:5\d$/);
		await expect(face(page, 'black')).toHaveText('5:00');
	}

	// The rules of this match say its clock.
	await ana.locator('#board').focus();
	await ana.keyboard.press('Control+Shift+F1');
	await expect(ana.locator('dialog[open]')).toContainText('Cada jugador tiene 5 minutos para toda la partida y gana 3 segundos');
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');

	await setChessClock(gameIdOf(ana), 13_000, 200_000);
	await expect(ana.locator('.chess-clock--white')).toHaveClass(/chess-clock--urgent/);
	for (const theme of ['dark', 'light'] as const) {
		await ana.locator('html').evaluate((html, value) => html.setAttribute('data-theme', value), theme);
		await flushAxeAudit(ana);
		await captureScreenshot(ana, testInfo, `clock-${theme}.png`);
	}
	await expect(ana.locator('.end-screen__banner')).toHaveText(es('end_winner_other', { player: 'Berto' }), { timeout: 20_000 });
	await expect(ana.locator('.end-screen__reason')).toHaveText(es('chess_timeout_self'));
	await expect(berto.locator('.end-screen__banner')).toHaveText(en('end_winner_you'));
	await expect(berto.locator('.end-screen__reason')).toHaveText(en('chess_timeout', { player: 'Ana' }));
	await expectSpoken(ana, es('chess_timeout_self'));
	await expectSpoken(berto, en('chess_timeout', { player: 'Ana' }));
	await expect(face(ana, 'white')).toHaveText('0:00');
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('running out of time against a bare king is a draw', async ({ browser }) => {
	const { ana, berto } = await startTimed(browser);
	await setChessPosition(gameIdOf(ana), '7k/8/8/8/8/8/4Q3/4K3 w - - 0 1');
	await expect(chessSquare(ana, 'e2')).toHaveAttribute('data-piece', 'Q');
	await setChessClock(gameIdOf(ana), 1_500, 200_000);
	await expect(ana.locator('.end-screen__banner')).toHaveText(es('chess_draw_timeout', { player: 'Ana' }));
	await expect(berto.locator('.end-screen__banner')).toHaveText(en('chess_draw_timeout', { player: 'Ana' }));
	await expect(ana.locator('.end-screen__winner-row')).toHaveCount(0);
	await ana.keyboard.press('Escape');
	await expect(ana.locator('#table-last-match-line')).toHaveText(appI18n('es').table.lastMatchDraw as string);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('a player short of time is warned alone, and coming back does not give the time back', async ({ browser }) => {
	const { ana, berto } = await startTimed(browser);
	await openingMoves(ana, berto);
	await setChessClock(gameIdOf(ana), 63_000, 200_000);
	// A tick that comes late on a loaded machine says the time there really is, not the round number.
	await expectAnnouncement(ana, /Tiempo que te queda: (1 minuto|5\d segundos)\./);
	const heardByBerto = await berto.evaluate(() => ((window as any).__announcements as string[]).join('\n'));
	expect(heardByBerto).toContain(en('chess_clock_started'));
	expect(heardByBerto).not.toContain(' left.');

	await expect(face(ana, 'white')).toHaveText(/^0:5[0-7]$/, { timeout: 10_000 });
	await flushAxeAudit(ana);
	await ana.reload();
	await expect(face(ana, 'white')).toHaveText(/^0:[45]\d$/);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('on a phone the clocks fit over the board and the menu tells the time', async ({ browser }, testInfo) => {
	const { ana, berto } = await startTimed(browser, '10+5', true);
	await openingMoves(ana, berto);
	await expectNoSidewaysScroll(ana, 'the board with its clocks');
	const board = (await ana.locator('#board').boundingBox())!;
	for (const side of ['white', 'black'] as const) {
		const box = (await ana.locator(`.chess-clock--${side}`).boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(393.5);
		expect(box.y + box.height).toBeLessThanOrEqual(board.y + 0.5);
	}
	await captureScreenshot(ana, testInfo, 'clock-phone.png');
	await ana.locator('#more-game-actions').tap();
	const item = ana.getByRole('menuitem', { name: appI18n('es').game.actions.chess_time });
	await flushAxeAudit(ana);
	// VoiceOver says the button again when the focus comes back to it, and would swallow an answer
	// that arrived at that moment.
	await ana.evaluate(() => {
		const button = document.getElementById('more-game-actions')!;
		const region = document.getElementById('sr-live-assertive')!;
		button.addEventListener('focus', () => {
			const back = performance.now();
			new MutationObserver((_, observer) => {
				if (!region.textContent) return;
				observer.disconnect();
				button.dataset.answeredAfter = String(performance.now() - back);
			}).observe(region, { childList: true });
		}, { once: true });
	});
	await item.tap();
	await expectSpoken(ana, es('chess_time_left', { player: 'Berto', time: '10 minutos' }));
	expect(Number(await ana.locator('#more-game-actions').getAttribute('data-answered-after'))).toBeGreaterThanOrEqual(95);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});
