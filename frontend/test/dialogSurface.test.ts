import test, { afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { operateSurface } from '../src/dialogDescription.js';
import { propertyInfoDialog, projectPropertyInfo } from '../src/propertyInfoDialog.js';
import { managePropertiesDialog } from '../src/managePropertiesDialog.js';
import { tradeDialog } from '../src/tradeDialog.js';
import { RovingToolbar } from '../src/rovingToolbar.js';
import type { Player, Square } from '../src/models.js';

/** What a dialog and a toolbar do differently where the screen reader is VoiceOver. */

before(() => { setupDom(); installFakeI18next('en'); });
afterEach(() => { delete (window as any).matchMedia; });
const touch = () => { (window as any).matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)' }); };

test('the surface worked with the arrows is an application, but not for VoiceOver', () => {
	const surface = document.createElement('div');
	operateSurface(surface, 'title');
	assert.equal(surface.getAttribute('role'), 'application');
	assert.equal(surface.getAttribute('aria-labelledby'), 'title');
	touch();
	const plain = document.createElement('div');
	operateSurface(plain, 'title');
	assert.equal(plain.attributes.length, 0, 'nor a name on an element without a role');
});

test('no dialog keeps an application of its own on touch', () => {
	touch();
	const squares = [{ id: 0, name: 'Go', x: 0, y: 0, type: 'go' }, { id: 1, name: 'Brown 1', x: 0, y: 0, color: 'brown', price: 60 }] as Square[];
	const player = (id: string) => ({ id, name: id, position: 0, money: 100, properties: [], releasePasses: 0 }) as unknown as Player;
	propertyInfoDialog.open({ getData: () => projectPropertyInfo(squares, 1, [player('A')], 'A')! });
	tradeDialog.openBuilder({ myPlayer: player('A'), others: [player('B')], squares, onPropose: () => {} });
	assert.equal(document.querySelectorAll('dialog[open]').length, 2);
	assert.equal(document.querySelector('[role="application"]'), null);
	assert.equal(document.querySelectorAll('#trade-dialog [autofocus]').length, 1, 'and it opens where it means to');
	propertyInfoDialog.close();
	tradeDialog.close();
});

test('a toolbar button takes the focus when it is tapped, so that a dialog can give it back', () => {
	const bar = new RovingToolbar();
	const host = document.body.appendChild(document.createElement('div'));
	bar.mount(host, { label: 'Actions' });
	const focusSeen: (string | null)[] = [];
	bar.render([{ id: 'a', label: 'Roll', onActivate: () => {} }, { id: 'b', label: 'Leave', onActivate: () => { focusSeen.push(document.activeElement!.textContent); } }]);
	(document.activeElement as HTMLElement | null)?.blur?.();
	touch();
	host.querySelectorAll('button')[1].click();
	assert.deepEqual(focusSeen, ['Leave']);
});

test('on touch each button of a managed property says which one, and the row can be read as text', () => {
	const said: string[] = [];
	const open = () => managePropertiesDialog.open({
		getProperties: () => [
			{ index: 1, name: 'Old Kent Road', smallBuildings: 1, bigBuildings: 0, mortgaged: false, housePrice: 50, mortgageValue: 30, price: 60, canBuild: true, groupHasBuildings: true },
			{ index: 3, name: 'Whitechapel Road', smallBuildings: 0, bigBuildings: 0, mortgaged: true, housePrice: 50, mortgageValue: 30, price: 60, canBuild: false, groupHasBuildings: false },
		],
		onBuild: () => {}, onSell: () => {}, onMortgage: () => {}, onUnmortgage: () => {},
		announce: text => said.push(text),
	});
	const names = () => [...document.querySelectorAll('.manage-item')].map(row => ({
		buttons: [...row.querySelectorAll('button')].map(b => b.getAttribute('aria-label') ?? b.textContent),
		hidden: row.querySelector('.manage-item__name')!.getAttribute('aria-hidden'),
	}));
	open();
	assert.ok(names().every(row => row.hidden === 'true' && row.buttons.every(name => !/Road/.test(name!))), 'a keyboard hears the row first');
	assert.deepEqual(said, ['Manage properties']);
	managePropertiesDialog.close();

	touch();
	open();
	const [built, mortgaged] = names();
	assert.equal(built.buttons.length, 2);
	assert.ok(built.buttons.every(name => name!.endsWith(': Old Kent Road')), built.buttons.join());
	assert.ok(mortgaged.buttons.every(name => name!.endsWith(': Whitechapel Road')));
	assert.equal(built.hidden, null);
	assert.equal(said.length, 1, 'VoiceOver reads the title of the dialog by itself');
	managePropertiesDialog.close();
});
