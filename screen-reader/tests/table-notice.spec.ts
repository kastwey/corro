import { openTable } from '../helpers/botMatch';
import { test, expect } from '../helpers/nvdaTest';
import { heardDuring, NVDA } from '../helpers/speech';
import { bringWindowToFront } from '../helpers/windowFocus';

// The notice that a table's match could not be recovered. No match is running, so no server voice
// speaks it: what the player hears is the dialog itself, which therefore has to say everything on
// entry, and the table again when it closes. It opens by itself when the page loads, with no key
// behind it, so both halves are listened to with `heardDuring`.

test('a lost match: NVDA reads the dialog as it opens, and the table when it closes', async ({ page, nvda }) => {
	await openTable(page, 'snakes-and-ladders');
	const gameId = new URL(page.url()).searchParams.get('gameId')!;
	// Only a server stopped mid-match leaves a table like this; from here on it is the real path.
	expect((await page.request.post(`/e2e/games/${encodeURIComponent(gameId)}/match/strand`)).ok()).toBe(true);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();

	const notice = page.getByRole('dialog', { name: 'The match could not be recovered' });
	const opening = await heardDuring(nvda, async () => {
		await page.reload();
		await expect(notice.getByRole('button')).toBeFocused();
	});
	expect(opening, 'a native <dialog> is announced as a dialog').toMatch(NVDA.dialog);
	expect(opening, 'the title names the dialog').toContain('could not be recovered');
	expect(opening, 'the described-by message is read on entry').toContain('keeps their seat');
	expect(opening, 'the host is told the next match is theirs to start').toContain('you can start a new one');
	expect(opening, 'focus lands on the one answer').toMatch(NVDA.button);
	expect(opening).toContain('close');

	const closing = await heardDuring(nvda, async () => {
		await page.keyboard.press('Enter');
		await expect(notice).toBeHidden();
		await expect(page.locator('#table-heading')).toBeFocused();
	});
	expect(closing, 'closing it leaves the player on the table, and says so').toContain('at the table');
});
