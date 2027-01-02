// gameManager.ts - Server-authoritative state manager
import { parseHubErrorCode } from './lobby/ui.js';
import { gameClient } from './gameClient.js';
import type { AnnouncementEvent } from './gameClient.js';
import type { AnnounceFn } from './announcer.js';
import { commitAnnouncerBeforeState } from './announcer.js';
import type { CardDrawnNotification } from './models.js';
import type { CategoriesEntry, CategoriesRuling, GameCommand, GameState, Player, WireGameState, Square, CommandResponse, PropertyMortgagedResponse, BuildingsSoldResponse, BuildingBuiltResponse, TradeSideDto } from './models.js';
import { translateServerErrorSync, i18nBinder } from './i18nBinder.js';
import { touchWording } from './browserCapabilities.js';
import { resolveSquareName } from './localizeSquare.js';
import { GameSessionStore, reconcileRejoinCode } from './sessionUtils.js';
import { createCommandRegistry, createAnnouncement } from './commands/registry.js';
import type { CommandContext } from './commands/registry.js';
import { TurnSequencer } from './turnSequencer.js';
import { MatchContentCache } from './matchContent.js';
import { localHandChanged, localHandLostCard } from './cardHandState.js';

export interface AuctionStartedData {
	squareIndex: number;
	squareName: string;
	startingPrice: number;
	initiatorPlayerId: string;
	initiatorPlayerName: string;
	bidTimeoutSeconds: number;
}

export interface BidPlacedData {
	squareIndex: number;
	squareName: string;
	bidderId: string;
	bidderName: string;
	amount: number;
	bidTimeoutSeconds: number;
	isMe: boolean;
}

export interface AuctionPassedData {
	squareIndex: number;
	playerId: string;
	playerName: string;
	remainingBidders: number;
	isMe: boolean;
}

export interface AuctionEndedData {
	squareIndex: number;
	squareName: string;
	winnerId?: string;
	winnerName?: string;
	winningBid?: number;
	propertySold: boolean;
	isWinner: boolean;
}

export interface TradeProposedData {
	tradeId: string;
	initiatorId: string;
	initiatorName: string;
	targetId: string;
	targetName: string;
	offered: TradeSideDto;
	requested: TradeSideDto;
	/** True when I am the target who must accept or decline. */
	isForMe: boolean;
	/** True when I am the one who proposed it. */
	isMine: boolean;
}

export interface TradeResolvedData {
	tradeId: string;
	outcome: 'accepted' | 'declined' | 'cancelled';
	initiatorId: string;
	targetId: string;
	/** True when I was a party to the trade (initiator or target). */
	involvesMe: boolean;
}

export interface GameManagerEvents {
	'gameStateUpdated': GameState;
	/**
	 * The join ack answered whether this player has a re-entry code to keep. Null is a real
	 * answer, not silence: a signed-in player is deliberately not given one (the server decides —
	 * GameHub.RejoinCodeToShow), and the panel showing a stale one has to clear.
	 */
	'rejoinCodeAvailable': string | null;
	'connectionStatusChanged': { status: 'connected' | 'reconnecting' | 'disconnected' };
	'reconnectionAttempt': { state: 'connecting' | 'success' | 'failed'; attempt?: number; error?: string };
	'turnChanged': { playerId: string };
	'diceRolled': { playerId: string; die1: number; die2: number; isDoubles?: boolean; bonusDie?: string; bonusDieValue?: number; isMe?: boolean };
	'auctionStarted': AuctionStartedData;
	'bidPlaced': BidPlacedData;
	'auctionPassed': AuctionPassedData;
	'auctionEnded': AuctionEndedData;
	'auctionTimerTick': { squareIndex: number; secondsRemaining: number; currentBid: number; highestBidderId?: string; highestBidderName?: string };
	'roundClockTick': { secondsRemaining: number };
	// Debt & Bankruptcy events
	'propertyMortgaged': PropertyMortgagedResponse;
	'propertyUnmortgaged': any;
	'housesSold': BuildingsSoldResponse;
	'houseBuilt': BuildingBuiltResponse;
	// Trading
	'tradeProposed': TradeProposedData;
	'tradeResolved': TradeResolvedData;
	// Card reveal (the card decks)
	'cardDrawn': CardDrawnNotification;
	// A server-side validation error (e.g. an illegal action). Surfaced both
	// audibly (ARIA live) and visually (non-intrusive notification) so sighted
	// and screen-reader players alike learn WHY their action was rejected.
	'serverError': { code: string; message: string };
}

/**
 * Build the spoken + visual feedback for a server error code. Pure (translator is
 * injected) so it can be unit-tested without i18next/DOM.
 *
 * `announceKey` feeds the ARIA live region (screen readers); `visualMessage` is the
 * already-translated text for the non-intrusive notification (sighted players).
 *
 * Several refusals share one code, and the handler names the reason with a `game.*` key in the
 * message. When this client knows that key it is said instead of the general text of the code.
 */
