import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { voiceOverTest, type VoiceOverPlaywright } from '@guidepup/playwright';
import { attachSpeech, normalise } from './speech';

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
	await voiceOver.navigateToWebContent();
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
