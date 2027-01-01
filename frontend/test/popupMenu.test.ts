import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import { popupMenu, LinkedMenuActions, nextMenuIndex, typeaheadMatch, type PopupMenuItem } from '../src/popupMenu.js';

/**
 * Tests for the reusable ARIA menu popup (popupMenu.ts) used by the board square context
 * menu. Pure keyboard/typeahead logic is covered without a DOM; the rest exercises the live
 * role="menu" / role="menuitem" structure, roving tabindex, focus, and the aria-disabled
 * "voice the reason" rule in jsdom.
 */

before(() => {
	setupDom();
});

// === Pure keyboard mapping ===

test('nextMenuIndex moves with arrows and wraps around', () => {
	assert.equal(nextMenuIndex('ArrowDown', 0, 3), 1);
	assert.equal(nextMenuIndex('ArrowDown', 2, 3), 0); // wrap to first
	assert.equal(nextMenuIndex('ArrowUp', 0, 3), 2);   // wrap to last
	assert.equal(nextMenuIndex('ArrowUp', 2, 3), 1);
});

test('nextMenuIndex jumps to first/last and maps activate/close keys', () => {
	assert.equal(nextMenuIndex('Home', 2, 3), 0);
	assert.equal(nextMenuIndex('End', 0, 3), 2);
	assert.equal(nextMenuIndex('Enter', 1, 3), 'activate');
	assert.equal(nextMenuIndex(' ', 1, 3), 'activate');
	assert.equal(nextMenuIndex('Escape', 1, 3), 'close');
	assert.equal(nextMenuIndex('Tab', 1, 3), 'close');
	assert.equal(nextMenuIndex('x', 1, 3), null);
});

test('nextMenuIndex with no items still closes on Escape/Tab', () => {
	assert.equal(nextMenuIndex('Escape', 0, 0), 'close');
	assert.equal(nextMenuIndex('Tab', 0, 0), 'close');
	assert.equal(nextMenuIndex('ArrowDown', 0, 0), null);
});

// === Pure typeahead ===

test('typeaheadMatch finds the next item starting with the character, wrapping', () => {
	const labels = ['Build house', 'Mortgage', 'Sell house', 'Buy'];
	assert.equal(typeaheadMatch(labels, 'm', 0)?.index, 1);
	assert.equal(typeaheadMatch(labels, 's', 0)?.index, 2);
	// From "Sell" (idx 2), 'b' wraps forward to "Buy" (idx 3), not back to "Build".
	assert.equal(typeaheadMatch(labels, 'b', 2)?.index, 3);
	// From "Buy" (idx 3), 'b' wraps around to "Build" (idx 0).
	assert.equal(typeaheadMatch(labels, 'b', 3)?.index, 0);
});

test('typeaheadMatch is case-insensitive and ignores non-character keys', () => {
	const labels = ['Alpha', 'beta'];
	assert.equal(typeaheadMatch(labels, 'B', 0)?.index, 1);
	assert.equal(typeaheadMatch(labels, 'z', 0), null);
	assert.equal(typeaheadMatch(labels, ' ', 0), null);
	assert.equal(typeaheadMatch(labels, 'Enter', 0), null);
});

test('typeaheadMatch flags a sole match as unique, and a shared first letter as not', () => {
	const labels = ['Build house', 'Mortgage', 'Sell house', 'Buy'];
	// 'm' → only "Mortgage" → unique.
	assert.deepEqual(typeaheadMatch(labels, 'm', 0), { index: 1, unique: true });
	// 'b' → "Build" and "Buy" → two matches → not unique, cycles forward.
	assert.deepEqual(typeaheadMatch(labels, 'b', 0), { index: 3, unique: false });
	assert.deepEqual(typeaheadMatch(labels, 'b', 3), { index: 0, unique: false });
});

// === DOM behaviour ===

function press(key: string): void {
	const el = document.activeElement as HTMLElement;
	el.dispatchEvent(new (globalThis as any).window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	if (popupMenu.isOpen()) popupMenu.close();
	document.body.innerHTML = '';
});

