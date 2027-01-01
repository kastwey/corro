import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import { createSavedGameInfo } from '../src/lobby/savedGameRow.js';

before(() => setupDom());

// Regression (stored XSS): the board name of a table is free text chosen by whoever created it,
// and this row wrote it with innerHTML — so a table named `<img src=x onerror=...>` ran script in
// the lobby of everybody who had taken a seat there, on every visit. The status, "connected" and
// "created" labels are translations a package can replace, and went the same way.

const attack = '<img src=x onerror="globalThis.pwned=true">';

test('a saved-game row writes the board name and every label as text, never as markup', () => {
	const info = createSavedGameInfo({
		tokenKey: 'car',
		name: attack,
		statusText: attack,
		connectedText: attack,
		createdText: attack,
	});

	assert.equal(info.querySelector('img'), null, 'a value was parsed as markup');
	assert.equal((globalThis as { pwned?: boolean }).pwned, undefined);
	assert.equal(info.querySelector('.saved-game-name')!.textContent, attack);
	assert.equal(info.querySelector('.saved-game-status')!.textContent, `\u00a0${attack}`);
	assert.equal(info.querySelector('.saved-game-connected')!.textContent, `\u00a0${attack}`);
	assert.equal(info.querySelector('.saved-game-created')!.textContent, `\u00a0${attack}`);
});

test('a saved-game row keeps its pieces in reading order, joined so they do not run together', () => {
	const info = createSavedGameInfo({
		tokenKey: 'car',
		name: 'Galactic Empire',
		statusText: 'Waiting for players',
		connectedText: '1/2 connected',
		createdText: 'Created 3 May',
	});

	assert.equal(info.className, 'saved-game-info');
	assert.deepEqual([...info.children].map(child => child.className),
		['saved-game-icon', 'saved-game-name', 'saved-game-status', 'saved-game-connected', 'saved-game-created']);
	// The token icon is decoration: the row reads as its text alone, as one line.
	assert.equal(info.querySelector('.saved-game-icon svg')!.getAttribute('aria-hidden'), 'true');
	assert.equal(info.textContent, 'Galactic Empire\u00a0Waiting for players\u00a01/2 connected\u00a0Created 3 May');
});

test('a saved-game row leaves out what it does not know', () => {
	const info = createSavedGameInfo({ tokenKey: '', name: 'ABCD', statusText: 'Unknown', connectedText: '', createdText: '' });

	assert.deepEqual([...info.children].map(child => child.className), ['saved-game-icon', 'saved-game-name', 'saved-game-status']);
	assert.equal(info.querySelector('.saved-game-icon')!.childElementCount, 0, 'a seat without a token draws no icon');
});
