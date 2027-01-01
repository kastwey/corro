/**
 * Lobby - Main orchestrator for game creation and joining.
 *
 * This is the coordinator: it builds the page, moves between its views and wires the parts to
 * each other. The parts own their own jobs and state — the "your games" list (savedGames.ts),
 * the create form (createGameForm.ts), the join flow (joinFlow.ts), the people side
 * (social.ts) and unlock codes (boardUnlock.ts) — and none of them knows this class.
 */
import { easeStaticSurfaces, prefersTouchInteraction } from '../browserCapabilities.js';
import { GameInfo, CreateGameResponse, JoinGameResponse } from '../models.js';
import { gameClient } from '../gameClient.js';
import { i18nBinder } from '../i18nBinder.js';
import { isLobbyPathFor, lobbyPathFor } from '../languageUrl.js';
import { GameSessionStore } from '../sessionUtils.js';
import { dialogManager } from '../dialogManager.js';
import { FocusTrap } from '../focusTrap.js';
import { createMenuButton } from '../menuButton.js';
import { settingsMenu } from '../settingsMenu.js';
import { soundEvents } from '../soundEvents.js';
import { allAccessibilityItem } from '../accessibilityDialog.js';
import { initializeSiteBranding } from '../siteBranding.js';
import { initPrivacyNotice } from '../privacyNotice.js';
import { wireLanguageSelector } from '../languageSelector.js';
import { ShakeRoll } from '../shakeRoll.js';
import { motionUnavailable, refreshShakeSetting, shakeSettingItems } from '../shakeSetting.js';
import { initializeSiteMetrics } from '../siteMetrics.js';
import { initializeBuildVersion } from '../buildVersion.js';
import { SavedGames } from './savedGames.js';
import { CreateGameForm } from './createGameForm.js';
import { JoinFlow } from './joinFlow.js';
import { LobbySocial } from './social.js';
import { BoardUnlock } from './boardUnlock.js';
import {
	t, translateServerError, showError, showView, focusFirstField, getElement,
	clearUrlParams, getUrlParam, pickPackageName, lobbyViewFromState, LobbyView,
} from './ui.js';

/** How long a lobby announcement is left in the spoken region before it is wiped. */
const LIVE_CLEAR_MS = 3000;

class UnifiedLobbyUI {
	/** The table this page is heading into: the one being joined, or the one just entered. */
	private currentGame: GameInfo | null = null;
	/** The setting of the matches. There is no turn to take in the lobby. */
	private readonly shakeRoll = new ShakeRoll(() => false);
	/** Pending wipe of the lobby's spoken region (see announceInLobby). */
	private liveClearTimer: number | null = null;
	/** The server has been asked everything a page needs on arrival, or could not be. */
	private started = false;

	private readonly savedGames: SavedGames;
	private readonly createForm: CreateGameForm;
	private readonly join: JoinFlow;
	private readonly unlock: BoardUnlock;
	private readonly social: LobbySocial;

	constructor() {
		const announce = (text: string) => this.announceInLobby(text);
		const setCurrentGame = (game: GameInfo | null) => { this.currentGame = game; };
		this.savedGames = new SavedGames({
			started: () => this.started,
			announce,
			setCurrentGame,
			enterTable: game => this.enterTable(game),
		});
		this.createForm = new CreateGameForm({ announce });
		this.join = new JoinFlow({
			currentGame: () => this.currentGame,
			setCurrentGame,
			announce,
			reconnect: session => this.savedGames.attemptReconnect(session),
		});
		this.unlock = new BoardUnlock({
			announce,
			boards: () => this.createForm.boards,
			showBoards: boards => this.createForm.showBoards(boards),
			shakeRoll: this.shakeRoll,
		});
		this.social = new LobbySocial({
			announce,
			boardNameFor: id => this.createForm.boardNameFor(id),
			// Through the ORDINARY join: the form they already know, on the table they were let into.
			joinTable: async game => {
				this.currentGame = game;
				this.showJoinView();
				await this.join.showJoinStep2(game);
			},
			carryUnlockCodes: session => this.unlock.carryUnlockCodes(session),
			showHome: () => this.showHome(),
		});
		void this.init();
	}

