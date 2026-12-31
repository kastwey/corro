/**
 * Lobby - Main orchestrator for game creation and joining
 */
import { easeStaticSurfaces, prefersTouchInteraction } from '../browserCapabilities.js';
import {
	TokenKey, GameInfo,
	CreateGameRequest, CreateGameResponse, JoinGameResponse, ResolvedJoinCode,
	GameSettings, HouseRuleDef, SavedGameInfo, PackageUploadResponse, ShippedBoard
} from '../models.js';
import { gameClient } from '../gameClient.js';
import {
	hasUnlockCode, addUnlockCode, setAccountUnlockCodes, unlockCodesToAdopt, unlockHeaderValue,
} from '../unlockCodes.js';
import { i18nBinder } from '../i18nBinder.js';
import { isLobbyPathFor, lobbyPathFor } from '../languageUrl.js';
import {
	renderHouseRules, readHouseRuleValues, syncHouseRuleVisibility, watchHouseRuleVisibility,
	requiredTeamCountUnder, houseRuleDefaults, syncSeatingWithPlayerCount, bounceLockedChoice,
} from '../houseRules.js';
import { GameSessionStore, SavedGame } from '../sessionUtils.js';
import { dialogManager } from '../dialogManager.js';
import { makeInFlightGuard } from '../inFlightGuard.js';
import { FocusTrap } from '../focusTrap.js';
import {
	convertTokenToSnakeCase, getUsedTokens, renderTokenSelector
} from './tokens.js';
import { renderSeatSelector, renderSideSelector, openSideKey, getUsedSeats } from './seats.js';
import { familySideRule } from '../familyTraits.js';
import { LatestOnly } from './latestOnly.js';
import { tokenIconHtml, setPackageTokens } from '../tokenIcons.js';
import { createMenuButton } from '../menuButton.js';
import { popupMenu } from '../popupMenu.js';
import { settingsMenu } from '../settingsMenu.js';
import { soundEvents } from '../soundEvents.js';
import { allAccessibilityItem } from '../accessibilityDialog.js';
import { accessibility } from '../accessibilitySettings.js';
import { adoptUnlockCodes, initAccountBar, type AccountSession } from '../account.js';
import { renderAccountSettings, type LinkReturn } from '../accountSettings.js';
import {
	arrivalText, lobbyArrivalsSetting, setLobbyArrivalsSetting, shouldAnnounceArrival,
} from '../lobbyNotices.js';
import { initializeSiteBranding } from '../siteBranding.js';
import { initPrivacyNotice } from '../privacyNotice.js';
import { wireLanguageSelector } from '../languageSelector.js';
import { ComboBox } from '../comboBox.js';
import { OnlineList, parseOnlinePlayers } from '../onlinePlayers.js';
import { LobbyChat } from '../lobbyChat.js';
import { FriendRoster } from '../friendRoster.js';
import { Tabs } from '../tabs.js';
import {
	actionsForInvitation, asInviteResult, describeInvitation, parsePendingInvitations, resultText,
} from '../tableInvites.js';
import { FriendsList } from '../friendsList.js';
import { isOwnEcho, messagesButtonLabel, unreadAfterArrival } from './unreadMessages.js';
import { fetchFriends, type FriendEntry } from '../friends.js';
import { listenForShake, requestShakePermission } from '../shakeGesture.js';
import { ShakeRoll } from '../shakeRoll.js';
import { motionUnavailable, refreshShakeSetting, shakeSettingItems } from '../shakeSetting.js';
import { initializeSiteMetrics, renderActivity } from '../siteMetrics.js';
import { initializeBuildVersion } from '../buildVersion.js';
import { showSecondAccountNotice } from '../secondAccountNotice.js';
import { showMergedNotice } from '../mergedNotice.js';
import { applyRuleSettings, readRuleSettings } from './ruleFields.js';
import { chooseContentLanguage, contentLanguageName, fillContentLanguageSelect } from './contentLanguage.js';
import {
	t, translateServerError, showLoading, showError,
	showSection, hideSection, showView, focusFirstField, getElement, getInputValue, getSelectedRadio,
	clearUrlParams, getUrlParam, localizeBoardName, formatGameDate, parseHubErrorCode, isTableAtRestStatus,
	pickPackageName, lobbyViewFromState, LobbyView, syncSelectOptions, type SelectOption
} from './ui.js';

/** How long a lobby announcement is left in the spoken region before it is wiped. */
const LIVE_CLEAR_MS = 3000;

const JOIN_STEPS = ['join-opening', 'join-step1-form', 'rejoin-confirm', 'join-step2'] as const;

/** The answers that mean this browser no longer has a seat at that table. */
const SEAT_GONE: ReadonlySet<string> = new Set(['GAME_NOT_FOUND', 'PLAYER_NOT_FOUND', 'INVALID_CREDENTIALS']);

class UnifiedLobbyUI {
	private currentGame: GameInfo | null = null;
	/** The shipped boards offered in the picker (engine boards served as packages). */
	private shippedBoards: ShippedBoard[] = [];
	/** The staged package for this game (a shipped board OR a custom upload) — always set once ready. */
	private uploadedPackage: PackageUploadResponse | null = null;
	/** Serialises board staging so a superseded selection's late result never overwrites the current one. */
	private staging = new LatestOnly();
	/** The package operation Create must wait for. A user can select a board and submit before its
	 *  POST+i18n chain settles; reading uploadedPackage earlier created the PREVIOUS game instead. */
	private pendingPackageStage: Promise<void> = Promise.resolve();
	/** The setting of the matches. There is no turn to take in the lobby. */
	private readonly shakeRoll = new ShakeRoll(() => false);
	/** Pending wipe of the lobby's spoken region (see announceInLobby). */
	private liveClearTimer: number | null = null;
	/** The game picker. Owns the catalogue, its ordering and its filtering. */
	private boardPicker: ComboBox | null = null;
	/** Who is connected. Built when the view is first opened; members only. */
	private onlineList: OnlineList | null = null;
	private friendsList: FriendsList | null = null;
	/** Whether this page has a session, so unlock codes know if there is an account to reach. */
	private signedIn = false;
	private lobbyChat: LobbyChat | null = null;
	/** Messages that landed while this player was somewhere else in the lobby. */
	private unreadMessages = 0;
	/** This reader's own public name, so their own lines coming back are recognised as theirs. */
	private myHandle: string | null = null;
	private invitesRoster: FriendRoster | null = null;
	private friendsTabs: Tabs | null = null;
	private settingsTabs: Tabs | null = null;
	private noticesWired = false;
	/** The server has been asked everything a page needs on arrival, or could not be. */
	private started = false;
	private listeningForPeople = false;
	/** Public names the @ autocomplete offers, refreshed when the lobby is opened. */
	private chatCandidates: string[] = [];
	/** The confirmed commands currently travelling, so a repeat activation in the window a
	 *  confirmation leaves behind never asks the same question twice (see inFlightGuard). */
	private readonly savedGameCommands = makeInFlightGuard();

	constructor() {
		void this.init();
	}

	private async init(): Promise<void> {
		easeStaticSurfaces(document);
		await this.initializeI18n();
		await initializeSiteBranding(document, fetch, () => i18nBinder.getCurrentLanguage());
		this.setupSettingsMenu();
		this.setupAccountBar();
		dialogManager.init(); // Initialize DialogManager
		// Keep keyboard focus inside the lobby: Tab / Shift+Tab wrap instead of
		// escaping to the browser chrome. Yields while a modal <dialog> is open.
		new FocusTrap({ getRoot: () => document.body, scopeToOpenModal: true }).activate();
		// Wire the client + DOM listeners BEFORE any network call so the lobby is interactive
		// immediately. Otherwise a slow or failing shipped-boards fetch would leave every button
		// (create / join / navigation) dead until it resolved.
		this.setupEventHandlers();
		this.setupUI();
		if (getUrlParam('code')) this.arriveByInvite();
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
		await this.fetchLobbyOptions();
		this.started = true;
		this.checkExistingSession();
	}


