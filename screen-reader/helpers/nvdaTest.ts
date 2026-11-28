import { nvdaTest } from '@guidepup/playwright';
import { attachSpeech } from './speech';

export { expect } from '@playwright/test';

export const test = nvdaTest.extend({
	// Capture every phrase until a second of silence, not just the first (see speech.ts).
	nvdaStartOptions: { capture: true },
	nvda: async ({ nvda }, use, testInfo) => {
		try {
			await use(nvda);
		} finally {
			// Capture the final speech log before Guidepup stops NVDA, even when a test fails.
			await attachSpeech(nvda, testInfo, 'nvda-spoken-phrases');
		}
	},
});
