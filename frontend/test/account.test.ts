import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import {
	parseSession, parseProviders, signInPath, linkAction, providerName, signedInText,
	fetchSession, fetchProviders, signOut, signOutEverywhere, initAccountBar, SIGNED_OUT,
	parseReturnOutcome, RETURN_OUTCOME_PARAMS, LINK_RESULT_CODES,
	unlinkProvider, deleteAccount, MAX_USERNAME_LENGTH,
} from '../src/account.js';

/**
 * The optional account control. Two things it must never do, whatever the server answers: stop the
 * lobby from working, or claim somebody is signed in when they are not. Most of these tests are
 * about the degraded paths, because those are the ones that would otherwise break playing WITHOUT
 * an account — which is the supported default, not a fallback.
 */

before(() => {
	setupDom();
	installFakeI18next('en');
});

beforeEach(() => {
	document.body.innerHTML = '';
	installFakeI18next('en');
});

/** A fetch double routing the two account endpoints; anything else is a 404. */
function fakeFetch(routes: Record<string, unknown>, options: { failOn?: string } = {}) {
	const calls: { url: string; method: string }[] = [];
	const impl = (async (url: string, init?: RequestInit) => {
		calls.push({ url, method: init?.method ?? 'GET' });
		const path = url.split('?')[0];
		if (options.failOn === path) throw new Error('network down');
		if (!(path in routes)) return { ok: false, status: 404, json: async () => ({}) };
		return { ok: true, status: 200, json: async () => routes[path] };
	}) as unknown as typeof fetch;
	return { impl, calls };
}

const BOTH_PROVIDERS = { '/api/auth/providers': { providers: ['google', 'microsoft'] } };
const SIGNED_IN_BODY = {
	signedIn: true,
	user: {
		userId: 'u1',
		handle: 'Ana',
		email: 'ana@example.com',
		identities: [{ issuer: 'google', email: 'ana@example.com' }],
	},
};

// ── parsing ──────────────────────────────────────────────────────────────

test('parseSession reads a signed-in payload', () => {
	const session = parseSession(SIGNED_IN_BODY);
	assert.equal(session.signedIn, true);
	assert.equal(session.user?.userId, 'u1');
	assert.equal(session.user?.handle, 'Ana');
	assert.deepEqual(session.user?.identities, [{ issuer: 'google', email: 'ana@example.com' }]);
});

test('parseSession treats anything unexpected as signed out', () => {
	// Claiming a session that does not exist is the one failure mode with real consequences, so
	// every malformed shape has to land on "signed out".
	for (const raw of [null, undefined, 'nope', {}, { signedIn: true }, { signedIn: 'yes', user: { userId: 'u1' } },
		{ signedIn: true, user: {} }, { signedIn: true, user: { userId: '' } }] as unknown[]) {
		assert.deepEqual(parseSession(raw), SIGNED_OUT, `for ${JSON.stringify(raw)}`);
	}
});

test('parseSession normalizes a blank username to null, and carries no other name', () => {
	// A provider profile name a stale server might still send is not read at all: the username is
	// the one name an account has.
	const session = parseSession({
		signedIn: true, user: { userId: 'u1', handle: '', displayName: 'Ana García', identities: [] },
	});
	assert.equal(session.user?.handle, null);
	assert.equal('displayName' in session.user!, false);
});

test('parseSession survives an identities field that is not a list', () => {
	const session = parseSession({ signedIn: true, user: { userId: 'u1', identities: 'google' } });
	assert.deepEqual(session.user?.identities, []);
});

test('parseSession drops identity entries with no issuer and normalizes a blank address', () => {
	const session = parseSession({
		signedIn: true,
		user: { userId: 'u1', identities: [{ issuer: 'google', email: '' }, { email: 'x@y.z' }, null] },
	});
	assert.deepEqual(session.user?.identities, [{ issuer: 'google', email: null }]);
});

test('parseProviders keeps only non-empty strings', () => {
	assert.deepEqual(parseProviders({ providers: ['google', '', 7, null, 'microsoft'] }), ['google', 'microsoft']);
	assert.deepEqual(parseProviders({}), []);
	assert.deepEqual(parseProviders(null), []);
});

