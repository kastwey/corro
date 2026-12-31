// auction.spec.ts — decline-triggered auction, end to end.
//
// The galactic board plays with auctionOnDecline: ending the turn with an unbought
// pending purchase puts the square under the hammer for everyone. This scenario has
// no single originating bug — it covers the whole modal class the family game
// exercised: the auction dialog opens on EVERY player's screen, names the square
// from the package i18n, resolves as soon as the last rival passes (no timer wait),
// and the win is announced in the board's currency with ownership propagated.

import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { expectTargets } from '../helpers/touch';
import {
	actionButton,
	appI18n,
	createGame,
	declineByEndingTurn,
	expectAnnouncement,
	joinGame,
	newPlayerPage,
	packageI18n,
	resetDice,
	roll,
	square,
	startGame,
} from '../helpers/game';

const BOARD = 'galactic-empire';

test.beforeEach(async () => {
	await resetDice();
});

test('auction: declining opens it for all, a lone bidder wins at once, ownership propagates', async ({ browser }) => {
	const pkg = packageI18n(BOARD, 'es');
	const app = appI18n('es');
	const sq3 = pkg.squares['3'];

	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);

	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// Ana lands on square 3 and DECLINES by ending her turn → the auction starts.
	await roll(ana, 1, 2);
	await declineByEndingTurn(ana);

	// The auction modal opens on BOTH screens, naming the square from the package.
	const anaDialog = ana.locator('.auction-dialog');
	const bertoDialog = berto.locator('.auction-dialog');
	await expect(anaDialog).toBeVisible();
	await expect(bertoDialog).toBeVisible();
	await expect(anaDialog).toContainText(sq3);
	await expect(bertoDialog).toContainText(sq3);

	// …and it has FOCUS on both, which is the only reason a screen-reader user knows it is
	// there. Asserted for BOTH players because the two paths differ and only one was broken:
	// Berto is a bystander (the dialog opens into an idle page), while Ana ACTED — she
	// answered the forfeit confirmation, and that modal used to stay open for the whole
	// end-turn round trip, making the page inert while the auction opened behind it and then
	// handing focus back to the action bar on close. The auction ran with her never in it.
	await expect(anaDialog.locator('#auction-bid-input')).toBeFocused();
	await expect(bertoDialog.locator('#auction-bid-input')).toBeFocused();

	// And the way back in works. Escape parks focus on the board and minimizes the panel
	// (it never passes); "reenter auction" — the only action the toolbar offers while I'm
	// bidding — must expand it and put focus back on the bid field. It used to call the
	// OPEN helper, which returns immediately when the dialog is already open, so the control
	// could never do anything at all.
	await ana.keyboard.press('Escape');
	await expect(ana.locator('#board')).toBeFocused();
	await flushAxeAudit(ana);
	await actionButton(ana, 'reenterAuction').click();
	await expect(anaDialog.locator('#auction-bid-input')).toBeFocused();

	// Ana passes; Berto bids 10. With every rival out, the auction resolves at once
	// (no waiting for the countdown) and both modals close.
	await anaDialog.locator('.auction-pass-btn').click();
	await bertoDialog.locator('#auction-bid-input').fill('10');
	await bertoDialog.locator('.auction-bid-btn').click();
	await expect(anaDialog).toBeHidden();
	await expect(bertoDialog).toBeHidden();

	// The win is voiced with the square's localized name and the board currency.
	await expectAnnouncement(ana, new RegExp(`Berto.*${sq3}.*10₡`));

	// Ownership propagated, to the square under Ana's cursor as well.
	await expect(square(berto, 3)).toHaveAttribute('aria-label', new RegExp(`${sq3}.*${app.game.you_own_property}`));
	await expect(square(ana, 3)).toHaveAttribute('aria-label', new RegExp(`${sq3}.*Berto`));
});

