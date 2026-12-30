import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { initHeaderToolbar } from '../src/headerToolbar.js';
import { HELP_ICON } from '../src/menuButton.js';
import { popupMenu, type PopupMenuItem } from '../src/popupMenu.js';

/** The page header's bar: one Tab stop whatever it holds, arrows inside, and two menus. */

before(() => {
	const dom = setupDom();
	(globalThis as any).MutationObserver = dom.window.MutationObserver;
	installFakeI18next('en');
});

const settle = () => new Promise(resolve => setTimeout(resolve));
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const press = (key: string, init: KeyboardEventInit = {}) => {
	const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
	document.activeElement!.dispatchEvent(event);
	return event;
};
const tabStops = () => [...document.querySelectorAll<HTMLButtonElement>('#bar button')]
	.filter(each => each.tabIndex === 0).map(each => each.id);

let chosen: string[];
let offered: PopupMenuItem[];

beforeEach(() => {
	popupMenu.close();
	chosen = [];
	offered = [
		{ label: 'Game guide', shortcut: 'ctrl+shift+f1', onSelect: () => chosen.push(`guide from ${document.activeElement!.id}`) },
		{ label: 'Shortcuts', onSelect: () => chosen.push('shortcuts') },
	];
	document.body.innerHTML = `<div id="bar" role="toolbar" aria-label="Chat, help and settings">
		<span><button id="chat">Chat</button><button id="voice" hidden>Voice</button><button id="mic" hidden>Mic</button></span>
	</div><main></main>`;
});

const make = () => initHeaderToolbar(button('bar'), [
	{ id: 'help', label: 'Help', icon: HELP_ICON, items: () => offered },
	{ id: 'settings', label: 'Settings', icon: HELP_ICON, items: () => [] },
]);

test('one Tab stop, and the arrows go round the buttons that are shown', () => {
	const bar = make();
	assert.deepEqual(tabStops(), ['chat']);
	assert.equal(bar.focus(), true);
	const visited = ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].map(key => {
		assert.equal(press(key).defaultPrevented, true);
		return document.activeElement!.id;
	});
	assert.deepEqual(visited, ['help', 'settings', 'chat', 'settings', 'chat', 'settings']);
	assert.deepEqual(tabStops(), ['settings'], 'Tab comes back to where it was');
});

test('the arrows never reach the board, and every other key does', () => {
	make().focus();
	const heard: string[] = [];
	const listener = (event: KeyboardEvent) => heard.push(event.key);
	document.addEventListener('keydown', listener);
	press('ArrowRight');
	press('t');
	press('F1');
	press('Home', { ctrlKey: true });
	button('chat').focus();
	press('ArrowDown');
	document.removeEventListener('keydown', listener);
	assert.deepEqual(heard, ['t', 'F1', 'Home', 'ArrowDown']);
});

test('a button that comes and goes keeps the bar in one Tab stop, and the focus in the bar', async () => {
	make();
	button('voice').hidden = false;
	button('mic').hidden = false;
	await settle();
	assert.deepEqual(tabStops(), ['chat']);
	button('mic').focus();
	assert.deepEqual(tabStops(), ['mic']);
	button('mic').hidden = true;
	await settle();
	assert.equal(document.activeElement!.id, 'help', 'the one that took its place');
	assert.deepEqual(tabStops(), ['help']);

	// A browser that drops the focus before anybody is told.
	button('voice').focus();
	button('voice').hidden = true;
	button('voice').blur();
	await settle();
	assert.equal(document.activeElement!.id, 'help');
	button('voice').hidden = false;
	await settle();

	// Nobody is there: it moves the Tab stop, and leaves the focus alone.
	button('voice').focus();
	button('voice').blur();
	button('voice').hidden = true;
	await settle();
	assert.equal(document.activeElement, document.body);
	assert.deepEqual(tabStops(), ['help']);
});

test('a menu opens with a press or Down, and hands the focus back before it acts', () => {
	make();
	const help = button('help');
	assert.equal(help.getAttribute('aria-label'), 'Help');
	assert.equal(help.getAttribute('aria-haspopup'), 'menu');
	assert.equal(help.getAttribute('aria-expanded'), 'false');
	help.focus();
	press('ArrowDown');
	assert.equal(help.getAttribute('aria-expanded'), 'true');
	const menu = document.querySelector('[role="menu"]')!;
	assert.equal(menu.getAttribute('aria-label'), 'Help');
	assert.equal(menu.parentElement!.tagName, 'DIV', 'inside a landmark');
	const [guide, shortcuts] = menu.querySelectorAll('[role="menuitem"]');
	assert.equal(document.activeElement, guide);
	assert.equal(guide.getAttribute('aria-keyshortcuts'), 'Control+Shift+F1');
	const keys = guide.querySelector('.popup-menu__keys')!;
	assert.equal(keys.textContent, 'Ctrl + Shift + F1');
	assert.equal(keys.getAttribute('aria-hidden'), 'true');
	assert.equal(shortcuts.hasAttribute('aria-keyshortcuts'), false);

	press('Escape');
	assert.equal(document.activeElement, help);
	assert.equal(help.getAttribute('aria-expanded'), 'false');
	assert.deepEqual(chosen, []);

	help.click();
	press('Enter');
	assert.deepEqual(chosen, ['guide from help'], 'whatever opens next returns here');

	// The key it teaches works at once, with the menu still open.
	help.click();
	press('F1', { ctrlKey: true });
	assert.equal(chosen.length, 1, 'another item’s, or nobody’s');
	assert.equal(press('F1', { ctrlKey: true, shiftKey: true }).defaultPrevented, true);
	assert.deepEqual(chosen, ['guide from help', 'guide from help']);
	assert.equal(popupMenu.isOpen(), false);

	// Enter is for the item that has the focus, however it got there.
	help.click();
	document.querySelectorAll<HTMLElement>('.popup-menu__item')[1].focus();
	press('Enter');
	assert.equal(chosen.at(-1), 'shortcuts');

	// A second press on the button puts the menu away.
	const touch = () => {
		help.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
		help.click();
	};
	touch();
	assert.equal(popupMenu.isOpen(), true);
	touch();
	assert.equal(popupMenu.isOpen(), false);
	assert.equal(document.activeElement, help);

	offered = [{ label: 'Only this', onSelect: () => {} }];
	help.click();
	assert.equal(document.querySelectorAll('[role="menuitem"]').length, 1, 'asked each time');
	press('Escape');
});

test('the open menu is inside the bar and yet not part of it', async () => {
	make();
	await settle();
	const help = button('help');
	help.focus();
	help.click();
	await settle(); // the bar hears that something came into it
	assert.equal(help.nextElementSibling, document.querySelector('.popup-menu'));
	assert.equal(document.activeElement!.textContent!.startsWith('Game guide'), true);
	press('ArrowDown');
	assert.equal(document.activeElement!.textContent, 'Shortcuts');
	assert.equal(help.tabIndex, 0, 'still the Tab stop of the bar');

	press('Escape');
	await settle();
	assert.equal(document.activeElement, help);
	press('ArrowRight');
	assert.equal(document.activeElement, button('settings'), 'the arrows never enter the menu');
});