export function buildServerErrorFeedback(
	code: string | undefined,
	fallbackMessage: string | undefined,
	translateCode: (c: string) => string,
	translateKey: (key: string) => string,
): { code: string; announceKey: string; visualMessage: string } {
	const errorCode = code || fallbackMessage || 'UNKNOWN_ERROR';
	if (fallbackMessage?.startsWith('game.')) {
		const reason = translateKey(fallbackMessage);
		if (reason !== fallbackMessage) return { code: errorCode, announceKey: fallbackMessage, visualMessage: reason };
	}
	return {
		code: errorCode,
		announceKey: 'serverErrors.' + errorCode,
		visualMessage: translateCode(errorCode),
	};
}

/**
 * The state a CONSEQUENCE read (Free Parking pot, debt indicator) should use: the revealed
 * `presentation` state if the player has one, else the authoritative one. Pure so the precedence
 * — presentation wins mid-animation, authoritative before the first reveal — is unit-testable in
 * isolation from the announcement gate that advances it.
 */
export function pickConsequenceState(
	presentation: GameState | null,
	authoritative: GameState | null
): GameState | null {
	return presentation ?? authoritative;
}

export class GameManager {
	private eventHandlers = new Map<keyof GameManagerEvents, ((data: any) => void)[]>();
	private GameState: GameState | null = null;
	// Presentation state: the last state whose CONSEQUENCES the player has actually SEEN land (paced
	// to the token hop by the announcement gate). Consequence READS — the Free Parking pot, the debt
	// indicator — use this instead of the authoritative GameState, so a query fired mid-animation
	// shows what has been revealed, not the future the server already knows. Advanced by
	// revealPresentation() from the SAME deferVisual that paces the consequence renders, so its
	// timing (token settle, or immediate when nothing animates) is identical. Logic (available
	// actions, legality, sending commands) keeps reading the authoritative GameState.
	private PresentationState: GameState | null = null;
	private announce: AnnounceFn | null = null;
	// A command response can prime the announcement gate before its state segment plays.
	private armForMove: () => void = () => {};
	private myPlayerId: string | null = null;
	/** This player's re-entry code, delivered privately on every authenticated join. */
	private myRejoinCode: string | null = null;

	// Token-animation probe; app.ts injects the real one so the sequencer can pace a
	// compound move's segments to the hop. Defaults to "never animating" (apply at once).
	private animationProbe: () => boolean = () => false;

	// The content of the match being played (boards, decks, rules, static squares). The server
	// sends it once per match; every state is completed from it before anything downstream sees it.
	private readonly matchContent = new MatchContentCache();

	// Serializes a compound move's segments to token-hop completion: each segment's
	// announcements + state play, the
	// hop runs, then the next segment follows. A single-segment action plays immediately.
	private readonly turnSequencer = new TurnSequencer({
		// The usual case composes at once, in the same task. Only a state whose content this client
		// does not hold (a page opened mid-match, a start message missed) waits for a fetch.
		resolveState: (wire) => this.matchContent.compose(wire) ?? this.fetchContentFor(wire),
		deliverEvents: (events) => {
			// My OWN action's story must WIN over the focus-change reading the screen
			// reader does when the played card leaves the hand (live-play: hearing the
			// next card's name before your own move was tedious). A batch containing any
			// line I authored goes out assertive; everyone else's stays polite.
			const myId = this.getMyPlayerId();
			const mine = myId !== null && events.some(event => event.vars?.actorId === myId);
			for (const event of events) this.announce?.(event, mine ? { assertive: true } : undefined);
		},
		// SignalR already sends GameEvents before GameStateChanged, but the sequencer used to
		// buffer both and write the live region in the SAME task that repainted the hand. NVDA
		// could process the resulting focus/list mutation first. Commit the audible batch and
		// give the accessibility tree its own timer turn before any state-driven DOM mutation.
		beforeApplyState: (_events, state) => commitAnnouncerBeforeState({
			paceChangingHand: localHandChanged(this.GameState, state, this.getMyPlayerId()),
			cardLeavesHand: localHandLostCard(this.GameState, state, this.getMyPlayerId()),
			movesFocus: !this.GameState?.roundBreak !== !state.roundBreak,
		}),
		applyState: (state) => {
			this.GameState = state;
			this.emit('gameStateUpdated', state);
		},
		isAnimating: () => this.animationProbe(),
	});

	// Command handler registry (OCP)
	private commandRegistry = createCommandRegistry();

	// Credentials of the last authenticated join, so a transport-level reconnection can
	// re-join on its own (the new connection is a stranger to the server until it does).
	private lastAuthJoin: { gameId: string; playerId: string; playerSecretId: string } | null = null;

	constructor() {
		this.setupEventHandlers();
	}

