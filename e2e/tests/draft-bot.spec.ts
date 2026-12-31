// draft-bot.spec.ts — a HUMAN versus a BOT on "The Grand Tapas Feast", end to end.
//
// The host seats a bot and starts. There is NO turn in this family: the bot commits its
// secret pick unattended as soon as the round opens (its greedy policy grabs the brava
// sauce — a multiplier with a full tray ahead outshines a 3-point skewer), the human
// picks second, and the reveal fires by itself. Driven entirely server-side
// (Services/Bots) — no client code plays for it.

import { test, expect } from '../helpers/test';
import { createGame, expectAnnouncement, newPlayerPage, resetDice, setRoundBreak, startGame } from '../helpers/game';
import { reviewThemes } from '../helpers/touch';

const BOARD = 'grand-tapas-feast';

test.beforeEach(async () => {
	await resetDice();
});

test('the host seats a bot; it picks unattended and the reveal fires on the last pick', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	await createGame(ana, 'Ana', BOARD);

	await ana.click('#table-add-bot');
	const nameDialog = ana.locator('.game-dialog.dialog-bot-name');
	await expect(nameDialog).toBeVisible();
	await nameDialog.locator('#bot-name-input').fill('Camarero');
	await nameDialog.locator('.btn-primary').click();
	await expect(ana.locator('#table-players')).toContainText('Camarero');

	await startGame(ana, [ana]);

	// The bot needs no turn: it has cards and no pick, so it commits on its own —
	// usually before Ana's browser even lands on the board (that early "Camarero ya ha
	// pedido" line is not assertable). Ana answers with her known skewer; once BOTH
	// picks are in, the reveal fires by itself.
	await ana.locator('#board').focus();
	await ana.locator('.hand-card:not(.hand-card--info)', { hasText: /Pincho de gamba/ }).first().focus();
	await ana.keyboard.press('Enter');
	await expectAnnouncement(ana, /Pides Pincho de gamba/);

	await expectAnnouncement(ana, /¡Toda la mesa ha pedido!/);
	await expectAnnouncement(ana, /Camarero se sirve Salsa brava/);
	await expectAnnouncement(ana, /Gira la cinta de bandejas: 9 tapas/);
	await expect(ana.locator('#board .draft-table').nth(1)).toContainText('Salsa brava');
});

test('between rounds, on a phone, the results fit and the next round starts by itself when the time is up', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: { width: 390, height: 844 } });
	await createGame(ana, 'Ana', BOARD);
	await ana.tap('#table-add-bot');
	const nameDialog = ana.locator('.game-dialog.dialog-bot-name');
	await nameDialog.locator('#bot-name-input').fill('Camarero');
	await nameDialog.locator('.btn-primary').tap();
	await startGame(ana, [ana]);
	await setRoundBreak(12);

	const cards = ana.locator('.hand-card:not(.hand-card--info)');
	for (let left = 10; left > 0; left--) {
		await expect(cards).toHaveCount(left);
		await cards.first().locator('.hand-card__main').tap();
	}
	const results = ana.getByRole('dialog', { name: 'Fin de la ronda 1' });
	await expect(results).toBeVisible();
	const box = (await results.boundingBox())!;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(390);
	const ready = (await results.getByRole('button').boundingBox())!;
	expect(ready.height).toBeGreaterThanOrEqual(24);
	// The bot is nobody to wait for.
	await expect(results).not.toContainText('Falta que pulsen');
	await reviewThemes(ana, testInfo, 'round-break');

	await expectAnnouncement(ana, /^La ronda 2 empieza en 5 segundos\.$/);
	await expect(results).toHaveCount(0, { timeout: 15_000 });
	await expectAnnouncement(ana, /Ronda 2: se reparten 10 cartas/);
	const countdowns: string[] = await ana.evaluate(() =>
		((window as any).__announcements as string[]).filter(line => /empieza en/.test(line)));
	expect(new Set(countdowns).size, 'the countdown is not read out').toBe(1);
	await expect(ana.locator('.hand-card:focus-within')).toHaveCount(1);
});
