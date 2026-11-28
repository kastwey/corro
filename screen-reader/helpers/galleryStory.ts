import type { NVDAPlaywright } from '@guidepup/playwright';
import type { Page } from '@playwright/test';
import { bringWindowToFront } from './windowFocus';

/** Open one story, hand the page to NVDA, and move the reader onto the first control of the story. */
export async function openStory(page: Page, nvda: NVDAPlaywright, id: string, firstControl: string) {
	await page.goto(`/gallery.html?story=${id}`, { waitUntil: 'load' });
	await page.locator('#story-host > *').first().waitFor();
	// The browser window above every other application FIRST: Guidepup only looks
	// through the next ten windows, and a developer's desktop has more than that.
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();
	// DOM focus on the first control of the story. Moving focus from the page is how a player's
	// Tab lands there too; NVDA reports the newly focused control, and from here on the test
	// presses keys through NVDA so that the screen reader, not Playwright, owns the keyboard.
	await page.locator(firstControl).first().focus();
	await nvda.clearSpokenPhraseLog();
	// Re-report the focused control so the log starts with what a player hears on arrival.
	await nvda.perform(nvda.keyboardCommands.reportCurrentFocus);
}
