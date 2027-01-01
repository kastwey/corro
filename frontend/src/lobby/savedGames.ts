/**
 * The "your games" list on the home page: what this browser remembers and what the account holds
 * a seat at, and the ways back into each of them (resume, reconnect, delete, leave).
 */
import { GameInfo, SavedGameInfo } from '../models.js';
import { gameClient } from '../gameClient.js';
import { GameSessionStore, SavedGame } from '../sessionUtils.js';
import { dialogManager } from '../dialogManager.js';
import { makeInFlightGuard } from '../inFlightGuard.js';
import { convertTokenToSnakeCase } from './tokens.js';
import { createSavedGameInfo } from './savedGameRow.js';
import { seatFromAccountTable } from './accountSeat.js';
import {
	t, translateServerError, showLoading, showError,
	showSection, hideSection, getElement, clearUrlParams, localizeBoardName, formatGameDate, parseHubErrorCode,
	isTableAtRestStatus,
} from './ui.js';

/** The answers that mean this browser no longer has a seat at that table. */
const SEAT_GONE: ReadonlySet<string> = new Set(['GAME_NOT_FOUND', 'PLAYER_NOT_FOUND', 'INVALID_CREDENTIALS']);

/** What the saved games need from the rest of the lobby. */
export interface SavedGamesDeps {
	/** Whether the server has been asked everything a page needs on arrival, or could not be. */
	started(): boolean;
	/** Say something through the lobby's spoken region. */
	announce(text: string): void;
	/** Record the table a reconnection handed back (the lobby owns it). */
	setCurrentGame(game: GameInfo | null): void;
	/** Take the player to their table's own page. */
	enterTable(game: Pick<GameInfo, 'gameId'>): void;
}

export class SavedGames {
	/** The confirmed commands currently travelling, so a repeat activation in the window a
	 *  confirmation leaves behind never asks the same question twice (see inFlightGuard). */
	private readonly savedGameCommands = makeInFlightGuard();

	constructor(private readonly deps: SavedGamesDeps) {}

	/**
	 * Load live info for every locally-saved game, prune the ones the server no longer
	 * knows about, and render the "your games" list. When the list is empty an
	 * empty-state hint is shown instead, so the home view always has content.
	 */
	async refreshSavedGames(): Promise<void> {
		const list = getElement('your-games-list');
		if (!list) return;

		// Rows drawn while there is nobody to ask would be drawn again under the player's hands.
		if (!this.deps.started()) return;

		const saved = GameSessionStore.getGames();

		// Two questions, asked together: what does this BROWSER remember, and what does this
		// ACCOUNT hold a seat at? The second is empty when nobody is signed in, which is the
		// normal case — and a failure of either must not take away what the other found, so they
		// settle independently.
		const [infos, accountTables] = await Promise.all([
			saved.length === 0
				? Promise.resolve<SavedGameInfo[]>([])
				: gameClient.getGamesInfo(saved.map(g => g.gameId))
					.catch(error => { console.error('Error loading saved games info:', error); return null; }),
			gameClient.getMyTables()
				.catch(error => { console.error('Error loading the account tables:', error); return []; }),
		]);

		// Prune games the server no longer knows (deleted / expired). Only the ids the browser
		// ASKED about: a table missing from the account list is not evidence of anything.
		GameSessionStore.forgetUnknown(saved, infos);

		const remaining = GameSessionStore.getGames();
		const onTheAccount = new Set(accountTables.map(i => i.gameId));

		// Seats this browser can prove but the account does not know about yet: hand them over, so
		// months of playing before signing in do not stay stranded on one device. Nothing is
		// removed from the browser — its own entry keeps working signed out, which is a second way
		// back rather than a duplicate (the list below shows each table once regardless).
		const unclaimed = remaining.filter(g => g.playerSecretId && !onTheAccount.has(g.gameId));
		if (unclaimed.length > 0) {
			const adopted = await gameClient.adoptSeats(unclaimed.map(g => ({
				gameId: g.gameId,
				playerId: g.playerId,
				playerSecretId: g.playerSecretId,
			}))).catch(error => { console.error('Error adopting the tables held by this browser:', error); return 0; });

			if (adopted > 0) {
				// Said out loud rather than shown: it happened TO them, they did not ask for it.
				this.deps.announce(
					t('lobby.savedGames.adopted').replace('{{count}}', String(adopted)));
			}
		}

		const known = new Set(remaining.map(g => g.gameId));
		// A table the account holds that this browser has never seen: the cross-device case, and
		// the whole point of signing in. It has no stored credentials, so entering it goes through
		// the account claim (see resumeSavedGame) rather than the stored session.
		const elsewhere = accountTables.filter(info => !known.has(info.gameId));

		if (remaining.length === 0 && elsewhere.length === 0) {
			this.renderSavedGamesEmptyState(list);
			return;
		}

		list.innerHTML = '';
		for (const game of remaining) {
			const info = infos?.find(i => i.gameId === game.gameId && !i.unavailable)
				?? accountTables.find(i => i.gameId === game.gameId);
			list.appendChild(this.renderSavedGameItem(game, info));
		}
		for (const info of elsewhere) {
			list.appendChild(this.renderSavedGameItem(seatFromAccountTable(info), info));
		}
		hideSection('your-games-empty');
	}