	private async init(): Promise<void> {
		easeStaticSurfaces(document);
		await this.initializeI18n();
		await initializeSiteBranding(document, fetch, () => i18nBinder.getCurrentLanguage());
		this.setupSettingsMenu();
		this.social.setupAccountBar();
		dialogManager.init(); // Initialize DialogManager
		// Keep keyboard focus inside the lobby: Tab / Shift+Tab wrap instead of
		// escaping to the browser chrome. Yields while a modal <dialog> is open.
		new FocusTrap({ getRoot: () => document.body, scopeToOpenModal: true }).activate();
		// Wire the client + DOM listeners BEFORE any network call so the lobby is interactive
		// immediately. Otherwise a slow or failing shipped-boards fetch would leave every button
		// (create / join / navigation) dead until it resolved.
		this.setupEventHandlers();
		this.setupUI();
		if (getUrlParam('code')) this.join.arriveByInvite();
		// Not awaited: a deployment's privacy notice is a footer link, and nothing about the lobby
		// becoming usable should wait on it. The same goes for how busy the place is — worth
		// knowing on arrival, never worth making anybody wait for.
		void initPrivacyNotice();
		// i18nBinder, not the lobby's own t(): this line interpolates a count, and the lobby helper
		// takes a fallback string as its second argument rather than variables.
		void initializeSiteMetrics(
			document.getElementById('site-activity'),
			(key, vars) => i18nBinder.tSync(key, vars));
		// And which build this is, on the same terms: worth knowing on arrival, never worth
		// waiting for. A build that was never stamped shows no version at all.
		void initializeBuildVersion(
			document.getElementById('site-version'),
			(key, vars) => i18nBinder.tSync(key, vars),
			() => i18nBinder.getCurrentLanguage());
		await this.connectToServer();
		await this.createForm.fetchLobbyOptions();
		this.started = true;
		this.checkExistingSession();
	}

	private async initializeI18n(): Promise<void> {
		const { i18nBinder } = await import('../i18nBinder.js');
		await i18nBinder.init();
		if (prefersTouchInteraction(document)) {
			getElement('board-results-hint')?.setAttribute('data-i18n', 'lobby.boardFilterHintTouch');
		}
		await i18nBinder.applyI18n(); // Apply translations to DOM
	}

	private async connectToServer(): Promise<void> {
		try {
			await gameClient.connect();
		} catch (error) {
			console.error('Error connecting to server:', error);
			showError(t('lobby.errors.connectionFailed', 'Connection failed'));
		}
	}

	private setupEventHandlers(): void {
		gameClient.on('connected', () => console.debug('Connected to server'));
		gameClient.on('disconnected', () => showError(t('lobby.errors.disconnected')));
		gameClient.on('gameCreated', (data) => this.handleGameCreated(data));
		gameClient.on('gameJoined', (data) => this.handleGameJoined(data));
		gameClient.on('gameDeleted', (data) => this.savedGames.handleGameDeleted(data));
		gameClient.on('error', (msg) => showError(translateServerError(msg)));

		// There is deliberately NO `languageChanged` handler here. The lobby is built once per
		// language and served already translated, and the binder takes its language from the
		// page's own <html lang> ahead of any cookie — so the language a player is reading always
		// matches the page they are on, and applying a DIFFERENT one navigates to that language's
		// page. The in-place branch of the selector can therefore only ever re-apply the language
		// already in force. Everything this used to repaint (the token and seat selectors, the
		// saved-games list, the create-game selects, join step 2) was repainting for a change that
		// cannot happen; a page load does it properly instead. See languageUrl.ts.
	}

	private setupUI(): void {
		this.setupLanguageSelector();
		this.setupHomeNavigation();
		this.createForm.setup();
		this.join.setupJoinGameForm();
		this.unlock.setupUnlockShortcut();
	}

	// === Event Handlers ===