function openSimpleMenu(extra: Partial<{ onSelect0: () => void; spoken: string[] }> = {}) {
	const spoken = extra.spoken ?? [];
	const items: PopupMenuItem[] = [
		{ label: 'Info', onSelect: extra.onSelect0 ?? (() => {}) },
		{ label: 'Build for 50', onSelect: () => {} },
		{ label: 'Mortgage', disabled: true, reason: 'Not enough money, missing 120', onSelect: () => { throw new Error('disabled item must not run'); } },
	];
	popupMenu.open({ ariaLabel: 'Actions for Old Kent Road', items, announce: (t) => spoken.push(t), openAnnouncement: 'Old Kent Road' });
	return { items, spoken };
}

test('open renders a role=menu with menuitems, roving tabindex, and focuses the first item', () => {
	openSimpleMenu();
	const menu = document.querySelector('[role="menu"]') as HTMLElement;
	assert.ok(menu);
	assert.equal(menu.getAttribute('aria-label'), 'Actions for Old Kent Road');
	const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
	assert.equal(items.length, 3);
	assert.equal((items[0] as HTMLElement).tabIndex, 0);
	assert.equal((items[1] as HTMLElement).tabIndex, -1);
	assert.equal(document.activeElement, items[0]);
});

test('the popup is hosted inside the page landmark instead of orphaned under body', () => {
	document.body.innerHTML = '<main><button id="square">Square</button></main>';
	const anchor = document.getElementById('square')!;
	popupMenu.open({
		ariaLabel: 'Square actions',
		anchor,
		items: [{ label: 'Inspect', onSelect: () => {} }],
	});

	assert.equal(document.querySelector('.popup-menu')?.parentElement?.tagName, 'MAIN');
});

test('the menu of a menu button is right after it, where a flick on a phone looks for it', () => {
	document.body.innerHTML = '<header><button id="settings" aria-haspopup="menu">Settings</button><button>Next</button></header><main></main>';
	const anchor = document.getElementById('settings')!;
	popupMenu.open({ ariaLabel: 'Settings', anchor, items: [{ label: 'Sound', onSelect: () => {} }] });
	assert.equal(anchor.nextElementSibling, document.querySelector('.popup-menu'));
	popupMenu.close();
	assert.equal(anchor.nextElementSibling?.textContent, 'Next');
});

test('a rotor target is the same button inside the menu, with one selection path at a time', () => {
	document.body.innerHTML = '<main><button id="square">Square</button></main>';
	const anchor = document.getElementById('square')!;
	const selection: string[] = [];
	const links = new LinkedMenuActions(anchor, key => selection.push(`closed:${key}`));
	const items = [{ actionKey: 'info', label: 'Info', onSelect: () => selection.push('open:info') }];
	links.sync(items);
	const target = links.get('info')!;
	assert.equal(anchor.getAttribute('aria-actions'), target.id);
	assert.equal(target.getAttribute('aria-hidden'), 'true');
	assert.equal(target.tabIndex, -1);
	target.click();

	popupMenu.open({ ariaLabel: 'Square actions', anchor, items, linkedActions: links, onClose: () => anchor.focus() });
	assert.equal(document.querySelector('[role="menuitem"]'), target);
	assert.equal(document.activeElement, target);
	assert.equal(target.getAttribute('aria-hidden'), null);
	target.click();
	assert.deepEqual(selection, ['closed:info', 'open:info']);
	assert.equal(document.activeElement, anchor);
	assert.equal(target.getAttribute('aria-hidden'), 'true');
	assert.equal(target.tabIndex, -1);
	links.dispose();
	assert.equal(anchor.hasAttribute('aria-actions'), false);
	assert.equal(target.isConnected, false);
});

test('the open announcement is spoken', () => {
	const { spoken } = openSimpleMenu();
	assert.ok(spoken.includes('Old Kent Road'));
});

test('ArrowDown moves focus and the roving tabindex to the next item', () => {
	openSimpleMenu();
	const items = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
	press('ArrowDown');
	assert.equal(document.activeElement, items[1]);
	assert.equal(items[1].tabIndex, 0);
	assert.equal(items[0].tabIndex, -1);
});

test('Enter on an enabled item runs its handler and closes the menu', () => {
	let ran = false;
	openSimpleMenu({ onSelect0: () => { ran = true; } });
	press('Enter');
	assert.ok(ran);
	assert.equal(popupMenu.isOpen(), false);
	assert.equal(document.querySelector('[role="menu"]'), null);
});

