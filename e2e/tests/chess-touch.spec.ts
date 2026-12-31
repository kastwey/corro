// chess-touch.spec.ts — chess on a PHONE: a touch context (hover: none) of 393 by 727.
//
// Every square is a button with its whole description, so a swipe reads the board and a double tap
// plays. The geometry is asserted by hand because no Axe rule does it: squares and controls on
// screen, big enough and never over each other.

import { test, expect } from '../helpers/test';
import type { Browser, Locator, Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { captureScreenshot } from '../helpers/screenshot';
import { expectNoSidewaysScroll } from '../helpers/reflow';
import { expectBesideOpener } from '../helpers/touch';
import {
	actionButton,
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
const PHONE = { width: 393, height: 727 };
/** Eight files share the width of the phone: this is what they can get, above WCAG's 24. */
const MIN_SQUARE = 44;
const es = (key: string, vars?: Record<string, string | number>) => spoken('es', key, vars);
const pawn = 'game.chess_the_pawn';

test.beforeEach(async () => {
	await resetDice();
});

async function startOnPhone(browser: Browser, viewport = PHONE): Promise<{ ana: Page; berto: Page }> {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport });
	const berto = await newPlayerPage(browser, 'en-US');
	const code = await createGame(ana, 'Ana', BOARD, { side: 'white' });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	return { ana, berto };
}

/** Every control can be brought on screen whole, and is big enough to hit. */
async function expectTappable(page: Page, controls: Locator, smallest = 24): Promise<void> {
	const { width, height } = page.viewportSize()!;
	const count = await controls.count();
	expect(count).toBeGreaterThan(0);
	for (let i = 0; i < count; i++) {
		const control = controls.nth(i);
		await control.scrollIntoViewIfNeeded();
		const box = (await control.boundingBox())!;
		const name = (await control.textContent())?.trim() || await control.getAttribute('aria-label');
		expect(box.width, `"${name}" is too narrow`).toBeGreaterThanOrEqual(smallest);
		expect(box.height, `"${name}" is too short`).toBeGreaterThanOrEqual(smallest);
		expect(box.x, `"${name}" starts off-screen`).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width, `"${name}" runs past the screen`).toBeLessThanOrEqual(width + 0.5);
		expect(box.y, `"${name}" cannot be scrolled to`).toBeGreaterThanOrEqual(-0.5);
		expect(box.y + box.height, `"${name}" cannot be scrolled to`).toBeLessThanOrEqual(height + 0.5);
	}
}

/** The labels of the edge squares and the check badge stay clear of the drawings beside them. */
async function expectPiecesClear(page: Page): Promise<void> {
	const overlaps = await page.locator('.chess-square').evaluateAll(cells => {
		const halfStroke = 0.7; // 1.5 of the drawing's 38 units, at this size
		const textBox = (label: Element) => {
			const range = document.createRange();
			range.selectNodeContents(label);
			return range.getBoundingClientRect();
		};
		const covers = (a: { left: number; right: number; top: number; bottom: number }, b: DOMRect) =>
			a.left < b.right + halfStroke && a.right > b.left - halfStroke
			&& a.top < b.bottom + halfStroke && a.bottom > b.top - halfStroke;
		return cells.flatMap(cell => {
			const name = (cell as HTMLElement).dataset.square;
			const shapes = [...cell.querySelectorAll('.chess-piece__shape > *')].map(shape => shape.getBoundingClientRect());
			const found = [...cell.querySelectorAll('.chess-square__rank, .chess-square__file')]
				.filter(label => shapes.some(shape => covers(textBox(label), shape)))
				.map(label => `${name}: "${label.textContent}"`);
			if (cell.classList.contains('chess-square--check')) {
				const { right, top } = cell.getBoundingClientRect();
				const badge = getComputedStyle(cell, '::after');
				const box = { left: right - parseFloat(badge.width), right, top, bottom: top + parseFloat(badge.height) };
				if (covers(box, shapes[0])) found.push(`${name}: the badge covers the cross of the king`); // drawn first
			}
			return found;
		});
	});
	expect(overlaps).toEqual([]);
}

