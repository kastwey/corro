// app.ts — frontend (server mode only)

import { createAnnouncer } from './announcer.js';
import type { AnnounceFn } from './announcer.js';
import {
	announceHistoryPrev,
	announceHistoryNext,
	announceHistoryFirst,
	announceHistoryLast,
	announcementHistory, recordAnnouncementHistory,
} from './announcer.js';
import { attachKeyHandlers } from './keys.js';
import { boardShortcutOptions, keyOfCommand, withCommandKeys } from './boardShortcuts.js';
import { attachCommandPrefix, type CommandPrefixCue } from './commandPrefix.js';
import { buildGroupKeyMap, buildGroupSquareIndex } from './groupKeys.js';
import { Board } from './board.js';
import { TokenAnimator } from './tokenAnimator.js';
import { createTurnCommands } from './turnCommands.js';
import { holdingTeleports } from './holdingMovement.js';
import { isTokenMotionDisabled } from './motion.js';
import { AnnouncementGate } from './announcementGate.js';
import { GameCommands, bankBuildingInventory, nextOwnedSquare, nextUnownedSquare } from './gameCommands.js';
import { i18nBinder, tSync, localizeColor, money } from './i18nBinder.js';
import { soundManager } from './sound.js';
import { soundEvents } from './soundEvents.js';
import { createBoardAudio, type BoardAudio } from './boardAudio.js';
import { boardToast } from './boardToast.js';
import { visualNarrative } from './visualNarrative.js';
import { dialogManager } from './dialogManager.js';
import { describeCommand, describeShortcuts, showHelpDialog, type ShortcutOptions } from './helpDialog.js';
import { createKeyboardHelp, describeCommonKeys } from './keyboardHelp.js';
import { showGameRulesDialog } from './gameRulesDialog.js';
import { buildPropertyRulesLines } from './rulesSummaries.js';
import { loadBoardHelp, showBoardHelpDialog } from './boardHelp.js';
import { showEndScreen } from './endScreen.js';
import { RoundBreakScreen } from './roundBreak.js';
import { tableView } from './tableView.js';
import { createTableExit } from './tableExit.js';
import { createTableRoom } from './tableRoom.js';
import { createBoardModals } from './boardModals.js';
import { createPropertyDialogs } from './propertyDialogs.js';
import { turnIndicator } from './turnIndicator.js';
import { cardReveal } from './cardReveal.js';
import { squareGroupLabel } from './localizeSquare.js';
import { propertySquareLabel } from './propertySquareLabel.js';
import { boardPageTitle } from './boardTitle.js';
import { initializeSiteBranding } from './siteBranding.js';
import { updateGameSurfaceHeading, updateGameSurfaceIntro } from './gameSurfaceIntro.js';
import { easeStaticSurfaces, prefersTouchInteraction, speechYieldsToFocus } from './browserCapabilities.js';
import { setPackageTokens } from './tokenIcons.js';
import { setBoardVocabulary } from './boardVocabulary.js';
import { cardFlight } from './cardFlight.js';
import { setCardArtPackageToken } from './cardArt.js';
import { auctionDialog } from './auctionDialog.js';
import { tradeDialog } from './tradeDialog.js';
import { diceControl } from './diceControl.js';
import { playerPanel } from './playerPanel.js';
import { connectionPanel } from './connectionPanel.js';
import { watchConnection } from './boardConnection.js';
import { registerBoardPanels } from './boardPanels.js';
import { initHeaderToolbar } from './headerToolbar.js';
import { HELP_ICON } from './menuButton.js';
import { settingsMenu } from './settingsMenu.js';
import { fetchSession } from './account.js';
import { gameAccessibilityItem } from './accessibilityDialog.js';
import { accessibility } from './accessibilitySettings.js';
import { initSoundUnlock } from './soundUnlockButton.js';
import { auctionInState } from './modalReconcile.js';
import type { GameState, CardDrawnNotification } from './models.js';
import type { AnnouncementEvent } from './gameClient.js';
import { gameManager } from './gameManager.js';
import { gameClient } from './gameClient.js';
import { chatPanel } from './chatPanel.js';
import { voicePanel } from './voicePanel.js';
import { loadLiveKitClient } from './liveKitLoader.js';
import { GameSessionStore } from './sessionUtils.js';
import { actionBar } from './actions/actionBar.js';
import { computeAvailableActions, deriveActionContext, shakeTurnAction } from './actions/availableActions.js';
import type { ActionContext, ActionDescriptor, ActionId } from './actions/availableActions.js';
import { panelNavigator } from './panelNavigator.js';
import { managePropertiesDialog } from './managePropertiesDialog.js';
import { squareMenuActions } from './squareMenu.js';
import type { SquareMenuAction } from './squareMenu.js';
import { popupMenu } from './popupMenu.js';
import type { PopupMenuItem } from './popupMenu.js';
import { BoardActionMenus, lastAnnouncementsItem, openDialogItems } from './boardActionMenus.js';
import { ShakeRoll } from './shakeRoll.js';
import { motionUnavailable, refreshShakeSetting, shakeSettingItems } from './shakeSetting.js';
import { FocusTrap } from './focusTrap.js';
import { copyToClipboard } from './lobby/ui.js';
import type { RaceBoard } from './raceBoard.js';
import { familyFor, type ChessFamilyView, type FamilyDeps, type FamilyView, type RaceFamilyView, type TriviaFamilyView } from './gameFamilies.js';
import { familyHasTrades, isRollOnlyFamily, isSimultaneousFamily, isToolbarlessFamily } from './familyTraits.js';
import type { BoardNavigator } from './keys.js';

const GRID_SIZE = 11;

// Helper for game translations (prefix 'game.')
const t = (key: string, vars?: Record<string, any>): string => tSync(`game.${key}`, vars);

// Helper to create AnnouncementEvent
const createAnnouncement = (key: string, vars: Record<string, any> = {}): AnnouncementEvent =>
	({ key, vars });

/** Human label (including the price/value) for a board-square contextual action. */
const squareActionLabel = (a: SquareMenuAction): string => {
	switch (a.id) {
		case 'build': return a.big
			? t('square_menu_build_hotel', { price: a.amount })
			: t('square_menu_build_house', { price: a.amount });
		case 'sellHotel': return t('square_menu_sell_hotel', { value: a.amount });
		case 'sellHouse': return t('square_menu_sell_house', { value: a.amount });
		case 'mortgage': return t('square_menu_mortgage', { value: a.amount });
		case 'unmortgage': return t('square_menu_unmortgage', { value: a.amount });
		case 'buy': return t('square_menu_buy', { price: a.amount });
	}
};

let gameBoard: Board;
let globalAnnounce: AnnounceFn;

// Paces the reveal of an action's landing consequences (rent, tax, cards…) to the visible
// token hop: assigned once the announcer + sound + toast funnel exists (see below).
let announcementGate: AnnouncementGate | undefined;

// The page's sound: it plays the "move token" earcon as a travelling token lands on each square.
// Created in initBoard; until then a hop is silent.
let boardAudio: BoardAudio | undefined;

// Walks tokens square by square toward their authoritative position so long moves and
// card teleports are visible rather than a jump.
const tokenAnimator = new TokenAnimator({
	boardSize: () => gameManager.getSquares().length,
	render: () => renderPlayers(),
	// ~350 ms per square: slow enough to read as a deliberate, human-paced move rather than
	// an instant jump (feedback: "nobody would move it that fast").
	stepDelayMs: 350,
	// Hold the first hop back ~1.1 s so it starts after the dice-roll earcon has finished;
	// otherwise the first tap overlaps the dice sound and is hard to hear.
	firstStepDelayMs: 1100,
	// Each visible hop plays the "move token" earcon, so the token sounds like it is being
	// walked square by square rather than teleporting silently.
	onStep: () => boardAudio?.playTokenHop(),
	// When the hop finishes, release any consequence announcements held back during it, then
	// advance the turn sequencer so the next segment of a compound card move plays only
	// after this landing's consequences were spoken.
	onIdle: () => {
	announcementGate?.settle();
	gameManager.notifyAnimationSettled();
	},
	// Honour the player's (or OS's) reduced-motion preference: when motion is off, every move
	// snaps to its square and the gated consequences are released immediately (no hop to wait
	// for), so the action bar and money update at once instead of pacing to an animation.
	motionDisabled: () => isTokenMotionDisabled(),
});

// Tracks who was in holding on the previous state, so we can spot the exact moment a player is
// sent there and (unless the board opted into walking) place the token in holding with no slide.
const wasHeld = new Map<string, boolean>();

// Family boards + animators from the gameFamilies registry, built lazily when their state
// first arrives (board.html is shared) and memoized. Module-scoped so the board container's
// focus listener (below, outside initBoard) can ask the active family first.
const familyViews = new Map<string, FamilyView>();
/** The already-built view of the current game's family (never creates one). */
const currentFamilyView = (): FamilyView | null => {
	const gameType = gameManager.getCurrentGameState()?.gameType;
	return gameType ? familyViews.get(gameType) ?? null : null;
};
/** True while any family's piece animation is walking the board. */
const familyAnimating = (): boolean => [...familyViews.values()].some(v => v.isAnimating());
/**
* True while THIS client is still telling the current action: a token or family piece is
* walking the board. The turn sequencer holds a compound move's later segments exactly
* while this is true (it only waits on animation), so "no animation" means the story has
* fully caught up with the authoritative state. Turn-flow actions (roll, buy, end turn,
* holding exits) wait for this to clear — both in the action bar (movementSettling) and at
* their direct entry points (the settle guard on shortcuts and the dice button).
*/
const presentationSettling = (): boolean => tokenAnimator.isAnimating || familyAnimating();

const board = document.getElementById('board') as HTMLElement;
if (!board) throw new Error('#board not found in DOM');
const gameSurfaceIntro = document.getElementById('game-surface-intro') as HTMLElement;
if (!gameSurfaceIntro) throw new Error('#game-surface-intro not found in DOM');

board.style.display = 'grid';
board.style.gridTemplateColumns = `repeat(${GRID_SIZE}, var(--square-size))`;
board.style.gridAutoRows = 'var(--square-size)';

