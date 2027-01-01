/**
 * The two ways out of a table that cannot be undone: giving up the seat, and (for the host)
 * ending the table for everyone. Owns whether this page is already on its way out, so that the
 * table disappearing under it is not reported as news.
 */
import { dialogManager } from './dialogManager.js';
import { gameClient } from './gameClient.js';
import { tSync } from './i18nBinder.js';
import { GameSessionStore } from './sessionUtils.js';

/** What leaving a table needs from the game page. */
export interface TableExitDeps {
	/** Say a line at once through the page's announcer. */
	say: (text: string) => void;
}

export interface TableExit {
	confirmLeaveTable: (tableId: string) => void;
	confirmDeleteTable: (tableId: string, session: { playerId: string; playerSecretId: string }) => void;
	/** True while this page asked to leave or to end its table, and goes home by itself. */
	leaving: () => boolean;
}

export function createTableExit(deps: TableExitDeps): TableExit {
	/** This page asked to leave or to end its table, and goes home by itself. */
	let leavingTable = false;

	/**
	 * Giving up the seat for good — not the same as forfeiting a match (which leaves you at the
	 * table) or going back to the lobby (which keeps your seat). Confirmed, because the re-entry
	 * code dies with it and there is no undo.
	 */
	function confirmLeaveTable(tableId: string): void {
	dialogManager.show({
		title: tSync('table.abandonConfirmTitle'),
		message: tSync('table.abandonConfirmMessage'),
		buttons: [
		{
			label: 'Leave', i18nKey: 'table.abandonConfirmYes', variant: 'danger',
			action: async () => {
			dialogManager.close();
			leavingTable = true;
			try {
				await gameClient.leaveTable();
				// The seat is gone, so this browser's note about it must go too — otherwise the
				// table sits in "your tables" offering a way back into somewhere they left.
				GameSessionStore.removeGame(tableId);
				window.location.href = '/';
			} catch {
				leavingTable = false;
				deps.say(tSync('table.abandonFailed'));
			}
			},
		},
		{
			label: 'Cancel', i18nKey: 'game.conn_leave_confirm_no', variant: 'secondary',
			action: () => dialogManager.close(),
		},
		],
	});
	}

	/** Host only: end the table for everyone. Confirmed whether or not a match is running. */
	function confirmDeleteTable(tableId: string, session: { playerId: string; playerSecretId: string }): void {
	dialogManager.show({
		title: tSync('table.deleteConfirmTitle'),
		message: tSync('table.deleteConfirmMessage'),
		buttons: [
		{
			label: 'Delete', i18nKey: 'table.deleteConfirmYes', variant: 'danger',
			action: async () => {
			dialogManager.close();
			leavingTable = true;
			try {
				await gameClient.deleteGame(tableId, session.playerId, session.playerSecretId);
				GameSessionStore.removeGame(tableId);
				window.location.href = '/';
			} catch {
				leavingTable = false;
				deps.say(tSync('table.abandonFailed'));
			}
			},
		},
		{
			label: 'Cancel', i18nKey: 'game.conn_leave_confirm_no', variant: 'secondary',
			action: () => dialogManager.close(),
		},
		],
	});
	}

	return { confirmLeaveTable, confirmDeleteTable, leaving: () => leavingTable };
}
