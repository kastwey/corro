import test from 'node:test';
import assert from 'node:assert/strict';
import { prefersTouchInteraction, speechYieldsToFocus } from '../src/browserCapabilities.js';
import { setupDom } from './helpers/dom.js';

test('touch guidance requires a coarse primary pointer, not a narrow viewport', () => {
	const { window } = setupDom();
	Object.defineProperty(window, 'innerWidth', { value: 390 });
	assert.equal(prefersTouchInteraction(window.document), false, 'missing media queries are safe');
	let coarse = false;
	window.matchMedia = query => ({ matches: query === '(pointer: coarse)' && coarse }) as MediaQueryList;
	assert.equal(prefersTouchInteraction(window.document), false, 'a narrow desktop still gets desktop guidance');
	coarse = true;
	assert.equal(prefersTouchInteraction(window.document), true);
	assert.equal(prefersTouchInteraction(window.document.implementation.createHTMLDocument()), false);
});
test('speech yields to focus on a touch screen and on a Mac, and nowhere else', () => {
	const on = (coarse: boolean, navigator: object) =>
		speechYieldsToFocus({ defaultView: { matchMedia: () => ({ matches: coarse }), navigator } } as unknown as Document);
	assert.equal(on(true, { platform: 'iPhone' }), true);
	assert.equal(on(false, { platform: 'MacIntel' }), true, 'Safari');
	assert.equal(on(false, { platform: 'MacIntel', userAgentData: { platform: 'macOS' } }), true, 'Chrome');
	assert.equal(on(false, { platform: 'Win32', userAgentData: { platform: 'Windows' } }), false, 'JAWS and NVDA');
	assert.equal(on(false, { platform: 'Linux x86_64' }), false);
});