	private handleGameCreated(data: CreateGameResponse): void {
		this.currentGame = data.game;
		const host = data.game.players.find(p => p.id === data.game.hostId);
		const staged = this.createForm.stagedPackage;
		const board = staged ? pickPackageName(staged.name, i18nBinder.getCurrentLanguage()) : '';
		GameSessionStore.saveGame({
			gameId: data.game.gameId,
			playerId: data.game.hostId,
			playerSecretId: data.hostSecretId,
			playerName: host?.name ?? '',
			token: (host?.token as unknown as string) ?? '',
			board,
			isHost: true,
			rejoinCode: data.hostRejoinCode
		});
		this.enterTable(data.game);
	}

	private handleGameJoined(data: JoinGameResponse): void {
		this.currentGame = data.game;
		const me = data.game.players.find(p => p.id === data.playerId);
		GameSessionStore.saveGame({
			gameId: data.game.gameId,
			playerId: data.playerId,
			playerSecretId: data.playerSecretId,
			playerName: me?.name ?? '',
			token: (me?.token as unknown as string) ?? '',
			board: '',
			isHost: false,
			rejoinCode: data.rejoinCode
		});
		this.enterTable(data.game);
	}

	// === Form Setup ===

	/**
	 * The shared control (languageSelector.ts), told where the LOBBY lives in each language. The
	 * query string and hash travel along so an invite link survives the switch; everything else —
	 * the markup, the label, remembering the choice — belongs to the control, and the privacy page
	 * gets exactly the same one.
	 */
	private setupLanguageSelector(): void {
		// The lobby's own routes; the rest of the behaviour is the shared control's. The query
		// string and hash travel along so an invite link survives the switch.
		wireLanguageSelector({
			pathFor: lobbyPathFor,
			isCurrent: isLobbyPathFor,
			preserveLocation: true,
		});
	}

	/** The settings menu every table has. The lobby plays no sounds, but they are chosen here too. */
	private setupSettingsMenu(): void {
		soundEvents.init();
		const announce = (text: string) => this.announceInLobby(text);
		document.getElementById('settings-menu-mount')?.append(createMenuButton(settingsMenu({
			announce,
			toggleSound: () => announce(i18nBinder.tSync(soundEvents.toggleMute() ? 'game.sound_muted' : 'game.sound_unmuted')),
			motion: () => shakeSettingItems(this.shakeRoll, announce),
			accessibility: opener => [allAccessibilityItem(opener, { announce })],
		})));
		if (!motionUnavailable()) void this.shakeRoll.restore().then(refreshShakeSetting);
	}

	/**
	 * Wires the top-level navigation between views: the home entry buttons (create /
	 * join) and the "back to home" buttons on the create, join and waiting views. Going
	 * back to home is always non-destructive — a created/joined game keeps living on the
	 * server and in this browser's saved list, so it simply reappears in the home list.
	 */
	private setupHomeNavigation(): void {
		getElement('go-create-btn')?.addEventListener('click', () => this.showCreateView());
		getElement('go-join-btn')?.addEventListener('click', () => this.showJoinView());
		getElement('go-online-btn')?.addEventListener('click', () => void this.social.showOnlineView());
		getElement('online-back-btn')?.addEventListener('click', () => window.history.back());
		getElement('go-friends-btn')?.addEventListener('click', () => void this.social.showFriendsView());
		getElement('friends-back-btn')?.addEventListener('click', () => window.history.back());
		getElement('go-messages-btn')?.addEventListener('click', () => this.social.showMessagesView());
		getElement('messages-back-btn')?.addEventListener('click', () => window.history.back());
		getElement('settings-back-btn')?.addEventListener('click', () => window.history.back());
		// The in-page "Back" buttons unwind history so the on-screen button and the browser's
		// Back button traverse the same stack (create/join → home) — never off the site.
		getElement('create-back-btn')?.addEventListener('click', () => window.history.back());
		getElement('join-back-btn')?.addEventListener('click', () => window.history.back());
		getElement('waiting-back-btn')?.addEventListener('click', () => this.showHome());
		// Browser Back/Forward moves BETWEEN lobby views instead of leaving the site: without this
		// the create/join form was the first history entry, so Back walked off to the prior site.
		window.addEventListener('popstate', (e) => this.renderLobbyView(lobbyViewFromState(e.state)));
	}