/** Nothing inside the open dialog is cut off at its sides. */
async function expectDialogFits(dialog: Locator): Promise<void> {
	const cut = await dialog.evaluate(el => {
		const frame = el.getBoundingClientRect();
		// Not the live regions, which wait inside an open dialog but off the screen.
		return [...el.querySelectorAll('.dialog-title, .dialog-content *, .dialog-buttons *')].filter(child => {
			const box = child.getBoundingClientRect();
			return box.width > 0 && (box.left < frame.left - 0.5 || box.right > frame.right + 0.5);
		}).map(child => `${child.tagName}.${child.className}`);
	});
	expect(cut, 'cut off by the dialog').toEqual([]);
}

async function reviewThemes(page: Page, testInfo: Parameters<typeof captureScreenshot>[1], name: string): Promise<void> {
	for (const theme of ['dark', 'light']) {
		await page.locator('html').evaluate((html, value) => html.setAttribute('data-theme', value), theme);
		await flushAxeAudit(page);
		await captureScreenshot(page, testInfo, `${name}-${theme}.png`);
	}
}

test('the colour is chosen and heard on a phone', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	await gotoLobbyHome(ana);
	await ana.locator('#go-create-btn').tap();
	await chooseBoard(ana, BOARD);
	const options = ana.locator('#side-list label');
	await expect(options).toHaveCount(3);
	await expectTappable(ana, options, 44);
	await expectNoSidewaysScroll(ana, 'the colour choice on a phone');
	await options.first().tap();
	await expect(options.first().locator('input')).toBeChecked();
	await flushAxeAudit(ana);
	await ana.fill('#host-name', 'Ana');
	await ana.locator('#create-button').tap();
	await expect(ana.locator('#table-code')).not.toBeEmpty();

	const berto = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	await openJoinForm(berto, (await ana.locator('#table-code').textContent())!.trim(), 'Berto');
	await expect(berto.locator('#join-side')).toHaveText('Jugarás con negras y tu rival moverá primero.');
	await expectNoSidewaysScroll(berto, 'the join form on a phone');
	await flushAxeAudit(berto);
	await captureScreenshot(berto, testInfo, 'phone-join-colour.png');
	await captureScreenshot(ana, testInfo, 'phone-table-colour.png');
});

