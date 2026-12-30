// chess.spec.ts — a chess match between two people, in two browsers.
//
// Ana reads Spanish and Berto English, so both voices of every sentence are heard: the mover's own
// ("Mueves el peón…") and the other's ("Ana moves the pawn…"). Whole matches are played from the
// keyboard; positions that would take dozens of moves are set through the server's test endpoint.

import { test, expect } from '../helpers/test';
import type { Browser, Page, TestInfo } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { captureScreenshot } from '../helpers/screenshot';
import {
	actionButton,
	appI18n,
	chessSquare,
	chooseBoard,
	createGame,
	expectSpoken,
	forgetAnnouncements,
	gameIdOf,
	gotoLobbyHome,
	joinGame,
	newPlayerPage,
	openJoinForm,
	resetDice,
	setChessPosition,
	spoken,
	startGame,
	typeChessMove,
} from '../helpers/game';

const BOARD = 'classic-chess';
const es = (key: string, vars?: Record<string, string | number>) => spoken('es', key, vars);
const en = (key: string, vars?: Record<string, string | number>) => spoken('en', key, vars);
const lobbyText = (locale: string, key: string): string => appI18n(locale).lobby[key];
const pawn = 'game.chess_the_pawn';
const queen = 'game.chess_the_queen';

test.beforeEach(async () => {
	await resetDice();
});

/** Ana (Spanish, White) and Berto (English, Black) in a match that has just started. */
async function startChess(browser: Browser): Promise<{ ana: Page; berto: Page }> {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser, 'en-US');
	const code = await createGame(ana, 'Ana', BOARD, { side: 'white' });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	return { ana, berto };
}

/** Both pages have the position with `move` played: the next key press is judged on it. */
async function expectOn(pages: Page[], square: string, piece: string): Promise<void> {
	for (const page of pages) await expect(chessSquare(page, square)).toHaveAttribute('data-piece', piece);
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
	await page.locator('html').evaluate((html, value) => html.setAttribute('data-theme', value), theme);
}

/** Audit and photograph a state in both themes. */
async function reviewThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	for (const theme of ['dark', 'light'] as const) {
		await setTheme(page, theme);
		await flushAxeAudit(page);
		await captureScreenshot(page, testInfo, `${name}-${theme}.png`);
	}
}

test('the host chooses a colour, whoever joins is told theirs, and nobody picks a token', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser);
	await gotoLobbyHome(ana);
	await ana.click('#go-create-btn');
	await chooseBoard(ana, BOARD);

	// One question about the colour, in the host's own terms, and not repeated among the rules.
	const colours = ana.getByRole('radiogroup', { name: lobbyText('es', 'selectSide') });
	await expect(colours.getByRole('radio')).toHaveCount(3);
	await expect(colours.getByRole('radio', { name: lobbyText('es', 'sideRandom') })).toBeChecked();
	await expect(ana.locator('#token-fieldset')).toBeHidden();
	await expect(ana.locator('[data-rule-id="chessWhite"]')).toHaveCount(0);
	await colours.getByRole('radio', { name: lobbyText('es', 'sideRandom') }).focus();
	await ana.keyboard.press('ArrowUp');
	await expect(colours.getByRole('radio', { name: es('chess_side_black') })).toBeChecked();
	await reviewThemes(ana, testInfo, 'create-colour');

	// Another game brings the piece picker back, and chess hides it again.
	await chooseBoard(ana, 'great-route');
	await expect(ana.locator('#token-fieldset')).toBeVisible();
	await expect(ana.locator('#side-fieldset')).toBeHidden();
	await chooseBoard(ana, BOARD);
	await expect(ana.locator('#token-fieldset')).toBeHidden();
	await colours.getByRole('radio', { name: es('chess_side_black') }).dispatchEvent('click');
	await ana.fill('#host-name', 'Ana');
	await ana.click('#create-button');
	await expect(ana.locator('#table-code')).not.toBeEmpty();
	const seats = ana.locator('#table-players > li');
	await expect(seats).toHaveAccessibleName(/^Ana, Negras, /);

	const berto = await newPlayerPage(browser, 'en-US');
	const code = (await ana.locator('#table-code').textContent())!.trim();
	await openJoinForm(berto, code, 'Berto');
	await expect(berto.locator('#join-side')).toHaveText(lobbyText('en', 'sideJoinWhite'));
	await expect(berto.locator('#join-final-button')).toHaveAccessibleDescription(lobbyText('en', 'sideJoinWhite'));
	await expect(berto.locator('#join-token-fieldset')).toBeHidden();
	await reviewThemes(berto, testInfo, 'join-colour');
	await berto.click('#join-final-button');
	await expect(berto.locator('#table-players > li').nth(1)).toHaveAccessibleName(/^Berto, White\.$/);

	// Between matches the host changes the rule, and both rosters follow it.
	await ana.locator('#table-rules').evaluate(details => { (details as HTMLDetailsElement).open = true; });
	const setWhite = (value: string) =>
		ana.locator(`#table-rules-fields [data-rule-id="chessWhite"][value="${value}"]`).dispatchEvent('click');
	await setWhite('random');
	await expect(berto.locator('#table-players > li').nth(1)).toHaveAccessibleName(/^Berto, Colour to be drawn\.$/);
	await reviewThemes(ana, testInfo, 'table-undecided');
	await setWhite('guest');
	await expect(seats.nth(1)).toHaveAccessibleName(/^Berto, Blancas\.$/);
	await reviewThemes(ana, testInfo, 'table-colours');

	await startGame(ana, [ana, berto]);
	await ana.locator('#board').focus();
	await expectSpoken(ana, `${es('chess_identity_black')} Rey negro, e8.`);
	await reviewThemes(ana, testInfo, 'match-colours');
	await flushAxeAudit(berto);
});

