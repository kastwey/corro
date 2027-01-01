import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/**
 * Where each page's language comes from, and why the two differ.
 *
 * The LOBBY is built once per language and served already translated, so its language is a fact
 * of the served document — guessing it again in the browser could contradict the text on screen.
 * The BOARD is still translated at runtime (it carries five translatable attributes and a private
 * session URL), so it resolves the language itself before the first paint: a screen reader picks
 * its voice from <html lang>, and it must not be wrong even briefly.
 */

const root = join(import.meta.dirname, '..');
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf-8');
const headOf = (page: string) => {
	const html = read(page);
	return html.slice(0, html.indexOf('</head>'));
};

/** Runs a classic pre-paint script the way a page does, against the globals it is handed. */
function runClassicScript(file: string, globals: Record<string, unknown>): void {
	const source = ts.transpileModule(read(file), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
	assert.doesNotMatch(source, /^\s*(import|export)\b/m, `${file} compiles to a module, which would not block rendering`);
	// eslint-disable-next-line @typescript-eslint/no-implied-eval -- the test plays the browser loading a script file
	new Function(...Object.keys(globals), source)(...Object.values(globals));
}

function boardLanguage(cookie: string, browserLanguage: string): string {
	const document = { cookie, documentElement: { lang: 'en' } };
	runClassicScript('src/languageBeforePaint.ts', { document, navigator: { language: browserLanguage } });
	return document.documentElement.lang;
}

test('the board resolves the language before its first paint, with a render-blocking script', () => {
	const head = headOf('src/board.html');

	// A classic script in <head>, before the stylesheets: it blocks rendering. A module, `defer`
	// or `async` would run after the first paint, which is the whole problem being avoided.
	const tag = /<script\b[^>]*\bsrc="languageBeforePaint\.js"[^>]*>/.exec(head)?.[0];
	assert.ok(tag, 'the board never loads its pre-paint language script');
	assert.doesNotMatch(tag, /\b(type="module"|defer|async)\b/, 'the pre-paint script no longer blocks rendering');
	assert.ok(head.indexOf(tag) < head.indexOf('rel="stylesheet"'), 'the pre-paint script comes after the stylesheets');
});

test('no page carries an inline script: the Content-Security-Policy would refuse to run it', () => {
	// Regression: the board resolved its language in an inline <script>, which `script-src 'self'`
	// blocks — the page would have kept lang="en" until the strings arrived.
	for (const page of ['src/board.html', 'src/index.html', 'src/privacy.html', 'src/gallery.html']) {
		const inline = [...read(page).matchAll(/<script\b([^>]*)>/g)].filter(([, attributes]) => !/\bsrc=/.test(attributes));
		assert.deepEqual(inline.map(([tag]) => tag), [], `${page} has an inline script`);
		// The same policy refuses inline event handlers, and AGENTS.md refuses inline styles.
		assert.doesNotMatch(read(page), /<style\b/, `${page} has an inline stylesheet`);
		assert.doesNotMatch(read(page), /<[^>]+\sstyle\s*=/, `${page} has an inline style attribute`);
		assert.doesNotMatch(read(page), /<[^>]+\son[a-z]+\s*=/, `${page} has an inline event handler`);
	}
});

test('the board prefers the saved choice over the browser locale, and validates it', () => {
	// The cookie is the player's explicit choice; navigator.language is only the fallback, so an
	// English browser with Spanish selected must still start in Spanish.
	assert.equal(boardLanguage('corro_language=es', 'en-US'), 'es');
	assert.equal(boardLanguage('theme=dark; corro_language=en', 'es-ES'), 'en');
	assert.equal(boardLanguage('', 'es-ES'), 'es');
	assert.equal(boardLanguage('', 'fr-FR'), 'en');
	assert.equal(boardLanguage('corro_language=%3Cscript%3E', 'es-ES'), 'es', 'the board does not validate the cookie');
});

test('a failure in the board script never blocks the page', () => {
	// Cookies can throw in a sandboxed context. The page must still render; the binder re-applies
	// the language once the strings arrive.
	const document = { get cookie(): string { throw new Error('sandboxed'); }, documentElement: { lang: 'en' } };
	assert.doesNotThrow(() => runClassicScript('src/languageBeforePaint.ts', { document, navigator: { language: 'es' } }));
	assert.equal(document.documentElement.lang, 'en');
});

test('the gallery applies the stored theme before its first paint, from a file of its own', () => {
	const head = headOf('src/gallery.html');
	assert.match(head, /<script src="gallery\/themeBeforePaint\.js"><\/script>/);

	const themeFor = (stored: string | null, prefersDark: boolean): string | undefined => {
		const attributes: Record<string, string> = {};
		runClassicScript('src/gallery/themeBeforePaint.ts', {
			localStorage: { getItem: () => stored },
			window: { matchMedia: () => ({ matches: prefersDark }) },
			document: { documentElement: { setAttribute: (name: string, value: string) => { attributes[name] = value; } } },
		});
		return attributes['data-theme'];
	};
	assert.equal(themeFor('dark', false), 'dark');
	assert.equal(themeFor('light', true), 'light');
	assert.equal(themeFor(null, true), 'dark');
	assert.equal(themeFor('<b>', false), 'light');
});

test('the lobby does NOT guess: it is served already translated', () => {
	// Having both would be a contradiction waiting to happen — the script would set lang from the
	// browser while the served text is whatever language that build produced.
	assert.doesNotMatch(headOf('src/index.html'), /corro_language/,
		'the lobby still guesses a language it is already served with');
});

test('the binder trusts the page it is running on above any other signal', () => {
	const binder = read('src/i18nBinder.ts');
	const detect = binder.slice(binder.indexOf('private detectInitialLanguage'));

	// A pre-translated page declares its language; re-detecting from the cookie or the browser
	// could disagree with the text already on screen and re-translate a correct page.
	assert.ok(detect.indexOf('documentElement.lang') < detect.indexOf('getLanguageFromCookie'),
		'the binder consults the cookie before the page it is on');
});

test('the locales are fetched in parallel, so runtime translation stays short', () => {
	// Sequential awaits made the wait the SUM of both files while only one was needed to paint.
	assert.match(read('src/i18nBinder.ts'), /Promise\.all\(this\.config\.supportedLanguages\.map/,
		'locale files are still fetched one after another');
});
