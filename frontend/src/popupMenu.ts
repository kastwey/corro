// popupMenu.ts — A reusable accessible popup menu implementing the WAI-ARIA menu pattern
// (https://www.w3.org/WAI/ARIA/apg/patterns/menu/), like a desktop context menu:
//
//   • The container is role="menu" with an aria-label; each option is role="menuitem".
//   • Exactly one item is in the Tab order at a time (roving tabindex). Focus moves with the
//     ARROW keys (Up/Down, wrapping), Home/End jump to the first/last item, and a typed
//     character jumps to the next item starting with it (typeahead).
//   • Enter/Space activate the focused item; Escape or Tab close the menu and return focus
//     to the opener; a click outside also closes it.
//   • An item may open a submenu in place with Right/Enter/Space; Left/Escape returns to
//     the parent. Mutually exclusive options use menuitemradio + aria-checked.
//   • Unaffordable options stay focusable but are marked aria-disabled with an
//     aria-describedby hint; activating one voices the reason instead of acting, per the
//     project's accessibility rules (never use the `disabled` attribute).
//
// The keyboard decision and typeahead lookup are extracted as pure functions so they can be
// unit-tested without a DOM.

import { prefersTouchInteraction } from './browserCapabilities.js';
import { tSync } from './i18nBinder.js';
import { humanizeKey } from './keyLabels.js';
import { matchesShortcut } from './shortcuts.js';

export interface PopupMenuItem {
	label: string;
	/** A stable identity, which also puts the item in the anchor's actions rotor. */
	actionKey?: string;
	/** When true the item is shown aria-disabled and activating it voices `reason`. */
	disabled?: boolean;
	/** Spoken when a disabled item is activated (why it is unavailable). */
	reason?: string;
	/** The keys that do the same from anywhere, as in keymap.json ("ctrl+f1"). */
	shortcut?: string;
	/** Runs when an enabled leaf item is activated (the menu closes first). */
	onSelect?: () => void;
	/** Radio/check state for mutually exclusive or toggle menu options. */
	checked?: boolean;
	/** Checkable role. Defaults to menuitemradio when `checked` is present. */
	checkRole?: 'menuitemradio' | 'menuitemcheckbox';
	/** Child menu opened with Enter/Space/click/Right. It replaces the root in place, just
	 *  like Corro's existing list context-menu submenus; Left/Escape returns to the parent. */
	submenu?: {
		ariaLabel?: string;
		items: PopupMenuItem[];
	};
}

export interface PopupMenuOptions {
	/** Accessible name for the menu (role="menu" aria-label). */
	ariaLabel: string;
	items: PopupMenuItem[];
	/** Element the menu is anchored to: positions the popup and normally gets aria-expanded. */
	anchor?: HTMLElement | null;
	/** False for a secondary context menu whose anchor is not a disclosure. */
	reflectAnchorExpansion?: boolean;
	linkedActions?: LinkedMenuActions;
	/** Called after the menu closes, to restore focus to the opener. */
	onClose?: () => void;
	/** Called ONLY when the menu closes without a selection (Escape, Tab, outside click) —
	 *  e.g. to voice that a pending multi-step play was cancelled. Runs after onClose. */
	onCancel?: () => void;
	/** Voices the disabled-reason and the optional open announcement. */
	announce?: (text: string) => void;
	/** Spoken once when the menu opens (e.g. the square name). */
	openAnnouncement?: string;
	/** On a touch screen, end with "Close menu", which leaves as Escape does: onCancel runs. A menu
	 *  that brings its own closing entry leaves this out. */
	closeEntry?: boolean;
	/** The game waits for this answer. A touch outside or the start of a scroll leaves the menu open,
	 *  and another menu taking its place cancels nothing. Escape and "Close menu" still leave it: the
	 *  owner must offer a way to open it again, and never answer from onCancel. */
	mustAnswer?: boolean;
}

/** A question about something in the page, answered by choosing from a menu beside it. */
export interface MenuQuestion {
	question: string;
	choices: PopupMenuItem[];
	/** What the question is about: the row of a card, not whatever has the focus. Safari does not
	 *  focus a button that is tapped. */
	about: HTMLElement | null;
	announce: (text: string) => void;
	onClose: () => void;
	onCancel: () => void;
	mustAnswer?: boolean;
}

