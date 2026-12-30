import { test, expect, type Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { captureScreenshot } from '../helpers/screenshot';
import { expectBesideOpener } from '../helpers/touch';
import {
	appI18n, createGame, expectAnnouncement, expectSpoken, gotoLobbyHome, joinGame, newPlayerPage, openHeaderMenu, resetDice, startGame,
} from '../helpers/game';

/** The bar at the top of every table: the chat, the help and the settings behind one Tab stop. The
 *  lobby has the same settings menu, on its own. */

const es = appI18n('es');
const PHONE = { width: 360, height: 740 };

const bar = (page: Page) => page.getByRole('toolbar', { name: es.game.panels.header });
const items = (page: Page) => page.locator('.popup-menu__item');

test.beforeEach(async () => {
	await resetDice();
});

test('one Tab stop, reached from the board, with the help and the settings in two menus', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });

	// Between matches there is no board to go to, and the table shows its own rules.
	await ana.locator('#table-heading').focus();
	await ana.keyboard.press('Control+F6');
	await expect(ana.locator('#chat-toggle')).toBeFocused();
	await openHeaderMenu(ana, 'help');
	await expect(items(ana)).toHaveCount(3);
	await expect(ana.getByRole('menuitem', { name: es.game.help_menu_rules })).toHaveCount(0);
	await flushAxeAudit(ana);
	await ana.keyboard.press('Control+F1'); // the key of the second item, with the menu open
	const shortcuts = ana.getByRole('dialog', { name: es.game.help_title });
	await expect(shortcuts, 'the keys of chess are still to come').toContainText(es.game.help_before_match);
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(ana.locator('#help-button')).toBeFocused();

	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	const chat = ana.locator('#chat-toggle');
	const help = ana.locator('#help-button');
	const settings = ana.locator('#settings-button');
	await ana.locator('#board').focus();
	await ana.keyboard.press('Control+Shift+F6');
	await expect(help, 'where it was left').toBeFocused();
	await expectSpoken(ana, es.game.panels.header);
	await expect(bar(ana).locator('button[tabindex="0"]')).toHaveCount(1);
	await ana.keyboard.press('Home');
	await expect(chat).toBeFocused();
	await ana.keyboard.press('ArrowLeft');
	await expect(settings).toBeFocused();
	await ana.keyboard.press('Tab');
	expect(await ana.evaluate(() => !!document.activeElement?.closest('#app-toolbar')), 'one Tab leaves the bar').toBe(false);
	await ana.keyboard.press('Shift+Tab');
	await expect(settings).toBeFocused();
	await ana.keyboard.press('t');
	await expectAnnouncement(ana, /turno/i);

	// Help: whatever is opened comes back to the button.
	await ana.keyboard.press('ArrowLeft');
	await expect(help).toBeFocused();
	await expect(help).toHaveAccessibleName(es.game.help_menu);
	await ana.keyboard.press('ArrowDown');
	await expect(items(ana)).toHaveCount(4);
	for (const [index, name, keys] of [
		[0, es.game.help_board_open, 'F1'],
		[1, es.game.help_title, 'Control+F1'],
		[2, es.game.help_menu_keyboard, 'Alt+F1'],
		[3, es.game.help_menu_rules, 'Control+Shift+F1'],
	] as const) {
		await expect(items(ana).nth(index)).toHaveAccessibleName(name);
		await expect(items(ana).nth(index)).toHaveAttribute('aria-keyshortcuts', keys);
	}
	await expect(items(ana).first()).toBeFocused();
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'header-help-first-theme.png');
	await ana.keyboard.press('ArrowDown');
	await ana.keyboard.press('Enter');
	await expect(shortcuts).toContainText(es.game.help_cmd_chess_move_list);
	await expect(shortcuts).not.toContainText(es.game.help_before_match);
	await ana.keyboard.press('Escape');
	await expect(help).toBeFocused();
	await ana.keyboard.press('F1');
	await expect(ana.getByRole('dialog', { name: es.game.help_board_title })).toBeVisible();
	await ana.keyboard.press('Escape');
	await expect(help).toBeFocused();
	await ana.keyboard.press('Enter');
	await ana.keyboard.press('ArrowDown');
	await ana.keyboard.press('ArrowDown');
	await ana.keyboard.press('Enter');
	await expect(ana.locator('#keyboard-help')).toBeFocused();
	await ana.keyboard.press('Escape');
	await expect(help).toBeFocused();

	// Settings: each says its state, and what it became.
	await ana.keyboard.press('ArrowRight');
	await ana.keyboard.press('Enter');
	const sound = ana.getByRole('menuitemcheckbox', { name: es.game.settings_sound });
	await expect(sound).toBeFocused();
	await expect(sound).toBeChecked();
	await ana.keyboard.press('Enter');
	await expectSpoken(ana, es.game.sound_muted);
	await expect(settings).toBeFocused();
	await ana.keyboard.press('Enter');
	await expect(sound).not.toBeChecked();
	await ana.keyboard.press('ArrowDown');
	const dark = ana.getByRole('menuitemcheckbox', { name: es.game.settings_dark });
	await expect(dark).toBeFocused();
	await expect(dark).not.toBeChecked();
	await ana.keyboard.press('Enter');
	await expect(ana.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expectSpoken(ana, es.game.theme_now_dark);
	await flushAxeAudit(ana);
	await ana.keyboard.press('Enter');
	await expect(dark).toBeChecked();
	await expect(ana.getByRole('menuitem', { name: es.accessibility.chessTitle })).toBeVisible();
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'header-settings-second-theme.png');
	await ana.keyboard.press('Escape');
	await openHeaderMenu(ana, 'help');
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'header-help-second-theme.png');
	await ana.keyboard.press('Escape');
	await flushAxeAudit(berto);
});