test('the board and its actions fit a phone, and taps play the game', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser);
	await expectNoSidewaysScroll(ana, 'the chess board on a phone');
	await expectTappable(ana, ana.locator('.chess-square'), MIN_SQUARE);
	await expectTappable(ana, ana.locator('.action-bar-button:visible'), 24);
	await expectPiecesClear(ana);
	// Neighbouring squares never overlap, so a tap means one square.
	const boxes = await ana.locator('.chess-square').evaluateAll(cells => cells.map(cell => {
		const { left, right, top, bottom } = cell.getBoundingClientRect();
		return { left, right, top, bottom };
	}));
	for (let i = 0; i < 64; i++) {
		if (i % 8 < 7) expect(boxes[i].right).toBeLessThanOrEqual(boxes[i + 1].left + 0.5);
		if (i < 56) expect(boxes[i].bottom).toBeLessThanOrEqual(boxes[i + 8].top + 0.5);
	}

	// Tap the piece, then the square. The reader's own place stays on what was tapped.
	await expect(chessSquare(ana, 'e2')).toHaveAccessibleName('Peón blanco, e2.');
	await chessSquare(ana, 'e2').tap();
	await expectSpoken(ana, 'Peón blanco de e2 en la mano, 2 destinos: e4 y e3.');
	await expect(chessSquare(ana, 'e2')).toHaveAccessibleName('Peón blanco, en la mano, e2.');
	await reviewThemes(ana, testInfo, 'touch-held');
	await chessSquare(ana, 'e5').tap();
	await expectSpoken(ana, 'Peón blanco de e2 no puede moverse a e5.');
	await chessSquare(ana, 'e2').tap(); // the same square again puts it down
	await expectSpoken(ana, 'Peón blanco de nuevo en e2.');
	await chessSquare(ana, 'e2').tap();
	await chessSquare(ana, 'e4').tap();
	await expectSpoken(ana, es('chess_moved_self', { piece: pawn, from: 'e2', to: 'e4' }));
	await expect(chessSquare(berto, 'e4')).toHaveAttribute('data-piece', 'P');

	// The questions a keyboard asks with X are in the menu, about the square last tapped.
	await expect(ana.locator('.action-bar-button:visible')).toHaveCount(4);
	const more = ana.locator('#more-game-actions');
	await more.tap();
	await reviewThemes(ana, testInfo, 'touch-game-menu');
	await ana.getByRole('menuitem', { name: 'Peón blanco, e4' }).tap();
	await ana.getByRole('menuitem', { name: es('chess_menu_attackers') }).tap();
	await expectSpoken(ana, 'Peón blanco de e4, nadie ataca ni defiende esta pieza.');
	await expect(more).toBeFocused();

	// Typing waits for the turn, and says so when asked.
	const typeMove = actionButton(ana, 'chessTypeMove');
	const ask = async (key: string, answer: string) => {
		await forgetAnnouncements(ana);
		await more.tap();
		await ana.getByRole('menuitem', { name: es(key) }).tap();
		await expectSpoken(ana, answer);
		await expect(more).toBeFocused();
	};
	await expect(typeMove).toHaveAttribute('aria-disabled', 'true');
	await typeMove.tap({ force: true }); // Playwright waits for aria-disabled controls; a finger does not
	await expectSpoken(ana, spoken('es', 'actions.chess_wait_turn'));
	await ask('help_cmd_turn', 'Berto'); // the same answer as T, here without a clock
	await typeChessMove(berto, 'e5');
	// The rival's move is lost to any flick: the menu says it again, and the state of the match.
	await expect(chessSquare(ana, 'e5')).toHaveAttribute('data-piece', 'p');
	await ask('help_cmd_chess_last_move', es('chess_moved', { player: 'Berto', piece: pawn, from: 'e7', to: 'e5' }));
	await ask('help_cmd_chess_status_mine', es('chess_turn_self'));
	await ask('help_cmd_chess_status_rival', es('chess_turn_self'));
	await expect(typeMove).not.toHaveAttribute('aria-disabled', 'true');
	await typeMove.tap();
	const typed = ana.locator('.dialog-chess-typed-move');
	await expect(typed.locator('input')).toBeFocused();
	await typed.locator('input').fill('Cf3');
	await expectDialogFits(typed);
	await expectTappable(ana, typed.getByRole('button'));
	await reviewThemes(ana, testInfo, 'touch-typed');
	// On its side, with a refusal showing too, the dialog is taller than the window and scrolls.
	await typed.locator('input').fill('Cf4');
	await typed.getByRole('button', { name: es('chess_typed_play') }).tap();
	await ana.setViewportSize({ width: 727, height: 300 });
	await expect(typed.locator('#chess-typed-move-error')).toBeVisible();
	await expectDialogFits(typed);
	await expectTappable(ana, typed.getByRole('button'));
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'touch-typed-landscape.png');
	await typed.locator('input').fill('Cf3');
	await ana.setViewportSize(PHONE);
	await typed.getByRole('button', { name: es('chess_typed_play') }).tap();
	await expect(typed).toBeHidden();
	await expect(chessSquare(berto, 'f3')).toHaveAttribute('data-piece', 'N');

	await more.tap();
	await ana.getByRole('menuitem', { name: spoken('es', 'actions.chess_move_list') }).tap();
	const list = ana.getByRole('dialog', { name: es('chess_move_list_title') });
	await expect(list.locator('tbody tr')).toHaveCount(2);
	await expectDialogFits(list);
	await expectTappable(ana, list.getByRole('button'));
	await ana.setViewportSize({ width: 360, height: 640 });
	await expectTappable(ana, list.getByRole('button'));
	await ana.setViewportSize(PHONE);
	await reviewThemes(ana, testInfo, 'touch-move-list');
	await list.getByRole('button', { name: es('help_close') }).tap();

	await more.tap();
	await ana.getByRole('menuitem', { name: spoken('es', 'actions.chess_overview') }).tap();
	const overview = ana.getByRole('dialog', { name: es('chess_overview_title') });
	await expect(overview).toContainText('Fila 4: ');
	await expectDialogFits(overview);
	await expectTappable(ana, overview.getByRole('button'));
	await reviewThemes(ana, testInfo, 'touch-overview');
	await overview.getByRole('button', { name: es('help_close') }).tap();
	await expect(overview).toBeHidden();

	// The draw is answered from the same row of buttons.
	await actionButton(berto, 'chessOfferDraw').click();
	await expect(actionButton(ana, 'chessAcceptDraw')).toBeVisible();
	await expectTappable(ana, ana.locator('.action-bar-button:visible'));
	await reviewThemes(ana, testInfo, 'touch-draw-offered');
	await actionButton(ana, 'chessDeclineDraw').tap();
	await expectSpoken(berto, spoken('en', 'chess_draw_declined', { player: 'Ana' }));
	await flushAxeAudit(berto);
});