// ── links and wording ────────────────────────────────────────────────────

test('signInPath encodes the return destination', () => {
	// The return trip carries a query string of its own; leaving it unencoded would truncate it.
	assert.equal(
		signInPath('google', '/?game=ABC123'),
		'/api/auth/signin/google?returnUrl=%2F%3Fgame%3DABC123');
});

test('providerName falls back to the slug when it has no label yet', () => {
	assert.equal(providerName('google'), 'Google');
	assert.equal(providerName('okta'), 'okta');
});

test('the signed-in line reads as one sentence, with or without a name', () => {
	// A screen reader speaks this as a single line, so it has to stay a sentence while the player
	// has not chosen a username to put in it.
	assert.equal(signedInText(parseSession({ signedIn: true, user: { userId: 'u1', handle: 'Ana' } })),
		'Signed in as Ana.');
	assert.equal(signedInText(parseSession({ signedIn: true, user: { userId: 'u1', handle: null } })),
		'Signed in.');
});

// ── network degradation ──────────────────────────────────────────────────

test('a failing session endpoint reads as signed out rather than throwing', async () => {
	const { impl } = fakeFetch({}, { failOn: '/api/auth/me' });
	assert.deepEqual(await fetchSession(impl), SIGNED_OUT);
});

test('a failing providers endpoint offers nothing rather than throwing', async () => {
	const { impl } = fakeFetch({}, { failOn: '/api/auth/providers' });
	assert.deepEqual(await fetchProviders(impl), []);
});

/** A fetch double that answers every call with one status, for the outcome-mapping tests. */
function respondWith(status: number) {
	const calls: { url: string; method: string; body?: string }[] = [];
	const impl = (async (url: string, init?: RequestInit) => {
		calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
		return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
	}) as unknown as typeof fetch;
	return { impl, calls };
}

test('a link starts at the link route, and carries nothing in its address', () => {
	// Confusing the two routes would sign the visitor in as the provider's owner instead of adding
	// it to the account they are already using. And the address is only a form's action: a link
	// with a query string would be a GET, which the Lax session cookie follows from any site.
	assert.equal(linkAction('microsoft'), '/api/auth/link/microsoft');
	assert.equal(linkAction('a b/c'), '/api/auth/link/a%20b%2Fc');
});

// ── what the address bar reports ─────────────────────────────────────────
//
// Anybody can write a link to this site with whatever they like in its query string, so none of
// it is ever shown: every value is matched against a closed list, and what does not match is
// dropped rather than echoed into a sentence the site appears to be saying.

const outcomeOf = (query: string) => parseReturnOutcome(new URLSearchParams(query));

test('an address with no outcome in it reports nothing', () => {
	assert.deepEqual(outcomeOf('code=ABC'), { signInFailed: false, link: null, secondAccount: null, merged: null });
});

test('a real link outcome comes through as the server sent it', () => {
	for (const code of LINK_RESULT_CODES) {
		assert.deepEqual(outcomeOf(`linkResult=${code}&linkProvider=microsoft`).link, { code, provider: 'microsoft' });
	}
	assert.equal(outcomeOf('signInError=1').signInFailed, true);
	assert.equal(outcomeOf('signInError=yes').signInFailed, false);
});

test('a link outcome nobody defined reads as a failure, never as its own text', () => {
	assert.deepEqual(
		outcomeOf('linkResult=You+won+a+prize&linkProvider=google').link,
		{ code: 'failed', provider: 'google' });
});

test('a provider name from the address is used only when it is one of ours', () => {
	const forged = 'Your+account+is+locked.+Call+555-0100';
	assert.equal(outcomeOf(`linkResult=linked&linkProvider=${forged}`).link!.provider, '');
	assert.equal(outcomeOf('linkResult=linked').link!.provider, '');
	// Not even a well-formed slug, if nothing is translated for it.
	assert.equal(outcomeOf('linkResult=linked&linkProvider=github').link!.provider, '');
});