let resultPending = false;
/** Give the focus back while something else is about to be said: nothing is said about the square. */
function quietly(giveBack: () => void): void {
	resultPending = true;
	try { giveBack(); } finally { resultPending = false; }
}

/** Back to the board after a choice. On a touch screen a finger already on a square stays there. */
function returnToBoard(): void {
	if (prefersTouchInteraction(document) && board !== document.activeElement && board.contains(document.activeElement)) return;
	quietly(() => board.focus());
}

async function voiceIsAvailable(): Promise<boolean> {
	try {
		const response = await fetch('/api/config/voice');
		const config = response.ok ? await response.json() as { available?: boolean } : null;
		return !!config?.available && await loadLiveKitClient();
	} catch {
		return false;
	}
}

/** The engine's keymap, or null when it cannot be had: the built-in bindings stay. */
async function loadKeymap(): Promise<Record<string, any> | null> {
	try {
		const response = await fetch('/api/config/keymap');
		return response.ok ? await response.json() : null;
	} catch {
		return null;
	}
}

async function initBoard() {
	// Asked for now and read where they are needed, so that no one waits for another's round trip.
	const keymapLoading = loadKeymap();
	const gameActionsHeading = document.getElementById('game-actions-heading')!;
	const gameSurfaceHeading = document.getElementById('game-surface-heading')!;
	const touch = prefersTouchInteraction(document);
	easeStaticSurfaces(document);

	// Initialize DialogManager
	dialogManager.init();

	// Initialize CardReveal overlay
	cardReveal.init();

	// Initialize the accessible auction modal
	auctionDialog.init();

	// Initialize TurnIndicator
	turnIndicator.init(gameActionsHeading);

	// i18n must be ready BEFORE any dialog/announcement below, otherwise the
	// session-validation dialogs render raw translation keys (e.g. a screen reader
	// reads "session.invalidTitle" instead of the translated text).
	// Respect the language the player picked in the lobby (persisted in a cookie and
	// detected by init()); then apply it to the static board markup. Mirrors the lobby's
	// own init — do NOT force a language here, or the lobby choice is silently overridden.
	await i18nBinder.init();
	if (touch) gameSurfaceIntro.setAttribute('data-i18n', 'game.surface_intro.loading_touch');
	await i18nBinder.applyI18n();

	// The deployment owns the shell identity around every game; Corro attribution remains in the
	// footer. Load it after locale detection so localized host copy starts in the right language.
	const siteBranding = await initializeSiteBranding(
		document, fetch, () => i18nBinder.getCurrentLanguage());

	// Get gameId from URL
	const urlParams = new URLSearchParams(window.location.search);
	const gameId = urlParams.get('gameId');

	if (!gameId) {
	console.error('gameId not found in URL');
	globalAnnounce?.(createAnnouncement('game.game_id_not_found', {}));
	return;
	}

	// Verify player session for this specific game.
	const playerSession = GameSessionStore.getGame(gameId);
	if (!playerSession) {
	console.error('No valid player session');
	dialogManager.init();
	dialogManager.showInfo({
		title: 'Session Error',
		titleI18nKey: 'session.invalidTitle',
		message: 'No valid session found.',
		messageI18nKey: 'session.noSession',
		onClose: () => { window.location.href = '/'; }
	});
	return;
	}

	// The two standing forms of a line said at once, after what the player has just done: a text
	// that is already translated, and a key of the game.
	const say = (text: string) => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true });
	const announceNow = (key: string) => globalAnnounce(createAnnouncement(key, {}), { instant: true, afterInteraction: true });

	// === The parts of the page ===
	// Each owns its own state and is handed what it needs from the rest. Building one does nothing
	// yet: what a part mounts or listens to starts where it is called below, in the order the
	// page always had.
	const tableExit = createTableExit({ say });

	const tableRoom = createTableRoom({
		gameId,
		session: playerSession,
		touch,
		announce: (event, options) => globalAnnounce(event, options),
		tableExit,
		packageClaimed: () => packageI18nLoaded,
		claimPackage: () => { packageI18nLoaded = true; },
		loadPackageAssets: packageToken => loadPackageAssets(packageToken),
		setTableGame: gameType => { tableGame = gameType; },
		setFocusGameOnNextState: focus => { focusGameOnNextState = focus; },
		gate: () => announcementGate,
		closeMatchDialogs: () => modals.reconcileModals(null),
	});

	const { openManageProperties, openTradeBuilder, openPlayerDetail, openPropertyInfo, openBuyConfirm } = createPropertyDialogs({
		board,
		isMyTurn,
		restoreActionFocus,
		say,
		announce: announceNow,
	});

	const modals = createBoardModals({
		say,
		announceQueued: (key, vars) => globalAnnounce(createAnnouncement(key, vars)),
		quietly,
		returnToBoard,
		gate: () => announcementGate,
		packageWords: () => packageWords,
		ensureRaceBoard: () => ensureRaceBoard(),
		builtRaceBoard: () => (familyViews.get('race') as RaceFamilyView | undefined)?.raceBoard,
		builtTriviaBoard: () => (familyViews.get('trivia') as TriviaFamilyView | undefined)?.triviaBoard,
	});

	// === Visual controls: dice, the header bar, players panel ===
	// Load the persisted sound preference up front, before anything shows it.
	soundEvents.init();
	const audio = createBoardAudio({
		touch,
		announce: announceNow,
	});
	boardAudio = audio;
	const { toggleSound } = audio;
	const {
		guardSettled, rollDiceSettled, endTurnSettled, buyPropertySettled, payReleaseCostSettled, useReleasePassSettled,
		advancing: turnAdvancing,
	} = createTurnCommands({
		presentationSettling,
		openBuyConfirm,
		announce: announceNow,
	});

	/** The game of this table, before its match starts too. */
	let tableGame: string | undefined;
	const appControls = document.getElementById('app-controls');
	const talkButtons = document.getElementById('app-toolbar-talk');
	if (appControls && talkButtons) {
	diceControl.init(appControls); // the visible dice; ROLLING lives in the action bar
	void accessibility.sync(fetch, fetchSession(fetch));
	chatPanel.init(talkButtons, {
		t: (key, vars) => tSync(key, vars),
		getPlayers: () => gameManager.getAllPlayers(),
		getMyPlayerId: () => gameManager.getMyPlayerId(),
		send: text => gameClient.sendChatMessage(gameId, playerSession.playerId, playerSession.playerSecretId, text),
		focusBoard: () => board.focus(),
		beforeOpen: () => { if (voicePanel.isOpen()) voicePanel.closePanel(); },
		announce: text => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
		recordHistory: recordAnnouncementHistory,
	});
	}
	const panelMount = document.getElementById('players-panel-mount');
	if (panelMount) {
	playerPanel.init(panelMount, {
		getPlayers: () => gameManager.getAllPlayers(),
		getSquares: () => gameManager.getSquares(),
		getCurrentTurnId: () => gameManager.getCurrentGameState()?.currentTurn ?? null,
		getMyId: () => gameManager.getMyPlayerId(),
		getTotalDebt: (pid) => gameManager.getTotalDebt(pid),
	// Non-property families replace the money line with the player's board identity:
	// the race squadron (from the seat's package i18n key) or the track piece name.
	getBoardIdentity: (playerId) => {
		const gs = gameManager.getCurrentGameState();
		const family = gs && familyFor(gs.gameType);
		return gs && family ? family.boardIdentity(gs, playerId, id => gameManager.getPlayer(id)) : null;
	},
		isMyTurn,
		// A family may hide the row's action (a race player has several pieces: no single
		// square to jump to — N / M cycle the pieces). Property and track keep it.
		showGoToPlayer: () => familyFor(gameManager.getCurrentGameState()?.gameType)?.showGoToPlayer ?? true,
		// Trading is the property family's economy: everyone else hides the action.
		showTrade: () => familyHasTrades(gameManager.getCurrentGameState()?.gameType),
		onShowInfo: (pid) => openPlayerDetail(pid),
		onProposeTrade: (pid) => openTradeBuilder(pid),
		onGoToPlayer: (pid) => {
		const gs = gameManager.getCurrentGameState();
		if (ensureFamilyView(gs?.gameType)?.goToPlayer(pid)) return;
		const player = gameManager.getPlayer(pid);
		if (player && touch) gameBoard.focusSquare(player.position);
		else if (player) { gameBoard.setActiveIndex(player.position, true); board.focus(); }
		},
	});
	}

	const connectionMount = document.getElementById('connection-panel-mount');
	if (connectionMount) {
	connectionPanel.init(connectionMount, {
		onLeaveGame: confirmLeaveGame,
		// Two sizes of goodbye: forfeiting THIS match leaves you at the table for the next one,
		// while leaving the table gives the seat up for good.
		onLeaveTable: () => tableExit.confirmLeaveTable(gameId),
		// Disconnecting drops the connection AND returns to the lobby, rather than leaving the
		// player staring at a frozen board with no way out (live-play report).
		onDisconnect: () => { void gameManager.disconnect().then(() => { window.location.href = '/'; }); },
		// The re-entry code is the player's only recovery key: copying it announces the
		// outcome so a screen-reader user knows it is safe in the clipboard.
		onCopyRejoinCode: (code) => {
		void copyToClipboard(code).then(ok => {
			announce(createAnnouncement(ok ? 'game.rejoin_code_copied' : 'game.rejoin_code_copy_failed', {}), { instant: true, afterInteraction: true });
		});
		},
	});
	}

	// announcer - define early for initialization messages
	const announce = createAnnouncer();
	globalAnnounce = announce;
	auctionDialog.setUnavailableAnnouncer(text =>
		announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }));

	// Voice is an optional deployment capability. The public probe contains one boolean only;
	// the authenticated token call returns the relay URL just in time for an explicit join.
	const voicePanelMount = document.getElementById('voice-panel-mount');
	if (talkButtons && voicePanelMount) {
		voicePanel.init(talkButtons, voicePanelMount, {
			t: (key, vars) => tSync(key, vars),
			gameId,
			getMyPlayerId: () => playerSession.playerId,
			isHost: () => tableRoom.amHost(),
			requestToken: () => gameClient.requestVoiceToken(),
			setEnabled: enabled => gameClient.setVoiceChatEnabled(enabled),
			muteParticipant: playerId => gameClient.muteVoiceParticipant(playerId),
			announce: (key, vars = {}, instant = false) =>
				announce(createAnnouncement(key, vars), { instant, afterInteraction: instant }),
			onPresenceChanged: participants => playerPanel.setVoiceParticipants(participants),
			beforeOpen: () => { if (chatPanel.isOpen()) chatPanel.closePanel(); },
		});
		// Never waited for: the voice library is larger than the rest of the page, and the game does
		// not need it to start.
		void voiceIsAvailable().then(available => voicePanel.setDeploymentAvailable(available));
	}

	tableRoom.init();

	announce(createAnnouncement('game.loading_board', {}));

	// board
	// Board navigation follows PRESENTATION positions while a token is hopping. Reading the
	// authoritative destination here would let M reveal where the token will land mid-animation.
	gameBoard = new Board(board, GRID_SIZE,
	() => tokenAnimator.visiblePlayers(gameManager.getAllPlayers()),
	() => gameManager.getSquares(), gameManager);

	// Narrate cursor movement through the page announcer. Navigation is user-initiated,
	// so it speaks instantly (assertive), interrupting any in-progress utterance.
	gameBoard.setAnnouncer((text: string, instant = true) => announce(createAnnouncement('_raw', { text }), { instant }));

	// ── Active-board facade ─────────────────────────────────────────────────────
	// The keyboard layer drives ONE navigation surface; which board answers depends on the
	// game family (the property perimeter, or the race circuit/zones). The facade delegates
	// to whichever is active, so keys.ts stays family-agnostic.
	const playModeCue = (kind: CommandPrefixCue) => soundEvents.playModeCue(kind === 'armed');
	const familyDeps: FamilyDeps = {
	boardElement: board,
	getGameState: () => gameManager.getCurrentGameState(),
	getMyPlayerId: () => gameManager.getMyPlayerId(),
	announce: (text: string) => announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
	announceLater: (text: string) => announce(createAnnouncement('_raw', { text })),
	tSync: (key, vars) => i18nBinder.tSync(key, vars),
	onStep: () => audio.playTokenHop(),
	onModeCue: playModeCue,
	onIdle: () => {
		// Release pending announcements once animation finishes
		announcementGate?.settle();
		gameManager.notifyAnimationSettled();
	},
	motionDisabled: () => isTokenMotionDisabled(),
	openSquareMenu: (cell, opener) => openFamilySquareMenu(cell, opener),
	openChessSquareMenu: (cell, opener) => openChessSquareMenu(cell, opener),
	onChessCursorMoved: () => boardMenus.refresh(gameActionsButton),
	openGameActions: opener => openGameActions(opener),
	};
	function ensureFamilyView(gameType: string | undefined): FamilyView | null {
	const family = familyFor(gameType);
	if (!family) return null; // property: the default surfaces handle it
	let view = familyViews.get(family.gameType);
	if (!view) {
		view = family.createView(familyDeps);
		familyViews.set(family.gameType, view);
	}
	return view;
	}
	const activeBoard = (): BoardNavigator => currentFamilyView()?.board ?? gameBoard;
	const boardNav: BoardNavigator = {
	moveLeft: () => activeBoard().moveLeft(),
	moveRight: () => activeBoard().moveRight(),
	moveUp: () => activeBoard().moveUp(),
	moveDown: () => activeBoard().moveDown(),
	goToMe: (forward?: boolean) => activeBoard().goToMe(forward),
	// Race only (N / Shift+N cycle every piece on the board); the property board doesn't
	// implement them and the executor's optional call falls back to false there.
	goToNextPiece: () => activeBoard().goToNextPiece?.() ?? false,
	goToPrevPiece: () => activeBoard().goToPrevPiece?.() ?? false,
	goToStart: () => activeBoard().goToStart(),
	goToMyStart: (forward?: boolean) => activeBoard().goToMyStart(forward),
	goToBarrier: (forward?: boolean) => activeBoard().goToBarrier?.(forward) ?? false,
	getActiveIndex: () => activeBoard().getActiveIndex(),
	setActiveIndex: (i, trigger, announceMove) => activeBoard().setActiveIndex(i, trigger, announceMove),
	};

	/** The race board, for the move-options UI (highlights, click-to-select, focus→ring). */
	function ensureRaceBoard(): RaceBoard {
	return (ensureFamilyView('race') as RaceFamilyView).raceBoard;
	}

	// aria-labels builder — now uses gameManager for players
	const labelBuilder = (i: number) => propertySquareLabel(i, {
		square: index => gameBoard.getSquare(index),
		squares: () => gameManager.getSquares(),
		players: () => gameManager.getAllPlayers(),
		visiblePlayers: () => tokenAnimator.visiblePlayers(gameManager.getAllPlayers()),
		myId: () => gameManager.getMyPlayerId(),
		freeParkingPot: () => gameManager.getFreeParkingPot(),
		t,
		tSync,
		money,
		localizeColor,
		formatNumber: value => i18nBinder.formatNumber(value),
	});

	// We don't render immediately - we wait for server data
	// Initial render happens in the gameStateUpdated handler

	audio.attach();

	gameBoard.onSquareSelected((_squareIndex, square) => audio.playSquareCue(square, GRID_SIZE));

	// Clicking / tapping a square (or activating it with a touch screen reader) opens its
	// contextual menu (info plus build/sell/mortgage/buy when applicable).
	gameBoard.onSquareActivated((index, _square, opener, contextual) => openSquareMenu(index, opener, contextual));

	// Every authoritative announcement fans out here exactly once: earcon, persistent
	// visual narrative and spoken live region. BoardToast is reserved for explicit errors.
	const announceWithSound: AnnounceFn = (event, options) => {
	soundEvents.playForAnnouncement(event.key, event.vars);
	visualNarrative.playForAnnouncement(event);
	globalAnnounce(event, options);
	};
	// Hold an action's landing consequences (sound + toast + voice) until its token finishes
	// hopping, so the turn reads "dice → hop → what happened" instead of all at once. Server
	// `resolve`-phase lines are buffered while the actor's token animates; `move` lines (the
	// dice roll), errors and client UI announcements pass straight through.
	announcementGate = new AnnouncementGate({
	deliver: announceWithSound,
	isAnimating: () => tokenAnimator.isAnimating || familyAnimating(),
	});
	visualNarrative.init({
	getGameState: () => gameManager.getCurrentGameState(),
	getMyPlayerId: () => gameManager.getMyPlayerId(),
	});
	gameManager.initialize(
	announcementGate.announce,
	// Command responses (DICE_ROLLED) arrive before their announcements+state segment
	// plays, so the handler can prime the gate for the roll's landing consequences.
	() => announcementGate!.armForMove(),
	);
	// Let the turn sequencer pace a compound move's segments to the token hop (a single
	// segment still applies immediately when nothing is animating).
	gameManager.setAnimationProbe(() => tokenAnimator.isAnimating || familyAnimating());

	// Flag to know if we've already rendered with server data
	let hasRenderedWithServerData = false;

	// === Action bar context bookkeeping ===
	// The action bar reflects the turn-flow actions that have no other on-screen
	// control. Every flag below — including whether an auction/trade modal is open on
	// MY screen — is derived from the server-authoritative game state, so the bar (and
	// the modals, see reconcileModals) are correct after a reconnect, when the server
	// resends the full state but never replays the one-time "auction/trade started" events.

	function buildActionContext(): ActionContext {
	const myId = gameManager.getMyPlayerId();
	// The flag derivation lives in a pure, tested helper; here we just gather the raw pieces.
	// movementSettling withholds the turn-flow actions while this client is still telling
	// the current move (any walking token/piece) — same probe as the settle guard on the
	// shortcuts, so the bar and the keys agree.
	return deriveActionContext(
		gameManager.getCurrentGameState(),
		myId,
		gameManager.getMyPlayer(),
		gameManager.getAllPlayers().filter(p => p.id !== myId).length,
		presentationSettling(),
	);
	}

	function refreshActionBar(): void {
	const held = speechYieldsToFocus(document) && !!actionBar.element?.contains(document.activeElement);
	actionBar.render(computeAvailableActions(buildActionContext()));
	refreshBoardMenus();
	// The last action went away under the finger: the next control is a place to stand on.
	if (held && !actionBar.hasActions && !gameActionsButton.hidden) gameActionsButton.focus({ preventScroll: true });
	if (managePropertiesDialog.isOpen()) managePropertiesDialog.refresh();
	}

	// True when it is the local player's turn (gates trade actions in the players panel).
	function isMyTurn(): boolean {
	const myId = gameManager.getMyPlayerId();
	return !!myId && gameManager.getCurrentGameState()?.currentTurn === myId;
	}

	function squareItems(index: number, opener: HTMLElement): PopupMenuItem[] {
	const squares = gameManager.getSquares();
	if (!squares[index]) return [];
	const me = gameManager.getMyPlayer();
	const gs = gameManager.getCurrentGameState();
	const actions = squareMenuActions({
		squares,
		index,
		myId: gameManager.getMyPlayerId(),
		currentTurn: gs?.currentTurn ?? null,
		myMoney: me?.money ?? 0,
		pendingPurchase: gs?.pendingPurchase ?? null,
	});
	return [
		// Property info is always available (every holding is public in Corro).
		{ actionKey: 'info', label: t('square_menu_info'), onSelect: () => {
			gameBoard.setActiveIndex(index, false, false);
			restoreActionFocus(opener);
			openPropertyInfo(index, opener);
		} },
		...actions.map<PopupMenuItem>((a) => ({
			actionKey: a.id,
			label: squareActionLabel(a),
			disabled: !a.enabled,
			reason: a.enabled ? undefined : (a.reasonKey ? tSync(a.reasonKey, a.reasonVars) : undefined),
			onSelect: () => {
				gameBoard.setActiveIndex(index, false, false);
				switch (a.id) {
					case 'build': void gameManager.build(index, 1); break;
					case 'sellHotel':
					case 'sellHouse': void gameManager.sellBuildings(index, 1); break;
					case 'mortgage': void gameManager.mortgageProperty(index); break;
					case 'unmortgage': void gameManager.unmortgageProperty(index); break;
					case 'buy':
						restoreActionFocus(opener);
						openBuyConfirm(opener);
						break;
				}
			},
		})),
		{ actionKey: 'game', label: tSync('game.actions.more'), onSelect: () => openGameActions(opener) },
		closeActionsItem(),
	];
	}

	function openSquareMenu(index: number, opener = board, contextual = false): void {
	const anchor = document.getElementById(`property-square-${index}`);
	const square = gameManager.getSquares()[index];
	if (!anchor || !square) return;
	const items = withKeys(squareItems(index, opener));
	// Keep the existing primary activation: info for a square with no management actions.
	if (!contextual && items.length === 3) { openPropertyInfo(index, opener); return; }
	boardMenus.open(anchor, opener, t('actions_for', { name: square.name }), items);
	}

	// bank, like a bankruptcy), so confirm before doing it.
	function confirmLeaveGame(): void {
	// The consequences are the PROPERTY family's only in the property family: everywhere
	// else there is no estate to forfeit — leaving is a plain retirement, and the dialog
	// must not threaten a bankruptcy that doesn't exist (live-play report).
	const family = familyFor(gameManager.getCurrentGameState()?.gameType);
	const wording = family?.leaveConfirmation ?? {
		titleKey: 'game.conn_leave_confirm_title',
		messageKey: family ? 'game.conn_leave_confirm_message_retire' : 'game.conn_leave_confirm_message',
		confirmKey: 'game.conn_leave_confirm_yes',
	};
	dialogManager.showForfeitConfirm({
		...wording,
		onConfirm: async () => {
		if (family) familyViews.get(family.gameType)?.onForfeit?.();
		dialogManager.close();
		// Forfeiting is about THIS match, not about the group: the player stays at their
		// table and plays the next one. (It used to send them home, back when a finished
		// game was the end of everything — there was nowhere else to be.) Whoever does
		// want out has "leave the table" beside this, and the lobby is a click away.
		await gameManager.declareBankruptcy();
		},
	});
	}

	const chessBoard = () => (familyViews.get('chess') as ChessFamilyView | undefined)?.chessBoard;

	// Map an action-bar id to the matching gameManager call / dialog.
	function activateAction(id: ActionId, opener = board): void {
	// Turn-flow actions go through the settle guard: the bar already withholds them while
	// the move is being told, but a button rendered an instant earlier can still be
	// activated — the guard turns that race into a spoken "wait" instead of a command.
	switch (id) {
		case 'payReleaseCost': payReleaseCostSettled(); break;
		case 'useReleasePass': useReleasePassSettled(); break;
		case 'rollDice': rollDiceSettled(); break;
		case 'buyProperty': guardSettled(() => openBuyConfirm(opener))(); break;
		case 'endTurn': endTurnSettled(); break;
		case 'manageProperties': openManageProperties(opener); break;
		case 'proposeTrade': openTradeBuilder(); break;
		case 'reenterAuction': modals.reenterAuction(); break;
		case 'chessTypeMove': chessBoard()?.openTypedMove(); break;
		case 'chessMoveList': chessBoard()?.openMoveList(); break;
		case 'chessOverview': chessBoard()?.openOverview(); break;
		case 'chessLineChanges': chessBoard()?.speakLineChanges(); break;
		case 'chessTime': chessBoard()?.announceTurn(); break;
		case 'chessOfferDraw': void gameManager.chessOfferDraw(); break;
		case 'chessAcceptDraw': void gameManager.chessAnswerDraw(true); break;
		case 'chessDeclineDraw': void gameManager.chessAnswerDraw(false); break;
		case 'chessResign': confirmLeaveGame(); break;
	}
	}

	// Mount the action bar and wire up Ctrl+F6/Ctrl+Shift+F6 panel navigation across the
	// board's landmark regions (announcing each region's name on entry). The action
	// bar speaks a disabled action's reason (e.g. "roll again first") when activated.
	const gameActionsButton = document.getElementById('more-game-actions') as HTMLButtonElement;
	actionBar.init(document.getElementById('game-actions-mount')!, activateAction,
		(text) => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }));
	gameActionsButton.addEventListener('click', () => openGameActions());
	gameActionsButton.addEventListener('contextmenu', event => {
		event.preventDefault();
		openGameActions();
	});
	gameActionsButton.addEventListener('keydown', event => {
		if (event.key !== 'ContextMenu' && event.key !== 'ArrowDown' && !(event.shiftKey && event.key === 'F10')) return;
		event.preventDefault();
		event.stopPropagation();
		openGameActions();
	});

	let keyMap: Record<string, any> = {};
	const boardMenus = new BoardActionMenus(
		(anchor, opener) => {
			const game = anchor === gameActionsButton;
			if (chessMatchActive()) return withKeys(game ? chessGameItems(opener) : chessSquareItems(anchor, opener));
			if (!propertyMatchActive()) return withKeys(game ? familyGameItems(opener) : familySquareItems(anchor, opener));
			return withKeys(game ? gameActionItems(opener) : squareItems(Number(anchor.dataset.index), opener));
		},
		restoreActionFocus,
		text => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
	);
	const shakeDebug = new URLSearchParams(window.location.search).get('shakeDebug') === '1';
	const shakeRoll = new ShakeRoll(() => {
		if (!shakeAdvancesTurn() || gameActionsButton.hidden || document.hidden || !gameClient.connected ||
			turnAdvancing() || popupMenu.isOpen() || document.querySelector('dialog:modal') ||
			document.activeElement?.closest('dialog[open]')) return false;
		// Somebody is typing. A field of the board itself is what is being played, not a text.
		const field = document.activeElement?.closest('input, textarea, select, [contenteditable="true"]');
		if (field && !board.contains(field)) return false;
		const view = currentFamilyView();
		if (view?.shake) return view.shake();
		const draw = familyDraw();
		if (draw) {
			if (draw.disabled) return false;
			draw.onSelect?.();
			return true;
		}
		const action = shakeTurnAction(buildActionContext());
		if (!action) return false;
		activateAction(action);
		return true;
	}, shakeDebug);
	let shakeRestoreStarted = false;

	function propertyMatchActive(): boolean {
		const state = gameManager.getCurrentGameState();
		return !!state && !state.isGameOver && (!state.gameType || state.gameType === 'property');
	}

	function chessMatchActive(): boolean {
		const state = gameManager.getCurrentGameState();
		return !!state?.chess && !state.isGameOver;
	}

	function matchActive(): boolean {
		const state = gameManager.getCurrentGameState();
		return !!state && !state.isGameOver;
	}

	/** The draw of a hand of cards that is drawn by the player, allowed at this moment or not. */
	function familyDraw(): PopupMenuItem | undefined {
		return matchActive() ? currentFamilyView()?.gameMenuItems?.().find(item => item.actionKey === 'draw') : undefined;
	}

	/** Property, the games whose whole turn is the die, the hands with a card to draw, and the
	 *  games with an action of their own for it. */
	function shakeAdvancesTurn(): boolean {
		return propertyMatchActive() || !!familyDraw() || (matchActive() && !!currentFamilyView()?.shake)
			|| (matchActive() && isRollOnlyFamily(gameManager.getCurrentGameState()?.gameType));
	}

	function restoreActionFocus(opener: HTMLElement): void {
		const target = opener.isConnected && !opener.closest('[hidden]') ? opener : board;
		if (document.activeElement === target) return;
		// What was chosen in the menu has something to say; the square under the cursor must not.
		const giveBack = () => target.focus({ preventScroll: true });
		if (target === board && currentFamilyView()) quietly(giveBack);
		else giveBack();
	}

	/** The key of a command in this board's keymap. */
	function keyOf(command: string): string | undefined {
		return keyOfCommand(keyMap, command);
	}

	function withKeys(items: PopupMenuItem[]): PopupMenuItem[] {
		return withCommandKeys(items, keyOf);
	}

	function closeActionsItem(): PopupMenuItem {
		return { label: tSync('game.actions.close_menu'), onSelect: () => {} };
	}

	function refreshBoardMenus(): void {
		const active = matchActive();
		gameActionsButton.hidden = !active;
		gameActionsHeading.hidden = !active && !actionBar.hasActions;
		if (active && !motionUnavailable() && !shakeRestoreStarted) {
			shakeRestoreStarted = true;
			void shakeRoll.restore().then(() => refreshShakeSetting());
		}
		boardMenus.sync(active ? [gameActionsButton, ...Array.from(board.querySelectorAll<HTMLElement>('.square[data-index], .chess-square, .board-cell--touch'))] : []);
	}

	function actionItems(actions: ActionDescriptor[], opener: HTMLElement): PopupMenuItem[] {
		return actions.map<PopupMenuItem>(action => ({
			actionKey: action.id,
			label: tSync(action.labelKey),
			shortcut: action.shortcut?.toLowerCase().replace('control', 'ctrl'), // it is written for ARIA
			disabled: !!action.disabledReasonKey,
			reason: action.disabledReasonKey ? tSync(action.disabledReasonKey) : undefined,
			onSelect: () => activateAction(action.id, opener),
		}));
	}

	function playersItem(): PopupMenuItem {
		return { actionKey: 'players', label: tSync('game.actions.players'), onSelect: () => { playerPanel.focus(); } };
	}

	function turnItem(): PopupMenuItem {
		return { actionKey: 'turn', label: tSync('game.help_cmd_turn'), onSelect: () => { announceTurn(); } };
	}

	function announcementsItem(): PopupMenuItem {
		return lastAnnouncementsItem(announcementHistory(), say, tSync);
	}

	function shakeItems(opener: HTMLElement): PopupMenuItem[] {
		const items = shakeSettingItems(shakeRoll, say);
		if (shakeDebug && items.length > 0) items.push({ label: tSync('game.actions.shake_diagnostic'), onSelect: () => showShakeDiagnostic(opener) });
		return items;
	}

	/** Everything a player of the other games can do or ask, so that none of it needs a keyboard, a
	 *  long press or the rotor. */
	function familyGameItems(opener: HTMLElement): PopupMenuItem[] {
		return [
			...openDialogItems(document, tSync),
			...actionItems(computeAvailableActions(buildActionContext()), opener),
			...(currentFamilyView()?.gameMenuItems?.() ?? []),
			...identityItem(),
			turnItem(),
			announcementsItem(),
			playersItem(),
			closeActionsItem(),
		];
	}

	/** C, in the games where the board says who I am. */
	function identityItem(): PopupMenuItem[] {
		const gameType = gameManager.getCurrentGameState()?.gameType;
		return familyFor(gameType)?.identityAnnouncement
			? [{ actionKey: 'identity', label: describeCommand('AnnounceMyStatus', undefined, gameType), onSelect: () => { announceIdentity(); } }]
			: [];
	}

	/** Which side or piece I play. False where the game has no such thing. */
	function announceIdentity(): boolean {
		const gs = gameManager.getCurrentGameState();
		const myId = gameManager.getMyPlayerId();
		const family = gs && familyFor(gs.gameType);
		if (!gs || !myId || !family) return false;
		const identity = family.identityAnnouncement?.(gs, myId, id => gameManager.getPlayer(id));
		if (!identity) return false;
		announce(createAnnouncement(identity.key, identity.vars), { instant: true, afterInteraction: true });
		return true;
	}

	function familySquareItems(cell: HTMLElement, opener: HTMLElement): PopupMenuItem[] {
		return [
			...(currentFamilyView()?.squareMenu?.(cell).items ?? []),
			{ actionKey: 'game', label: tSync('game.actions.more'), onSelect: () => openGameActions(opener) },
			closeActionsItem(),
		];
	}

	function openFamilySquareMenu(cell: HTMLElement, opener: HTMLElement): void {
		const menu = matchActive() ? currentFamilyView()?.squareMenu?.(cell) : undefined;
		if (menu) boardMenus.open(cell, opener, tSync('game.actions_for', { name: menu.title }));
	}

	/** T: whose turn it is, as the family playing answers it. */
	function announceTurn(): boolean {
		if (currentFamilyView()?.announceTurn?.()) return true;
		return isSimultaneousFamily(gameManager.getCurrentGameState()?.gameType)
			? gameCommands.announceNoTurns() : gameCommands.announceTurn();
	}

	/** The walks of the keyboard from one kind of square to the next, from the last one visited. */
	function nextSquareItems(): PopupMenuItem[] {
		const squares = gameManager.getSquares();
		const from = gameBoard.getActiveIndex();
		const walk = (actionKey: string, labelKey: string, next: number): PopupMenuItem[] => next < 0 ? [] : [
			{ actionKey, label: tSync(labelKey), onSelect: () => gameBoard.focusSquare(next) },
		];
		return [
			...walk('nextOwned', 'game.help_cmd_next_owned', nextOwnedSquare(squares, gameManager.getMyPlayerId() ?? undefined, from)),
			...walk('nextUnowned', 'game.help_cmd_next_unowned', nextUnownedSquare(squares, from)),
			...walk('nextOccupied', 'game.help_cmd_next_occupied',
				gameBoard.nextOccupied(from, true, tokenAnimator.visiblePlayers(gameManager.getAllPlayers()))),
		];
	}

	/** What the keys of this game answer, only while there is something to answer. */
	function propertyQuestions(): PopupMenuItem[] {
		const state = gameManager.getCurrentGameState();
		return [
			turnItem(),
			{ actionKey: 'money', label: tSync('game.help_cmd_my_status_property'), onSelect: () => { gameCommands.announceCurrentPlayerMoney(); } },
			{ actionKey: 'releasePasses', label: tSync('game.help_cmd_release_passes'), onSelect: () => { gameCommands.announceCurrentPlayerReleasePasses(); } },
			...(state?.activeAuction?.isActive ? [
				{ actionKey: 'auction', label: tSync('game.help_cmd_auction'), onSelect: () => { gameCommands.announceAuctionStatus(); } },
			] : []),
			...(gameManager.isFreeParkingJackpot() || gameManager.getFreeParkingPot() > 0 ? [
				{ actionKey: 'pot', label: tSync('game.help_cmd_free_parking'), onSelect: () => { gameCommands.announceFreeParkingPot(); } },
			] : []),
			...(bankBuildingInventory(state?.squares ?? [], state?.settings).limited ? [
				{ actionKey: 'bankBuildings', label: tSync('game.help_cmd_bank_buildings'), onSelect: () => { gameCommands.announceBankBuildingInventory(); } },
			] : []),
		];
	}

	function gameActionItems(opener: HTMLElement): PopupMenuItem[] {
		const actions = computeAvailableActions(buildActionContext());
		return [
			...openDialogItems(document, tSync),
			...actionItems(actions, opener),
			{ actionKey: 'focusMySquare', label: tSync('game.actions.focus_my_square'), onSelect: () => {
				const me = gameManager.getMyPlayer();
				// As with keyboard navigation, don't reveal a destination the token hasn't reached.
				if (me) gameBoard.focusSquare(tokenAnimator.displayPosition(me.id, me.position));
			} },
			...nextSquareItems(),
			...propertyQuestions(),
			announcementsItem(),
			playersItem(),
			...(!actions.some(action => action.id === 'manageProperties') ? [{
				actionKey: 'manageProperties', label: tSync('game.actions.manage_properties'), onSelect: () => openManageProperties(opener),
			}] : []),
			closeActionsItem(),
		];
	}

	function chessSquareItems(cell: HTMLElement, opener: HTMLElement): PopupMenuItem[] {
		const chess = chessBoard();
		if (!chess) return [];
		return [
			...chess.squareMenuItems(chess.squareOf(cell) ?? undefined),
			{ actionKey: 'game', label: tSync('game.actions.more'), onSelect: () => openGameActions(opener) },
			{ label: tSync('game.actions.close_menu'), onSelect: () => chess.menuDismissed() },
		];
	}

	function openChessSquareMenu(cell: HTMLElement, opener: HTMLElement): void {
		const chess = chessBoard();
		if (!chess || !chessMatchActive()) return;
		boardMenus.open(cell, opener, tSync('game.actions_for', { name: chess.squareTitle() }), undefined, () => chess.menuDismissed());
	}

	/** Everything a chess player can ask for, starting with the square last visited: the way to all
	 *  of it for whoever has no keyboard and finds no long press or rotor. */
	function chessGameItems(opener: HTMLElement): PopupMenuItem[] {
		const chess = chessBoard();
		if (!chess) return [];
		const actions = computeAvailableActions(buildActionContext());
		return [
			{ actionKey: 'square', label: chess.squareTitle(), submenu: { items: chess.squareMenuItems() } },
			...chess.queryMenuItems(),
			...chess.pieceMenus(),
			...actionItems(actions, opener),
			// With a clock, "Time left" gives the turn as well.
			...(actions.some(action => action.id === 'chessTime') ? [] : [turnItem()]),
			announcementsItem(),
			playersItem(),
			{ label: tSync('game.actions.close_menu'), onSelect: () => { if (opener === board) chess.menuDismissed(); } },
		];
	}

	function showShakeDiagnostic(opener: HTMLElement): void {
		const { phase, events, samples, blocked, passed } = shakeRoll.status;
		const permission = ({
			enabled: () => tSync('game.actions.shake_diagnostic_on'),
			disabled: () => tSync('game.actions.shake_diagnostic_off'),
			denied: () => tSync('game.actions.shake_diagnostic_denied'),
			pending: () => tSync('game.actions.shake_diagnostic_pending'),
		})[phase]();
		const report = document.createElement('p');
		report.textContent = tSync('game.actions.shake_diagnostic_result', { permission, events, samples, blocked, passed });
		dialogManager.show({
			title: tSync('game.actions.shake_diagnostic'), contentElement: report, documentMode: true, returnFocusTo: opener,
			buttons: [{ label: 'Close', i18nKey: 'common.close', action: () => dialogManager.close() }],
		});
	}

	function openGameActions(opener: HTMLElement = gameActionsButton): void {
		if (gameActionsButton.hidden) return;
		boardMenus.open(gameActionsButton, opener, tSync('game.actions.more'), undefined,
			() => { if (opener === board) chessBoard()?.menuDismissed(); });
	}

	panelNavigator.init((labelKey, vars) => globalAnnounce(createAnnouncement(labelKey, vars ?? {}), { instant: true, afterInteraction: true }));
	registerBoardPanels();

	// Subscribe to server updates
	// A drawn card is a CONSEQUENCE of landing: its visual reveal must be paced to the token
	// hop just like rent/tax. The server pushes the `CardDrawn` SignalR event mid-action —
	// BEFORE the `GameEvents` batch that arms the announcement gate — so revealing it straight
	// from the 'cardDrawn' handler would flash the card before the token even moves. Instead we
	// stash it here and reveal it from the gated gameStateUpdated block below, which always runs
	// after the gate is armed and releases on settle.
	let pendingCardReveal: CardDrawnNotification | null = null;
	let packageI18nLoaded = false;
	/** Settled once the package's names exist: a page reloaded in the middle of a choice builds it from them. */
	let packageWords: Promise<void> = Promise.resolve();
	/**
	 * Whether the next authoritative state should claim the keyboard for the game surface. Armed
	 * from the start — a page opened straight into a running match must land in it, exactly as it
	 * always did — and re-armed when a match begins at a table (see the gameStarted handler).
	 */
	let focusGameOnNextState = true;
	function focusGame(): void {
		// Property and chess tell a new player where they stand; elsewhere the opening lines do.
		if (!currentFamilyView() || chessMatchActive()) { board.focus(); return; }
		quietly(() => board.focus());
		// On a touch screen, focus that comes from inside the board (a closed dialog gives it back there)
		// is taken for somebody leaving, and stays on the container instead of going to its home.
		if (document.activeElement === board) currentFamilyView()?.onBoardFocus?.(true);
	}

	const roundBreak = new RoundBreakScreen({
		getMyPlayerId: () => gameManager.getMyPlayerId(),
		ready: round => { void gameManager.roundReady(round); },
		announce: text => announce(createAnnouncement('_raw', { text }), { instant: true }),
		answer: text => announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
		// At once, while the lines that open the round still wait: a focus that moves after them
		// silences them in NVDA.
		onClosed: () => focusGame(),
	});

	/**
	 * A package brings its own WORDS (the board's vocabulary and announcements) and its own GUIDE
	 * (F1). Both are fetched together, once, from wherever this page learns the token first: the
	 * table it is waiting at, or the first state of a match it walked straight into.
	 */
	const loadPackageAssets = (packageToken: string): Promise<void> => {
		const lang = i18nBinder.getCurrentLanguage();
		const fallbackLangs = i18nBinder.getSupportedLanguages().filter(l => l !== lang);
		// The player's language first, then the others as a fallback.
		void loadBoardHelp(packageToken, [lang, ...fallbackLangs]);
		return i18nBinder.loadPackageResources(packageToken);
	};

	gameManager.on('gameStateUpdated', (gs) => {
	if (!gs) return;
	// A running match owns the page. Said on every state, not only when one starts, so a page
	// opened straight into a game reveals the board even though no table ever hid it.
	if (!gs.isGameOver) tableView.hide();
	setCardArtPackageToken(gs.packageToken);
	voicePanel.setGameEnabled(!!gs.voiceChatEnabled);

	// The page starts with a truthful loading message. Once the authoritative state tells us
	// the family, explain the surface focus actually enters: a spatial board or a card hand.
	// Focus is moved there automatically below, so neither variant tells the player to press Tab.
	updateGameSurfaceIntro(gameSurfaceIntro, gs.gameType, tSync, touch);
	updateGameSurfaceHeading(gameSurfaceHeading, gs.gameType, tSync);
	tableGame = gs.gameType;

	// If I'm building a trade and the partner's balance changed (they mortgaged to raise cash),
	// re-sync the builder's caps/valuation to the live state without disturbing my selections.
	tradeDialog.refreshBuilder();

	// Tab title: "<board name> - <site title>". A package game carries its localized name in the
	// state (shared by all players); a built-in board localizes its saved id. Refreshed on each
	// update so it also tracks a mid-game language switch.
	document.title = boardPageTitle(
		gs.boardName, i18nBinder.getCurrentLanguage(),
		GameSessionStore.getGame(gameId)?.board, k => i18nBinder.tSync(k), siteBranding.title);

	// A package game brings its own tokens + translations. Register the tokens so the board/panels
	// render the package's icons, and merge its i18n once, then re-render so its keys resolve.
	setPackageTokens(gs.tokens);
	// Load THIS game's earcon pack once its token is known: the first-gesture preload may have
	// run in the lobby (no token yet) and cached only the engine platform pack, so game sounds
	// would otherwise stay silent. No-op if already loaded or before the first gesture.
	void soundEvents.switchPack(gs.packageToken ?? undefined);
	// Install the board's vocabulary (currency symbol + terminology) so announcements and the help
	// use the board's own words. Done every update so it also tracks a mid-game language switch; the
	// currency symbol is in the state immediately, while transit/utility names sharpen once the
	// package i18n is merged (the re-run below).
	setBoardVocabulary(gs, i18nBinder.getCurrentLanguage());
	if (gs.packageToken && !packageI18nLoaded) {
		packageI18nLoaded = true;
		packageWords = loadPackageAssets(gs.packageToken).then(() => {
		setBoardVocabulary(gs, i18nBinder.getCurrentLanguage()); // now resolve package group names
		void i18nBinder.applyI18n();
		if (hasRenderedWithServerData) {
			// render() REBUILDS the squares, wiping the player tokens, owner badges and
			// building chips. Redraw them from the current state right away: during live
			// play the next state update repainted them within a move, but after a
			// mid-game reload NO further state arrives — the board sat looking unowned
			// and empty until someone acted (live-play bug: "after Ctrl+F5 it looks like
			// nobody bought anything").
			gameBoard.render(labelBuilder);
			renderPlayers();
			refreshBoardMenus();
		}
		// The players panel may have rendered BEFORE the package keys merged (e.g. the
		// race squadron names): repaint it now, or it shows raw seat ids until the next
		// state update arrives.
		playerPanel.update();
		// Family surfaces speak package keys too (the journey hand's card names, seat
		// names): repaint the active one now that the package bundle is merged.
		const fresh = gameManager.getCurrentGameState();
		if (fresh) ensureFamilyView(fresh.gameType)?.onStateUpdated(fresh);
		});
	}

	// Surface the re-entry code once the join ack has delivered it (idempotent).
	connectionPanel.setRejoinCode(gameManager.getMyRejoinCode());

	// Non-property families: their board renders/updates from their own sub-state and
	// their animator paces announcements with motion; the property rendering below is
	// naturally inert there (gs.squares is empty in those families).
	ensureFamilyView(gs.gameType)?.onStateUpdated(gs);

	// Render with server data the first time it arrives
	// Afterwards we only update labels and positions to avoid losing focus
	if (gs.squares && gs.squares.length > 0 && !hasRenderedWithServerData) {
		gameBoard.render(labelBuilder);
		hasRenderedWithServerData = true;
		// Place the exploration cursor on my own token so it reflects where I am
		// on the board (not the GO square). Announce it only if the board already
		// has focus, so a player waiting on the board hears where they landed.
		const myPos = gameManager.getMyPlayer()?.position ?? 0;
		gameBoard.setActiveIndex(myPos, false, document.activeElement === board);
	} else if (hasRenderedWithServerData) {
		// Board already exists with server data: update labels without recreating DOM
		gameBoard.updateLabels();
	}

	// Ownership is rendered from the authoritative square state in renderPlayers().

	// Update turn indicator
	const currentPlayer = gameManager.getCurrentPlayer();
	const myPlayerId = gameManager.getMyPlayerId();
	const isMyTurn = currentPlayer?.id === myPlayerId;
	turnIndicator.setCurrentTurn(currentPlayer, isMyTurn);
	// Families without dice (journey) hide the die entirely; the hand's draw button is
	// their visible turn affordance.
	diceControl.setVisible(!isToolbarlessFamily(gs.gameType));

	// Start (or refresh) the token hop, then draw the tokens at their (possibly mid-hop)
	// display position. renderPlayers also runs on every hop tick via the animator.
	// Going to holding teleports by default ("go directly to holding" — no slide across the board): snap
	// any player who just entered holding this update, unless the board opts into walking there.
	const allPlayers = gameManager.getAllPlayers();
	const snapToHolding = holdingTeleports(allPlayers, wasHeld, !!gs.walkToHolding);
	tokenAnimator.sync(new Map(allPlayers.map(p => [p.id, p.position])), snapToHolding);
	renderPlayers();
	const myPropertyPosition = propertyMatchActive() ? allPlayers.find(p => p.id === myPlayerId)?.position : undefined;
	// Follow the actual token for every segment, including moves that don't have a dice response.
	if (myPlayerId && myPropertyPosition !== undefined && tokenAnimator.isPlayerMoving(myPlayerId)) {
		announcementGate?.armForMove();
	}

	// Reconcile blocking modals (auction / trade) against the authoritative
	// state, so a mid-modal reconnect reopens the right dialog and resolution closes it.
	modals.reconcileModals(gs);

	// Refresh the bar NOW so a just-taken action (e.g. the roll) stops being offered; while
	// my own token is mid-hop, buildActionContext reports movementSettling, which withholds
	// the landing-driven actions (buy / end turn) until it settles.
	refreshActionBar();

	// The money panel, Free Parking pot and the landing-driven action bar are CONSEQUENCES
	// of the roll: pace them to the token hop so they reveal when it lands. The gate buffers
	// them while the token travels and releases them on settle — or immediately when nothing
	// is animating (a buy, another player's turn already settled, or motion turned off).
	announcementGate?.deferVisual(() => {
		// Advance the presentation state HERE, paced to the hop: the consequence reads below — and any
		// on-demand query like the Free Parking "f" — then reflect the just-landed square, not the
		// future the server already applied while the token was still travelling.
		const previousPosition = gameManager.getPresentationState()?.players.find(p => p.id === myPlayerId)?.position;
		gameManager.revealPresentation(gs);
		if (myPropertyPosition !== undefined && previousPosition !== undefined && myPropertyPosition !== previousPosition) {
			// Follow the landing silently. Moving DOM focus here cuts off VoiceOver's roll story.
			gameBoard.setActiveIndex(myPropertyPosition, false, false);
		}
		playerPanel.update();
		gameBoard.updateFreeParkingPot(gameManager.getFreeParkingPot());
		// The debtor indicator is a CONSEQUENCE of the roll too (it used to run immediately, so
		// "so-and-so is in debt" flashed up while the roll was still animating): pace it to the hop.
		updateDebtWaitingNotification(gameManager.getPresentationState()!);
		refreshActionBar();
		// Reveal a freshly drawn card now that the token has settled on its square. For
		// sighted players the card first sails out of its deck pile in the center, tumbling
		// toward the drawing player's token, then the centered reveal lets them read it. The
		// flight is purely visual: it is skipped under reduced motion (or when the deck/token
		// rects are unavailable), and the server's voice already spoke the card either way.
		if (pendingCardReveal) {
		const card = pendingCardReveal;
		pendingCardReveal = null;
		// The server now speaks every card's text (classic and package, via a key resolved against
		// the merged package i18n), so the client only drives the visual reveal here.
		const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		// Fly from whichever pile this deck has on the board — classic (chance/community) or a
		// package deck id — matched by data-deck-id; getDeckRect returns null if there's no pile.
		const deckRect = card.deckType ? gameBoard.getDeckRect(card.deckType) : null;
		const tokenRect = gameBoard.getTokenRect(card.playerId);
		if (!reduceMotion && deckRect && tokenRect) {
			void cardFlight.play(card, deckRect, tokenRect).then(() => cardReveal.show(card));
		} else {
			cardReveal.show(card);
		}
		}
		// The game is over: show the end screen (winner + final standings + awards). The
		// server already voiced the win; this is the visual layer + the way out. Paced with
		// the other consequences so a race won on the final hop lets the piece visibly reach
		// the goal (and the winning line be spoken) before the screen covers the board. The
		// once-guard inside ignores any further state pushes before deletion.
		if (gs.isGameOver) {
		// Closing it hands the page to the table, where the group already is. Focus moves to the
		// table's heading: the dialog that had it is gone, and focus must land somewhere said out
		// loud rather than fall back to the document.
		showEndScreen(gs, gameManager.getMyPlayerId(), {
			onDismissed: () => tableView.show({ focus: true }),
		});
		}
		roundBreak.update(gs);
		// A match that started while this page was at its table: the surface is built now, so
		// focus can go through the board container, which forwards it to the family's home.
		if (focusGameOnNextState && !gs.isGameOver) {
		focusGameOnNextState = false;
		setTimeout(focusGame, 0);
		}
	});
	// Now that authoritative state is applied (and any token hop has started), let the gate
	// decide whether to hold this action's consequences for the hop or release them now.
	// Pass the state object so the gate can tell a fresh application from a handler's
	// deferred RE-EMIT of the same state (e.g. the dice handler's 600 ms turn refresh) —
	// that synthetic emit must never flush a movement armed but not yet applied.
	announcementGate?.onStateApplied(gs);
	});

	gameManager.on('roundClockTick', ({ secondsRemaining }) => roundBreak.tick(secondsRemaining));

	watchConnection();

	// Surface server-side validation errors (e.g. an illegal action) to sighted
	// players as a transient, colour-coded center-board toast. Screen-reader users
	// already hear the reason via the priority ARIA live region (announced from
	// gameManager), so the toast is purely a glanceable visual cue.
	gameManager.on('serverError', (data) => {
	// Earcon so a sighted player hears that something was rejected.
	soundEvents.playEvent('error');
	// A fatal error BEFORE the game ever loaded means the link is dead (the game doesn't exist,
	// has ended, or this session isn't part of it). A transient toast over a blank board is
	// both ugly and unhelpful — show a clear "game not found" screen and return to the lobby.
	const FATAL_JOIN_ERRORS = ['GAME_NOT_FOUND', 'PLAYER_NOT_FOUND', 'GAME_SERVICE_NOT_FOUND'];
	if (!hasRenderedWithServerData && FATAL_JOIN_ERRORS.includes(data.code)) {
		dialogManager.showInfo({
		title: 'Game not found',
		titleI18nKey: 'game.not_found_title',
		message: "This game doesn't exist or has ended.",
		messageI18nKey: 'game.not_found_message',
		onClose: () => { window.location.href = '/'; },
		});
		return;
	}
	boardToast.show(data.message, 'loss');
	});

	// Animate the visual dice when any player rolls.
	gameManager.on('diceRolled', (d: any) => {
	if (d && typeof d.die1 === 'number' && typeof d.die2 === 'number') {
		// With motion off the token snaps to its destination the instant the state arrives, so a
		// tumbling die would still be "rolling" while the board already shows the landing — leaking
		// where the player lands before the roll visibly finishes (bug #14). Skip the tumble then.
		diceControl.animateRoll(
		d.die1,
		d.die2,
		!isTokenMotionDisabled(),
		d.bonusDie ? { face: d.bonusDie, value: d.bonusDieValue } : undefined,
		);
	}
	// The turn phase (have I rolled? do I owe a re-roll?) is server-authoritative;
	// the action bar recomputes from the game state on every gameStateUpdated, so
	// there is no client-side "have I rolled" bookkeeping to maintain here.
	});

	// Visual reveal for drawn the card decks cards (non-blocking). The card's flavour
	// text is already spoken by the server's Announcement stream (and kept in the
	// announcement history), so the on-screen overlay is purely the sighted-player visual.
	gameManager.on('cardDrawn', (card) => {
	// Stash the card; it is revealed from the gated gameStateUpdated block once the token
	// has finished its hop. Revealing here would flash it before the token moves, because
	// this SignalR event arrives ahead of the gate-arming GameEvents batch.
	pendingCardReveal = card;
	});

	// Helper to show/hide debt waiting notification for other players
	function updateDebtWaitingNotification(gs: GameState): void {
	const myPlayerId = gameManager.getMyPlayerId();
	const pendingDebts = gs.pendingDebts ?? [];

	// Find if any OTHER player has debts
	const otherPlayerDebts = pendingDebts.filter(d => d.debtorId !== myPlayerId);

	if (otherPlayerDebts.length > 0) {
		const debtor = gs.players.find(p => p.id === otherPlayerDebts[0].debtorId);
		if (debtor) {
		const totalDebt = otherPlayerDebts
			.filter(d => d.debtorId === debtor.id)
			.reduce((sum, d) => sum + d.amount, 0);

		// The turn indicator shows who everyone is waiting for (and how much they owe).
		turnIndicator.setDebtorPlayer(debtor, totalDebt);
		}
	} else {
		turnIndicator.clearDebtor();
	}
	}

	modals.subscribe();

	// ============================================
	// DEBT & BANKRUPTCY EVENTS
	// ============================================
	// Bankruptcy and game-over are entirely state-driven: the server owns the spoken voice
	// (game.player_bankrupt / game.game_over) and the end screen + board update from the
	// gameStateUpdated push (state.isGameOver). There is no client bankruptcy event to wire.

	// The host permanently deleted this game: inform the player, drop the local entry,
	// and send them back to the lobby (their progress is gone).
	gameClient.on('gameDeleted', (data) => {
	if (data?.gameId && data.gameId !== gameId) return;
	GameSessionStore.removeGame(gameId);
	if (tableExit.leaving()) return; // whoever ended it is already on the way out
	dialogManager.init();
	dialogManager.showInfo({
		title: 'Game deleted',
		titleI18nKey: 'game.game_deleted_title',
		message: 'The host deleted this game.',
		messageI18nKey: 'game.game_deleted_message',
		onClose: () => { window.location.href = '/'; }
	});
	});

	// In-game chat: the floating panel was mounted with the visual header controls above;
	// these subscriptions populate its persistent history and role="log" spoken channel.
	gameClient.on('chatMessage', m => chatPanel.addMessage(m));
	gameClient.on('chatHistory', ms => chatPanel.setHistory(ms));
	gameClient.on('voiceChatEnabledChanged', data => voicePanel.setGameEnabled(data.enabled, true));
	gameClient.on('voiceParticipantMutedByHost', data => voicePanel.handleHostMute(data));

	tableRoom.subscribe();

	// Try to connect automatically and join the game
	try {
	const connected = await gameManager.connectToServer();

	if (connected) {
		// joinGameWithAuth announces "connected to game" itself — announcing here too made
		// the line (and the code that follows it) read twice.
		await gameManager.joinGameWithAuth(gameId, playerSession.playerId, playerSession.playerSecretId);
	} else {
		console.warn('Could not connect to server');
		globalAnnounce(createAnnouncement('game.connection_failed', {}));
	}
	} catch (e) {
	console.warn('Error connecting or joining game:', e);
	const errorMsg = e instanceof Error ? e.message : String(e);
	globalAnnounce(createAnnouncement('game.connection_error', { message: errorMsg }));
	}

	// initial render
	renderPlayers();

	// The group-navigation shortcuts (jump to the next brown square) are built from the game's
	// SQUARES and GROUPS, which arrive with the first authoritative state — not necessarily before
	// this line. Built once here, a client whose state landed a moment later got no colour keys at
	// all for the rest of the session, and a rejoin (state re-sent after startup) never repaired
	// them. Which is why the same board worked for one player and never for another.
	let groupMap = buildGroupSquareIndex(gameManager.getSquares());

	// load keymap (served by the server as the single source of truth — see EngineKeymap)
	// A missing or unreachable keymap leaves the engine defaults in place; the board is
	// still playable, so this must never block startup.
	keyMap = await keymapLoading ?? keyMap;

	// Rebuilt from every authoritative state, so the shortcuts exist as soon as the board does and
	// survive a reconnect. `keyMap` is mutated in place because the key handler reads it live, and
	// `groupMap` is read through a getter for the same reason.
	const refreshGroupShortcuts = (): void => {
	groupMap = buildGroupSquareIndex(gameManager.getSquares());
	// The board's group shortcuts are package-specific (each board brings its own colours), so
	// they merge over the static engine keymap rather than replacing it.
	Object.assign(keyMap, buildGroupKeyMap(gameManager.getCurrentGameState()?.groups));
	};
	refreshGroupShortcuts();
	gameManager.on('gameStateUpdated', refreshGroupShortcuts);

	// global announcer already created

	// create game commands instance (uses gameManager for data)
	// Wrapper that converts already-translated text to AnnouncementEvent.
	// These are user-initiated info queries (money, release passes, navigation), so
	// they are announced instantly instead of waiting behind the game-event queue.
	const announceText = (text: string) => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true });

	const gameCommands = new GameCommands({
	getPlayers: () => tokenAnimator.visiblePlayers(gameManager.getAllPlayers()),
	announce: announceText,
	t,
	getGroupMap: () => groupMap,
	groupLabel: (square) => squareGroupLabel(square, tSync, localizeColor),
	nextOccupiedFn: (start: number, forward = true) => {
		// Optimized: search directly in memory state. Use the VISIBLE positions so a
		// mid-hop token counts as occupying the square it is currently on, not its
		// destination — this defers revealing where a moving player will land.
		const players = tokenAnimator.visiblePlayers(gameManager.getAllPlayers());
		return gameBoard.nextOccupied(start, forward, players);
	},
	setActiveIndex: (i: number, announceMove = true) => gameBoard.setActiveIndex(i, true, announceMove),
	getCurrentTurn: () => gameManager.getCurrentGameState()?.currentTurn ?? undefined,
	getMyPlayerId: () => gameManager.getMyPlayerId() ?? undefined,
	getPlayerMoney: (id: string) => gameManager.getPlayerMoney(id),
	getPlayerReleasePasses: (id: string) => gameManager.getPlayer(id)?.releasePasses || 0,
	getPendingDebts: () => gameManager.getCurrentGameState()?.pendingDebts ?? [],
	getFreeParkingPot: () => gameManager.getFreeParkingPot(),
	getBankBuildingInventory: () => {
		const state = gameManager.getCurrentGameState();
		return bankBuildingInventory(state?.squares ?? [], state?.settings);
	},
	formatNumber: (value) => i18nBinder.formatNumber(value),
	getActiveAuction: () => {
		const open = auctionDialog.getStatus();
		if (open) return open;
		// Whoever passed has no dialog, and may still ask how it goes.
		const auction = gameManager.getCurrentGameState()?.activeAuction;
		if (!auction?.isActive) return null;
		return {
			...auctionInState(auction, gameManager.getMyPlayerId()),
			squareName: gameManager.getSquares()[auction.squareIndex]?.name || auction.squareName,
			playerMoney: gameManager.getMyPlayer()?.money ?? 0,
		};
	}
	});

	const matchStarted = () => !!gameManager.getCurrentGameState();
	/** The shortcuts of the game being played, for the table (Ctrl+F1) and the keyboard help (Alt+F1). */
	const shortcutOptions = (): ShortcutOptions => boardShortcutOptions({
		family: tableGame ?? 'property',
		voiceAvailable: voicePanel.isAvailable(),
		extraShortcuts: currentFamilyView()?.helpShortcuts?.() ?? [],
		matchStarted: matchStarted(),
	});
	const keyboardHelp = createKeyboardHelp({
		mount: document.querySelector('main')!,
		shortcuts: () => {
			const options = shortcutOptions();
			return [...describeShortcuts(keyMap, options), ...describeCommonKeys(options.activeFamily)];
		},
		matchStarted,
		announce: announceText,
		cue: playModeCue,
		goHome: () => board.focus(),
	});

	const showShortcuts = () => showHelpDialog(keyMap, shortcutOptions());
	const showGameRules = (): void => {
		// Ctrl+Shift+F1: the active family's rule list. Property isn't in the family registry
		// (it's the default surface), so it builds from the state's settings directly; every
		// other family answers through its view.
		const gs = gameManager.getCurrentGameState();
		const lines = (gs?.gameType ?? 'property') === 'property'
		? buildPropertyRulesLines(gs?.settings, (k, v) => i18nBinder.tSync(k, v))
		: currentFamilyView()?.rulesSummary?.() ?? null;
		if (lines && lines.length > 0) showGameRulesDialog(lines);
		else globalAnnounce(createAnnouncement('game.game_rules_none', {}), { instant: true, afterInteraction: true });
	};

	const appToolbar = document.getElementById('app-toolbar');
	if (appToolbar) {
		const sayAtOnce = (text: string) => announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true });
		const toolbar = initHeaderToolbar(appToolbar, [
			{
				id: 'help-button',
				label: tSync('game.help_menu'),
				icon: HELP_ICON,
				items: () => [
					{ label: tSync('game.help_board_open'), shortcut: keyOf('ShowBoardHelp'), onSelect: showBoardHelpDialog },
					{ label: tSync('game.help_title'), shortcut: keyOf('ShowHelp'), onSelect: showShortcuts },
					// Keys to press, and Escape to leave: not for a phone.
					...(touch ? [] : [{ label: tSync('game.help_menu_keyboard'), shortcut: keyOf('StartKeyboardHelp'), onSelect: () => keyboardHelp.start() }]),
					// The table shows its own rules between matches.
					...(document.getElementById('game-layout')?.hidden ? []
						: [{ label: tSync('game.help_menu_rules'), shortcut: keyOf('ShowGameRules'), onSelect: showGameRules }]),
				],
			},
			settingsMenu({
				announce: sayAtOnce,
				toggleSound,
				soundShortcut: keyOf('ToggleSound'),
				motion: shakeItems,
				accessibility: opener => gameAccessibilityItem(tableGame, opener, { announce: sayAtOnce }),
			}),
		]);
		audio.showUnlockWith(initSoundUnlock(appToolbar, audio.unlockSound));
		soundManager.setOnStateChange(audio.refreshSoundUnlock);
		audio.refreshSoundUnlock();
		panelNavigator.register({
			id: 'header',
			labelKey: 'game.panels.header',
			getElement: () => appToolbar,
			focus: () => toolbar.focus(),
		});
	}

	// attach key handlers
	attachKeyHandlers({
	board,
	keyMap,
	gameBoard: boardNav,
	gameFamily: () => gameManager.getCurrentGameState()?.gameType ?? 'property',
	gameCommands,
	gameManager,
	focusPlayersPanel: () => { playerPanel.focus(); },
	showHelp: showShortcuts,
	startKeyboardHelp: () => keyboardHelp.start(),
	showBoardHelp: () => showBoardHelpDialog(),
	showGameRules,
	openTradeBuilder,
	reenterAuction: () => modals.reenterAuction(),
	panelNav: {
		next: () => panelNavigator.next(),
		prev: () => panelNavigator.prev(),
		focusActions: () => panelNavigator.focusById('actions'),
		focusDialog: () => {
		// Always consume the Ctrl+D keystroke to prevent the browser from intercepting it
		const success = panelNavigator.focusById('dialog');
		if (!success) {
			globalAnnounce(createAnnouncement('game.no_dialog', {}), { instant: true, afterInteraction: true });
		}
		return true; // Always return true to prevent browser's "add to favorites" on Ctrl+D
		},
	},
	onPayReleaseCost: payReleaseCostSettled,
	onUseReleasePass: useReleasePassSettled,
	onEndTurn: endTurnSettled,
	onManageProperties: openManageProperties,
	onBuyProperty: buyPropertySettled,
	onRollDice: rollDiceSettled,
	onShowPropertyInfo: () => openSquareMenu(gameBoard.getActiveIndex()),
	onToggleSound: () => toggleSound(),
	onLeaveGame: confirmLeaveGame,
	history: {
		prev: announceHistoryPrev,
		next: announceHistoryNext,
		first: announceHistoryFirst,
		last: announceHistoryLast,
	},
	onToggleChat: () => chatPanel.toggle(),
	onFocusChatInput: () => chatPanel.focusInput(),
	onToggleVoicePanel: () => voicePanel.togglePanel(),
	onToggleVoiceMute: () => { void voicePanel.toggleSelfMute(); },
	onAnnounceVoiceSpeakers: () => voicePanel.announceActiveSpeakers(),
	// T normally names the current player. A role-driven family can answer more usefully
	// through its active view (Forbidden Words names the team and all three assignments).
	onAnnounceTurn: () => currentFamilyView()?.announceTurn?.() ?? false,
	// C off the property board: "how am I doing?" is your board identity there —
	// the race squadron, or the track piece and its colour. The family owns the phrasing.
	// A card family answers with S instead and never gets here (the key layer stops C).
	onAnnounceIdentity: announceIdentity,
	onReaction: () => {
		// The exploding reaction key (N): play my Nope on the pending action, from anywhere. A
		// silent-ish miss (no Nope in hand) still consumes the key and says so.
		const gs = gameManager.getCurrentGameState();
		const myId = gameManager.getMyPlayerId();
		if (gs?.gameType !== 'exploding' || !myId) return false;
		const hand = gs.exploding?.seats.find(s => s.playerId === myId)?.hand ?? [];
		const deck = gs.explodingDeck ?? [];
		const nope = hand.find(c => deck.find(d => d.id === c.cardId)?.type === 'nope');
		if (!nope) {
		announce(createAnnouncement('game.exploding_no_nope', {}), { instant: true, afterInteraction: true });
		return true;
		}
		void gameManager.explodingNope(nope.instanceId);
		return true;
	},
	onInvalidSquareNumber: () => {
		// Speak the error so a screen-reader user knows the typed number was out of range,
		// and flash a transient toast so a sighted player sees the same cue.
		globalAnnounce(createAnnouncement('game.square_not_found', {}), { instant: true, afterInteraction: true });
		boardToast.show(tSync('game.square_not_found'), 'loss');
	}
	});

	// Inside a text box — an answer on the categories sheet, a line in the chat — a bare letter
	// types itself instead of acting. The prefix arms exactly one keystroke and replays it on
	// the board, so every shortcut above is reachable from a field without a second vocabulary
	// to learn and without the help table having to claim anything per row.
	attachCommandPrefix({
	surface: () => document.getElementById('board'),
	announce: announceText,
	t: (key, vars) => tSync(key, vars),
	cue: playModeCue,
	});

	// Keep keyboard focus inside the game page: Tab / Shift+Tab wrap around the board's
	// controls instead of escaping to the browser chrome. While a modal <dialog> is open
	// the trap scopes to that dialog so focus stays inside it; a non-modal dialog keeps the
	// body root so Tab circulates the whole page without ever leaving it.
	new FocusTrap({ getRoot: () => document.body, scopeToOpenModal: true }).activate();

	// NO initial focus here. This page serves a TABLE or a MATCH, and which one is only known
	// when the server answers, so focus waits for that answer: the first game state claims it for
	// the board (focusGameOnNextState, armed below), and a table that has no match running claims
	// it for its own heading. Focusing the board on load meant that whoever was merely sitting
	// down at their table landed inside an empty role="application" — nothing painted, nothing to
	// arrow through, and no browse mode either, because NVDA builds no buffer inside one.
}

