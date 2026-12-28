import { expect, type Page, type TestInfo } from '@playwright/test';

/**
 * Captures a named image, of the full page except on a phone, in Playwright's managed test output and
 * exposes it through the HTML report without writing into the E2E root.
 */
export async function captureScreenshot(
	page: Page,
	testInfo: TestInfo,
	name: string,
): Promise<void> {
	const outputPath = testInfo.outputPath(name);
	// A full-page capture resizes the page, and Chromium forgets on the way that it is a touch
	// screen: whatever the scenario checked next would be checking the mouse layout.
	const touch = await page.evaluate(() => matchMedia('(hover: none)').matches);
	await page.screenshot({ path: outputPath, fullPage: !touch });
	expect(await page.evaluate(() => matchMedia('(hover: none)').matches), 'still the same kind of screen').toBe(touch);
	await testInfo.attach(name, {
		path: outputPath,
		contentType: 'image/png',
	});
}
