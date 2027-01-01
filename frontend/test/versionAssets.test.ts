import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const { versionAssets, VERSION_FILE } = createRequire(import.meta.url)('../versionAssets.js') as
	{ versionAssets(distDir: string): string; VERSION_FILE: string };

const PAGE = `<html><head>
<link rel="icon" href="assets/brand/icon.svg">
<link rel="stylesheet" href="css/theme.css" />
<link rel="stylesheet" href="https://elsewhere.example/other.css">
</head><body><a href="/privacy/">Privacy</a>
<script src="libs/lib.min.js"></script><script type="module" src="app.js"></script></body></html>`;

function dist(changes: Record<string, string> = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'corro-version-'));
	const files: Record<string, string> = {
		'board.html': PAGE,
		'es/index.html': PAGE,
		'css/theme.css': 'body {}',
		'libs/lib.min.js': 'var lib;',
		'i18n/locales/en.json': '{}',
		'app.js': "import { a } from './a.js';\nimport {\n\tb,\n} from './lobby/b.js';\nawait import('./later.js');",
		'a.js': "export * from './lobby/b.js';",
		'lobby/b.js': "import '../side.js';\nimport { a } from '../a.js';",
		'side.js': '', 'later.js': '',
		...changes,
	};
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), text);
	}
	const version = versionAssets(dir);
	return { version, read: (name: string) => readFileSync(join(dir, name), 'utf-8') };
}

test('a page names its own scripts and styles by version, and nothing else', () => {
	const { version, read } = dist();
	assert.match(version, /^[0-9a-f]{16}$/);
	assert.equal(read(VERSION_FILE), version, 'left for the server');
	for (const page of ['board.html', 'es/index.html']) {
		const html = read(page);
		for (const own of ['css/theme.css', 'libs/lib.min.js', 'app.js']) {
			assert.ok(html.includes(`"v/${version}/${own}"`), own);
			assert.ok(!html.includes(`"${own}"`), `${own} has no second address, which would load it twice`);
		}
		for (const other of ['assets/brand/icon.svg', 'https://elsewhere.example/other.css', '/privacy/']) {
			assert.ok(html.includes(`"${other}"`), other);
		}
	}
});

test('a page announces every module it runs and its strings, but not what is loaded on demand', () => {
	const { version, read } = dist();
	const html = read('board.html');
	const ahead = [...html.matchAll(/rel="modulepreload" href="v\/[^/]+\/([^"]+)"/g)].map(match => match[1]);
	assert.deepEqual(ahead.sort(), ['a.js', 'app.js', 'lobby/b.js', 'side.js']);
	assert.ok(html.includes(`<link rel="preload" as="fetch" crossorigin="anonymous" href="v/${version}/i18n/locales/en.json">`));
});

test('the version is that of the content: the same files keep it, any change moves it', () => {
	const { version } = dist();
	assert.equal(dist().version, version);
	for (const changed of ['side.js', 'css/theme.css', 'i18n/locales/en.json']) {
		assert.notEqual(dist({ [changed]: '/* changed */' }).version, version, changed);
	}
});
