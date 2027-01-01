/**
 * Sitting down at somebody else's table: the code box, the invitation link that opens it, the
 * confirmation before a re-entry code claims a seat, and the form that asks a new player who
 * they are.
 */
import { TokenKey, GameInfo, ResolvedJoinCode } from '../models.js';
import { gameClient } from '../gameClient.js';
import { i18nBinder } from '../i18nBinder.js';
import { GameSessionStore, SavedGame } from '../sessionUtils.js';
import { getUsedTokens, renderTokenSelector } from './tokens.js';
import { renderSeatSelector, openSideKey, getUsedSeats } from './seats.js';
import { setPackageTokens } from '../tokenIcons.js';
import { popupMenu } from '../popupMenu.js';
import { contentLanguageName } from './contentLanguage.js';
import {
	t, translateServerError, showLoading, showError,
	showSection, hideSection, showView, focusFirstField, getElement, getInputValue, getSelectedRadio,
	clearUrlParams, parseHubErrorCode, lobbyViewFromState,
} from './ui.js';

const JOIN_STEPS = ['join-opening', 'join-step1-form', 'rejoin-confirm', 'join-step2'] as const;

/** What the join flow needs from the rest of the lobby. */
export interface JoinFlowDeps {
	/** The table the join form is for (the lobby owns it). */
	currentGame(): GameInfo | null;
	setCurrentGame(game: GameInfo | null): void;
	/** Say something through the lobby's spoken region. */
	announce(text: string): void;
	/** Go back into a table this browser holds a stored session for. */
	reconnect(session: SavedGame): Promise<void>;
}

export class JoinFlow {
	constructor(private readonly deps: JoinFlowDeps) {}

	setupJoinGameForm(): void {
		// Step 1: Validate code
		const step1Form = getElement('join-step1-form');
		const validateBtn = getElement('validate-code-button');
		const validateHandler = async (e: Event) => { e.preventDefault(); await this.validateInviteCode(); };
		step1Form?.addEventListener('submit', validateHandler);
		validateBtn?.addEventListener('click', validateHandler);

		// Back button
		getElement('back-button')?.addEventListener('click', () => this.showJoinStep1());

		// Step 2: Join
		const joinForm = getElement('join-step2-form');
		const joinBtn = getElement('join-final-button');
		const joinHandler = async (e: Event) => { e.preventDefault(); await this.joinGame(); };
		joinForm?.addEventListener('submit', joinHandler);
		joinBtn?.addEventListener('click', joinHandler);
	}

	private async joinGame(): Promise<void> {
		const playerName = getInputValue('player-name-step2');
		const token = getSelectedRadio('#join-token-list', 'token') as TokenKey | null;
		const currentGame = this.deps.currentGame();

		if (!currentGame) return showError(t('lobby.errors.enterCode'));
		if (!playerName) return showError(t('lobby.errors.enterName'));
		// Where the table gives each seat its side there is nothing to choose.
		const givenToken = currentGame.openSeatToken;
		if (!token && !givenToken) return showError(t('lobby.errors.selectToken'));

		const request = {
			gameId: currentGame.gameId,
			playerName,
			playerToken: givenToken ? undefined : token ?? undefined,
			// The seat pick (race boards only; the hidden fieldset yields undefined).
			seatId: getSelectedRadio('#join-seat-list', 'seat') ?? undefined
		};
		try {
			showLoading(true);
			await gameClient.joinGame(request);
		} catch (error: any) {
			console.error('Error joining game:', error);
			console.error('   Error message:', error?.message);
			console.error('   Error stack:', error?.stack);
			const msg = translateServerError(error?.message || '');
			showError(msg || t('lobby.errors.joinGame'));
		} finally {
			showLoading(false);
		}
	}

	private async validateInviteCode(): Promise<void> {
		const code = getInputValue('lobby-code-input').toUpperCase();
		if (!code) return showError(t('lobby.errors.enterCode'));

		try {
			showLoading(true);
			// The one code box accepts an INVITE code (join as a new player) or a
			// player's RE-ENTRY code (reclaim their seat) — the server tells which.
			const resolved = await gameClient.resolveJoinCode(code);
			if (resolved.kind === 'seat') {
				this.showRejoinConfirm(code, resolved);
			} else if (resolved.game) {
				this.deps.setCurrentGame(resolved.game);
				await this.showJoinStep2(resolved.game);
			}
		} catch (error) {
			console.error('Error validating code:', error);
			showError(this.inviteErrorMessage(error));
		} finally {
			showLoading(false);
		}
	}