test('Escape closes the menu and restores focus via onClose', () => {
	const anchor = document.createElement('button');
	document.body.appendChild(anchor);
	let closed = false;
	popupMenu.open({
		ariaLabel: 'Actions',
		items: [{ label: 'One', onSelect: () => {} }],
		anchor,
		onClose: () => { closed = true; anchor.focus(); },
	});
	assert.equal(anchor.getAttribute('aria-expanded'), 'true');
	press('Escape');
	assert.equal(popupMenu.isOpen(), false);
	assert.ok(closed);
	assert.equal(anchor.getAttribute('aria-expanded'), 'false');
	assert.equal(document.activeElement, anchor);
});

test('a secondary context menu can anchor to a button without exposing an expanded state', () => {
	const anchor = document.createElement('button');
	document.body.append(anchor);
	popupMenu.open({
		ariaLabel: 'Square actions',
		items: [{ label: 'Info', onSelect: () => {} }],
		anchor,
		reflectAnchorExpansion: false,
		onClose: () => anchor.focus(),
	});
	assert.equal(popupMenu.isOpenFor(anchor), true);
	assert.equal(anchor.hasAttribute('aria-expanded'), false);
	press('Escape');
	assert.equal(document.activeElement, anchor);
	assert.equal(anchor.hasAttribute('aria-expanded'), false);
});

test('a submenu opens with Right and exposes mutually exclusive options as menuitemradio', () => {
	const anchor = document.createElement('button');
	document.body.appendChild(anchor);
	let selected = '';
	popupMenu.open({
		ariaLabel: 'Voice settings',
		anchor,
		onClose: () => anchor.focus(),
		items: [
			{
				label: 'Microphone: USB headset',
				submenu: {
					ariaLabel: 'Microphone',
					items: [
						{ label: 'System default', checked: false, onSelect: () => { selected = 'default'; } },
						{ label: 'USB headset', checked: true, onSelect: () => { selected = 'usb'; } },
					],
				},
			},
			{ label: 'Voice output: system default', submenu: { items: [{ label: 'System default', checked: true, onSelect: () => {} }] } },
		],
	});

	const root = document.activeElement as HTMLElement;
	assert.equal(root.getAttribute('aria-haspopup'), 'menu');
	press('ArrowRight');
	const menu = document.querySelector('[role="menu"]')!;
	assert.equal(menu.getAttribute('aria-label'), 'Microphone');
	const radios = Array.from(menu.querySelectorAll('[role="menuitemradio"]')) as HTMLElement[];
	assert.equal(radios.length, 2);
	assert.deepEqual(radios.map(item => item.getAttribute('aria-checked')), ['false', 'true']);
	assert.equal(document.activeElement, radios[0]);

	press('ArrowDown');
	press('Enter');
	assert.equal(selected, 'usb');
	assert.equal(popupMenu.isOpen(), false);
	assert.equal(document.activeElement, anchor);
});

test('Left and Escape return from a submenu to its parent before closing the menu', () => {
	const anchor = document.createElement('button');
	document.body.appendChild(anchor);
	popupMenu.open({
		ariaLabel: 'Voice settings',
		anchor,
		onClose: () => anchor.focus(),
		items: [{
			label: 'Microphone: default',
			submenu: { items: [{ label: 'System default', checked: true, onSelect: () => {} }] },
		}],
	});

	press('Enter');
	assert.equal(document.activeElement?.getAttribute('role'), 'menuitemradio');
	press('ArrowLeft');
	assert.equal((document.activeElement as HTMLElement).textContent, 'Microphone: default');
	assert.equal(popupMenu.isOpen(), true);

	press('Enter');
	press('Escape');
	assert.equal((document.activeElement as HTMLElement).textContent, 'Microphone: default');
	assert.equal(popupMenu.isOpen(), true);
	press('Escape');
	assert.equal(popupMenu.isOpen(), false);
	assert.equal(document.activeElement, anchor);
});