	private setupEventHandlers(): void {
		gameClient.on('connected', () => {
			this.emit('connectionStatusChanged', { status: 'connected' });
		});

		gameClient.on('disconnected', () => {
			this.emit('connectionStatusChanged', { status: 'disconnected' });
		});

		gameClient.on('reconnecting', () => {
			this.emit('connectionStatusChanged', { status: 'reconnecting' });
		});

		gameClient.on('reconnected', () => {
			this.emit('connectionStatusChanged', { status: 'connected' });
			void this.rejoinAfterReconnect();
		});

		gameClient.on('connectionError', (error: Error) => {
			this.announce?.(createAnnouncement('game.connection_error', { message: error.message }));
		});

		gameClient.on('gameCreated', (response) => {
			this.announce?.(createAnnouncement('game.game_created', { gameId: response.gameId }));
		});

		gameClient.on('gameJoined', (data) => {
			// The board ack ANSWERS whether this player has a RE-ENTRY code (the account-less
			// recovery key): surface it for the connection panel and keep the saved session in
			// step. A signed-in player is given none, so null is an answer and not silence.
			const rejoinCode = data?.rejoinCode ?? null;
			const gameId = data?.gameId;
			this.myRejoinCode = rejoinCode;
			// The server's answer is authoritative in BOTH directions (see reconcileRejoinCode).
			if (gameId) {
				const updated = reconcileRejoinCode(GameSessionStore.getGame(gameId), rejoinCode);
				if (updated) GameSessionStore.saveGame(updated);
			}
			// The ack arrives AFTER the state snapshot: tell the UI directly, or the
			// connection panel would only learn the code on the next state push.
			this.emit('rejoinCodeAvailable', rejoinCode);
			// No client-side "joined" line: the SERVER owns the entry voice (it announces
			// the reconnection transition) — a second line here just echoed it.
		});

		gameClient.on('gameStarted', () => {
			this.announce?.(createAnnouncement('game.game_has_started', {}));
		});

		// Sent once when a match starts, right before its first state, so that state composes
		// without a round trip. A rematch's content simply replaces the last match's.
		gameClient.on('matchContent', (message) => {
			this.matchContent.store(message);
		});

		gameClient.on('gameStateChanged', (gameState) => {
			// Route through the sequencer: it closes the current segment (pairing this state
			// with the events buffered since the last one) and applies it once the previous
			// segment's token hop has settled. A single-segment action applies immediately.
			this.turnSequencer.enqueueState(gameState);
		});

		// `lobbyState` is NOT announced from here. It used to say "Waiting to start. Status:
		// {{status}}" with the server's raw enum poured straight in — "Estado: WaitingForPlayers",
		// untranslated in every language, on every reload of a table at rest (live report). The
		// table view is what answers this question now, in a line written for whoever is reading
		// it (host or guest), with the reading position placed on its heading. See app.ts.

		gameClient.on('commandResponse', (response: CommandResponse) => {
			this.handleCommandResponse(response);
		});

		gameClient.on('error', (error: any) => {
			// SignalR "Error" messages arrive as a bare error-code string.
			this.reportServerError(typeof error === 'string' ? error : error?.message);
		});

		// Server game events arrive as one ordered batch per action (AnnouncementEvent[]).
		// We buffer them in the sequencer; they pair with the NEXT state into one segment and
		// are handed to announce() in order when that segment plays (the announcer coalesces
		// the burst into a single utterance and the sound layer fires each earcon). The
		// server already personalizes by audience (the acting player gets the first-person
		// "_self" lines), so the client just plays whatever arrives, in order.
		gameClient.on('gameEvents', (events: AnnouncementEvent[]) => {
			this.turnSequencer.enqueueEvents(events);
		});

		// Auction timer ticks from server
		gameClient.on('auctionTimerTick', (data) => {
			this.emit('auctionTimerTick' as keyof GameManagerEvents, data);
		});

		gameClient.on('roundClockTick', data => {
			this.emit('roundClockTick', data);
		});

		// Card drawn (the card decks) - drives the visual reveal
		gameClient.on('cardDrawn', (data) => {
			this.emit('cardDrawn', data);
		});
	}

	/**
	 * A state arrived naming content this client does not hold: ask for the running match's.
	 * Null drops the state — the answer is another match's content (a rematch began; its own
	 * state follows and now composes), or there is no answer (the match is over, or the
	 * connection went: the table message or the re-join says where this player is).
	 */
	private async fetchContentFor(wire: WireGameState): Promise<GameState | null> {
		try {
			const message = await gameClient.getMatchContent();
			if (!message) return null;
			this.matchContent.store(message);
			return this.matchContent.compose(wire);
		} catch (error) {
			// A connection that went takes its pending calls with it, and the re-join brings a
			// fresh state. A call the hub REFUSED (it answers with a code) brings nothing: say so, or the
			// board would sit on its loading message with no word of why.
			const refusal = parseHubErrorCode(error);
			if (refusal) this.reportServerError(refusal);
			return null;
		}
	}

