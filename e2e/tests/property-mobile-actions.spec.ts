import { test, expect, type Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { actionButton, appI18n, buyPendingProperty, createGame, expectAnnouncement, expectSpoken, forgetAnnouncements, joinGame, newPlayerPage, packageI18n, resetDice, scriptDice, startGame } from '../helpers/game';
import { expectTargets, shake } from '../helpers/touch';

const labels = appI18n('es').game;
const phone = { touch: true, viewport: { width: 393, height: 727 } };

async function startProperty(browser: Parameters<typeof newPlayerPage>[0], options: {
	shakeDebug?: boolean;
	animate?: boolean;
	nativeAnnouncements?: boolean;
	beforeNavigation?: (page: Page) => Promise<void>;
} = {}) {
	await resetDice();
	const player = await newPlayerPage(browser, 'es-ES', {
		...phone, reducedMotion: options.animate ? 'no-preference' : 'reduce', nativeAnnouncements: options.nativeAnnouncements,
	});
	await options.beforeNavigation?.(player);
	if (options.shakeDebug) await player.addInitScript(() => {
		const url = new URL(location.href);
		if (!url.searchParams.has('gameId')) return;
		url.searchParams.set('shakeDebug', '1');
		history.replaceState(null, '', url);
	});
	const other = await newPlayerPage(browser);
	const code = await createGame(player, 'Ana', 'galactic-empire');
	await joinGame(other, code, 'Berto');
	await startGame(player, [player, other]);
	return { page: player, other };
}

test('touch square names end with their position around the board, unlike desktop', async ({ browser }, testInfo) => {
	const { page, other } = await startProperty(browser);
	const zones = [
		[0, 0, 'Esquina inferior derecha'],
		[1, 3, 'Borde inferior, tramo derecho'],
		[4, 6, 'Borde inferior, tramo central'],
		[7, 9, 'Borde inferior, tramo izquierdo'],
		[10, 10, 'Esquina inferior izquierda'],
		[11, 13, 'Borde izquierdo, tramo inferior'],
		[14, 16, 'Borde izquierdo, tramo central'],
		[17, 19, 'Borde izquierdo, tramo superior'],
		[20, 20, 'Esquina superior izquierda'],
		[21, 23, 'Borde superior, tramo izquierdo'],
		[24, 26, 'Borde superior, tramo central'],
		[27, 29, 'Borde superior, tramo derecho'],
		[30, 30, 'Esquina superior derecha'],
		[31, 33, 'Borde derecho, tramo superior'],
		[34, 36, 'Borde derecho, tramo central'],
		[37, 39, 'Borde derecho, tramo inferior'],
	] as const;
	for (const [first, last, zone] of zones) {
		for (let i = first; i <= last; i++) {
			const mobile = page.locator(`#property-square-${i}`);
			const desktop = other.locator(`#property-square-${i}`);
			await expect(mobile).toHaveAccessibleName(new RegExp(`${zone}\\.$`));
			await expect(desktop).not.toHaveAccessibleName(/(?:Esquina|Borde) [^.]+\.$/);
		}
	}
	await expect(page.locator('#property-square-0')).toHaveAccessibleName(/Jugadores: Ana, Berto\. Esquina inferior derecha\.$/);
	for (const theme of ['light', 'dark']) {
		await page.locator('html').evaluate((html, theme) => html.setAttribute('data-theme', theme), theme);
		await flushAxeAudit(page);
		await testInfo.attach(`touch-board-${theme}`, { body: await page.locator('#board').screenshot(), contentType: 'image/png' });
	}
	await flushAxeAudit(other);
});

test('the same roll uses native announcements on one client and live regions on the other', async ({ browser }) => {
	type Capture = Window & { nativeAnnouncements: { text: string; priority: string }[]; __announcements: string[] };
	const { page, other } = await startProperty(browser, {
		nativeAnnouncements: true,
		beforeNavigation: page => page.addInitScript(() => {
			(window as unknown as Capture).nativeAnnouncements = [];
			const original = (document as Document & { ariaNotify?: (...args: unknown[]) => void }).ariaNotify;
			Object.defineProperty(document, 'ariaNotify', {
				value(text: string, options: { priority: string }) {
					original?.call(document, text, options);
					(window as unknown as Capture).nativeAnnouncements.push({ text, priority: options.priority });
				},
			});
		}),
	});
	await scriptDice(1, 2);
	await actionButton(page, 'rollDice').tap();
	await expect(actionButton(page, 'buyProperty')).toBeVisible();
	const roll = 'Tiraste 1 + 2 = 3.';
	await expect.poll(() => page.evaluate(roll =>
		(window as unknown as Capture).nativeAnnouncements.filter(call => call.text.includes(roll)), roll))
		.toEqual([expect.objectContaining({ priority: 'high' })]);
	await expectAnnouncement(other, /Ana tiró 1 \+ 2 = 3/);
	expect(await page.evaluate(roll => (window as unknown as Capture).__announcements.some(line => line.includes(roll)), roll)).toBe(false);
	await flushAxeAudit(page);

	// ChromeOS exposes the API but does not speak it. Verify automatic fallback even when
	// the document's method is callable, without requiring a setting or query parameter.
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Chrome OS' } });
	});
	await page.reload();
	await expect(actionButton(page, 'buyProperty')).toBeVisible();
	await forgetAnnouncements(page);
	await page.locator('#board').press('t');
	// Read from the log: the line said after the reload can take the region over between two polls.
	await expectSpoken(page, labels.turn_of_self);
	expect(await page.evaluate(() => (window as unknown as Capture).nativeAnnouncements)).toEqual([]);
	await flushAxeAudit(page);
});