void initBoard();

board.addEventListener('focus', (e) => {
	if (e.target !== board) return;
	// A family whose home surface lives INSIDE the container (journey's hand) takes the
	// focus — there is no perimeter cursor to narrate there. ESC-parks-to-board and every
	// "back to the board" flow land on the hand through this same door.
	// Tabbing backwards out of the board's own controls stops here, and must be able to go on.
	const touch = prefersTouchInteraction(document);
	if (touch && e.relatedTarget instanceof Node && board.contains(e.relatedTarget)) return;
	const family = currentFamilyView();
	if (family?.onBoardFocus?.(resultPending) || family) return;
	if (!gameBoard) return;
	if (touch) {
		const me = gameManager.getMyPlayer();
		gameBoard.focusSquare(me ? tokenAnimator.displayPosition(me.id, me.position) : Math.max(0, gameBoard.getActiveIndex()));
		return;
	}
	if (resultPending) return;
	// Entering the board: place the cursor if unset, then narrate where we are.
	if (gameBoard.getActiveIndex() === -1) gameBoard.setActiveIndex(0, false, false);
	gameBoard.announceCursor();
}, true);

function renderPlayers() {
	if (!gameBoard) return;
	// Use in-memory state directly - no copies or synchronization. The token animator
	// overrides where each token is DRAWN so multi-step moves walk square by square, and
	// flags the travelling token so the board gives it the hop-and-grow movement animation.
	gameBoard.renderPlayers(
	gameManager.getAllPlayers(),
	t,
	(id, pos) => tokenAnimator.displayPosition(id, pos),
	(id) => tokenAnimator.isPlayerMoving(id)
	);
}

export { };