test('answering the forfeit twice in a row does not ask again over the auction', async ({ browser }) => {
	// The confirmation closes BEFORE the end-turn command goes out, so focus is back on the
	// End turn button while it is still travelling — and the client's state still shows the
	// pending purchase that caused the question. A second activation in that window used to be
	// decided against that stale state and ask the SAME question again, this time on top of the
	// auction the first answer had just started: the page goes inert and the player is stranded
	// outside the auction, which is exactly the failure this whole flow exists to prevent.
	// Enter's key auto-repeat is enough to produce it.
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);

	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	await roll(ana, 1, 2);
	await actionButton(ana, 'endTurn').click();
	const confirm = ana.locator('.game-dialog.dialog-confirm');
	await expect(confirm).toBeVisible();

	// The repeat has to land INSIDE the round trip, so it is fired from the page in the same
	// task as the answer — a Playwright keypress round trip is slower than the server.
	const restoredTo = await ana.evaluate(async () => {
		(document.querySelector('.game-dialog.dialog-confirm .btn-primary') as HTMLButtonElement).click();
		const restored = document.activeElement as HTMLElement;
		restored?.click();                                   // the repeat, same task
		await new Promise(r => setTimeout(r, 40));
		(document.activeElement as HTMLElement)?.click();    // and again, mid-flight
		return restored?.dataset?.actionId ?? null;
	});
	// Focus really did come back to the control that asked — the window this guards is real.
	expect(restoredTo).toBe('endTurn');

	// The question is not asked twice, and the auction has her.
	await expect(ana.locator('.auction-dialog')).toBeVisible();
	await expect(confirm).toBeHidden();
	await expect(ana.locator('#auction-bid-input')).toBeFocused();

	// Close the auction out so the match ends cleanly.
	await ana.locator('.auction-dialog .auction-pass-btn').click();
	await berto.locator('.auction-dialog #auction-bid-input').fill('10');
	await berto.locator('.auction-dialog .auction-bid-btn').click();
	await expect(ana.locator('.auction-dialog')).toBeHidden();
});

test('a rival SEES each bid instantly, and the next auction opens at the minimum bid', async ({ browser }) => {
	// Two live-play bugs in one flow: (1) rivals only learned of a bid through the next
	// 1-second timer tick, so the "current bid" looked frozen; a bid now broadcasts to the
	// group and repaints at once. (2) The bid field kept the amount typed in the PREVIOUS
	// auction, so a second auction opened proposing it instead of the fresh minimum.
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);

	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// ── Auction 1: Ana declines square 3, then BIDS while Berto is still an active rival.
	await roll(ana, 1, 2);
	await declineByEndingTurn(ana);
	const anaDialog = ana.locator('.auction-dialog');
	const bertoDialog = berto.locator('.auction-dialog');
	await expect(anaDialog).toBeVisible();
	await expect(bertoDialog).toBeVisible();

	await anaDialog.locator('#auction-bid-input').fill('25');
	await anaDialog.locator('.auction-bid-btn').click();

	// Berto's dialog shows the CURRENT bid + bidder without waiting for a timer tick.
	await expect(bertoDialog.locator('.auction-dlg-bid')).toContainText('25', { timeout: 2000 });
	await expect(bertoDialog.locator('.auction-dlg-bidder')).toContainText('Ana');
	// His input already owns focus. The accepted bid reselects its contents, so typing
	// replaces the old proposal instead of concatenating it.
	const bertoInput = bertoDialog.locator('#auction-bid-input');
	await expect(bertoInput).toBeFocused();
	await berto.keyboard.type('30');
	await expect(bertoInput).toHaveValue('30');
	// And his countdown is alive (the per-second tick reaches the group).
	await expect(bertoDialog.locator('.auction-dlg-timer-value')).not.toHaveText('20', { timeout: 5000 });

	// Berto passes → Ana (lone bidder) wins at 25; both modals close.
	await bertoDialog.locator('.auction-pass-btn').click();
	await expect(anaDialog).toBeHidden();
	await expect(bertoDialog).toBeHidden();

	// ── Auction 2: Berto declines square 6. Ana's bid field must propose the MINIMUM,
	// not the 25 she typed in the previous auction.
	await roll(berto, 2, 4);
	await declineByEndingTurn(berto);
	await expect(anaDialog).toBeVisible();
	await expect(anaDialog.locator('#auction-bid-input')).toHaveValue('1');
	await expect(anaDialog).toContainText(packageI18n(BOARD, 'es').squares['6']);

	// Close it out so the game ends cleanly: Ana passes, Berto bids and wins.
	await anaDialog.locator('.auction-pass-btn').click();
	await bertoDialog.locator('#auction-bid-input').fill('10');
	await bertoDialog.locator('.auction-bid-btn').click();
	await expect(bertoDialog).toBeHidden();
});

