import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientProgram, programFromSource, scanHtmlSinks } from './helpers/htmlSinks.js';

/**
 * Nothing reaches the HTML parser unescaped.
 *
 * An uploaded package replaces `game.*` translations and supplies names, labels and colours, and
 * a table's board name is free text — so a translated or interpolated value that lands in
 * `innerHTML` as it is runs an attacker's markup for everybody at the table. The scan in
 * helpers/htmlSinks.ts follows every value into every sink (`innerHTML`, `outerHTML`,
 * `insertAdjacentHTML`, the dialog manager's `contentHtml`) and refuses whatever is not a
 * literal, a number, `escapeHtml(...)`, or one of the reviewed producers below.
 *
 * A `style` is held to more: inside a `style="..."` attribute, and in `element.style.x = value`
 * / `style.setProperty(...)`, escaping does not count (it stops markup, not `url(...)` or a
 * second declaration), so a colour that arrives as data must come through `safeCssColor`.
 *
 * To fix a failure: write the value with `textContent`, or wrap it in `escapeHtml`; for a colour,
 * `safeCssColor`. Adding to the allowlist is for a function that VALIDATES its input against a
 * closed grammar, and needs the reason written next to it.
 *
 * What the scan does not see: a value that reaches a sink through something it cannot follow is
 * REPORTED, not trusted, so its blind side is the sinks themselves — it knows the ones above and
 * no others (the second test refuses the rest by name).
 */

const root = join(import.meta.dirname, '..');
const src = join(root, 'src');

/** Reviewed producers: their result is safe markup (or a safe attribute value) whatever goes in. */
const TRUSTED_PRODUCERS = new Set([
	// svgArt.ts: rebuilds package art from a closed element/attribute/value grammar — no href,
	// style, url(), script, foreignObject or entities survive it. Covered by svgArt.test.ts.
	'sanitizeSvgArt',
	// boardHelp.ts: escapes the whole text FIRST and then emits only its own tags; links are
	// limited to #fragments of a strict grammar and http(s) URLs without quotes or spaces.
	// Covered by boardHelp.test.ts (package help and the privacy page go through it).
	'renderMarkdown',
	// safeColor.ts: a hexadecimal colour or one CSS colour word, else the fallback the author
	// wrote. Covered by safeColor.test.ts.
	'safeCssColor',
	// cardArt.ts: a complete #rrggbb or null. Covered by cardArt.test.ts.
	'normalizeCardArtColor',
]);

/** Joins pieces into a sentence with the locale's own connectors; as safe as the pieces are. */
const JOINERS = new Set(['joinList']);

test('no value reaches an HTML sink without being escaped', () => {
	const scan = scanHtmlSinks(clientProgram(root), src, TRUSTED_PRODUCERS, JOINERS);
	assert.ok(scan.sinks > 50, `the scan found only ${scan.sinks} sinks: it is not looking at the client`);
	assert.deepEqual(scan.findings.map(finding => `${finding.at} (into ${finding.sink}): ${finding.expression}`), []);
	// An entry nothing needs any more is a hole waiting for a function of the same name.
	assert.deepEqual([...TRUSTED_PRODUCERS].filter(name => !scan.usedProducers.has(name)), []);
});