	/**
	 * Creates the context object for command handlers
	 */
	private createCommandContext(): CommandContext {
		// The literal below exposes LIVE getters onto this manager; aliasing is how they reach
		// it from inside the object.
		// eslint-disable-next-line @typescript-eslint/no-this-alias
		const manager = this;
		return {
			// Live getter, NOT a snapshot: a handler that reads `gameState` from a deferred
			// callback (e.g. DiceRolledHandler's 600 ms turn-indicator refresh) must see the
			// CURRENT authoritative state, not the one captured when the response arrived.
			// Otherwise a stale snapshot can resurrect already-cleared state and reopen a
			// state-driven dialog after the operation has already completed.
			get gameState() { return manager.GameState; },
			myPlayerId: this.myPlayerId,
			announce: (event) => this.announce?.(event),
			emit: (event, data) => this.emit(event as keyof GameManagerEvents, data),
			armForMove: () => this.armForMove()
		};
	}

	/**
	 * Delegates command response handling to the appropriate handler via registry.
	 * Following OCP: new response types = new handlers, no modification here.
	 */
	private handleCommandResponse(response: CommandResponse): void {
		if (!response.type) {
			console.warn('CommandResponse without type:', response);
			return;
		}

		// Command-validation errors are cross-cutting: there is no per-type visual
		// handler for them. Surface them to BOTH sighted and screen-reader players
		// instead of swallowing them silently in an "unhandled type" log.
		if (response.type === 'ERROR') {
			this.reportServerError(response.code, response.message);
			return;
		}

		const context = this.createCommandContext();
		const handled = this.commandRegistry.dispatch(response, context);

		if (!handled) {
			console.debug(`Unhandled command response type: ${response.type}`);
		}
	}

	/**
	 * Surface a server-side error to the player. Screen-reader users hear it via the
	 * priority ARIA live region; sighted users see a non-intrusive notification (the
	 * UI layer renders the emitted 'serverError'). Previously these errors were
	 * swallowed silently, so neither audience learned why an action was rejected.
	 */
	private reportServerError(code?: string, message?: string): void {
		const feedback = buildServerErrorFeedback(code, message, translateServerErrorSync, touchWording(key => i18nBinder.tSync(key)));
		this.announce?.(createAnnouncement(feedback.announceKey, {}), { priority: true, afterInteraction: true });
		this.emit('serverError', { code: feedback.code, message: feedback.visualMessage });
	}

	// === CONNECTION ===

	async connectToServer(): Promise<boolean> {
		return await gameClient.connect();
	}

	async disconnect(): Promise<void> {
		await gameClient.disconnect();
	}

	async joinGameWithAuth(gameId: string, playerId: string, playerSecretId: string): Promise<void> {
		this.myPlayerId = playerId;
		// Kept for the automatic re-join after a transport reconnection (see 'reconnected').
		this.lastAuthJoin = { gameId, playerId, playerSecretId };
		await gameClient.joinGameWithAuth(gameId, playerId, playerSecretId);
		// No announcement: the SERVER voices the entry (the reconnection transition line).
	}