// Live-play report: pressing Tab made the menu disappear. Closing without choosing silently
// ABORTS a pending multi-step play — onCancel lets the opener say so. A real selection
// must never fire it.
test('closing without a selection fires onCancel; selecting does not', () => {
	let cancelled = 0;
	popupMenu.open({
		ariaLabel: 'Pick',
		items: [{ label: 'One', onSelect: () => {} }],
		onCancel: () => { cancelled++; },
	});
	press('Escape');
	assert.equal(cancelled, 1, 'Escape without choosing cancels');

	popupMenu.open({
		ariaLabel: 'Pick',
		items: [{ label: 'One', onSelect: () => {} }],
		onCancel: () => { cancelled++; },
	});
	press('Enter');
	assert.equal(cancelled, 1, 'a selection is not a cancellation');
	assert.equal(popupMenu.isOpen(), false);
});

test('Tab closes without choosing and also fires onCancel', () => {
	let cancelled = false;
	popupMenu.open({
		ariaLabel: 'Pick',
		items: [{ label: 'One', onSelect: () => {} }],
		onCancel: () => { cancelled = true; },
	});
	press('Tab');
	assert.equal(popupMenu.isOpen(), false);
	assert.ok(cancelled);
});

test('a disabled item is aria-disabled with a describing hint and voices the reason instead of acting', () => {
	const { spoken } = openSimpleMenu();
	const disabled = document.querySelectorAll('[role="menuitem"]')[2] as HTMLElement;
	assert.equal(disabled.getAttribute('aria-disabled'), 'true');
	const hintId = disabled.getAttribute('aria-describedby')!;
	assert.equal(document.getElementById(hintId)?.textContent, 'Not enough money, missing 120');
	// Activating it must NOT throw (its onSelect would), must keep the menu open, and must speak the reason.
	disabled.click();
	assert.equal(popupMenu.isOpen(), true);
	assert.ok(spoken.includes('Not enough money, missing 120'));
});

test('typing a letter with several matches cycles focus instead of activating', () => {
	const items: PopupMenuItem[] = [
		{ label: 'Build for 50', onSelect: () => {} },
		{ label: 'Buy', onSelect: () => {} },
		{ label: 'Mortgage', onSelect: () => {} },
	];
	popupMenu.open({ ariaLabel: 'Actions', items });
	const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
	// Opens focused on item 0 ("Build"). 'b' matches items 0 and 1, so it cycles to the
	// NEXT match after the current position: item 1 ("Buy"). Menu stays open.
	press('b');
	assert.equal(popupMenu.isOpen(), true);
	assert.equal(document.activeElement, menuItems[1]);
	press('b'); // cycles forward again, wrapping back to item 0 ("Build")
	assert.equal(document.activeElement, menuItems[0]);
});

test('typing a letter with a SINGLE match activates it and closes the menu', () => {
	let ran = false;
	const items: PopupMenuItem[] = [
		{ label: 'Build for 50', onSelect: () => {} },
		{ label: 'Mortgage', onSelect: () => { ran = true; } },
	];
	popupMenu.open({ ariaLabel: 'Actions', items });
	press('m'); // only "Mortgage" starts with 'm' → activate outright
	assert.ok(ran, 'the sole match runs without a second Enter press');
	assert.equal(popupMenu.isOpen(), false);
});

test('typing a letter matching a single DISABLED item voices its reason without closing', () => {
	const spoken: string[] = [];
	const items: PopupMenuItem[] = [
		{ label: 'Build for 50', onSelect: () => {} },
		{ label: 'Mortgage', disabled: true, reason: 'Not enough money', onSelect: () => { throw new Error('must not run'); } },
	];
	popupMenu.open({ ariaLabel: 'Actions', items, announce: (t) => spoken.push(t) });
	const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
	press('m'); // sole match but disabled → focus + voice reason, stay open
	assert.equal(popupMenu.isOpen(), true);
	assert.equal(document.activeElement, menuItems[1]);
	assert.ok(spoken.includes('Not enough money'));
});

test('a pointerdown outside the open menu closes it', async () => {
	openSimpleMenu();
	await flush(); // the outside-click listener is armed on the next tick
	document.body.dispatchEvent(new (globalThis as any).window.MouseEvent('pointerdown', { bubbles: true }));
	assert.equal(popupMenu.isOpen(), false);
});