/** A finger that stays on a square, and the click some engines send when it leaves. */
function hold(square: Locator): Promise<void> {
	return square.evaluate(async cell => {
		const touch = { bubbles: true, pointerType: 'touch', pointerId: 81, isPrimary: true };
		cell.dispatchEvent(new PointerEvent('pointerdown', touch));
		await new Promise(resolve => setTimeout(resolve, 600)); // sustain the touch, not a UI wait
		cell.dispatchEvent(new PointerEvent('pointerup', touch));
		cell.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	});
}

test('holding a square opens its menu, and leads to the pieces mentioned and back', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser);
	await setChessPosition(gameIdOf(ana), 'R7/5k2/8/q2p4/p7/8/8/6K1 w - - 0 1');
	const queen = chessSquare(ana, 'a5');
	await expect(queen).toHaveAttribute('data-piece', 'q');
	await expect(queen).toHaveAccessibleDescription(spoken('es', 'square_touch_options_hint'));
	await flushAxeAudit(ana);

	// Every menu is measured before the first screenshot: taking one makes Chromium forget the touch screen.
	const items = ana.getByRole('menuitem');
	await queen.tap();
	await ana.locator('#more-game-actions').tap();
	await expectTappable(ana, items, 44);
	await items.first().tap();
	await expect(items).toHaveCount(7); // the last two leave the submenu
	await expectTappable(ana, items, 44);
	await ana.keyboard.press('Escape');
	await ana.keyboard.press('Escape');
	await expect(items).toHaveCount(0);

	await hold(queen);
	const menu = ana.getByRole('menu', { name: 'Acciones para Dama negra, a5' });
	await expect(menu).toBeVisible();
	await expect(ana.locator('.chess-square--held')).toHaveCount(0); // the finger leaving picked nothing up
	await expectTappable(ana, items, 44);
	await expectNoSidewaysScroll(ana, 'the menu of a square on a phone');
	await menu.getByRole('menuitem', { name: es('chess_menu_reach') }).tap();
	await expectSpoken(ana, 'Dama negra de a5. Arriba, hasta a8, donde hay una torre blanca. ');
	await expect(queen).toBeFocused();

	await hold(queen);
	await menu.getByRole('menuitem', { name: es('chess_menu_go_to_mentioned') }).tap();
	const mentioned = ana.getByRole('menu', { name: es('chess_mentioned_title') });
	await expect(mentioned).toBeVisible();
	await expectTappable(ana, items, 44);
	await flushAxeAudit(ana);
	await items.filter({ hasText: spoken('es', 'actions.close_menu') }).tap(); // a finger has no Escape
	await expect(mentioned).toHaveCount(0);
	await expect(queen).toBeFocused();
	await hold(queen);
	await menu.getByRole('menuitem', { name: es('chess_menu_go_to_mentioned') }).tap();
	await mentioned.getByRole('menuitem', { name: 'Torre blanca, a8' }).tap();
	await expect(chessSquare(ana, 'a8')).toBeFocused();
	await hold(chessSquare(ana, 'a8'));
	await ana.getByRole('menuitem', { name: es('chess_menu_go_back') }).tap();
	await expect(queen).toBeFocused();
	// To any piece without walking the squares: the reader's focus goes to it.
	await ana.locator('#more-game-actions').tap();
	await ana.getByRole('menuitem', { name: es('chess_menu_my_pieces') }).tap();
	await expect(items).toHaveText(['Rey blanco, g1', 'Torre blanca, a8', spoken('es', 'actions.menu_back'), spoken('es', 'actions.close_menu')]);
	await expectTappable(ana, items, 44);
	await flushAxeAudit(ana);
	await items.filter({ hasText: 'Torre blanca, a8' }).tap();
	await expect(chessSquare(ana, 'a8')).toBeFocused();

	await hold(queen);
	await expectBesideOpener(menu, queen);
	await reviewThemes(ana, testInfo, 'touch-square-menu');
	await flushAxeAudit(berto);
});