	/** Clear the list and show the "no games yet" hint in the home view. */
	private renderSavedGamesEmptyState(list: HTMLElement): void {
		list.innerHTML = '';
		showSection('your-games-empty');
	}

	/** Build a single "your games" list item with resume + delete/remove actions. */
	private renderSavedGameItem(game: SavedGame, info?: SavedGameInfo): HTMLElement {
		const li = document.createElement('li');
		li.className = 'saved-game-item';

		const tokenKey = convertTokenToSnakeCase((info?.players.find(p => p.id === game.playerId)?.token ?? game.token) as string);
		const boardName = localizeBoardName(info?.board || game.board || '');
		const statusKey = info ? `lobby.savedGames.status.${info.status}` : 'lobby.savedGames.status.unknown';
		const statusText = t(statusKey, info?.status ?? '');

		const connectedCount = info ? info.players.filter(p => p.connected).length : 0;
		const totalCount = info ? info.players.length : 0;
		const connectedText = info
			? t('lobby.savedGames.connectedCount', '{{connected}}/{{total}} connected')
				.replace('{{connected}}', String(connectedCount))
				.replace('{{total}}', String(totalCount))
			: '';

		const createdDate = info ? formatGameDate(info.createdAt) : '';
		const createdText = createdDate
			? t('lobby.savedGames.created', 'Created {{date}}').replace('{{date}}', createdDate)
			: '';

		li.appendChild(createSavedGameInfo({
			tokenKey: game.token ? tokenKey : '',
			name: boardName || game.gameId,
			statusText,
			connectedText,
			createdText,
		}));

		const actions = document.createElement('div');
		actions.className = 'saved-game-actions';

		const resumeBtn = document.createElement('button');
		resumeBtn.type = 'button';
		resumeBtn.className = 'btn btn-primary saved-game-resume';
		resumeBtn.textContent = t('lobby.savedGames.resume', 'Resume');
		resumeBtn.setAttribute('aria-label', `${t('lobby.savedGames.resume', 'Resume')} ${boardName || game.gameId}`);
		resumeBtn.addEventListener('click', () => this.resumeSavedGame(game, info));
		actions.appendChild(resumeBtn);

		if (game.isHost) {
			const deleteBtn = document.createElement('button');
			deleteBtn.type = 'button';
			deleteBtn.className = 'btn btn-danger saved-game-delete';
			deleteBtn.textContent = t('lobby.savedGames.delete', 'Delete game');
			deleteBtn.setAttribute('aria-label', `${t('lobby.savedGames.delete', 'Delete game')} ${boardName || game.gameId}`);
			deleteBtn.addEventListener('click', () => this.confirmDeleteSavedGame(game));
			actions.appendChild(deleteBtn);
		} else {
			// Somebody else's table: you cannot delete it, you leave it. This said "remove from
			// list" and only cleared this browser's storage — which for a table the ACCOUNT was
			// holding cleared nothing at all, so the row came back on the next refresh. Leaving is
			// what the row was always for, and it is the same thing from every device.
			const leaveBtn = document.createElement('button');
			leaveBtn.type = 'button';
			leaveBtn.className = 'btn btn-secondary saved-game-leave';
			leaveBtn.textContent = t('lobby.savedGames.leave', 'Leave the table');
			leaveBtn.setAttribute('aria-label', `${t('lobby.savedGames.leave', 'Leave the table')} ${boardName || game.gameId}`);
			leaveBtn.addEventListener('click', () => this.confirmLeaveSavedGame(game));
			actions.appendChild(leaveBtn);
		}

		li.appendChild(actions);
		return li;
	}

	/**
	 * Resume a saved table. One destination either way: its own page shows the board when a match
	 * is running there and the table when none is. A table with no match still goes through
	 * ReconnectLobby first, which re-authenticates this browser's saved session before the page
	 * that needs it loads.
	 */
	private resumeSavedGame(game: SavedGame, info?: SavedGameInfo): void {
		// A table this ACCOUNT holds that this browser has never stored: there is no session to
		// resume, so claim the seat first and carry on with the one the server hands back.
		if (!game.playerSecretId) {
			void this.resumeFromAnotherDevice(game, info);
			return;
		}
		if (isTableAtRestStatus(info?.status)) {
			void this.attemptReconnect(game);
			return;
		}
		window.location.href = `board.html?gameId=${game.gameId}`;
	}