/** An entry of the menu itself, not of whoever opened it. */
interface MenuEntry extends PopupMenuItem {
	leave?: () => void;
}

/**
 * Put these buttons in the actions rotor of `owner`. WebKit forgets the link when either end leaves
 * the page, even if it comes back at once, and the same attribute does not link them again: after a
 * move it has to be written anew (`moved`).
 */
export function linkActions(owner: HTMLElement, buttons: readonly HTMLElement[], moved = false): void {
	const references = buttons.map(button => button.id).join(' ');
	if (!moved && references === (owner.getAttribute('aria-actions') ?? '')) return;
	owner.removeAttribute('aria-actions');
	if (references) owner.setAttribute('aria-actions', references);
}

/** Keep the actual menu buttons addressable while the popup is closed, as required by
 * the experimental aria-actions mapping. The closed buttons are not Tab or browse stops. */
export class LinkedMenuActions {
	private readonly host: HTMLElement;
	private readonly buttons = new Map<string, HTMLButtonElement>();
	/** Since they were linked, the buttons have been in the open menu and back. */
	private moved = false;

	constructor(private readonly anchor: HTMLElement, private readonly activate: (key: string) => void) {
		this.host = anchor.ownerDocument.createElement('div');
		(anchor.closest('main') ?? anchor.parentElement)?.append(this.host);
	}

	sync(items: readonly PopupMenuItem[]): void {
		const keys = new Set<string>();
		for (const { actionKey: key, label } of items) {
			if (!key) continue;
			keys.add(key);
			let button = this.buttons.get(key);
			if (!button) {
				button = this.anchor.ownerDocument.createElement('button');
				button.type = 'button';
				button.id = `${this.anchor.id}-action-${key}`;
				button.addEventListener('click', () => {
					if (!popupMenu.selectLinked(button!)) this.activate(key);
				});
				this.buttons.set(key, button);
				this.park(button);
			}
			if (button.textContent !== label) button.textContent = label;
		}
		for (const [key, button] of this.buttons) {
			if (!keys.has(key)) { button.remove(); this.buttons.delete(key); }
		}
		linkActions(this.anchor, [...keys].map(key => this.buttons.get(key)!), this.moved);
		this.moved = false;
	}

	get(key: string | undefined): HTMLButtonElement | undefined {
		return key ? this.buttons.get(key) : undefined;
	}

	park(button: HTMLButtonElement): void {
		button.className = 'sr-only popup-menu__rotor-target';
		button.tabIndex = -1;
		for (const attr of ['role', 'aria-describedby', 'aria-disabled', 'aria-checked', 'aria-haspopup', 'aria-keyshortcuts']) button.removeAttribute(attr);
		button.querySelector('.popup-menu__keys')?.remove();
		button.setAttribute('aria-hidden', 'true');
		this.host.append(button);
		this.moved = true;
	}

	dispose(): void {
		this.anchor.removeAttribute('aria-actions');
		this.host.remove();
	}
}

/** What a key press maps to inside an open menu. */
export type MenuKeyResult = number | 'activate' | 'close' | null;

/**
 * Pure keyboard mapping for the ARIA menu pattern. Returns the index to move focus to, the
 * intent ('activate' / 'close'), or null when the key is not handled. Navigation wraps.
 */
export function nextMenuIndex(key: string, current: number, count: number): MenuKeyResult {
	if (count <= 0) return key === 'Escape' || key === 'Tab' ? 'close' : null;
	switch (key) {
		case 'ArrowDown': return (current + 1) % count;
		case 'ArrowUp': return (current - 1 + count) % count;
		case 'Home': return 0;
		case 'End': return count - 1;
		case 'Enter':
		case ' ':
		case 'Spacebar': // legacy key name
			return 'activate';
		case 'Escape':
		case 'Tab':
			return 'close';
		default:
			return null;
	}
}

/** A typeahead hit: where to move, and whether it was the ONLY item starting with the key. */
export interface TypeaheadMatch {
	index: number;
	/** True when exactly one item starts with the typed character (→ auto-activate + close). */
	unique: boolean;
}

