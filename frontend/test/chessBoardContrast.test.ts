import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The coordinate letters are aria-hidden, which keeps them out of Axe's contrast rule, so the two
 * square colours and their inks are measured here, straight from the stylesheet.
 */

const css = readFileSync(new URL('../css/chess-board.css', import.meta.url), 'utf8');
const AA = 4.5;
type Rgb = number[];

function tokens(selector: string): Record<string, Rgb> {
	const block = css.slice(css.indexOf(`\n${selector} {`)).split('}')[0];
	return Object.fromEntries([...block.matchAll(/--chess-([\w-]+): #(\w{6});/g)].map(([, name, hex]) =>
		[name, [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16))]));
}

function luminance(colour: Rgb): number {
	const [r, g, b] = colour.map(channel => {
		const c = channel / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (light + 0.05) / (dark + 0.05);
}

for (const [theme, selector] of [['light', '.chess-board'], ['dark', '[data-theme="dark"] .chess-board']]) {
	test(`coordinates read on both squares, plain and just moved from, in the ${theme} theme`, () => {
		const colours = tokens(selector);
		const tint = Number(/color-mix\(in srgb, var\(--chess-last\) (\d+)%, var\(--square\)\)/.exec(css)![1]) / 100;
		for (const side of ['light', 'dark']) {
			const square = colours[side];
			const ink = colours[`ink-on-${side}`];
			assert.ok(contrast(ink, square) >= AA, `${side} square: ${contrast(ink, square).toFixed(2)}`);
			const last = square.map((channel, i) => colours.last[i] * tint + channel * (1 - tint));
			assert.ok(contrast(ink, last) >= AA, `${side} square of the last move: ${contrast(ink, last).toFixed(2)}`);
		}
	});
}

test('on a square repainted or framed by a mark, the label stands on the plain square colour', () => {
	const rule = /:is\(([^{]*)\)\s*> :is\(\.chess-square__rank, \.chess-square__file\) \{([^}]*)\}/.exec(css);
	assert.ok(rule);
	for (const mark of ['--held', '--check', '.focused', ':focus-visible']) assert.ok(rule[1].includes(mark), mark);
	assert.match(rule[2], /background: var\(--square\);/);
});
