// helpers/game.ts — shared plumbing for the E2E suite.
//
// Three concerns live here:
//  * the server's scripted-dice control (POST /e2e/random / /e2e/reset);
//  * the lobby flow (create / join / start) driven through the real UI;
//  * accessibility-first assertion helpers: announcements are captured from the
//    aria-live regions (what a screen reader hears), and texts are asserted against
//    the PACKAGE's own i18n files, never hardcoded — the suite verifies coherence
//    between what the package declares and what the player sees/hears.

import { expect, type Browser, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { E2E_BASE_URL } from '../playwright.config';
import { installAxeAudit } from './axeAudit';
import { trackPlayerContext } from './playerContexts';
import { installCoverage } from './coverage';

// ── Server script control ─────────────────────────────────────────────────────

/** Enqueue the next raw random values (a plain roll consumes two: die1, die2). */
export async function scriptDice(...values: number[]): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/random`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ values }),
	});
	if (!res.ok) throw new Error(`scriptDice failed: HTTP ${res.status}`);
}

/** Drop unconsumed values so one test's leftovers cannot leak into the next. */
export async function resetDice(): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/reset`, { method: 'POST' });
	if (!res.ok) throw new Error(`resetDice failed: HTTP ${res.status}`);
}

/** Give the matches a break between rounds, as in production. resetDice() takes it away again. */
export async function setRoundBreak(seconds: number): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/round-break/${seconds}`, { method: 'POST' });
	if (!res.ok) throw new Error(`setRoundBreak failed: HTTP ${res.status}`);
}

/**
 * End the running round clock now, as the server would when it reaches zero. A timed turn cannot
 * be ended any other way, so a scenario that needs a FINISHED match would otherwise wait a real
 * minute per turn.
 */
export async function expireRoundClock(gameId: string): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/games/${encodeURIComponent(gameId)}/round-clock/expire`, {
		method: 'POST',
	});
	const body = await res.text();
	// A turn that did not actually end would leave the scenario waiting on a button nobody has,
	// and the failure would point anywhere but here.
	if (!res.ok || !body.includes('"expired":true')) {
		throw new Error(`expireRoundClock(${gameId}) failed: HTTP ${res.status} ${body}`);
	}
}

/**
 * Leave a table at rest holding a match that can never be restored: the document says one is
 * running and nothing beside it can be played on. No scenario can get there through the page
 * (it takes a server that stopped mid-match), and the server does nothing about it until a seat
 * opens the table, which is the moment the scenario is about.
 */
export async function strandMatch(gameId: string): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/games/${encodeURIComponent(gameId)}/match/strand`, {
		method: 'POST',
	});
	const body = await res.text();
	// A table that was not stranded would simply open at rest, and the failure would be a dialog
	// that never came.
	if (!res.ok || !body.includes('"stranded":true')) {
		throw new Error(`strandMatch(${gameId}) failed: HTTP ${res.status} ${body}`);
	}
}

/** What a page is playing, straight from its address. */
export function gameIdOf(page: Page): string {
	return new URL(page.url()).searchParams.get('gameId')!;
}

/**
 * Queue the chess bot's next replies in UCI notation ("e7e5"), BEFORE handing it the turn. `score`
 * is the engine's opinion of the position for whoever is to move, which is what the bot reads when
 * it is offered a draw.
 */
export async function scriptChessReplies(moves: string[], score = 0): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/chess/moves`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ moves, score }),
	});
	if (!res.ok) throw new Error(`scriptChessReplies failed: HTTP ${res.status}`);
}

/** The last question the chess engine was asked, and whether any found no reply queued. */
export async function lastChessRequest(): Promise<{
	elo: number | null; startFen: string | null; moves: string[] | null; pending: number; unscripted: number;
}> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/chess/last-request`);
	if (!res.ok) throw new Error(`lastChessRequest failed: HTTP ${res.status}`);
	return await res.json();
}

/** Put a running chess match in the position of a FEN. Colours stay; the move history restarts. */
export async function setChessPosition(gameId: string, fen: string): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/games/${encodeURIComponent(gameId)}/chess/position`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ fen }),
	});
	if (!res.ok) throw new Error(`setChessPosition(${fen}) failed: HTTP ${res.status} ${await res.text()}`);
}

