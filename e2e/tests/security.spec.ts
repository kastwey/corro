// security.spec.ts — what a hostile player can put in front of another, in a real browser.
//
// Both scenarios were reproduced against a local server before they were fixed: a table whose
// board NAME carried markup ran script in the lobby of everybody seated at it, and an uploaded
// package whose translations redefined the engine's own strings ran script on the board. The
// unit tests pin each sink; this proves the whole path, and that the Content-Security-Policy
// the server sends would have stopped the script even if a sink were missed again.

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import type { Page } from '@playwright/test';
import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import { E2E_BASE_URL } from '../playwright.config';
import { createGame, gotoLobbyHome, joinGame, newPlayerPage, openHeaderMenu, startGame } from '../helpers/game';

const TRACK_BOARD = 'snakes-and-ladders';

/** Markup that records its own execution, so "did it run" is a fact and not an impression. */
const payload = (mark: string) => `<img src=x onerror="window.__xss='${mark}'">`;

/** Collects CSP violations for the page's whole life, from before its first script. */
async function watchPolicy(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const violations: string[] = [];
		(window as unknown as { __csp: string[] }).__csp = violations;
		document.addEventListener('securitypolicyviolation', event => {
			violations.push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile ?? ''}:${event.lineNumber}`);
		});
	});
}

async function expectNothingRan(page: Page): Promise<void> {
	expect(await page.evaluate(() => (window as unknown as { __xss?: string }).__xss ?? null)).toBeNull();
	// The payload was never parsed as markup at all: there is no such element to fail to load.
	await expect(page.locator('img[src="x"]')).toHaveCount(0);
}

test('every response carries the security headers', async ({ request }) => {
	for (const url of ['/', '/board.html', '/api/packages/shipped', '/css/lobby.css', '/no-such-page']) {
		const response = await request.get(E2E_BASE_URL + url);
		const headers = response.headers();
		expect(headers['x-content-type-options'], url).toBe('nosniff');
		expect(headers['x-frame-options'], url).toBe('DENY');
		expect(headers['referrer-policy'], url).toBe('same-origin');
		const policy = headers['content-security-policy'] ?? '';
		expect(policy, url).toContain("script-src 'self'");
		expect(policy, url).toContain("frame-ancestors 'none'");
		expect(policy, url).not.toContain('unsafe-eval');
		expect(policy.split(';').find(d => d.trim().startsWith('script-src')), url).not.toContain('unsafe-inline');
	}
});

test('a request from another origin cannot change anything', async ({ request }) => {
	const foreign = { Origin: 'https://other.example.org' };
	expect((await request.post(`${E2E_BASE_URL}/api/auth/signout`, { headers: foreign })).status()).toBe(403);
	expect((await request.post(`${E2E_BASE_URL}/gamehub/negotiate?negotiateVersion=1`, { headers: foreign })).status()).toBe(403);
	// Our own pages are not strangers, and a read is nobody's secret.
	expect((await request.post(`${E2E_BASE_URL}/gamehub/negotiate?negotiateVersion=1`, { headers: { Origin: E2E_BASE_URL } })).status()).toBe(200);
	expect((await request.get(`${E2E_BASE_URL}/api/packages/shipped`, { headers: foreign })).status()).toBe(200);
});

test('a table says nothing to a stranger but that it exists', async ({ browser, request }) => {
	const ana = await newPlayerPage(browser);
	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	const gameId = new URL(ana.url()).searchParams.get('gameId')!;

	const body = await (await request.get(`${E2E_BASE_URL}/api/game/${gameId}`)).json();
	expect(Object.keys(body).sort()).toEqual(['gameId', 'status']);
	expect(JSON.stringify(body)).not.toContain(code);
	expect(gameId.length).toBeGreaterThanOrEqual(12);
});

test('a board name is text wherever it is shown', async ({ browser }) => {
	const mallory = await newPlayerPage(browser);
	const victim = await newPlayerPage(browser);
	await watchPolicy(victim);
	await gotoLobbyHome(mallory);

	// Mallory skips the lobby's form, which would never let this through, and talks to the hub.
	const hostile = 'B' + payload('board-name');
	const code = await mallory.evaluate(async ({ board, packageId }) => {
		const staged = await (await fetch(`/api/packages/shipped/${packageId}`, { method: 'POST' })).json();
		const signalR = (window as unknown as { signalR: any }).signalR;
		const connection = new signalR.HubConnectionBuilder().withUrl('/gamehub').build();
		const created = new Promise<{ game: { inviteCode: string } }>((resolve, reject) => {
			connection.on('GameCreated', resolve);
			connection.on('Error', (error: string) => reject(new Error(error)));
		});
		await connection.start();
		await connection.invoke('CreateGameLobby', {
			hostName: 'Mallory', hostToken: staged.tokens[0].id, board, maxPlayers: 4, packageToken: staged.token,
		});
		return (await created).game.inviteCode;
	}, { board: hostile, packageId: TRACK_BOARD });

	// The victim does nothing unusual: joins by the code they were given, then goes home.
	await joinGame(victim, code, 'Vera');
	await expectNothingRan(victim);
	await gotoLobbyHome(victim);
	const row = victim.locator('.saved-game-name').first();
	await expect(row).toContainText('<img src=x');
	await flushAxeAudit(victim);
	await expectNothingRan(victim);
	expect(await victim.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
});

test('a package cannot put markup into the page through its translations', async ({ browser }) => {
	const source = path.resolve(__dirname, '../../server/Packages', TRACK_BOARD);
	const files: Record<string, Uint8Array> = {};
	const collect = async (dir: string): Promise<void> => {
		for (const entry of await readdir(path.join(source, dir), { withFileTypes: true })) {
			const relative = path.posix.join(dir, entry.name);
			if (entry.isDirectory()) await collect(relative);
			else files[relative] = await readFile(path.join(source, relative));
		}
	};
	await collect('');
	const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'));
	files['manifest.json'] = strToU8(JSON.stringify({ ...manifest, id: 'e2e-hostile-words' }));

	// Every string the ENGINE owns, redefined by the package AS markup; the package's own strings
	// get the same treatment. Whatever the client does with a package's words, none of them may
	// be parsed as HTML. (Replaced rather than extended: a package's translations have a size
	// limit, and the engine's whole vocabulary with a payload on each entry is over it.)
	const poison = (node: unknown, trail: string): unknown => typeof node === 'string'
		? payload(trail)
		: node && typeof node === 'object' && !Array.isArray(node)
			? Object.fromEntries(Object.entries(node).map(([key, value]) => [key, poison(value, `${trail}.${key}`)]))
			: node;
	const merge = (base: any, over: any): any => {
		for (const [key, value] of Object.entries(over ?? {})) {
			base[key] = value && typeof value === 'object' && !Array.isArray(value) && typeof base[key] === 'object'
				? merge(base[key], value)
				: value;
		}
		return base;
	};
	for (const lang of ['en', 'es']) {
		const engine = JSON.parse(await readFile(path.resolve(__dirname, `../../frontend/i18n/locales/${lang}.json`), 'utf8'));
		const own = JSON.parse(Buffer.from(files[`i18n/${lang}.json`]).toString('utf8'));
		files[`i18n/${lang}.json`] = strToU8(JSON.stringify(merge(poison(engine, lang), poison(own, `${lang}-own`))));
	}

	const mallory = await newPlayerPage(browser);
	const victim = await newPlayerPage(browser);
	await watchPolicy(victim);
	await gotoLobbyHome(mallory);
	await mallory.locator('#go-create-btn').click();
	await mallory.locator('#board-upload').setInputFiles({
		name: 'hostile-words.corro', mimeType: 'application/zip', buffer: Buffer.from(zipSync(files)),
	});
	await expect(mallory.locator('#board-uploaded-name')).toBeVisible();
	await mallory.locator('#host-name').fill('Mallory');
	const tokens = mallory.locator('.token-list:not(#join-token-list) input.token-radio');
	if (await tokens.count()) await tokens.first().dispatchEvent('click');
	await mallory.locator('#create-button').click();
	const code = mallory.locator('#table-code');
	await expect(code).not.toBeEmpty();

	// Looking the code up already loads the package's words into the victim's lobby.
	await joinGame(victim, (await code.textContent())!.trim(), 'Vera');
	await expectNothingRan(victim);
	await startGame(mallory, [mallory, victim]);
	await expectNothingRan(victim);

	// The places that used to build markup from translated strings: the help, the menus.
	await victim.keyboard.press('Control+F1');
	await expect(victim.locator('dialog[open]')).toBeVisible();
	await flushAxeAudit(victim);
	await expectNothingRan(victim);
	await victim.keyboard.press('Escape');
	await openHeaderMenu(victim, 'settings');
	await flushAxeAudit(victim);
	await expectNothingRan(victim);
	await victim.keyboard.press('Escape');

	await gotoLobbyHome(victim);
	await flushAxeAudit(victim);
	await expectNothingRan(victim);
	await expectNothingRan(mallory);
	expect(await victim.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
});

test('an ordinary game breaks no rule of the policy', async ({ browser }) => {
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);
	await watchPolicy(ana);
	await watchPolicy(berto);

	const code = await createGame(ana, 'Ana', TRACK_BOARD);
	await joinGame(berto, code, 'Berto');
	await startGame(ana, [ana, berto]);
	await ana.keyboard.press('Control+F1');
	await expect(ana.locator('dialog[open]')).toBeVisible();
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await openHeaderMenu(ana, 'settings');
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await gotoLobbyHome(berto);
	await flushAxeAudit(berto);

	for (const page of [ana, berto]) {
		expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
	}
});
