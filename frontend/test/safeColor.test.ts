import test from 'node:test';
import assert from 'node:assert/strict';
import { NEUTRAL_COLOR, safeCssColor } from '../src/safeColor.js';

// Regression: seat, player and group colours come from the game state, which an uploaded package
// shapes, and were written into `style` as they arrived. `escapeHtml` stops markup, not CSS: a
// "colour" of `url(//evil.example/p.png)` made every client at the table fetch a foreign address,
// and `red;position:fixed;...` added declarations of its own.

test('hexadecimal colours and plain colour words pass unchanged', () => {
	for (const color of ['#abc', '#ABCD', '#e53935', '#1E88E5', '#11223344', 'red', 'lightblue', 'DarkBlue']) {
		assert.equal(safeCssColor(color), color);
	}
});

test('anything that is not a plain colour becomes the neutral fallback', () => {
	const refused = [
		'url(//evil.example/p.png)',
		'red;position:fixed;inset:0',
		'red !important',
		'#12', '#12345', '#1234567', '#xyzxyz', '#e53935 ',
		'rgb(1,2,3)', 'var(--x)', 'expression(alert(1))',
		'"><img src=x onerror=alert(1)>',
		'red/**/', 'a'.repeat(33), 'ab', '',
	];
	for (const color of refused) assert.equal(safeCssColor(color), NEUTRAL_COLOR, `accepted ${JSON.stringify(color)}`);
	assert.equal(safeCssColor(undefined), NEUTRAL_COLOR);
	assert.equal(safeCssColor(null), NEUTRAL_COLOR);
});

test('a caller chooses its own fallback, including none at all', () => {
	assert.equal(safeCssColor('url(x)', '#607d8b'), '#607d8b');
	assert.equal(safeCssColor(undefined, ''), '');
});
