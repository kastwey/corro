// versionAssets.js — give the pages' scripts and styles an address that changes with their content.
//
// A page is some two hundred small files, and a browser told to revalidate them asks about every
// one on every refresh: on a phone that was six seconds of "has this changed?" for a game that had
// not. So the built pages name `v/<hash>/app.js` instead of `app.js`. The server answers that
// address with the same file and lets the browser keep it for good (StaticFileCaching): the next
// build has another hash, so nothing stale can be reached from a page, and the pages themselves are
// still revalidated. Relative imports and `url()` stay inside the folder they were asked from, so
// only what a page names has to be rewritten.
//
// The pages also announce the modules they will need. Without a bundler the browser discovers them
// one import level at a time, a round trip each, and this lets it ask for all of them at once.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** Where the hash is left for the server, which must know which version it is serving. */
const VERSION_FILE = 'assets-version.txt';
const VERSIONED = /\.(js|css|json)$/;
const STATIC_IMPORT = /^\s*(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["'](\.[^"']+)["']/gm;
/** What a page names: its own styles and scripts, never another page, a picture or another site. */
const PAGE_ASSET = /(<(?:script|link)\b[^>]*?\b(?:src|href)=")([^":?#]+\.(?:js|css))(")/g;
const MODULE_ENTRY = /<script\b(?=[^>]*\btype="module")[^>]*\bsrc="([^":?#]+\.js)"/g;

function filesUnder(dir, prefix = '') {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const name = prefix + entry.name;
		return entry.isDirectory() ? filesUnder(path.join(dir, entry.name), `${name}/`) : [name];
	}).sort();
}

/** One hash for everything a page loads: a module is only right beside the others of its build. */
function contentVersion(distDir, files) {
	const hash = crypto.createHash('sha256');
	for (const file of files.filter(name => VERSIONED.test(name))) {
		hash.update(file).update('\0').update(fs.readFileSync(path.join(distDir, file))).update('\0');
	}
	return hash.digest('hex').slice(0, 16);
}

/** Every module a page runs, through its static imports; what is imported on demand is left out. */
function moduleGraph(distDir, entry) {
	const found = new Set([entry]);
	for (const file of found) {
		for (const [, target] of fs.readFileSync(path.join(distDir, file), 'utf-8').matchAll(STATIC_IMPORT)) {
			found.add(path.posix.join(path.posix.dirname(file), target));
		}
	}
	return [...found];
}

function versionAssets(distDir) {
	const files = filesUnder(distDir);
	const version = contentVersion(distDir, files);
	const at = file => `v/${version}/${file}`;
	const locales = files.filter(file => /^i18n\/locales\/[^/]+\.json$/.test(file));

	for (const page of files.filter(name => name.endsWith('.html'))) {
		const file = path.join(distDir, page);
		const html = fs.readFileSync(file, 'utf-8');
		const entries = [...html.matchAll(MODULE_ENTRY)].map(match => match[1]);
		const modules = [...new Set(entries.flatMap(entry => moduleGraph(distDir, entry.replace(/^\//, ''))))];
		const ahead = modules.length === 0 ? [] : [
			...locales.map(name => `<link rel="preload" as="fetch" crossorigin="anonymous" href="${at(name)}">`),
			...modules.map(name => `<link rel="modulepreload" href="${at(name)}">`),
		];
		fs.writeFileSync(file, html
			.replace(PAGE_ASSET, (_, before, name, after) => before + (name.startsWith('/') ? `/${at(name.slice(1))}` : at(name)) + after)
			.replace('</head>', () => `${ahead.join('\n')}\n</head>`), 'utf-8');
	}
	fs.writeFileSync(path.join(distDir, VERSION_FILE), version, 'utf-8');
	return version;
}

module.exports = { versionAssets, VERSION_FILE };
