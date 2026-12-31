// boardSquares.ts — what the squares of the race, track and trivia boards share off the keyboard.
//
// With a keyboard those boards are one focus stop: a cursor walks the squares and the announcer
// says each one, so the squares themselves stay hidden from the screen reader. A phone has no
// cursor. There, every square is a button with its whole description as its name, exactly as on
// the property and chess boards: a swipe reads the board, a double tap or a long press opens the
// menu of that square.

import { installContextMenuTouch } from './contextMenuTouch.js';
import { popupMenu } from './popupMenu.js';

/** The element for one square: a named button on a touch screen, a silent cell elsewhere. */
export function createSquare(id: string, className: string, touch: boolean): HTMLElement {
	const cell = document.createElement(touch ? 'button' : 'div');
	cell.id = id;
	cell.className = className;
	if (touch) {
		(cell as HTMLButtonElement).type = 'button';
		cell.classList.add('board-cell--touch');
		cell.tabIndex = -1;
		cell.setAttribute('aria-describedby', 'square-touch-hint');
	} else {
		cell.setAttribute('aria-hidden', 'true'); // the announcer speaks; cells stay silent
	}
	return cell;
}

/** While a square is a choice it is a labelled button for everyone; `null` takes that back. */
export function offerSquare(cell: HTMLElement, label: string | null): void {
	if (cell.tagName === 'BUTTON') return; // a touch square is a button already, named by its board
	if (label === null) {
		cell.removeAttribute('role');
		cell.removeAttribute('aria-label');
		cell.setAttribute('aria-hidden', 'true');
	} else {
		cell.removeAttribute('aria-hidden');
		cell.setAttribute('role', 'button');
		cell.setAttribute('aria-label', label);
	}
}

/** Rename a touch square, leaving the accessibility tree alone when nothing changed. While a piece
 *  walks, the square with the focus keeps its name: VoiceOver may read a new one over the roll. */
export function nameSquare(cell: HTMLElement, name: string, walking = false): void {
	if (walking && cell === document.activeElement) return;
	if (cell.getAttribute('aria-label') !== name) cell.setAttribute('aria-label', name);
}

/** app.ts sizes the shared container inline for the property grid, and inline beats a stylesheet. */
export function clearPropertyGrid(element: HTMLElement): void {
	for (const property of ['display', 'grid-template-columns', 'grid-auto-rows']) element.style.removeProperty(property);
}

export interface SquareMenuDeps {
	/** CSS selector of a square of this board. */
	selector: string;
	touch: () => boolean;
	/** The square under the exploration cursor. */
	cursorCell: () => HTMLElement | null;
	/** Bring the cursor to a square without a word. */
	select: (cell: HTMLElement) => void;
	/** Take the choice this square offers right now. False when it offers none. */
	choose: (cell: HTMLElement) => boolean;
	openMenu: (cell: HTMLElement, opener: HTMLElement) => void;
}

/** A tap, a long press, a right click and the menu key, all on the same squares. */
export function installSquareMenus(element: HTMLElement, deps: SquareMenuDeps): void {
	const cellOf = (target: EventTarget | null) =>
		(target as HTMLElement | null)?.closest?.<HTMLElement>(deps.selector) ?? null;
	const open = (cell: HTMLElement, opener: HTMLElement) => {
		// The long press may already have opened it when the browser's own event arrives.
		if (popupMenu.isOpenFor(cell)) return;
		deps.select(cell);
		deps.openMenu(cell, opener);
	};
	// Before the click: the one that ends a long press must not also choose a destination.
	installContextMenuTouch(element, cellOf, cell => open(cell, cell));
	element.addEventListener('contextmenu', event => {
		const under = cellOf(event.target);
		const cell = under ?? deps.cursorCell();
		if (!cell) return;
		event.preventDefault();
		open(cell, under && deps.touch() ? under : element);
	});
	element.addEventListener('click', event => {
		const cell = cellOf(event.target);
		if (!cell) return;
		if (deps.choose(cell)) {
			event.preventDefault();
			event.stopPropagation();
		} else if (deps.touch()) {
			open(cell, cell);
		}
	});
}
