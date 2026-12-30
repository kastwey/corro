import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { captureScreenshot } from '../helpers/screenshot';
import {
	appI18n, chessSquare, createGame, expectSpoken, joinGame, newPlayerPage, resetDice, startGame,
} from '../helpers/game';

/** Alt+F1: every key says what it does in the game being played, and does nothing until Escape. */

const es = appI18n('es').game;

test.beforeEach(async () => {
	await resetDice();
});

test('chess: keys are explained from the board and from the chat, and none of them plays', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	const strip = ana.locator('#keyboard-help');
	const board = ana.locator('#board');
	await expect(strip).toBeHidden();

	await board.focus();
	await ana.keyboard.press('ArrowUp'); // the pawn on e2
	await ana.keyboard.press('Alt+F1');
	await expect(strip).toBeFocused();
	await expect(strip).toHaveAccessibleName(es.keyboard_help_on);
	await ana.keyboard.press('Enter');
	await expect(strip).toContainText('Intro: ');
	await expect(ana.locator('.chess-square--held')).toHaveCount(0);
	await ana.keyboard.press('h');
	await expectSpoken(ana, `H: ${es.help_cmd_chess_move_list}.`);
	await expect(ana.locator('dialog[open]')).toHaveCount(0);
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'keyboard-help-first-theme.png');
	await ana.locator('html').evaluate(html => html.setAttribute('data-theme', 'dark'));
	await expect(strip).toBeFocused();
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'keyboard-help-second-theme.png');
	await ana.keyboard.press('o');
	await ana.keyboard.press('Shift+D');
	await expectSpoken(ana, 'Mayús + D, después de O: Buscar la dama de tu rival.');
	await ana.keyboard.press('Tab');
	await expect(strip, 'Tab is explained too').toBeFocused();
	await ana.keyboard.press('Escape');
	await expect(board).toBeFocused();
	await expect(strip).toBeHidden();
	await expectSpoken(ana, es.keyboard_help_off);
	await ana.keyboard.press('Enter');
	await expect(ana.locator('.chess-square--held'), 'the keys play again').toHaveCount(1);
	await expect(chessSquare(ana, 'e2')).toHaveClass(/chess-square--held/);

	// From the chat: nothing is written, and the focus comes back to the message.
	await ana.locator('#chat-toggle').click();
	await ana.locator('#chat-disclaimer-dismiss').click();
	const box = ana.locator('#chat-panel').getByRole('textbox');
	await box.fill('hola');
	await ana.keyboard.press('Alt+F1');
	await ana.keyboard.press('t');
	await expectSpoken(ana, `T: ${es.help_cmd_chess_turn}.`);
	await ana.keyboard.press('Alt+F1');
	await expect(box).toBeFocused();
	await expect(box).toHaveValue('hola');
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('cards: the hand explains its own keys, and none of them plays a card', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', 'four-colours');
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	const cards = ana.locator('.hand-card');
	const card = ana.locator('.hand-card:focus');
	await expect(card).toBeVisible();
	const held = await cards.count();

	await ana.keyboard.press('Alt+F1');
	await ana.keyboard.press('ArrowDown');
	await expectSpoken(ana, `Flecha abajo: ${es.help_key_next_card}.`);
	await ana.keyboard.press('Space');
	await expect(ana.locator('#keyboard-help')).toContainText('Espacio: ');
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(card).toBeVisible();
	await expect(cards).toHaveCount(held);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});
