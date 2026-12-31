// settingsMenu.ts — the settings menu, the same at every table and in the lobby. Each page brings its
// own voice, its own way to silence the sounds, and the accessibility settings that belong there.

import { tSync } from './i18nBinder.js';
import { SETTINGS_ICON, type MenuButton } from './menuButton.js';
import type { PopupMenuItem } from './popupMenu.js';
import { soundEvents } from './soundEvents.js';
import { currentTheme, switchTheme } from './themeToggle.js';

export interface SettingsMenuOptions {
	/** Says what a change left on, through the page's own live region. */
	announce: (text: string) => void;
	/** Turns the sound effects on or off, and says so. */
	toggleSound: () => void;
	/** The key that does it without the menu, where there is one. */
	soundShortcut?: string;
	/** The shake of a match, on a device that can be shaken. */
	motion?: (opener: HTMLElement) => PopupMenuItem[];
	accessibility: (opener: HTMLElement) => PopupMenuItem[];
}

export function settingsMenu(options: SettingsMenuOptions): MenuButton {
	return {
		id: 'settings-button',
		label: tSync('game.settings_menu'),
		icon: SETTINGS_ICON,
		items: opener => [
			{
				label: tSync('game.settings_sound'), shortcut: options.soundShortcut, checkRole: 'menuitemcheckbox',
				checked: !soundEvents.isMuted(), onSelect: options.toggleSound,
			},
			{
				label: tSync('game.settings_dark'), checkRole: 'menuitemcheckbox', checked: currentTheme() === 'dark',
				onSelect: () => options.announce(tSync(switchTheme() === 'dark' ? 'game.theme_now_dark' : 'game.theme_now_light')),
			},
			...(options.motion?.(opener) ?? []),
			...options.accessibility(opener),
		],
	};
}
