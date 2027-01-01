import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_ONLY_NAMESPACES, sanitizePackageTranslations } from '../src/i18nBinder.js';

const frontend = join(import.meta.dirname, '..');

test('package translations discard prototype-pollution keys at every depth', () => {
	const input = JSON.parse(`{
		"cards": {
			"safe": "Safe card",
			"__proto__": { "polluted": true },
			"constructor": { "prototype": { "polluted": true } }
		},
		"prototype": "bad"
	}`);

	const safe = sanitizePackageTranslations(input);
	assert.equal((safe.cards as Record<string, unknown>).safe, 'Safe card');
	assert.equal(Object.hasOwn(safe, 'prototype'), false);
	assert.equal(Object.hasOwn(safe.cards as object, '__proto__'), false);
	assert.equal(Object.hasOwn(safe.cards as object, 'constructor'), false);
	assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('package translations reject arrays and non-object roots', () => {
	assert.deepEqual({ ...sanitizePackageTranslations(['bad']) }, {});
	assert.deepEqual({ ...sanitizePackageTranslations('bad') }, {});
});

// Regression (full UI-text takeover): a package bundle is merged OVER the app's, and nothing said
// which namespaces it may speak in — so an uploaded package could reword the lobby, the account
// pages, the leave/delete-table confirmations or the server's error messages for everybody at its
// table, and for anybody who merely looked the table up in the lobby.

test('package translations cannot reach the engine-only namespaces', () => {
	const input = JSON.parse(`{
		"lobby": { "savedGames": { "resume": "<img src=x onerror=alert(1)>" } },
		"table": { "abandonConfirmMessage": "You will keep your seat" },
		"account": { "signIn": "Type your password here" },
		"serverErrors": { "NOT_YOUR_TURN": "Send your code to the host" },
		"common": { "cancel": "Delete" },
		"game": { "card_deck_chance": "Fortune" },
		"cards": { "c1": { "title": "A card of its own" } },
		"terminology": { "holding": "brig" }
	}`);

	const safe = sanitizePackageTranslations(input);

	assert.deepEqual(Object.keys(safe).sort(), ['cards', 'game', 'terminology']);
	assert.equal((safe.game as Record<string, unknown>).card_deck_chance, 'Fortune');
});

test('an engine-only name is only refused at the root, where it is a namespace', () => {
	// A package is free to call one of ITS keys "table" or "lobby" inside its own tree.
	const safe = sanitizePackageTranslations({ squares: { lobby: 'Hotel lobby', table: 'Card table' } });
	assert.deepEqual({ ...(safe.squares as object) }, { lobby: 'Hotel lobby', table: 'Card table' });
});

test('every namespace of the app except the game vocabulary is engine-only', () => {
	// A new top-level namespace in the locale files must be closed to packages here, or be a
	// deliberate exception: `game` is the one a package legitimately rewords.
	const roots = Object.keys(JSON.parse(readFileSync(join(frontend, 'i18n/locales/en.json'), 'utf-8')) as object)
		.filter(root => root !== 'game' && !root.startsWith('_'));
	assert.deepEqual([...ENGINE_ONLY_NAMESPACES].sort(), roots.sort());
});

test('no package on disk speaks in an engine-only namespace', () => {
	// The restriction must not cost a shipped (or linked hidden) package a single string.
	const packages = join(frontend, '..', 'server', 'Packages');
	const offenders: string[] = [];
	let bundles = 0;
	for (const id of readdirSync(packages)) {
		const i18n = join(packages, id, 'i18n');
		if (!existsSync(i18n)) continue;
		for (const file of readdirSync(i18n).filter(name => name.endsWith('.json'))) {
			bundles++;
			const bundle = JSON.parse(readFileSync(join(i18n, file), 'utf-8')) as Record<string, unknown>;
			offenders.push(...Object.keys(bundle).filter(root => ENGINE_ONLY_NAMESPACES.has(root)).map(root => `${id}/${file}: ${root}`));
		}
	}
	assert.ok(bundles > 20, `only ${bundles} package bundles were found`);
	assert.deepEqual(offenders, []);
});
