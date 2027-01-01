// app.ts — frontend (server mode only)

import { createAnnouncer } from './announcer.js';
import { requestFriendAtTable } from './friends.js';
import {
	asInviteResult, asSendInviteResult, parsePendingInvitations,
	resultText as inviteResultText, sendResultText,
} from './tableInvites.js';
import type { AnnounceFn } from './announcer.js';
import {
	announceHistoryPrev,
	announceHistoryNext,
	announceHistoryFirst,
	announceHistoryLast,
	announcementHistory, recordAnnouncementHistory,
} from './announcer.js';
import { attachKeyHandlers, hasNumberedSquares, hiddenHelpCommands } from './keys.js';
import { attachCommandPrefix, type CommandPrefixCue } from './commandPrefix.js';
import { buildGroupKeyMap, buildGroupSquareIndex } from './groupKeys.js';
import { AUDIO_UNLOCK_EVENTS, audioRepair, shouldResumeAudioContext, tokenHopCue } from './audioGating.js';
import { Board } from './board.js';
import { TokenAnimator } from './tokenAnimator.js';
import { makeSettleGuard } from './settleGuard.js';
import { makeInFlightGuard } from './inFlightGuard.js';
import { holdingTeleports } from './holdingMovement.js';
import { isTokenMotionDisabled } from './motion.js';
import { AnnouncementGate } from './announcementGate.js';
import { GameCommands, bankBuildingInventory, nextOwnedSquare, nextUnownedSquare, ownsWholeColorGroup } from './gameCommands.js';
import { i18nBinder, tSync, localizeColor, money } from './i18nBinder.js';
import { soundManager, playSound } from './sound.js';
import { soundEvents } from './soundEvents.js';
import { boardToast } from './boardToast.js';
import { visualNarrative } from './visualNarrative.js';
import { dialogManager } from './dialogManager.js';
import { describeCommand, describeShortcuts, showHelpDialog, type ShortcutOptions } from './helpDialog.js';
import { createKeyboardHelp, describeCommonKeys } from './keyboardHelp.js';
import { showGameRulesDialog } from './gameRulesDialog.js';
import { buildPropertyRulesLines } from './rulesSummaries.js';
import { loadBoardHelp, showBoardHelpDialog } from './boardHelp.js';
import { resetEndScreen, showEndScreen } from './endScreen.js';
import { RoundBreakScreen } from './roundBreak.js';
import { tableView } from './tableView.js';
import { teamPanel } from './teamPanel.js';
import { promptForBotName } from './lobby/botNameForm.js';
import { TableBotSetup } from './lobby/botSetup.js';
import { randomBotName } from './botNames.js';
import { teamDisplayName } from './enginePalette.js';
import { contentLanguageName } from './lobby/contentLanguage.js';
import { turnIndicator } from './turnIndicator.js';
import { cardReveal } from './cardReveal.js';
import { squareGroupLabel } from './localizeSquare.js';
import { boardPageTitle } from './boardTitle.js';
import { initializeSiteBranding } from './siteBranding.js';
import { updateGameSurfaceHeading, updateGameSurfaceIntro } from './gameSurfaceIntro.js';
import { easeStaticSurfaces, prefersTouchInteraction, speechYieldsToFocus } from './browserCapabilities.js';
import { setPackageTokens } from './tokenIcons.js';
import { setBoardVocabulary } from './boardVocabulary.js';
import { cardFlight } from './cardFlight.js';
import { setCardArtPackageToken } from './cardArt.js';
import { auctionDialog, minimumBid } from './auctionDialog.js';
import { tradeDialog } from './tradeDialog.js';
import { nextAuctionWarning } from './auctionCountdown.js';
import { diceControl } from './diceControl.js';
import { playerPanel } from './playerPanel.js';
import { connectionPanel } from './connectionPanel.js';
import { initHeaderToolbar } from './headerToolbar.js';
import { HELP_ICON } from './menuButton.js';
import { settingsMenu } from './settingsMenu.js';
import { fetchSession } from './account.js';
import { gameAccessibilityItem } from './accessibilityDialog.js';
import { accessibility } from './accessibilitySettings.js';
import { initSoundUnlock } from './soundUnlockButton.js';
import { groupStatusMessage } from './groupStatus.js';
import {
	auctionInState, busChoiceKey as busChoiceKeyOf, desiredModal, desiredTriviaDialog,
	raceChoiceKey as raceChoiceKeyOf, triviaDialogKey as triviaDialogKeyOf,
} from './modalReconcile.js';
import type {
	AuctionModalData,
	BusChoiceModalData,
	TradeReviewModalData,
	TradeWaitingModalData,
} from './modalReconcile.js';
import type { GameInfo, GameState, CardDrawnNotification } from './models.js';
import type { AnnouncementEvent } from './gameClient.js';
import { gameManager } from './gameManager.js';
import { gameClient } from './gameClient.js';
import { chatPanel } from './chatPanel.js';
import { voicePanel } from './voicePanel.js';
import { loadLiveKitClient } from './liveKitLoader.js';
import { GameSessionStore } from './sessionUtils.js';
import { actionBar } from './actions/actionBar.js';
import { computeAvailableActions, deriveActionContext, rollForfeitGuard, endTurnForfeitGuard, shakeTurnAction } from './actions/availableActions.js';
import type { ActionContext, ActionDescriptor, ActionId } from './actions/availableActions.js';
import { decideBuyConfirm } from './actions/buyConfirm.js';
import { getTokenName } from './lobby/tokens.js';
import { panelNavigator } from './panelNavigator.js';
import { managePropertiesDialog, buildManageableProperties as projectManageableProperties } from './managePropertiesDialog.js';
import type { ManageablePropertyItem } from './managePropertiesDialog.js';
import { playerDetailDialog, projectPlayerProperties } from './playerDetailDialog.js';
import { propertyInfoDialog, projectPropertyInfo } from './propertyInfoDialog.js';
import { squareMenuActions } from './squareMenu.js';
import type { SquareMenuAction } from './squareMenu.js';
import { popupMenu } from './popupMenu.js';
import type { PopupMenuItem } from './popupMenu.js';
import { BoardActionMenus, enterDialog, lastAnnouncementsItem, openDialogItems } from './boardActionMenus.js';
import { ShakeRoll } from './shakeRoll.js';
import { motionUnavailable, refreshShakeSetting, shakeSettingItems } from './shakeSetting.js';
import { FocusTrap } from './focusTrap.js';
import { copyToClipboard, parseHubErrorCode, translateServerError } from './lobby/ui.js';
import type { RaceBoard } from './raceBoard.js';
import { familyFor, playerDetailLines, type ChessFamilyView, type FamilyDeps, type FamilyView, type RaceFamilyView, type TriviaFamilyView } from './gameFamilies.js';
import { clockwise } from './triviaBoard.js';
import { triviaDestinationLabel, triviaJudgeLines, triviaQuestionContext, triviaQuestionTitle } from './triviaDialogText.js';
import { familyBotsHaveStrength, familyHasTrades, familySideRule, isRollOnlyFamily, isSimultaneousFamily, isToolbarlessFamily } from './familyTraits.js';
import { describeChoiceReason, describeMoveOption, describePieceOrigin, partnerWords, seatDisplayName, type RaceCursor } from './raceGeometry.js';
import { busDestinationLabel } from './busChoice.js';
import type { BoardNavigator } from './keys.js';
import type { PendingRaceMove, TriviaPendingQuestion } from './models.js';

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

