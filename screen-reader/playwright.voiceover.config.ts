import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/**
 * The same suite rules and server as NVDA's, heard by VoiceOver on a Mac over WebKit, the engine of
 * Safari. It is not an iPhone: gestures, the rotor and the timing of iOS stay for a person to try.
 */
export default defineConfig(base, {
	testDir: './voiceover',
	use: { browserName: 'webkit' },
});
