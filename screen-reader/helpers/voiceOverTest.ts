import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import { macOSActivateId } from '@guidepup/guidepup';
import { voiceOverTest, type VoiceOverPlaywright } from '@guidepup/playwright';
import { attachSpeech, heard, normalise } from './speech';

export { expect } from '@playwright/test';

const run = promisify(execFile);

export interface Said { at: number; phrase: string }

/**
 * Everything VoiceOver says while `action` runs and for `tail` ms after it, with the moment each
 * phrase began. Guidepup's own log waits out the length of a phrase before it looks again, so a
 * phrase that another one cut short is the very thing it can miss.
 */
export async function listen(action: () => Promise<void>, tail = 5_000): Promise<Said[]> {
	const said: Said[] = [];
	const start = Date.now();
	let until = Infinity;
	let last = await lastPhrase();
	const sampling = (async () => {
		while (Date.now() < until) {
			const phrase = await lastPhrase();
			if (phrase && phrase !== last) said.push({ at: Date.now() - start, phrase: normalise(phrase) });
			last = phrase || last;
		}
	})();
	try {
		await action();
	} finally {
		until = Date.now() + tail;
		await sampling;
	}
	console.log(said.map(({ at, phrase }) => `[VoiceOver] +${at}ms ${phrase}`).join('\n'));
	return said;
}

/** What was said, as one line. */
export function spoken(said: Said[]): string {
	return said.map(({ phrase }) => phrase).join(' ');
}

async function lastPhrase(): Promise<string> {
	try {
		return (await run('osascript', ['-e', 'tell application "VoiceOver" to return content of last phrase'])).stdout.trim();
	} catch {
		return ''; // nothing said yet
	}
}

/** Hand the page to VoiceOver, with a fresh queue of chance on the server. */
export async function readerOn(page: Page, voiceOver: VoiceOverPlaywright): Promise<void> {
	await page.request.post('/e2e/reset');
	page.on('console', message => { if (message.text().startsWith('[key]')) console.log(message.text()); });
	await page.evaluate(() => {
		document.addEventListener('keydown', e => console.debug(`[key] ${e.key} on ${(document.activeElement as HTMLElement).outerHTML.slice(0, 80)}`), true);
	});
	await voiceOver.navigateToWebContent();
	await browserInFront();
}

/** Put the focus on a control and VoiceOver's own cursor with it; the log starts with its name. */
export async function arriveAt(control: Locator, voiceOver: VoiceOverPlaywright): Promise<void> {
	await control.focus();
	await voiceOver.clearSpokenPhraseLog();
	await voiceOver.perform(voiceOver.keyboardCommands.moveCursorToKeyboardFocus);
}

/** Move VoiceOver's cursor on, one item at a time as a flick does, and return what each step said. */
export async function walkOn(voiceOver: VoiceOverPlaywright, steps: number): Promise<string[]> {
	const walk: string[] = [];
	for (let i = 0; i < steps; i++) {
		await voiceOver.clearSpokenPhraseLog();
		await voiceOver.next();
		walk.push(await heard(voiceOver));
		console.log(`[VoiceOver] flick ${i + 1}: ${walk[i]}`);
	}
	return walk;
}

/** Every VoiceOver command leaves VoiceOver as the active application, and a key goes to that one. */
async function browserInFront(): Promise<void> {
	await macOSActivateId('org.webkit.Playwright');
}

/** A key for the page, typed on the keyboard with VoiceOver running. */
export async function press(voiceOver: VoiceOverPlaywright, key: string, options?: { capture: boolean }): Promise<void> {
	await browserInFront();
	await voiceOver.press(key, options);
}

export const test = voiceOverTest.extend({
	voiceOverStartOptions: { capture: true },
	voiceOver: async ({ voiceOver }, use, testInfo) => {
		try {
			await use(voiceOver);
		} finally {
			await attachSpeech(voiceOver, testInfo, 'voiceover-spoken-phrases');
		}
	},
});
