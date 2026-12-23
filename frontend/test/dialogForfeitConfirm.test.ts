import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { dialogManager } from '../src/dialogManager.js';

/**
 * Giving up a match is one key away and cannot be undone. In chess that key is also the letter of
 * the queen: somebody typing "Qh5" and Enter on the board must not lose the match.
 */

before(() => { setupDom(); installFakeI18next('en'); });

test('giving up offers Cancel first, with the focus, and asks for the other button to happen', async () => {
	let given = 0;
	dialogManager.showForfeitConfirm({
		titleKey: 'game.chess_resign_confirm_title',
		messageKey: 'game.chess_resign_confirm_message',
		confirmKey: 'game.chess_resign_confirm_yes',
		onConfirm: () => { given++; },
	});
	const dialog = document.getElementById('game-dialog') as HTMLDialogElement;
	assert.equal(dialog.querySelector('h2')!.textContent, 'Resign the match?');
	const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('.dialog-buttons button')];
	assert.deepEqual(buttons.map(button => button.textContent), ['Cancel', 'Resign']);
	assert.equal(dialog.querySelector('button'), buttons[0], 'native focus lands there at once, with no timer to wait for');
	await new Promise(resolve => setTimeout(resolve, 80));
	assert.equal(document.activeElement, buttons[0]);
	buttons[1].click();
	assert.equal(given, 1);
	buttons[0].click();
	assert.equal(dialog.open, false);
	assert.equal(given, 1);
});
