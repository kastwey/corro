// headerToolbar.ts — the bar in the page header, the same at every table: the chat and the voice
// chat, a menu of help and a menu of settings. One Tab stop with arrows inside, like any toolbar.
//
// The chat and the voice chat own their buttons, which say things only they know (unread messages,
// a live microphone) and come and go on their own. So this bar moves between whatever buttons it
// holds, instead of drawing them from a list the way rovingToolbar.ts does.

import { createMenuButton, type MenuButton } from './menuButton.js';

export interface HeaderToolbar {
	/** Move the keyboard into the bar. */
	focus(): boolean;
}

export function initHeaderToolbar(bar: HTMLElement, menus: readonly MenuButton[]): HeaderToolbar {
	let current: HTMLButtonElement | undefined;
	/** The current button took the focus with it when it went away. */
	let focusLost = false;

	/** The buttons of the bar, without those of the menu one of them has open. */
	const all = (): HTMLButtonElement[] => Array.from(bar.querySelectorAll('button')).filter(button => !button.closest('[role="menu"]'));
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

	bar.append(...menus.map(createMenuButton));

	bar.addEventListener('focusin', event => {
		const button = (event.target as HTMLElement).closest('button');
		if (button && all().includes(button)) makeCurrent(button);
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