/**
 * Typeahead with single-match detection. Finds every item whose label starts with `char`
 * (case-insensitive); returns the next one circularly after `fromIndex` to move focus to,
 * plus whether it was the SOLE match. A sole match lets the caller activate it outright (like
 * pressing Enter) so a quick keystroke selects an unambiguous option without a second press.
 * Returns null when nothing matches or `char` is not a single printable key.
 */
export function typeaheadMatch(labels: readonly string[], char: string, fromIndex: number): TypeaheadMatch | null {
	if (char?.length !== 1 || char === ' ') return null;
	const needle = char.toLowerCase();
	const count = labels.length;
	const matches: number[] = [];
	for (let i = 0; i < count; i++) {
		if ((labels[i] ?? '').trim().toLowerCase().startsWith(needle)) matches.push(i);
	}
	if (matches.length === 0) return null;
	// The item to focus is the first match circularly after the current position.
	let next = matches[0];
	for (let step = 1; step <= count; step++) {
		const i = (fromIndex + step) % count;
		if (matches.includes(i)) { next = i; break; }
	}
	return { index: next, unique: matches.length === 1 };
}

/** "ctrl+shift+f1" the way aria-keyshortcuts writes it: "Control+Shift+F1". */
function ariaKeys(spec: string): string {
	return spec.split('+').map(key => key === 'ctrl' ? 'Control' : key[0].toUpperCase() + key.slice(1)).join('+');
}

/** Whether this keystroke chooses the entry that says it. A bare Enter, Space or Escape is the menu's
 *  own there, whatever it does in the game. */
export function isEntryShortcut(spec: string | undefined, e: KeyboardEvent): boolean {
	return !!spec && !['enter', 'space', 'escape'].includes(spec) && matchesShortcut(spec, e);
}

/** Say on a menu entry the keys that do the same. Not on a phone, which has none. */
export function showShortcut(entry: HTMLElement, spec: string): void {
	if (prefersTouchInteraction(document)) return;
	entry.setAttribute('aria-keyshortcuts', ariaKeys(spec));
	const keys = document.createElement('span');
	keys.className = 'popup-menu__keys';
	keys.setAttribute('aria-hidden', 'true'); // the attribute says it
	keys.textContent = humanizeKey(spec);
	entry.append(keys);
}

/**
 * Put a menu in the page right after what opened it, or inside it when it is a row of a list, whose
 * parent takes nothing but rows. A menu is painted beside its opener, and the order of the page has
 * to say the same: a flick on a phone follows that order, and from a menu left at the end of the
 * page it went on to the footer. It is shown as a popover, over everything, so nothing its opener
 * is inside of can cut it or move it. Returns how to take it away.
 *
 * The game can repaint the opener away under an open menu. `onOpenerGone` is for a menu that means
 * nothing without it; the others are questions that still stand, and stay open in the same region.
 */
export function placeMenu(menu: HTMLElement, opener: HTMLElement | null, onOpenerGone?: () => void): () => void {
	const doc = menu.ownerDocument;
	const region = opener?.closest<HTMLElement>('dialog, main, [role="main"]')
		?? doc.querySelector<HTMLElement>('main, [role="main"]')
		?? doc.body;
	const show = () => {
		if (!opener?.isConnected || opener === doc.body) region.append(menu);
		else if (opener.matches('li, [role="listitem"]')) opener.append(menu);
		else opener.after(menu);
		menu.setAttribute('popover', 'manual');
		menu.showPopover?.();
	};
	show();

	let focused: HTMLElement | null = null;
	menu.addEventListener('focusin', event => { focused = event.target as HTMLElement; });
	const Observer = doc.defaultView?.MutationObserver;
	const watch = Observer && new Observer(() => {
		if (menu.isConnected) return;
		if (onOpenerGone && !opener?.isConnected) {
			onOpenerGone();
			return;
		}
		show();
		focused?.focus();
	});
	watch?.observe(doc.body, { childList: true, subtree: true });
	return () => {
		watch?.disconnect();
		menu.remove();
	};
}

