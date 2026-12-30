// menuButton.ts — a button of the page header that opens a menu: the help and the settings at a
// table, and the settings in the lobby.

import { popupMenu, type PopupMenuItem } from './popupMenu.js';

const icon = (shapes: string): string =>
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
	+ `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes}</svg>`;

export const HELP_ICON = icon('<circle cx="12" cy="12" r="10"/>'
	+ '<path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4"/><line x1="12" y1="17" x2="12" y2="17"/>');

export const SETTINGS_ICON = icon('<path d="M3 6h9M18 6h3M3 12h3M12 12h9M3 18h11M20 18h1"/>'
	+ '<circle cx="15" cy="6" r="2.5"/><circle cx="9" cy="12" r="2.5"/><circle cx="17" cy="18" r="2.5"/>');

export interface MenuButton {
	id: string;
	label: string;
	icon: string;
	/** Asked each time the menu opens, so it offers what is true then. */
	items: (opener: HTMLElement) => PopupMenuItem[];
}

/** Enter, Space, a click or the down arrow opens it; the same press again closes it. */
export function createMenuButton(menu: MenuButton): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.id = menu.id;
	button.className = 'icon-btn';
	button.innerHTML = menu.icon;
	button.title = menu.label;
	button.setAttribute('aria-label', menu.label);
	button.setAttribute('aria-haspopup', 'menu');
	button.setAttribute('aria-expanded', 'false');
	button.addEventListener('click', () => {
		if (popupMenu.isOpenFor(button)) {
			popupMenu.close();
			return;
		}
		popupMenu.open({
			ariaLabel: menu.label,
			anchor: button,
			items: menu.items(button),
			onClose: () => button.focus(),
		});
	});
	button.addEventListener('keydown', event => {
		if (event.key !== 'ArrowDown' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
		event.preventDefault();
		event.stopPropagation(); // the board has its own use for it
		button.click();
	});
	return button;
}
