// track.spec.ts — the track family end to end on the shipped "Escaleras y serpientes" board.
//
// Two real browsers, scripted SINGLE-die rolls, Spanish locale. Covers: the first entry
// walk, a ladder climb voiced with the package's own themed line, the roll-again on a 6,
// and the keyboard exploration (digits jump 1-based, arrows walk the serpentine track,
// effect squares voice where they lead, M finds my piece) — the property-only shortcuts
// stay hidden from the help.

import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	chooseBoard,
	actionButton,
	createGame,
	expectAnnouncement,
	joinGame,
	newPlayerPage,
	resetDice,
	scriptDice,
	startGame,
} from '../helpers/game';

const BOARD = 'snakes-and-ladders';

test.beforeEach(async () => {
	await resetDice();
});

test('the lobby offers the track board with tokens only (no rules, no seats)', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await page.goto('/');
	await expect(page.locator('#your-games-empty, #your-games-list li').first()).toBeVisible();
	await page.click('#go-create-btn');

	await chooseBoard(page, BOARD);
	await expect(page.locator('.token-list:not(#join-token-list) input[value="star"]')).toBeAttached();
	await expect(page.locator('#rules-details')).toBeHidden(); // no property house rules
	await expect(page.locator('#seat-fieldset')).toBeHidden(); // no race seats either
});

test('track: entry walk, a themed ladder climb, roll-again on 6, and board exploration', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);

	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// Spatial families enter the board automatically and retain arrow exploration.
	const intro = ana.locator('#game-surface-intro');
	await expect(intro).toHaveAttribute('data-i18n', 'game.surface_intro.board');
	await expect(intro).toHaveText('El foco se coloca automáticamente en el tablero. Usa las flechas para explorarlo; tu lector de pantalla anunciará cada posición. Pulsa Control más F1 para consultar los atajos de este juego.');
	await expect(ana.locator('#board')).toBeFocused();

	const roll = async (page: typeof ana, value: number) => {
		await scriptDice(value);
		await actionButton(page, 'rollDice').click();
	};
	const cell = (page: typeof ana, square: number) =>
		page.locator(`#board .track-cell[data-square="${square}"]`);

	// Both pieces start OFF the board, waiting in the start tray.
	await expect(cell(ana, 0).locator('.track-piece')).toHaveCount(2);

	// The SVG overlay draws one connector per board effect (ladders + snakes) from the
	// real cell geometry — proof the post-layout drawing didn't abort.
	await expect(ana.locator('#board .track-overlay .track-connector')).toHaveCount(16);
	await expect(ana.locator('#board .track-overlay .track-connector--ladder')).toHaveCount(8);
	await expect(ana.locator('#board .track-overlay .track-connector--snake')).toHaveCount(8);

	// ── Ana rolls 4: walks in to square 4 — a ladder mouth — and climbs to 14. ──
	// The climb is voiced with the PACKAGE's themed line (its i18n overrides the
	// engine's track_effect_up), as a consequence after the piece settles.
	// On the board, the die is walked square by square and the ladder is one hop: from 4 straight
	// to 14. Berto's page is asked for motion, which the suite turns off by default.
	await berto.emulateMedia({ reducedMotion: 'no-preference' });
	await berto.evaluate(() => {
		const board = document.getElementById('board')!;
		const stops: number[] = (window as any).__stops = [];
		new MutationObserver(() => {
			const furthest = Math.max(...[...board.querySelectorAll('.track-piece')]
				.map(piece => Number(piece.closest<HTMLElement>('.track-cell')?.dataset.square ?? 0)));
			if (furthest > 0 && stops.at(-1) !== furthest) stops.push(furthest);
		}).observe(board, { subtree: true, childList: true });
	});
	await roll(ana, 4);
	await expectAnnouncement(berto, /Ana saca un 4/);
	await expectAnnouncement(berto, /¡Ana encuentra una escalera y trepa de la casilla 4 a la 14!/);
	await expect(berto.locator('.board-frame > .visual-narrative--track')).toContainText(/Ana encuentra una escalera/i);
	await expect(berto.locator('.board-frame > .visual-narrative--track')).toHaveAttribute('data-kind', 'track-effect');
	await expect(berto.locator('.track-connector[data-from="4"][data-to="14"]')).toHaveCount(1);
	await expect(cell(berto, 14).locator('.track-piece')).toHaveCount(1);
	expect(await berto.evaluate(() => (window as any).__stops)).toEqual([1, 2, 3, 4, 14]);
	await berto.emulateMedia({ reducedMotion: 'reduce' });
	await expectAnnouncement(ana, /Turno de Berto/);

	// ── Berto rolls 6: enters at 6 and ROLLS AGAIN (the turn stays his). ──────
	await roll(berto, 6);
	await expectAnnouncement(ana, /Berto vuelve a tirar/);
	await expect(cell(ana, 6).locator('.track-piece')).toHaveCount(1);
	await roll(berto, 5); // 6 → 11, plain square, turn passes
	await expect(cell(ana, 11).locator('.track-piece')).toHaveCount(1);
	await expectAnnouncement(berto, /Turno de Ana/);

	// ── The players panel shows the piece identity instead of money. ──────────
	const anaRow = berto.locator('.player-card', { hasText: 'Ana' });
	await expect(anaRow).toHaveAttribute('aria-label', /Estrella/);
	await expect(anaRow.locator('.player-card__seat')).toHaveText('Estrella');

	// ── Keyboard exploration: digits are 1-based, arrows walk the serpentine. ─
	await ana.locator('#board').focus();
	await ana.keyboard.press('1');
	await ana.keyboard.press('7'); // composes 17: a snake's mouth
	await expectAnnouncement(ana, /Casilla 17 de 100.*Serpiente: baja a la casilla 7/);
	await flushAxeAudit(ana);
	await ana.keyboard.press('ArrowRight');
	await expectAnnouncement(ana, /Casilla 18 de 100/);
	await ana.keyboard.press('ArrowUp'); // +10, one visual row up
	await expectAnnouncement(ana, /Casilla 28 de 100.*Escalera: sube a la casilla 84/);

	// M jumps to my piece; N cycles the occupied squares (11 and 14).
	await ana.keyboard.press('m');
	await expectAnnouncement(ana, /Casilla 14 de 100.*Ficha de Ana/);
	await ana.keyboard.press('n');
	await expectAnnouncement(ana, /Casilla 11 de 100.*Ficha de Berto/);
	await ana.keyboard.press('n');
	await expectAnnouncement(ana, /Casilla 14 de 100.*Ficha de Ana/);

	// ── Ctrl+F1: the shortcuts help hides every property-only row, and opens as a
	// READING dialog — no role="application" inside (it starved NVDA's browse mode)
	// and no aria-describedby (it dumped the whole table on entry). ───────────
	await ana.keyboard.press('Control+F1');
	const help = ana.locator('.game-dialog.dialog-help');
	await expect(help).toBeVisible();
	await expect(help).toContainText('Ir a la siguiente casilla ocupada');
	await expect(help).not.toContainText(/subasta/i);
	await expect(help).not.toContainText(/hipotec/i);
	await expect(help.locator('[role="application"]')).toHaveCount(0);
	await expect(help).not.toHaveAttribute('aria-describedby', /.+/);
	// Reading starts at the TITLE (tabindex=-1), not on the close button.
	await expect(help.locator('.dialog-title')).toBeFocused();
	await ana.keyboard.press('Escape');
	await expect(help).toBeHidden();
});