function holdSquare(page: Page, selector: string) {
	return page.locator(selector).evaluate(async square => {
		const touch = { bubbles: true, pointerType: 'touch', pointerId: 81, isPrimary: true };
		square.dispatchEvent(new PointerEvent('pointerdown', touch));
		await new Promise(resolve => setTimeout(resolve, 600)); // sustain the touch, not a UI wait
		if (square.ownerDocument.querySelector('.popup-menu[role="menu"]')) throw new Error('Touch opened the menu before release');
		square.dispatchEvent(new PointerEvent('pointerup', touch));
		square.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	});
}

test('a linked rotor action opens property details and returns to the square', async ({ browser }) => {
	const { page, other } = await startProperty(browser, {
		// Chromium does not implement the Safari action rotor. Exercise the real action targets
		// and activation wiring without claiming to have driven VoiceOver itself.
		beforeNavigation: page => page.addInitScript(() => {
			Object.defineProperty(HTMLElement.prototype, 'ariaActionsElements', { configurable: true, get: () => [] });
		}),
	});
	const square = page.locator('#property-square-0');
	const references = () => square.getAttribute('aria-actions');
	await expect.poll(references).toBeTruthy();
	await expect(other.locator('#property-square-0')).not.toHaveAttribute('aria-actions');
	const ids = (await references())!.split(' ');
	const info = page.locator(`button[id="${ids.find(id => id.endsWith('-info'))}"]`);
	await expect(info).toHaveText(labels.square_menu_info);
	await expect(info).toHaveAttribute('aria-hidden', 'true');
	await flushAxeAudit(page);
	await square.focus();
	await info.evaluate(button => button.click());
	await expect(page.locator('.popup-menu[role="menu"]')).toHaveCount(0);
	const details = page.locator('#property-info-dialog');
	await expect(details).toBeVisible();
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(square).toBeFocused();
});