test('an open board menu follows the game: a refusal lifts, and losing its square cancels nothing', async () => {
	const { popupMenu } = await import('../src/popupMenu.js');
	const { BoardActionMenus } = await import('../src/boardActionMenus.js');
	const anchor = document.createElement('button');
	document.body.append(anchor);
	let waiting = true;
	const log: string[] = [];
	const menus = new BoardActionMenus(
		() => [{ actionKey: 'move', label: 'Move', disabled: waiting, reason: waiting ? 'Wait' : undefined, onSelect: () => log.push('moved') }],
		() => undefined, text => log.push(text));
	const open = () => menus.open(anchor, anchor, 'Actions', undefined, () => log.push('cancelled'));
	const item = () => document.querySelector<HTMLElement>('.popup-menu [role="menuitem"]')!;
	menus.sync([anchor]);
	open();
	item().click();
	assert.deepEqual(log, ['Wait']);
	assert.ok(document.querySelector('.popup-menu__hint'));
	waiting = false;
	menus.sync([anchor]);
	assert.equal(item().hasAttribute('aria-disabled'), false);
	assert.equal(document.querySelector('.popup-menu__hint'), null);
	item().click();
	assert.deepEqual(log, ['Wait', 'moved']);
	open();
	menus.sync([]);
	assert.equal(popupMenu.isOpen(), false);
	assert.deepEqual(log, ['Wait', 'moved']);
	open();
	popupMenu.close();
	assert.equal(log.at(-1), 'cancelled');
	anchor.remove();
});

test('a question asked from a card outlives the card: it stays open, with its focus', async () => {
	document.body.innerHTML = '<main><ul><li id="card" tabindex="-1">Card</li><li>Other</li></ul></main>';
	const card = document.getElementById('card')!;
	popupMenu.open({ ariaLabel: 'Which rival?', anchor: card, items: [{ label: 'Berto', onSelect: () => {} }, { label: 'Carla', onSelect: () => {} }] });
	assert.equal(card.lastElementChild, document.querySelector('.popup-menu'));
	card.remove();
	await new Promise(resolve => setTimeout(resolve));
	assert.equal(document.querySelector('.popup-menu')?.parentElement?.tagName, 'MAIN');
	assert.equal(document.activeElement?.textContent, 'Berto');
	popupMenu.close();
	assert.equal(document.querySelector('.popup-menu'), null);
});

// === On a touch screen: no Escape, no left arrow ===

function onTouch(t: { after: (fn: () => void) => void }): void {
	const w = (globalThis as any).window;
	w.matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)' });
	t.after(() => { delete w.matchMedia; });
}
const shown = () => Array.from(document.querySelectorAll<HTMLElement>('.popup-menu__item'));
const entries = () => shown().map(item => item.textContent);
const tapOutside = () => document.body.dispatchEvent(new (globalThis as any).window.Event('pointerdown', { bubbles: true }));

function askColour(over: Partial<Parameters<typeof popupMenu.ask>[0]> = {}): string[] {
	const log: string[] = [];
	popupMenu.ask({
		question: 'Which colour?', about: document.getElementById('card'),
		choices: [{ label: 'Red', onSelect: () => log.push('red') }, { label: 'Blue', onSelect: () => log.push('blue') }],
		announce: () => {}, onClose: () => log.push('closed'), onCancel: () => log.push('cancelled'), ...over,
	});
	return log;
}

test('a question is asked in the row of its card, wherever the focus is, and leaves no expanded state on it', () => {
	document.body.innerHTML = '<main><ul><li id="card" tabindex="-1">Wild</li></ul><p>After</p></main>';
	askColour();
	const card = document.getElementById('card')!;
	assert.equal(document.querySelector('.popup-menu')!.parentElement, card);
	assert.deepEqual(entries(), ['Red', 'Blue'], 'a keyboard has Escape');
	popupMenu.close();
	assert.equal(card.hasAttribute('aria-expanded'), false);
});

test('touch: a question ends with a way out that cancels it', (t) => {
	onTouch(t);
	document.body.innerHTML = '<main><button id="card">Wild</button></main>';
	const log = askColour();
	assert.deepEqual(entries(), ['Red', 'Blue', 'game.actions.close_menu']);
	shown()[2].click();
	assert.deepEqual(log, ['closed', 'cancelled']);
	assert.equal(popupMenu.isOpen(), false);
});

