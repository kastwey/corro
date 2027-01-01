// localizePages.js — emit pre-translated public pages in every supported language.
//
// The lobby shipped English text with `data-i18n` keys and let the browser swap all 81 strings
// once the locale files had been fetched. A Spanish player therefore read an English page and
// watched it change; worse, a screen reader could start reading it that way. The swap can never
// happen before the first paint, because the strings are fetched and the app is an ES module —
// both run after the browser has painted.
//
// So the page is translated HERE, at build time, and served already correct. Two consequences
// beyond the flicker:
//
//   * `/es/` is a real URL a search engine can index. Serving both languages from one URL keyed
//     on a cookie cannot be indexed at all: crawlers send no cookies, so only English would ever
//     be seen. `hreflang` then tells the engine which version belongs to whom.
//   * The output is GENERATED, never authored. Nobody maintains a second copy of the strings:
//     they come from the same locale files the translation-parity tests already guard, and
//     dist/ is rebuilt from scratch every time.
//
// The board is deliberately NOT localized this way: it carries five translatable attributes (one
// of them already deferred until the locale lands), its URL is a private game session that must
// not be indexed at all, and giving it per-language paths would mean rewriting every link to it.

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

/** The default language, served at `/` and advertised as hreflang's x-default. */
const DEFAULT_LOCALE = 'en';
const LOCALES = ['en', 'es'];
/** The compiled src/languageRedirect.ts, as the default-language pages name it. */
const REDIRECT_SCRIPT = 'languageRedirect.js';
const LOCALIZED_PAGES = [
	{ source: 'index.html', route: '' },
	{ source: 'privacy.html', route: 'privacy' },
];

/** Flattens the nested locale JSON into the dotted keys the markup references. */
function flatten(node, prefix = '') {
	const flat = {};
	for (const [key, value] of Object.entries(node)) {
		const dotted = `${prefix}${key}`;
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			Object.assign(flat, flatten(value, `${dotted}.`));
		} else {
			flat[dotted] = value;
		}
	}
	return flat;
}

function loadLocale(localesDir, locale) {
	return flatten(JSON.parse(fs.readFileSync(path.join(localesDir, `${locale}.json`), 'utf-8')));
}

/**
 * The path a locale is served from. The default language keeps the bare root so `/` is a real
 * page rather than a redirect, which is what x-default should point at.
 */
function localePath(locale, route = '') {
	const localeRoot = locale === DEFAULT_LOCALE ? '/' : `/${locale}/`;
	return route ? `${localeRoot}${route}/` : localeRoot;
}

/**
 * Applies a locale to a parsed document, mirroring i18nBinder.applyI18n exactly: `data-i18n`
 * replaces text, `data-i18n-attr:x` sets attribute x, and an untranslated key leaves the English
 * fallback in place rather than blanking the element.
 *
 * Returns the keys that had no translation, so the build can report drift instead of shipping a
 * half-translated page.
 */
function translateDocument(document, strings) {
	const missing = [];

	document.querySelectorAll('[data-i18n]').forEach(element => {
		const key = element.getAttribute('data-i18n');
		const text = strings[key];
		if (text === undefined) {
			missing.push(key);
			return;
		}
		element.textContent = text;
		// The title element also names the browser tab.
		if (element.tagName === 'TITLE') document.title = text;
	});

	document.querySelectorAll('*').forEach(element => {
		for (const attr of Array.from(element.attributes)) {
			if (!attr.name.startsWith('data-i18n-attr:')) continue;
			const text = strings[attr.value];
			if (text === undefined) {
				missing.push(attr.value);
				continue;
			}
			element.setAttribute(attr.name.slice('data-i18n-attr:'.length), text);
		}
	});

	// Copy that was hidden until the locale was known is already correct here, so it is revealed
	// in the markup itself — there is nothing left to wait for.
	document.querySelectorAll('[data-i18n-defer]').forEach(element => {
		element.removeAttribute('hidden');
		element.removeAttribute('data-i18n-defer');
	});

	return missing;
}

/** Cross-links every language version so a search engine can tell them apart. */
function addHreflang(document, route = '') {
	const head = document.head;
	for (const locale of LOCALES) {
		const link = document.createElement('link');
		link.setAttribute('rel', 'alternate');
		link.setAttribute('hreflang', locale);
		link.setAttribute('href', localePath(locale, route));
		head.appendChild(link);
	}
	const fallback = document.createElement('link');
	fallback.setAttribute('rel', 'alternate');
	fallback.setAttribute('hreflang', 'x-default');
	fallback.setAttribute('href', localePath(DEFAULT_LOCALE, route));
	head.appendChild(fallback);
}

