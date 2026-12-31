import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';

// One setting for the lobby and every table: what one page saves is what the next one finds.

let ShakeRoll: typeof import('../src/shakeRoll.js').ShakeRoll;
let shakeSettingItems: typeof import('../src/shakeSetting.js').shakeSettingItems;

before(async () => {
	setupDom();
	installFakeI18next('en');
	({ ShakeRoll } = await import('../src/shakeRoll.js'));
	({ shakeSettingItems } = await import('../src/shakeSetting.js'));
});

let coarse = true;
let answer: string | null = null; // null: a browser that does not ask
const spoken: string[] = [];

beforeEach(() => {
	coarse = true;
	answer = null;
	spoken.length = 0;
	localStorage.clear();
	window.matchMedia = (() => ({ matches: coarse })) as unknown as typeof window.matchMedia;
	Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
	const motion = { get requestPermission() { return answer === null ? undefined : async () => answer; } };
	Object.defineProperty(window, 'DeviceMotionEvent', { configurable: true, value: motion });
	Object.defineProperty(globalThis, 'DeviceMotionEvent', { configurable: true, value: motion });
});

const page = () => {
	const shake = new ShakeRoll(() => false);
	return { shake, items: () => shakeSettingItems(shake, text => spoken.push(text)) };
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('turned on in the lobby, it is on at the table, and each change is said', async () => {
	const lobby = page();
	assert.equal(lobby.items()[0].checked, false);
	lobby.items()[0].onSelect!();
	await settle();
	assert.equal(lobby.items()[0].checked, true);
	assert.match(spoken[0], /^Shake controls are on/);

	const table = page();
	await table.shake.restore();
	assert.equal(table.items()[0].checked, true);
	table.items()[0].onSelect!();
	await settle();
	assert.deepEqual(spoken.slice(1), ['Shake controls are off.']);
});

test('the permission the lobby asks for turns it on, unless the player had turned it off', () => {
	answer = 'granted';
	const lobby = page();
	lobby.shake.adoptGrant();
	assert.equal(lobby.shake.enabled, true);

	localStorage.setItem('corro-shake-actions', 'disabled');
	const later = page();
	later.shake.adoptGrant();
	assert.equal(later.shake.enabled, false);
});

test('a browser that asks nobody has no permission to adopt', () => {
	const lobby = page();
	lobby.shake.adoptGrant();
	assert.equal(lobby.shake.enabled, false);
});

test('a refusal is said and leaves it off; a computer does not offer it', async () => {
	answer = 'denied';
	const lobby = page();
	lobby.items()[0].onSelect!();
	await settle();
	assert.equal(lobby.items()[0].checked, false);
	assert.deepEqual(spoken, ['Motion access was not granted. The buttons still do the same.']);
	coarse = false;
	assert.deepEqual(lobby.items(), []);
});
