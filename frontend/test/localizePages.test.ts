import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { localizePages, flatten, localePath, DEFAULT_LOCALE, LOCALES } =
	require('../localizePages.js') as typeof import('../localizePages.js');

const root = join(import.meta.dirname, '..');

/** Builds the pages into a throwaway directory from real sources, unless overridden. */
function build(overrides: {
	indexHtml?: string;
	privacyHtml?: string | null;
	locales?: Record<string, unknown>;
} = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'corro-localize-'));
	const srcDir = join(dir, 'src');
	const distDir = join(dir, 'dist');
	const localesDir = join(dir, 'locales');
	[srcDir, distDir, localesDir].forEach(d => mkdirSync(d, { recursive: true }));

	writeFileSync(join(srcDir, 'index.html'),
		overrides.indexHtml ?? readFileSync(join(root, 'src/index.html'), 'utf-8'));
	// A focused index override should not unexpectedly require every key referenced by the other
	// public page. Baseline builds include the real privacy page; tests can also override it.
	const privacyHtml = overrides.privacyHtml === null || (overrides.indexHtml && overrides.privacyHtml === undefined)
		? null
		: overrides.privacyHtml ?? readFileSync(join(root, 'src/privacy.html'), 'utf-8');
	if (privacyHtml !== null) writeFileSync(join(srcDir, 'privacy.html'), privacyHtml);
	for (const locale of LOCALES) {
		writeFileSync(join(localesDir, `${locale}.json`), JSON.stringify(
			overrides.locales?.[locale] ?? JSON.parse(readFileSync(join(root, `i18n/locales/${locale}.json`), 'utf-8'))));
	}

	localizePages({ srcDir, distDir, localesDir });
	return {
		read: (file: string) => readFileSync(join(distDir, file), 'utf-8'),
		exists: (file: string) => existsSync(join(distDir, file)),
	};
}

test('the default language is served at the root and Spanish from its own path', () => {
	const out = build();

	assert.match(out.read('index.html'), /<html lang="en"/);
	assert.match(out.read('es/index.html'), /<html lang="es"/);
	assert.match(out.read('privacy/index.html'), /<html lang="en"/);
	assert.match(out.read('es/privacy/index.html'), /<html lang="es"/);
});

test('the Spanish page carries Spanish copy, not the English fallback it was built from', () => {
	const out = build();
	const spanish = out.read('es/index.html');
	const english = out.read('index.html');

	const strings = flatten(JSON.parse(readFileSync(join(root, 'i18n/locales/es.json'), 'utf-8')));
	const englishStrings = flatten(JSON.parse(readFileSync(join(root, 'i18n/locales/en.json'), 'utf-8')));
	// A key whose two languages genuinely differ, so the assertion cannot pass by coincidence.
	// Read from the locale files rather than spelled out here: the copy is the product's to
	// reword, and a test that pins the words breaks every time somebody improves them.
	assert.notEqual(strings['lobby.createGame'], undefined);
	assert.notEqual(strings['lobby.createGame'], englishStrings['lobby.createGame']);
	assert.match(spanish, new RegExp(strings['lobby.createGame'] as string));
	assert.doesNotMatch(spanish, new RegExp(englishStrings['lobby.createGame'] as string));
	// …and the English page is untouched by the Spanish pass.
	assert.match(english, new RegExp(englishStrings['lobby.createGame'] as string));
});

test('translated attributes are applied too, not just element text', () => {
	// aria-labels are the ones a screen-reader user actually hears; leaving them English while
	// the visible text is Spanish is the worst of both.
	const out = build();
	const spanish = out.read('es/index.html');
	const strings = flatten(JSON.parse(readFileSync(join(root, 'i18n/locales/es.json'), 'utf-8')));

	assert.match(spanish, new RegExp(`aria-label="${strings['language.selectLabel'] as string}"`));
});

test('copy that waited for the locale is revealed, since there is nothing left to wait for', () => {
	const out = build({
		indexHtml: '<html><head><title>t</title></head><body>'
			+ '<p data-i18n="lobby.createGame" data-i18n-defer hidden>Create New Game</p></body></html>',
	});

	const spanish = out.read('es/index.html');
	assert.doesNotMatch(spanish, /data-i18n-defer/);
	assert.doesNotMatch(spanish, /hidden/);
});

test('every language version cross-links the others, including an x-default', () => {
	const out = build();

	for (const file of ['index.html', 'es/index.html']) {
		const html = out.read(file);
		for (const locale of LOCALES) {
			assert.match(html, new RegExp(`hreflang="${locale}" href="${localePath(locale)}"`),
				`${file} does not point at ${locale}`);
		}
		assert.match(html, new RegExp(`hreflang="x-default" href="${localePath(DEFAULT_LOCALE)}"`),
			`${file} declares no x-default`);
	}

	for (const file of ['privacy/index.html', 'es/privacy/index.html']) {
		const html = out.read(file);
		for (const locale of LOCALES) {
			assert.match(html, new RegExp(`hreflang="${locale}" href="${localePath(locale, 'privacy')}"`),
				`${file} does not point at the ${locale} privacy page`);
		}
		assert.match(html,
			new RegExp(`hreflang="x-default" href="${localePath(DEFAULT_LOCALE, 'privacy')}"`));
	}
});

/** The redirect script named by `page`, with what the build told it. */
function redirectTag(html: string): string | undefined {
	return /<script\b[^>]*\bsrc="\/languageRedirect\.js"[^>]*>/.exec(html)?.[0];
}