test('touch: a submenu has a way back and a way out', (t) => {
	onTouch(t);
	let cancelled = 0;
	const open = () => popupMenu.open({
		ariaLabel: 'Card', onCancel: () => { cancelled++; },
		items: [{ label: 'Play', onSelect: () => {} }, { label: 'Sort', submenu: { items: [{ label: 'Name', onSelect: () => {} }] } }],
	});
	open();
	shown()[1].click();
	assert.deepEqual(entries(), ['Name', 'game.actions.menu_back', 'game.actions.close_menu']);
	shown()[1].click();
	assert.deepEqual(entries(), ['Play', 'Sort']);
	assert.equal(document.activeElement, shown()[1], 'back on the entry it came from');
	assert.equal(cancelled, 0);
	shown()[1].click();
	shown()[2].click();
	assert.equal(popupMenu.isOpen(), false);
	assert.equal(cancelled, 1);
});

test('a touch outside, or another menu, never answers nor cancels a question the game waits for', () => {
	document.body.innerHTML = '<main><button id="card">Draw</button></main>';
	const log = askColour({ mustAnswer: true });
	tapOutside();
	assert.equal(popupMenu.isOpen(), true);
	openSimpleMenu();
	assert.deepEqual(log, ['closed']);
	popupMenu.close();

	const other = askColour();
	tapOutside();
	assert.deepEqual(other, ['closed', 'cancelled'], 'any other question is left with a touch outside');

	const left = askColour({ mustAnswer: true });
	press('Escape');
	assert.deepEqual(left, ['closed', 'cancelled'], 'and leaving on purpose is heard');
});

test('a key held down since before the menu opened chooses nothing', () => {
	const log = askColour();
	document.activeElement!.dispatchEvent(new (globalThis as any).window.KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true, cancelable: true }));
	assert.deepEqual(log, []);
	press(' ');
	assert.deepEqual(log, ['closed', 'red']);
});

test('an item says its key and answers to it, but a bare Enter chooses the one under the focus', () => {
	document.body.innerHTML = '<main><button id="opener">More</button></main>';
	const chosen: string[] = [];
	const items = ['enter', 'shift+s', 's'].map(shortcut => ({ label: `Item ${shortcut}`, shortcut, onSelect: () => { chosen.push(shortcut); } }));
	const press = (key: string, shiftKey = false) => document.activeElement!.dispatchEvent(
		new (globalThis as any).window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
	const open = () => popupMenu.open({ ariaLabel: 'Game', anchor: document.getElementById('opener'), items });
	open();
	assert.deepEqual([...document.querySelectorAll('[role="menuitem"]')].map(b => b.getAttribute('aria-keyshortcuts')), ['Enter', 'Shift+S', 'S']);
	press('S', true);
	open();
	press('s');
	open();
	press('End');
	press('Enter');
	assert.deepEqual(chosen, ['shift+s', 's', 's']);

	const w = (globalThis as any).window;
	const before = w.matchMedia;
	w.matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)' });
	try {
		open();
		assert.equal(document.querySelector('.popup-menu__keys'), null, 'a phone has no keys to say');
		assert.equal(document.querySelector('[aria-keyshortcuts]'), null);
		popupMenu.close();
	} finally {
		w.matchMedia = before;
	}
});

test('the actions of a square are linked again after its menu, which borrows their buttons', () => {
	document.body.innerHTML = '<main><button id="square">Square</button></main>';
	const anchor = document.getElementById('square')!;
	const links = new LinkedMenuActions(anchor, () => {});
	const items = [{ actionKey: 'info', label: 'Info', onSelect: () => {} }];
	links.sync(items);
	const written: string[] = [];
	const setAttribute = anchor.setAttribute.bind(anchor);
	anchor.setAttribute = (name: string, value: string) => { if (name === 'aria-actions') written.push(value); setAttribute(name, value); };
	links.sync(items);
	assert.deepEqual(written, [], 'nothing moved, nothing to say');
	popupMenu.open({ ariaLabel: 'Square actions', anchor, items, linkedActions: links, onClose: () => links.sync(items) });
	popupMenu.close();
	assert.deepEqual(written, [links.get('info')!.id]);
	links.dispose();
});
