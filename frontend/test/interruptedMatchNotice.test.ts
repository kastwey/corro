import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { dialogManager } from '../src/dialogManager.js';
import { createInterruptedMatchNotice, noticeStep } from '../src/interruptedMatchNotice.js';
import type { GameInfo } from '../src/models.js';

/**
 * A stored match that cannot be recovered is ended by the server, which writes on the table which
 * seats have still to be told. What is tested here is that a seat is told ONCE: one dialog however
 * many table documents carry the notice, one answer to the server however it is closed, and an
 * answer that got lost sent again without asking the player a second time.
 */

const EN = {
	title: 'The match could not be recovered',
	host: 'The match that was being played at this table could not be recovered, so it has ended. '
		+ 'Everyone keeps their seat, and you can start a new one whenever you are all ready.',
	guest: 'The match that was being played at this table could not be recovered, so it has ended. '
		+ 'Everyone keeps their seat, and the host can start a new one whenever you are all ready.',
};

/** A table at rest whose lost match these seats have yet to hear about. */
const tableWith = (pendingFor: string[] | null, id = 'notice-1'): GameInfo => ({
	gameId: 'g1', hostId: 'ana', inviteCode: 'CODE', status: 'waiting_for_players', maxPlayers: 4,
	players: [],
	interruptedMatch: pendingFor ? { id, atUtc: '2027-01-02T10:00:00Z', pendingFor } : null,
} as GameInfo);

before(() => {
	setupDom();
	installFakeI18next('en');
	const heading = document.createElement('h2');
	heading.id = 'table-heading';
	heading.tabIndex = -1;
	document.body.appendChild(heading);
});

beforeEach(() => {
	// The manager builds its dialog once and keeps it, so the DOM is not wiped between tests.
	dialogManager.init();
	dialogManager.close();
	(document.activeElement as HTMLElement | null)?.blur?.();
});

const dialog = () => document.querySelector('dialog.dialog-match-lost') as HTMLDialogElement | null;
const openDialogs = () => document.querySelectorAll('dialog[open]').length;

/** A notice for one seat, with the answers it sends recorded. */
function seat(options: { me?: string; host?: boolean; acknowledge?: (id: string) => Promise<void> } = {}) {
	const sent: string[] = [];
	const notice = createInterruptedMatchNotice({
		dialogManager,
		t: key => (globalThis as any).window.i18next.t(key),
		acknowledge: options.acknowledge ?? (async id => { sent.push(id); }),
		myPlayerId: () => options.me ?? 'ana',
		amHost: () => options.host ?? false,
	});
	return { notice, sent };
}

/** Escape as the platform delivers it to a modal dialog: `cancel`, then `close` unless refused. */
function pressEscape(target: HTMLDialogElement): void {
	const cancel = new (globalThis as any).window.Event('cancel', { cancelable: true });
	target.dispatchEvent(cancel);
	if (!cancel.defaultPrevented) target.close();
}

// ── The rule ────────────────────────────────────────────────────────────────

test('a table with no lost match asks nothing', () => {
	assert.equal(noticeStep(tableWith(null), 'ana', new Set()), 'none');
	assert.equal(noticeStep({}, 'ana', new Set()), 'none');
	assert.equal(noticeStep(null, 'ana', new Set()), 'none');
	assert.equal(noticeStep(undefined, 'ana', new Set()), 'none');
});

test('a seat that is not listed is not asked', () => {
	// It closed the notice already, sat down afterwards, or is a bot.
	assert.equal(noticeStep(tableWith(['berto']), 'ana', new Set()), 'none');
	assert.equal(noticeStep(tableWith([]), 'ana', new Set()), 'none');
	assert.equal(noticeStep(tableWith(['berto']), 'ana', new Set(['notice-1'])), 'none');
});

test('a listed seat that has not closed the notice is shown it', () => {
	assert.equal(noticeStep(tableWith(['ana', 'berto']), 'ana', new Set()), 'show');
	// Closing an earlier notice says nothing about this one.
	assert.equal(noticeStep(tableWith(['ana'], 'notice-2'), 'ana', new Set(['notice-1'])), 'show');
});

test('a listed seat that closed this notice here sends its answer again', () => {
	assert.equal(noticeStep(tableWith(['ana']), 'ana', new Set(['notice-1'])), 'resend');
});

test('a malformed list is read as nobody', () => {
	const table = { interruptedMatch: { id: 'n', atUtc: '', pendingFor: null } } as unknown as GameInfo;
	assert.equal(noticeStep(table, 'ana', new Set()), 'none');
});

// ── The dialog ──────────────────────────────────────────────────────────────

