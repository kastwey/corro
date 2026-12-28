// headerToolbar.ts — the bar in the page header, the same at every table: the chat and the voice
// chat, a menu of help and a menu of settings. One Tab stop with arrows inside, like any toolbar.
//
// The chat and the voice chat own their buttons, which say things only they know (unread messages,
// a live microphone) and come and go on their own. So this bar moves between whatever buttons it
// holds, instead of drawing them from a list the way rovingToolbar.ts does.

import { popupMenu, type PopupMenuItem } from './popupMenu.js';

const icon = (shapes: string): string =>
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
	+ `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes}</svg>`;

export const HELP_ICON = icon('<circle cx="12" cy="12" r="10"/>'
	+ '<path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4"/><line x1="12" y1="17" x2="12" y2="17"/>');

export const SETTINGS_ICON = icon('<path d="M3 6h9M18 6h3M3 12h3M12 12h9M3 18h11M20 18h1"/>'
	+ '<circle cx="15" cy="6" r="2.5"/><circle cx="9" cy="12" r="2.5"/><circle cx="17" cy="18" r="2.5"/>');

export interface HeaderMenu {
	id: string;
	label: string;
	icon: string;
	/** Asked each time the menu opens, so it offers what is true then. */
	items: (opener: HTMLElement) => PopupMenuItem[];
}

export interface HeaderToolbar {
	/** Move the keyboard into the bar. */
	focus(): boolean;
}

export function initHeaderToolbar(bar: HTMLElement, menus: readonly HeaderMenu[]): HeaderToolbar {
	let current: HTMLButtonElement | undefined;
	/** The current button took the focus with it when it went away. */
	let focusLost = false;

	const all = (): HTMLButtonElement[] => Array.from(bar.querySelectorAll('button'));
	const shown = (): HTMLButtonElement[] => all().filter(button => !button.closest('[hidden]'));

	function makeCurrent(button: HTMLButtonElement | undefined): void {
		current = button;
		for (const each of all()) {
			const tabIndex = each === button ? 0 : -1;
			if (each.tabIndex !== tabIndex) each.tabIndex = tabIndex;
		}
	}

	/** A button came or went: one of those shown is the Tab stop, near the one that left. */
	function refresh(): void {
		const buttons = shown();
		const before = current;
		if (before && buttons.includes(before)) {
			makeCurrent(before);
			return;
		}
		const later = all().slice(before ? all().indexOf(before) + 1 : 0);
		makeCurrent(later.find(button => buttons.includes(button)) ?? buttons[buttons.length - 1]);
		if (focusLost || (before && document.activeElement === before)) current?.focus();
		focusLost = false;
	}

	for (const menu of menus) {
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
		bar.append(button);
	}

	bar.addEventListener('focusin', event => {
		const button = (event.target as HTMLElement).closest('button');
		if (button) makeCurrent(button);
	});

	bar.addEventListener('focusout', event => {
		// Some browsers take the focus off a button as soon as it is hidden, before we are told.
		focusLost = !!(event.target as HTMLElement).closest('[hidden]');
	});

	bar.addEventListener('keydown', event => {
		if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
		const buttons = shown();
		const index = buttons.indexOf(event.target as HTMLButtonElement);
		if (index < 0) return;
		switch (event.key) {
			case 'ArrowRight': buttons[(index + 1) % buttons.length].focus(); break;
			case 'ArrowLeft': buttons[(index - 1 + buttons.length) % buttons.length].focus(); break;
			case 'Home': buttons[0].focus(); break;
			case 'End': buttons[buttons.length - 1].focus(); break;
			case 'ArrowDown':
				if (buttons[index].getAttribute('aria-haspopup') !== 'menu') return;
				buttons[index].click();
				break;
			default: return;
		}
		event.preventDefault();
		event.stopPropagation(); // the board has its own use for these
	});

	new MutationObserver(refresh).observe(bar, {
		subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'],
	});
	refresh();

	return {
		focus() {
			current?.focus();
			return !!current;
		},
	};
}
