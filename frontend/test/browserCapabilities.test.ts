import test from 'node:test';
import assert from 'node:assert/strict';
import { prefersTouchInteraction, speechYieldsToFocus, touchWording } from '../src/browserCapabilities.js';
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

test('a line with a wording for touch takes it on a touch screen only, and any other line stays as it is', () => {
	const texts: Record<string, string> = { drew: 'Enter plays {card}', drew_touch: 'play {card}', kept: 'kept' };
	const say = touchWording((key, vars) => texts[key]?.replace('{card}', vars?.card) ?? key);
	const before = window.matchMedia;
	try {
		for (const coarse of [false, true]) {
			window.matchMedia = (query => ({ matches: coarse && query === '(pointer: coarse)' })) as typeof window.matchMedia;
			assert.equal(say('drew', { card: 'five' }), coarse ? 'play five' : 'Enter plays five');
			assert.equal(say('kept'), 'kept');
			assert.equal(say('missing'), 'missing', 'the caller sees that there is no text');
		}
	} finally { window.matchMedia = before; }
});