test('it is a native modal dialog with its title, one plain sentence and one button', () => {
	const { notice } = seat();
	notice.reconcile(tableWith(['ana']));

	const shown = dialog();
	assert.ok(shown, 'the notice is on the page');
	assert.equal(shown.tagName, 'DIALOG');
	assert.equal(shown.open, true);
	assert.equal(shown.dataset.modal, 'true');
	assert.equal(shown.getAttribute('role'), null, 'the native role is kept');

	const title = shown.querySelector('.dialog-title') as HTMLElement;
	assert.equal(title.textContent, EN.title);
	assert.equal(shown.getAttribute('aria-labelledby'), title.id);

	// The message is the dialog's description: one paragraph of text, read on entry.
	const content = shown.querySelector('.dialog-content') as HTMLElement;
	assert.equal(shown.getAttribute('aria-describedby'), content.id);
	assert.equal(content.children.length, 1);
	assert.equal(content.firstElementChild?.tagName, 'P');
	assert.equal(content.firstElementChild?.children.length, 0, 'text only');

	const buttons = shown.querySelectorAll('button');
	assert.equal(buttons.length, 1);
	assert.equal(buttons[0].textContent, 'Close');
	assert.equal(buttons[0].hasAttribute('disabled'), false);
});

test('the message is never parsed as markup', () => {
	const sent: string[] = [];
	const notice = createInterruptedMatchNotice({
		dialogManager,
		t: key => key === 'table.matchLostMessageGuest' ? '<img src=x onerror=alert(1)> <b>lost</b>' : key,
		acknowledge: async id => { sent.push(id); },
		myPlayerId: () => 'ana',
		amHost: () => false,
	});
	notice.reconcile(tableWith(['ana']));

	const paragraph = dialog()!.querySelector('.dialog-content p') as HTMLElement;
	assert.equal(paragraph.textContent, '<img src=x onerror=alert(1)> <b>lost</b>');
	assert.equal(paragraph.querySelector('img, b'), null);
});

test('the host is told they can start another match', () => {
	const { notice } = seat({ host: true });
	notice.reconcile(tableWith(['ana']));
	assert.equal(dialog()!.querySelector('.dialog-content')!.textContent, EN.host);
});

test('a guest is told the host can', () => {
	const { notice } = seat({ host: false });
	notice.reconcile(tableWith(['ana']));
	assert.equal(dialog()!.querySelector('.dialog-content')!.textContent, EN.guest);
});

test('the Spanish wording is the approved one', () => {
	installFakeI18next('es');
	try {
		const host = seat({ host: true });
		host.notice.reconcile(tableWith(['ana']));
		const shown = dialog()!;
		assert.equal(shown.querySelector('.dialog-title')!.textContent, 'No se ha podido recuperar la partida');
		assert.equal(shown.querySelector('.dialog-content')!.textContent,
			'No se ha podido recuperar la partida que se estaba jugando en esta mesa, así que se ha dado '
			+ 'por terminada. Todos conserváis vuestro asiento, y puedes empezar otra cuando estéis.');
		assert.equal(shown.querySelector('button')!.textContent, 'Cerrar');
		dialogManager.close();

		const guest = seat({ host: false });
		guest.notice.reconcile(tableWith(['ana'], 'notice-2'));
		assert.equal(dialog()!.querySelector('.dialog-content')!.textContent,
			'No se ha podido recuperar la partida que se estaba jugando en esta mesa, así que se ha dado '
			+ 'por terminada. Todos conserváis vuestro asiento, y el anfitrión puede empezar otra cuando estéis.');
	} finally {
		dialogManager.close();
		installFakeI18next('en');
	}
});

test('a seat that owes nothing sees nothing and sends nothing', () => {
	const { notice, sent } = seat({ me: 'carla' });
	notice.reconcile(tableWith(['ana', 'berto']));
	notice.reconcile(tableWith(null));
	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, []);
});

// ── Closing it ──────────────────────────────────────────────────────────────

test('closing it with its button tells the server once', () => {
	const { notice, sent } = seat();
	notice.reconcile(tableWith(['ana']));
	assert.deepEqual(sent, [], 'nothing is sent while it is still open');

	dialog()!.querySelector('button')!.click();

	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, ['notice-1']);
});

test('closing it with Escape tells the server once', () => {
	const { notice, sent } = seat();
	notice.reconcile(tableWith(['ana']));

	pressEscape(dialog()!);

	assert.equal(openDialogs(), 0, 'Escape is a way of closing it');
	assert.deepEqual(sent, ['notice-1']);
});