test('the client has no other way of turning a string into markup or code', () => {
	const refused = /\bdocument\.write(ln)?\(|\bDOMParser\b|\bsrcdoc\b|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe|\beval\(|new Function\(|\.setAttribute\(\s*['"]on\w+['"]/;
	const offenders = readdirSync(src, { recursive: true, encoding: 'utf8' })
		.filter(name => name.endsWith('.ts'))
		.flatMap(name => readFileSync(join(src, name), 'utf8').split('\n')
			.filter(line => refused.test(line) && !/^\s*(\/\/|\*)/.test(line))
			.map(line => `${name}: ${line.trim()}`));
	assert.deepEqual(offenders, []);
});

// ── The scan itself: what it must catch, and what it must leave alone ─────────────────────────

const PRELUDE = `
	declare function tSync(key: string, vars?: Record<string, unknown>): string;
	declare function escapeHtml(value: string): string;
	declare function safeCssColor(value: string | undefined): string;
	declare const dialogManager: { show(options: { title: string; contentHtml?: string; message?: string }): void };
	declare const el: HTMLElement;
`;

function findingsIn(body: string): string[] {
	const scan = scanHtmlSinks(programFromSource(PRELUDE + body), '/virtual/src', new Set(['safeCssColor']), new Set(['joinList']));
	assert.ok(scan.sinks > 0, 'the sample has no sink at all');
	return scan.findings.map(finding => finding.expression);
}

test('the scan refuses a translation interpolated into innerHTML', () => {
	assert.deepEqual(findingsIn("el.innerHTML = `<span>${tSync('game.card_deck_chance')}</span>`;"), ["tSync('game.card_deck_chance')"]);
	assert.deepEqual(findingsIn("el.innerHTML = '<th>' + tSync('game.help_col_key') + '</th>';"), ["tSync('game.help_col_key')"]);
});

test('the scan refuses free text and server data in every kind of sink', () => {
	assert.deepEqual(findingsIn('export function row(boardName: string) { el.innerHTML = `<span>${boardName}</span>`; }'), ['boardName']);
	assert.deepEqual(findingsIn('export function row(name: string) { el.outerHTML = `<p>${name}</p>`; }'), ['name']);
	assert.deepEqual(findingsIn("export function row(name: string) { el.insertAdjacentHTML('beforeend', `<p>${name}</p>`); }"), ['name']);
	assert.deepEqual(findingsIn('export function row(name: string) { el.innerHTML += name; }'), ['name']);
	assert.deepEqual(findingsIn('export function ask(text: string) { dialogManager.show({ title: text, contentHtml: `<p>${text}</p>` }); }'), ['text']);
	assert.deepEqual(findingsIn('export function ask(contentHtml: string) { dialogManager.show({ title: "", contentHtml }); }'), ['contentHtml']);
});

test('the scan follows a value through variables, helpers and fields', () => {
	assert.deepEqual(findingsIn(`
		const label = tSync('game.free_parking_label');
		const pot = \`<div>\${label}</div>\`;
		el.innerHTML = \`<section>\${pot}</section>\`;`), ["tSync('game.free_parking_label')"]);
	assert.deepEqual(findingsIn(`
		function cell(text: string): string { return \`<td>\${text}</td>\`; }
		export function table(rows: string[]) { el.innerHTML = rows.map(row => cell(row)).join(''); }`), ['row']);
	assert.deepEqual(findingsIn(`
		interface Card { art?: string }
		export function cards(name: string): Card[] { return [{ art: \`<b>\${name}</b>\` }]; }
		export function paint(card: Card) { el.innerHTML = card.art ?? ''; }`), ['name']);
	assert.deepEqual(findingsIn(`
		let html = '<ul>';
		export function add(item: string) { html += \`<li>\${item}</li>\`; }
		export function paint() { el.innerHTML = html; }`), ['item']);
});

test('the scan refuses a colour that skipped the colour grammar: escaping stops markup, not CSS', () => {
	assert.deepEqual(findingsIn('export function seat(color: string) { el.innerHTML = `<i style="--seat-color:${color}"></i>`; }'), ['color']);
	assert.deepEqual(findingsIn('export function seat(color: string) { el.innerHTML = `<i style="--seat-color:${escapeHtml(color)}">${escapeHtml(color)}</i>`; }'), ['color']);
	assert.deepEqual(findingsIn(`
		export function seat(raw: string) {
			const color = escapeHtml(raw);
			el.innerHTML = '<i style="--seat-color:' + color + '"></i>';
		}`), ['raw']);
	assert.deepEqual(findingsIn('export function seat(color: string) { el.innerHTML = `<i style="--seat-color:${safeCssColor(color)}" title="${escapeHtml(color)}"></i>`; }'), []);
});

test('the scan holds a style written through the CSSOM to the same colour grammar', () => {
	assert.deepEqual(findingsIn('export function chip(color: string) { el.style.background = color; }'), ['color']);
	assert.deepEqual(findingsIn("export function chip(color?: string) { el.style.setProperty('--seat-color', color ?? '#888'); }"), ['color']);
	assert.deepEqual(findingsIn("export function chip(color: string) { el.setAttribute('style', `color:${escapeHtml(color)}`); }"), ['color']);
	assert.deepEqual(findingsIn(`
		export function chip(color: string | undefined, column: number) {
			el.style.background = safeCssColor(color);
			el.style.setProperty('--lane', String(column));
			el.style.left = \`\${column}%\`;
			el.style.transform = getComputedStyle(el).transform;
		}`), []);
});

test('the scan judges a parameter by every call of its function', () => {
	assert.deepEqual(findingsIn(`
		function icon(shapes: string, className = 'icon'): string { return \`<svg class="\${className}">\${shapes}</svg>\`; }
		export function paint() { el.innerHTML = icon('<path d="M0 0"/>') + icon('<circle r="1"/>', 'big'); }`), []);
	assert.deepEqual(findingsIn(`
		function icon(shapes: string): string { return \`<svg>\${shapes}</svg>\`; }
		export function paint(drawing: string) { el.innerHTML = icon('<path d="M0 0"/>') + icon(drawing); }`), ['drawing']);
});

test('the scan accepts literals, numbers, closed unions, escaped text and reviewed producers', () => {
	assert.deepEqual(findingsIn(`
		const ICON = '<svg viewBox="0 0 1 1"></svg>';
		const WORDS: Record<string, string> = { a: 'alpha', b: 'beta' };
		function cell(text: string): string { return \`<td>\${escapeHtml(text)}</td>\`; }
		export function paint(name: string, count: number, deck: 'chance' | 'community', on: boolean, color?: string, key = 'a') {
			el.innerHTML = \`<div class="deck--\${deck} \${on ? 'on' : ''}" style="--c:\${safeCssColor(color)}">\`
				+ ICON + cell(name) + \`<b>\${count}</b><i>\${count.toFixed(2)}</i>\${WORDS[key] ?? ''}\`
				+ [name, name].map(one => \`<li>\${escapeHtml(one)}</li>\`).join('') + '</div>';
			el.innerHTML = '';
			dialogManager.show({ title: name, contentHtml: \`<p>\${escapeHtml(tSync('x', { name }))}</p>\` });
			dialogManager.show({ title: name, message: tSync('x', { name }) });
		}`), []);
});