	/**
	 * A RE-ENTRY code was typed: show who the seat belongs to and ask before claiming —
	 * claiming rotates the seat's secret (it kicks any stale session out for good), so it
	 * must never happen as a side effect of just LOOKING a code up.
	 */
	private showRejoinConfirm(code: string, seat: ResolvedJoinCode, takeFocus = true): void {
		if (seat.gameOver) {
			showError(translateServerError('GAME_OVER'));
			return;
		}
		this.showJoinStep('rejoin-confirm');

		const title = getElement('rejoin-confirm-title');
		if (title) title.textContent = t('lobby.rejoin.title');
		const desc = getElement('rejoin-confirm-desc');
		if (desc) {
			desc.textContent = `${t('lobby.rejoin.found')} ${seat.playerName ?? ''}. `
				+ (seat.status === 'WaitingForPlayers'
					? t('lobby.rejoin.statusWaiting')
					: t('lobby.rejoin.statusActive'));
		}

		const warning = getElement('rejoin-confirm-warning');
		if (warning) {
			warning.textContent = t('lobby.rejoin.connectedWarning');
			warning.classList.toggle('hidden', !seat.connected);
		}

		const enter = getElement<HTMLButtonElement>('rejoin-confirm-enter');
		if (enter) {
			enter.textContent = t('lobby.rejoin.enter');
			enter.onclick = () => { void this.claimRejoinCode(code); };
		}
		const cancel = getElement<HTMLButtonElement>('rejoin-confirm-cancel');
		if (cancel) {
			cancel.textContent = t('lobby.rejoin.cancel');
			cancel.onclick = () => {
				this.showJoinStep1();
			};
		}
		if (takeFocus) getElement('rejoin-confirm-title')?.focus();
	}

	/** Claim the seat: save the FRESH session (rotated secret) and resume the game. */
	private async claimRejoinCode(code: string): Promise<void> {
		try {
			showLoading(true);
			const session = await gameClient.claimSeatByRejoinCode(code);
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
			if (session.status === 'WaitingForPlayers') {
				// Back to the waiting room (host or guest view, like a normal resume).
				hideSection('rejoin-confirm');
				const saved = GameSessionStore.getGame(session.gameId);
				if (saved) await this.deps.reconnect(saved);
			} else {
				window.location.href = `board.html?gameId=${session.gameId}`;
			}
		} catch (error) {
			console.error('Error claiming seat:', error);
			const code2 = parseHubErrorCode(error);
			showError(code2 ? translateServerError(code2) : t('lobby.errors.validateCode'));
		} finally {
			showLoading(false);
		}
	}

	/** An invitation link says where it goes, so it goes there before the server has answered. */
	arriveByInvite(): void {
		// The home page stands behind it, for the button that goes back.
		if (lobbyViewFromState(window.history.state) !== 'view-join') {
			const link = window.location.href;
			clearUrlParams();
			window.history.pushState({ lobbyView: 'view-join' }, '', link);
		}
		this.awaitInvite();
	}

	awaitInvite(): void {
		this.showJoinStep('join-opening');
		showView('view-join');
		this.deps.announce(t('lobby.openingInvite'));
	}

	/** False once the player has gone elsewhere, where the answer must not follow them. */
	isAwaitingInvite(): boolean {
		return getElement('view-join')?.hidden === false
			&& getElement('join-opening')?.classList.contains('hidden') === false;
	}

	async autoValidateInviteCode(code: string): Promise<void> {
		try {
			showLoading(true);
			const resolved = await gameClient.resolveJoinCode(code);
			if (!this.isAwaitingInvite()) return;
			// Somebody in the middle of a menu of the header stays there, and is told instead.
			const elsewhere = popupMenu.isOpen();
			if (resolved.gameOver) {
				this.recoverFromFailedInvite(translateServerError('GAME_OVER'));
				return;
			}
			if (elsewhere) this.deps.announce(t('lobby.gameFound'));
			if (resolved.kind === 'seat') {
				this.showRejoinConfirm(code.toUpperCase(), resolved, !elsewhere);
			} else if (resolved.game) {
				this.deps.setCurrentGame(resolved.game);
				await this.showJoinStep2(resolved.game, !elsewhere);
			}
		} catch (error) {
			console.error('Error validating code:', error);
			if (this.isAwaitingInvite()) this.recoverFromFailedInvite(this.inviteErrorMessage(error));
		} finally {
			showLoading(false);
		}
	}

