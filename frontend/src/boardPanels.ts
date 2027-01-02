/**
 * The regions of the game page that Ctrl+F6 / Ctrl+Shift+F6 walk, in the order they are walked.
 * Owns no state: each entry asks the page what is there when it is reached. The header toolbar
 * registers itself later, from where it is built.
 */
import { panelNavigator } from './panelNavigator.js';
import { actionBar } from './actions/actionBar.js';
import { playerPanel } from './playerPanel.js';
import { connectionPanel } from './connectionPanel.js';
import { chatPanel } from './chatPanel.js';
import { voicePanel } from './voicePanel.js';
import { enterDialog } from './boardActionMenus.js';

export function registerBoardPanels(): void {
	panelNavigator.register({
	id: 'board',
	labelKey: 'game.panels.board',
	getElement: () => document.getElementById('board'),
	focus: () => { const b = document.getElementById('board'); if (!b) return false; b.focus(); return true; },
	});
	panelNavigator.register({
	id: 'actions',
	labelKey: 'game.panels.actions',
	getElement: () => actionBar.element,
	focus: () => actionBar.focus(),
	isAvailable: () => actionBar.hasActions,
	});
	panelNavigator.register({
	id: 'players',
	labelKey: 'game.panels.players',
	getElement: () => document.getElementById('players-panel'),
	focus: () => playerPanel.focus(),
	});
	panelNavigator.register({
	id: 'connection',
	labelKey: 'game.panels.connection',
	getElement: () => document.getElementById('connection-panel'),
	focus: () => connectionPanel.focus(),
	});
	// An open NON-modal dialog (e.g. the race piece choice) joins the panel ring as one more
	// panel and is reachable directly with Ctrl+D. Modal dialogs trap focus on their own
	// and never appear here.
	const openNonModalDialog = () =>
	document.querySelector<HTMLElement>('dialog[open][data-modal="false"]');
	panelNavigator.register({
	id: 'dialog',
	labelKey: 'game.panels.dialog',
	// Entering the dialog re-states its TITLE (the reason it is open): without a focus
	// trap the player walks in and out, and "dialog" alone doesn't say what it asks.
	getLabel: () => {
		const title = openNonModalDialog()?.querySelector('.dialog-title')?.textContent?.trim();
		return title
		? { key: 'game.panels.dialog_titled', vars: { title } }
		: { key: 'game.panels.dialog' };
	},
	getElement: openNonModalDialog,
	focus: () => {
		const dlg = openNonModalDialog();
		return !!dlg && enterDialog(dlg);
	},
	isAvailable: () => !!openNonModalDialog(),
	});
	// The chat joins the panel ring while open (its own floating <dialog>, so it can coexist
	// with a pending choice dialog). Entering lands on the compose box.
	panelNavigator.register({
	id: 'chat',
	labelKey: 'game.panels.chat',
	getElement: () => (chatPanel.isOpen() ? document.getElementById('chat-panel') : null),
	focus: () => chatPanel.focusInput(),
	isAvailable: () => chatPanel.isOpen(),
	});
	panelNavigator.register({
	id: 'voice',
	labelKey: 'game.panels.voice',
	getElement: () => (voicePanel.isOpen() ? document.getElementById('voice-panel') : null),
	focus: () => voicePanel.focus(),
	isAvailable: () => voicePanel.isOpen(),
	});
}