/** Leave a running chess match with a clock short of time; whoever is on turn is spending it. */
export async function setChessClock(gameId: string, whiteMs: number, blackMs: number): Promise<void> {
	const res = await fetch(`${E2E_BASE_URL}/e2e/games/${encodeURIComponent(gameId)}/chess/clock`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ whiteMs, blackMs }),
	});
	if (!res.ok) throw new Error(`setChessClock failed: HTTP ${res.status} ${await res.text()}`);
}

// ── Package / app i18n (assert against the source of truth, don't hardcode) ──

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * One file inside a package, from the SAME two roots the E2E server reads: the shipped
 * packages, then the extra root `E2E__PackagesRoot` points at (playwright.config.ts). A
 * fixture package is therefore addressed by id exactly like a shipped one, and a helper
 * built on this works for both.
 */
function packageFile(packageId: string, ...parts: string[]): string {
	const roots = [
		path.join(REPO_ROOT, 'server', 'Packages'),
		path.join(__dirname, '..', 'fixtures', 'packages'),
	];
	const found = roots
		.map(root => path.join(root, packageId, ...parts))
		.find(candidate => fs.existsSync(candidate));
	if (!found) {
		throw new Error(`package '${packageId}' has no ${parts.join('/')} in ${roots.join(' or ')}`);
	}
	return found;
}

/** A package's i18n table (e.g. squares/groups/terminology names). */
export function packageI18n(packageId: string, lang: string): Record<string, any> {
	return JSON.parse(fs.readFileSync(packageFile(packageId, 'i18n', `${lang}.json`), 'utf-8'));
}

/** A package's manifest (tokens, groups, rules…). */
export function packageManifest(packageId: string): Record<string, any> {
	return JSON.parse(fs.readFileSync(packageFile(packageId, 'manifest.json'), 'utf-8'));
}

/** A card family's deck catalog (cards.json), in the order the package ships it. */
export function packageCards(packageId: string): Record<string, any>[] {
	return JSON.parse(fs.readFileSync(packageFile(packageId, 'cards.json'), 'utf-8'));
}

/** The app's own locale table (frontend/i18n/locales/<lang>.json). */
export function appI18n(lang: string): Record<string, any> {
	const file = path.join(REPO_ROOT, 'frontend', 'i18n', 'locales', `${lang}.json`);
	return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

/**
 * One `game.*` line of the app's locale as it is spoken, with its blanks filled and the lines it
 * nests ("$t(game.chess_the_pawn)") resolved. Asserting on this keeps a spec true to the wording
 * without copying it.
 */
export function spoken(lang: string, key: string, vars: Record<string, string | number> = {}): string {
	const lookUp = (path: string): string => path.split('.').reduce((node: any, part) => node?.[part], appI18n(lang))
		?? (() => { throw new Error(`no '${path}' in the ${lang} locale`); })();
	return lookUp(`game.${key}`)
		.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name] ?? `{{${name}}}`))
		.replace(/\$t\(([\w.]+)\)/g, (_, nested) => lookUp(nested));
}

// ── Pages / contexts ──────────────────────────────────────────────────────────

/**
 * A fresh context+page for one player. Contexts are per-player browsers: cookies,
 * storage and the SignalR connection are isolated, exactly like two real devices.
 * Captures every aria-live write into window.__announcements for later assertions.
 * The default context simulates a browser without ariaNotify, so live-region assertions
 * still cover the compatibility path even if the test browser gains native support.
 *
 * `touch` is what a PHONE is, and it is not a narrow window: setting it makes Chromium
 * report `(hover: none)` / `(pointer: coarse)`, which is the only way a spec can reach
 * the layouts a hoverless pointer gets. Resizing the viewport alone leaves `hover: hover`
 * matching, so a hover-only affordance stays "visible" to the test and its E2E coverage
 * is an illusion — which is exactly how the journey hand shipped a toolbar no phone
 * could open (journey-touch.spec.ts). It pairs with a phone-sized `viewport`.
 */