test('closing it puts focus on the table heading, even when nothing held it', () => {
	const { notice } = seat();
	assert.equal(document.activeElement, document.body);
	notice.reconcile(tableWith(['ana']));

	dialog()!.querySelector('button')!.click();

	assert.equal(document.activeElement?.id, 'table-heading');
});

// ── Once ────────────────────────────────────────────────────────────────────

test('the same notice on two table documents opens one dialog', () => {
	// The first seat to arrive gets it on `matchEnded` and again on `lobbyState`.
	const shows: unknown[] = [];
	const { sent } = seat();
	const notice = createInterruptedMatchNotice({
		dialogManager: {
			show: options => { shows.push(options); dialogManager.show(options); },
			close: () => dialogManager.close(),
		},
		t: key => (globalThis as any).window.i18next.t(key),
		acknowledge: async id => { sent.push(id); },
		myPlayerId: () => 'ana',
		amHost: () => false,
	});
	notice.reconcile(tableWith(['ana']));
	notice.reconcile(tableWith(['ana']));

	assert.equal(shows.length, 1);
	assert.equal(openDialogs(), 1);

	dialog()!.querySelector('button')!.click();
	assert.deepEqual(sent, ['notice-1']);
});

test('an answer that was lost is sent again without asking the player again', async () => {
	const attempts: string[] = [];
	let online = false;
	const { notice } = seat({
		acknowledge: async id => {
			attempts.push(id);
			if (!online) throw new Error('connection dropped');
		},
	});
	notice.reconcile(tableWith(['ana']));
	dialog()!.querySelector('button')!.click();
	assert.deepEqual(attempts, ['notice-1']);
	// The refusal is swallowed: it must not surface as an unhandled rejection.
	await new Promise(resolve => setTimeout(resolve, 0));

	// The server still lists the seat on the next table document.
	online = true;
	notice.reconcile(tableWith(['ana']));

	assert.equal(openDialogs(), 0, 'the dialog does not come back');
	assert.deepEqual(attempts, ['notice-1', 'notice-1']);
});

test('table documents arriving while the answer travels do not send it again', async () => {
	let land: () => void = () => {};
	const attempts: string[] = [];
	const { notice } = seat({
		acknowledge: id => {
			attempts.push(id);
			return new Promise<void>(resolve => { land = resolve; });
		},
	});
	notice.reconcile(tableWith(['ana']));
	dialog()!.querySelector('button')!.click();

	// Somebody else moved at the table before the server heard this seat.
	notice.reconcile(tableWith(['ana']));
	notice.reconcile(tableWith(['ana']));
	assert.deepEqual(attempts, ['notice-1']);
	assert.equal(openDialogs(), 0);

	land();
	await new Promise(resolve => setTimeout(resolve, 0));
	// Once it has landed and the seat is off the list, there is nothing left to do.
	notice.reconcile(tableWith([]));
	assert.deepEqual(attempts, ['notice-1']);
});

test('a later lost match is a new notice', () => {
	const { notice, sent } = seat();
	notice.reconcile(tableWith(['ana'], 'notice-1'));
	dialog()!.querySelector('button')!.click();

	notice.reconcile(tableWith(['ana'], 'notice-2'));
	assert.equal(openDialogs(), 1);
	dialog()!.querySelector('button')!.click();

	assert.deepEqual(sent, ['notice-1', 'notice-2']);
});

// ── Never dropped ───────────────────────────────────────────────────────────

/** Lets the look the notice takes after a dialog has closed happen. */
const afterClose = () => new Promise(resolve => setTimeout(resolve, 0));

/** The connection's dialog, as `boardConnection.ts` puts it on the shared modal: no way to close it. */
const showReconnecting = () => dialogManager.show({ title: 'Reconnecting', buttons: [], message: 'Reconnecting to the server.' });

test('it waits while another dialog is open, and is shown once when that one closes', async () => {
	const { notice, sent } = seat();
	let otherClosed = 0;
	dialogManager.show({
		title: 'Something else',
		message: 'Another question is being asked.',
		buttons: [{ label: 'OK', action: () => dialogManager.close() }],
		onClose: () => { otherClosed++; },
	});

	notice.reconcile(tableWith(['ana']));

	assert.equal(dialog(), null, 'the other dialog was not replaced');
	assert.equal(document.querySelector('.dialog-title')!.textContent, 'Something else');
	assert.deepEqual(sent, [], 'a notice nobody saw is not acknowledged');

	// No table document follows: the other dialog closing is all that happens.
	dialogManager.close();
	assert.equal(otherClosed, 1, 'the other dialog ended as its own');
	await afterClose();

	assert.equal(dialog()!.querySelector('.dialog-title')!.textContent, EN.title);
	assert.equal(openDialogs(), 1);
	assert.deepEqual(sent, [], 'and it is still unanswered until the player closes it');

	dialog()!.querySelector('button')!.click();
	await afterClose();
	assert.equal(openDialogs(), 0, 'closing it does not bring it back');
	assert.deepEqual(sent, ['notice-1']);
});

