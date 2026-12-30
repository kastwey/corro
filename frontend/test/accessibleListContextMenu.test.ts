import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import { RovingToolbarList } from '../src/accessibleList.js';

/**
 * DOM regression tests for the context-menu handling shared by every list that uses
 * RovingToolbarList (players panel, notifications, manage-properties). The bug fixed
 * here: pressing Shift+F10 / the Applications key (or right-clicking) also popped the
 * browser's NATIVE context menu, because preventing the keydown's default does not
 * suppress the separate `contextmenu` event. The list (and the menu it opens) now
 * swallow that event, and a mouse right-click opens our accessible menu instead.
 */

function buildList(): { list: HTMLElement; controller: RovingToolbarList } {
	const list = document.createElement('ul');
	list.setAttribute('role', 'list');
	for (let i = 0; i < 2; i++) {
		const item = document.createElement('li');
		item.className = 'row';
		item.tabIndex = i === 0 ? 0 : -1;
		item.setAttribute('aria-label', `Row ${i}`);
		const toolbar = document.createElement('div');
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.setAttribute('aria-label', `Action ${i}`);
		toolbar.appendChild(btn);
		item.appendChild(toolbar);
		list.appendChild(item);
	}
	document.body.appendChild(list);
	const controller = new RovingToolbarList({
		list,
		itemSelector: '.row',
		toolbarButtonSelector: 'button',
		menuLabel: () => 'Actions',
		menuClass: 'ctx-menu',
		menuItemClass: 'ctx-menu-item',
	});
	return { list, controller };
}

function dispatchContextMenu(target: Element): boolean {
	const ev = new (globalThis as any).window.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
	return target.dispatchEvent(ev);
}

before(() => {
	setupDom();
});

beforeEach(() => {
	document.body.innerHTML = '';
});

test('right-click on a row suppresses the native menu and opens our accessible menu', () => {
	const { list } = buildList();
	const row = list.querySelector('.row') as HTMLElement;

	const notCancelled = dispatchContextMenu(row);

	// dispatchEvent returns false when a listener called preventDefault().
	assert.equal(notCancelled, false, 'native context menu should be prevented');
	const menu = document.querySelector('.ctx-menu');
	assert.ok(menu, 'our accessible menu should be open');
	assert.equal(menu!.getAttribute('role'), 'menu');
});

test('right-click on a toolbar button inside a row also targets that row', () => {
	const { list } = buildList();
	const button = list.querySelector('.row button') as HTMLElement;

	const notCancelled = dispatchContextMenu(button);

	assert.equal(notCancelled, false);
	assert.ok(document.querySelector('.ctx-menu'));
});

test('right-clicking the same row while its menu is open does not stack menus', () => {
	const { list } = buildList();
	const row = list.querySelector('.row') as HTMLElement;

	dispatchContextMenu(row);
	dispatchContextMenu(row);

	assert.equal(document.querySelectorAll('.ctx-menu').length, 1);
});

test('the opened menu swallows its own native contextmenu (keyboard Shift+F10 follow-up)', () => {
	const { controller, list } = buildList();
	const row = list.querySelector('.row') as HTMLElement;
	controller.openContextMenu(row);
	const menu = document.querySelector('.ctx-menu') as HTMLElement;

	const notCancelled = dispatchContextMenu(menu);

	assert.equal(notCancelled, false, 'native menu over our menu should be prevented');
});

test('the mirrored menu preserves an unavailable action and its explanation', () => {
	const { controller, list } = buildList();
	const row = list.querySelector('.row') as HTMLElement;
	const action = row.querySelector('button') as HTMLButtonElement;
	const reason = document.createElement('span');
	reason.id = 'unavailable-reason';
	reason.textContent = 'This action is already complete.';
	document.body.appendChild(reason);
	action.setAttribute('aria-disabled', 'true');
	action.setAttribute('aria-describedby', reason.id);

	controller.openContextMenu(row);
	const item = document.querySelector('.ctx-menu-item') as HTMLElement;
	assert.equal(item.getAttribute('aria-disabled'), 'true');
	assert.equal(item.getAttribute('aria-describedby'), reason.id);
});

