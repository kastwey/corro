// soundUnlockButton.ts — the button that lets a phone play the sounds.
//
// A phone's browser keeps the page silent until it is touched, and nobody would look for that in a
// menu. So the button is in the header for as long as it lasts, and only then: whether to have
// sounds at all is a setting like any other, in the settings menu.

import { tSync } from './i18nBinder.js';

const ICON =
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
	'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
	'<path d="M11 5 6 9H2v6h4l5 4z"/>' +
	'<path d="M22 9l-6 6M16 9l6 6"/>' +
	'</svg>';

/** The first part of a touch already unlocks the audio, so the button waits for the click that ends
 *  it. Nothing in the bar moves under the finger either. */
const LINGER_MS = 400;

/** Mounts the button, hidden. The function returned shows or hides it. */
export function initSoundUnlock(mount: HTMLElement, onUnlock: () => void): (needed: boolean) => void {
	const button = document.createElement('button');
	button.type = 'button';
	button.id = 'sound-unlock';
	button.className = 'icon-btn sound-unlock';
	button.hidden = true;
	const label = tSync('game.sound_toggle_unlock');
	button.setAttribute('aria-label', label);
	button.title = label;
	button.innerHTML = ICON;
	button.addEventListener('click', onUnlock);
	mount.appendChild(button);
	let leaving: ReturnType<typeof setTimeout> | undefined;
	return needed => {
		clearTimeout(leaving);
		if (needed) button.hidden = false;
		else leaving = setTimeout(() => { button.hidden = true; }, LINGER_MS);
	};
}
