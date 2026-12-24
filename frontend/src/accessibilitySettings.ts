// accessibilitySettings.ts — how this player wants the game read to them.
//
// The browser keeps a copy, so a board is right from its first word and nobody needs an account.
// The account keeps the one that travels: signed in, its answer wins over the browser's, and an
// account that was never asked takes on what this browser was told.

import {
	asAccessibilitySettings, saveAccessibility,
	type AccessibilitySettings, type AccountSession,
} from './account.js';

const STORAGE_KEY = 'corro.accessibility';
const DEFAULTS: AccessibilitySettings = { squareReading: 'Content' };

interface StoredSettings {
	settings: AccessibilitySettings;
	/** A copy of some account's answer. It must never be handed to the next account to sign in on
	 *  this browser, which may be somebody else's. */
	fromAccount: boolean;
}

/** Where a choice ended up: on the account, in this browser because nobody is signed in, or only
 *  here because the account could not be reached. It applies to the open page in every case. */
export type SaveOutcome = 'account' | 'browser' | 'failed';

export class AccessibilityPreferences {
	/** Null when this browser was never told anything. */
	private stored: StoredSettings | null = null;
	/** One request at a time: each rewrites the account document, and the last choice must win. */
	private queue: Promise<unknown> = Promise.resolve();
	/** Whether something was chosen on this page. A session that arrives later must not undo it. */
	private chosen = false;
	private readonly listeners = new Set<() => void>();

	constructor() {
		try {
			const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
			const settings = asAccessibilitySettings(raw);
			if (settings) this.stored = { settings, fromAccount: raw.fromAccount === true };
		} catch { /* unreadable or blocked storage reads as never told */ }
	}

	get settings(): AccessibilitySettings {
		return this.stored?.settings ?? DEFAULTS;
	}

	/** Called after a setting changes, so what is already on screen can be described again. */
	onChange(listener: () => void): void {
		this.listeners.add(listener);
	}

	/** Applies at once, and always asks the server: a session read that failed, or a sign-in from
	 *  another tab, would make this page wrong about whether there is an account to save to. */
	save(fetchImpl: typeof fetch, settings: AccessibilitySettings): Promise<SaveOutcome> {
		this.chosen = true;
		this.keep(settings, false);
		return this.inTurn(async () => {
			const result = await saveAccessibility(fetchImpl, settings);
			if (result === 'signed_out') return 'browser';
			if (result !== 'ok') return 'failed';
			this.keep(this.settings, true);
			return 'account';
		});
	}

	/** Bring this browser and an account into agreement, once it is known whose it is. */
	sync(fetchImpl: typeof fetch, session: Promise<AccountSession>): Promise<void> {
		return this.inTurn(async () => this.agreeWith(fetchImpl, await session));
	}

	private inTurn<T>(task: () => Promise<T>): Promise<T> {
		const result = this.queue.then(task);
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async agreeWith(fetchImpl: typeof fetch, session: AccountSession): Promise<void> {
		if (!session.user || this.chosen) return;
		if (session.user.accessibility) {
			this.keep(session.user.accessibility, true);
			return;
		}
		if (!this.stored || this.stored.fromAccount) return;
		if (await saveAccessibility(fetchImpl, this.settings) === 'ok') this.keep(this.settings, true);
	}

	private keep(settings: AccessibilitySettings, fromAccount: boolean): void {
		const changed = this.settings.squareReading !== settings.squareReading;
		this.stored = { settings, fromAccount };
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, fromAccount }));
		} catch { /* a blocked storage costs the choice on reload, not now */ }
		if (changed) this.listeners.forEach(listener => listener());
	}
}

/** The one this page reads and changes. */
export const accessibility = new AccessibilityPreferences();
