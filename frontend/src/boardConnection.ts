/**
 * The live connection, as the game page shows it: its state and the re-entry code in the
 * connection panel, and the dialog that covers the page while the connection is being retried.
 * Owns which reconnection dialog is showing.
 */
import { connectionPanel } from './connectionPanel.js';
import { dialogManager } from './dialogManager.js';
import { gameManager } from './gameManager.js';
import { tSync } from './i18nBinder.js';

// Helper for game translations (prefix 'game.')
const t = (key: string, vars?: Record<string, any>): string => tSync(`game.${key}`, vars);

/** Subscribes to the connection's events. Called once, where the page wires its server updates. */
export function watchConnection(): void {
	// State of the reconnection modal (null when not showing, otherwise the attempt state)
	let reconnectModalState: { state: 'connecting' | 'success' | 'failed'; attempt?: number; error?: string } | null = null;

	// Reflect the live SignalR connection state in the connection panel.
	gameManager.on('connectionStatusChanged', ({ status }) => {
	connectionPanel.setStatus(status);
	});

	// The re-entry code arrives on the join ack (after the state snapshot): surface it
	// in the connection panel the moment it is known.
	gameManager.on('rejoinCodeAvailable', (code) => {
	connectionPanel.setRejoinCode(code);
	});

	// Handle reconnection attempts: show modal during retries, error if failed
	gameManager.on('reconnectionAttempt', (data) => {
	if (data.state === 'success') {
		// Reconnected successfully, close the modal
		if (reconnectModalState) {
		dialogManager.close();
		reconnectModalState = null;
		}
	} else if (data.state === 'connecting') {
		// Show/update the reconnecting modal
		reconnectModalState = data;
		const attempt = data.attempt || 1;
		const message = attempt === 1
		? t('reconnect_modal_connecting')
		: t('reconnect_modal_attempt', { attempt, max: 3 });
		dialogManager.show({
		title: t('reconnect_modal_title'),
		buttons: [],
		message,
		});
	} else if (data.state === 'failed') {
		// Show error modal with retry/close options
		reconnectModalState = data;
		dialogManager.show({
		title: t('reconnect_modal_title'),
		buttons: [
			{
			label: t('reconnect_modal_retry'),
			action: () => gameManager.retryReconnect(),
			},
			{
			label: t('reconnect_modal_close'),
			action: () => {
				dialogManager.close();
				reconnectModalState = null;
				// Navigate back to lobby
				window.location.href = '/';
			},
			},
		],
		message: t('reconnect_modal_failed'),
		});
	}
	});
}
