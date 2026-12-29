// lobby-startup.spec.ts — the home page is usable before it has finished loading, so whatever
// finishes later must leave the player where they are.

import { test, expect, type Page } from '../helpers/test';
import { newPlayerPage } from '../helpers/game';

/** Opens the home page with its games held back, and returns what lets them through. */
async function openWhileLoading(page: Page): Promise<() => Promise<void>> {
	let release = () => {};
	const held = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/api/packages/shipped', async route => {
		await held;
		await route.continue();
	});
	await page.addInitScript(() => {
		const focused: string[] = [];
		(window as any).__focused = focused;
		document.addEventListener('focusin', event => focused.push((event.target as HTMLElement).id));
	});
	const asked = page.waitForRequest('**/api/packages/shipped');
	await page.goto('/');
	await asked;
	return async () => {
		release();
		// The list of tables is the last thing the startup fills in.
		await expect(page.locator('#your-games-empty')).not.toHaveClass(/hidden/);
	};
}

const focused = (page: Page) => page.evaluate(() => (window as any).__focused as string[]);

test('the home page never moves the focus while it finishes loading', async ({ browser }) => {
	const untouched = await newPlayerPage(browser);
	await (await openWhileLoading(untouched))();
	expect(await focused(untouched), 'nobody asked for the focus').toEqual([]);

	const reading = await newPlayerPage(browser);
	const finish = await openWhileLoading(reading);
	await reading.locator('#go-join-btn').focus();
	await finish();
	await expect(reading.locator('#go-join-btn')).toBeFocused();
	expect(await focused(reading)).toEqual(['go-join-btn']);
});

test('a form opened while the page loads stays open', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	const finish = await openWhileLoading(page);
	await page.locator('#go-create-btn').click();
	const name = page.locator('#host-name');
	await name.fill('Ana');
	await finish();
	await expect(page.locator('#view-create')).toBeVisible();
	await expect(page.locator('#view-home')).toBeHidden();
	await expect(name).toBeFocused();
	await expect(name).toHaveValue('Ana');
	await expect(page.locator('#board-selector'), 'and the games have arrived').not.toHaveValue('');
});