	/**
	 * A deep-link invite code failed (expired/invalid/server error): return to the home
	 * view (games list + entry buttons) and surface the reason, instead of leaving the
	 * user stranded on an empty join form after the error auto-hides.
	 */
	private recoverFromFailedInvite(message: string): void {
		popupMenu.close(false);
		showError(message);
		window.history.back(); // to the home page that arriveByInvite put behind
	}

	/** Maps a SignalR HubException to a readable, translated lobby error. */
	private inviteErrorMessage(error: unknown): string {
		const code = parseHubErrorCode(error);
		if (!code) {
			return t('lobby.errors.validateCode');
		}
		if (code === 'GAME_NOT_FOUND') {
			return t('lobby.errors.invalidInviteCode');
		}
		return translateServerError(code);
	}

	showJoinStep1(): void {
		this.showJoinStep('join-step1-form');
	}

	/** The join view shows one of its steps at a time. */
	private showJoinStep(step: typeof JOIN_STEPS[number]): void {
		for (const each of JOIN_STEPS) {
			if (each === step) showSection(each);
			else hideSection(each);
		}
	}

	/** The colour waiting for the joiner, in place of the piece picker; null brings the picker back. */
	private renderGivenSide(token: TokenKey | null): void {
		getElement('join-token-fieldset')?.classList.toggle('hidden', token !== null);
		const side = getElement('join-side');
		if (side) {
			side.textContent = token ? t(openSideKey(token)) : '';
			side.classList.toggle('hidden', token === null);
		}
		const joinButton = getElement('join-final-button');
		if (token) joinButton?.setAttribute('aria-describedby', 'join-side');
		else joinButton?.removeAttribute('aria-describedby');
	}

	async showJoinStep2(gameInfo: GameInfo, takeFocus = true): Promise<void> {
		// Settled before the form shows, so no piece picker flashes where there is nothing to pick.
		this.renderGivenSide(gameInfo.openSeatToken ?? null);
		this.showJoinStep('join-step2');
		// "Next" lands the player on the first field of step 2 (the name box) rather than on
		// the now-hidden button — done now, before the async package loads below delay it.
		if (takeFocus) focusFirstField('join-step2');

		const details = getElement('lobby-details');
		if (details) {
			const count = gameInfo.players?.length || 1;
			const max = gameInfo.maxPlayers || 4;
			details.innerHTML = '';
			const players = document.createElement('li');
			players.textContent = `${t('lobby.playersCount', 'Players')}: ${count}/${max}`;
			const status = document.createElement('li');
			status.textContent = t('lobby.statusWaiting', 'Waiting for players');
			details.append(players, status);
			if ((gameInfo.contentLanguages?.length ?? 0) > 0 && gameInfo.language) {
				const contentLanguage = document.createElement('li');
				contentLanguage.textContent = t('lobby.contentLanguageCurrent')
					.replace('{{language}}', contentLanguageName(gameInfo.language, t));
				details.appendChild(contentLanguage);
			}
		}

		// A joiner only has the lobby info, not the staged package, so load the board's own tokens
		// (and their localized names) before rendering — otherwise the selector falls back to the
		// built-in pieces. setPackageTokens(undefined) clears them for a built-in board.
		if (gameInfo.packageToken) {
			try { await i18nBinder.loadPackageResources(gameInfo.packageToken); } catch { /* names fall back to ids */ }
		}
		setPackageTokens(gameInfo.tokens);

		// Render join token selector with used tokens
		const container = getElement('join-token-list');
		if (container) {
			const usedTokens = getUsedTokens(gameInfo);
			renderTokenSelector(container, t, null, usedTokens);
		}

		// A race board also offers its seats; the ones already picked say who holds them
		// and bounce the selection (accessible unavailability, no `disabled`).
		const seatFieldset = getElement('join-seat-fieldset');
		const seatList = getElement('join-seat-list');
		const seats = gameInfo.seats ?? [];
		seatFieldset?.classList.toggle('hidden', seats.length === 0);
		if (seatList && seats.length > 0) {
			renderSeatSelector(seatList, seats, t, getUsedSeats(gameInfo.players));
		}
	}
}