test('the second-account notice is dropped whole unless every service in it is known', () => {
	assert.deepEqual(
		outcomeOf('secondAccount=1&newProvider=microsoft&existingProviders=google,apple,google').secondAccount,
		{ newProvider: 'microsoft', existingProviders: ['google', 'apple'] });
	// Unknown entries are removed from the list; with none left there is nothing true to say.
	assert.deepEqual(
		outcomeOf('secondAccount=1&newProvider=microsoft&existingProviders=evil+corp,google').secondAccount,
		{ newProvider: 'microsoft', existingProviders: ['google'] });
	assert.equal(outcomeOf('secondAccount=1&newProvider=microsoft&existingProviders=evil+corp').secondAccount, null);
	assert.equal(outcomeOf('secondAccount=1&newProvider=evil+corp&existingProviders=google').secondAccount, null);
	assert.equal(outcomeOf('newProvider=microsoft&existingProviders=google').secondAccount, null);
});

test('the merged notice takes a known service and a bounded whole number of tables', () => {
	assert.deepEqual(
		outcomeOf('merged=1&linkProvider=google&existingProviders=microsoft&mergedTables=3').merged,
		{ provider: 'google', existingProviders: ['microsoft'], tables: 3 });
	const tables = (value: string) => outcomeOf(`merged=1&linkProvider=google&mergedTables=${value}`).merged!.tables;
	assert.equal(tables('999999999999'), 999);
	assert.equal(tables('-4'), 0);
	assert.equal(tables('2.5'), 0);
	assert.equal(tables('1e3'), 999);
	assert.equal(tables('lots'), 0);
	assert.equal(tables(''), 0);
	assert.equal(outcomeOf('merged=1&linkProvider=evil+corp&mergedTables=3').merged, null);
});

test('every marker the parser reads is one the lobby removes from the address', () => {
	// Otherwise a reload would replay a stale outcome. The list is the one the lobby iterates.
	const source = readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), '../src/account.ts'), 'utf8');
	const read = [...source.matchAll(/params\.get\('([A-Za-z]+)'\)/g)].map(m => m[1]);
	assert.ok(read.length >= RETURN_OUTCOME_PARAMS.length);
	for (const name of read) {
		assert.ok((RETURN_OUTCOME_PARAMS as readonly string[]).includes(name), `${name} is read but never removed`);
	}
});

test('the lobby reads the outcome through the parser and nowhere else', () => {
	// The wiring this whole section depends on: one raw read of these markers in the lobby and the
	// closed lists above protect nothing.
	// Every module of the lobby, not only the one that holds the account bar today: a raw read
	// is just as wrong from any of them.
	const lobbyDir = join(dirname(fileURLToPath(import.meta.url)), '../src/lobby');
	const lobby = readdirSync(lobbyDir)
		.filter(name => name.endsWith('.ts'))
		.map(name => readFileSync(join(lobbyDir, name), 'utf8'))
		.join('\n');
	assert.match(lobby, /parseReturnOutcome\(new URLSearchParams\(window\.location\.search\)\)/);
	for (const name of RETURN_OUTCOME_PARAMS) {
		assert.ok(!lobby.includes(`'${name}'`), `the lobby reads ${name} by hand`);
	}
});

test('unlink maps each server answer to a distinct outcome', async () => {
	// The refusal to remove the last sign-in method has to stay distinguishable from a transient
	// failure: one is explained to the player, the other invites a retry.
	assert.equal(await unlinkProvider(respondWith(204).impl, 'google'), 'ok');
	assert.equal(await unlinkProvider(respondWith(409).impl, 'google'), 'last_sign_in_method');
	assert.equal(await unlinkProvider(respondWith(404).impl, 'google'), 'not_linked');
	assert.equal(await unlinkProvider(respondWith(401).impl, 'google'), 'signed_out');
	assert.equal(await unlinkProvider(respondWith(500).impl, 'google'), 'failed');
});

test('unlink posts to the provider route', async () => {
	const { impl, calls } = respondWith(204);
	await unlinkProvider(impl, 'microsoft');
	assert.deepEqual(calls, [{ url: '/api/auth/unlink/microsoft', method: 'POST', body: undefined }]);
});