	/**
	 * A SignalR automatic reconnect opens a NEW connection id: the server no longer has
	 * it in the game group nor authenticated, so without re-joining the game goes SILENT
	 * (no announcements, no state updates reach this player) while their commands bounce
	 * with NOT_AUTHENTICATED. Re-join with the stored credentials: the server re-maps the
	 * connection, flips the connected flag (announcing the return) and pushes a fresh
	 * authoritative state, so play resumes exactly where it left off.
	 */
	private async rejoinAfterReconnect(): Promise<void> {
		const auth = this.lastAuthJoin;
		if (!auth) return;

		const maxAttempts = 3;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			this.emit('reconnectionAttempt', { state: 'connecting', attempt });
			try {
				await gameClient.joinGameWithAuth(auth.gameId, auth.playerId, auth.playerSecretId);
				this.emit('reconnectionAttempt', { state: 'success' });
				return;
			} catch (e) {
				const isLastAttempt = attempt === maxAttempts;
				const message = e instanceof Error ? e.message : String(e);
				if (isLastAttempt) {
					this.emit('reconnectionAttempt', { state: 'failed', error: message });
				} else {
					// Wait 1 second before retrying
					await new Promise(resolve => setTimeout(resolve, 1000));
				}
			}
		}
	}

	getConnectionState(): string | object {
		return gameClient.getConnectionState();
	}

	retryReconnect(): void {
		void this.rejoinAfterReconnect();
	}

	// === INITIALIZATION ===

	initialize(
		announce: AnnounceFn,
		armForMove?: () => void,
	): void {
		this.announce = announce;
		if (armForMove) this.armForMove = armForMove;
	}

	/**
	 * Inject the token-animation probe so the turn sequencer can pace a compound move's
	 * segments to the hop. Without it the sequencer treats every segment as non-animating
	 * and applies states immediately (the pre-sequencer behaviour).
	 */
	setAnimationProbe(isAnimating: () => boolean): void {
		this.animationProbe = isAnimating;
	}

	/**
	 * Advance the turn sequencer because the current segment's token hop has settled. Wired
	 * to the token animator's `onIdle` so the next segment
	 * plays only after the previous landing's hop completes.
	 */
	notifyAnimationSettled(): void {
		this.turnSequencer.onSettle();
	}

	/** Resolves once every state received so far is on the page (its hop may still be running). */
	whenCaughtUp(): Promise<void> {
		return this.turnSequencer.whenCaughtUp();
	}

	// === STATE ACCESS ===

	getAllPlayers(): Player[] {
		return this.GameState?.players ?? [];
	}

	/** The re-entry code of the local player (null until the join ack delivers it). */
	getMyRejoinCode(): string | null {
		return this.myRejoinCode;
	}

	getMyPlayerId(): string | null {
		return this.myPlayerId;
	}

	getMyPlayer(): Player | null {
		return this.myPlayerId ? this.getPlayer(this.myPlayerId) : null;
	}

	getSquares(): Square[] {
		const squares = this.GameState?.squares ?? [];
		// Resolve each square's display name to the player's language, with fallbacks so a package
		// board that doesn't name every square is never blank: a card square reads as its deck's
		// name, and corners get a generic label from their behaviour.
		const lang = i18nBinder.getCurrentLanguage();
		const decks = this.getDecks();
		return squares.map(s => {
			const name = resolveSquareName(s, lang, decks, k => i18nBinder.tSync(k));
			return name !== s.name ? { ...s, name } : s;
		});
	}

	getPlayer(id: string): Player | null {
		return this.GameState?.players?.find(p => p.id === id) ?? null;
	}

	getCurrentPlayer(): Player | null {
		const currentTurnId = this.GameState?.currentTurn;
		return currentTurnId ? this.getPlayer(currentTurnId) : null;
	}

	getCurrentGameState(): GameState | null {
		return this.GameState;
	}

	/** The state whose consequences have been REVEALED to the player (paced to the token hop) — what
	 *  they have actually seen/heard. Consequence reads (pot, debt) use this so a mid-animation query
	 *  doesn't spoil what the token hasn't reached yet. Falls back to the authoritative state before
	 *  the first reveal (nothing is animating at game start). */
	getPresentationState(): GameState | null {
		return pickConsequenceState(this.PresentationState, this.GameState);
	}

	/** Advance the presentation state to a just-revealed segment. Called from the announcement gate's
	 *  deferVisual, so its timing (token settle, or immediate when nothing animates) matches the paced
	 *  consequence renders exactly. */
	revealPresentation(state: GameState): void {
		this.PresentationState = state;
	}

	getPlayerMoney(id: string): number {
		return this.getPlayer(id)?.money || 0;
	}

	getBankMoney(): number {
		return this.GameState?.bank?.money || 0;
	}

	getFreeParkingPot(): number {
		// Presentation state, NOT authoritative: a mid-animation "f" query must read the pot the
		// player has seen land, not the future the server already applied (the token hasn't reached
		// the square that fed it yet). See PresentationState.
		return this.getPresentationState()?.bank?.freeParkingPot || 0;
	}

	/** The package's central brand text for the board centre (e.g. "CORRO"); '' for a classic game. */
	getCenterBrand(): string {
		return this.GameState?.centerBrand ?? '';
	}

	/** The package's card decks (id + label localized to the current language); [] for a classic game. */
	getDecks(): { id: string; label: string }[] {
		return (this.GameState?.decks ?? []).map(d => {
			const resolved = d.nameKey ? i18nBinder.tSync(d.nameKey) : '';
			return { id: d.id, label: (resolved && resolved !== d.nameKey) ? resolved : (d.nameKey || d.id) };
		});
	}

	/**
	 * Whether the Free Parking jackpot house rule is active. The board uses this to decide
	 * whether to show the centre pot at all: with the rule off there is no pot to show, so the
	 * decorative cash/label are hidden entirely (rather than showing a permanent "0 €").
	 */
	isFreeParkingJackpot(): boolean {
		return this.GameState?.bank?.freeParkingJackpot ?? false;
	}

	/** Sum of every pending debt the player still owes (0 when debt-free). */
	getTotalDebt(playerId: string): number {
		return (this.GameState?.pendingDebts ?? [])
			.filter(d => d.debtorId === playerId)
			.reduce((sum, d) => sum + d.amount, 0);
	}

	// === SERVER COMMANDS ===
	//
	// Every method below is the same three decisions made explicit: WHICH command, whether it is
	// TURN-BOUND, and what the caller must supply. They all funnel into `send`, which stamps my
	// player id, gates the turn and turns a transport failure into a spoken line. There is no
	// per-action transport method beneath this — `gameClient.executeCommand` is the only hop.

	/**
	 * Send one command as the local player: resolve my id (announcing if unknown), optionally
	 * guard that it is my turn, stamp the id and speak any transport error.
	 */
	private async send(command: GameCommand, opts: { requireTurn?: boolean } = {}): Promise<void> {
		const myId = this.getMyPlayerId();
		if (!myId) { this.announce?.(createAnnouncement('game.player_not_identified', {}), { afterInteraction: true }); return; }
		if (opts.requireTurn && this.GameState?.currentTurn !== myId) {
			this.announce?.(createAnnouncement('game.not_your_turn', {}), { afterInteraction: true });
			return;
		}
		try { await gameClient.executeCommand({ ...command, playerId: myId }); }
		// The hub answers its own failures; an exception here means the connection died on the way.
		catch { this.announce?.(createAnnouncement('game.command_lost', {}), { afterInteraction: true }); }
	}

	async endTurn(): Promise<void> {
		await this.send({ $type: 'END_TURN' }, { requireTurn: true });
	}

	async rollDice(): Promise<void> {
		await this.send({ $type: 'ROLL_DICE' }, { requireTurn: true });
	}

	/** Between rounds: no more time needed with the results. */
	async roundReady(round: number): Promise<void> {
		await this.send({ $type: 'ROUND_READY', round });
	}

	/** Race family: answer the pending "which piece moves?" choice. */
	async moveRacePiece(pieceIndex: number): Promise<void> {
		await this.send({ $type: 'MOVE_RACE_PIECE', pieceIndex }, { requireTurn: true });
	}

	/** Trivia family: the host picks the judge before play begins (off-turn setup). */
	async triviaChooseJudge(judgeId: string): Promise<void> {
		await this.send({ $type: 'TRIVIA_CHOOSE_JUDGE', judgeId });
	}

	/** Trivia family: choose which legal square to land on after a roll. */
	async triviaMove(node: string): Promise<void> {
		await this.send({ $type: 'TRIVIA_MOVE', node }, { requireTurn: true });
	}

	/** Trivia family: submit an answer to the pending question (the active player). */
	async triviaAnswer(text: string | null, choice: number): Promise<void> {
		await this.send({ $type: 'TRIVIA_ANSWER', text, choice });
	}

	/** Trivia family: rule on the submitted answer — OFF-TURN (the judge is not the active player). */
	async triviaJudge(correct: boolean): Promise<void> {
		await this.send({ $type: 'TRIVIA_JUDGE', correct });
	}

	/** Forbidden family: role-authorized timed-turn actions (the server validates the role). */
	async forbiddenStart(): Promise<void> {
		await this.send({ $type: 'FORBIDDEN_START' });
	}

	async forbiddenCorrect(cardSequence: number): Promise<void> {
		await this.send({ $type: 'FORBIDDEN_CORRECT', cardSequence });
	}

	async forbiddenPass(cardSequence: number): Promise<void> {
		await this.send({ $type: 'FORBIDDEN_PASS', cardSequence });
	}

	async forbiddenViolation(cardSequence: number): Promise<void> {
		await this.send({ $type: 'FORBIDDEN_VIOLATION', cardSequence });
	}

	/** Categories family: the round judge starts the authoritative writing clock. */
	async categoriesStartRound(roundNumber: number): Promise<void> {
		await this.send({ $type: 'CATEGORIES_START_ROUND', roundNumber });
	}

	/** Categories family: save this writer's sheet. The WHOLE sheet travels every time, so a
	 *  dropped message costs nothing — the next one carries the same answers again. */
	async categoriesWrite(roundNumber: number, entries: CategoriesEntry[]): Promise<void> {
		await this.send({ $type: 'CATEGORIES_WRITE', roundNumber, entries });
	}

	async categoriesFinishWriting(roundNumber: number): Promise<void> {
		await this.send({ $type: 'CATEGORIES_FINISH_WRITING', roundNumber });
	}

	/** Categories family: the judge's verdicts for one category — OFF-TURN for everyone else. */
	async categoriesRulePrompt(
		roundNumber: number,
		promptIndex: number,
		rulings: CategoriesRuling[],
	): Promise<void> {
		await this.send({ $type: 'CATEGORIES_RULE_PROMPT', roundNumber, promptIndex, rulings });
	}

	/** Journey family: draw the top card (the start of your turn). */
	async journeyDraw(): Promise<void> {
		await this.send({ $type: 'JOURNEY_DRAW' }, { requireTurn: true });
	}

	/** Journey family: play a card (attacks carry the victim's id). */
	async journeyPlay(instanceId: string, targetId: string | null = null): Promise<void> {
		await this.send({ $type: 'JOURNEY_PLAY', instanceId, targetId }, { requireTurn: true });
	}

	/** Journey family: discard instead of playing. */
	async journeyDiscard(instanceId: string): Promise<void> {
		await this.send({ $type: 'JOURNEY_DISCARD', instanceId }, { requireTurn: true });
	}

	/** Journey family: answer the last attack with its immunity. It may be OUT of turn, so no
	 *  turn gate here (the server checks that the attack is still open). */
	async journeyCoup(instanceId: string): Promise<void> {
		await this.send({ $type: 'JOURNEY_COUP', instanceId });
	}

	/** Assembly family: play a card (attacks/specials carry their targeting). */
	async assemblyPlay(instanceId: string, targeting: { targetPlayerId?: string | null; targetColor?: string | null; giveColor?: string | null } = {}): Promise<void> {
		await this.send({
			$type: 'ASSEMBLY_PLAY',
			instanceId,
			targetPlayerId: targeting.targetPlayerId ?? null,
			targetColor: targeting.targetColor ?? null,
			giveColor: targeting.giveColor ?? null,
		}, { requireTurn: true });
	}

	/** Assembly family: discard cards face-down (empty list = the empty-hand pass). */
	async assemblyDiscard(instanceIds: string[]): Promise<void> {
		await this.send({ $type: 'ASSEMBLY_DISCARD', instanceIds }, { requireTurn: true });
	}

	/** Draft family: commit (or replace) this trick's secret pick — optionally two
	 *  cards riding a table "extra". The family is SIMULTANEOUS — there is no turn to
	 *  guard (currentTurn stays null all game). */
	async draftPick(instanceId: string, secondInstanceId: string | null = null): Promise<void> {
		await this.send({ $type: 'DRAFT_PICK', instanceId, secondInstanceId });
	}

	/** Shedding family: play a matching card (wilds carry the chosen colour). `extraInstanceIds`
	 *  carry the further identical copies of a doubles play (the "doubles" house rule). */
	async sheddingPlay(instanceId: string, chosenColor: string | null = null,
		extraInstanceIds: string[] | null = null): Promise<void> {
		await this.send({ $type: 'SHEDDING_PLAY', instanceId, chosenColor, extraInstanceIds },
			{ requireTurn: true });
	}

	/** Shedding family: draw one card (maybe pausing on the play-or-keep choice). */
	async sheddingDraw(): Promise<void> {
		await this.send({ $type: 'SHEDDING_DRAW' }, { requireTurn: true });
	}

	/** Shedding family: keep the just-drawn card and pass the turn. */
	async sheddingKeep(): Promise<void> {
		await this.send({ $type: 'SHEDDING_KEEP' }, { requireTurn: true });
	}

	/** Shedding family: declare the last card — OFF-TURN (during the window after playing
	 *  your penultimate card, when it is no longer your turn). */
	async sheddingDeclareLastCard(): Promise<void> {
		await this.send({ $type: 'SHEDDING_DECLARE_LAST_CARD' });
	}

	/** Shedding family: catch a rival who forgot the declaration — OFF-TURN (anyone but the exposed
	 *  player, until the next action closes the window). */
	async sheddingCatchLastCard(): Promise<void> {
		await this.send({ $type: 'SHEDDING_CATCH_LAST_CARD' });
	}

	/** Exploding family: play an action card (with an optional target / cat pair). ON-TURN. */
	async explodingPlay(instanceId: string, targetId?: string, secondInstanceId?: string): Promise<void> {
		await this.send({
			$type: 'EXPLODING_PLAY',
			instanceId,
			targetId: targetId ?? null,
			secondInstanceId: secondInstanceId ?? null,
		}, { requireTurn: true });
	}

	/** Exploding family: as a Favor's target, give the requester a card — OFF-TURN (it's their turn). */
	async explodingGive(instanceId: string): Promise<void> {
		await this.send({ $type: 'EXPLODING_GIVE', instanceId });
	}

	/** Exploding family: draw one card, ending my turn (or detonating on a bomb). ON-TURN. */
	async explodingDraw(): Promise<void> {
		await this.send({ $type: 'EXPLODING_DRAW' }, { requireTurn: true });
	}

	/** Exploding family: tuck the just-drawn (defused) bomb back at `depth`. ON-TURN
	 *  (only the drawer, while pendingBomb is theirs). */
	async explodingDefuse(depth: number): Promise<void> {
		await this.send({ $type: 'EXPLODING_DEFUSE', depth }, { requireTurn: true });
	}

	/** Exploding family: Nope the pending action — OFF-TURN (anyone holding a Nope during the window). */
	async explodingNope(instanceId: string): Promise<void> {
		await this.send({ $type: 'EXPLODING_NOPE', instanceId });
	}

	/** Chess: play a legal move. `ply` is how many moves had been played when it was chosen, so
	 *  the server refuses a choice made over a position that has since changed. Settles once the
	 *  state that answers it has been applied, or at once if it could not be sent. */
	async chessMove(move: string, ply: number): Promise<void> {
		await this.send({ $type: 'CHESS_MOVE', move, ply }, { requireTurn: true });
		await this.turnSequencer.whenCaughtUp();
	}

	/** Chess: offer a draw. Not turn-bound. */
	async chessOfferDraw(): Promise<void> {
		await this.send({ $type: 'CHESS_OFFER_DRAW' });
	}

	/** Chess: accept or decline the opponent's draw offer. Not turn-bound. */
	async chessAnswerDraw(accept: boolean): Promise<void> {
		await this.send({ $type: 'CHESS_ANSWER_DRAW', accept });
	}

	// Kept async so callers may await it uniformly with the commands beside it.
	// eslint-disable-next-line @typescript-eslint/require-await
	async announceTurn(playerId?: string): Promise<void> {
		const player = playerId ? this.getPlayer(playerId) : this.getCurrentPlayer();
		if (player) {
			this.announce?.(createAnnouncement('game.turn_of', { player: player.name }));
		}
	}

	async buyProperty(squareIndex: number): Promise<void> {
		await this.send({ $type: 'BUY_PROPERTY', squareIndex });
	}

	// === HOLDING ACTIONS ===

	async payReleaseCost(): Promise<void> {
		await this.send({ $type: 'PAY_HOLDING_RELEASE_COST' }, { requireTurn: true });
	}

	async useReleasePass(): Promise<void> {
		await this.send({ $type: 'USE_RELEASE_PASS' }, { requireTurn: true });
	}

	// === AUCTION ACTIONS ===

	async placeBid(squareIndex: number, amount: number): Promise<void> {
		await this.send({ $type: 'PLACE_BID', squareIndex, amount });
	}

	async passAuction(squareIndex: number): Promise<void> {
		await this.send({ $type: 'PASS_AUCTION', squareIndex });
	}

	async busChoice(choice: 'die1' | 'die2' | 'both'): Promise<void> {
		await this.send({ $type: 'BUS_CHOICE', choice }, { requireTurn: true });
	}

	// === DEBT & BANKRUPTCY ACTIONS ===

	async mortgageProperty(squareIndex: number): Promise<void> {
		await this.send({ $type: 'MORTGAGE_PROPERTY', squareIndex });
	}

	async unmortgageProperty(squareIndex: number): Promise<void> {
		await this.send({ $type: 'UNMORTGAGE_PROPERTY', squareIndex });
	}

	async sellBuildings(squareIndex: number, count: number): Promise<void> {
		await this.send({ $type: 'SELL_BUILDINGS', squareIndex, count });
	}

	async build(squareIndex: number, count: number): Promise<void> {
		await this.send({ $type: 'BUILD', squareIndex, count });
	}

	async declareBankruptcy(): Promise<void> {
		await this.send({ $type: 'DECLARE_BANKRUPTCY' });
	}

	// === TRADE ACTIONS ===

	async proposeTrade(
		targetId: string,
		offered: { properties: number[]; money: number; releasePasses: number },
		requested: { properties: number[]; money: number; releasePasses: number }
	): Promise<void> {
		await this.send({
			$type: 'PROPOSE_TRADE',
			targetPlayerId: targetId,
			offeredProperties: offered.properties,
			offeredMoney: offered.money,
			offeredReleasePasses: offered.releasePasses,
			requestedProperties: requested.properties,
			requestedMoney: requested.money,
			requestedReleasePasses: requested.releasePasses,
		});
	}

	async respondToTrade(tradeId: string, accept: boolean): Promise<void> {
		await this.send({ $type: 'RESPOND_TRADE', tradeId, accept });
	}

	async cancelTrade(tradeId: string): Promise<void> {
		await this.send({ $type: 'CANCEL_TRADE', tradeId });
	}

	// === EVENTS ===

	on<K extends keyof GameManagerEvents>(event: K, handler: (data: GameManagerEvents[K]) => void): void {
		if (!this.eventHandlers.has(event)) {
			this.eventHandlers.set(event, []);
		}
		this.eventHandlers.get(event)!.push(handler);
	}

	off<K extends keyof GameManagerEvents>(event: K, handler: (data: GameManagerEvents[K]) => void): void {
		const handlers = this.eventHandlers.get(event);
		if (handlers) {
			const index = handlers.indexOf(handler);
			if (index > -1) handlers.splice(index, 1);
		}
	}

	private emit<K extends keyof GameManagerEvents>(event: K, data: GameManagerEvents[K]): void {
		this.eventHandlers.get(event)?.forEach(handler => {
			try { handler(data); } catch (e) { console.error(`GameManager event error:`, e); }
		});
	}
}

export const gameManager = new GameManager();