/**
 * Sends a player to their language. Only the default page carries this: from
 * `/es/` there is nothing to redirect to, and a redirect on both would loop.
 *
 * The saved choice wins; failing that, the browser's own language, so a Spanish speaker's FIRST
 * visit is not in English. Both are read here in the browser rather than negotiated on the
 * server, and that is what keeps `/` indexable: a crawler sends no cookie and reports English, so
 * it is never redirected and always sees the page it asked for, while `hreflang` still tells it
 * that `/es/` exists.
 *
 * `location.replace` leaves no history entry, so Back does not bounce the player straight in again.
 *
 * The logic lives in src/languageRedirect.ts and the page only NAMES it: the site's
 * Content-Security-Policy allows no inline script. A classic script first in <head> still runs
 * before anything is painted, which is when a redirect has to happen.
 */
function addPreferredLanguageRedirect(document, route = '') {
	const script = document.createElement('script');
	// Rooted, so the nested default page (/privacy/) finds it too.
	script.setAttribute('src', `/${REDIRECT_SCRIPT}`);
	script.setAttribute('data-default-locale', DEFAULT_LOCALE);
	script.setAttribute('data-locales', LOCALES.join(','));
	script.setAttribute('data-route', route);
	document.head.insertBefore(script, document.head.firstChild);
}

/**
 * Page-local navigation shares the same locale routes as hreflang. Only "back to the lobby" needs
 * it now: switching language is a control (languageSelector.ts) that knows its own routes, not a
 * row of per-locale links the build has to rewrite and mark with aria-current.
 */
function localizePageLinks(document, locale, route) {
	void route;
	document.querySelectorAll('[data-locale-home]').forEach(link => {
		link.setAttribute('href', localePath(locale));
	});
}

function localizedDestination(distDir, locale, route) {
	const parts = [];
	if (locale !== DEFAULT_LOCALE) parts.push(locale);
	if (route) parts.push(route);
	parts.push('index.html');
	return path.join(distDir, ...parts);
}

/** Search engines must not index a private game session. */
function addNoIndex(document) {
	const meta = document.createElement('meta');
	meta.setAttribute('name', 'robots');
	meta.setAttribute('content', 'noindex, nofollow');
	document.head.appendChild(meta);
}

/**
 * Writes the localized lobby copies into `dist`, and stamps the board as non-indexable.
 * Throws when a referenced key is missing from a locale: shipping a page that is half English is
 * exactly the outcome this step exists to prevent.
 */
function localizePages({ srcDir, distDir, localesDir }) {
	const written = [];

	for (const page of LOCALIZED_PAGES) {
		const sourcePath = path.join(srcDir, page.source);
		if (!fs.existsSync(sourcePath)) continue;
		const source = fs.readFileSync(sourcePath, 'utf-8');

		for (const locale of LOCALES) {
			const dom = new JSDOM(source);
			const { document } = dom.window;
			const strings = loadLocale(localesDir, locale);

			document.documentElement.setAttribute('lang', locale);
			const missing = translateDocument(document, strings);
			if (missing.length > 0) {
				throw new Error(
					`${page.source} references keys missing from ${locale}.json: ${[...new Set(missing)].join(', ')}`);
			}
			localizePageLinks(document, locale, page.route);
			addHreflang(document, page.route);
			if (locale === DEFAULT_LOCALE) addPreferredLanguageRedirect(document, page.route);

			const destination = localizedDestination(distDir, locale, page.route);
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			if (path.dirname(destination) !== distDir) {
				// Every nested route resolves scripts, styles and shared navigation from the site root.
				const base = document.createElement('base');
				base.setAttribute('href', '/');
				document.head.insertBefore(base, document.head.firstChild);
			}

			fs.writeFileSync(destination, dom.serialize(), 'utf-8');
			written.push(path.relative(distDir, destination).replace(/\\/g, '/'));
		}
	}

	// The board keeps its single URL (its links and the E2E suite address it directly) and its
	// runtime translation; it only gains the instruction not to be indexed.
	const boardPath = path.join(distDir, 'board.html');
	if (fs.existsSync(boardPath)) {
		const dom = new JSDOM(fs.readFileSync(boardPath, 'utf-8'));
		addNoIndex(dom.window.document);
		fs.writeFileSync(boardPath, dom.serialize(), 'utf-8');
		written.push('board.html (noindex)');
	}

	return written;
}

module.exports = { localizePages, flatten, localePath, DEFAULT_LOCALE, LOCALES };