test('only the default page redirects, through a script file of its own', () => {
	const out = build();

	// A crawler sends no cookie, so it always reaches the page it asked for and can index it.
	const lobby = redirectTag(out.read('index.html'));
	assert.ok(lobby, 'the default lobby no longer redirects to the saved language');
	assert.match(lobby, /data-default-locale="en"/);
	assert.match(lobby, new RegExp(`data-locales="${LOCALES.join(',')}"`));
	assert.match(lobby, /data-route=""/);
	// Classic and first in <head>: it must run before anything is painted.
	assert.doesNotMatch(lobby, /\b(type="module"|defer|async)\b/);
	assert.match(out.read('index.html'), /<head>\s*<script\b[^>]*languageRedirect/);
	// The Spanish page must NOT redirect: two pages bouncing at each other is an infinite loop.
	assert.equal(redirectTag(out.read('es/index.html')), undefined);
	assert.match(redirectTag(out.read('privacy/index.html')) ?? '', /data-route="privacy"/);
	assert.equal(redirectTag(out.read('es/privacy/index.html')), undefined);
});

test('no built page carries an inline script, style or event handler', () => {
	// Regression: the build wrote the redirect INLINE into the default pages, which the site's
	// Content-Security-Policy (script-src 'self', no inline allowance) refuses to run.
	const out = build();
	for (const file of ['index.html', 'es/index.html', 'privacy/index.html', 'es/privacy/index.html']) {
		const html = out.read(file);
		const inline = [...html.matchAll(/<script\b([^>]*)>/g)].filter(([, attributes]) => !/\bsrc=/.test(attributes));
		assert.deepEqual(inline.map(([tag]) => tag), [], `${file} has an inline script`);
		assert.doesNotMatch(html, /<style\b/, `${file} has an inline stylesheet`);
		assert.doesNotMatch(html, /<[^>]+\sstyle\s*=/, `${file} has an inline style attribute`);
		assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=/, `${file} has an inline event handler`);
	}
});

/** Runs the redirect script as a page would, and reports where it sent the player (or null). */
function redirectFrom(options: { cookie: string; browserLanguage: string; route?: string; search?: string; hash?: string }): string | null {
	const source = ts.transpileModule(readFileSync(join(root, 'src/languageRedirect.ts'), 'utf-8'),
		{ compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
	assert.doesNotMatch(source, /^\s*(import|export)\b/m, 'the redirect compiles to a module, which runs after the first paint');
	let target: string | null = null;
	const document = {
		cookie: options.cookie,
		currentScript: { dataset: { defaultLocale: DEFAULT_LOCALE, locales: LOCALES.join(','), route: options.route ?? '' } },
	};
	const location = { search: options.search ?? '', hash: options.hash ?? '', replace: (url: string) => { target = url; } };
	// eslint-disable-next-line @typescript-eslint/no-implied-eval -- the test plays the browser loading a script file
	new Function('document', 'navigator', 'location', source)(document, { language: options.browserLanguage }, location);
	return target;
}

test('the redirect prefers the saved language, then the browser, and only goes where a page exists', () => {
	assert.equal(redirectFrom({ cookie: 'corro_language=es', browserLanguage: 'en-US' }), '/es/');
	assert.equal(redirectFrom({ cookie: '', browserLanguage: 'es-ES' }), '/es/');
	// The saved choice wins over the browser: a Spanish browser that chose English stays.
	assert.equal(redirectFrom({ cookie: 'corro_language=en', browserLanguage: 'es-ES' }), null);
	assert.equal(redirectFrom({ cookie: '', browserLanguage: 'en-GB' }), null);
	assert.equal(redirectFrom({ cookie: '', browserLanguage: 'fr-FR' }), null, 'there is no /fr/ to go to');
	// A cookie is player-controlled text: it only ever selects one of the built locales.
	assert.equal(redirectFrom({ cookie: 'corro_language=%2F%2Fevil.example', browserLanguage: 'en' }), null);
});

test('the redirect keeps the route, the query and the fragment', () => {
	assert.equal(redirectFrom({ cookie: 'corro_language=es', browserLanguage: 'en', route: 'privacy' }), '/es/privacy/');
	assert.equal(redirectFrom({ cookie: 'corro_language=es', browserLanguage: 'en', search: '?code=ABCD', hash: '#join' }),
		'/es/?code=ABCD#join');
});

test('the subdirectory page resolves its assets and its board link from the site root', () => {
	// Without this, /es/ would ask for /es/dist/app.js and /es/board.html — neither exists.
	const out = build();

	assert.match(out.read('es/index.html'), /<base href="\/">/);
	assert.doesNotMatch(out.read('index.html'), /<base href/);
	assert.match(out.read('privacy/index.html'), /<base href="\/">/);
	assert.match(out.read('es/privacy/index.html'), /<base href="\/">/);
});

test('the privacy page is translated and keeps its lobby link on the canonical route', () => {
	const out = build();
	const english = out.read('privacy/index.html');
	const spanish = out.read('es/privacy/index.html');

	assert.match(english, /Privacy notice/);
	assert.match(spanish, /Aviso de privacidad/);
	// Switching language is the shared control now (languageSelector.ts), which knows its own
	// routes — the build only has to point "back to the lobby" at the right lobby.
	assert.match(english, /data-locale-home[^>]*href="\/"/);
	assert.match(spanish, /data-locale-home[^>]*href="\/es\/"/);
	assert.doesNotMatch(english, /data-locale-link/, 'the per-locale links are gone');
});

test('a key missing from one language fails the build instead of shipping half a page', () => {
	// The whole point of generating this: drift becomes a red build, not a page that is
	// English in the places somebody forgot.
	assert.throws(
		() => build({
			indexHtml: '<html><head><title>t</title></head><body><p data-i18n="nope.missing">x</p></body></html>',
			locales: { en: { nope: { missing: 'x' } }, es: {} },
		}),
		/missing from es\.json: nope\.missing/);
});
