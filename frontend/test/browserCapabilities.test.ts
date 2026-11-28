import test from 'node:test';
import assert from 'node:assert/strict';
import { prefersTouchInteraction } from '../src/browserCapabilities.js';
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