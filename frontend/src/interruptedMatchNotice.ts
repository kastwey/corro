/**
 * The notice that a stored match could not be recovered (docs/tables.md). The server ends such a
 * match, puts the table back at rest and writes on the table document which seats have still to be
 * told. This shows each of them one dialog they must close, and tells the server when they have,
 * so it is seen once per seat whatever the device and however many times the page is loaded.
 *
 * It is local UI, not a game event: no match is running, so there is no server voice to speak it,
 * and the dialog is the announcement.
 */
import type { DialogOptions } from './dialogManager.js';
import type { GameInfo } from './models.js';

/** What a table document asks of this seat: open the dialog, send again a lost answer, or nothing. */
export type NoticeStep = 'show' | 'resend' | 'none';

/**
 * The whole rule. A seat that is not listed owes nothing: it has closed the notice already, it
 * sat down afterwards or it is a bot. A listed seat that closed this very notice on this page is
 * one whose answer never reached the server, so the answer goes again and the dialog does not.
 */
export function noticeStep(
	table: Pick<GameInfo, 'interruptedMatch'> | null | undefined,
	myPlayerId: string,
	closedIds: ReadonlySet<string>,
): NoticeStep {
	const notice = table?.interruptedMatch;
	if (!notice || !Array.isArray(notice.pendingFor) || !notice.pendingFor.includes(myPlayerId)) return 'none';
	return closedIds.has(notice.id) ? 'resend' : 'show';
}

export interface InterruptedMatchNoticeDeps {
	dialogManager: { show: (options: DialogOptions) => void; close: () => void };
	t: (key: string) => string;
	/** Tells the server this seat has closed the notice with that id. */
	acknowledge: (noticeId: string) => Promise<void>;
	myPlayerId: () => string;
	/** Whether this seat is the host right now: the host is the one who can start another match. */
	amHost: () => boolean;
}

/** What marks the shared modal as this notice, for as long as it is the one on it. */
const NOTICE_CLASS = 'dialog-match-lost';

export interface InterruptedMatchNotice {
	/** Look at a table document that has just been shown, and do what it asks of this seat. */
	reconcile: (table: GameInfo) => void;
	/**
	 * The table is no longer what the page shows: a match is, and the server cleared the notice
	 * for everybody when it started. Nothing is owed any more, so it will not come back, and a
	 * notice that is open is taken off the page without answering, so it does not stand over the
	 * board.
	 */
	dismiss: () => void;
}

export function createInterruptedMatchNotice(deps: InterruptedMatchNoticeDeps): InterruptedMatchNotice {
	/** The notices closed on this page. In memory only: the server is what remembers. */
	const closedIds = new Set<string>();
	/** The answers on their way, so a burst of table documents does not send one each. */
	const sending = new Set<string>();
	/**
	 * The latest table whose notice this seat has still to close here. It is kept because showing
	 * the dialog is not the end of it: another dialog may be in the way, and the modal is shared,
	 * so whatever is shown next (the reconnection dialog) takes its place without closing it.
	 */
	let owed: GameInfo | null = null;
	/** The dialog last opened here; `silent` once a match on the page has made its answer pointless. */
	let shown: { silent: boolean } | null = null;

	const isShowing = (): boolean => !!document.querySelector(`dialog.${NOTICE_CLASS}[open]`);

	const acknowledge = (id: string): void => {
		if (sending.has(id)) return;
		sending.add(id);
		// A refused or lost answer is not the player's problem: the seat stays listed, and the next
		// table document sends it again.
		void deps.acknowledge(id)
			.catch(error => console.debug('The match notice could not be acknowledged:', error))
			.finally(() => sending.delete(id));
	};

	const reconcile = (table: GameInfo): void => {
		const step = noticeStep(table, deps.myPlayerId(), closedIds);
		if (step !== 'show') owed = null;
		if (step === 'none') return;
		const id = table.interruptedMatch!.id;
		if (step === 'resend') {
			acknowledge(id);
			return;
		}
		owed = table;
		// One dialog at a time, this one included: the same notice arrives on more than one table
		// document. Whatever is open stays open, and the notice is looked at again when it closes.
		if (document.querySelector('dialog[open]')) return;
		const opened = { silent: false };
		shown = opened;
		deps.dialogManager.show({
			title: deps.t('table.matchLostTitle'),
			titleI18nKey: 'table.matchLostTitle',
			// Plain text, read as the dialog's description on entry, with focus on its one button.
			message: deps.t(deps.amHost() ? 'table.matchLostMessageHost' : 'table.matchLostMessageGuest'),
			className: NOTICE_CLASS,
			// The table may have been shown with nothing focused, so the way back is named.
			returnFocusTo: 'table-heading',
			buttons: [{
				label: deps.t('common.close'),
				i18nKey: 'common.close',
				variant: 'primary',
				action: () => deps.dialogManager.close(),
			}],
			// The button and Escape both end here, once. A dialog that was replaced on the shared
			// modal never gets here: nobody closed it, so nothing is answered for it.
			onClose: () => {
				if (shown === opened) shown = null;
				if (opened.silent) return;
				if (owed?.interruptedMatch?.id === id) owed = null;
				closedIds.add(id);
				acknowledge(id);
			},
		});
	};

	// A notice that is owed and not on the page is waiting for a dialog to get out of its way:
	// one that was open when it arrived, or one that took the shared modal from it. `close` does
	// not bubble, so it is caught on its way down, whichever dialog it belongs to. The look is
	// taken after the event has been delivered: the manager is still tidying up the dialog that
	// closed, and a dialog shown now would be handed that one's ending.
	document.addEventListener('close', () => {
		if (owed) setTimeout(() => { if (owed) reconcile(owed); }, 0);
	}, true);

	const dismiss = (): void => {
		owed = null;
		const open = shown;
		shown = null;
		// Only this notice is closed: the modal may be showing something else by now.
		if (!open || !isShowing()) return;
		open.silent = true;
		deps.dialogManager.close();
	};

	return { reconcile, dismiss };
}
