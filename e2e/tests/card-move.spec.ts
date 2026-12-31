// card-move.spec.ts — SMOKE TEST of the card-driven-move flow: landing on a deck square whose
// top card teleports you (here "advance to start") must resolve cleanly — you end on the new
// square and the turn is completable (End turn works, play passes on).
//
// Scope caveat (important): this does NOT guard playtest #10 (bus → card → advance-to-GO left the
// turn stranded with no End turn button). That bug was a CLIENT animation-timing race — the action
// bar's deferred refresh fired mid-hop and never re-fired. The E2E suite runs with `reducedMotion`
// (tokens snap, no animation), which removes the very timing the bug needs, so this test passes
// with OR without the fix. The real regression guard for #10 is the server unit test
// `CardMoveAnnouncementTests` (it asserts the MOVE-phase `game.card_move` line and fails if the fix
// is removed). This spec only proves the end-to-end card-teleport path isn't grossly broken.
//
// On the galactic board the fortune deck's first card (cards.json order, unshuffled in E2E) is
// "advance to start" (moveTo 0), and square 7 is a fortune-deck square. From start (0) a 3+4 lands
// Ana on 7, she draws that card and is teleported back to 0.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { actionButton, createGame, gotoLobbyHome, joinGame, newPlayerPage, resetDice, roll, square, startGame } from '../helpers/game';

const BOARD = 'galactic-empire';

test.beforeEach(async () => {
	await resetDice();
});

test('a card that moves you after landing resolves cleanly and the turn completes', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: { width: 393, height: 727 } });
	const berto = await newPlayerPage(browser);

	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// 0 → 7 (fortune deck); its top card advances her to start, so she ends the turn back on 0.
	await roll(ana, 3, 4);
	const reveal = ana.locator('.card-reveal-overlay');
	await expect(reveal).toBeVisible();
	await expect(reveal.locator('svg[data-card-art="package"]')).toBeVisible();
	await expect(reveal.locator('.card-reveal__deck-label')).toBeVisible();
	// The card is no obstacle on a phone: the first touch on what is seen beside it works.
	const endTurn = actionButton(ana, 'endTurn');
	await expect(endTurn).toBeVisible();
	expect(await endTurn.evaluate(button => {
		const { left, top, width, height } = button.getBoundingClientRect();
		return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
	})).toBe(true);
	for (const theme of ['light', 'dark']) {
		await ana.locator('html').evaluate((html, theme) => { html.dataset.theme = theme; }, theme);
		await flushAxeAudit(ana);
	}

	// End turn is available (the turn resolved), and the card really moved her: she left the deck
	// square (7) and is back on start (0) alongside Berto, who never left it — so this exercises
	// the card-driven move, not a plain landing.
	await expect(actionButton(ana, 'endTurn')).toBeVisible();
	await expect(square(ana, 7).locator('.player-token')).toHaveCount(0);
	await expect(square(ana, 0).locator('.player-token')).toHaveCount(2);
	await expect(square(ana, 0)).toHaveClass(/\bfocused\b/);
	await expect(square(ana, 0)).not.toBeFocused();

	await endTurn.tap();
	await expect(actionButton(berto, 'rollDice')).toBeVisible();
});

test('holding and release pass player badges pass Axe in both themes', async ({ browser }) => {
	// Use the shipped board with just two cards in its first deck so the real engine can
	// reach both badge states in one round, without adding a test-only game command.
	const source = path.resolve(__dirname, '../../server/Packages', BOARD);
	const read = (name: string) => readFile(path.join(source, name));
	const manifest = JSON.parse((await read('manifest.json')).toString('utf8'));
	const cards = JSON.parse((await read('cards.json')).toString('utf8'))
		.filter((card: { deck: string; effect: { type: string } }) => card.deck === 'fortune'
			&& ['sendToHolding', 'grantReleasePass'].includes(card.effect.type));
	const files: Record<string, Uint8Array> = {
		'manifest.json': strToU8(JSON.stringify({ ...manifest, id: 'e2e-holding-badges' })),
		'board.json': await read('board.json'),
		'cards.json': strToU8(JSON.stringify(cards)),
		'i18n/en.json': await read('i18n/en.json'),
		'i18n/es.json': await read('i18n/es.json'),
	};
	for (const { id } of manifest.tokens as Array<{ id: string }>) {
		const asset = `assets/tokens/${id}.svg`;
		files[asset] = await read(asset);
	}
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	await gotoLobbyHome(ana);
	await ana.locator('#go-create-btn').click();
	await ana.locator('#board-upload').setInputFiles({
		name: 'holding-badges.corro', mimeType: 'application/zip', buffer: Buffer.from(zipSync(files)),
	});
	await expect(ana.locator('#board-uploaded-name')).toBeVisible();
	await ana.locator('#host-name').fill('Ana');
	await ana.locator('.token-list:not(#join-token-list) input.token-radio').first().dispatchEvent('click');
	await ana.locator('#create-button').click();
	const code = ana.locator('#table-code');
	await expect(code).not.toBeEmpty();
	await joinGame(berto, (await code.textContent())!.trim(), 'Berto');
	await startGame(ana, [ana, berto]);

	await roll(ana, 3, 4);
	await expect(ana.locator('.player-tag--holding')).toBeVisible();
	const anaReveal = ana.locator('.card-reveal-overlay');
	const bertoReveal = berto.locator('.card-reveal-overlay');
	await expect(anaReveal).toBeVisible();
	await expect(bertoReveal).toBeVisible();
	await ana.keyboard.press('Escape');
	await berto.keyboard.press('Escape');
	await expect(anaReveal).toBeHidden();
	await expect(bertoReveal).toBeHidden();
	await actionButton(ana, 'endTurn').click();
	await roll(berto, 3, 4);
	for (const page of [ana, berto]) {
		await expect(page.locator('.player-tag--holding')).toBeVisible();
		await expect(page.locator('.player-tag--card')).toBeVisible();
		await page.keyboard.press('Escape');
		for (const theme of ['light', 'dark']) {
			await page.locator('html').evaluate((html, theme) => { html.dataset.theme = theme; }, theme);
			await flushAxeAudit(page);
		}
	}
});