class PopupMenu {
	private menu: HTMLElement | null = null;
	private release?: () => void;
	private buttons: HTMLButtonElement[] = [];
	private items: MenuEntry[] = [];
	private mustAnswer = false;
	private anchor: HTMLElement | null = null;
	private expansionAnchor: HTMLElement | null = null;
	private linkedActions?: LinkedMenuActions;
	private onClose?: () => void;
	private onCancel?: () => void;
	private announce?: (text: string) => void;
	/** True while close() runs because an item was ACTIVATED (a real selection, not a cancel). */
	private selecting = false;
	private activeIndex = 0;
	private menuAriaLabel = '';
	private readonly parentMenus: {
		items: MenuEntry[];
		ariaLabel: string;
		returnIndex: number;
	}[] = [];
	private readonly outsideHandler = (e: Event) => this.onOutsidePointer(e);

	open(opts: PopupMenuOptions): void {
		// Re-opening replaces any previous menu so the newest opener always wins.
		if (this.menu) this.close(!this.mustAnswer);
		if (opts.items.length === 0) return;

		this.items = opts.closeEntry ? this.withExits(opts.items) : opts.items;
		this.mustAnswer = !!opts.mustAnswer;
		this.menuAriaLabel = opts.ariaLabel;
		this.parentMenus.length = 0;
		this.anchor = opts.anchor ?? null;
		this.expansionAnchor = opts.reflectAnchorExpansion === false ? null : this.anchor;
		this.linkedActions = opts.linkedActions;
		this.onClose = opts.onClose;
		this.onCancel = opts.onCancel;
		this.announce = opts.announce;
		this.activeIndex = 0;

		const menu = document.createElement('div');
		menu.className = 'popup-menu';
		menu.setAttribute('role', 'menu');
		menu.setAttribute('aria-label', opts.ariaLabel);

		this.menu = menu;
		this.renderItems();

		menu.addEventListener('keydown', (e) => this.onKeydown(e));
		// The keyboard Applications / Shift+F10 key fires a follow-up `contextmenu` event;
		// swallow it so the browser's native menu never appears over ours.
		menu.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });

		this.release = placeMenu(menu, this.anchor);
		this.position(menu, this.anchor);

		this.expansionAnchor?.setAttribute('aria-expanded', 'true');
		// The opening pointer event (if any) has already passed document capture.
		document.addEventListener('pointerdown', this.outsideHandler, true);

		if (opts.openAnnouncement) this.announce?.(opts.openAnnouncement);
		this.focusItem(0);
	}

	/** Ask something with a menu. What it is about is not a disclosure: no expanded state on it. */
	ask({ question, choices, about, ...rest }: MenuQuestion): void {
		this.open({
			...rest, items: choices, ariaLabel: question, openAnnouncement: question,
			anchor: about, reflectAnchorExpansion: false, closeEntry: true,
		});
	}

	isOpen(): boolean {
		return this.menu !== null;
	}

	isOpenFor(anchor: HTMLElement): boolean {
		return this.anchor === anchor;
	}

	/** Refresh a live checkbox state without replacing the menu or moving keyboard focus. */
	refreshChecks(anchor: HTMLElement): void {
		if (!this.isOpenFor(anchor)) return;
		this.items.forEach((item, index) => {
			const checked = item.checked;
			if (checked !== undefined) this.buttons[index]?.setAttribute('aria-checked', String(checked));
		});
	}

	/** Say again which items can be chosen, after the game moved on under an open menu. */
	refreshAvailability(anchor: HTMLElement): void {
		if (!this.isOpenFor(anchor)) return;
		this.items.forEach((item, index) => {
			const button = this.buttons[index];
			if (button) this.showAvailability(button, item, index);
		});
	}

	selectLinked(button: HTMLButtonElement): boolean {
		const index = this.buttons.indexOf(button);
		if (index < 0) return false;
		this.activate(index);
		return true;
	}

	/** `dismissed` is false when the game takes the menu away: nobody cancelled anything then. */
	close(dismissed = true): void {
		if (!this.menu) return;
		document.removeEventListener('pointerdown', this.outsideHandler, true);
		this.release?.();
		this.parkLinkedButtons();
		this.menu = null;
		this.buttons = [];
		this.items = [];
		this.parentMenus.length = 0;
		this.expansionAnchor?.setAttribute('aria-expanded', 'false');
		this.expansionAnchor = null;
		this.anchor = null;
		this.linkedActions = undefined;
		const onClose = this.onClose;
		const onCancel = this.selecting || !dismissed ? undefined : this.onCancel;
		this.onClose = undefined;
		this.onCancel = undefined;
		this.announce = undefined;
		onClose?.();
		onCancel?.();
	}

	private buildItem(menu: HTMLElement, item: PopupMenuItem, idx: number): HTMLButtonElement {
		const linked = this.parentMenus.length === 0 ? this.linkedActions?.get(item.actionKey) : undefined;
		const btn = linked ?? document.createElement('button');
		btn.type = 'button';
		btn.className = 'popup-menu__item';
		btn.removeAttribute('aria-hidden');
		if (item.submenu) {
			btn.setAttribute('role', 'menuitem');
			btn.setAttribute('aria-haspopup', 'menu');
		} else if (item.checked !== undefined) {
			btn.setAttribute('role', item.checkRole ?? 'menuitemradio');
			btn.setAttribute('aria-checked', String(item.checked));
		} else {
			btn.setAttribute('role', 'menuitem');
		}
		btn.tabIndex = idx === 0 ? 0 : -1;
		btn.textContent = item.label;
		if (item.shortcut) showShortcut(btn, item.shortcut);
		if (!linked) btn.addEventListener('click', () => this.activate(idx));
		menu.appendChild(btn);

		this.showAvailability(btn, item, idx);
		return btn;
	}

	private showAvailability(btn: HTMLButtonElement, item: PopupMenuItem, idx: number): void {
		const hintId = `popup-menu-hint-${idx}`;
		const { disabled, reason } = item;
		const shown = btn.nextElementSibling?.id === hintId ? btn.nextElementSibling : null;
		if (btn.hasAttribute('aria-disabled') === !!disabled && (shown?.textContent ?? '') === (disabled && reason || '')) return;
		shown?.remove();
		btn.removeAttribute('aria-disabled');
		btn.removeAttribute('aria-describedby');
		if (!disabled) return;
		btn.setAttribute('aria-disabled', 'true');
		if (!reason) return;
		btn.setAttribute('aria-describedby', hintId);
		const hint = document.createElement('span');
		hint.id = hintId;
		hint.className = 'popup-menu__hint';
		hint.textContent = reason;
		btn.after(hint);
	}

	private parkLinkedButtons(): void {
		for (const button of this.buttons) {
			if (button.id) this.linkedActions?.park(button);
		}
	}

	private renderItems(): void {
		if (!this.menu) return;
		this.parkLinkedButtons();
		this.menu.replaceChildren();
		this.menu.setAttribute('aria-label', this.menuAriaLabel);
		this.buttons = this.items.map((item, idx) => this.buildItem(this.menu!, item, idx));
		this.activeIndex = 0;
	}

	private openSubmenu(idx: number): void {
		const item = this.items[idx];
		if (!item?.submenu || item.submenu.items.length === 0) return;
		this.parentMenus.push({
			items: this.items,
			ariaLabel: this.menuAriaLabel,
			returnIndex: idx,
		});
		this.items = this.withExits(item.submenu.items, true);
		this.menuAriaLabel = item.submenu.ariaLabel ?? item.label;
		this.renderItems();
		if (this.menu) this.position(this.menu, this.anchor);
		this.focusItem(0);
	}

	/** A finger has neither Escape nor the left arrow: the ways out are entries. */
	private withExits(items: PopupMenuItem[], back = false): MenuEntry[] {
		if (!prefersTouchInteraction(document)) return items;
		return [
			...items,
			...(back ? [{ label: tSync('game.actions.menu_back'), leave: () => { this.returnToParentMenu(); } }] : []),
			{ label: tSync('game.actions.close_menu'), leave: () => this.close() },
		];
	}

	private returnToParentMenu(): boolean {
		const parent = this.parentMenus.pop();
		if (!parent) return false;
		this.items = parent.items;
		this.menuAriaLabel = parent.ariaLabel;
		this.renderItems();
		if (this.menu) this.position(this.menu, this.anchor);
		this.focusItem(parent.returnIndex);
		return true;
	}

	private onKeydown(e: KeyboardEvent): void {
		// While the menu is open it owns the keyboard: stop every key from reaching the
		// board's global shortcut handler (keys.ts) so e.g. a letter doesn't both typeahead
		// here AND trigger a board command. (The page focus trap runs in the capture phase
		// and still sees Tab, so wrap-around is unaffected.)
		e.stopPropagation();

		// A screen reader can put the focus on an item without going through the arrows.
		const focused = this.buttons.indexOf(e.target as HTMLButtonElement);
		if (focused >= 0) this.activeIndex = focused;

		if (e.key === 'ArrowRight' && this.items[this.activeIndex]?.submenu) {
			e.preventDefault();
			this.openSubmenu(this.activeIndex);
			return;
		}
		if (e.key === 'ArrowLeft' && this.parentMenus.length > 0) {
			e.preventDefault();
			this.returnToParentMenu();
			return;
		}
		if (e.key === 'Escape' && this.parentMenus.length > 0) {
			e.preventDefault();
			this.returnToParentMenu();
			return;
		}

		// The key an item says is its own works here too, where the page does not hear it.
		const named = this.items.findIndex(item => isEntryShortcut(item.shortcut, e));
		if (named >= 0) {
			e.preventDefault();
			this.activate(named);
			return;
		}

		const count = this.buttons.length;
		const result = nextMenuIndex(e.key, this.activeIndex, count);

		if (result === null) {
			// Not a navigation/activation key: try typeahead (printable single character).
			const match = typeaheadMatch(this.items.map(i => i.label), e.key, this.activeIndex);
			if (match !== null) {
				e.preventDefault();
				// A sole match is unambiguous: activate it outright (and close), so a single
				// keystroke selects it. Several matches → just cycle focus to the next one.
				if (match.unique) {
					this.activate(match.index);
				} else {
					this.focusItem(match.index);
				}
			}
			return;
		}

		e.preventDefault();

		if (result === 'close') {
			this.close();
			return;
		}
		if (result === 'activate') {
			// A key held down since before the menu opened chooses nothing.
			if (!e.repeat) this.activate(this.activeIndex);
			return;
		}
		this.focusItem(result);
	}

	/** Activate item `idx`: enabled items run their handler (menu closes first); disabled ones voice the reason. */
	private activate(idx: number): void {
		const item = this.items[idx];
		if (!item) return;
		if (item.disabled) {
			this.focusItem(idx);
			if (item.reason) this.announce?.(item.reason);
			return;
		}
		if (item.submenu) {
			this.openSubmenu(idx);
			return;
		}
		if (item.leave) {
			item.leave();
			return;
		}
		if (!item.onSelect) return;
		const onSelect = item.onSelect;
		this.selecting = true;
		try {
			this.close();
		} finally {
			this.selecting = false;
		}
		onSelect();
	}

	private focusItem(idx: number): void {
		if (idx < 0 || idx >= this.buttons.length) return;
		this.activeIndex = idx;
		this.buttons.forEach((b, i) => { b.tabIndex = i === idx ? 0 : -1; });
		this.buttons[idx]?.focus();
	}

	private onOutsidePointer(e: Event): void {
		if (!this.menu) return;
		const target = e.target as Node | null;
		if (target && this.menu.contains(target)) return;
		if (this.mustAnswer) return;
		if (this.expansionAnchor?.contains(target)) return; // its click decides: open again, or close
		this.close();
	}

	/** Position the popup near its anchor, kept within the viewport. */
	private position(menu: HTMLElement, anchor: HTMLElement | null): void {
		const rect = anchor?.getBoundingClientRect();
		const top = rect ? rect.bottom : 8;
		const left = rect ? rect.left : 8;
		const maxLeft = Math.max(8, window.innerWidth - menu.offsetWidth - 8);
		const maxTop = Math.max(8, window.innerHeight - menu.offsetHeight - 8);
		menu.style.top = `${Math.min(Math.max(8, top), maxTop)}px`;
		menu.style.left = `${Math.min(Math.max(8, left), maxLeft)}px`;
	}
}

export const popupMenu = new PopupMenu();