	/**
	 * Renders the optional account control. Deliberately NOT awaited by init(): signing in is never
	 * a precondition for playing, so a slow or failing account endpoint must not delay the lobby
	 * becoming interactive.
	 */
	private setupAccountBar(): void {
		const mount = document.getElementById('account-bar');
		if (!mount) return;

		// The server reports what became of a sign-in or a link through the URL, because a provider
		// round-trip is a full page navigation with no response left to carry it. Consume the
		// markers right away so a later reload cannot replay a stale outcome.
		const signInFailed = getUrlParam('signInError') === '1';
		// This login made a SECOND account rather than opening the one they already had. The most
		// surprising thing this feature does, so it is explained rather than left to be discovered
		// as "where did my tables go?".
		const secondAccount = getUrlParam('secondAccount') === '1';
		// Two accounts turned out to be one person and have just been joined.
		const merged = getUrlParam('merged') === '1';
		const linkCode = getUrlParam('linkResult');
		const linkReturn = linkCode
			? { code: linkCode, provider: getUrlParam('linkProvider') || '' }
			: null;
		if (signInFailed || linkReturn || secondAccount || merged) {
			const url = new URL(window.location.href);
			for (const marker of [
				'signInError', 'linkResult', 'linkProvider',
				'secondAccount', 'newProvider', 'existingProviders',
				'merged', 'mergedTables',
			]) {
				url.searchParams.delete(marker);
			}
			window.history.replaceState({}, '', url.toString());
		}
		if (merged) {
			showMergedNotice(
				getUrlParam('linkProvider') ?? '',
				(getUrlParam('existingProviders') ?? '').split(',').filter(Boolean),
				Number(getUrlParam('mergedTables') ?? '0'));
		}
		if (secondAccount) {
			// Both names travel in the URL: the one just used, and the one(s) on the account they
			// already had. Naming them is most of the value of saying anything at all.
			showSecondAccountNotice(
				getUrlParam('newProvider') ?? '',
				(getUrlParam('existingProviders') ?? '').split(',').filter(Boolean));
		}

		// Come back to the lobby exactly where the player left it (a game link keeps working).
		const returnUrl = () => window.location.pathname + window.location.search;

		// Settings are a SCREEN now, not a dialog: a place you go to change several things and read
		// what happened, rather than a question with an answer.
		const openSettings = (linkOutcome: typeof linkReturn = null) => {
			void this.showSettingsView(linkOutcome);
		};

		void initAccountBar(mount, {
			returnUrl: returnUrl(),
			signInFailed,
			onManageAccount: () => openSettings(),
		}).then(session => {
			// The home's People block — who is connected, friends, messages — is members-only from
			// end to end: the room list turns anonymous callers away, and writing to somebody needs
			// an account on both ends. It is revealed or hidden as ONE block, because a button that
			// always answers "sign in first" is a dead end with extra steps, and a "People" heading
			// with nothing under it is worse than no heading at all.
			const people = getElement('home-people');
			if (people) people.hidden = !session.signedIn;
			if (session.signedIn) {
				this.startLobbyChat(session);
				this.listenForPeople();
				void this.refreshInvitations();
			}
			this.useAccountName(session.user?.displayName ?? null);
			// One after the other: each may rewrite the whole account document.
			void accessibility.sync(fetch, this.carryUnlockCodes(session).then(() => session));
			// Read once on arrival so somebody who has been asked hears it from the home page,
			// rather than having to open a list to discover there was anything to open it for.
			if (session.signedIn) {
				void fetchFriends(fetch).then(entries => this.labelFriendsButton(entries));
			}

			// A link that has just come back reopens the settings where the player started it, so
			// the outcome is reported in context instead of vanishing into a page reload.
			if (linkReturn && session.signedIn) {
				openSettings(linkReturn);
			}
		});
	}

	private async initializeI18n(): Promise<void> {
		const { i18nBinder } = await import('../i18nBinder.js');
		await i18nBinder.init();
		if (prefersTouchInteraction(document)) {
			getElement('board-results-hint')?.setAttribute('data-i18n', 'lobby.boardFilterHintTouch');
		}
		await i18nBinder.applyI18n(); // Apply translations to DOM
	}

	private async fetchLobbyOptions(): Promise<void> {
		try {
			this.shippedBoards = await gameClient.getShippedBoards();
			this.renderBoardSelector();
			this.renderAllTokenSelectors();
			// Stage the initially-selected shipped board so the lobby has a valid package from the
			// start (its rules + tokens fill the panel), exactly as if it had been uploaded.
			// Nothing is chosen on a fresh lobby, so the first game in the sorted list becomes the
			// default — and choosing it through the picker keeps the field, the list's selected
			// mark and the staged package all saying the same thing.
			const first = this.selectedBoardId() ?? this.boardPicker?.visibleItems[0]?.id;
			if (first) await this.trackPackageStage(this.stageSelectedBoard(first));
		} catch (error) {
			console.error('Error fetching lobby options:', error);
		}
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
		gameClient.on('gameDeleted', (data) => this.handleGameDeleted(data));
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
		this.setupBoardUpload();
		this.setupCreateGameForm();
		this.setupJoinGameForm();
		this.setupUnlockShortcut();
	}

	/**
	 * Ctrl+Shift+Alt+C opens the unlock-code prompt (a self-hosting feature): entering a code reveals
	 * the hidden boards that share it. Keyed off `code` (physical C key) so an Alt-modified character on
	 * some layouts doesn't miss. A deliberately obscure chord — it isn't discoverable by accident, which
	 * is the point.
	 */
	private setupUnlockShortcut(): void {
		const handleShortcut = (e: KeyboardEvent) => {
			const isC = e.code === 'KeyC' || e.key.toLowerCase() === 'c';
			if (!e.ctrlKey || !e.shiftKey || !e.altKey || !isC) return;
			e.preventDefault();
			e.stopPropagation();
			this.openUnlockDialog();
		};
		// Capture at window level so the chord remains global while focus is in a create/join
		// form control, even if that control consumes bubbling keyboard events. Listen on keyup
		// too: some browser/keyboard combinations reserve the Ctrl+Shift+C keydown but still
		// deliver its release. openUnlockDialog() makes the second event an idempotent no-op.
		window.addEventListener('keydown', handleShortcut, true);
		window.addEventListener('keyup', handleShortcut, true);

		// The same door, for a phone with no Ctrl and no Alt to hold down.
		//
		// A shake rather than a touch gesture on purpose: VoiceOver and TalkBack swallow taps,
		// long presses and multi-finger patterns to drive themselves, so anything built out of
		// touches is either unreachable with a screen reader running or fights the screen reader
		// for it. Device motion goes nowhere near that layer. It is also exactly as
		// undiscoverable-by-accident as the chord it mirrors, which is the point of both.
		listenForShake(() => this.openUnlockDialog());
		// iOS hands out motion events only after the person agrees, and only asks from inside a
		// real gesture. The first touch or key on the lobby is that gesture; it is asked once.
		const askForMotion = () => {
			window.removeEventListener('pointerdown', askForMotion);
			window.removeEventListener('keydown', askForMotion);
			void requestShakePermission().then(granted => {
				if (!granted) return;
				this.shakeRoll.adoptGrant();
				refreshShakeSetting();
			});
		};
		window.addEventListener('pointerdown', askForMotion);
		window.addEventListener('keydown', askForMotion);
	}

