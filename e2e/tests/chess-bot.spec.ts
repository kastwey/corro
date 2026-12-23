// chess-bot.spec.ts — a person against a chess bot, with the engine's replies scripted.
//
// Everything is the real path — the lobby's strength, the seat, BotDriver, the policy — except the
// Stockfish process, which the E2E server replaces with a queue (scriptChessReplies). The strength
// is read back from what that engine was ASKED, not from what the table shows.

import { test, expect } from '../helpers/test';
import type { Browser, Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { captureScreenshot } from '../helpers/screenshot';
import {
	actionButton,
	chessSquare,
	createGame,
	expectSpoken,
	forgetAnnouncements,
	gameIdOf,
	lastChessRequest,
	newPlayerPage,
	resetDice,
	scriptChessReplies,
	setChessPosition,
	spoken,
	startGame,
	typeChessMove,
} from '../helpers/game';

const BOARD = 'classic-chess';
const es = (key: string, vars?: Record<string, string | number>) => spoken('es', key, vars);
const pawn = 'game.chess_the_pawn';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test.beforeEach(async () => {
	await resetDice();
});

/** Ana alone at the table with Ada, a bot of the given strength. */
async function seatBot(browser: Browser, white: 'host' | 'guest', elo: number): Promise<Page> {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', BOARD, { houseRules: { chessWhite: white } });
	await ana.click('#table-add-bot');
	const dialog = ana.locator('.game-dialog.dialog-bot-name');
	await dialog.locator('#bot-name-input').fill('Ada');
	await dialog.locator('#bot-strength-input').fill(String(elo));
	await dialog.locator('.btn-primary').click();
	await expect(ana.locator('#table-players')).toContainText('Ada');
	return ana;
}

test('the bot answers a move at the strength chosen in the lobby', async ({ browser }, testInfo) => {
	const ana = await seatBot(browser, 'host', 1860);
	await startGame(ana, [ana]);
	await scriptChessReplies(['e7e5']);

	await typeChessMove(ana, 'e2e4');
	await expectSpoken(ana, es('chess_moved', { player: 'Ada', piece: pawn, from: 'e7', to: 'e5' }));
	await expectSpoken(ana, es('turn_of_self'));
	await expect(chessSquare(ana, 'e5')).toHaveAttribute('data-piece', 'p');
	expect(await lastChessRequest()).toEqual(
		{ elo: 1860, startFen: START, moves: ['e2e4'], pending: 0, unscripted: 0 });

	// The same strength is what the rival's status line tells.
	await ana.locator('#board').focus();
	await ana.keyboard.press('Shift+S');
	await expectSpoken(ana, `${es('chess_bot_elo', { elo: 1860 })}. ${es('chess_turn_self')}`);
	await captureScreenshot(ana, testInfo, 'bot-board.png');
	await flushAxeAudit(ana);
});

test('a bot with White opens, takes an early draw offer as a no and a level late one as a yes', async ({ browser }) => {
	const ana = await seatBot(browser, 'guest', 900);
	await scriptChessReplies(['d2d4']);
	await startGame(ana, [ana]);
	await expect(chessSquare(ana, 'd4')).toHaveAttribute('data-piece', 'P');
	await expect(ana.locator('.chess-square').first()).toHaveAttribute('data-square', 'h1');
	await expectSpoken(ana, es('chess_moved', { player: 'Ada', piece: pawn, from: 'd2', to: 'd4' }));
	expect(await lastChessRequest()).toMatchObject({ elo: 900, moves: [], unscripted: 0 });

	// One move in: refused without troubling the engine.
	await actionButton(ana, 'chessOfferDraw').click();
	await expectSpoken(ana, es('chess_draw_declined', { player: 'Ada' }));
	expect(await lastChessRequest()).toMatchObject({ moves: [], pending: 0, unscripted: 0 });
	await flushAxeAudit(ana);

	// Forty moves in and slightly better for Ana, who is to move: the bot is glad to share it.
	await setChessPosition(gameIdOf(ana), '8/8/4k3/4p3/8/4K3/8/8 b - - 0 40');
	await expect(chessSquare(ana, 'e6')).toHaveAttribute('data-piece', 'k');
	await scriptChessReplies(['e6d5'], 40);
	await forgetAnnouncements(ana);
	await expect(actionButton(ana, 'chessOfferDraw')).not.toHaveAttribute('aria-disabled', 'true');
	await actionButton(ana, 'chessOfferDraw').click();
	await expectSpoken(ana, es('chess_draw_agreement'));
	await expect(ana.locator('.end-screen__banner')).toHaveText(es('chess_draw_agreement'));
	await flushAxeAudit(ana);
});

test('a finished match against the bot can be played again at once, and the bot still opens', async ({ browser }) => {
	const ana = await seatBot(browser, 'guest', 1500);
	await scriptChessReplies(['e2e4']);
	await startGame(ana, [ana]);
	await expect(chessSquare(ana, 'e4')).toHaveAttribute('data-piece', 'P');

	await ana.locator('#board').focus();
	await ana.keyboard.press('q');
	await ana.getByRole('dialog', { name: es('chess_resign_confirm_title') })
		.getByRole('button', { name: es('chess_resign_confirm_yes') }).click();
	await expect(ana.locator('.end-screen__banner')).toHaveText(es('end_winner_other', { player: 'Ada' }));
	await flushAxeAudit(ana);

	// No pause between the two: the driver used to stay tied to the match that had just ended.
	await scriptChessReplies(['c2c4', 'g1f3']);
	await ana.keyboard.press('Escape');
	await ana.locator('#table-start-btn').click();
	await expect(chessSquare(ana, 'c4')).toHaveAttribute('data-piece', 'P');
	await expect(chessSquare(ana, 'e4').locator('.chess-piece')).toHaveCount(0);
	expect(await lastChessRequest()).toMatchObject({ elo: 1500, moves: [], pending: 1, unscripted: 0 });
	await typeChessMove(ana, 'e7e5');
	await expect(chessSquare(ana, 'f3')).toHaveAttribute('data-piece', 'N');
	await flushAxeAudit(ana);
});