test('a notice that arrives during a reconnection is shown when the reconnection dialog closes', async () => {
	// After a server restart the join's table document lands while "Reconnecting" is on the page.
	const { notice, sent } = seat();
	showReconnecting();
	notice.reconcile(tableWith(['ana']));
	notice.reconcile(tableWith(['ana']));
	assert.equal(dialog(), null);

	dialogManager.close();
	await afterClose();

	assert.equal(dialog()!.querySelector('.dialog-title')!.textContent, EN.title);
	dialog()!.querySelector('button')!.click();
	await afterClose();
	assert.deepEqual(sent, ['notice-1']);
	assert.equal(openDialogs(), 0);
});

test('a notice replaced on the shared modal comes back, and is answered once', async () => {
	const { notice, sent } = seat();
	notice.reconcile(tableWith(['ana']));
	assert.ok(dialog());

	// The connection drops with the notice open: its dialog takes the modal without closing it.
	showReconnecting();
	assert.equal(dialog(), null, 'the notice is no longer what the modal shows');
	assert.equal(openDialogs(), 1);

	dialogManager.close();
	assert.deepEqual(sent, [], 'the reconnection dialog closing is not the player closing the notice');
	await afterClose();

	assert.equal(dialog()!.querySelector('.dialog-title')!.textContent, EN.title, 'the notice is back');
	assert.deepEqual(sent, []);

	dialog()!.querySelector('button')!.click();
	await afterClose();
	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, ['notice-1']);
	assert.equal(document.activeElement?.id, 'table-heading');
});

test('a newer lost match that arrives while the notice is open is shown after it', async () => {
	const { notice, sent } = seat();
	notice.reconcile(tableWith(['ana'], 'notice-1'));
	notice.reconcile(tableWith(['ana'], 'notice-2'));

	dialog()!.querySelector('button')!.click();
	await afterClose();
	assert.equal(openDialogs(), 1);
	dialog()!.querySelector('button')!.click();
	await afterClose();

	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, ['notice-1', 'notice-2']);
});

test('a seat taken off the list while its notice waits is not shown it', async () => {
	// It closed it on another device while a dialog was in the way here.
	const { notice, sent } = seat();
	showReconnecting();
	notice.reconcile(tableWith(['ana']));
	notice.reconcile(tableWith(['berto']));

	dialogManager.close();
	await afterClose();

	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, []);
});

// ── A match starting ────────────────────────────────────────────────────────

test('a match starting takes the open notice away without answering', async () => {
	const { notice, sent } = seat();
	notice.reconcile(tableWith(['ana']));

	notice.dismiss();
	await afterClose();

	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, [], 'the server cleared the notice itself');

	// Nothing is remembered as closed: were the seat listed again, it would be told.
	notice.reconcile(tableWith(['ana']));
	assert.equal(openDialogs(), 1);
});

test('a match starting drops a notice that was still waiting, and leaves the other dialog alone', async () => {
	const { notice, sent } = seat();
	showReconnecting();
	notice.reconcile(tableWith(['ana']));

	notice.dismiss();
	assert.equal(openDialogs(), 1, 'the reconnection dialog is not the notice to close');
	assert.equal(document.querySelector('.dialog-title')!.textContent, 'Reconnecting');

	dialogManager.close();
	await afterClose();
	assert.equal(openDialogs(), 0, 'and the notice does not turn up over the match');
	assert.deepEqual(sent, []);
});

test('a match starting does not close the dialog that replaced the notice', async () => {
	const { notice, sent } = seat();
	notice.reconcile(tableWith(['ana']));
	showReconnecting();

	notice.dismiss();
	assert.equal(document.querySelector('dialog[open] .dialog-title')!.textContent, 'Reconnecting');

	dialogManager.close();
	await afterClose();
	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, []);
});

test('with nothing shown or waiting, a match starting does nothing', () => {
	const { notice, sent } = seat();
	let otherClosed = 0;
	dialogManager.show({ title: 'Something else', message: 'Open.', buttons: [], onClose: () => { otherClosed++; } });

	notice.dismiss();

	assert.equal(otherClosed, 0);
	assert.equal(openDialogs(), 1);
	assert.deepEqual(sent, []);
});