test('passing while my bid leads is refused with its reason, and never leaves me out of the auction', async ({ browser }) => {
	const app = appI18n('es');
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: { width: 393, height: 727 } });
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	await roll(ana, 1, 2);
	await declineByEndingTurn(ana);

	const dialog = ana.locator('.auction-dialog');
	const pass = dialog.locator('.auction-pass-btn');
	const bid = dialog.locator('.auction-bid-btn');
	const input = dialog.locator('#auction-bid-input');
	await expect(input).toBeFocused();
	// The dialog has no description on a phone, so its terms are said.
	await expectAnnouncement(ana, /Tienes \d+ segundos para pujar\. Puja mínima: 1₡\. Tu dinero: /);
	await expectTargets(dialog.getByRole('button'), 44);

	await input.fill('0');
	await bid.tap();
	await expectAnnouncement(ana, /Tu puja tiene que estar entre 1₡ y /);
	await expect(input).toHaveAttribute('aria-invalid', 'true');
	await flushAxeAudit(ana);

	await input.fill('25');
	await bid.tap();
	await expect(pass).toHaveAttribute('aria-disabled', 'true');
	await expect(pass).toHaveAccessibleDescription(app.serverErrors.HIGHEST_BIDDER_CANNOT_PASS);
	await pass.tap({ force: true }); // Playwright takes aria-disabled for a control that nobody can press
	await expectAnnouncement(ana, new RegExp(app.serverErrors.HIGHEST_BIDDER_CANNOT_PASS));
	await expect(dialog).toBeVisible();
	await flushAxeAudit(ana);

	await berto.locator('#auction-bid-input').fill('30');
	await berto.locator('.auction-bid-btn').click();
	await expect(pass).not.toHaveAttribute('aria-disabled');
	await expect(berto.locator('.auction-pass-btn')).toHaveAttribute('aria-disabled', 'true');
	await flushAxeAudit(berto);

	await pass.tap();
	await expect(dialog).toBeHidden();
	await expect(square(berto, 3)).toHaveAttribute('aria-label', new RegExp(app.game.you_own_property));
});

test('doubles: the "still buyable" confirm moves from End turn to Roll (rolling again forfeits it)', async ({ browser }) => {
	// Ana rolls DOUBLES onto a buyable square, so she owes another roll: ENTER can't end the turn, and
	// ROLLING AGAIN (Space) is what would forfeit the property — so the confirm lives on Roll, not End
	// turn. Mirrors RollDiceHandler, which declines a still-pending purchase before the owed re-roll.
	const pkg = packageI18n(BOARD, 'es');
	const sq6 = pkg.squares['6'];

	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);

	// 3+3: doubles, landing on the buyable square 6.
	await roll(ana, 3, 3);

	// Rolling again would forfeit square 6, so it opens the confirm first (naming the property) rather
	// than silently giving it away — the whole point of moving the guard onto Roll in the doubles case.
	await actionButton(ana, 'rollDice').click();
	const confirm = ana.locator('.game-dialog.dialog-confirm');
	await expect(confirm).toBeVisible();
	await expect(confirm).toContainText(sq6);

	// Confirm → the property is declined (auction, on this board's auction-on-decline rule); Ana still
	// owes her doubles re-roll, taken after the auction resolves.
	await confirm.locator('.btn-primary').click();
	await expect(ana.locator('.auction-dialog')).toBeVisible();
});