// Plays the "move token" earcon as a travelling token lands on each square. Wired to the
// real sound once audio is initialised (see initBoard); a no-op until then.
let playTokenHopSound: () => void = () => {};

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
	onStep: () => playTokenHopSound(),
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

	/**
	 * Whether I am the host RIGHT NOW. The saved session only records who created the table, and
	 * the sceptre moves: a host who leaves passes it on, and a host can hand it over on purpose.
	 * Read from the authoritative table whenever one arrives, so the controls that belong to the
	 * host follow the table rather than a stale note this browser wrote when it first sat down.
	 */
	let hostId: string | null = playerSession.isHost ? playerSession.playerId : null;
	const amHost = (): boolean => hostId === playerSession.playerId;

	// === Visual controls: dice, the header bar, players panel ===
	// Load the persisted sound preference up front, before anything shows it.
	soundEvents.init();
	// Single source of truth for muting: the settings menu, the button of a silent phone and the
	// keyboard shortcut all call this, so what is shown and what is said stay in sync.
	let showSoundUnlock: (needed: boolean) => void = () => {};
	// Audio is "blocked" until the AudioContext is actually running, which browsers refuse before
	// a DIRECT user interaction.
	const audioBlocked = () => soundManager.isSupported() && !soundManager.isUnlocked();
	const refreshSoundUnlock = () => showSoundUnlock(touch && audioBlocked() && !soundEvents.isMuted());
	/** Never mutes: any touch may have unlocked the audio by the time the button's click arrives. */
	function unlockSound(): void {
	// THIS click is the direct gesture browsers require: unlock synchronously and load
	// the sounds, without flipping the mute preference. The AudioContext state-change
	// listener takes the button away once it actually starts running.
	soundManager.unlock();
	void initSoundOnFirstInteraction();
	userInteractionDetected = true;
	globalAnnounce(createAnnouncement('game.sound_unmuted', {}), { instant: true, afterInteraction: true });
	refreshSoundUnlock();
	}
	function toggleSound(): void {
	// Still blocked, and the player hasn't muted on purpose: they are asking to hear it.
	if (audioBlocked() && !soundEvents.isMuted()) {
		unlockSound();
		return;
	}
	const muted = soundEvents.toggleMute();
	refreshSoundUnlock();
	// Speak the new state instantly (assertive) so the player gets immediate
	// feedback even mid-utterance.
	globalAnnounce(createAnnouncement(muted ? 'game.sound_muted' : 'game.sound_unmuted', {}), { instant: true, afterInteraction: true });
	}
	// Turn-flow commands wait for the story to catch up: while this client is still playing
	// out the current action (token walking, queued segments), acting on the NEXT thing —
	// buying a square you haven't heard yourself land on — would run ahead of the narration.
	// The action bar already withholds these (movementSettling); the guard covers their
	// direct entry points (keyboard shortcuts, the dice button, action-bar activation) with
	// a spoken reason instead of a silent no-op. Ambient management commands (manage
	// properties, trades) are deliberately not guarded — they are not consequences of the
	// move being told.
	const guardSettled = makeSettleGuard(
	presentationSettling,
	() => globalAnnounce(createAnnouncement('game.actions.wait_settling', {}), { instant: true, afterInteraction: true }),
	);
	// Standing on a buyable property you haven't bought? The turn-ADVANCING key forfeits it (auction or
	// plain discard, per the house rule) — players do it by mistake and lose the property, so confirm
	// first. The dialog opens focused on Cancel, so an accidental keypress never forfeits.
	//
	// One question at a time. The confirmation closes BEFORE its answer goes out (see
	// dialogManager), which hands focus back to the control that asked while the command is
	// still travelling — and the client's state still shows the pending purchase that made us
	// ask. A second activation in that window (Enter's key auto-repeat is enough) would be
	// decided against that stale state and ask the SAME question again, this time on top of
	// the auction the first answer just started: the page goes inert and the player is
	// stranded outside the auction, which is the very failure closing first exists to prevent.
	const forfeitCommands = makeInFlightGuard();
	const confirmForfeitBuyable = (onConfirm: () => Promise<void>) => {
	const gs = gameManager.getCurrentGameState();
	const pp = gs?.pendingPurchase ?? null;
	if (!pp) { void onConfirm(); return; }
	// Keyed by the square under the hammer: the same forfeit is never asked twice, while a
	// later one (the next turn, the next square) is never swallowed by a stale key.
	const key = `forfeit:${pp.squareIndex}`;
	if (forfeitCommands.busy(key)) return;
	const auctions = !!gs?.settings?.auctionOnDecline;
	dialogManager.showConfirm({
		title: tSync('game.actions.confirm_pass_title'),
		titleI18nKey: 'game.actions.confirm_pass_title',
		message: tSync(auctions ? 'game.actions.confirm_pass_auction' : 'game.actions.confirm_pass_discard',
		{ property: pp.squareName }),
		confirmI18nKey: 'game.actions.confirm_pass_yes',
		onConfirm: () => forfeitCommands.run(key, onConfirm),
	});
	};

	// Roll and end turn both advance play. Keep a gesture from choosing a second action
	// while the previous command and its state update are still travelling.
	const turnCommands = makeInFlightGuard();
	const sendRoll = () => turnCommands.run('advance', () => gameManager.rollDice());
	const sendEndTurn = () => turnCommands.run('advance', () => gameManager.endTurn());
	const rollDiceSettled = guardSettled(() => {
	const myId = gameManager.getMyPlayerId();
	if (!myId || turnCommands.busy('advance')) return;
	const gs = gameManager.getCurrentGameState();
	const pp = gs?.pendingPurchase ?? null;
	const mine = !!pp && pp.playerId === myId;
	// A doubles re-roll while standing on a property I haven't bought forfeits it — in the doubles
	// case ROLLING AGAIN (Space) is what advances the turn, so the confirm lives here, not on Enter.
	if (rollForfeitGuard(mine, !!gs?.mustRollAgain) === 'confirm') {
		confirmForfeitBuyable(sendRoll);
		return;
	}
	void sendRoll();
	});
	const endTurnSettled = guardSettled(() => {
	const myId = gameManager.getMyPlayerId();
	if (!myId || turnCommands.busy('advance')) return;
	const gs = gameManager.getCurrentGameState();
	const pp = gs?.pendingPurchase ?? null;
	const mine = !!pp && pp.playerId === myId;
	const guard = endTurnForfeitGuard(mine, !!gs?.mustRollAgain);
	// A doubles re-roll is owed: Enter can't end the turn — the buy is forfeited by rolling again
	// (Space), which carries the confirm. Speak the same reason the disabled "End turn" action gives.
	if (guard === 'blocked') {
		globalAnnounce(createAnnouncement('game.actions.cannot_end_must_roll', {}), { instant: true, afterInteraction: true });
		return;
	}
	// The turn really will end and I'm standing on a buyable property: confirm so an accidental
	// Enter never forfeits it.
	if (guard === 'confirm') {
		confirmForfeitBuyable(sendEndTurn);
		return;
	}
	void sendEndTurn();
	});
	const buyPropertySettled = guardSettled(() => openBuyConfirm());
	const payReleaseCostSettled = guardSettled(() => gameManager.payReleaseCost());
	const useReleasePassSettled = guardSettled(() => gameManager.useReleasePass());

	/**
	 * What this table's package says about its bots: the board's own names for them, and the
	 * strengths they can play at. Filled when the package arrives.
	 */
	const tableBots = new TableBotSetup(() => gameClient.getTablePackage());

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
		onLeaveTable: () => confirmLeaveTable(gameId),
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
			isHost: () => amHost(),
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

	/**
	 * Tables asking for this player while they sit at another one. Read when the page starts and
	 * whenever one lands, never polled — an invitation is addressed to them personally, so it is
	 * worth saying once, and the room changing around them is not.
	 */
	const refreshMyInvitations = async (): Promise<void> => {
		const pending = parsePendingInvitations(await gameClient.getMyTableInvitations())
			// Not the table they are already sitting at, and not doors they knocked on: there is
			// nothing to answer about either.
			.filter(invitation => invitation.gameId !== gameId && !invitation.asked);
		tableView.showMyInvitations(
			pending.map(invitation => ({ gameId: invitation.gameId, from: invitation.invitedBy })));
	};

	// The table this page belongs to (docs/tables.md). It is shown whenever no match is running —
	// between two games, or on arriving at a table that has not started one — and the board takes
	// the page back when one starts. Deliberately NOT a separate page: chat and voice are mounted
	// here, and a navigation would drop the LiveKit connection and cut the conversation in half.
	tableView.init({
		t: (key, vars) => tSync(key, vars as Record<string, any> | undefined),
		isHost: () => amHost(),
		start: () => gameClient.startGame({ gameId, hostId: playerSession.playerId }),
		setContentLanguage: language => gameClient.setContentLanguage({
			gameId, hostId: playerSession.playerId, language,
		}),
		loadRules: () => gameClient.getTablePackage(),
		translateDom: element => void i18nBinder.applyI18n(element),
		saveRules: ruleValues => gameClient.setTableRules({
			gameId, hostId: playerSession.playerId, ruleValues,
		}),
		addBot: () => void tableBots.open({
			needsStrength: familyBotsHaveStrength(currentTable?.gameType),
			stillOffered: () => {
				const chair = document.getElementById('table-add-bot');
				return !!chair && !chair.closest('[hidden]') && !document.querySelector('dialog[open]');
			},
			onSlow: () => globalAnnounce(createAnnouncement('lobby.botOptionsLoading', {}), { instant: true }),
			onFailed: () => globalAnnounce(createAnnouncement('lobby.botOptionsFailed', {}), { instant: true }),
			show: strength => promptForBotName({
				t: (key, vars) => tSync(key, vars),
				// This board's own names when it declares any; the engine's theme-less list otherwise.
				rollName: current => randomBotName(key => tSync(key), current, tableBots.nameKeys),
				strength,
				initialStrength: tableBots.initialStrength,
				returnFocusTo: 'table-add-bot',
				show: options => dialogManager.show(options),
				close: () => dialogManager.close(),
				onSubmit: (name, elo) => {
					tableBots.rememberStrength(elo);
					void gameClient.addBot({ gameId, hostId: playerSession.playerId, name, elo });
				},
			}),
		}),
		removeBot: botId => gameClient.removeBot({
			gameId, hostId: playerSession.playerId, playerId: botId,
		}),
		backToLobby: () => { window.location.href = '/'; },
		abandon: () => confirmLeaveTable(gameId),
		deleteTable: () => confirmDeleteTable(gameId, playerSession),
		makeHost: id => gameClient.transferHost(id),
		// The same end screen the match raised, on demand. The once-guard is cleared first: it
		// exists to stop repeated state pushes re-opening a dismissed screen, not to stop a
		// player from asking to see the result again.
		showStandings: match => {
			resetEndScreen();
			showEndScreen(match, playerSession.playerId, {
				onDismissed: () => tableView.show({ focus: true }),
			});
		},
		announce: text => announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
		// A refused hub call carries its reason as a code; the table speaks the reason.
		explainError: error => {
			const code = parseHubErrorCode(error);
			return code ? translateServerError(code) : null;
		},
		copy: (text, buttonId) => copyToClipboard(text, buttonId),
		// Read at render time, not captured: the code is minted on the first authenticated join,
		// so the session may gain one after this page started.
		rejoinCode: () => GameSessionStore.getGame(gameId)?.rejoinCode ?? null,
		// Asking somebody at this table, by seat. The list of who is online is opt-in, so without
		// this a player who keeps to themselves there could never be asked by the people they
		// actually play with. The outcome is spoken through the game's own announcer rather than a
		// second live region.
		selfPlayerId: () => playerSession.playerId,
		// Friends who are connected and not already playing. The friends list says which of them
		// is at a joinable table; anybody NOT deep in a game is somebody who could come here.
		// Who is connected, visible to this player and open to an invitation — the server's answer,
		// not a filter applied here. It used to be "my accepted friends", which listed people who
		// were asleep and hid people who would gladly have come.
		invitablePlayers: () => gameClient.getInvitablePlayers(gameId),
		inviteMatchCount: count => tSync(touch ? 'table.inviteMatchesTouch' : 'table.inviteMatches', { count }),
		// An invitation to another table, answered from this one. Accepting LEAVES this table: the
		// lobby takes it from there with the code the server hands back, so there is one way into a
		// table rather than a second that would have to be kept in step with it.
		answerInvitation: async (inviteGameId: string, accept: boolean) => {
			const { outcome, inviteCode } = await gameClient.answerTableInvitation(inviteGameId, accept);
			const result = asInviteResult(outcome);
			announce(createAnnouncement('_raw', { text: inviteResultText(result, tSync) }),
				{ instant: true, afterInteraction: true });
			if (result === 'joining' && inviteCode) {
				// Leaving is a navigation, not a command: the lobby is where joining lives.
				// The lobby's own invite-link parameter, so this walks the join everybody else
				// walks rather than a second way in.
				window.location.href = `/?code=${encodeURIComponent(inviteCode)}`;
				return;
			}
			await refreshMyInvitations();
		},
		// Asking somebody to this table by public name, and answering whoever asks to be let in.
		// Both spoken through the game's own announcer rather than a second live region.
		invite: async (handle: string) => {
			const { outcome } = await gameClient.inviteToTable(gameId, handle);
			announce(createAnnouncement('_raw', {
				text: sendResultText(asSendInviteResult(outcome), handle, tSync),
			}), { instant: true, afterInteraction: true });
		},
		answerJoinRequest: async (handle: string, accept: boolean) => {
			const { outcome } = await gameClient.answerJoinRequest(gameId, handle, accept);
			announce(createAnnouncement('_raw', {
				text: tSync(outcome === 'ADMITTED'
					? 'table.joinRequestAdmitted'
					: outcome === 'DECLINED' ? 'table.joinRequestRefused' : 'table.inviteRefused',
					{ handle }),
			}), { instant: true, afterInteraction: true });
		},
		askToBeFriends: async (playerId: string) => {
			const result = await requestFriendAtTable(fetch, gameId, playerId);
			// tSync, not the local t: that one prefixes `game.` for the board's own strings, and
			// these belong to the table.
			announce(
				createAnnouncement('_raw', { text: tSync(`table.befriend_${result}`) }),
				{ instant: true, afterInteraction: true });
		},
	});

	// Team boards arrange themselves at the table too — the host places everyone before there is
	// a game to play. Its own module because the keyboard contract (roving members, per-person
	// action toolbars, focus put back where the player left it after every authoritative repaint)
	// is the hard part, not the markup.
	teamPanel.init(document.getElementById('table-team-panel'), {
		t: key => tSync(key),
		isHost: () => amHost(),
		teamName: index => teamDisplayName(index, (key, vars) => tSync(key, vars)),
		assign: (playerId, teamIndex) => gameClient.assignTeam({
			gameId, hostId: playerSession.playerId, playerId, teamIndex,
		}),
		fillAtRandom: () => gameClient.fillTeamsAtRandom({ gameId, hostId: playerSession.playerId }),
		announce: text => announce(createAnnouncement('_raw', { text }), { instant: true }),
		error: text => announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
	});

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
	onStep: () => playTokenHopSound(),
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
	const labelBuilder = (i: number) => {
	const s = gameBoard.getSquare(i);
	const labelParts: string[] = [s.name || `${t('square')} ${i + 1}`];
	// Purchase price (ownable squares) vs the tax to pay (non-ownable tax squares) are distinct
	// fields, so a tax is never announced as a price.
	if (s.price) labelParts.push(`${t('price')}: ${money(s.price)}`);
	else if (s.amount) labelParts.push(`${t('tax')}: ${money(s.amount)}`);
	// Prefer the group's name ("Bro System") for screen readers; else a real colour word; a raw
	// hex value (e.g. "#8a5a2b") is meaningless read aloud, so it is skipped entirely.
	// Pass the raw full-key translator (NOT the game.-prefixing `t`): the group name key is already
	// a full key (e.g. "groups.g1"); squareGroupLabel prefixes its own fixed labels.
	const groupLabel = squareGroupLabel(s, tSync, localizeColor);
	if (groupLabel) labelParts.push(groupLabel);
	if (s.ownerId) {
		const myId = gameManager.getMyPlayerId();
		if (s.ownerId === myId) {
		// This is my property. Owning the WHOLE colour group is what unlocks building
		// houses and doubles the bare rent, so surface it distinctly from owning a
		// single square in the group.
		if (ownsWholeColorGroup(gameManager.getSquares(), s.color, myId)) {
			labelParts.push(t('you_own_whole_group'));
		} else {
			labelParts.push(t('you_own_property'));
		}
		} else {
		// Property belongs to another player
		const owner = gameManager.getAllPlayers().find(p => p.id === s.ownerId);
		const ownerName = owner ? owner.name : String(s.ownerId);
		labelParts.push(t('property_of', { owner: ownerName }));
		}
		// Buildings and mortgage state (so screen-reader users hear them too).
		const hotels = s.bigBuildings ?? 0;
		const houses = s.smallBuildings ?? 0;
		if (hotels > 0) labelParts.push(t('hotel_label'));
		else if (houses > 0) labelParts.push(t('houses_count', { count: houses }));
		if (s.mortgaged) labelParts.push(t('mortgaged_label'));
	}
	let label = labelParts.join('. ') + `. ${t('square')} ${i + 1}.`;
	if (s.key === 'free_parking') {
		// Surface the accumulated Free Parking pot right on the corner square so a
		// screen-reader user hears it while arrow-navigating (it is otherwise only shown
		// in the board centre). Stays silent when empty / the house rule is off (pot 0).
		const pot = gameManager.getFreeParkingPot();
		if (pot > 0) label += ` ${t('free_parking_pot_label', { amount: i18nBinder.formatNumber(pot) })}`;
	}
	const playersHere = tokenAnimator.visiblePlayers(gameManager.getAllPlayers()).filter(p => p.position === i);
	if (playersHere.length > 0) {
		const playersList = playersHere.map(p => p.name).join(', ');
		label += ` ${t('players_label')}: ${playersList}.`;
	}
	return label;
	};

	// We don't render immediately - we wait for server data
	// Initial render happens in the gameStateUpdated handler

	// sound (same logic)
	let soundEnabled = false;
	let soundInitialized = false;
	let userInteractionDetected = false;

	const initSoundOnFirstInteraction = async () => {
	if (soundInitialized) return;
	soundInitialized = true;
	try {
		if (!soundManager.isSupported()) {
		console.debug('[sound] initSound: Web Audio API not supported');
		return;
		}
		console.debug('[sound] initSound: loading finger sound…');
		const loaded = await soundManager.loadSound('finger', 'assets/sounds/finger.ogg');
		if (loaded) {
		soundEnabled = true;
		// The travelling-token hop: a package MAY ship a themed `token.hop` cue (a car "vroom",
		// a die tap…); when it doesn't, we fall back to the client's built-in navigation
		// "finger" earcon so the hop is never silent. Honour the game-sound mute toggle and the
		// chosen volume, softened a touch since a hop fires repeatedly across a multi-square move.
		playTokenHopSound = () => {
			// Which cue (or none) is decided in audioGating; overlap keeps each hop
			// fire-and-forget so consecutive taps don't cut each other off — otherwise a fast
			// multi-square move blurs into fewer audible hops.
			switch (tokenHopCue({
			loaded: soundEnabled,
			muted: soundEvents.isMuted(),
			hasPackageCue: soundEvents.hasEvent('token.hop'),
			})) {
			case 'package':
				soundEvents.playEventOverlap('token.hop', 0.5);
				break;
			case 'fallback':
				playSound('finger', { volume: soundEvents.getVolume() * 0.5, overlap: true }).catch(() => {});
				break;
			case 'silent':
				break;
			}
		};
		}
		console.debug('[sound] initSound: finger loaded =', loaded, '| AudioContext =', soundManager.getAudioContextState());
		// Preload the game-event earcon pack from the server (decoding needs an
		// AudioContext, which browsers only unlock after this first gesture).
		console.debug('[sound] initSound: preloading earcon pack…');
		// In a package game, preload that game's bundled sounds (its token is the pack id);
		// otherwise the default pack. Known once the game state has arrived.
		await soundEvents.preload(gameManager.getCurrentGameState()?.packageToken ?? undefined);
		console.debug('[sound] initSound: earcon pack preloaded | AudioContext =', soundManager.getAudioContextState());
	} catch (e) { console.debug('[sound] initSound: error initializing sound', e); }
	};

	// The very FIRST user gesture (anywhere on the page) unlocks the AudioContext and must
	// preload the earcon pack — otherwise a player who rolls the dice with Enter without ever
	// arrow-navigating a square would never hear any game sound (the buffers stay unloaded).
	let audioWasInBackground = false;
	const keepAudioAwake = (e: Event) => {
	if (userInteractionDetected) {
		const repair = audioRepair(soundManager.getAudioContextState(), touch, audioWasInBackground);
		audioWasInBackground = false;
		if (repair === 'renew') soundManager.renew();
		else if (repair === 'resume') soundManager.unlock();
		return;
	}
	userInteractionDetected = true;
	console.debug('[sound] first interaction detected via', e.type);
	// Resume the AudioContext SYNCHRONOUSLY inside the gesture so browsers actually
	// unlock it (a deferred resume() after an await can be ignored, which delayed sound).
	soundManager.unlock();
	void initSoundOnFirstInteraction();
	};
	// Cover the gesture types iPadOS/iOS Safari may deliver first: a tap can surface as
	// pointerdown / touchstart / touchend / click depending on context, and keyboard players
	// get keydown. Any one of them unlocks, and later ones repair what the background broke.
	// Captured, because menus and dialogs keep some of these events to themselves.
	AUDIO_UNLOCK_EVENTS.forEach(event =>
	document.addEventListener(event, keepAudioAwake, { capture: true, passive: true }));

	// Browsers suspend a tab's AudioContext when it goes to the background. When a second
	// (in-private) window is open to simulate another player, only the focused tab keeps
	// audio "running" — the backgrounded one falls to "suspended" and its earcons go silent
	// until it regains focus, which looks like sound playing unpredictably in one window or
	// the other. Proactively resume the context whenever this page becomes visible/focused
	// again so earcons stay reliable across windows.
	const resumeAudioOnForeground = (reason: string) => {
	const state = soundManager.getAudioContextState();
	if (shouldResumeAudioContext(state)) {
		console.debug(`[sound] ${reason}: resuming AudioContext (was "${state}")`);
		soundManager.unlock();
	}
	};
	document.addEventListener('visibilitychange', () => {
	if (document.hidden) audioWasInBackground = true;
	else resumeAudioOnForeground('page visible');
	});
	window.addEventListener('focus', () => resumeAudioOnForeground('window focus'));

	gameBoard.onSquareSelected(async (_squareIndex, square) => {
	if (!soundInitialized && userInteractionDetected) await initSoundOnFirstInteraction();
	if (soundEnabled) {
		const panValue = (square.x / (GRID_SIZE - 1)) * 2 - 1;
		const pitchValue = 1.8 - (square.y / (GRID_SIZE - 1)) * 0.8;
		playSound('finger', { volume: 0.3, pan: panValue, pitch: pitchValue }).catch(() => {});
	}
	});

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

	// Build the list of my properties for the manage-properties dialog. A property
	// can be built on only when I own the full color group; the server enforces
	// the rest (even-build, building shortage, mortgaged neighbours, turn).
	function buildManageableProperties(): ManageablePropertyItem[] {
	const me = gameManager.getMyPlayer();
	if (!me) return [];
	return projectManageableProperties(gameManager.getSquares(), new Set(me.properties));
	}

	function openManageProperties(opener = board): void {
	if (managePropertiesDialog.isOpen()) return;
	managePropertiesDialog.open({
		getProperties: buildManageableProperties,
		onBuild: (i) => gameManager.build(i, 1),
		onSell: (i) => gameManager.sellBuildings(i, 1),
		onMortgage: (i) => gameManager.mortgageProperty(i),
		onUnmortgage: (i) => gameManager.unmortgageProperty(i),
		onClose: () => restoreActionFocus(opener),
		announce: (text) => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
	});
	}

	function openTradeBuilder(preselectedTargetId?: string): void {
	// Proposing a trade is turn-bound (server rule), so this is a no-op off-turn. The action
	// bar and players panel already hide the affordance; this also guards the global Ctrl+T
	// shortcut — speak a brief reason instead of opening a dialog the server would reject.
	if (!isMyTurn()) {
		globalAnnounce(createAnnouncement('game.not_your_turn', {}), { instant: true, afterInteraction: true });
		return;
	}
	const me = gameManager.getMyPlayer();
	if (!me) return;
	const others = gameManager.getAllPlayers().filter(p => p.id !== me.id);
	tradeDialog.openBuilder({
		myPlayer: me,
		others,
		squares: gameManager.getSquares(),
		preselectedTargetId,
		// Live reads so the builder's caps track the game while it's open (a partner who mortgages
		// to raise cash mid-build now shows the higher "request money" cap).
		getPlayers: () => gameManager.getAllPlayers(),
		getSquares: () => gameManager.getSquares(),
		onPropose: async (targetId, offered, requested) => {
		await gameManager.proposeTrade(targetId, offered, requested);
		}
	});
	}

	// True when it is the local player's turn (gates trade actions in the players panel).
	function isMyTurn(): boolean {
	const myId = gameManager.getMyPlayerId();
	return !!myId && gameManager.getCurrentGameState()?.currentTurn === myId;
	}

	// Open the read-only player-detail modal (money, position, holding, properties).
	function openPlayerDetail(playerId: string): void {
	const player = gameManager.getPlayer(playerId);
	if (!player) return;
	const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
		? document.activeElement : board;
	playerDetailDialog.open({
		getData: () => {
		const p = gameManager.getPlayer(playerId)!;
		const squares = gameManager.getSquares();
		return {
			name: p.name,
			// Resolve the board's own token name (its package nameKey, a full key) with a fallback, not
			// the removed game.token_* keys. Uses tSync (full keys), not the game-prefixed t.
			// Where the token IS the side played, the family's own lines already say it.
			tokenName: familySideRule(gameManager.getCurrentGameState()?.gameType) ? null
				: getTokenName(p.token, (key, fallback) => {
			const v = tSync(key);
			return v && v !== key ? v : (fallback ?? key);
			}),
			money: p.money,
			positionName: squares[p.position]?.name ?? '',
			held: !!p.isHeld,
			releasePasses: p.releasePasses ?? 0,
			isBankrupt: !!p.isBankrupt,
			properties: projectPlayerProperties(squares, p.properties),
			// A family that is not the property economy describes its own players: money,
			// board position and owned squares mean nothing in a game that has none of them.
			familyLines: playerDetailLines(gameManager.getCurrentGameState(), playerId, id => gameManager.getPlayer(id)),
		};
		},
		canProposeTrade: isMyTurn() && playerId !== gameManager.getMyPlayerId()
			&& familyHasTrades(gameManager.getCurrentGameState()?.gameType),
		onProposeTrade: () => openTradeBuilder(playerId),
		onClose: () => restoreActionFocus(opener),
		announce: (text) => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
	});
	}

	// Open the read-only property-info modal for a board square (colour, price, owner,
	// buildings, mortgage and rent table). Triggered by clicking a square or Shift+I.
	function openPropertyInfo(index: number, opener: HTMLElement): void {
	if (index < 0) return;
	const squares = gameManager.getSquares();
	if (!squares[index]) return;
	propertyInfoDialog.open({
		getData: () => projectPropertyInfo(
		gameManager.getSquares(),
		index,
		gameManager.getAllPlayers(),
		gameManager.getMyPlayerId() ?? undefined,
		)!,
		onClose: () => restoreActionFocus(opener),
		announce: (text) => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
	});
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
		content: `<p>${tSync('table.abandonConfirmMessage')}</p>`,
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
				announce(createAnnouncement('_raw', { text: tSync('table.abandonFailed') }), { instant: true, afterInteraction: true });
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
		content: `<p>${tSync('table.deleteConfirmMessage')}</p>`,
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
				announce(createAnnouncement('_raw', { text: tSync('table.abandonFailed') }), { instant: true, afterInteraction: true });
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
		case 'reenterAuction': reenterAuction(); break;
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
			turnCommands.busy('advance') || popupMenu.isOpen() || document.querySelector('dialog:modal') ||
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

	/** The key of a command; of its two directions, the forward one, which comes first. */
	function keyOf(command: string): string | undefined {
		return Object.keys(keyMap).find(key => (keyMap[key]?.cmd ?? keyMap[key]) === command);
	}

	/** The entries of these menus that a key of the keymap does as well. */
	const ITEM_COMMANDS: Readonly<Record<string, string>> = {
		turn: 'AnnounceTurn', players: 'FocusPlayers', identity: 'AnnounceMyStatus', money: 'AnnounceMyStatus',
		releasePasses: 'AnnounceCurrentPlayerReleasePasses', auction: 'AnnounceAuction', pot: 'AnnounceFreeParkingPot',
		bankBuildings: 'AnnounceBankBuildingInventory', focusMySquare: 'GoToMe', manageProperties: 'ManageProperties',
		nextOwned: 'OwnedNext', nextUnowned: 'UnownedNext', nextOccupied: 'NextOccupied',
		info: 'ShowPropertyInfo', buy: 'BuyProperty',
	};

	function withKeys(items: PopupMenuItem[]): PopupMenuItem[] {
		for (const item of items) {
			if (!item.shortcut && item.actionKey && ITEM_COMMANDS[item.actionKey]) item.shortcut = keyOf(ITEM_COMMANDS[item.actionKey]);
		}
		return items;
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

	const say = (text: string) => globalAnnounce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true });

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

	// Subscribe to server updates
	// A drawn card is a CONSEQUENCE of landing: its visual reveal must be paced to the token
	// hop just like rent/tax. The server pushes the `CardDrawn` SignalR event mid-action —
	// BEFORE the `GameEvents` batch that arms the announcement gate — so revealing it straight
	// from the 'cardDrawn' handler would flash the card before the token even moves. Instead we
	// stash it here and reveal it from the gated gameStateUpdated block below, which always runs
	// after the gate is armed and releases on settle.
	let pendingCardReveal: CardDrawnNotification | null = null;
	let packageI18nLoaded = false;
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
	reconcileModals(gs);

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
		content: message,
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
		content: t('reconnect_modal_failed'),
		});
	}
	});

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

	// === Helper function to compute group status message ===
	function computeGroupStatusMessage(squareIndex: number): string {
	const squares = gameManager.getSquares();
	// Pure builder (groupStatus.ts); package keys resolve top-level via tSync, app templates via t.
	return groupStatusMessage(squares[squareIndex], {
		squares,
		players: gameManager.getAllPlayers(),
		myId: gameManager.getMyPlayerId(),
		t,
		pkg: tSync,
	});
	}

	// === Property purchase (buy as a turn action) ===
	// Buying is no longer a blocking modal. When I land on an unowned property the
	// server records a pending purchase in the game state, which surfaces a "Buy"
	// action in the toolbar. Activating it opens a Yes/No confirmation showing the
	// group-ownership context; leaving it pending lets me mortgage/trade and buy
	// later, or end the turn to decline (auctioned if the house rule is enabled).
	//
	// The client state is server-authoritative and arrives over the network, so it
	// can lag behind a buy I just confirmed. While a buy for the current pending
	// purchase is in flight we refuse to open a second confirmation or send another
	// command, so a stray activation during the lag window can't trigger a
	// duplicate buy that the server rejects as NO_PENDING_PURCHASE.
	let buyInFlightSquare: number | null = null;
	function openBuyConfirm(opener = board): void {
	const gs = gameManager.getCurrentGameState();
	const myId = gameManager.getMyPlayerId();
	const pp = gs?.pendingPurchase ?? null;
	const me = gameManager.getMyPlayer();
	const decision = decideBuyConfirm({
		pendingPurchase: pp,
		myId,
		myMoney: me?.money ?? 0,
		inFlightSquare: buyInFlightSquare,
	});
	if (decision === 'cannotAfford') {
		// Reached via the keyboard shortcut while I can't afford it: speak the reason.
		globalAnnounce(createAnnouncement('game.actions.cannot_buy_no_money', {}), { instant: true, afterInteraction: true });
		return;
	}
	if (decision !== 'open' || !pp) return;

	const groupStatusMessage = computeGroupStatusMessage(pp.squareIndex);
	const localizedSquareName = gameManager.getSquares()[pp.squareIndex]?.name || pp.squareName;
	dialogManager.showBuyConfirm({
		squareName: localizedSquareName,
		price: pp.price,
		groupStatusMessage,
		onConfirm: async () => {
		buyInFlightSquare = pp.squareIndex;
		try {
			await gameManager.buyProperty(pp.squareIndex);
		} finally {
			buyInFlightSquare = null;
		}
		},
		onCancel: () => restoreActionFocus(opener),
	});
	}

	// === Blocking modals: live events + state reconciliation ===
	// The auction and trade modals are blocking operations the server persists in
	// the game state. Two paths drive them
	// through the SAME idempotent open/close helpers below:
	//   1. Live one-time events (auctionStarted, tradeProposed, …) — instant feedback in play.
	//   2. reconcileModals(state), run on every state update — the source of truth. On a
	//      reconnect the server resends the full state but never replays the one-time events,
	//      so this is what reopens the right modal (e.g. after a Ctrl+F5 mid-auction) and
	//      closes it once the operation clears.
	// Because both paths funnel through the guarded helpers, they never double-open or fight:
	// whichever runs first opens the modal, the other is a no-op.

	// Skip the countdown warning at the opening value; set when the auction modal opens.
	let lastAuctionWarnSecond = -1;
	// Which trade modal is open ('review' for the target, 'waiting' for the proposer), so the
	// reconciler never closes the proposer's BUILDER dialog (which is NOT state-driven). Null
	// when no review/waiting modal is open.
	let tradeModalMode: 'review' | 'waiting' | null = null;
	// State of the reconnection modal (null when not showing, otherwise the attempt state)
	let reconnectModalState: { state: 'connecting' | 'success' | 'failed'; attempt?: number; error?: string } | null = null;
	// Fingerprint of the pending race move the open dialog SHOWS. Content-keyed (not a mere
	// open/closed flag): a chained bonus replaces the pending move with NEW steps/options, and
	// the dialog must re-render for it — a boolean guard once left the previous roll's options
	// on screen while the voice asked to move the bonus steps.
	let raceChoiceKey: string | null = null;
	let busChoiceKey: string | null = null;
	let busChoiceOpenTimer: number | null = null;
	// Which trivia dialog is showing (judge setup / destination / answer / verdict) — keyed by
	// content so we only reopen (and re-announce) when the pending step actually changes.
	/** The trivia dialog currently on screen, as its reconcile key; null when none is. */
	let openTriviaDialogKey: string | null = null;
	// Grace before the choice dialog takes focus, so the screen reader finishes the roll
	// announcement ("sacas un 6") before the dialog entry interrupts it. Short: field
	// testing found a longer pause reads as a hang.
	const CHOICE_OPEN_DELAY_MS = 800;
	let choiceOpenTimer: number | null = null;
	/** Settled once the package's names exist: a page reloaded in the middle of a choice builds it from them. */
	let packageWords: Promise<void> = Promise.resolve();

	/** Open what the state asks for when its story has been told: the piece has arrived and its landing
	 *  is announced. By then the state may ask for something else. */
	function openWhenTold(stillWanted: () => boolean, open: () => void): void {
	const told = () => { if (stillWanted()) open(); };
	const queue = () => { if (announcementGate) announcementGate.deferVisual(told); else told(); };
	void packageWords.then(queue, queue);
	}

	function openChoiceSoon(open: () => void): void {
	cancelChoiceOpening();
	choiceOpenTimer = window.setTimeout(() => {
		choiceOpenTimer = null;
		open();
	}, CHOICE_OPEN_DELAY_MS);
	}

	/** A delayed choice must never open after it was answered. */
	function cancelChoiceOpening(): void {
	if (choiceOpenTimer !== null) window.clearTimeout(choiceOpenTimer);
	choiceOpenTimer = null;
	}

	/** What a dialog is about, inside it, where opening it cuts the line that told it. JAWS and NVDA have
	 *  heard that line and would hear it twice. */
	function reasonToRead(text: string): HTMLElement | undefined {
	if (!speechYieldsToFocus(document)) return undefined;
	const reason = document.createElement('p');
	reason.textContent = text;
	return reason;
	}
	// The auction has just opened where its description is not read: say its terms with the next state,
	// so that they follow the server's own line about it.
	let auctionTermsPending = false;

	// ── Idempotent open/close helpers (shared by the live events and reconcileModals) ──

	function openAuctionModal(d: AuctionModalData): void {
	if (auctionDialog.isOpen()) return;
	lastAuctionWarnSecond = d.secondsRemaining;
	const squareIndex = d.squareIndex;
	const localizedSquareName = gameManager.getSquares()[squareIndex]?.name || d.squareName;
	const myPlayer = gameManager.getMyPlayer();
	auctionDialog.open({
		squareIndex,
		squareName: localizedSquareName,
		currentBid: d.currentBid,
		highestBidderName: d.highestBidderName,
		leading: d.leading,
		secondsRemaining: d.secondsRemaining,
		playerMoney: myPlayer?.money ?? 0,
		onBid: async (amount: number) => { await gameManager.placeBid(squareIndex, amount); },
		onPass: () => gameManager.passAuction(squareIndex),
	});
	auctionTermsPending = speechYieldsToFocus(document);
	// The countdown clock ticks while I'm in the auction; it stops in closeAuctionModal.
	soundEvents.startLoop('auction.tick');
	}

	function closeAuctionModal(): void {
	auctionTermsPending = false;
	soundEvents.stopLoop('auction.tick');
	if (auctionDialog.isOpen()) quietly(() => auctionDialog.end());
	}

	// Get back INTO the auction I'm still part of. Driven from the action bar and a keyboard
	// shortcut, and what the player wants either way is FOCUS: the panel is non-modal, so
	// Escape parks focus on the board (minimizing it) and leaves it open, and a dialog that
	// opened while a modal one covered the page never got focus at all.
	//
	// So the already-open case is the NORMAL one, not the exception — and it used to be the
	// only case that could happen, which is why the control did nothing: openAuctionModal
	// returns immediately when the dialog is open, so it could only ever reopen a dialog that
	// wasn't there. Focus it instead, and keep openAuctionModal for the genuinely closed case
	// (dismissed for good), where desiredModal proves there is an auction left to rejoin.
	function reenterAuction(): void {
	if (auctionDialog.focus()) return;
	// getSquares() resolves every name to this player's language; the raw state carries the
	// board's canonical ones, which would show through in the trade review.
	const desired = desiredModal(gameManager.getCurrentGameState(), gameManager.getMyPlayerId(),
		Date.now(), gameManager.getSquares());
	if (desired.kind === 'auction') openAuctionModal(desired.data);
	}

	function openTradeReviewModal(d: TradeReviewModalData): void {
	if (tradeModalMode === 'review') return;
	const tradeId = d.tradeId;
	tradeDialog.openReview({
		initiatorName: d.initiatorName,
		offered: d.offered,
		requested: d.requested,
		// Live board squares so the review's valuation line counts mortgaged lots correctly.
		squares: gameManager.getSquares(),
		onAccept: async () => { await gameManager.respondToTrade(tradeId, true); },
		onDecline: async () => { await gameManager.respondToTrade(tradeId, false); }
	});
	tradeModalMode = 'review';
	}

	function openTradeWaitingModal(d: TradeWaitingModalData): void {
	if (tradeModalMode === 'waiting') return;
	const tradeId = d.tradeId;
	tradeDialog.openWaiting({
		targetName: d.targetName,
		onCancel: async () => { await gameManager.cancelTrade(tradeId); }
	});
	tradeModalMode = 'waiting';
	}

	function closeTradeModal(): void {
	if (tradeModalMode === null) return; // not a review/waiting modal (e.g. the builder)
	tradeModalMode = null;
	quietly(() => tradeDialog.close());
	}

	function openBusChoiceModal(data: BusChoiceModalData): void {
		const key = busChoiceKeyOf(data);
		if (busChoiceKey === key) return;
		busChoiceKey = key;
		if (busChoiceOpenTimer !== null) window.clearTimeout(busChoiceOpenTimer);
		const context = {
			fromPosition: data.fromPosition,
			squares: gameManager.getSquares(),
			players: gameManager.getAllPlayers(),
			myId: gameManager.getMyPlayerId(),
			t: (translationKey: string, vars?: Record<string, any>) => tSync(translationKey, vars),
		};
		const show = () => {
			busChoiceOpenTimer = null;
			dialogManager.showBusChoice({
				die1: data.die1,
				die2: data.die2,
				both: data.both,
				square1: busDestinationLabel(data.dest1.name, data.dest1.colorKey, data.die1, context, data.rent1),
				square2: busDestinationLabel(data.dest2.name, data.dest2.colorKey, data.die2, context, data.rent2),
				squareBoth: busDestinationLabel(data.destBoth.name, data.destBoth.colorKey, data.both, context, data.rentBoth),
				onChoice: choice => gameManager.busChoice(choice),
			});
		};
		// Let the server-authored roll and choice sentence begin before focus enters the picker.
		busChoiceOpenTimer = window.setTimeout(show, CHOICE_OPEN_DELAY_MS);
	}

	function closeBusChoiceModal(): void {
		if (busChoiceOpenTimer !== null) {
			window.clearTimeout(busChoiceOpenTimer);
			busChoiceOpenTimer = null;
		}
		if (busChoiceKey === null) return;
		busChoiceKey = null;
		dialogManager.closeNonModal();
	}

	// Reconcile the open modals against the authoritative state (the reconnect source of truth).
	/** Race family: the "which piece moves?" choice, driven purely by state (reopens on
	*  reconnect, closes when the server clears the pending move). */
	/**
	* Everything needed to voice a pending move's options, resolved against the MOVER's seat
	* (the actor's own, or their partner's once the actor finished — teams mode). Shared by
	* the choice dialog's buttons and the board's highlighted destination cells, so both
	* read the exact same text for the same option.
	*/
	function raceOptionDescriber(pending: PendingRaceMove) {
	const gs = gameManager.getCurrentGameState();
	const moverId = pending.moverId ?? pending.playerId;
	const mover = gameManager.getAllPlayers().find(p => p.id === moverId) ?? null;
	const own = (k: string, v?: Record<string, unknown>) => tSync(`game.${k}`, v);
	const words = moverId === pending.playerId ? own : partnerWords(own);
	const playerName = (id: string) => gameManager.getAllPlayers().find(p => p.id === id)?.name ?? id;
	const tokenName = mover ? getTokenName(mover.token, (key, fallback) => {
		const v = i18nBinder.tSync(key);
		return v && v !== key ? v : (fallback ?? key);
	}) : null;
	const pieceLabel = tokenName
		? (i: number) => tSync('game.race_option_piece_named', { token: tokenName, number: i + 1 })
		: undefined;
	const origin = (i: number) => (gs?.raceBoard && gs.race)
		? describePieceOrigin(gs.raceBoard, gs.race, moverId, i, words)
		: null;
	const moverSeatIdx = gs?.raceBoard && gs.race
		? gs.raceBoard.seats.findIndex(st => st.id === gs.race!.seats.find(x => x.playerId === moverId)?.seatId)
		: -1;
	const seatName = moverSeatIdx >= 0 ? seatDisplayName(gs!.raceBoard!, moverSeatIdx, k => i18nBinder.tSync(k)) : null;
	const label = (option: PendingRaceMove['options'][number]) => describeMoveOption(option, {
		t: words,
		playerName,
		pieceLabel,
		origin,
		pieceLocation: (idx) => {
		const piece = gs?.race?.seats.find(s => s.playerId === moverId)?.pieces[idx];
		return piece?.location as 'home' | 'circuit' | 'corridor' | 'goal' | undefined ?? null;
		},
		isSafeSquare: (square) => !!gs?.raceBoard?.safeSquares.includes(square),
	});
	return { moverId, seatName, label };
	}

	function openRaceChoiceModal(pending: PendingRaceMove): void {
	const key = raceChoiceKeyOf(pending);
	if (raceChoiceKey === key) return; // already showing exactly this choice
	// Options of an earlier choice would be answered against the new one.
	closeRaceChoiceModal();
	raceChoiceKey = key;
	openWhenTold(() => raceChoiceKey === key, () => {
		offerRaceMoves(pending);
		openChoiceSoon(() => renderRaceChoiceDialog(pending));
	});
	}

	function chooseRacePiece(pieceIndex: number): void {
	closeRaceChoiceModal();
	// A closed non-modal dialog drops the focus, so hand it back to the board.
	returnToBoard();
	void gameManager.moveRacePiece(pieceIndex);
	}

	function offerRaceMoves(pending: PendingRaceMove): void {
	// Highlight valid move destinations (direct manipulation — phase 2)
	const rb = ensureRaceBoard();
	const gs = gameManager.getCurrentGameState();
	const board = gs?.raceBoard;
	if (board && gs?.race) {
		// Each destination carries its option's spoken label, so exploring the board (touch
		// or arrows) reads the move exactly as its dialog button would.
		const { moverId, label } = raceOptionDescriber(pending);
		const moveOptions = pending.options.map(option => {
		const cursor: RaceCursor = option.toLocation === 'circuit'
			? { zone: 'circuit', square: option.toSquare }
			: { zone: 'seat', seatIndex: board.seats.findIndex(s => s.id === gs.race!.seats.find(x => x.playerId === moverId)?.seatId), cell: option.toSquare };
		return { cursor, pieceIndex: option.pieceIndex, label: label(option) };
		});
		rb.setMoveOptions(moveOptions, chooseRacePiece);
	}
	}

	function renderRaceChoiceDialog(pending: PendingRaceMove): void {
	// Labels, origins and the seat heading all speak about the MOVER's seat (the actor's
	// own, or their partner's once the actor finished — teams mode), via the same
	// describer the board's highlighted destinations use.
	const { seatName, label } = raceOptionDescriber(pending);
	dialogManager.show({
		title: seatName
		? tSync('game.race_choose_title_seat', { seat: seatName, steps: pending.steps })
		: tSync('game.race_choose_title', { steps: pending.steps }),
		className: 'dialog-race-choice',
		contentElement: reasonToRead(describeChoiceReason(pending, (k, v) => tSync(`game.${k}`, v))),
		// Non-modal: focus starts on the options but the player can leave to explore the
		// board (the choice needs the board!) and come back with Ctrl+F6 / Ctrl+D. Escape does
		// not dismiss it — the pending move is state-driven and must be resolved.
		modal: false,
		buttons: pending.options.map((option, i) => ({
		label: label(option),
		variant: i === 0 ? 'primary' as const : 'secondary' as const,
		action: () => chooseRacePiece(option.pieceIndex),
		})),
	});
	// Focus in the dialog and the board tell the same story: the option holding focus
	// gets a stronger ring on its destination square (sighted players see WHERE each
	// option lands while tabbing through them).
	const dialogButtons = document.querySelectorAll<HTMLButtonElement>(
		'dialog.dialog-race-choice[open] .dialog-buttons button');
	dialogButtons.forEach((btn, i) => {
		const option = pending.options[i];
		if (!option) return;
		btn.addEventListener('focus', () => ensureRaceBoard().setFocusedMoveOption(option.pieceIndex));
		// The dialog focused its first button BEFORE these listeners existed: reflect the
		// focus that is already there.
		if (document.activeElement === btn) ensureRaceBoard().setFocusedMoveOption(option.pieceIndex);
	});
	}

	function closeRaceChoiceModal(): void {
	if (raceChoiceKey === null) return;
	raceChoiceKey = null;
	cancelChoiceOpening();
	// Clear move highlights (direct manipulation — phase 2). Only if the race board was
	// ever built — never create it just to clear it.
	(familyViews.get('race') as RaceFamilyView | undefined)?.raceBoard.setMoveOptions(null, null);
	// If the player was inside the dialog when the server resolved the choice, put them
	// back on the board (a closed non-modal dialog drops focus to <body> otherwise).
	// When they were already exploring elsewhere, leave their focus alone.
	const dlg = document.querySelector('dialog[open][data-modal="false"]');
	const hadFocus = !!dlg && dlg.contains(document.activeElement);
	dialogManager.closeNonModal();
	if (hadFocus) returnToBoard();
	}

	// ── Trivia family: state-driven dialogs (judge setup → destination → answer → verdict) ──

	function openTriviaJudgeSetup(gs: GameState): void {
	dialogManager.show({
		title: tSync('game.trivia_pick_judge_title'),
		plainButtons: true,
		dismissable: false, // mandatory: closing it with Escape would strand the table before the game starts
		buttons: gs.players.map((p, i) => ({
		label: p.name,
		variant: i === 0 ? 'primary' as const : 'secondary' as const,
		action: () => { dialogManager.close(); openTriviaDialogKey = null; void gameManager.triviaChooseJudge(p.id); },
		})),
	});
	}

	function openTriviaMove(gs: GameState, landings: string[]): void {
	const board = gs.triviaBoard ?? null;
	const options = board ? clockwise(board, landings) : landings;
	const triviaBoard = (familyViews.get('trivia') as TriviaFamilyView | undefined)?.triviaBoard;
	const pick = (node: string): void => {
		cancelChoiceOpening();
		dialogManager.closeNonModal();
		triviaBoard?.setMoveOptions(null, null);
		openTriviaDialogKey = null;
		returnToBoard();
		// Arm the gate NOW (the move is a separate action from the roll): the landing announcement
		// and the question dialog then pace to the piece's walk, releasing when it arrives.
		announcementGate?.armForMove();
		void gameManager.triviaMove(node);
	};
	// Direct manipulation: highlight the legal landings on the board so the player can Escape the
	// (non-modal) dialog, cycle them with 'd', and press Enter on the one they want.
	triviaBoard?.setMoveOptions(options, pick);
	openChoiceSoon(() => dialogManager.show({
		title: tSync('game.trivia_choose_destination'),
		contentElement: reasonToRead(tSync('game.trivia_rolled_self', { value: gs.trivia?.pendingMove?.rolled })),
		modal: false,
		plainButtons: true,
		buttons: options.map((node, i) => ({
		label: triviaDestinationLabel(board, node, tSync),
		variant: i === 0 ? 'primary' as const : 'secondary' as const,
		action: () => pick(node),
		})),
	}));
	}

	function openTriviaAnswer(gs: GameState, q: TriviaPendingQuestion): void {
	const mode = gs.triviaRules?.answerMode ?? 'judge';
	const wedges = gs.trivia?.players.find(p => p.playerId === q.playerId)?.wedges ?? [];
	const context = reasonToRead(triviaQuestionContext(q, wedges, tSync));
	if (mode === 'choice') {
		dialogManager.show({
		title: triviaQuestionTitle(q, 'game.trivia_choice_title', tSync),
		contentElement: context,
		plainButtons: true,
		dismissable: false, // mandatory: you must answer, so Escape can't strand your own turn
		buttons: q.choices.map((choice, i) => ({
			label: choice,
			variant: i === 0 ? 'primary' as const : 'secondary' as const,
			action: () => { dialogManager.close(); openTriviaDialogKey = null; void gameManager.triviaAnswer(null, i); },
		})),
		});
		return;
	}
	const content = document.createElement('div');
	const label = document.createElement('label');
	label.textContent = tSync('game.trivia_answer_label');
	const input = document.createElement('input');
	input.type = 'text';
	input.autocomplete = 'off';
	if (context) {
		// The focus starts on the field, so what is at stake is heard with it.
		context.id = 'trivia-question-context';
		input.setAttribute('aria-describedby', context.id);
		content.appendChild(context);
	}
	label.appendChild(input);
	content.appendChild(label);
	const submit = (): void => {
		const value = input.value.trim();
		if (!value) {
		input.focus();
		say(tSync('serverErrors.TRIVIA_EMPTY_ANSWER'));
		return;
		}
		dialogManager.close();
		openTriviaDialogKey = null;
		void gameManager.triviaAnswer(value, -1);
	};
	input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
	// The QUESTION is the dialog TITLE — announced on open like every other dialog — and the
	// input takes focus directly (initialFocus) so NVDA reads the title then lands on the field,
	// with no 3-way focus bounce that left it stuck and silent before.
	dialogManager.show({
		title: triviaQuestionTitle(q, 'game.trivia_answer_title', tSync),
		contentElement: content,
		initialFocus: input,
		plainButtons: true,
		dismissable: false, // mandatory: you must answer, so Escape can't strand your own turn
		buttons: [{ label: tSync('game.trivia_answer_submit'), variant: 'primary' as const, action: submit }],
	});
	}

	function openTriviaJudge(gs: GameState, q: TriviaPendingQuestion): void {
	const content = document.createElement('div');
	const answererName = gs.players.find(p => p.id === q.playerId)?.name ?? '';
	// The lines come already ordered and worded (triviaDialogText): question, what was answered,
	// and the answer key when the pack ships one. The FIRST is emphasised — the judge can't rule
	// "right or wrong" without seeing what was asked, so it leads for the screen reader too.
	triviaJudgeLines(q, answererName, tSync).forEach((line, index) => {
		const paragraph = document.createElement('p');
		if (index === 0 && q.prompt) {
		paragraph.className = 'trivia-judge-question';
		const strong = document.createElement('strong');
		strong.textContent = line;
		paragraph.appendChild(strong);
		} else {
		paragraph.textContent = line;
		}
		content.appendChild(paragraph);
	});
	dialogManager.show({
		title: tSync('game.trivia_judge_title', { answer: q.submitted ?? '' }),
		contentElement: content,
		plainButtons: true,
		dismissable: false, // mandatory: the verdict is the only way forward — Núria's accidental Escape stalled the whole table
		buttons: [
		{ label: tSync('game.trivia_judge_correct'), variant: 'primary' as const, action: () => { dialogManager.close(); openTriviaDialogKey = null; void gameManager.triviaJudge(true); } },
		{ label: tSync('game.trivia_judge_wrong'), variant: 'secondary' as const, action: () => { dialogManager.close(); openTriviaDialogKey = null; void gameManager.triviaJudge(false); } },
		],
	});
	}

	function reconcileTriviaModals(gs: GameState | null | undefined, myId: string | null): void {
	// WHICH dialog is a pure decision (modalReconcile); this function only opens and closes.
	const desired = desiredTriviaDialog(gs, myId);
	const desiredKey = triviaDialogKeyOf(desired);
	const open: (() => void) | null = gs === null || gs === undefined ? null : {
		none: null,
		judgeSetup: () => openTriviaJudgeSetup(gs),
		move: () => openTriviaMove(gs, (desired as { options: string[] }).options),
		answer: () => openTriviaAnswer(gs, (desired as { question: TriviaPendingQuestion }).question),
		judge: () => openTriviaJudge(gs, (desired as { question: TriviaPendingQuestion }).question),
	}[desired.kind];

	if (desiredKey === openTriviaDialogKey) return;
	if (openTriviaDialogKey !== null) closeTriviaDialog(openTriviaDialogKey);
	openTriviaDialogKey = desiredKey;
	if (open) openWhenTold(() => openTriviaDialogKey === desiredKey, open);
	}

	// The destination picker is NON-modal (you can leave it to explore the board); the rest are
	// modal. Close each the right way, and clear the board's move highlights when leaving the picker.
	function closeTriviaDialog(key: string): void {
	if (key.startsWith('move:')) {
		cancelChoiceOpening();
		dialogManager.closeNonModal();
		(familyViews.get('trivia') as TriviaFamilyView | undefined)?.triviaBoard.setMoveOptions(null, null);
	} else {
		dialogManager.close();
	}
	}

	function reconcileModals(gs: GameState | null | undefined): void {
	const desired = desiredModal(gs, gameManager.getMyPlayerId(),
		Date.now(), gameManager.getSquares());

	// Race and Bus share the one non-modal choice surface; reconcile them as alternatives
	// so one closer can never dismiss the picker the other just opened.
	if (desired.kind === 'busChoice') {
		closeRaceChoiceModal();
		openBusChoiceModal(desired.data);
	} else {
		closeBusChoiceModal();
		if (desired.kind === 'raceChoice') openRaceChoiceModal(desired.data);
		else closeRaceChoiceModal();
	}

	if (desired.kind === 'auction') {
		openAuctionModal(desired.data);
		if (auctionTermsPending) {
			auctionTermsPending = false;
			announce(createAnnouncement('game.auction_terms', {
				seconds: desired.data.secondsRemaining, minimum: minimumBid(desired.data.currentBid), money: gameManager.getMyPlayer()?.money ?? 0,
			}));
		}
	}
	else closeAuctionModal();

	if (desired.kind === 'tradeReview') openTradeReviewModal(desired.data);
	else if (desired.kind === 'tradeWaiting') openTradeWaitingModal(desired.data);
	else closeTradeModal();

	reconcileTriviaModals(gs, gameManager.getMyPlayerId());
	}

	// ── Live events (instant feedback; the reconciler covers reconnect) ──

	gameManager.on('auctionStarted', (data) => {
	openAuctionModal({
		squareIndex: data.squareIndex,
		squareName: data.squareName,
		currentBid: 0,
		highestBidderName: null,
		leading: false,
		secondsRemaining: data.bidTimeoutSeconds,
	});
	});

	gameManager.on('auctionEnded', () => {
	// The server announces the result by voice; we just close the modal (which restores focus).
	// A client that was still bidding when the gavel fell hears the clock stop with a final
	// ding; one who already passed (modal closed, clock stopped) stays silent.
	const wasBidding = auctionDialog.isOpen();
	closeAuctionModal();
	if (wasBidding) soundEvents.playEvent('auction.end');
	});

	gameManager.on('bidPlaced', (data) => {
	const myPlayer = gameManager.getMyPlayer();
	auctionDialog.update({
		secondsRemaining: data.bidTimeoutSeconds,
		currentBid: data.amount,
		highestBidderName: data.bidderName,
		leading: data.isMe,
		playerMoney: myPlayer?.money ?? 0
	});
	});

	gameManager.on('auctionTimerTick', (data) => {
	const myPlayer = gameManager.getMyPlayer();
	auctionDialog.update({
		secondsRemaining: data.secondsRemaining,
		currentBid: data.currentBid,
		highestBidderName: data.highestBidderName ?? null,
		leading: !!data.highestBidderId && data.highestBidderId === gameManager.getMyPlayerId(),
		playerMoney: myPlayer?.money ?? 0
	});

	// Voice the countdown at thresholds, only while this client is still bidding.
	const warn = nextAuctionWarning(data.secondsRemaining, lastAuctionWarnSecond);
	lastAuctionWarnSecond = warn.lastWarned;
	if (warn.announce && auctionDialog.isOpen()) {
		announce(createAnnouncement('game.auction_seconds_left', { seconds: data.secondsRemaining }));
	}
	});

	// A trade was proposed. The server voices it; we open the right modal: the target reviews
	// the offer, the proposer waits (frozen) with the option to cancel. Other players see nothing.
	gameManager.on('tradeProposed', (data) => {
	if (data.isForMe) {
		openTradeReviewModal({
		tradeId: data.tradeId,
		initiatorName: data.initiatorName,
		offered: data.offered,
		requested: data.requested,
		});
	} else if (data.isMine) {
		openTradeWaitingModal({ tradeId: data.tradeId, targetName: data.targetName });
	}
	});

	// A trade was resolved (accepted / declined / cancelled). The server announces the outcome;
	// we just dismiss any open trade modal for the two parties and restore focus to the board.
	gameManager.on('tradeResolved', (data) => {
	if (data.involvesMe) closeTradeModal();
	});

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
	if (leavingTable) return; // whoever ended it is already on the way out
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

	// ── The table, between matches ────────────────────────────────────────────
	/**
	 * Fetch the board's words and guide while the table is still waiting. A match no longer begins
	 * with a page load, so a game's first announcements can now be spoken before its package would
	 * have arrived — the bank reporting its stock in the engine's generic nouns instead of the
	 * board's, or F1 opening an empty guide. The table knows which package it is about to play, so
	 * the game's voice is ready before the game is.
	 */
	const preloadTablePackage = (packageToken: string | null | undefined): void => {
		if (!packageToken) return;
		if (packageI18nLoaded) {
			// A page that began inside a match took the board's words from the game state and never
			// asked for its package, but the table is about to need what it says about its bots.
			if (!tableBots.ready) {
				void tableBots.load().catch(error => console.error('Could not load the bot options:', error));
			}
			return;
		}
		packageI18nLoaded = true;
		// The package FIRST, and through the hub: it carries the board's pieces (which only the
		// package knows, and which a table cannot read off a game state it does not have), and
		// asking re-stages the package when the process no longer holds it. Its translations and
		// guide are served by token, so they can only be fetched once that has happened — after a
		// server restart the table otherwise named every piece by its raw id.
		void tableBots.load()
			.then(pkg => {
				if (pkg?.tokens) setPackageTokens(pkg.tokens);
				return loadPackageAssets(packageToken);
			})
			.then(() => {
				void i18nBinder.applyI18n();
				// applyI18n only reaches `data-i18n` markup, and the roster is built imperatively:
				// rebuild it now that the package's own words exist.
				if (currentTable) applyTable(currentTable);
			})
			.catch(error => console.error('Could not load the table package:', error));
	};

	// Arriving at a table with no match running: the server answers an authenticated join with
	// the roster instead of a state. Focus is NOT moved — this is where the page starts, and the
	// startup flow already decides what to read first.
	/** One authoritative table document, applied to everything the table is made of. */
	let currentTable: GameInfo | null = null;
	const applyTable = (table: GameInfo): void => {
		currentTable = table;
		// Who holds the sceptre is the table's to say, not this browser's.
		hostId = table.hostId ?? hostId;
		tableView.setTable(table);
		teamPanel.render(table);
		// Voice belongs to the TABLE, so its switch is read from the table document. The game
		// state that used to carry it simply does not exist between matches, which left the panel
		// believing the room was closed at the very moment a group most wants to talk.
		voicePanel.setGameEnabled(!!table.voiceChatEnabled);
		// Its settings can be looked at before there is a match.
		tableGame = table.gameType ?? undefined;
	};

	/** The table of a match that just ended, while its last move is still being told. */
	let endedTable: GameInfo | null = null;

	/** Hand the page to the table: its own controls in, the match's out. */
	const enterTableView = (table: GameInfo, options: { focus?: boolean } = {}): void => {
		applyTable(table);
		// The dice button lives in the page HEADER, outside the board's layout, so hiding the
		// board never hid it: at a table it sat there answering "it is not your turn" — at a
		// table where nobody has a turn at all. Every game state sets its visibility again.
		diceControl.setVisible(false);
		tableView.show(options);
		preloadTablePackage(table.packageToken);
	};

	gameClient.on('lobbyState', table => {
		// This is the page's answer to "what is here?", so the table takes the keyboard — but only
		// if nothing else holds it. On a reconnection mid-conversation the player is somewhere on
		// purpose (the chat box, the voice roster) and must not be yanked out of it.
		const nobodyHasFocus = !document.activeElement || document.activeElement === document.body;
		enterTableView(table, { focus: nobodyHasFocus });
		// The board is not what this page is showing, so nothing may claim it later either.
		focusGameOnNextState = false;
	});
	// Someone arrived or left, the host changed the shared deck or moved somebody between teams.
	gameClient.on('lobbyUpdated', table => {
		if (endedTable) endedTable = table;
		if (!tableView.isVisible()) return;
		applyTable(table);
	});
	// Somebody asking this player to THEIR table while this one is open. Said once, and added to
	// the region only they can see; it never takes the keyboard out of their hands mid-turn.
	gameClient.on('tableInvitation', () => {
		announce(createAnnouncement('_raw', { text: tSync('lobby.invites.arrived') }),
			{ instant: true });
		void refreshMyInvitations();
	});
	gameClient.on('joinRequestAccepted', (data: unknown) => {
		const code = (data as { inviteCode?: unknown } | null)?.inviteCode;
		if (typeof code === 'string' && code.length > 0) {
			window.location.href = `/?code=${encodeURIComponent(code)}`;
		}
	});
	// Read once the hub is up: the page and the connection settle in no particular order.
	gameClient.on('connected', () => void refreshMyInvitations());
	void refreshMyInvitations();
	// Somebody gave up their seat. The roster repaint is silent, so the table is told — including
	// who is holding the sceptre now, which is the part that changes what people can do.
	gameClient.on('playerLeftTable', data => {
		announce(createAnnouncement('_raw', {
			text: tSync('table.playerLeft').replace('{{name}}', data.playerName),
		}), { instant: true });
		if (data.newHostId) {
			hostId = data.newHostId;
			announce(createAnnouncement('_raw', {
				text: tSync('table.hostChanged').replace('{{name}}', data.newHostName ?? ''),
			}), { instant: true });
			if (currentTable) applyTable(currentTable);
		}
	});
	gameClient.on('hostChanged', data => {
		hostId = data.hostId;
		announce(createAnnouncement('_raw', {
			text: tSync('table.hostChanged').replace('{{name}}', data.hostName ?? ''),
		}), { instant: true });
		if (currentTable) applyTable(currentTable);
	});
	// A team move is silent in the repaint that carries it, so the table is told out loud.
	gameClient.on('teamAssigned', data => teamPanel.announceAssigned(data));
	gameClient.on('teamsFilled', () => teamPanel.announceFilled(currentTable));
	// The shared deck belongs to the whole table, so a change is spoken to everyone — not only
	// seen by whoever happens to be looking at the picker.
	gameClient.on('contentLanguageChanged', data => announce(createAnnouncement('_raw', {
		text: tSync('lobby.contentLanguageChanged')
			.replace('{{language}}', contentLanguageName(data.language, key => tSync(key))),
	}), { instant: true }));
	// The match is over and its table is back at rest. The table is revealed BEHIND the end screen,
	// so dismissing the dialog lands on it rather than on an empty board. It waits, as the end screen
	// does, for the last move to be seen and told; the server sends this right after the final state.
	gameClient.on('matchEnded', table => {
		endedTable = table;
		const revealTable = (): void => {
			if (endedTable) enterTableView(endedTable);
			endedTable = null;
		};
		void gameManager.whenCaughtUp().then(() => {
			if (announcementGate) announcementGate.deferVisual(revealTable);
			else revealTable();
		});
	});
	// The host started the next one: the board takes the page back, and the end screen of the
	// PREVIOUS match is forgotten so this one can raise its own.
	gameClient.on('gameStarted', () => {
		endedTable = null;
		resetEndScreen();
		tableView.hide();
		// Focus must ENTER the game, exactly as it does on a fresh page load. It is claimed on the
		// first state rather than here: the family's home surface (a card family's hand) is built
		// from that state, and focusing the board container before it exists would leave a keyboard
		// player parked outside their own hand.
		focusGameOnNextState = true;
	});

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
	const shortcutOptions = (): ShortcutOptions => {
		const family = tableGame ?? 'property';
		// Card families have no spatial board: they hide the movement/dice/economy keymap
		// rows and the "0–9 jump to a square" row, and add their own hand/status keys (which
		// live outside keymap.json). A board family's own keys, if any, are added the same way.
		const hiddenCommands = hiddenHelpCommands(family);
		if (!voicePanel.isAvailable()) {
			hiddenCommands.add('ToggleVoicePanel');
			hiddenCommands.add('ToggleVoiceMute');
			hiddenCommands.add('AnnounceVoiceSpeakers');
		}
		return {
			hiddenCommands,
			// Bindings tagged with another family (e.g. "s" = route landmarks, family "race")
			// are inert here — and their letters may be shadowed by package group keys — so
			// their rows don't belong in this game's help.
			activeFamily: family,
			// The card families' hand/status keys live outside keymap.json; the active board
			// is their single source of truth (it declares them where it routes them).
			extraShortcuts: currentFamilyView()?.helpShortcuts?.() ?? [],
			showNumberNav: hasNumberedSquares(family),
			beforeMatch: !matchStarted() && family !== 'property',
		};
	};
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
		showSoundUnlock = initSoundUnlock(appToolbar, unlockSound);
		soundManager.setOnStateChange(refreshSoundUnlock);
		refreshSoundUnlock();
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
	reenterAuction,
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