test('a match by keyboard: narration, refusals, a typed move, a capture and a check', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);

	// The first thing the board says is the colour and where the cursor starts: the own king.
	await ana.locator('#board').focus();
	await expectSpoken(ana, `${es('chess_identity_white')} Rey blanco, e1.`);
	await berto.locator('#board').focus();
	await expectSpoken(berto, `${en('chess_identity_black')} Black king, e8.`);
	// Each side sees its own pieces at the bottom.
	await expect(ana.locator('.chess-square').first()).toHaveAttribute('data-square', 'a8');
	await expect(berto.locator('.chess-square').first()).toHaveAttribute('data-square', 'h1');

	// Every refusal says why, and nothing was sent.
	await ana.keyboard.press('Enter');
	await expectSpoken(ana, `Rey blanco de e1 no tiene ninguna jugada legal.`);
	await ana.keyboard.press('ArrowUp');
	await ana.keyboard.press('ArrowUp');
	await expectSpoken(ana, 'Vacía, e3.');
	await ana.keyboard.press('Enter');
	await expectSpoken(ana, es('chess_refuse_empty', { square: 'e3' }));
	for (let i = 0; i < 4; i++) await ana.keyboard.press('ArrowUp');
	await ana.keyboard.press('Space');
	await expectSpoken(ana, es('chess_refuse_rival_piece', { piece: es('chess_black_pawn'), square: 'e7' }));
	await berto.keyboard.press('Enter');
	await expectSpoken(berto, en('not_your_turn'));

	// Through the engine's own key layer: a diagonal, a run along the file and both questions.
	await ana.keyboard.press('u');
	await expectSpoken(ana, 'Dama negra, d8.');
	await ana.keyboard.press('k');
	await expectSpoken(ana, 'Peón negro, e7.');
	await ana.keyboard.press('Shift+ArrowDown');
	await expectSpoken(ana, '4 casillas vacías, luego peón blanco, e2.');
	await ana.keyboard.press('x');
	await expectSpoken(ana, 'Peón blanco de e2, nadie ataca esta pieza, con defensa de rey e1, dama d1, alfil f1 y caballo g1.');
	await ana.keyboard.press('Shift+X');
	await expectSpoken(ana, 'Peón blanco de e2, no ataca ni defiende ninguna otra pieza.');
	await ana.keyboard.press('Shift+ArrowUp');

	// Pick the pawn up, hear where it goes, try a square it cannot reach, put it down and play.
	for (let i = 0; i < 5; i++) await ana.keyboard.press('ArrowDown');
	await ana.keyboard.press('Enter');
	await expectSpoken(ana, 'Peón blanco de e2 en la mano, 2 destinos: e4 y e3.');
	await expect(chessSquare(ana, 'e4')).toHaveAccessibleName(/^Destino legal, /);
	await reviewThemes(ana, testInfo, 'board-held');
	for (let i = 0; i < 3; i++) await ana.keyboard.press('ArrowUp');
	await ana.keyboard.press('Enter');
	await expectSpoken(ana, 'Peón blanco de e2 no puede moverse a e5.');
	await ana.keyboard.press('Escape');
	await expectSpoken(ana, 'Peón blanco de nuevo en e2.');
	for (let i = 0; i < 3; i++) await ana.keyboard.press('ArrowDown');
	await ana.keyboard.press('Enter');
	await ana.keyboard.press('ArrowUp');
	await ana.keyboard.press('ArrowUp');
	await expectSpoken(ana, 'Destino legal, vacía, e4.');
	await forgetAnnouncements(ana);
	await forgetAnnouncements(berto);
	await ana.keyboard.press('Enter');
	await expectSpoken(ana, es('chess_moved_self', { piece: pawn, from: 'e2', to: 'e4' }));
	await expectSpoken(berto, en('chess_moved', { player: 'Ana', piece: pawn, from: 'e2', to: 'e4' }));
	await expectSpoken(berto, en('turn_of_self'));
	await expectOn([ana, berto], 'e4', 'P');

	// Berto writes his moves. What cannot be played keeps the dialog, the text and an explanation.
	await berto.keyboard.press('g');
	const typed = berto.getByRole('textbox', { name: en('chess_typed_label') });
	await expect(typed).toBeFocused();
	await flushAxeAudit(berto);
	await typed.fill('Nd5');
	await berto.keyboard.press('Enter');
	await expect(typed).toHaveAttribute('aria-invalid', 'true');
	await expect(typed).toBeFocused();
	await expectSpoken(berto, en('chess_typed_illegal', { move: 'Nd5' }));
	await reviewThemes(berto, testInfo, 'typed-move-refused');
	await typed.fill('d5');
	await berto.keyboard.press('Enter');
	await expect(berto.locator('dialog[open]')).toHaveCount(0);
	await expect(berto.locator('#board')).toBeFocused();
	await expectSpoken(ana, es('chess_moved', { player: 'Berto', piece: pawn, from: 'd7', to: 'd5' }));

	// A capture, both ways.
	await expectOn([ana], 'd5', 'p');
	await typeChessMove(ana, 'exd5');
	const taken = { captured: pawn, piece: pawn, from: 'e4', to: 'd5' };
	await expectSpoken(ana, es('chess_captured_self', taken));
	await expectSpoken(berto, en('chess_captured', { player: 'Ana', ...taken }));
	await expectOn([berto], 'd5', 'P');
	await typeChessMove(berto, 'Qxd5');
	await expectOn([ana, berto], 'd5', 'q');
	await typeChessMove(ana, 'Cc3'); // the knight is "Caballo" here, and "Knight" is N for Berto
	await expectOn([ana, berto], 'c3', 'N');

	// Check: said to both, shown on the king, and the reason a piece that cannot help stays put.
	await typeChessMove(berto, 'Qe5+');
	await expectSpoken(ana, es('chess_check_self'));
	await expectSpoken(berto, en('chess_check', { player: 'Ana' }));
	await expect(chessSquare(ana, 'e1')).toHaveAccessibleName('Rey blanco, en jaque, e1.');
	await reviewThemes(ana, testInfo, 'board-check');
	await chessSquare(ana, 'a2').click();
	await expectSpoken(ana, es('chess_refuse_piece_in_check', { square: 'a2', piece: es('chess_white_pawn') }));
	await typeChessMove(ana, 'De2');
	await expectOn([ana, berto], 'e2', 'Q');

	// The whole game again as a table to read, from the menu beside the toolbar.
	const more = ana.locator('#more-game-actions');
	await more.click();
	await ana.getByRole('menuitem', { name: spoken('es', 'actions.chess_move_list') }).click();
	const list = ana.getByRole('dialog', { name: es('chess_move_list_title') });
	await expect(list.locator('tbody tr')).toHaveCount(4);
	await expect(list).toContainText('exd5');
	await expect(list).toContainText('Cc3');
	await reviewThemes(ana, testInfo, 'move-list');
	await ana.keyboard.press('Escape');
	await expect(list).toBeHidden();
	await expect(more).toBeFocused();
	await flushAxeAudit(berto);
});

