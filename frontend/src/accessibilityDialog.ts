// accessibilityDialog.ts — the button and dialog for how the game is read. The same pair stands in
// the lobby and in the game's header, and what it saves applies at once in both.

import type { SquareReading } from './account.js';
import { accessibility } from './accessibilitySettings.js';
import { dialogManager } from './dialogManager.js';
import { tSync } from './i18nBinder.js';

const ICON =
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
	+ 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
	+ '<circle cx="12" cy="4.5" r="1.8"/>'
	+ '<path d="M4.5 9 12 10.5 19.5 9M12 10.5V15M12 15l-3.5 6M12 15l3.5 6"/>'
	+ '</svg>';

export interface AccessibilityButtonOptions {
	/** Says the outcome once the dialog is closed, through the page's own live region. */
	announce: (text: string) => void;
	fetchImpl?: typeof fetch;
}

export function initAccessibilityButton(mount: HTMLElement, options: AccessibilityButtonOptions): void {
	const button = document.createElement('button');
	button.type = 'button';
	button.id = 'accessibility-settings-btn';
	button.className = 'icon-btn';
	button.innerHTML = ICON;
	const label = tSync('accessibility.title');
	button.setAttribute('aria-label', label);
	button.title = label;
	button.addEventListener('click', () => openDialog(button, options));
	mount.appendChild(button);
}

function openDialog(opener: HTMLElement, options: AccessibilityButtonOptions): void {
	const group = document.createElement('fieldset');
	group.className = 'settings-choice';
	const legend = document.createElement('legend');
	legend.textContent = tSync('accessibility.squareReading');

	const chosen = accessibility.settings.squareReading;
	const option = (value: SquareReading, text: string): HTMLInputElement => {
		const label = document.createElement('label');
		label.className = 'settings-choice__option';
		const input = document.createElement('input');
		input.type = 'radio';
		input.name = 'square-reading';
		input.value = value;
		input.checked = value === chosen;
		label.append(input, text);
		group.append(label);
		return input;
	};

	group.append(legend);
	const content = option('Content', tSync('accessibility.squareReadingContent'));
	const hint = document.createElement('p');
	hint.id = 'square-reading-content-hint';
	hint.className = 'settings-choice__hint';
	hint.textContent = tSync('accessibility.squareReadingContentHint');
	content.setAttribute('aria-describedby', hint.id);
	group.append(hint);
	const square = option('Square', tSync('accessibility.squareReadingSquare'));

	const save = async () => {
		dialogManager.close();
		const outcome = await accessibility.save(
			options.fetchImpl ?? fetch, { squareReading: square.checked ? 'Square' : 'Content' });
		options.announce(outcome === 'account' ? tSync('accessibility.savedAccount')
			: outcome === 'browser' ? tSync('accessibility.savedBrowser')
			: tSync('accessibility.saveFailed'));
	};
	group.addEventListener('keydown', event => {
		if (event.key !== 'Enter') return;
		event.preventDefault();
		void save();
	});

	dialogManager.show({
		title: tSync('accessibility.title'),
		contentElement: group,
		describeContent: false,
		plainButtons: true,
		initialFocus: square.checked ? square : content,
		returnFocusTo: opener,
		buttons: [
			{ label: tSync('common.cancel'), variant: 'secondary', action: () => dialogManager.close() },
			{ label: tSync('accessibility.save'), variant: 'primary', action: save },
		],
	});
}