test('destroy detaches the contextmenu handler so the native menu is no longer suppressed', () => {
	const { controller, list } = buildList();
	const row = list.querySelector('.row') as HTMLElement;

	controller.destroy();
	const notCancelled = dispatchContextMenu(row);

	assert.equal(notCancelled, true, 'after destroy the list no longer intercepts contextmenu');
	assert.equal(document.querySelector('.ctx-menu'), null);
});

// ── On a phone ───────────────────────────────────────────────────────────────

function buildTouchList(coarse = true): { list: HTMLElement; row: HTMLElement } {
	const w = (globalThis as any).window;
	w.matchMedia = (query: string) => ({ matches: coarse && query === '(pointer: coarse)' });
	const list = document.createElement('ul');
	list.innerHTML = '<li class="row" tabindex="0" aria-label="Row"><button type="button">Act</button></li>';
	document.body.appendChild(list);
	new RovingToolbarList({
		list, itemSelector: '.row', toolbarButtonSelector: 'button',
		menuLabel: () => 'Actions', closeLabel: () => 'Close menu',
		menuClass: 'ctx-menu', menuItemClass: 'ctx-menu-item',
	});
	return { list, row: list.querySelector<HTMLElement>('.row')! };
}

const menuOpen = () => document.querySelector<HTMLElement>('.ctx-menu');

test('on a touch screen the menu ends with a way out, which gives the focus back', () => {
	const { row } = buildTouchList();
	dispatchContextMenu(row);
	const entries = [...document.querySelectorAll<HTMLElement>('.ctx-menu-item')];
	assert.deepEqual(entries.map(e => e.textContent), ['Act', 'Close menu']);
	assert.equal(entries[1].getAttribute('role'), 'menuitem');
	entries[1].click();
	assert.equal(menuOpen(), null);
	assert.equal(document.activeElement, row);
});

test('with a keyboard the menu has no extra entry: Escape closes it', () => {
	const { row } = buildTouchList(false);
	dispatchContextMenu(row);
	assert.deepEqual([...document.querySelectorAll('.ctx-menu-item')].map(e => e.textContent), ['Act']);
	// Nor does a click elsewhere: changing the theme from the header leaves the voice menu open.
	document.body.dispatchEvent(new (globalThis as any).window.MouseEvent('pointerdown', { bubbles: true }));
	assert.ok(menuOpen());
});

test('a touch outside closes the menu, and one inside does not', () => {
	const { list, row } = buildTouchList();
	const w = (globalThis as any).window;
	const down = (target: Element) => target.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true }));
	dispatchContextMenu(row);
	down(menuOpen()!.querySelector('.ctx-menu-item')!);
	assert.ok(menuOpen());
	down(list.parentElement!);
	assert.equal(menuOpen(), null);
});

test('the menu is kept whole on the screen', () => {
	const { row } = buildTouchList();
	const w = (globalThis as any).window;
	const height = Object.getOwnPropertyDescriptor(w.HTMLElement.prototype, 'offsetHeight')!;
	Object.defineProperty(w.HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 300 });
	row.getBoundingClientRect = () => ({ top: w.innerHeight - 40, left: 4 }) as DOMRect;
	try {
		dispatchContextMenu(row);
		assert.equal(menuOpen()!.style.top, `${w.innerHeight - 308}px`);
		assert.equal(menuOpen()!.style.left, '8px');
	} finally {
		Object.defineProperty(w.HTMLElement.prototype, 'offsetHeight', height);
	}
});

test('the menu is in the row that opened it, and none of its buttons becomes one of the row', () => {
	const { controller, list } = buildList();
	const row = list.querySelector('.row') as HTMLElement;
	controller.openContextMenu(row);
	const menu = document.querySelector('.ctx-menu') as HTMLElement;
	assert.equal(row.lastElementChild, menu);
	assert.deepEqual(controller.toolbarButtons(row).map(b => b.getAttribute('aria-label')), ['Action 0']);
	assert.equal(menu.querySelectorAll('.ctx-menu-item').length, 1);
	controller.destroy();
});

test('a row that leaves takes its menu with it, and the focus goes to a row that stays', async () => {
	const { controller, list } = buildList();
	const [row, other] = list.querySelectorAll<HTMLElement>('.row');
	controller.openContextMenu(row);
	row.remove();
	await new Promise(resolve => setTimeout(resolve));
	assert.equal(document.querySelector('.ctx-menu'), null);
	assert.equal(document.activeElement, other);
	controller.destroy();
});
