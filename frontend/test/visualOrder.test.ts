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

/** Grid areas paint a section wherever its name is, so their order is compared with the order in which
 *  the source writes the sections: B may not be wholly above A, nor to its left in the same rows, when
 *  the page has A first. */
test('no grid area paints a section before the ones the page has first', () => {
	const sources = files('src', /\.(ts|html)$/).map(name => readFileSync(join(root, name), 'utf8'));
	// The last place: a file may give a section its class again before the code that builds it.
	const writtenAt = (source: string, name: string) =>
		[...source.matchAll(new RegExp(`class(?:Name)?\\s*=\\s*["'][^"']*(?<![\\w-])${name}(?![\\w-])`, 'g'))].at(-1)?.index ?? -1;
	const faults: string[] = [];
	let grids = 0;
	for (const sheet of files('css', /\.css$/)) {
		const rules = [...readFileSync(join(root, sheet), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
		const sections = rules.flatMap(([, selector, body]) => {
			const area = /(?:^|[\s;])grid-area\s*:\s*([\w-]+)\s*;/.exec(body)?.[1];
			return area ? selector.split(',').map(one => ({ area, name: /\.([\w-]+)\s*$/.exec(one)![1] })) : [];
		});
		for (const [, selector, body] of rules) {
			const template = /grid-template-areas\s*:([^;]+);/.exec(body)?.[1];
			if (!template) continue;
			grids++;
			const cells = [...template.matchAll(/"([^"]+)"/g)].flatMap(([, row], y) =>
				row.trim().split(/\s+/).map((area, x) => ({ area, x, y })));
			const placed = sections.filter(section => cells.some(cell => cell.area === section.area));
			const source = sources.find(text => placed.every(section => writtenAt(text, section.name) >= 0));
			assert.ok(source && placed.length > 1, `${sheet}: the source of ${selector.trim()} is not found`);
			const box = (area: string) => {
				const own = cells.filter(cell => cell.area === area);
				const span = (axis: 'x' | 'y') => [Math.min(...own.map(cell => cell[axis])), Math.max(...own.map(cell => cell[axis]))];
				return { x: span('x'), y: span('y') };
			};
			placed.sort((a, b) => writtenAt(source, a.name) - writtenAt(source, b.name));
			placed.forEach((first, i) => placed.slice(i + 1).forEach(later => {
				const a = box(first.area), b = box(later.area);
				if (b.y[1] < a.y[0] || (b.x[1] < a.x[0] && b.y[0] <= a.y[1])) {
					faults.push(`${sheet}: ${selector.trim()} paints .${later.name} before .${first.name}`);
				}
			}));
		}
	}
	assert.ok(grids > 3);
	assert.deepEqual(faults, []);
});