test('erasing the account deletes it', async () => {
	const { impl, calls } = respondWith(204);
	assert.equal(await deleteAccount(impl), 'ok');
	assert.deepEqual(calls, [{ url: '/api/auth/me', method: 'DELETE', body: undefined }]);
	assert.equal(await deleteAccount(respondWith(500).impl), 'failed');
});

test('every account operation survives the network failing outright', async () => {
	const dead = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
	assert.equal(await unlinkProvider(dead, 'google'), 'failed');
	assert.equal(await deleteAccount(dead), 'failed');
});

test('sign-out posts and reports whether it worked', async () => {
	const { impl, calls } = fakeFetch({ '/api/auth/signout': {} });
	assert.equal(await signOut(impl), true);
	assert.deepEqual(calls, [{ url: '/api/auth/signout', method: 'POST' }]);
});

test('signing out everywhere posts to its own route and reports whether it worked', async () => {
	const { impl, calls } = fakeFetch({ '/api/auth/signout/everywhere': {} });
	assert.equal(await signOutEverywhere(impl), true);
	assert.deepEqual(calls, [{ url: '/api/auth/signout/everywhere', method: 'POST' }]);
	assert.equal(await signOutEverywhere(fakeFetch({}).impl), false);
	const dead = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
	assert.equal(await signOutEverywhere(dead), false);
});

// ── rendering ────────────────────────────────────────────────────────────

function mount(): HTMLElement {
	const el = document.createElement('div');
	el.id = 'account-bar';
	document.body.appendChild(el);
	return el;
}

test('a deployment with no provider renders no account UI at all', async () => {
	// Accounts are optional infrastructure: with none configured the lobby must look exactly as it
	// did before this feature existed.
	const el = mount();
	const { impl } = fakeFetch({ '/api/auth/providers': { providers: [] } });

	const session = await initAccountBar(el, { fetchImpl: impl });

	assert.equal(session.signedIn, false);
	assert.equal(el.hidden, true);
	assert.equal(el.childElementCount, 0);
});

test('signed out, it offers one link per provider', async () => {
	const el = mount();
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS, '/api/auth/me': { signedIn: false } });

	await initAccountBar(el, { fetchImpl: impl, returnUrl: '/' });

	const links = el.querySelectorAll('a.account-signin-link');
	assert.equal(links.length, 2);
	assert.equal(links[0].getAttribute('href'), '/api/auth/signin/google?returnUrl=%2F');
	assert.equal(links[0].textContent, 'Sign in with Google');
	assert.equal(links[1].textContent, 'Sign in with Microsoft');
});

test('the sign-in affordances are links, because they navigate away', async () => {
	// Announcing "button" for something that leaves the page misleads a screen-reader user about
	// what is about to happen.
	const el = mount();
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS, '/api/auth/me': { signedIn: false } });

	await initAccountBar(el, { fetchImpl: impl });

	assert.equal(el.querySelectorAll('button.account-signin-link').length, 0);
	assert.equal(el.querySelectorAll('a.account-signin-link').length, 2);
});

test('the ways in are a named list, without adding a landmark', async () => {
	// One way in per provider is a LIST — and how many there are is worth knowing before you start
	// through them, which a role="group" could name but never count. The lobby's landmark tree still
	// has to stay flat, so it is not a region either.
	const el = mount();
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS, '/api/auth/me': { signedIn: false } });

	await initAccountBar(el, { fetchImpl: impl });

	const list = el.querySelector('.account-providers')!;
	assert.equal(list.tagName, 'UL');
	assert.equal(list.getAttribute('role'), 'list', 'explicit: list-style:none drops the semantics');
	assert.equal(list.querySelectorAll(':scope > li > a.account-signin-link').length, 2,
		'one item per provider, each holding its link');

	// Regression, reported from Safari with VoiceOver: the list used to be named from the prompt
	// paragraph above it, which made that whole sentence the list's accessible name — so it was
	// spoken twice in a row, once as the prose it is and once on entering the list. The list gets
	// a short name of its own; the sentence stays a sentence, said once.
	assert.equal(list.getAttribute('aria-labelledby'), null,
		'no visible sentence doubles as this list name');
	assert.equal(list.getAttribute('aria-label'), 'Ways to sign in');
	const prompt = el.querySelector('.account-prompt')!;
	assert.equal(prompt.textContent, 'Sign in to keep your games, unlock codes and friends on any device.');
	assert.ok(!prompt.id, 'nothing points at it any more, so it carries no id either');

	assert.equal(el.querySelectorAll('section, [role="region"]').length, 0);
});

