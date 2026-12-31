import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { lastAnnouncementsItem, openDialogItems } from '../src/boardActionMenus.js';
import { announcementHistory, createAnnouncer, recordAnnouncementHistory } from '../src/announcer.js';

/** What "More game actions" adds in every game for whoever has none of the keys. */

before(() => { setupDom(); installFakeI18next('en'); });
beforeEach(() => { document.body.innerHTML = ''; });

const t = (key: string, vars?: Record<string, unknown>) => (globalThis as any).window.i18next.t(key, vars) as string;

test('the last announcements are read newest first, and choosing one says it again', () => {
	const said: string[] = [];
	const empty = lastAnnouncementsItem([], text => said.push(text), t);
	assert.equal(empty.disabled, true);
	assert.equal(empty.reason, 'No announcements yet');

	createAnnouncer();
	assert.deepEqual(announcementHistory(), []);
	for (let i = 1; i <= 12; i++) recordAnnouncementHistory(`Line ${i}.`);
	const items = lastAnnouncementsItem(announcementHistory(), text => said.push(text), t).submenu!.items;
	assert.deepEqual(items.map(item => item.label), Array.from({ length: 10 }, (_, i) => `Line ${12 - i}.`));
	items[1].onSelect!();
	assert.deepEqual(said, ['Line 11.']);
});

test('every open floating question has a way back to it; an auction and a modal do not', () => {
	document.body.innerHTML = `
		<dialog open data-modal="false" class="auction-dialog"><h2 class="dialog-title">Auction</h2><button>Bid</button></dialog>
		<dialog open data-modal="true"><h2 class="dialog-title">Rules</h2><button>Close</button></dialog>
		<dialog open data-modal="false" class="dialog--minimized"><h2 class="dialog-title">Choose a piece</h2><button class="dialog-minimize">Expand</button><button id="first">One</button></dialog>`;
	const dialog = document.querySelector('.dialog--minimized')!;
	const items = openDialogItems(document, t);
	assert.deepEqual(items.map(item => item.label), ['Go back to: Choose a piece']);
	items[0].onSelect!();
	assert.equal(document.activeElement?.id, 'first');
	assert.equal(dialog.classList.contains('dialog--minimized'), false, 'its buttons are on the page again');
});

test('going back to a question that opened on its text reads the text again, not only its first answer', () => {
	document.body.innerHTML = `
		<dialog open data-modal="false"><h2 class="dialog-title">Answer</h2><p id="question" tabindex="-1" autofocus>Who?</p><button>Yes</button></dialog>`;
	openDialogItems(document, t)[0].onSelect!();
	assert.equal(document.activeElement?.id, 'question');
});