/** Keep everything the server says from reaching this page until the returned function is called.
 *  Call it before the page opens the board. */
async function holdServer(page: Page): Promise<{ hold: () => void; release: () => void }> {
	let held: (() => void)[] | null = null;
	await page.routeWebSocket(/gamehub/, socket => {
		const server = socket.connectToServer();
		server.onMessage(message => {
			const deliver = () => socket.send(message);
			if (held) held.push(deliver); else deliver();
		});
	});
	return {
		hold: () => { held = []; },
		release: () => { const waiting = held ?? []; held = null; waiting.forEach(deliver => deliver()); },
	};
}

test('my move is on my board before the server answers, and goes back if it is refused', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser, 'en-US');
	const connection = await holdServer(ana);
	const code = await createGame(ana, 'Ana', BOARD, { side: 'white' });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	connection.hold();
	await chessSquare(ana, 'g1').click();
	await chessSquare(ana, 'f3').click();
	await expectOn([ana, berto], 'f3', 'N');
	await expect(chessSquare(ana, 'g1')).toHaveAttribute('data-piece', '');
	await flushAxeAudit(ana);
	connection.release();
	await expectSpoken(ana, es('chess_moved_self', { piece: 'game.chess_the_knight', from: 'g1', to: 'f3' }));
	await expectOn([ana], 'f3', 'N');

	// The position changes on the server behind Ana's back: what she plays is no longer legal.
	await chessSquare(berto, 'g8').click();
	await chessSquare(berto, 'f6').click();
	await expectOn([ana], 'f6', 'n');
	connection.hold();
	await setChessPosition(gameIdOf(ana), '4k3/8/8/8/8/8/8/4K2R w - - 0 1');
	await expectOn([berto], 'h1', 'R');
	await chessSquare(ana, 'f3').click();
	await chessSquare(ana, 'g5').click();
	await expectOn([ana], 'g5', 'N');
	connection.release();
	await expect(chessSquare(ana, 'g5')).not.toHaveAttribute('data-piece', 'N');
	await expectOn([ana], 'h1', 'R');
	await chessSquare(ana, 'h1').click();
	await chessSquare(ana, 'h8').click();
	await expectOn([ana, berto], 'h8', 'R');
});