test('where the browser has an actions rotor, each square offers its questions there', async ({ browser }) => {
	// Chromium has no such rotor. This drives the real targets and wiring, not VoiceOver itself.
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	await ana.addInitScript(() => {
		Object.defineProperty(HTMLElement.prototype, 'ariaActionsElements', { configurable: true, get: () => [] });
	});
	const berto = await newPlayerPage(browser, 'en-US');
	const code = await createGame(ana, 'Ana', BOARD, { side: 'white' });
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	const knight = chessSquare(ana, 'g1');
	await expect.poll(() => knight.getAttribute('aria-actions')).toContain('chess-square-g1-action-reach');
	await flushAxeAudit(ana);
	await knight.focus();
	await ana.locator('#chess-square-g1-action-reach').evaluate((button: HTMLElement) => button.click());
	await expectSpoken(ana, 'Caballo blanco de g1. Puede ir a f3 y h3.');
	await expect(knight).toBeFocused();
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
});

test('promotion by touch, and an end screen that is all on the phone', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser);
	await setChessPosition(gameIdOf(ana), '6k1/1P3ppp/8/8/8/8/8/4K3 w - - 0 1');
	await expect(chessSquare(ana, 'b7')).toHaveAttribute('data-piece', 'P');

	await chessSquare(ana, 'b7').tap();
	await chessSquare(ana, 'b8').tap();
	const promotion = ana.locator('.dialog-chess-promotion');
	await expect(promotion.getByRole('button')).toHaveCount(5);
	await expectDialogFits(promotion);
	await expectTappable(ana, promotion.getByRole('button'), 44);
	await reviewThemes(ana, testInfo, 'touch-promotion');
	await promotion.getByRole('button', { name: es('chess_cancel') }).tap();
	// Back on the square that asked, with the pawn still in hand: one more tap asks again.
	await expect(chessSquare(ana, 'b8')).toBeFocused();
	await expect(chessSquare(ana, 'b7')).toHaveAccessibleName(/en la mano/);
	await chessSquare(ana, 'b8').tap();
	await promotion.getByRole('button', { name: 'Dama' }).tap();
	await expectSpoken(ana, es('chess_checkmate'));

	const end = ana.locator('.dialog-end-screen');
	await expect(end).toBeVisible();
	await expectDialogFits(end);
	await expectTappable(ana, end.getByRole('button'), 44);
	await reviewThemes(ana, testInfo, 'touch-end');
	// Lying on its side the screen is shorter than the table: it scrolls to the way out.
	await ana.setViewportSize({ width: 727, height: 300 });
	await expectDialogFits(end);
	await expectTappable(ana, end.getByRole('button'), 44);
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'touch-end-landscape.png');
	await end.getByRole('button', { name: es('end_back_to_table') }).tap();
	await expect(ana.locator('#table-view')).toBeVisible();
	await expect(berto.locator('.end-screen')).toBeVisible();
	await flushAxeAudit(berto);
});

test('a check on a phone leaves the king, its badge and its letter apart, in both themes', async ({ browser }, testInfo) => {
	const { ana, berto } = await startOnPhone(browser);
	await setChessPosition(gameIdOf(ana), 'q3k3/8/8/8/8/8/3P4/Q2QK2r w - - 0 1');
	await expect(chessSquare(ana, 'h1')).toHaveAttribute('data-piece', 'r');
	await expect(chessSquare(ana, 'e1')).toHaveClass(/chess-square--check/);
	await expectPiecesClear(ana);
	await reviewThemes(ana, testInfo, 'touch-check');
	await flushAxeAudit(berto);
});

test('the table between two matches is worked with a finger: every control on it takes one', async ({ browser }) => {
	const { ana, berto } = await startOnPhone(browser);
	await actionButton(berto, 'chessResign').click();
	await berto.getByRole('button', { name: spoken('en', 'chess_resign_confirm_yes'), exact: true }).last().click();
	await ana.locator('.dialog-end-screen').getByRole('button', { name: es('end_back_to_table') }).tap();
	await expect(ana.locator('#table-view')).toBeVisible();
	await expect(ana.locator('#table-standings')).toBeVisible();
	await expect(ana.locator('#table-start-btn')).toBeVisible();

	// Measured before any full-page screenshot: taking one makes Chromium forget the touch screen.
	const controls = ana.locator('#table-view :is(button, select, summary):visible');
	await expectTappable(ana, controls, 44);
	await expectNoSidewaysScroll(ana, 'the table on a phone');
	expect(await ana.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
	await flushAxeAudit(ana);
	await ana.locator('#table-start-btn').tap();
	await expect(ana.locator('#table-view')).toBeHidden();
	await flushAxeAudit(berto);
});