test('signed in, it names the player and offers sign-out', async () => {
	const el = mount();
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS, '/api/auth/me': SIGNED_IN_BODY });

	const session = await initAccountBar(el, { fetchImpl: impl });

	assert.equal(session.signedIn, true);
	// ONE control, and the sentence IS its name. There used to be a status line as well, so a
	// screen reader said "Signed in as Ana." and then a button called "Ana" — the same name twice
	// in a row, the second time carrying nothing new.
	const manage = el.querySelector('#account-manage-btn');
	assert.equal(manage?.textContent, 'Signed in as Ana.');
	assert.equal(manage?.tagName, 'BUTTON');
	assert.equal(manage?.getAttribute('aria-haspopup'), 'menu');
	assert.equal(el.querySelectorAll('.account-status').length, 1);
	assert.equal(el.querySelector('.account-status'), manage);
	// The name is spoken once in the whole bar.
	assert.equal((el.textContent?.match(/Ana/g) ?? []).length, 1);
	assert.equal(el.querySelector('#account-signout-btn'), null);
	assert.equal(el.querySelectorAll('a.account-signin-link').length, 0);
});

test('the menu offers the settings only when the host page can show them', async () => {
	const el = mount();
	const routes = { ...BOTH_PROVIDERS, '/api/auth/me': SIGNED_IN_BODY };

	// With no way to show settings, the menu still exists — signing out lives in it — but has
	// nothing to say about settings.
	await initAccountBar(el, { fetchImpl: fakeFetch(routes).impl });
	(el.querySelector('#account-manage-btn') as HTMLButtonElement).click();
	assert.deepEqual(menuLabels(), ['Sign out']);

	let opened = 0;
	await initAccountBar(el, { fetchImpl: fakeFetch(routes).impl, onManageAccount: () => opened++ });
	const menuButton = el.querySelector('#account-manage-btn') as HTMLButtonElement;
	assert.equal(menuButton.getAttribute('aria-haspopup'), 'menu');
	menuButton.click();
	assert.deepEqual(menuLabels(), ['Account settings', 'Sign out']);

	(menuItem('Account settings') as HTMLElement).click();
	assert.equal(opened, 1);
});

/** The labels of whatever menu is open, in order. */
function menuLabels(): string[] {
	return Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]'))
		.map(item => item.textContent ?? '');
}

function menuItem(label: string): Element | null {
	return Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]'))
		.find(item => item.textContent === label) ?? null;
}

test('signing out returns to the signed-out control and notifies the host page', async () => {
	const el = mount();
	const { impl, calls } = fakeFetch({
		...BOTH_PROVIDERS,
		'/api/auth/me': SIGNED_IN_BODY,
		'/api/auth/signout': {},
	});
	let notified = 0;

	await initAccountBar(el, { fetchImpl: impl, onSignedOut: () => notified++ });
	(el.querySelector('#account-manage-btn') as HTMLButtonElement).click();
	(menuItem('Sign out') as HTMLElement).click();
	await new Promise(resolve => setTimeout(resolve, 0));

	assert.equal(notified, 1);
	assert.ok(calls.some(c => c.url === '/api/auth/signout' && c.method === 'POST'));
	assert.equal(el.querySelectorAll('a.account-signin-link').length, 2);
	assert.equal(el.querySelector('.account-status'), null);
});

test('no control is left claiming a session when the server says signed out', async () => {
	const el = mount();
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS }, { failOn: '/api/auth/me' });

	await initAccountBar(el, { fetchImpl: impl });

	assert.equal(el.querySelector('.account-status'), null);
	assert.equal(el.querySelectorAll('a.account-signin-link').length, 2);
});

