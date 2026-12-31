import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';

/** The settings menu, which a table and the lobby build from the same list. */

before(() => {
	setupDom();
	installFakeI18next('en');
});

test('each setting says whether it is on when the menu opens, and what a change left on', async () => {
	const { settingsMenu } = await import('../src/settingsMenu.js');
	const { soundEvents } = await import('../src/soundEvents.js');
	const { applyTheme } = await import('../src/themeToggle.js');
	applyTheme('light');
	const spoken: string[] = [];
	const opener = document.createElement('button');
	const openers: HTMLElement[] = [];
	const menu = settingsMenu({
		announce: text => spoken.push(text),
		toggleSound: () => { soundEvents.toggleMute(); },
		soundShortcut: 'ctrl+alt+m',
		motion: () => [],
		accessibility: from => { openers.push(from); return [{ label: 'Accessibility settings' }]; },
	});
	const state = () => menu.items(opener).map(item => [item.label, item.checked, item.shortcut]);
	assert.equal(menu.label, 'Settings');
	assert.deepEqual(state(), [
		['Sound effects', true, 'ctrl+alt+m'], ['Dark theme', false, undefined], ['Accessibility settings', undefined, undefined],
	]);
	assert.deepEqual(openers, [opener]);

	menu.items(opener)[0].onSelect!();
	menu.items(opener)[1].onSelect!();
	assert.deepEqual(state().map(([, checked]) => checked), [false, true, undefined]);
	menu.items(opener)[1].onSelect!();
	assert.deepEqual(spoken, ['Dark theme on', 'Light theme on']);
	soundEvents.toggleMute();
});