export async function newPlayerPage(
	browser: Browser,
	locale = 'es-ES',
	options: {
		reducedMotion?: 'reduce' | 'no-preference';
		touch?: boolean;
		viewport?: { width: number; height: number };
		nativeAnnouncements?: boolean;
	} = {},
): Promise<Page> {
	const context = await browser.newContext({
		baseURL: E2E_BASE_URL,
		locale,
		reducedMotion: options.reducedMotion ?? 'reduce',
		...(options.touch ? { hasTouch: true } : {}),
		...(options.viewport ? { viewport: options.viewport } : {}),
	});
	// Handed to the test's teardown, which closes it. Nothing used to, and a full run ended with
	// dozens of live contexts holding open connections — the load that makes later tests flaky.
	trackPlayerContext(context);
	await installAxeAudit(context);
	await installCoverage(context);
	if (!options.nativeAnnouncements) {
		await context.addInitScript(() => Object.defineProperty(document, 'ariaNotify', { configurable: true, value: undefined }));
	}
	// Context-level so EVERY page in this player's browser gets the collector —
	// including a page reopened after a disconnect (the reconnection flow).
	await context.addInitScript(() => {
		const voiceDevices = {
			microphones: [
				{ deviceId: 'mic-built-in', label: 'Built-in microphone' },
				{ deviceId: 'mic-usb', label: 'USB headset' },
			],
			outputs: [
				{ deviceId: 'out-speakers', label: 'Speakers' },
				{ deviceId: 'out-headset', label: 'USB headset' },
			],
			outputSelectionSupported: true,
			outputPromptSupported: false,
		};
		const promptedOutput = { deviceId: 'out-dock', label: 'Dock speakers' };
		(window as any).__corroVoiceDeviceProvider = {
			getAvailableDevices: async () => voiceDevices,
			requestOutputDevice: async () => voiceDevices.outputPromptSupported ? promptedOutput : null,
		};
		// The E2E server mints harmless test credentials; this deterministic browser transport
		// exercises the real panel, SignalR authorization and Axe states without contacting an
		// SFU or asking CI machines for a microphone.
		(window as any).__corroVoiceTransportFactory = (callbacks: any) => {
			let participants: any[] = [];
			let activeSpeakers: any[] = [];
			const microphoneChanges: string[] = [];
			const outputChanges: string[] = [];
			const transport = {
				connectedWith: null as null | { url: string; token: string },
				disconnects: 0,
				async connect(url: string, token: string, preferences?: any) {
					transport.connectedWith = { url, token };
					(window as any).__voiceTest.connectedPreferences = preferences ?? null;
					const match = /^e2e-[^-]+-(.+)$/.exec(token);
					const id = match?.[1] ?? 'local-player';
					let name = 'Player';
					try {
						const games = JSON.parse(localStorage.getItem('corro_games') ?? '[]');
						name = games.find((game: any) => game.playerId === id)?.playerName ?? name;
					} catch { /* fallback name is sufficient for transport testing */ }
					participants = [{ id, name, local: true, muted: false, speaking: false, volume: 1 }];
					callbacks.onParticipantsChanged(participants);
				},
				async disconnect() { transport.disconnects++; },
				async setMuted(muted: boolean) {
					participants = participants.map(p => p.local ? { ...p, muted } : p);
					callbacks.onParticipantsChanged(participants);
				},
				setParticipantVolume(id: string, volume: number) {
					participants = participants.map(p => p.id === id ? { ...p, volume } : p);
					callbacks.onParticipantsChanged(participants);
				},
				async getDeviceSnapshot() {
					return voiceDevices;
				},
				async setMicrophoneDevice(id: string) { microphoneChanges.push(id); callbacks.onDevicesChanged(); },
				async setOutputDevice(id: string) { outputChanges.push(id); callbacks.onDevicesChanged(); },
				async requestOutputDevice() {
					if (!voiceDevices.outputPromptSupported) return null;
					outputChanges.push(promptedOutput.deviceId);
					return promptedOutput;
				},
				getParticipants: () => participants,
				getActiveSpeakers: () => activeSpeakers,
			};
			(window as any).__voiceTest = {
				transport,
				microphoneChanges,
				outputChanges,
				connectedPreferences: null,
				addRemote(id: string, name: string) {
					const participant = { id, name, local: false, muted: false, speaking: false, volume: 1 };
					participants = [...participants.filter(p => p.id !== id), participant];
					callbacks.onParticipantJoined(participant);
					callbacks.onParticipantsChanged(participants);
				},
				setSpeaking(id: string, speaking: boolean) {
					participants = participants.map(p => p.id === id ? { ...p, speaking } : p);
					activeSpeakers = participants.filter(p => p.speaking);
					callbacks.onParticipantsChanged(participants);
				},
				setMuted(id: string, muted: boolean) {
					participants = participants.map(p => p.id === id ? { ...p, muted } : p);
					callbacks.onParticipantsChanged(participants);
				},
				setLocalMuted(muted: boolean) {
					participants = participants.map(p => p.local ? { ...p, muted } : p);
					callbacks.onParticipantsChanged(participants);
				},
				setOutputSelectionSupported(supported: boolean) {
					voiceDevices.outputSelectionSupported = supported;
				},
				setOutputPromptSupported(supported: boolean) {
					voiceDevices.outputPromptSupported = supported;
				},
			};
			return transport;
		};

		const log: string[] = [];
		(window as any).__announcements = log;
		const push = (text: string | null | undefined) => {
			const t = text?.trim();
			if (t && log[log.length - 1] !== t) log.push(t);
		};
		// Read the MUTATION RECORDS, not the region's current text: the announcer CLEARS the
		// live region ~300ms after writing, and observer callbacks can batch the write and the
		// clear together — reading textContent then would miss the line entirely. The added
		// nodes in each record keep their text even after removal, so nothing transient is lost.
		const observer = new MutationObserver(records => {
			for (const r of records) {
				const el = r.target instanceof Element ? r.target : r.target.parentElement;
				// Match by the aria-live ATTRIBUTE: the board's static polite region carries
				// no class (only announcer-created ones do), and the attribute is what matters.
				if (!el?.closest?.('[aria-live]')) continue;
				if (r.type === 'characterData') push(r.target.textContent);
				else r.addedNodes.forEach(n => push(n.textContent));
			}
		});
		// The regions move between <body> and open modals (setAnnouncerHost), so observe
		// the whole document.
		document.addEventListener('DOMContentLoaded', () => {
			observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
		});
	});
	return await context.newPage();
}