test('the whole board in words: ranks and files from any square, and the overview', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	await setChessPosition(gameIdOf(ana), 'r4rk1/ppp2ppp/8/3qp3/3P4/5N2/PP3PPP/R4RK1 w - - 0 1');
	await expectOn([ana, berto], 'd5', 'q');
	await ana.locator('#board').focus();
	await ana.keyboard.press('r');
	await expectSpoken(ana, 'Fila 1: torre blanca a1, vacías de b1 a e1, torre blanca f1, rey blanco g1, vacía h1.');
	await ana.keyboard.press('4');
	await expectSpoken(ana, 'Fila 4: vacías de a4 a c4, peón blanco d4, vacías de e4 a h4.');
	await ana.keyboard.press('Shift+Digit3');
	await expectSpoken(ana, 'Columna c: vacías de c1 a c6, peón negro c7, vacía c8.');
	await ana.keyboard.press('Shift+R');
	await expectSpoken(ana, 'Columna g: rey blanco g1, peón blanco g2, ');
	// The other player hears the same rank from the other side, in their language.
	await berto.locator('#board').focus();
	await berto.keyboard.press('4');
	await expectSpoken(berto, 'Rank 4: empty h4 to e4, white pawn d4, empty c4 to a4.');

	await ana.keyboard.press('v');
	const overview = ana.getByRole('dialog', { name: es('chess_overview_title') });
	await expect(overview.getByRole('heading', { level: 3 })).toHaveCount(5);
	await expect(overview).toContainText('Rey blanco en g1, junto a torre f1 y peones f2, g2 y h2.');
	await expect(overview).toContainText('Dama negra d5, peón negro e5.');
	await expect(overview).toContainText('Fila 8: torre negra a8, ');
	await reviewThemes(ana, testInfo, 'overview');
	await ana.keyboard.press('Escape');
	await expect(overview).toBeHidden();
	await expect(ana.locator('#board')).toBeFocused();
	const more = ana.locator('#more-game-actions');
	await more.click();
	await ana.getByRole('menuitem', { name: spoken('es', 'actions.chess_overview') }).click();
	await expect(overview).toBeVisible();
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(more).toBeFocused();

	// Both are in the list of shortcuts, which names the keys in words.
	await ana.keyboard.press('Control+F1');
	await expect(ana.locator('.help-shortcuts')).toContainText('Mayús + 1 a 8');
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('how far a piece gets, going to the pieces mentioned, and what a move opened', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	await setChessPosition(gameIdOf(ana), 'R7/5k2/8/q2p4/p7/2N5/1B6/3R2K1 w - - 0 1');
	await expectOn([ana, berto], 'a5', 'q');
	const board = ana.locator('#board');
	await board.focus();
	await ana.keyboard.press('x'); // my king, held by nobody
	await expectSpoken(ana, 'Rey blanco de g1, nadie ataca esta pieza.');
	await ana.keyboard.press('e');
	await expectSpoken(ana, es('chess_nothing_mentioned'));

	// The menu of a square with the keyboard, in both themes, and closed without choosing.
	await ana.keyboard.press('Home');
	for (let i = 0; i < 4; i++) await ana.keyboard.press('ArrowUp');
	await expectSpoken(ana, 'Dama negra, a5.');
	await ana.keyboard.press('Shift+F10');
	const menu = ana.getByRole('menu', { name: 'Acciones para Dama negra, a5' });
	await expect(menu.getByRole('menuitem').first()).toBeFocused();
	await reviewThemes(ana, testInfo, 'square-menu');
	await forgetAnnouncements(ana);
	await ana.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	await expect(board).toBeFocused();
	await expectSpoken(ana, 'Dama negra, a5.');

	await ana.keyboard.press('a');
	await expectSpoken(ana, 'Dama negra de a5. Arriba, hasta a8, donde hay una torre blanca. '
		+ 'Abajo a la derecha, hasta c3, donde hay un caballo blanco. Arriba a la derecha, hasta d8. '
		+ 'A la derecha, hasta c5, porque en d5 hay un peón negro. Abajo, sin paso, porque en a4 hay un peón negro.');
	await ana.keyboard.press('e');
	const mentioned = ana.getByRole('menu', { name: es('chess_mentioned_title') });
	await expect(mentioned.getByRole('menuitem')).toHaveText(['Torre blanca, a8', 'Caballo blanco, c3', 'Peón negro, d5', 'Peón negro, a4']);
	await reviewThemes(ana, testInfo, 'mentioned');
	await ana.keyboard.press('Enter');
	await expectSpoken(ana, 'Torre blanca, a8.');
	await expect(board).toBeFocused();
	await forgetAnnouncements(ana);
	await ana.keyboard.press('Shift+E');
	await expectSpoken(ana, 'Dama negra, a5.');

	// What the opponent has just played is the piece mentioned, without looking for its square.
	await typeChessMove(ana, 'Cxd5');
	await expectOn([berto], 'd5', 'N');
	await berto.locator('#board').focus();
	await berto.keyboard.press('e');
	await expectSpoken(berto, 'White knight, d5.');
	await berto.keyboard.press('Shift+L');
	await expectSpoken(berto, 'Black queen on a5 now gets as far as d5, where there is a white knight. '
		+ 'Black queen on a5 now gets as far as e1. White bishop on b2 now gets as far as h8. White rook on d1 now only gets as far as d4, because there is a white knight on d5.');
	await ana.keyboard.press('Control+F1');
	await expect(ana.locator('.help-shortcuts')).toContainText(spoken('es', 'help_cmd_chess_go_to_mentioned'));
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('O and a letter go to a piece, from the board and from the chat, each in their own language', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	const board = ana.locator('#board');
	await board.focus();
	await ana.keyboard.press('o');
	await expectSpoken(ana, es('chess_which_piece'));
	await ana.keyboard.press('t'); // elsewhere on this board, whose turn it is
	await expectSpoken(ana, 'Torre blanca, a1, 1 de 2.');
	await ana.keyboard.press('o');
	await ana.keyboard.press('t');
	await expectSpoken(ana, 'Torre blanca, h1, 2 de 2.');
	await ana.keyboard.press('o');
	await ana.keyboard.press('Shift+D');
	await expectSpoken(ana, 'Dama negra, d8.');
	await ana.keyboard.press('Shift+E');
	await expectSpoken(ana, 'Rey blanco, e1.');
	await ana.keyboard.press('o');
	await ana.keyboard.press('q'); // an English queen, and nobody resigns
	await expectSpoken(ana, 'Dama blanca, d1.');
	await expect(ana.locator('dialog[open]')).toHaveCount(0);
	await ana.keyboard.press('o');
	await ana.keyboard.press('Escape');
	await expectSpoken(ana, es('typing_command_cancelled'));
	await expect(chessSquare(ana, 'd1')).toHaveClass(/focused/);

	// From a text box, after the prefix that reaches every shortcut. Neither key is typed.
	await berto.locator('#board').focus();
	await berto.keyboard.press('Control+Shift+R');
	await berto.locator('#chat-disclaimer-dismiss').click();
	const box = berto.locator('#chat-panel').getByRole('textbox');
	await box.focus();
	await expect(box).toBeFocused();
	await berto.keyboard.press('Control+Shift+Space');
	await berto.keyboard.press('o');
	await expectSpoken(berto, 'Which piece?');
	await berto.keyboard.press('n');
	await expectSpoken(berto, 'Black knight, b8, 1 of 2.');
	await expect(berto.locator('#board')).toBeFocused();
	await expect(box).toHaveValue('');

	// The same without letters.
	await ana.locator('#more-game-actions').click();
	await ana.getByRole('menuitem', { name: es('chess_menu_rival_pieces') }).click();
	const pieces = ana.getByRole('menu', { name: es('chess_menu_rival_pieces') });
	await expect(pieces.getByRole('menuitem')).toHaveCount(16);
	await reviewThemes(ana, testInfo, 'rival-pieces');
	await pieces.getByRole('menuitem', { name: 'Alfil negro, c8' }).click();
	await expectSpoken(ana, 'Alfil negro, c8.');
	await expect(board).toBeFocused();
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('checkmate ends the match on both screens, and the table plays another', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	await typeChessMove(ana, 'f3');
	await expectOn([ana, berto], 'f3', 'P');
	await typeChessMove(berto, 'e5');
	await expectOn([ana, berto], 'e5', 'p');
	await typeChessMove(ana, 'g4');
	await expectOn([ana, berto], 'g4', 'P');
	await typeChessMove(berto, 'Qh4');

	await expectSpoken(ana, es('chess_moved', { player: 'Berto', piece: queen, from: 'd8', to: 'h4' }));
	await expectSpoken(ana, es('chess_checkmate'));
	await expectSpoken(ana, es('game_over', { winner: 'Berto' }));
	await expectSpoken(berto, en('chess_checkmate'));
	await expectSpoken(berto, en('game_over_self'));

	const lost = ana.getByRole('dialog', { name: es('end_title') });
	const won = berto.getByRole('dialog', { name: en('end_title') });
	await expect(lost.locator('.end-screen__banner')).toHaveText(es('end_winner_other', { player: 'Berto' }));
	await expect(won.locator('.end-screen__banner')).toHaveText(en('end_winner_you'));
	// How it ended is on the screen too: the focus arriving here may cut the voice short.
	const mate = { piece: queen, from: 'd8', to: 'h4' };
	await expect(lost.locator('.end-screen__reason')).toHaveText(
		`${es('chess_moved', { player: 'Berto', ...mate })} ${es('chess_checkmate')}`);
	await expect(won.locator('.end-screen__reason')).toHaveText(
		`${en('chess_moved_self', mate)} ${en('chess_checkmate')}`);
	await expect(lost.locator('tbody td:first-child')).toHaveText(['1', '2']);
	await expect(lost.locator('tbody th')).toHaveText(['Berto', `Ana ${es('end_you')}`]);
	await reviewThemes(ana, testInfo, 'end-checkmate');
	await flushAxeAudit(berto);

	// Berto dismisses it and waits; Ana, the host, starts again from the same page.
	await berto.keyboard.press('Escape');
	await expect(berto.locator('#table-view')).toBeVisible();
	await lost.getByRole('button', { name: es('end_back_to_table') }).click();
	await expect(ana.locator('#table-view')).toBeVisible();
	await flushAxeAudit(ana);
	await forgetAnnouncements(ana);
	await ana.locator('#table-start-btn').click();
	for (const page of [ana, berto]) {
		await expect(page.locator('#table-view')).toBeHidden();
		await expect(page.locator('.chess-square[data-piece]:not([data-piece=""])')).toHaveCount(32);
	}
	for (const page of [ana, berto]) await expect(chessSquare(page, 'h4').locator('.chess-piece')).toHaveCount(0);
	// The new match introduces itself like the first one and is playable at once.
	await expectSpoken(ana, `${es('chess_identity_white')} Rey blanco, e1.`);
	await typeChessMove(ana, 'e2e4');
	await expectOn([ana, berto], 'e4', 'P');
	await expect(ana.locator('.end-screen')).toBeHidden();
});

test('stalemate is a draw that names nobody as the winner', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	await setChessPosition(gameIdOf(ana), '7k/8/5K2/8/8/8/8/6Q1 w - - 0 1');
	await expectOn([ana, berto], 'g1', 'Q');
	await typeChessMove(ana, 'g1g6');

	await expectSpoken(ana, es('chess_draw_stalemate', { player: 'Berto' }));
	await expectSpoken(berto, en('chess_draw_stalemate', { player: 'Berto' }));
	for (const page of [ana, berto]) {
		const end = page.locator('.dialog-end-screen');
		await expect(end).toBeVisible();
		await expect(end.locator('tbody td:first-child')).toHaveText(['1', '1']);
		await expect(end.locator('.end-screen__winner-row')).toHaveCount(0);
		await expect(end).not.toContainText('🏆');
	}
	await expect(ana.locator('.end-screen__banner')).toContainText(/ahogado/);
	await expect(berto.locator('.end-screen__banner')).toContainText(/stalemate/);
	await reviewThemes(berto, testInfo, 'end-stalemate');

	// The table remembers it as a draw too.
	await ana.keyboard.press('Escape');
	await expect(ana.locator('#table-last-match-line')).toHaveText(appI18n('es').table.lastMatchDraw as string);
	await flushAxeAudit(ana);
});

test('a draw is offered, declined, offered again after a move and accepted', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	const labels = appI18n('es').game.actions;

	await actionButton(ana, 'chessOfferDraw').click();
	await expectSpoken(ana, es('chess_draw_offered_self'));
	await expectSpoken(berto, en('chess_draw_offered', { player: 'Ana' }));
	// Waiting is a reason, not a dead button.
	const offer = actionButton(ana, 'chessOfferDraw');
	await expect(offer).toHaveAttribute('aria-disabled', 'true');
	await expect(offer).toHaveAccessibleDescription(labels.chess_draw_waiting);
	await expect(actionButton(berto, 'chessOfferDraw')).toHaveCount(0);
	await reviewThemes(berto, testInfo, 'draw-offered');
	await flushAxeAudit(ana);

	await actionButton(berto, 'chessDeclineDraw').click();
	await expectSpoken(ana, es('chess_draw_declined', { player: 'Berto' }));
	await expectSpoken(berto, en('chess_draw_declined_self'));
	await expect(actionButton(berto, 'chessAcceptDraw')).toHaveCount(0);
	await expect(offer).toHaveAccessibleDescription(labels.chess_draw_after_move);
	await forgetAnnouncements(ana);
	await offer.press('Enter');
	await expectSpoken(ana, labels.chess_draw_after_move);
	await flushAxeAudit(ana);

	// The one who declined with a button keeps a focus somewhere useful, not on the page itself.
	await expect.poll(() => berto.evaluate(() => document.activeElement !== document.body)).toBe(true);

	await typeChessMove(ana, 'e2e4');
	await expect(offer).not.toHaveAttribute('aria-disabled', 'true');
	await offer.click();
	await actionButton(berto, 'chessAcceptDraw').click();
	for (const [page, say] of [[ana, es], [berto, en]] as const) {
		await expectSpoken(page, say('chess_draw_agreement'));
		await expect(page.locator('.end-screen__banner')).toHaveText(say('chess_draw_agreement'));
	}
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('resigning asks first, gives the match to the opponent and keeps the seat', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	const board = berto.locator('#board');
	await board.focus();
	await berto.keyboard.press('q');
	const confirm = berto.getByRole('dialog', { name: en('chess_resign_confirm_title') });
	await expect(confirm).toContainText(en('chess_resign_confirm_message'));
	await reviewThemes(berto, testInfo, 'resign-confirm');
	await berto.keyboard.press('Escape');
	await expect(confirm).toBeHidden();
	await expect(board).toBeFocused();
	await expect(berto.locator('.chess-square').first()).toBeVisible();

	// "Qh5" and Enter typed on the board itself: Q asks, and Enter answers that they play on.
	await berto.keyboard.press('q');
	await expect(confirm.getByRole('button')).toHaveText([en('conn_leave_confirm_no'), en('chess_resign_confirm_yes')]);
	await expect(confirm.getByRole('button', { name: en('conn_leave_confirm_no') })).toBeFocused();
	await flushAxeAudit(berto);
	await berto.keyboard.press('h');
	await berto.keyboard.press('5');
	await berto.keyboard.press('Enter');
	await expect(confirm).toBeHidden();
	await expect(board).toBeFocused();
	await typeChessMove(ana, 'e2e4');
	await expectOn([ana, berto], 'e4', 'P');
	await expect(berto.locator('.end-screen')).toBeHidden();

	// From the board, so that the closing question hands the focus back to it.
	await berto.keyboard.press('ArrowUp');
	await expectSpoken(berto, 'Black pawn, e7.');
	await berto.keyboard.press('q');
	await expect(confirm).toBeVisible();
	await forgetAnnouncements(berto);
	await confirm.getByRole('button', { name: en('chess_resign_confirm_yes') }).click();
	await expectSpoken(berto, en('chess_resigned_self'));
	const heard = await berto.evaluate(() => (window as unknown as { __announcements: string[] }).__announcements);
	expect(heard.filter(line => line.startsWith('e7')), 'the square is not read over the resignation').toEqual([]);
	await expect(berto.locator('.end-screen__reason')).toHaveText(en('chess_resigned_self'));
	await expectSpoken(ana, es('chess_resigned', { player: 'Berto' }));
	await expect(ana.locator('.end-screen__reason')).toHaveText(es('chess_resigned', { player: 'Berto' }));
	await expectSpoken(ana, es('game_over_self'));
	await expect(ana.locator('.end-screen__banner')).toHaveText(es('end_winner_you'));
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(ana.locator('#table-players li')).toHaveCount(2);
	await flushAxeAudit(berto);
});

test('castling both ways, and a promotion that can be thought over', async ({ browser }, testInfo) => {
	const { ana, berto } = await startChess(browser);
	await setChessPosition(gameIdOf(ana), 'r3k2r/1P6/8/8/8/8/8/R3K2R w KQkq - 0 1');
	await expectOn([ana, berto], 'b7', 'P');

	// Castling is the king's own two-square step, and its square says so before it is chosen.
	await chessSquare(ana, 'e1').click();
	await expect(chessSquare(ana, 'g1')).toHaveAccessibleName('Destino legal, vacía, g1, enroque corto.');
	await expect(chessSquare(ana, 'c1')).toHaveAccessibleName('Destino legal, vacía, c1, enroque largo.');
	await chessSquare(ana, 'c1').click();
	await expectSpoken(ana, es('chess_castled_long_self', { from: 'e1', to: 'c1' }));
	await expectSpoken(berto, en('chess_castled_long', { player: 'Ana', from: 'e1', to: 'c1' }));
	await expectOn([ana, berto], 'd1', 'R');
	await typeChessMove(berto, 'O-O');
	await expectSpoken(ana, es('chess_castled_short', { player: 'Berto', from: 'e8', to: 'g8' }));
	await expectOn([ana, berto], 'f8', 'r');

	// The pawn takes on a8. Backing out sends nothing and leaves it in hand.
	const board = ana.locator('#board');
	await chessSquare(ana, 'b7').click();
	await chessSquare(ana, 'a8').click();
	const promotion = ana.getByRole('dialog', { name: es('chess_promotion_title', { square: 'a8' }) });
	await expect(promotion.getByRole('button')).toHaveText(['Dama', 'Torre', 'Alfil', 'Caballo', es('chess_cancel')]);
	await expect(promotion.getByRole('button', { name: 'Dama' })).toBeFocused();
	await reviewThemes(ana, testInfo, 'promotion');
	await promotion.getByRole('button', { name: es('chess_cancel') }).click();
	await expect(promotion).toBeHidden();
	await expect(board).toBeFocused();
	await expect(chessSquare(ana, 'b7')).toHaveAccessibleName('Peón blanco, en la mano, b7.');
	await expectOn([berto], 'b7', 'P');

	// The cursor is still on the square: Enter asks again, and the keyboard reaches the knight.
	await ana.keyboard.press('Enter');
	await expect(promotion.getByRole('button', { name: 'Dama' })).toBeFocused();
	for (let i = 0; i < 3; i++) await ana.keyboard.press('Tab');
	await ana.keyboard.press('Enter');
	const taken = { captured: 'game.chess_the_rook', piece: pawn, promotion: 'game.chess_a_knight', from: 'b7', to: 'a8' };
	await expectSpoken(ana, es('chess_captured_and_promoted_self', taken));
	await expectSpoken(berto, en('chess_captured_and_promoted', { player: 'Ana', ...taken }));
	await expectOn([ana, berto], 'a8', 'N');
	await expect(board).toBeFocused();
	await flushAxeAudit(berto);
});

test('a player who drops out finds the same position, side and history on coming back', async ({ browser }) => {
	const { ana, berto } = await startChess(browser);
	await typeChessMove(ana, 'e2e4');
	await expectOn([ana, berto], 'e4', 'P');

	const url = berto.url();
	const context = berto.context();
	await flushAxeAudit(berto); // a closed page can no longer be audited
	await berto.close();
	await expectSpoken(ana, es('player_disconnected', { player: 'Berto' }));

	const back = await context.newPage();
	await back.goto(url);
	await expectOn([back], 'e4', 'P');
	await expectSpoken(ana, es('player_reconnected', { player: 'Berto' }));
	await expect(back.locator('.chess-square').first()).toHaveAttribute('data-square', 'h1');
	await back.locator('#board').focus();
	await back.keyboard.press('l');
	await expectSpoken(back, en('chess_moved', { player: 'Ana', piece: pawn, from: 'e2', to: 'e4' }));
	await back.keyboard.press('s');
	await expectSpoken(back, `${en('chess_status_black_self', { material: en('chess_material_even') })} ${en('chess_turn_self')}`);
	await typeChessMove(back, 'c5');
	await expectOn([ana, back], 'c5', 'p');
	await expectSpoken(ana, es('chess_moved', { player: 'Berto', piece: pawn, from: 'c7', to: 'c5' }));
});