	/** Show the home view (games list + entry buttons) and refresh the saved games. */
	private showHome(): void {
		clearUrlParams();
		showView('view-home');
		void this.savedGames.refreshSavedGames();
	}

	/** Enter the create view (user-initiated): render it AND record a history entry so Back returns home. */
	private showCreateView(): void {
		this.renderCreateView();
		window.history.pushState({ lobbyView: 'view-create' }, '');
	}

	/** Enter the join view (user-initiated): render it AND record a history entry so Back returns home. */
	private showJoinView(): void {
		this.renderJoinView();
		window.history.pushState({ lobbyView: 'view-join' }, '');
	}

	/** Route a Back/Forward navigation to the matching view WITHOUT pushing a new entry (avoids a loop). */
	private renderLobbyView(view: LobbyView): void {
		if (view === 'view-create') this.renderCreateView();
		else if (view === 'view-join') this.returnToJoinView();
		else this.showHome();
	}

	/** Render the create-game view, landing focus on the first field (the board picker). */
	private renderCreateView(): void {
		showView('view-create');
		focusFirstField('view-create');
	}

	/** Render the join view, reset to step 1 (enter code), focus the code field. */
	/** Coming back to an invitation opens it again, for what it leads to may have changed. */
	private returnToJoinView(): void {
		const invite = getUrlParam('code');
		if (!invite) {
			this.renderJoinView();
			return;
		}
		this.join.awaitInvite();
		if (this.started) void this.join.autoValidateInviteCode(invite);
	}

	private renderJoinView(): void {
		this.join.showJoinStep1();
		showView('view-join');
		focusFirstField('view-join');
	}

	// === Session & Reconnection ===

	private checkExistingSession(): void {
		const inviteCode = getUrlParam('code');
		const gameIdFromUrl = getUrlParam('gameId');

		if (inviteCode && this.join.isAwaitingInvite()) {
			void this.join.autoValidateInviteCode(inviteCode);
			return;
		}

		// Deep link to a specific game we already belong to: jump straight back into it.
		if (gameIdFromUrl) {
			const saved = GameSessionStore.getGame(gameIdFromUrl);
			if (saved) {
				void this.savedGames.attemptReconnect(saved);
				return;
			}
		}

		// Otherwise nothing to show: the page is served on the home view. By now the player has been
		// able to use it for seconds, so choosing a view here would move the focus under them, or
		// undo whichever one they have opened.
		void this.savedGames.refreshSavedGames();
	}

	/**
	 * Take the player to their TABLE — the game page, where the group waits together with the
	 * chat, the voice room, the roster, the shared deck and, on a team board, the arrangement
	 * (docs/tables.md). The lobby keeps what is genuinely lobby: your tables, and the forms for
	 * creating one or asking to sit at somebody else's.
	 */
	private enterTable(game: Pick<GameInfo, 'gameId'>): void {
		window.location.href = `board.html?gameId=${game.gameId}`;
	}

	private announceInLobby(text: string): void {
		const live = getElement('lobby-live');
		if (!live) return;
		// Clear first so repeating the SAME text is still announced.
		live.textContent = '';
		window.setTimeout(() => { live.textContent = text; }, 30);
		// …and wipe it once it has been spoken. The region is visually hidden but perfectly
		// readable with the virtual cursor, so whatever it last said would otherwise sit at the
		// bottom of the lobby to be read again long afterwards. Same rule as announcer.ts's
		// scheduleTextClear and the chat's spoken log: said, then taken away.
		if (this.liveClearTimer !== null) window.clearTimeout(this.liveClearTimer);
		this.liveClearTimer = window.setTimeout(() => {
			this.liveClearTimer = null;
			live.textContent = '';
		}, LIVE_CLEAR_MS);
	}

}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => new UnifiedLobbyUI());

export { UnifiedLobbyUI };