/**
 * Waits until an announcement matching the pattern has been voiced on this page
 * (i.e. written into an aria-live region — what a screen reader would read).
 */
export async function expectAnnouncement(page: Page, pattern: RegExp): Promise<void> {
	// A bounded wait (NOT the whole test timeout): a missed announcement must fail fast
	// enough to still dump what WAS heard before the runner tears the page down.
	await page.waitForFunction(
		({ source, flags }) => {
			const log: string[] = (window as any).__announcements ?? [];
			return log.some(line => new RegExp(source, flags).test(line));
		},
		{ source: pattern.source, flags: pattern.flags },
		{ timeout: 15_000 },
	).catch(async (e) => {
		const log = await page.evaluate(() => (window as any).__announcements ?? []);
		throw new Error(`No announcement matched ${pattern}.\nHeard so far:\n- ${log.join('\n- ')}\n${e}`);
	});
}

/** The same wait for an exact line, wherever in the utterance it was merged. */
export async function expectSpoken(page: Page, line: string): Promise<void> {
	await expectAnnouncement(page, new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}

/** Forget what was heard, so the next wait can only be satisfied by something new. */
export async function forgetAnnouncements(page: Page): Promise<void> {
	await page.evaluate(() => { ((window as any).__announcements as string[]).length = 0; });
}

export interface AnnouncementHandUpdateOrder {
	announcementAt: number;
	handUpdateAt: number;
}

/**
 * Observe one server action's matching live-region write and the next hand mutation.
 * On a keyboard the line leads and the gap is deliberate; on a touch screen or a Mac the hand does.
 */
export async function watchAnnouncementAndHandUpdate(
	page: Page,
	pattern: RegExp,
): Promise<() => Promise<AnnouncementHandUpdateOrder>> {
	await page.evaluate(({ source, flags }) => {
		(window as any).__announcementHandOrderObserver?.disconnect();
		const timeline: AnnouncementHandUpdateOrder = {
			announcementAt: 0,
			handUpdateAt: 0,
		};
		(window as any).__announcementHandOrder = timeline;

		const matchingAddedText = (record: MutationRecord): boolean => {
			const texts = record.type === 'characterData'
				? [record.target.textContent ?? '']
				: Array.from(record.addedNodes, node => node.textContent ?? '');
			return texts.some(text => new RegExp(source, flags).test(text));
		};
		const observer = new MutationObserver(records => {
			for (const record of records) {
				const element = record.target instanceof Element
					? record.target
					: record.target.parentElement;
				if (!timeline.announcementAt
					&& element?.closest('[aria-live]')
					&& matchingAddedText(record)) {
					timeline.announcementAt = performance.now();
				}
				if (!timeline.handUpdateAt && element?.closest('.hand-panel__list')) {
					timeline.handUpdateAt = performance.now();
				}
			}
		});
		observer.observe(document.documentElement, {
			subtree: true,
			childList: true,
			characterData: true,
		});
		(window as any).__announcementHandOrderObserver = observer;
	}, { source: pattern.source, flags: pattern.flags });

	return async () => {
		await page.waitForFunction(() => {
			const timeline = (window as any).__announcementHandOrder as AnnouncementHandUpdateOrder | undefined;
			return !!timeline?.announcementAt && !!timeline?.handUpdateAt;
		}, undefined, { timeout: 15_000 });
		return await page.evaluate(() => {
			(window as any).__announcementHandOrderObserver?.disconnect();
			return (window as any).__announcementHandOrder as AnnouncementHandUpdateOrder;
		});
	};
}

// ── Lobby flow (through the real UI) ─────────────────────────────────────────

/**
 * Loads the lobby and waits until its init() has fully finished. The init ends with
 * showView('view-home') + refreshSavedGames(), so a click issued mid-init would be
 * undone by that final view switch; the "your games" content (empty hint or list)
 * renders strictly AFTER it, making it the reliable readiness anchor.
 */
export async function gotoLobbyHome(page: Page): Promise<void> {
	await page.goto('/');
	await expect(page.locator('#your-games-empty, #your-games-list li').first()).toBeVisible();
}

/**
 * Pick a shipped board from the catalogue below the search field. Address it by ID rather than
 * its name in the current language. Reopen the result list when it is collapsed.
 */
export async function chooseBoard(
	page: Page,
	boardId: string,
	options: {
		/**
		 * Wait for the package to finish staging (the default). Pass false only to observe the
		 * staging itself — a spec asserting the transient loading state would otherwise be waiting
		 * for the very thing it means to catch in flight.
		 */
		waitForStaging?: boolean;
	} = {},
): Promise<void> {
	const option = page.locator(`#board-listbox [data-item-id="${boardId}"]`);
	const field = page.locator('#board-selector');
	if (await page.locator('#board-listbox[hidden]').count()) {
		await field.click();
	}
	await expect(option).toBeVisible();
	const label = (await option.textContent())!;
	await option.click();
	await expect(field).toHaveValue(label);
	await expect(page.locator('#board-listbox')).toBeHidden();
	if (options.waitForStaging === false) return;
	// Choosing STAGES the package, which repaints the pieces, the seats and the rules from it.
	// Returning before that lands lets a spec fill a control the repaint is about to replace — the
	// seat it just chose vanishes and the game is created with a different one. The form says when
	// it is done: aria-busy is set for exactly that window.
	await expect(page.locator('#create-form')).not.toHaveAttribute('aria-busy', 'true');
}

/** Creates a game on the given shipped board and returns the invite code. */
/**
 * Type a player's name, unless the form has stopped asking for one. Creating or joining while
 * signed in uses the account's own name, so the field is hidden and filled already — and a test
 * that insisted on typing into it would be testing the form of a signed-out player while pretending
 * to be a signed-in one.
 */
async function fillNameIfAsked(page: Page, selector: string, name: string): Promise<void> {
	const field = page.locator(selector);
	if (await field.isVisible()) await field.fill(name);
}

/** The create form's colour choice, by the rule value each option stands for. */
const SIDE_VALUES = { white: 'host', black: 'guest', random: 'random' } as const;

export async function createGame(
	page: Page,
	hostName: string,
	boardId: string,
	opts: {
		/** Toggle rules by boolean; a CHOICE rule by the option id to select; a NUMBER by its value. */
		houseRules?: Record<string, boolean | string | number>;
		/** The host's colour, in a game that gives its players a side instead of a token. */
		side?: 'white' | 'black' | 'random';
		seat?: string;
		maxPlayers?: number;
		teamCount?: number;
		contentLanguage?: string;
	} = {},
): Promise<string> {
	await gotoLobbyHome(page);
	await page.click('#go-create-btn');
	await chooseBoard(page, boardId);
	// Staging the package re-renders the token list with the BOARD's own pieces
	// (from its manifest); waiting for the first of them proves the package is
	// active before submitting — a generic label could still be a built-in piece.
	const firstPackageToken = packageManifest(boardId).tokens?.[0].id as string | undefined;
	const tokenList = page.locator('#token-fieldset .token-list');
	if (firstPackageToken) {
		await expect(tokenList.locator(`input[value="${firstPackageToken}"]`)).toBeAttached();
	} else {
		await expect(page.locator('#side-fieldset')).toBeVisible();
		await expect(page.locator('#token-fieldset')).toBeHidden();
	}
	// Flip declared toggle house rules in the package rules panel before creating.
	// The long create form defeats Playwright's scroll-into-view inside this lobby (same as
	// the token radios), so drive the controls by events rather than positional clicks.
	// Rules go FIRST: a board's seating rule (Forbidden Words, everyone for themselves) decides
	// which table sizes the player-count selector offers at all.
	const houseRules = Object.entries(opts.houseRules ?? {});
	if (houseRules.length > 0) {
		await page.locator('#rules-details').evaluate(el => { (el as HTMLDetailsElement).open = true; });
		for (const [ruleId, value] of houseRules) {
			if (typeof value === 'string') {
				// A choice rule is a radio group: pick the option by its value. A real click, as a
				// host's would be: the lobby listens for the change it raises.
				await page.locator(`#package-rules [data-rule-id="${ruleId}"][value="${value}"]`)
					.dispatchEvent('click');
				continue;
			}
			const box = page.locator(`#package-rules [data-rule-id="${ruleId}"]`);
			if (typeof value === 'number') {
				// A number field: set it and announce the change the way typing would, since the
				// lobby keeps the conditional rules in step by listening for it.
				await box.evaluate((el, figure) => {
					(el as HTMLInputElement).value = String(figure);
					el.dispatchEvent(new Event('change', { bubbles: true }));
				}, value);
				continue;
			}
			if (await box.isChecked() !== value) await box.dispatchEvent('click');
		}
	}
	// Player count next: the journey team-count options depend on it.
	if (opts.maxPlayers) await page.selectOption('#max-players', String(opts.maxPlayers));
	if (opts.teamCount) await page.selectOption('#team-count', String(opts.teamCount));
	if (opts.contentLanguage) await page.selectOption('#content-language', opts.contentLanguage);
	// A signed-in player is not asked for a name at all: the account already has one, and the form
	// says which. So the field is only filled when the form is actually asking.
	await fillNameIfAsked(page, '#host-name', hostName);
	// The real control is an invisible radio absolutely positioned inside the label (the
	// label is the visual), so its own geometry is useless to Playwright's hit testing.
	// Dispatch the click as an event: same app-visible behaviour (checked + change), no geometry.
	if (firstPackageToken) await tokenList.locator('input.token-radio').first().dispatchEvent('click');
	if (opts.side) {
		await page.locator(`#side-list input[value="${SIDE_VALUES[opts.side]}"]`).dispatchEvent('click');
	}
	// Race boards: pick a specific seat (squadron colour); default = the first one.
	if (opts.seat) {
		await page.locator(`#seat-list input[value="${opts.seat}"]`).dispatchEvent('click');
	}
	// Flake forensics: creating has failed intermittently under machine load with
	// #lobby-code just staying empty, which the bare assertion reports as nothing but a
	// timeout. Capture the page's console around the click so the NEXT occurrence tells
	// us WHAT broke (a surfaced lobby error, a SignalR drop, an unhandled rejection…).
	const consoleLog: string[] = [];
	const onConsole = (msg: { type(): string; text(): string }) =>
		consoleLog.push(`[${msg.type()}] ${msg.text()}`);
	const onPageError = (err: Error) => consoleLog.push(`[pageerror] ${err.message}`);
	page.on('console', onConsole);
	page.on('pageerror', onPageError);
	try {
		await page.click('#create-button');
		// Package-authored notices deliberately pause creation in a native confirmation
		// dialog. The helper already knows the selected shipped package, so acknowledge its
		// notice through the real UI before waiting for the lobby code.
		if (packageManifest(boardId).warning) {
			const notice = page.locator('.game-dialog.dialog-confirm');
			await expect(notice).toBeVisible();
			await notice.locator('.btn-primary').click();
		}
		// Creating lands at the TABLE — the game page, where the group waits with the chat and
		// the voice room — except on a team board, which still stops at the lobby's waiting room
		// because arranging the teams has not moved yet (docs/tables.md). Only one of the two
		// exists per page, so the combined selector resolves wherever the host ended up.
		const codeEl = page.locator('#table-code, #lobby-code');
		try {
			await expect(codeEl).not.toBeEmpty();
		} catch (e) {
			const visibleError = (await page.locator('#error-message').textContent().catch(() => null))?.trim();
			throw new Error(
				`createGame: the invite code stayed empty after clicking create.\n`
				+ `Visible lobby error: ${visibleError || '(none)'}\n`
				+ `Console tail:\n- ${consoleLog.slice(-15).join('\n- ') || '(silent)'}\n${e}`);
		}
		return (await codeEl.textContent())!.trim();
	} finally {
		page.off('console', onConsole);
		page.off('pageerror', onPageError);
	}
}

/** Opens the join form for a code and fills the name — everything but the final submit. */
export async function openJoinForm(page: Page, code: string, playerName: string): Promise<void> {
	await gotoLobbyHome(page);
	await page.click('#go-join-btn');
	await page.fill('#lobby-code-input', code);
	await page.click('#validate-code-button');
	await expect(page.locator('#join-step2')).toBeVisible();
	await fillNameIfAsked(page, '#player-name-step2', playerName);
}

/** Joins an existing game by invite code (second browser context). */
export async function joinGame(
	page: Page, code: string, playerName: string, opts: { seat?: string } = {},
): Promise<void> {
	await openJoinForm(page, code, playerName);
	// Taken tokens are aria-disabled + data-taken (never `disabled`): pick the first free.
	// Where the table gives each seat its side there is none to pick.
	if (await page.locator('#join-token-fieldset').isVisible()) {
		await page.locator('#join-token-list input.token-radio:not([data-taken])').first().dispatchEvent('click');
	}
	if (opts.seat) {
		await page.locator(`#join-seat-list input[value="${opts.seat}"]`).dispatchEvent('click');
	}
	await page.click('#join-final-button');
	// Joining lands at the table (or the waiting room, on a team board — see createGame).
	await expect(page.locator('#table-view, #lobby-joined')).toBeVisible();
}

/**
 * Host starts the game; every page lands on the board with its action bar live.
 * In the E2E environment the turn order is the JOIN order, so the host moves first.
 */
export async function startGame(host: Page, allPages: Page[]): Promise<void> {
	// From the table (the game page) or, on a team board, from the lobby's waiting room.
	await host.locator('#table-start-btn, #start-game-btn').click();
	for (const page of allPages) {
		await page.waitForURL(/board\.html/);
		// Family-agnostic readiness: spatial families render their cells, card families
		// render hand rows, and Forbidden Words renders its role activity surface.
		await expect(page.locator(
			'#board .square, #board .race-cell, #board .track-cell, #board .trivia-cell, '
			+ '#board .chess-square, #board .hand-card, #board .forbidden-shell, #board .categories-shell',
		).first()).toBeVisible();
	}
}

/** Open one of the two menus of the bar at the top of a table: "help" or "settings". */
export async function openHeaderMenu(page: Page, menu: 'help' | 'settings') {
	await page.locator(`#${menu}-button`).click();
	return page.locator('.popup-menu');
}

/** Change to the other theme from the settings menu, at a table or in the lobby. */
export async function switchTheme(page: Page): Promise<void> {
	const menu = await openHeaderMenu(page, 'settings');
	await menu.getByRole('menuitemcheckbox').nth(1).click();
	await expect(menu).toBeHidden();
}

// ── Board actions ─────────────────────────────────────────────────────────────

/** An action-bar button by its stable action id (rollDice, buyProperty, endTurn…). */
export function actionButton(page: Page, actionId: string) {
	return page.locator(`.action-bar-button[data-action-id="${actionId}"]`);
}

/** A board square's accessible node (its aria-label is what a screen reader speaks). */
export function square(page: Page, index: number) {
	return page.locator(`#board .square[data-index="${index}"]`);
}

/** A chess square by its name ("e4"). */
export function chessSquare(page: Page, name: string) {
	return page.locator(`#board .chess-square[data-square="${name}"]`);
}

/** Type a chess move from the keyboard: G on the board, the move, Enter. */
export async function typeChessMove(page: Page, move: string): Promise<void> {
	await page.locator('#board').focus();
	await page.keyboard.press('g');
	const input = page.locator('#chess-typed-move');
	await expect(input).toBeFocused();
	await input.fill(move);
	await page.keyboard.press('Enter');
}

/** Scripts the two dice and rolls from this player's action bar. */
export async function roll(page: Page, die1: number, die2: number): Promise<void> {
	await scriptDice(die1, die2);
	await actionButton(page, 'rollDice').click();
}

/** Confirms the pending purchase through the buy dialog. */
export async function buyPendingProperty(page: Page): Promise<void> {
	await actionButton(page, 'buyProperty').click();
	const dialog = page.locator('.game-dialog.dialog-purchase');
	await expect(dialog).toBeVisible();
	await dialog.locator('.btn-primary').click();
}

/**
 * Declines the property you're standing on by ENDING the turn — clicking through the
 * "you could still buy this" forfeit confirmation (auction or discard, per the house rule).
 * Use wherever a test deliberately passes on a buyable it just landed on; a plain
 * `actionButton(page, 'endTurn').click()` would only open the confirm and stall.
 */
export async function declineByEndingTurn(page: Page): Promise<void> {
	await actionButton(page, 'endTurn').click();
	const confirm = page.locator('.game-dialog.dialog-confirm');
	await expect(confirm).toBeVisible();
	await confirm.locator('.btn-primary').click();
}

/**
 * Open the account settings, which live on the settings SCREEN rather than in a dialog.
 *
 * A helper rather than five copies: the settings moved out of a `<dialog>` and every spec that
 * touches an account had its own three lines for opening one. The next move would have cost the
 * same five edits again.
 *
 * Lands with the profile tab showing, which is where the account itself lives.
 */
export async function openAccountSettings(page: Page): Promise<void> {
	const item = page.getByRole('menuitem', { name: appI18n('es').account.settingsMenu as string });
	const view = page.locator('#view-settings');
	const content = page.locator('.account-settings');

	// Opening takes TWO clicks — the menu, then the item — and the account bar rebuilds itself
	// whenever the session changes under it, which can take the open menu away in between.
	//
	// What is retried is the OUTCOME, not the click: a click that lands on a menu about to be
	// replaced succeeds and opens nothing, so "the item was clickable" is the wrong thing to
	// believe.
	//
	// The per-step budget is generous on purpose. A first draft capped each step at four seconds
	// inside a suite whose ordinary tolerance is twenty-five, so under four parallel shards this
	// helper gave up long before anything else would have — and every account test failed at once
	// while the same suite passed perfectly when run serially.
	const step = 12_000;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			await page.locator('#account-manage-btn').click({ timeout: step });
			await item.click({ timeout: step });
			await expect(view).toBeVisible({ timeout: step });
			await expect(content).toBeVisible({ timeout: step });
			return;
		} catch (error) {
			if (attempt === 1) throw error;
			// Leave no half-open menu behind for the next attempt to click through.
			await page.keyboard.press('Escape');
		}
	}
}

/** Leave the settings screen the way its own control does. */
export async function closeAccountSettings(page: Page): Promise<void> {
	await page.locator('#settings-back-btn').click();
	await expect(page.locator('#view-settings')).toBeHidden();
}

/** Sign out through the account menu, which is where it lives now. */
export async function signOutFromMenu(page: Page): Promise<void> {
	await page.locator('#account-manage-btn').click();
	await page.getByRole('menuitem', { name: appI18n('es').account.signOut as string }).click();
}
