import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { initSoundUnlock } from '../src/soundUnlockButton.js';

before(() => {
	setupDom();
	installFakeI18next('en');
});

test('the button is there only while the browser keeps the page silent', t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let pressed = 0;
	const show = initSoundUnlock(document.body, () => { pressed++; });
	const button = document.getElementById('sound-unlock') as HTMLButtonElement;
	assert.equal(button.hidden, true);
	assert.equal(button.getAttribute('aria-label'), 'Enable sound (blocked by your browser)');
	assert.equal(button.title, button.getAttribute('aria-label'));
	assert.equal(button.querySelector('svg')!.getAttribute('aria-hidden'), 'true');

	show(true);
	assert.equal(button.hidden, false);
	show(false);
	assert.equal(button.hidden, false, 'the click of the touch that unlocked it is still to come');
	button.click();
	assert.equal(pressed, 1);
	t.mock.timers.tick(400);
	assert.equal(button.hidden, true);

	show(false);
	show(true);
	t.mock.timers.tick(400);
	assert.equal(button.hidden, false, 'needed again meanwhile');
});