test('on a phone everything is easy to tap, and the sound asks to be turned on until it can play', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });
	const code = await ana.locator('#table-code').textContent();
	expect(code).toBeTruthy();
	await ana.reload(); // a page nobody has touched yet
	const unlock = ana.locator('#sound-unlock');
	await expect(unlock).toBeVisible();
	await expect(unlock).toHaveAccessibleName(es.game.sound_toggle_unlock);
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'header-phone.png');
	const easyToTap = async (locator: ReturnType<Page['locator']>) => {
		for (const each of await locator.all()) {
			const size = async () => { const box = (await each.boundingBox())!; return Math.min(box.width, box.height); };
			await expect.poll(size, 'once it has finished opening').toBeGreaterThanOrEqual(44);
			const box = (await each.boundingBox())!;
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
		}
	};
	await easyToTap(bar(ana).locator('button:visible'));
	await unlock.tap();
	await expectSpoken(ana, es.game.sound_unmuted);
	await expect(unlock).toBeHidden();
	await expect(ana.locator('#settings-button'), 'the focus stays in the bar').toBeFocused();

	await ana.locator('#help-button').tap();
	await expect(items(ana), 'no keys to explain').toHaveCount(2);
	await easyToTap(items(ana));
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'header-phone-help.png');
	await ana.locator('#help-button').tap();
	await expect(items(ana), 'the button that opened it closes it').toHaveCount(0);
	await ana.locator('#settings-button').tap();
	await expect(ana.getByRole('menuitemcheckbox', { name: es.game.settings_sound })).toBeChecked();
	await easyToTap(items(ana));
	// A flick follows the order of the page: from the button to its menu, not to the footer.
	await expectBesideOpener(ana.locator('.popup-menu'), ana.locator('#settings-button'));
	await expect(bar(ana).locator('#settings-button')).toHaveAttribute('tabindex', '0');
	await captureScreenshot(ana, testInfo, 'header-phone-settings.png');
	expect(await ana.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
	await flushAxeAudit(ana);
});

test('the lobby has the same settings menu, and what it changes reaches the table', async ({ browser }, testInfo) => {
	const ana = await newPlayerPage(browser);
	await gotoLobbyHome(ana);
	const opener = ana.locator('#settings-button');
	const sound = ana.getByRole('menuitemcheckbox', { name: es.game.settings_sound });
	const dark = ana.getByRole('menuitemcheckbox', { name: es.game.settings_dark });
	await expect(opener).toHaveAccessibleName(es.game.settings_menu);

	await opener.focus();
	await ana.keyboard.press('ArrowDown');
	await expect(sound).toBeFocused();
	await expect(sound).toBeChecked();
	await expect(items(ana)).toHaveText([es.game.settings_sound, es.game.settings_dark, es.accessibility.title]);
	// Over the page and beside its button, wherever the page is scrolled.
	const [menu, button] = await Promise.all([ana.locator('.popup-menu').boundingBox(), opener.boundingBox()]);
	expect(Math.abs(menu!.y - (button!.y + button!.height))).toBeLessThan(12);
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'lobby-settings-light.png');
	await ana.keyboard.press('Enter');
	await expect(ana.locator('#lobby-live')).toHaveText(es.game.sound_muted);
	await expect(opener).toBeFocused();

	await ana.keyboard.press('Enter');
	await expect(sound).not.toBeChecked();
	await ana.keyboard.press('ArrowDown');
	await ana.keyboard.press('Enter');
	await expect(ana.locator('#lobby-live')).toHaveText(es.game.theme_now_dark);
	await ana.keyboard.press('Enter');
	await expect(dark).toBeChecked();
	await flushAxeAudit(ana);
	await captureScreenshot(ana, testInfo, 'lobby-settings-dark.png');
	await ana.keyboard.press('Escape');
	await expect(opener).toBeFocused();

	await createGame(ana, 'Ana', 'classic-chess', { side: 'white' });
	await openHeaderMenu(ana, 'settings');
	await expect(sound).not.toBeChecked();
	await expect(dark).toBeChecked();
	await flushAxeAudit(ana);
});