test('property square context menu opens on release and shares the game actions menu', async ({ browser }, testInfo) => {
	const { page, other } = await startProperty(browser);
	const square = page.locator('#property-square-0');
	const menu = page.locator('.popup-menu[role="menu"]');
	const gameButton = page.locator('#more-game-actions');
	const details = page.locator('#property-info-dialog');
	await expect(gameButton).toBeVisible();
	await expect(square).toBeVisible();
	await expect(page.locator('#game-surface-intro')).toHaveText(labels.surface_intro.board_touch);
	await expect(other.locator('#game-surface-intro')).toHaveText(labels.surface_intro.board);
	const layout = page.locator('#game-layout');
	const headings = [labels.actions.toolbar_label, labels.panels.board, labels.players_panel_title, labels.conn_panel_title];
	await expect(layout.getByRole('heading', { level: 2 })).toHaveText(headings);
	for (const heading of headings) await expect(other.locator('#game-layout').getByRole('heading', { name: heading, exact: true })).toHaveCount(1);
	// An off-turn player still has More game actions, even without a contextual toolbar.
	await expect(other.locator('#action-bar')).toBeHidden();
	await expect(other.locator('#more-game-actions')).toBeVisible();
	await expect(layout.getByRole('toolbar', { name: labels.conn_panel_title })).toHaveAccessibleDescription(labels.conn_status_connected);
	await expect(square).toHaveRole('button');
	await expect(square).not.toHaveAttribute('aria-haspopup');
	await expect(square).not.toHaveAttribute('aria-expanded');
	await expect(square).toHaveAccessibleDescription(labels.square_touch_options_hint);
	await expect(gameButton).toHaveAttribute('aria-haspopup', 'menu');
	await expect(gameButton).not.toHaveAccessibleDescription(labels.square_touch_options_hint);
	await flushAxeAudit(page);

	await square.tap();
	await expect(details).toBeVisible();
	await expect(menu).toHaveCount(0);
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(square).toBeFocused();

	await square.scrollIntoViewIfNeeded();
	await holdSquare(page, '#property-square-0');
	const info = menu.getByRole('menuitem', { name: labels.square_menu_info });
	await expect(info).toBeFocused();
	await expect(square).not.toHaveAttribute('aria-expanded');
	const size = await info.boundingBox();
	expect(size?.height).toBeGreaterThanOrEqual(44);
	expect(size!.x).toBeGreaterThanOrEqual(0);
	expect(size!.x + size!.width).toBeLessThanOrEqual(phone.viewport.width);
	await flushAxeAudit(page);
	await info.tap();
	await expect(details).toBeVisible();
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(details).toBeHidden();
	await expect(square).toBeFocused();
	await expect(square).not.toHaveAttribute('aria-expanded');

	await page.keyboard.press('Shift+F10');
	await expect(info).toBeFocused();
	await menu.getByRole('menuitem', { name: labels.actions.more }).tap();
	await expect(menu.getByRole('menuitem', { name: labels.actions.roll_dice })).toBeFocused();
	await expect(menu.getByRole('menuitem', { name: labels.actions.focus_my_square })).toBeVisible();
	await expect(menu.getByRole('menuitem', { name: labels.actions.players })).toBeVisible();
	await expect(menu.getByRole('menuitem', { name: labels.actions.manage_properties })).toBeVisible();
	await expect(menu.getByRole('menuitem', { name: labels.actions.shake_diagnostic })).toHaveCount(0);
	for (const theme of ['light', 'dark']) {
		await page.locator('html').evaluate((html, theme) => html.setAttribute('data-theme', theme), theme);
		await flushAxeAudit(page);
		await testInfo.attach(`game-actions-${theme}`, { body: await menu.screenshot(), contentType: 'image/png' });
	}
	await page.keyboard.press('Escape');
	await expect(square).toBeFocused();

	await gameButton.tap();
	await expect(gameButton).toHaveAttribute('aria-expanded', 'true');
	await menu.getByRole('menuitem', { name: labels.actions.manage_properties }).tap();
	await expect(page.locator('dialog.manage-dialog')).toBeVisible();
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(gameButton).toBeFocused();

	await gameButton.tap();
	await menu.getByRole('menuitem', { name: labels.actions.players }).tap();
	await expect(page.locator('#players-panel')).toContainText('Berto');
	await expect.poll(() => page.locator('#players-panel').evaluate(panel => panel.contains(document.activeElement))).toBe(true);

	const desktopSquare = other.locator('#property-square-0');
	await expect(desktopSquare).toHaveAttribute('aria-haspopup', 'menu');
	await expect(desktopSquare).not.toHaveAttribute('aria-describedby');
	await desktopSquare.press('Shift+F10');
	await expect(desktopSquare).toHaveAttribute('aria-expanded', 'true');
	await flushAxeAudit(other);
	await other.keyboard.press('Escape');
	await expect(desktopSquare).toHaveAttribute('aria-expanded', 'false');
});