test('a failed sign-in is announced and says playing without an account still works', async () => {
	const el = mount();
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS, '/api/auth/me': { signedIn: false } });

	await initAccountBar(el, { fetchImpl: impl, signInFailed: true });

	const alert = el.querySelector('.account-error')!;
	assert.equal(alert.getAttribute('role'), 'alert');
	assert.match(alert.textContent!, /without an account/);
	// The player must still be able to retry.
	assert.equal(el.querySelectorAll('a.account-signin-link').length, 2);
});

test('a stale failure notice never appears over an established session', async () => {
	const el = mount();
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS, '/api/auth/me': SIGNED_IN_BODY });

	await initAccountBar(el, { fetchImpl: impl, signInFailed: true });

	assert.equal(el.querySelector('.account-error'), null);
});

// ── shipped slugs and page wiring ────────────────────────────────────────

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

/**
 * The provider label key is built from the slug at runtime, so the translation parity scanner
 * cannot see it. Pin the shipped slugs here instead — these must match `AuthProviders` on the
 * server, since the slug travels from configuration to the client untouched.
 */
test('accountProviderLabels: every shipped provider slug is named in both locales', () => {
	for (const locale of ['en', 'es']) {
		const dict = JSON.parse(readFileSync(join(repoRoot, 'i18n', 'locales', `${locale}.json`), 'utf8'));
		for (const slug of ['google', 'microsoft', 'apple', 'e2e']) {
			assert.ok(dict.account?.provider?.[slug], `${locale}.json names the "${slug}" provider`);
		}
	}
});

test('the username length cap matches the one the server enforces', () => {
	// The client uses it as the field's maxlength and the server rejects anything longer. If they
	// drifted apart, a player could type a name the form accepted and the server refused.
	const source = readFileSync(
		join(repoRoot, '..', 'server', 'Services', 'Accounts', 'PlayerHandle.cs'),
		'utf8');
	const declared = /MaxLength\s*=\s*(\d+)/.exec(source);

	assert.ok(declared, 'the server declares a username cap');
	assert.equal(Number(declared![1]), MAX_USERNAME_LENGTH);
});

test('the lobby page mounts the account control hidden, above the preferences', () => {
	// Hidden by default matters: a deployment with no provider must render no account UI, and the
	// page must not flash one before the provider list arrives.
	const html = readFileSync(join(repoRoot, 'src', 'index.html'), 'utf8');
	const document = new JSDOM(html).window.document;

	const mount = document.getElementById('account-bar')!;
	assert.ok(mount, 'the lobby has an account mount');
	assert.ok(mount.hasAttribute('hidden'));
	assert.equal(mount.childElementCount, 0, 'the control is built at runtime, not baked in');

	const header = document.querySelector('main > header.lobby-header')!;
	assert.equal(mount.parentElement, header, 'the account control lives in the lobby header');
	const preferences = header.querySelector('.language-selector')!;
	assert.ok(
		mount.compareDocumentPosition(preferences) & 4 /* DOCUMENT_POSITION_FOLLOWING */,
		'who you are comes before how the page is displayed');
});

test('it renders in the language of the page it was loaded into', async () => {
	// There is no runtime language change to re-translate for: each language is served as its own
	// pre-translated page and choosing one is a navigation (see i18nBinder.ts). So the only thing
	// this has to get right is being built in the language already in force.
	const el = mount();
	installFakeI18next('es');
	const { impl } = fakeFetch({ ...BOTH_PROVIDERS, '/api/auth/me': SIGNED_IN_BODY });

	await initAccountBar(el, { fetchImpl: impl });

	assert.equal(el.querySelector('.account-status')?.textContent, 'Sesión iniciada como Ana.');
	assert.equal((el.textContent?.match(/Ana/g) ?? []).length, 1);
	// The menu is named with the player, and its items are translated.
	assert.equal(el.querySelector('#account-manage-btn')?.textContent, 'Sesión iniciada como Ana.');
	(el.querySelector('#account-manage-btn') as HTMLButtonElement).click();
	// No settings opener was injected here, so the menu holds only what it can actually do.
	assert.deepEqual(menuLabels(), ['Cerrar sesión']);
});