	/**
	 * The unlock-code prompt: a native <dialog> with one text field. Enter (or Unlock) tests the code
	 * against the server; a code that reveals nothing is not saved. Focus lands on the input directly
	 * and the prompt is in the title, so a screen-reader user hears what to type on open.
	 */
	private openUnlockDialog(): void {
		// One prompt at a time: ignore the chord while a dialog is already open.
		if (getElement<HTMLDialogElement>('game-dialog')?.open) return;

		const wrap = document.createElement('div');
		const prompt = document.createElement('p');
		prompt.textContent = t('lobby.unlock.prompt', 'Enter a code to reveal hidden boards.');
		const input = document.createElement('input');
		input.type = 'text';
		input.id = 'unlock-code-input';
		input.className = 'dialog-unlock-input';
		input.autocomplete = 'off';
		input.setAttribute('aria-label', t('lobby.unlock.label', 'Unlock code'));
		wrap.appendChild(prompt);
		wrap.appendChild(input);

		const submit = () => {
			const value = input.value;
			dialogManager.close();
			void this.applyUnlockCode(value);
		};
		// Enter in the field submits, matching the Unlock button.
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') { e.preventDefault(); submit(); }
		});

		dialogManager.show({
			title: t('lobby.unlock.title', 'Unlock code'),
			titleI18nKey: 'lobby.unlock.title',
			contentElement: wrap,
			className: 'dialog-unlock',
			initialFocus: input,
			buttons: [
				{ label: t('common.cancel'), i18nKey: 'common.cancel', variant: 'secondary', action: () => dialogManager.close() },
				{ label: t('lobby.unlock.submit', 'Unlock'), i18nKey: 'lobby.unlock.submit', variant: 'primary', action: submit },
			],
		});
	}

	/**
	 * Tests an entered code: asks the server for the board list WITH the candidate folded in and diffs
	 * against what is shown now. New boards -> persist the code, re-render the picker, announce them.
	 * Nothing new -> the code is not saved and the player is told. The server holds no state; the codes
	 * live in the browser and are replayed, so this both validates and (on success) unlocks.
	 */
	private async applyUnlockCode(raw: string): Promise<void> {
		const code = raw.trim();
		if (!code) return;
		if (hasUnlockCode(code)) {
			this.announceInLobby(t('lobby.unlock.already', 'That code is already active.'));
			return;
		}
		try {
			const before = new Set(this.shippedBoards.map(b => b.id));
			const boards = await gameClient.getShippedBoards(code);
			const revealed = boards.filter(b => !before.has(b.id));
			if (revealed.length === 0) {
				this.announceInLobby(t('lobby.unlock.none', 'No board was unlocked with that code.'));
				return;
			}
			addUnlockCode(code);
			// Straight onto the account too, when there is one. Waiting for the next page load
			// would mean unlocking on a laptop and finding nothing on the phone until the laptop
			// happened to be opened again.
			void this.rememberUnlockCodeOnAccount(code);
			this.shippedBoards = boards;
			this.renderBoardSelector();
			const lang = i18nBinder.getCurrentLanguage();
			const names = revealed.map(b => pickPackageName(b.name, lang)).join(', ');
			this.announceInLobby(t('lobby.unlock.revealed', 'Unlocked: {{names}}').replace('{{names}}', names));
		} catch (error) {
			console.error('Error applying unlock code:', error);
			showError(t('lobby.unlock.error', 'Could not check that code.'));
		}
	}

	// === Event Handlers ===

	private handleGameCreated(data: CreateGameResponse): void {
		this.currentGame = data.game;
		const host = data.game.players.find(p => p.id === data.game.hostId);
		const board = this.uploadedPackage ? this.localizePackageName(this.uploadedPackage.name) : '';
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

	private setupCreateGameForm(): void {
		const form = getElement('create-form');
		const btn = getElement('create-button');
		const handler = async (e: Event) => { e.preventDefault(); await this.createGame(); };
		form?.addEventListener('submit', handler);
		btn?.addEventListener('click', handler);
		// The seating follows the CHOSEN player count (a count that cannot split into teams is
		// seated without them), and the valid team counts follow both: refresh them together.
		getElement<HTMLSelectElement>('max-players')?.addEventListener('change', () => {
			if (this.uploadedPackage) this.syncSeating(this.uploadedPackage, { speak: true });
		});
		// A board whose team requirement hangs on one of its own house rules (Forbidden Words,
		// "everyone for themselves") changes shape when that rule is flipped: whether there are
		// teams to count at all is re-offered on the spot. An option the player count has locked
		// is bounced back, and the reason is spoken — the browser already moved the radio.
		getElement('package-rules')?.addEventListener('change', event => {
			const pkg = this.uploadedPackage;
			const panel = getElement('package-rules');
			if (!pkg || !panel) return;
			const bounced = bounceLockedChoice(panel, event.target);
			if (bounced !== null) {
				if (bounced) this.announceInLobby(bounced);
				return;
			}
			const rule = (event.target as HTMLElement | null)?.dataset?.ruleId;
			if (rule && rule === pkg.teamsWaivedWhen?.rule) this.renderTeamCountOptions(pkg);
		});
	}

	/** Wires the .corro upload control: upload on file pick; a Remove button clears it. */
	private setupBoardUpload(): void {
		const input = getElement<HTMLInputElement>('board-upload');
		input?.addEventListener('change', () => {
			const file = input.files?.[0];
			if (file) void this.trackPackageStage(this.uploadSelectedPackage(file));
		});
		getElement('board-upload-remove')?.addEventListener('click', () => this.clearUploadedPackage());
	}

	/** Record the newest package operation. Create waits until this exact chain — including any
	 *  fallback stage it starts — is the last one still pending. */
	private trackPackageStage(stage: Promise<void>): Promise<void> {
		this.pendingPackageStage = stage;
		return stage;
	}

	private async waitForPackageStage(): Promise<void> {
		for (;;) {
			const pending = this.pendingPackageStage;
			await pending;
			if (pending === this.pendingPackageStage) return;
		}
	}

	/**
	 * Swaps the UI between the built-in board picker and the "uploaded board" state: with a package
	 * active the picker is hidden (no stale "Spain" showing) and replaced by the uploaded-board
	 * name plus a Remove button; without one, the picker is shown again.
	 */
	private setUploadedPackageActive(active: boolean): void {
		getElement('board-selector-group')?.classList.toggle('hidden', active);
		getElement('board-uploaded-group')?.classList.toggle('hidden', !active);
		getElement('board-upload-remove')?.classList.toggle('hidden', !active);
	}

	/**
	 * Applies a freshly-staged package (shipped or uploaded) to the lobby: merge its i18n, offer its
	 * tokens, and fill the rules panel from its declarations (or its defaults). Shared by the
	 * shipped-board picker and the upload control so both drive the identical package flow.
	 */
	private async applyStagedPackage(pkg: PackageUploadResponse, ticket?: number): Promise<void> {
		// Merge the package's i18n so its rule names (and other keys) resolve here in the lobby.
		await i18nBinder.loadPackageResources(pkg.token);
				// A newer board selection may have superseded this one while the i18n loaded: stop so a
		// stale default can't overwrite the chosen board's tokens/rules (see LatestOnly).
		if (ticket !== undefined && !this.staging.isCurrent(ticket)) return;
		this.uploadedPackage = pkg;
		// Offer the package's own tokens (if any); empty falls back to the built-in set.
		setPackageTokens(pkg.tokens);
		this.renderAllTokenSelectors();
		// A race board also offers its seats (squadron colours): the host picks theirs here;
		// joiners pick from the remaining ones. Hidden (and never submitted) for property.
		const seatFieldset = getElement('seat-fieldset');
		const seatList = getElement('seat-list');
		const raceSeats = pkg.seats ?? [];
		seatFieldset?.classList.toggle('hidden', raceSeats.length === 0);
		if (seatList && raceSeats.length > 0) renderSeatSelector(seatList, raceSeats, t);
		// Classic pairs need two teams of two on opposite seats: exactly a 4-seat board.
		const teamsGroup = getElement('teams-group');
		teamsGroup?.classList.toggle('hidden', raceSeats.length !== 4);
		const teamsBox = getElement<HTMLInputElement>('race-teams');
		if (teamsBox) teamsBox.checked = false;
		// Forbidden Words exposes each real word deck as one shared match-language choice.
		this.renderCreateContentLanguages(pkg, i18nBinder.getCurrentLanguage());
		// Where the sides ARE the seats, the host picks a colour and nobody picks a piece.
		const sideRule = this.renderSideChoice(pkg);
		// Reset any previous board's dynamic rules, then render this board's. The colour has just
		// been asked for in the host's own terms, so the rule behind it is not asked again.
		const formRules = (pkg.houseRules ?? []).filter(rule => rule !== sideRule);
		const pkgRules = getElement('package-rules');
		if (pkgRules) { pkgRules.innerHTML = ''; pkgRules.classList.add('hidden'); }
		const details = getElement<HTMLDetailsElement>('rules-details');
		details?.classList.remove('rules-details--package');
		details?.classList.remove('hidden');
		if (formRules.length > 0) {
			this.renderPackageRules(pkg, formRules);  // the package declares its own rules
		} else if ((pkg.gameType ?? 'property') === 'property') {
			this.applyPackageSettingsToRulesPanel(pkg.settings); // built-in PROPERTY panel fallback
		} else {
			// Another family with no declared rules (e.g. a race board): the built-in fieldsets
			// are property rules and would be nonsense here — hide the whole panel.
			details?.classList.add('hidden');
		}
		// Fill the player-count selector from this board's supported range (min..max). After the
		// rules, on purpose: the seating rule follows the count, and that rule has to be on the
		// form before it can.
		this.renderPlayerCount(pkg);
		// The seating for that count, then the equal-team layouts it leaves.
		this.syncSeating(pkg, { speak: false });
		// Open the rules panel so the host actually sees the board's rules (both the shipped-board
		// picker and the upload land here; previously only the upload path opened it, so a shipped
		// board rendered its rules into a still-collapsed <details> — "nothing showed up inside").
		if (details && !details.classList.contains('hidden')) details.open = true;
	}

	/**
	 * Swaps the piece picker for the colour choice in a family that tells its players apart by
	 * side. Returns the rule the choice stands for, or undefined when the package settles the
	 * colours itself or its players choose a piece.
	 */
	private renderSideChoice(pkg: PackageUploadResponse): HouseRuleDef | undefined {
		const ruleId = familySideRule(pkg.gameType);
		const rule = pkg.houseRules?.find(candidate => candidate.id === ruleId && candidate.editableByHost !== false);
		getElement('token-fieldset')?.classList.toggle('hidden', ruleId !== null);
		getElement('side-fieldset')?.classList.toggle('hidden', !rule);
		const list = getElement('side-list');
		if (rule && list) renderSideSelector(list, rule, t);
		else list?.replaceChildren();
		return rule;
	}

	/** Stages the chosen shipped board and applies it; the picker stays visible (no Remove button). */
	private async selectShippedBoard(id: string): Promise<void> {
		// Arrowing through the picker can stage several boards in quick succession. This status is
		// deliberately outside any live region and aria-hidden: the select already voices each
		// option, so announcing "Loading game board" after every Arrow press only interrupts it.
		const status = getElement('board-loading-status');
		const uploadStatus = getElement('board-upload-status');
		const ticket = this.staging.begin();
		this.uploadedPackage = null;
		getElement('create-form')?.setAttribute('aria-busy', 'true');
		if (uploadStatus) uploadStatus.textContent = '';
		if (status) status.textContent = t('game.loading_board', 'Loading game…');
		try {
			const pkg = await gameClient.stageShippedBoard(id);
			// Superseded by a newer pick while this one staged: drop it so it can't win the race.
			if (!this.staging.isCurrent(ticket)) return;
			await this.applyStagedPackage(pkg, ticket);
			if (!this.staging.isCurrent(ticket)) return;
			if (status) status.textContent = '';
			// A shipped board is the default state: keep the picker, drop the uploaded-board chrome.
			const input = getElement<HTMLInputElement>('board-upload');
			if (input) input.value = '';
			this.setUploadedPackageActive(false);
		} catch (error) {
			if (!this.staging.isCurrent(ticket)) return;
			const message = (error instanceof Error && error.message) ? error.message
				: t('lobby.uploadError', 'Could not load the package');
			if (status) status.textContent = message;
			showError(message);
			console.error('Error staging shipped board:', error);
		} finally {
			if (this.staging.isCurrent(ticket)) getElement('create-form')?.removeAttribute('aria-busy');
		}
	}

	/** Uploads the chosen .corro and pre-fills the rules panel from the package's defaults. */
	private async uploadSelectedPackage(file: File): Promise<void> {
		const status = getElement('board-upload-status');
		const ticket = this.staging.begin();
		this.uploadedPackage = null;
		getElement('create-form')?.setAttribute('aria-busy', 'true');
		if (status) status.textContent = t('lobby.uploading', 'Uploading…');
		try {
			const pkg = await gameClient.uploadPackage(file);
			// A shipped-board pick made while the upload was in flight wins; abandon the upload.
			if (!this.staging.isCurrent(ticket)) return;
			await this.applyStagedPackage(pkg, ticket);
			if (!this.staging.isCurrent(ticket)) return;
			// Replace the board picker with the uploaded-board name; clear the transient status.
			const uploadedName = getElement('board-uploaded-name');
			if (uploadedName) {
				uploadedName.textContent = t('lobby.uploadUsing', 'Uploaded board: {{name}}')
					.replace('{{name}}', this.localizePackageName(pkg.name));
			}
			if (status) status.textContent = '';
			this.setUploadedPackageActive(true);
			// Open the rules panel so the host sees (and can tweak) the package's defaults.
			const details = getElement<HTMLDetailsElement>('rules-details');
			if (details) details.open = true;
		} catch (error) {
			// Surface the server's specific reason ("board must have 40 squares…") when it sent one,
			// so the host knows why the board was rejected; fall back to a generic message.
			const reason = (error instanceof Error && error.message) ? error.message : '';
			const message = reason || t('lobby.uploadError', 'Could not load the package');
			if (status) status.textContent = message;
			showError(message);
			console.error('Error uploading package:', error);
			this.clearUploadedPackage(); // revert to the selected shipped board
		} finally {
			if (this.staging.isCurrent(ticket)) getElement('create-form')?.removeAttribute('aria-busy');
		}
	}

	/** Discards a custom upload and reverts to the shipped board currently chosen in the picker. */
	private clearUploadedPackage(): void {
		const input = getElement<HTMLInputElement>('board-upload');
		if (input) input.value = '';
		const uploadedName = getElement('board-uploaded-name');
		if (uploadedName) uploadedName.textContent = '';
		const id = this.selectedBoardId() ?? this.boardPicker?.visibleItems[0]?.id;
		if (id) void this.trackPackageStage(this.stageSelectedBoard(id));
		else this.setUploadedPackageActive(false);
	}

	/**
	 * The team count a board requires under the host's CURRENT rule choices — read off the rules
	 * panel once it is rendered, off the package defaults before that. The SERVER says which rule
	 * waives the requirement; the lobby only follows it.
	 */
	private requiredTeamCount(pkg: PackageUploadResponse): number | null {
		const panel = getElement('package-rules');
		const values = panel && !panel.classList.contains('hidden')
			? readHouseRuleValues(panel)
			: houseRuleDefaults(pkg.houseRules);
		return requiredTeamCountUnder(pkg, values);
	}

	/**
	 * The count decides the seating, not the other way round. Reported from the first evening a
	 * family of three tried it: the player count offered only even tables until a rule further
	 * down the form was flipped, and nothing on the count said so — with a screen reader that
	 * reads as "three cannot play". Now every size the package seats is offered; a size that
	 * cannot split into teams locks the seating onto the option that needs none, and says why on
	 * the option itself. The change is spoken when the host caused it with the count.
	 */
	private syncSeating(pkg: PackageUploadResponse, options: { speak: boolean }): void {
		const panel = getElement('package-rules');
		const players = Number(getElement<HTMLSelectElement>('max-players')?.value) || pkg.maxPlayers || 0;
		if (panel && pkg.teamsWaivedWhen && pkg.requiredTeamCount) {
			const { forced, changed } = syncSeatingWithPlayerCount(panel, pkg, players, option =>
				i18nBinder.tSync('lobby.seatingForcedByCount', { count: players, option }));
			if (changed) {
				// Which conditional rules apply depends on the value that just moved.
				syncHouseRuleVisibility(panel);
				if (options.speak) {
					this.announceInLobby(forced
						? panel.querySelector('#seating-count-hint')?.textContent ?? ''
						: i18nBinder.tSync('lobby.seatingFree', { count: players }));
				}
			}
		}
		this.renderTeamCountOptions(pkg);
	}

	/**
	 * Journey offers optional equal teams. A team-only board (Forbidden Words in teams) requires
	 * exactly its team count, and offers nothing else. Hidden for other families — and for a
	 * team-only board playing without teams — and rebuilt with the chosen player count.
	 */
	private renderTeamCountOptions(pkg: PackageUploadResponse): void {
		const group = getElement('team-count-group');
		const select = getElement<HTMLSelectElement>('team-count');
		if (!group || !select) return;

		const chosen = select.value;
		const players = Number(getElement<HTMLSelectElement>('max-players')?.value) || pkg.maxPlayers || 0;
		const family = pkg.gameType ?? 'property';
		const required = this.requiredTeamCount(pkg);
		const counts: number[] = [];
		if (required) {
			if (players % required === 0 && players / required >= 2) counts.push(required);
		} else if (family === 'journey') {
			for (let teams = 2; teams <= players / 2; teams++) {
				if (players % teams === 0) counts.push(teams);
			}
		}

		const entries: SelectOption[] = required
			? []
			: [{ value: '0', label: t('lobby.teamsNone') }];
		for (const n of counts) {
			entries.push({
				value: String(n),
				label: t('lobby.teamsOf')
					.replace('{{teams}}', String(n))
					.replace('{{size}}', String(players / n)),
			});
		}
		syncSelectOptions(select, entries);
		// Keep the host's pick when it survives the new player count; else back to "none".
		select.value = counts.includes(Number(chosen)) ? chosen : (required ? String(required) : '0');
		group.classList.toggle('hidden', counts.length === 0);
	}

	/** Populate the create-time word-deck selector. It is visible only when there is an
	 * actual choice, but remains populated for a one-language package so creation submits
	 * that sole valid deck instead of silently borrowing the interface locale. */
	private renderCreateContentLanguages(pkg: PackageUploadResponse, preferred: string): void {
		const group = getElement('content-language-group');
		const select = getElement<HTMLSelectElement>('content-language');
		if (!group || !select) return;

		const languages = pkg.contentLanguages ?? [];
		const selected = chooseContentLanguage(languages, preferred);
		this.fillContentLanguageSelect(select, languages, selected);
		const visible = languages.length > 1;
		group.hidden = !visible;
		group.classList.toggle('hidden', !visible);
	}

	private fillContentLanguageSelect(
		select: HTMLSelectElement,
		languages: readonly string[],
		selected: string,
	): void {
		fillContentLanguageSelect(select, languages, selected, t);
	}

	/**
	 * Fills the player-count selector with this board's supported range (min..max), defaulting to the
	 * maximum. The range is per-board, so the options are rebuilt every time a board is staged.
	 */
	private renderPlayerCount(pkg: PackageUploadResponse): void {
		const select = getElement<HTMLSelectElement>('max-players');
		if (!select) return;
		const min = pkg.minPlayers || 2;
		const max = Math.max(pkg.maxPlayers || 8, min);
		// A team-only board (forbidden: clue-giver vs the opposing monitor) only seats tables that
		// split evenly into its teams, with at least two players each. The SERVER says how many —
		// the lobby no longer guesses which family that is. A board with a house rule that waives
		// its teams offers every size in its range instead, and the seating follows the count
		// (syncSeating): the host picks how many, never a rule first.
		const teams = pkg.teamsWaivedWhen ? 0 : (pkg.requiredTeamCount ?? 0);
		const counts: SelectOption[] = [];
		for (let n = min; n <= max; n++) {
			if (teams > 0 && (n % teams !== 0 || n / teams < 2)) continue;
			counts.push({
				value: String(n),
				label: t('lobby.playersOption', '{{count}} players').replace('{{count}}', String(n)),
			});
		}

		// Only rebuilt when the range genuinely differs — see syncSelectOptions. A board offering
		// the same choices leaves this control completely alone, along with the answer the host
		// may already have given it.
		const rebuilt = syncSelectOptions(select, counts);
		const stillOffered = counts.some(option => option.value === select.value);
		if (rebuilt || !stillOffered) select.value = String(max); // a new range defaults to a full table
	}

	/** Renders the package's declared rules into the panel and hides the built-in fieldsets. */
	private renderPackageRules(pkg: PackageUploadResponse, rules: HouseRuleDef[]): void {
		const container = getElement('package-rules');
		if (!container) return;
		container.innerHTML = renderHouseRules(pkg.ruleGroups ?? [], rules, k => i18nBinder.tSync(k));
		// A rule that belongs to one branch of a choice appears only under that branch.
		syncHouseRuleVisibility(container);
		watchHouseRuleVisibility(container);
		container.classList.remove('hidden');
		getElement('rules-details')?.classList.add('rules-details--package');
	}

	/** Picks the package name in the active UI language, via the pure (tested) helper. */
	private localizePackageName(name: Record<string, string>): string {
		return pickPackageName(name, i18nBinder.getCurrentLanguage());
	}

	/** Mirrors a package's rule defaults into the rules-panel inputs (the host can still tweak them). */
	private applyPackageSettingsToRulesPanel(s: GameSettings): void {
		applyRuleSettings(s,
			(id, value) => { const el = getElement<HTMLInputElement>(id); if (el) el.value = String(value); },
			(id, value) => { const el = getElement<HTMLInputElement>(id); if (el) el.checked = value; });
	}

	private setupJoinGameForm(): void {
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

	/**
	 * Wires the top-level navigation between views: the home entry buttons (create /
	 * join) and the "back to home" buttons on the create, join and waiting views. Going
	 * back to home is always non-destructive — a created/joined game keeps living on the
	 * server and in this browser's saved list, so it simply reappears in the home list.
	 */
	/**
	 * Who is connected. The list is fetched on arrival and never polls: people coming and going is
	 * a stream of changes nobody asked to be read, and this is a page you visit rather than a
	 * ticker. Anonymous callers are turned away by the server, so the way in is only offered to
	 * somebody signed in (see setupAccountBar).
	 */
	private async showOnlineView(): Promise<void> {
		showView('view-online');
		window.history.pushState({ view: 'view-online' }, '');
		this.onlineList ??= new OnlineList({
			list: getElement('online-list')!,
			empty: getElement('online-empty'),
			error: getElement('online-error'),
			status: getElement('online-status'),
			standing: getElement('online-standing'),
			t: (key, vars) => i18nBinder.tSync(key, vars),
		});
		await this.onlineList.refresh();
	}

	/**
	 * Your friends, and the requests waiting for an answer. A separate page from the one above
	 * because a request has to be answerable whether or not the person who sent it is online.
	 *
	 * Refreshing it also refreshes the way IN to it, since answering a request is exactly what
	 * changes the count that button carries.
	 */
	private async showFriendsView(): Promise<void> {
		showView('view-friends');
		window.history.pushState({ view: 'view-friends' }, '');
		this.friendsList ??= new FriendsList({
			list: getElement('friends-list')!,
			empty: getElement('friends-empty'),
			requestsList: getElement('friends-requests-list'),
			requestsEmpty: getElement('friends-requests-empty'),
			status: getElement('friends-status'),
			t: (key, vars) => i18nBinder.tSync(key, vars),
			// Writing to a friend opens the messages screen with their name already in the box —
			// rather than a second place to type that would have to learn all the same tricks.
			writeTo: handle => this.startWritingTo(handle),
			askToJoin: (gameId, handle) => this.askToJoinTable(gameId, handle),
			onRefreshed: entries => this.labelFriendsSurfaces(entries),
		});
		const tablist = getElement('friends-tabs');
		if (tablist) this.friendsTabs ??= new Tabs({ tablist });

		await this.friendsList.refresh();
	}

	/**
	 * Writing to people. A screen of its own, like the two above: a log, a box and a list of names
	 * are a place you go to, not something to read past on the way to your tables.
	 *
	 * Opening it IS reading what arrived, so the count it carried goes back to nothing. Focus lands
	 * on the heading (showView), not in the box: somebody who came to READ should not have to leave
	 * a text field first.
	 */
	private showMessagesView(): void {
		showView('view-messages');
		window.history.pushState({ view: 'view-messages' }, '');
		this.unreadMessages = 0;
		this.labelMessagesButton();
	}

	/**
	 * The friends button says how many requests are waiting. A count that only existed as a badge
	 * would be invisible to the people this whole surface is for, so it is in the button's name.
	 */
	/**
	 * Everywhere the number of waiting requests is written: the way in, and the tab that holds them.
	 * Both are NAMES rather than badges, so somebody who cannot glance at a corner of the screen
	 * still hears that something wants an answer.
	 */
	private labelFriendsSurfaces(entries: readonly FriendEntry[]): void {
		this.labelFriendsButton(entries);
		const waiting = FriendsList.waiting(entries);
		this.friendsTabs?.setLabel('friends-tab-requests', waiting > 0
			? i18nBinder.tSync('lobby.friends.tabRequestsWaiting', { count: waiting })
			: i18nBinder.tSync('lobby.friends.tabRequests'));
	}

	private labelFriendsButton(entries: readonly FriendEntry[]): void {
		const button = getElement('go-friends-btn');
		if (!button) return;
		const waiting = FriendsList.waiting(entries);
		button.textContent = waiting > 0
			? i18nBinder.tSync('lobby.home.friendsButtonWaiting', { count: waiting })
			: i18nBinder.tSync('lobby.home.friendsButton');
	}

	/**
	 * Somebody signed in has already told us their name, so the create and join forms stop asking
	 * for it. The field is filled and hidden rather than removed, so every read, validation and
	 * submit path stays exactly as it was — and `required` comes off with it, or the browser would
	 * refuse to submit a form containing a required field nobody can reach.
	 *
	 * A line takes its place saying which name will be used. Silently deciding how the rest of the
	 * table will see somebody is worse than asking them.
	 */
	private useAccountName(name: string | null): void {
		const known = !!name && name.trim().length > 0;
		for (const [groupId, inputId, noticeId] of [
			['host-name-group', 'host-name', 'host-name-known'],
			['player-name-group', 'player-name-step2', 'player-name-known'],
		] as const) {
			const group = getElement(groupId);
			const input = getElement<HTMLInputElement>(inputId);
			const notice = getElement(noticeId);
			if (!group || !input || !notice) continue;

			// A seat's name is shorter than an account's — twenty against forty — so the account
			// name has to be cut to fit. Without this a player whose name is merely long could not
			// create a table AT ALL: the field they would have shortened is hidden, and the only
			// sign was a validation error about a name they were never shown.
			const seatName = known
				? name!.trim().slice(0, input.maxLength > 0 ? input.maxLength : name!.length)
				: '';

			group.hidden = known;
			input.required = !known;
			if (known) input.value = seatName;
			notice.hidden = !known;
			// Says the name that will actually be used, cut and all, rather than the one on file.
			notice.textContent = known
				? i18nBinder.tSync('lobby.playingAs', { name: seatName })
				: '';
		}
	}

	/**
	 * Keep the hidden boards this player has unlocked with their ACCOUNT rather than with one
	 * browser.
	 *
	 * Two directions, both additive. What the account already holds is used from now on, so a fresh
	 * device shows those boards without anybody typing anything. And what this browser was holding
	 * is handed over — the same bargain signing in already makes for the tables it was holding, and
	 * for the same reason: months of playing before signing in should not be stranded on one device.
	 *
	 * Nothing is removed from the browser, so signing out leaves it exactly as capable as before.
	 */
	private async carryUnlockCodes(session: AccountSession): Promise<void> {
		this.signedIn = session.signedIn;
		if (!session.signedIn) {
			setAccountUnlockCodes([]);
			return;
		}

		const before = new Set(unlockHeaderValue().split(',').filter(Boolean));
		setAccountUnlockCodes(session.user?.unlockCodes ?? []);

		const mine = unlockCodesToAdopt();
		if (mine.length > 0) {
			const held = await adoptUnlockCodes(fetch, mine);
			if (held.length > 0) setAccountUnlockCodes(held);
		}

		// The board list was asked for before the session arrived — it has to be, or signing in
		// would gate the whole lobby on an account nobody is required to have. So when the account
		// turns out to hold codes this browser did not, the list is asked for again with them. On a
		// device that has seen the code before, nothing changed and nothing is re-fetched.
		const after = unlockHeaderValue().split(',').filter(Boolean);
		if (after.some(code => !before.has(code))) {
			await this.reloadBoardsWithUnlockCodes();
		}
	}

	/**
	 * Hand a freshly typed code to the account, if the player has one. Failures are silent: the
	 * board is already unlocked in this browser, which is what they asked for, and an account that
	 * did not record it will simply be given the code again on the next sign-in.
	 */
	private async rememberUnlockCodeOnAccount(code: string): Promise<void> {
		if (!this.signedIn) return;
		const held = await adoptUnlockCodes(fetch, [code]);
		if (held.length > 0) setAccountUnlockCodes(held);
	}

	/** Re-read the shipped boards now that more unlock codes travel with the request. */
	private async reloadBoardsWithUnlockCodes(): Promise<void> {
		try {
			const boards = await gameClient.getShippedBoards();
			if (boards.length === this.shippedBoards.length) return;
			this.shippedBoards = boards;
			this.renderBoardSelector();
		} catch (error) {
			console.error('Error re-reading the boards this account unlocks:', error);
		}
	}

	/**
	 * The lobby's message panel. Its candidates for the @ autocomplete are the people this reader
	 * may actually write to: whoever is visible in the room, plus their friends — a friend who
	 * hides from the room is still somebody they can reach.
	 */
	private startLobbyChat(session: AccountSession): void {
		const log = getElement('lobby-chat-log');
		const input = getElement<HTMLTextAreaElement>('lobby-chat-input');
		const send = getElement<HTMLButtonElement>('lobby-chat-send');
		const suggestions = getElement('lobby-chat-suggestions');
		if (!log || !input || !send || !suggestions || this.lobbyChat) return;

		// Kept here as well as inside the panel, because telling this reader's OWN lines from
		// somebody else's is what decides whether an arriving message is news at all.
		this.myHandle = session.user?.handle ?? null;

		this.lobbyChat = new LobbyChat({
			log, input, send, suggestions,
			status: getElement('lobby-chat-status'),
			t: (key, vars) => i18nBinder.tSync(key, vars),
			me: () => session.user?.handle ?? null,
			candidates: () => this.chatCandidates,
			deliver: (handles, text) => gameClient.sendDirectMessage(handles, text),
		});

		gameClient.on('directMessage', (data: unknown) => this.receiveDirectMessage(data));
		void this.refreshChatCandidates();
	}

	/**
	 * A message that arrived: added to the log, never spoken over anything and never opening
	 * anything. Since the log lives on its own screen now, an arrival elsewhere in the lobby says
	 * WHO wrote — once, quietly, and without the message itself — and the count waits in the name
	 * of the home button. Silence plus an off-screen log would mean somebody listening never
	 * learns there was anything to go and read.
	 */
	private receiveDirectMessage(data: unknown): void {
		const message = data as { from?: unknown; to?: unknown; text?: unknown } | null;
		if (typeof message?.from !== 'string' || typeof message.text !== 'string') return;
		// The server sends a copy to the sender's OTHER tabs, so the conversation reads the same
		// everywhere (GameHub.DirectMessages). That copy is this reader's own line coming back: it
		// belongs in the log written as theirs, and it is not news. Announcing it would tell
		// somebody they have written to themselves, and counting it would leave an unread mark on
		// a message they wrote.
		const mine = isOwnEcho(message.from, this.myHandle);
		this.lobbyChat?.receive({
			from: message.from,
			to: Array.isArray(message.to)
				? message.to.filter((h: unknown): h is string => typeof h === 'string')
				: [],
			text: message.text,
			mine,
		});
		if (mine) return;
		const viewing = this.viewingMessages();
		this.unreadMessages = unreadAfterArrival(this.unreadMessages, viewing);
		this.labelMessagesButton();
		if (!viewing) {
			this.announceInLobby(i18nBinder.tSync('lobby.chat.arrived', { from: message.from }));
		}
	}

	/** Whether the messages screen is the one on show. */
	private viewingMessages(): boolean {
		return getElement('view-messages')?.hidden === false;
	}

	/** The way in says what is waiting behind it, by name rather than by badge. */
	private labelMessagesButton(): void {
		const button = getElement('go-messages-btn');
		if (!button) return;
		button.textContent = messagesButtonLabel(
			this.unreadMessages, (key, vars) => i18nBinder.tSync(key, vars));
	}

	/** Who the @ autocomplete offers: the room this reader can see, plus their friends. */
	private async refreshChatCandidates(): Promise<void> {
		const [room, friends] = await Promise.all([
			fetch('/api/presence/online')
				.then(r => r.ok ? r.json() : null)
				.catch(() => null),
			fetchFriends(fetch),
		]);
		const names = new Set<string>();
		for (const player of parseOnlinePlayers(room)) names.add(player.handle);
		for (const friend of friends) names.add(friend.handle);
		this.chatCandidates = [...names].sort((a, b) => a.localeCompare(b));
	}

	/**
	 * Tables waiting on this player. Read once on arrival, and refreshed when one lands while they
	 * are here — never polled, for the same reason the online list is not: a page you visit, not a
	 * ticker. Saying that one HAS landed is the caller's job (listenForPeople), because it has to be
	 * said from wherever the reader is standing rather than into this block.
	 */
	private async refreshInvitations(): Promise<void> {
		const list = getElement('lobby-invites-list');
		const section = getElement('lobby-invites');
		if (!list || !section) return;

		const pending = parsePendingInvitations(await gameClient.getMyTableInvitations());
		// An empty region would still be a heading and a tab stop for nothing.
		section.hidden = pending.length === 0;

		this.invitesRoster ??= new FriendRoster({
			list,
			empty: null,
			menuLabel: () => i18nBinder.tSync('lobby.invites.menuLabel'),
			rowClass: 'lobby-invite',
			buttonClass: 'lobby-invite__btn',
		});

		const t = (key: string, vars?: Record<string, unknown>) => i18nBinder.tSync(key, vars);
		this.invitesRoster.render(pending.map(invitation => ({
			key: invitation.gameId,
			line: describeInvitation(invitation, id => this.boardNameFor(id), t),
			actionsLabel: t('lobby.invites.actionsFor'),
			actions: actionsForInvitation(invitation).map(action => ({
				key: action,
				label: t(`lobby.invites.${action}`),
				onClick: () => void this.answerInvitation(invitation.gameId, action === 'accept'),
			})),
		})));
	}

	/** A shipped board's name in this player's language, or null when it cannot be named. */
	private boardNameFor(boardId: string | null): string | null {
		if (!boardId) return null;
		const board = this.shippedBoards.find(b => b.id === boardId);
		return board ? pickPackageName(board.name, i18nBinder.getCurrentLanguage()) : null;
	}

	/**
	 * Answer an invitation. Accepting walks the ORDINARY join with the code the server hands back,
	 * rather than growing a second way into a table that would have to be kept in step with it.
	 */
	private async answerInvitation(gameId: string, accept: boolean): Promise<void> {
		const { outcome, inviteCode } = await gameClient.answerTableInvitation(gameId, accept);
		const result = asInviteResult(outcome);
		this.sayInvite(resultText(result, (key, vars) => i18nBinder.tSync(key, vars)));

		if (result === 'joining' && inviteCode) {
			await this.enterTableByCode(inviteCode);
			return;
		}
		await this.refreshInvitations();
	}

	/** Take somebody to a table they have been let into, through the join they already know. */
	private async enterTableByCode(inviteCode: string): Promise<void> {
		try {
			const resolved = await gameClient.resolveJoinCode(inviteCode);
			if (resolved.game) {
				this.currentGame = resolved.game;
				this.showJoinView();
				await this.showJoinStep2(resolved.game);
			}
		} catch (error) {
			console.error('Error entering the table we were invited to:', error);
			this.sayInvite(i18nBinder.tSync('lobby.invites.gone'));
		}
	}

	private sayInvite(text: string): void {
		const status = getElement('lobby-invites-status');
		if (status) status.textContent = text;
	}

	/**
	 * Put somebody's name in the message box and hand the keyboard to it. Chosen from the friends
	 * list, so it goes STRAIGHT to the messages screen: the person asked to write, and landing them
	 * on the home page to find the way in themselves would be an answer with a step missing.
	 */
	private startWritingTo(handle: string): void {
		const input = getElement<HTMLTextAreaElement>('lobby-chat-input');
		if (!input) return;
		this.showMessagesView();
		const prefix = `@${handle} `;
		if (!input.value.startsWith(prefix)) input.value = prefix + input.value;
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
	}

	/** Knock on a friend's table. If they say yes, the accept path takes this player there. */
	private async askToJoinTable(gameId: string, handle: string): Promise<void> {
		const { outcome } = await gameClient.requestToJoinTable(gameId);
		const status = getElement('friends-status');
		if (!status) return;
		status.textContent = i18nBinder.tSync(
			outcome === 'ASKED' ? 'lobby.friends.joinAsked' : 'lobby.friends.joinFailed',
			{ handle });
	}

	/**
	 * Everything about this player, in one place with tabs. The profile tab is the account settings
	 * that used to be a dialog; the notices tab is what the lobby is allowed to say out loud.
	 */
	private async showSettingsView(linkReturn: LinkReturn | null = null): Promise<void> {
		showView('view-settings');
		window.history.pushState({ view: 'view-settings' }, '');

		const tablist = getElement('settings-tabs');
		if (tablist) this.settingsTabs ??= new Tabs({ tablist });
		// Opening the settings always lands on the profile, whatever tab was last looked at. A
		// screen that reopens where you left it is right for a place you live in; this is one you
		// visit to change a thing, and "my account" is what "settings" means to somebody arriving.
		this.settingsTabs?.select('settings-tab-profile', { silent: true });
		this.wireLobbyNotices();

		const profile = getElement('settings-panel-profile');
		if (!profile) return;
		await renderAccountSettings(profile, {
			returnUrl: window.location.pathname + window.location.search,
			linkReturn,
			// Rebuild the bar so a rename or a removed provider shows immediately.
			onChanged: () => this.setupAccountBar(),
			onSignedOut: () => { this.setupAccountBar(); this.showHome(); },
		});
	}

	/**
	 * Whether the lobby says who arrives. Kept in the browser rather than on the account: it is a
	 * preference about THIS device's speech, and somebody using a screen reader here and not there
	 * would otherwise have to choose once for both.
	 */
	private wireLobbyNotices(): void {
		if (this.noticesWired) return;
		this.noticesWired = true;
		for (const choice of ['nobody', 'friends', 'everyone'] as const) {
			const input = getElement<HTMLInputElement>(`settings-arrivals-${choice}`);
			if (!input) continue;
			input.checked = lobbyArrivalsSetting() === choice;
			input.addEventListener('change', () => {
				if (!input.checked) return;
				setLobbyArrivalsSetting(choice);
				const status = getElement('settings-notices-status');
				if (status) {
					status.textContent = i18nBinder.tSync(
						`lobby.settings.arrivalsSaved${choice[0].toUpperCase()}${choice.slice(1)}`);
				}
			});
		}
	}

	/**
	 * Subscribe to the things that arrive unasked: invitations, doors opening, people coming and
	 * going. ONCE — this used to live inside setupAccountBar, which runs again on every change to
	 * the account, so the handlers piled up and each event was answered as many times as the bar
	 * had been rebuilt. The visible symptom was a page that never stopped repainting.
	 */
	private listenForPeople(): void {
		if (this.listeningForPeople) return;
		this.listeningForPeople = true;

		// Something landing while they are here is worth saying once — unlike the room changing
		// around them, an invitation is addressed to them personally.
		//
		// Said through the lobby's OWN live region rather than the status line under the
		// invitations: that line lives on the home page, and home is hidden while the reader is on
		// any other screen — the messages one most of all, now that it is somewhere people sit. A
		// live region inside a hidden view is not a quiet announcement, it is no announcement, and
		// a seat expires while a message does not. The list itself is what says it on screen; the
		// status line stays for the outcome of the reader's own answer.
		gameClient.on('tableInvitation', () => {
			this.announceInLobby(i18nBinder.tSync('lobby.invites.arrived'));
			void this.refreshInvitations();
		});
		gameClient.on('joinRequestAccepted', (data: unknown) => {
			const code = (data as { inviteCode?: unknown } | null)?.inviteCode;
			if (typeof code === 'string' && code.length > 0) void this.enterTableByCode(code);
		});
		gameClient.on('connected', () => void this.refreshInvitations());
		// Somebody arriving or leaving, and the head count that goes with it. Both are corrected in
		// place; whether the ARRIVAL is said out loud is this device's own choice (see
		// lobbyNotices), because it is a preference about speech here.
		gameClient.on('presenceChanged', (data: unknown) => this.onPresenceChanged(data));
		gameClient.on('presenceCount', (data: unknown) => this.onPresenceCount(data));
	}

	/** Somebody arrived or left. Said once, quietly, and only if this device asked to hear it. */
	private onPresenceChanged(data: unknown): void {
		const event = data as { handle?: unknown; isFriend?: unknown; arriving?: unknown } | null;
		if (typeof event?.handle !== 'string' || event.handle.length === 0) return;

		const isFriend = event.isFriend === true;
		if (!shouldAnnounceArrival(lobbyArrivalsSetting(), isFriend)) return;

		this.announceInLobby(arrivalText(
			event.handle, isFriend, event.arriving !== false,
			(key, vars) => i18nBinder.tSync(key, vars)));

		// The room list, if they happen to be looking at it, is simply re-read: it is a page, and
		// a row appearing under somebody's fingers would be worse than a stale one.
		if (getElement('view-online')?.hidden === false) void this.onlineList?.refresh();
	}

	/** The head count changed. Corrected in place; nobody is interrupted to hear a number. */
	private onPresenceCount(data: unknown): void {
		const count = data as { players?: unknown; tables?: unknown } | null;
		const players = Number(count?.players);
		const tables = Number(count?.tables);
		if (!Number.isFinite(players) || !Number.isFinite(tables)) return;
		renderActivity(
			getElement('site-activity'),
			// Only ever a correction: a deployment that publishes nothing has no element to write
			// to, so renderActivity leaves it alone.
			{ activeTables: tables, connectedPlayers: players },
			(key, vars) => i18nBinder.tSync(key, vars));
	}

	private setupHomeNavigation(): void {
		getElement('go-create-btn')?.addEventListener('click', () => this.showCreateView());
		getElement('go-join-btn')?.addEventListener('click', () => this.showJoinView());
		getElement('go-online-btn')?.addEventListener('click', () => void this.showOnlineView());
		getElement('online-back-btn')?.addEventListener('click', () => window.history.back());
		getElement('go-friends-btn')?.addEventListener('click', () => void this.showFriendsView());
		getElement('friends-back-btn')?.addEventListener('click', () => window.history.back());
		getElement('go-messages-btn')?.addEventListener('click', () => this.showMessagesView());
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
		void this.refreshSavedGames();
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
		this.awaitInvite();
		if (this.started) void this.autoValidateInviteCode(invite);
	}

	private renderJoinView(): void {
		this.showJoinStep1();
		showView('view-join');
		focusFirstField('view-join');
	}

	// === Game Actions ===

	private async createGame(): Promise<void> {
		// A board selection starts a POST + package-i18n chain. A fast submit must use the NEW
		// package, never the previous staged one (hidden packages made this race easy to hit).
		await this.waitForPackageStage();
		const hostName = getInputValue('host-name');
		const token = getSelectedRadio('#create-form', 'token') as TokenKey | null;

		if (!hostName) return showError(t('lobby.errors.enterName'));
		// Every board is a staged package now (shipped or uploaded); one must be ready.
		if (!this.uploadedPackage) return showError(t('lobby.errors.selectBoard'));
		const sideRule = familySideRule(this.uploadedPackage.gameType);
		if (!token && !sideRule) return showError(t('lobby.errors.selectToken'));

		// A package that declares its own rules sends the host's chosen values; otherwise the
		// built-in rules panel is read into settings.
		const pkgRules = getElement('package-rules');
		const ruleValues = (this.uploadedPackage.houseRules?.length && pkgRules)
			? readHouseRuleValues(pkgRules) : undefined;
		const side = getSelectedRadio('#side-list', 'side');
		if (sideRule && side && ruleValues) ruleValues[sideRule] = side;

		// The player-count selector is populated from the staged board's min..max range.
		const maxPlayers = Number(getElement<HTMLSelectElement>('max-players')?.value) || this.uploadedPackage.maxPlayers || 8;

		// The host's seat pick (race boards only; the fieldset stays hidden for property).
		const hostSeatId = getSelectedRadio('#seat-list', 'seat') ?? undefined;
		// Classic pairs: only offered (and only submitted) for 4-seat race boards.
		// Left UNDEFINED rather than false when unticked: the field is then omitted from the
		// request entirely, which is what tells the server "this board has no classic pairs".
		const raceTeams = getElement<HTMLInputElement>('race-teams')?.checked
			&& !getElement('teams-group')?.classList.contains('hidden')
			? true
			: undefined;

		// Journey team mode: only when the combo is offered and a count is picked.
		const teamCount = (!getElement('team-count-group')?.classList.contains('hidden')
			&& Number(getElement<HTMLSelectElement>('team-count')?.value)) || undefined;

		// A package whose CONTENT is language-split (a word deck, a question deck) needs the host to
		// name one deck for the whole table; every other package just travels with my own locale.
		const interfaceLanguage = i18nBinder.getCurrentLanguage();
		const contentLanguages = this.uploadedPackage.contentLanguages ?? [];
		const language = contentLanguages.length > 0
			? chooseContentLanguage(
				contentLanguages,
				getElement<HTMLSelectElement>('content-language')?.value || interfaceLanguage,
			)
			: interfaceLanguage;
		if (contentLanguages.length > 0 && !language) {
			return showError(t('lobby.errors.selectContentLanguage'));
		}

		const request: CreateGameRequest = {
			hostName, hostToken: sideRule ? undefined : token ?? undefined, language, maxPlayers,
			// `board` is just the display label; the server uses packageToken.
			board: this.localizePackageName(this.uploadedPackage.name),
			packageToken: this.uploadedPackage.token,
			ruleValues,
			hostSeatId,
			raceTeams,
			teamCount,
			settings: this.readGameSettings()
		};

		// A board may carry a create-time NOTICE (a package-authored warning key, e.g. "play this only
		// with blind people"). The engine doesn't know or interpret the text — it resolves the package's
		// key and asks the host to confirm before the game is created. Shown EVERY time, by design.
		const warningKey = this.uploadedPackage.warning;
		if (warningKey) {
			// Accepting the notice creates the game, and the confirmation closes before that
			// request goes out — so a repeat activation on the restored Create button would
			// accept twice and create the table TWICE. One acceptance at a time.
			const key = 'createGame';
			if (this.savedGameCommands.busy(key)) return;
			dialogManager.showConfirm({
				title: t('lobby.boardNotice.title', 'Notice'),
				titleI18nKey: 'lobby.boardNotice.title',
				message: t(warningKey),
				confirmI18nKey: 'lobby.boardNotice.confirm',
				cancelI18nKey: 'common.cancel',
				focusConfirm: true,
				onConfirm: () => this.savedGameCommands.run(key, () => this.submitCreateGame(request)),
			});
			return;
		}

		await this.submitCreateGame(request);
	}

	/** Sends the create-game request. Shared by the direct path and the post-notice confirmation. */
	private async submitCreateGame(request: CreateGameRequest): Promise<void> {
		try {
			showLoading(true);
			await gameClient.createGame(request);
		} catch (error) {
			console.error('Error creating game:', error);
			showError(t('lobby.errors.createGame'));
		} finally {
			showLoading(false);
		}
	}

	/** Reads the optional "Game rules" panel into a GameSettings payload (via the shared rule table). */
	private readGameSettings(): GameSettings {
		return readRuleSettings(
			id => getElement<HTMLInputElement>(id)?.value,
			id => getElement<HTMLInputElement>(id)?.checked ?? false);
	}

	private async joinGame(): Promise<void> {
		const playerName = getInputValue('player-name-step2');
		const token = getSelectedRadio('#join-token-list', 'token') as TokenKey | null;

		if (!this.currentGame) return showError(t('lobby.errors.enterCode'));
		if (!playerName) return showError(t('lobby.errors.enterName'));
		// Where the table gives each seat its side there is nothing to choose.
		const givenToken = this.currentGame.openSeatToken;
		if (!token && !givenToken) return showError(t('lobby.errors.selectToken'));

		const request = {
			gameId: this.currentGame.gameId,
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
				this.currentGame = resolved.game;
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
				if (saved) await this.attemptReconnect(saved);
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

	// === Session & Reconnection ===

	/** An invitation link says where it goes, so it goes there before the server has answered. */
	private arriveByInvite(): void {
		// The home page stands behind it, for the button that goes back.
		if (lobbyViewFromState(window.history.state) !== 'view-join') {
			const link = window.location.href;
			clearUrlParams();
			window.history.pushState({ lobbyView: 'view-join' }, '', link);
		}
		this.awaitInvite();
	}

	private awaitInvite(): void {
		this.showJoinStep('join-opening');
		showView('view-join');
		this.announceInLobby(t('lobby.openingInvite'));
	}

	/** False once the player has gone elsewhere, where the answer must not follow them. */
	private isAwaitingInvite(): boolean {
		return getElement('view-join')?.hidden === false
			&& getElement('join-opening')?.classList.contains('hidden') === false;
	}

	private checkExistingSession(): void {
		const inviteCode = getUrlParam('code');
		const gameIdFromUrl = getUrlParam('gameId');

		if (inviteCode && this.isAwaitingInvite()) {
			void this.autoValidateInviteCode(inviteCode);
			return;
		}

		// Deep link to a specific game we already belong to: jump straight back into it.
		if (gameIdFromUrl) {
			const saved = GameSessionStore.getGame(gameIdFromUrl);
			if (saved) {
				void this.attemptReconnect(saved);
				return;
			}
		}

		// Otherwise nothing to show: the page is served on the home view. By now the player has been
		// able to use it for seconds, so choosing a view here would move the focus under them, or
		// undo whichever one they have opened.
		void this.refreshSavedGames();
	}

	/**
	 * Load live info for every locally-saved game, prune the ones the server no longer
	 * knows about, and render the "your games" list. When the list is empty an
	 * empty-state hint is shown instead, so the home view always has content.
	 */
	private async refreshSavedGames(): Promise<void> {
		const list = getElement('your-games-list');
		if (!list) return;

		// Rows drawn while there is nobody to ask would be drawn again under the player's hands.
		if (!this.started) return;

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
				this.announceInLobby(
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
			list.appendChild(this.renderSavedGameItem(this.seatFromAccountTable(info), info));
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

		const infoWrap = document.createElement('div');
		infoWrap.className = 'saved-game-info';
		// The pieces are joined with a non-breaking space so screen readers do not run the
		// texts together (a flex `gap` is purely visual and is not spoken).
		infoWrap.innerHTML =
			`<span class="saved-game-icon">${game.token ? tokenIconHtml(tokenKey) : ''}</span>` +
			`<span class="saved-game-name">${boardName || game.gameId}</span>` +
			`<span class="saved-game-status">&nbsp;${statusText}</span>` +
			(connectedText ? `<span class="saved-game-connected">&nbsp;${connectedText}</span>` : '') +
			(createdText ? `<span class="saved-game-created">&nbsp;${createdText}</span>` : '');
		li.appendChild(infoWrap);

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
			this.announceInLobby(translateServerError(code));
			void this.refreshSavedGames();
		}
	}

	/**
	 * A row for a table the account holds but this browser has never stored. It carries no
	 * credentials — deliberately: an EMPTY secret is what tells `resumeSavedGame` there is nothing
	 * to resume and the seat has to be claimed first. Everything shown comes from the seat the
	 * server pointed at.
	 */
	private seatFromAccountTable(info: SavedGameInfo): SavedGame {
		const seat = info.players.find(p => p.id === info.yourPlayerId);
		return {
			gameId: info.gameId,
			playerId: info.yourPlayerId ?? '',
			playerSecretId: '',
			playerName: seat?.name ?? '',
			token: seat?.token ?? '',
			board: info.board,
			isHost: seat?.isHost ?? false,
			updatedAt: Date.parse(info.createdAt) || Date.now(),
		};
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
	private handleGameDeleted(data: { gameId: string }): void {
		GameSessionStore.removeGame(data.gameId);
		void this.refreshSavedGames();
	}

	private async autoValidateInviteCode(code: string): Promise<void> {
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
			if (elsewhere) this.announceInLobby(t('lobby.gameFound'));
			if (resolved.kind === 'seat') {
				this.showRejoinConfirm(code.toUpperCase(), resolved, !elsewhere);
			} else if (resolved.game) {
				this.currentGame = resolved.game;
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

	private async attemptReconnect(session: SavedGame): Promise<void> {
		try {
			showLoading(true);
			let gameState = await gameClient.getGameState(session.gameId);
			// snake_case, as the wire actually carries it. This read 'WaitingForPlayers' for a
			// long time, which is a comparison that was simply never true: resuming a table that
			// had not started skipped the lobby reconnect and fell through to the generic path.
			if (gameState?.status === 'waiting_for_players') {
				gameState = await gameClient.reconnectLobby(
					session.gameId,
					session.playerId,
					session.playerSecretId,
				);
			}
			if (gameState) {
				this.currentGame = gameState as any;
				// A table is resumed through its own page, whether or not a match is running there:
				// it shows the board when there is one and the table when there is not.
				this.enterTable(gameState as any);
			} else {
				GameSessionStore.removeGame(session.gameId);
				clearUrlParams();
			}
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

	// === View Updates ===

	private showJoinStep1(): void {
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

	private async showJoinStep2(gameInfo: GameInfo, takeFocus = true): Promise<void> {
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

	/**
	 * Take the player to their TABLE — the game page, where the group waits together with the
	 * chat, the voice room, the roster, the shared deck and, on a team board, the arrangement
	 * (docs/tables.md). The lobby keeps what is genuinely lobby: your tables, and the forms for
	 * creating one or asking to sit at somebody else's.
	 */
	private enterTable(game: GameInfo): void {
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

	// === Rendering ===

	/**
	 * Fill the game picker. The combobox sorts and filters; this only decides what is IN it and
	 * what each game is called in the reader's language.
	 */
	private renderBoardSelector(): void {
		const picker = this.ensureBoardPicker();
		if (!picker) return;
		const lang = i18nBinder.getCurrentLanguage();
		picker.setItems(this.shippedBoards.map(board => ({
			id: board.id,
			label: pickPackageName(board.name, lang),
		})));
	}

	/** Built once, when the create view first needs it. */
	private ensureBoardPicker(): ComboBox | null {
		if (this.boardPicker) return this.boardPicker;
		const input = getElement<HTMLInputElement>('board-selector');
		const listbox = getElement('board-listbox');
		if (!input || !listbox) return null;

		this.boardPicker = new ComboBox({
			input,
			listbox,
			visualStatus: getElement('board-results'),
			liveStatus: getElement('board-results-live'),
			locale: i18nBinder.getCurrentLanguage(),
			describeResults: count => (count === 0
				? t('lobby.boardResultsNone', 'No results')
				: i18nBinder.tSync('lobby.boardResults', { count })),
			// Picking a shipped board stages it (replacing any custom upload) through the same
			// path the uploader uses.
			onSelect: item => {
				if (item) void this.trackPackageStage(this.selectShippedBoard(item.id));
			},
		});
		return this.boardPicker;
	}

	/** The chosen game, or undefined while nothing has been chosen yet. */
	private selectedBoardId(): string | undefined {
		return this.boardPicker?.value ?? undefined;
	}

	/**
	 * Choose a game in the picker and wait for the package it stages. Going through the picker
	 * rather than staging directly is what keeps the field, the list's selected mark and the
	 * staged package from ever disagreeing.
	 */
	private stageSelectedBoard(id: string): Promise<void> {
		this.boardPicker?.setValue(id);
		return this.pendingPackageStage;
	}

	private renderAllTokenSelectors(): void {
		const createContainer = document.querySelector('.token-list:not(#join-token-list)') as HTMLElement;
		if (createContainer) {
			renderTokenSelector(createContainer, t);
		}
	}

}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => new UnifiedLobbyUI());

export { UnifiedLobbyUI };