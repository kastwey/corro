import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** AGENTS.md: the DOM order is the visual order. What would make them differ is refused here. */

const root = join(import.meta.dirname, '..');
const files = (folder: string, end: RegExp) => readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
	.filter(name => end.test(name)).map(name => join(folder, name));
const offenders = (names: string[], pattern: RegExp) => names.flatMap(name =>
	readFileSync(join(root, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
		.filter(line => pattern.test(line)).map(line => `${name}: ${line.trim()}`));

test('no stylesheet paints things in another order than the page has them', () => {
	const css = [...files('css', /\.css$/), 'styles.css'];
	assert.ok(css.length > 20);
	assert.deepEqual(offenders(css, /(^|[\s;{])order\s*:|\b(row|column|wrap)-reverse\b|(^|[\s;{])direction\s*:/), []);
});

test('nothing jumps the queue of the Tab key', () => {
	const pages = [...files('src', /\.(ts|html)$/)];
	assert.deepEqual(offenders(pages, /tab-?index\s*(=|',)\s*["']?[1-9]/i), []);
});

test('a menu is put in the page only by placeMenu', () => {
	const makers = files('src', /\.ts$/).filter(name => /setAttribute\('role', 'menu'\)/.test(readFileSync(join(root, name), 'utf8')));
	assert.deepEqual(makers.filter(name => !/placeMenu\(menu, /.test(readFileSync(join(root, name), 'utf8'))), []);
});