test('a mobile landing updates the board cursor without taking focus from an open dialog', async ({ browser }) => {
	const { page } = await startProperty(browser, { animate: true });
	const opener = page.locator('#more-game-actions');
	const explored = page.locator('#property-square-0');
	const landing = page.locator('#property-square-10');
	await scriptDice(4, 6);
	await opener.tap();
	await page.getByRole('menuitem', { name: labels.actions.roll_dice }).tap();
	await expect(page.locator('.player-token--moving')).toHaveCount(1);
	await explored.evaluate(square => square.click());
	const details = page.locator('#property-info-dialog');
	await expect(details).toBeVisible();
	await expect(landing).not.toHaveClass(/\bfocused\b/);
	await expect(landing).toHaveClass(/\bfocused\b/);
	await expect(details).toBeVisible();
	await expect.poll(() => details.evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(explored).toBeFocused();
});

test('shake opts in, rolls, and asks before ending a turn with a pending purchase', async ({ browser }) => {
	const { page, other } = await startProperty(browser, { shakeDebug: true });
	const game = page.locator('#more-game-actions');
	const settings = page.locator('#settings-button');
	const menu = page.locator('.popup-menu[role="menu"]');
	const toggle = menu.getByRole('menuitemcheckbox', { name: labels.actions.shake_default_action });
	await scriptDice(1, 2);
	await settings.tap();
	await expect(toggle).toHaveAttribute('aria-checked', 'false');
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await shake(page);
	await expect(actionButton(page, 'rollDice')).toBeVisible();
	await settings.tap();
	await toggle.tap();
	await settings.tap();
	await expect(toggle).toHaveAttribute('aria-checked', 'true');
	await flushAxeAudit(page);
	await shake(page);
	await expect(actionButton(page, 'rollDice')).toBeVisible();
	await page.keyboard.press('Escape');
	await shake(page);
	await expect(actionButton(page, 'buyProperty')).toBeVisible();
	await expect(actionButton(page, 'rollDice')).toHaveCount(0);
	await game.tap();
	await expect(menu.getByRole('menuitem', { name: labels.actions.roll_dice })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await settings.tap();
	await menu.getByRole('menuitem', { name: labels.actions.shake_diagnostic }).tap();
	const diagnostic = page.getByRole('dialog', { name: labels.actions.shake_diagnostic });
	await expect(diagnostic).toContainText(labels.actions.shake_diagnostic_on);
	await expect(diagnostic).toContainText('Lecturas válidas: 4. Gestos que solicitaron tirar o pasar el turno: 1. Gestos bloqueados por el estado de la partida o de la pantalla: 1.');
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(settings).toBeFocused();
	await shake(page);
	const confirm = page.getByRole('dialog', { name: labels.actions.confirm_pass_title });
	await expect(confirm).toBeVisible();
	await expect(confirm.locator('p')).toBeFocused();
	await expect(other.locator('.auction-dialog')).toBeHidden();
	await flushAxeAudit(page);
	await confirm.getByRole('button', { name: appI18n('es').common.cancel }).tap();
	await expect(confirm).toBeHidden();
	await expect(actionButton(page, 'buyProperty')).toBeVisible();
	await shake(page);
	await expect(confirm).toBeVisible();
	await flushAxeAudit(page);
	await confirm.getByRole('button', { name: labels.actions.confirm_pass_yes }).tap();
	await expect(confirm).toBeHidden();
	await expect(other.locator('.auction-dialog')).toBeVisible();
});

test('shake ends the turn without confirmation when there is no purchase to forfeit', async ({ browser }) => {
	const { page, other } = await startProperty(browser);
	const game = page.locator('#more-game-actions');
	const settings = page.locator('#settings-button');
	const toggle = page.locator('.popup-menu').getByRole('menuitemcheckbox', { name: labels.actions.shake_default_action });
	await scriptDice(1, 2);
	await settings.tap();
	await toggle.tap();
	await page.reload();
	await expect(actionButton(page, 'rollDice')).toBeVisible();
	await settings.tap();
	await expect(toggle).toHaveAttribute('aria-checked', 'true');
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	const exploredSquare = page.locator('#property-square-12');
	const landing = page.locator('#property-square-3');
	await exploredSquare.focus();
	await expect(exploredSquare).toBeFocused();
	await shake(page);
	await expect(landing).toHaveClass(/\bfocused\b/);
	// Moving the visual cursor must not trigger a focus announcement over the roll story.
	await expect(exploredSquare).toBeFocused();
	await game.tap();
	await page.getByRole('menuitem', { name: labels.actions.focus_my_square }).tap();
	await expect(page.getByRole('menu')).toHaveCount(0);
	await expect(landing).toBeFocused();
	await expect(landing).toBeInViewport();
	await flushAxeAudit(page);
	await expect(other.locator('#board')).toBeFocused();
	await buyPendingProperty(page);
	// End turn is already available before the purchase. Shake only after the dialog
	// closes and the server state confirms there is no purchase left to forfeit.
	await expect(page.locator('.game-dialog.dialog-purchase')).toBeHidden();
	await expect(actionButton(page, 'buyProperty')).toHaveCount(0);
	await expect(actionButton(page, 'endTurn')).toBeVisible();
	await shake(page);
	await expect(actionButton(other, 'rollDice')).toBeVisible();
	await expect(page.locator('.game-dialog.dialog-confirm')).toBeHidden();
	await settings.tap();
	await toggle.tap();
	await settings.tap();
	await expect(toggle).toHaveAttribute('aria-checked', 'false');
});

test('an existing motion grant restores the shake setting, but not after an explicit opt-out', async ({ browser }) => {
	const { page } = await startProperty(browser, {
		beforeNavigation: page => page.addInitScript(() => {
			// Browser automation itself can renew transient activation during assertions.
			// Model its lifetime explicitly, independently of the test runner.
			const activation = { isActive: true };
			Object.defineProperty(navigator, 'userActivation', { value: activation });
			window.addEventListener('test-motion-idle', () => { activation.isActive = false; }, { once: true });
			// Model Safari's saved grant. Delay the reply until the menu is already open so
			// the checkbox must update in place. Record whether it could have prompted.
			Object.defineProperty(DeviceMotionEvent, 'requestPermission', { configurable: true, value: () => {
				document.documentElement.dataset.motionRequested = String(navigator.userActivation.isActive);
				return new Promise(resolve => window.addEventListener('test-motion-granted', () => resolve('granted'), { once: true }));
			} });
		}),
	});
	const opener = page.locator('#settings-button');
	const toggle = page.getByRole('menuitemcheckbox', { name: labels.actions.shake_default_action });
	await expect(page.locator('html')).not.toHaveAttribute('data-motion-requested');
	await page.evaluate(() => window.dispatchEvent(new Event('test-motion-idle')));
	await expect(page.locator('html')).toHaveAttribute('data-motion-requested', 'false');
	await opener.tap();
	await expect(toggle).toHaveAttribute('aria-checked', 'false');
	await toggle.focus();
	await flushAxeAudit(page);
	await page.evaluate(() => window.dispatchEvent(new Event('test-motion-granted')));
	await expect(toggle).toHaveAttribute('aria-checked', 'true');
	await expect(toggle).toBeFocused();
	await flushAxeAudit(page);
	await toggle.tap();
	await page.reload();
	await opener.tap();
	await page.evaluate(() => window.dispatchEvent(new Event('test-motion-idle')));
	await expect(toggle).toHaveAttribute('aria-checked', 'false');
	expect(await page.evaluate(() => localStorage.getItem('corro-shake-actions'))).toBe('disabled');
	await expect(page.locator('html')).not.toHaveAttribute('data-motion-requested');
	await flushAxeAudit(page);
});

test('on a phone the property dialogs have targets a finger hits, and give the focus back', async ({ browser }) => {
	const { page } = await startProperty(browser);
	await scriptDice(1, 2);
	await actionButton(page, 'rollDice').tap();
	await buyPendingProperty(page);
	const square = page.locator('#property-square-3');
	// Whatever has the focus, the square I bought says it is mine.
	await expect(square).toHaveAccessibleName(new RegExp(labels.you_own_property));

	const trade = page.locator('.player-card__btn[data-action="trade"]').first();
	await expect(trade).toHaveAccessibleName(`${labels.player_trade_action}: Berto`);
	await trade.tap();
	const builder = page.locator('.trade-builder');
	await expectTargets(builder.locator('.trade-prop-row label'), 44);
	await expectTargets(builder.locator('button:visible'), 44);
	await flushAxeAudit(page);
	await page.keyboard.press('Escape');
	await expect(builder).toBeHidden();

	const info = page.locator('.player-card__btn[data-action="info"]').first();
	await info.tap();
	const details = page.locator('.player-detail-dialog');
	await expectTargets(details.getByRole('button'), 44);
	await flushAxeAudit(page);
	await details.getByRole('button', { name: labels.player_detail_close }).tap();
	await expect(info).toBeFocused();

	await page.locator('#more-game-actions').tap();
	await page.getByRole('menuitem', { name: labels.actions.manage_properties }).tap();
	const manage = page.locator('.manage-dialog');
	await expectTargets(manage.getByRole('button'), 44);
	const owned = packageI18n('galactic-empire', 'es').squares['3'];
	await expect(manage.locator('.manage-item__btn').first()).toHaveAccessibleName(new RegExp(`: ${owned}$`));
	await expect(manage.locator('.manage-item__name').first()).not.toHaveAttribute('aria-hidden');
	await flushAxeAudit(page);
	await manage.locator('.manage-item__btn', { hasText: 'Hipotecar' }).first().tap();
	await expect(manage.locator('[data-focus-id="unmortgage-3"]')).toHaveAccessibleName(new RegExp(`: ${owned}$`));
	await manage.locator('.manage-panel__close').tap();
	await expect(square).toHaveAccessibleName(new RegExp(labels.mortgaged_label));

	// What the keys answer, and their walks to a kind of square.
	const more = page.locator('#more-game-actions');
	await more.tap();
	for (const key of ['help_cmd_turn', 'help_cmd_my_status_property', 'help_cmd_release_passes', 'help_cmd_bank_buildings', 'help_cmd_next_occupied'] as const) {
		await expect(page.getByRole('menuitem', { name: labels[key], exact: true })).toBeVisible();
	}
	await expect(page.getByRole('menuitem', { name: labels.help_cmd_auction, exact: true })).toHaveCount(0);
	await flushAxeAudit(page);
	await page.getByRole('menuitem', { name: labels.help_cmd_my_status_property, exact: true }).tap();
	await expectAnnouncement(page, /\d créditos/);
	await more.tap();
	await page.getByRole('menuitem', { name: labels.help_cmd_next_unowned, exact: true }).tap();
	await expect(page.locator('#property-square-5')).toBeFocused();
	await more.tap();
	await page.getByRole('menuitem', { name: labels.help_cmd_next_owned, exact: true }).tap();
	await expect(square).toBeFocused();
	await more.focus();

	// The board itself is nothing to stand on: the focus goes on to my square.
	await page.locator('#board').evaluate(el => el.focus());
	await expect(square).toBeFocused();
	await flushAxeAudit(page);
});
