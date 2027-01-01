import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * app.ts is the game page's coordinator: it builds the parts below and hands each what it needs
 * from the rest. That only stays true while a part can be read on its own, so a part never
 * reaches back into the coordinator or sideways into another part.
 */

const SRC = join(import.meta.dirname, '..', 'src');

const PARTS = [
	'boardAudio', 'boardConnection', 'boardModals', 'boardPanels', 'boardShortcuts',
	'propertyDialogs', 'propertySquareLabel', 'tableExit', 'tableRoom', 'turnCommands',
];

/** The modules a source file imports, as written ("./x.js"), type-only imports included. */
function importsOf(source: string): string[] {
	return [...source.matchAll(/\bfrom\s+'([^']+)'|\bimport\(\s*'([^']+)'\s*\)|^import\s+'([^']+)'/gm)]
		.map(match => match[1] ?? match[2] ?? match[3]);
}

function sourceFiles(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
		entry.isDirectory() ? sourceFiles(join(directory, entry.name))
			: entry.name.endsWith('.ts') ? [join(directory, entry.name)] : []);
}

test('the coordinator builds every part', () => {
	const imported = importsOf(readFileSync(join(SRC, 'app.ts'), 'utf8'));
	for (const part of PARTS) assert.ok(imported.includes(`./${part}.js`), `app.ts imports ${part}`);
});

test('no part imports another part', () => {
	for (const part of PARTS) {
		const imported = importsOf(readFileSync(join(SRC, `${part}.ts`), 'utf8'));
		const others = PARTS.filter(other => other !== part && imported.includes(`./${other}.js`));
		assert.deepEqual(others, [], `${part} stands on its own`);
	}
});

test('nothing imports the coordinator', () => {
	const importers = sourceFiles(SRC).filter(file =>
		importsOf(readFileSync(file, 'utf8')).some(name => /(^|\/)app\.js$/.test(name)));
	assert.deepEqual(importers, []);
});