test('the end of a match: the last piece arrives before the table is shown, and on a phone the end screen opens before the last lines', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: { width: 390, height: 844 } });
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	// The announcer decides by this query, so the test means nothing without it.
	expect(await ana.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

	const roll = async (page: typeof ana, value: number, landsOn: number) => {
		await scriptDice(value);
		await actionButton(page, 'rollDice').click();
		await expect(berto.locator(`#board .track-cell[data-square="${landsOn}"] .track-piece`)).not.toHaveCount(0);
	};
	await roll(ana, 4, 14);
	await roll(berto, 1, 1);
	await roll(ana, 2, 16);
	await roll(berto, 1, 2);
	await roll(ana, 6, 22);
	await roll(ana, 6, 84);
	await roll(ana, 4, 88);
	await roll(berto, 1, 3);
	await roll(ana, 6, 94);

	await berto.emulateMedia({ reducedMotion: 'no-preference' });
	await berto.evaluate(() => {
		const table = document.getElementById('table-view')!;
		new MutationObserver((_, observer) => {
			if (table.hidden) return;
			observer.disconnect();
			(window as any).__pieceWhenTableShown = document.querySelector('#board .track-cell[data-square="100"] .track-piece') !== null;
		}).observe(table, { attributes: true, attributeFilter: ['hidden'] });
	});
	await ana.evaluate(() => {
		document.addEventListener('focusin', event => {
			if ((event.target as Element).closest('dialog')) (window as any).__endFocusAt ??= performance.now();
		});
		new MutationObserver(records => {
			const said = records.some(record => [...record.addedNodes].some(node => /GANAS/.test(node.textContent ?? ''))
				&& (record.target as Element).closest?.('[aria-live]'));
			if (said) (window as any).__winSaidAt ??= performance.now();
		}).observe(document.documentElement, { subtree: true, childList: true });
	});

	await scriptDice(6);
	const walking = berto.waitForFunction(() =>
		document.querySelector('#board .track-cell:is([data-square="95"], [data-square="96"], [data-square="97"]) .track-piece'));
	await actionButton(ana, 'rollDice').click();
	// The walk has begun and goes on; only the fade-in of the end screen is left out.
	await walking;
	await berto.emulateMedia({ reducedMotion: 'reduce' });
	for (const page of [ana, berto]) await expect(page.locator('.dialog-end-screen')).toBeVisible();
	await expectAnnouncement(ana, /GANAS/);
	const wait = await ana.evaluate(() => (window as any).__winSaidAt - (window as any).__endFocusAt);
	expect(wait, 'the lines come once the focus has settled on the end screen').toBeGreaterThan(400);
	await expect(berto.locator('#table-view')).toBeVisible();
	expect(await berto.evaluate(() => (window as any).__pieceWhenTableShown), 'the piece reached the goal first').toBe(true);
	for (const page of [ana, berto]) {
		await flushAxeAudit(page);
		await page.locator('.dialog-end-screen .btn-primary').click();
		await expect(page.locator('#table-view')).toBeVisible();
	}
});