	/**
	 * Take back a seat the account holds, from a browser that has never seen it. The claim rotates
	 * the seat's secret and hands back a full session, which is stored exactly as a join would —
	 * from here on this browser is an ordinary holder of the seat.
	 *
	 * The refusals are the server's, and they are worth repeating rather than swallowing: a table
	 * that has ended, or a seat somebody is sitting on RIGHT NOW (which is what happens when the
	 * other device is still connected — signing in must not evict you from your own game).
	 */
	private async resumeFromAnotherDevice(game: SavedGame, info?: SavedGameInfo): Promise<void> {
		try {
			const session = await gameClient.claimSeatAsAccount(game.gameId);
			GameSessionStore.saveGame({
				gameId: session.gameId,
				playerId: session.playerId,
				playerSecretId: session.playerSecretId,
				playerName: session.playerName,
				token: session.token,
				board: session.board,
				isHost: session.isHost,
				rejoinCode: session.rejoinCode,
			});
			this.resumeSavedGame(GameSessionStore.getGames().find(g => g.gameId === game.gameId) ?? game, info);
		} catch (error) {
			const code = parseHubErrorCode(error) ?? 'GAME_LOOKUP_ERROR';
			showError(translateServerError(code));
			this.deps.announce(translateServerError(code));
			void this.refreshSavedGames();
		}
	}

	/** Host-only: confirm then ask the server to permanently delete a game. */
	private confirmDeleteSavedGame(game: SavedGame): void {
		// Not while this table's deletion is already travelling: the confirmation closes before
		// its answer goes out, so focus is back on the row's Delete with the row still listed,
		// and a repeat activation asks about a table that is on its way out (see inFlightGuard).
		const key = `delete:${game.gameId}`;
		if (this.savedGameCommands.busy(key)) return;
		dialogManager.init();
		dialogManager.showConfirm({
			title: 'Delete game',
			titleI18nKey: 'lobby.savedGames.deleteConfirm.title',
			message: 'Everyone connected will be disconnected and progress will be lost.',
			messageI18nKey: 'lobby.savedGames.deleteConfirm.message',
			confirmI18nKey: 'lobby.savedGames.deleteConfirm.confirm',
			cancelI18nKey: 'lobby.savedGames.deleteConfirm.cancel',
			onConfirm: () => this.savedGameCommands.run(key, async () => {
				try {
					await gameClient.deleteGame(game.gameId, game.playerId, game.playerSecretId);
				} catch (error) {
					console.error('Error deleting game:', error);
					showError(t('lobby.errors.deleteGame', 'Could not delete the game'));
				}
			})
		});
	}

	/**
	 * Giving up a seat is asked first, like deleting is: it is not reversible, the rest of the
	 * table sees it, and mid-match it forfeits. The confirmation says so rather than leaving it to
	 * be discovered.
	 */
	private confirmLeaveSavedGame(game: SavedGame): void {
		// Same window as deleting, same guard — and keyed per table, so leaving one is never
		// swallowed because another is still being left.
		const key = `leave:${game.gameId}`;
		if (this.savedGameCommands.busy(key)) return;
		dialogManager.init();
		dialogManager.showConfirm({
			title: 'Leave the table',
			titleI18nKey: 'lobby.savedGames.leaveConfirm.title',
			message: 'Your seat goes back to the table and you cannot take it up again.',
			messageI18nKey: 'lobby.savedGames.leaveConfirm.message',
			confirmI18nKey: 'lobby.savedGames.leaveConfirm.confirm',
			cancelI18nKey: 'lobby.savedGames.leaveConfirm.cancel',
			onConfirm: () => this.savedGameCommands.run(key, async () => {
				try {
					// The stored secret when this browser has one, and nothing when the table is
					// here only because the account holds the seat — the server takes either.
					await gameClient.leaveTableFromLobby(
						game.gameId, game.playerId, game.playerSecretId ?? '');
					GameSessionStore.removeGame(game.gameId);
				} catch (error) {
					console.error('Error leaving the table:', error);
					showError(t('lobby.errors.leaveTable', 'Could not leave the table'));
				}
				await this.refreshSavedGames();
			})
		});
	}

	/** The host deleted a game: drop it from this browser's list and refresh. */
	handleGameDeleted(data: { gameId: string }): void {
		GameSessionStore.removeGame(data.gameId);
		void this.refreshSavedGames();
	}

	async attemptReconnect(session: SavedGame): Promise<void> {
		try {
			showLoading(true);
			// Anybody may ask whether a table exists and what stage it is at; the table itself is
			// only handed to a seat that proves it is one.
			const summary = await gameClient.getGameSummary(session.gameId);
			if (!summary) {
				GameSessionStore.removeGame(session.gameId);
				clearUrlParams();
				return;
			}
			if (summary.status === 'waiting_for_players') {
				this.deps.setCurrentGame(await gameClient.reconnectLobby(
					session.gameId,
					session.playerId,
					session.playerSecretId,
				) as any);
			}
			// A table is resumed through its own page, whether or not a match is running there:
			// it shows the board when there is one and the table when there is not.
			this.deps.enterTable({ gameId: summary.gameId });
		} catch (error) {
			console.error('Error reconnecting:', error);
			const refusal = parseHubErrorCode(error);
			if (refusal === 'GAME_ALREADY_STARTED') {
				window.location.href = `board.html?gameId=${session.gameId}`;
				return;
			}
			// Only the server can say the seat is no longer theirs; a dropped connection cannot.
			if (refusal && SEAT_GONE.has(refusal)) GameSessionStore.removeGame(session.gameId);
			showError(refusal ? translateServerError(refusal) : t('lobby.errors.connectionFailed'));
			clearUrlParams();
		} finally {
			showLoading(false);
		}
	}
}
