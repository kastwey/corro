// shakeSetting.ts — the shake in the settings menu, the same at every table and in the lobby.

import { prefersTouchInteraction } from './browserCapabilities.js';
import { tSync } from './i18nBinder.js';
import { popupMenu, type PopupMenuItem } from './popupMenu.js';
import type { ShakeRoll } from './shakeRoll.js';

export function motionUnavailable(): boolean {
	return !window.isSecureContext || typeof window.DeviceMotionEvent === 'undefined';
}

/** The permission may be answered with the menu already open. */
export function refreshShakeSetting(): void {
	const settings = document.getElementById('settings-button');
	if (settings) popupMenu.refreshChecks(settings);
}

/** One setting for every game. Only a device held in the hand can be shaken. */
export function shakeSettingItems(shake: ShakeRoll, announce: (text: string) => void): PopupMenuItem[] {
	if (!prefersTouchInteraction(document)) return [];
	const unavailable = motionUnavailable();
	return [{
		label: tSync('game.actions.shake_default_action'), get checked() { return shake.enabled; }, checkRole: 'menuitemcheckbox',
		disabled: unavailable, reason: unavailable ? tSync('game.actions.shake_unavailable') : undefined,
		onSelect: () => {
			void shake.toggle().then(result => {
				refreshShakeSetting();
				if (result) announce(tSync({
					enabled: 'game.actions.shake_enabled', disabled: 'game.actions.shake_disabled', denied: 'game.actions.shake_denied',
				}[result]));
			});
		},
	}];
}
