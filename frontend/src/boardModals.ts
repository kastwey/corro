/**
 * The dialogs the game state itself asks for: the auction, a trade being reviewed or waited on,
 * the choice after a roll (which race piece, which bus stop) and the trivia steps. Each is opened
 * by a live event and by reconciling against every authoritative state, through the same
 * idempotent helpers. Owns which of them is on screen.
 */
import type { AnnouncementGate } from './announcementGate.js';
import { nextAuctionWarning } from './auctionCountdown.js';
import { auctionDialog, minimumBid } from './auctionDialog.js';
import { speechYieldsToFocus } from './browserCapabilities.js';
import { busDestinationLabel } from './busChoice.js';
import { dialogManager } from './dialogManager.js';
import { gameManager } from './gameManager.js';
import { i18nBinder, tSync } from './i18nBinder.js';
import { getTokenName } from './lobby/tokens.js';
import {
	busChoiceKey as busChoiceKeyOf, desiredModal, desiredTriviaDialog,
	raceChoiceKey as raceChoiceKeyOf, triviaDialogKey as triviaDialogKeyOf,
} from './modalReconcile.js';
import type {
	AuctionModalData,
	BusChoiceModalData,
	TradeReviewModalData,
	TradeWaitingModalData,
} from './modalReconcile.js';
import type { GameState, PendingRaceMove, TriviaPendingQuestion } from './models.js';
import type { RaceBoard } from './raceBoard.js';
import { describeChoiceReason, describeMoveOption, describePieceOrigin, partnerWords, seatDisplayName, type RaceCursor } from './raceGeometry.js';
import { soundEvents } from './soundEvents.js';
import { tradeDialog } from './tradeDialog.js';
import { clockwise, type TriviaBoard } from './triviaBoard.js';
import { triviaDestinationLabel, triviaJudgeLines, triviaQuestionContext, triviaQuestionTitle } from './triviaDialogText.js';

/** Marks the shared modal while one of the trivia family's dialogs is what it shows. */
const TRIVIA_DIALOG = 'dialog-trivia';

/** What the state's dialogs need from the game page. */
export interface BoardModalsDeps {
	/** Say an already translated line at once. */
	say: (text: string) => void;
	/** Say a game line in its turn, behind what is already being said. */
	announceQueued: (key: string, vars: Record<string, any>) => void;
	/** Give the focus back while something else is about to be said. */
	quietly: (giveBack: () => void) => void;
	/** Back to the board after a choice. */
	returnToBoard: () => void;
	/** What paces an action's consequences to its token; absent until the page has built it. */
	gate: () => AnnouncementGate | undefined;
	/** Settled once the package's names exist. */
	packageWords: () => Promise<void>;
	/** The race board, built if it has to be. */
	ensureRaceBoard: () => RaceBoard;
	/** The race and trivia boards only if they were ever built: nothing is created to be cleared. */
	builtRaceBoard: () => RaceBoard | undefined;
	builtTriviaBoard: () => TriviaBoard | undefined;
}

export interface BoardModals {
	/**
	 * Reconcile the open dialogs against the authoritative state (the reconnect source of truth).
	 * No state asks for no dialog: that is how a match that is gone has its own closed.
	 */
	reconcileModals: (gs: GameState | null | undefined) => void;
	/** Get back into the auction this player is still part of. */
	reenterAuction: () => void;
	/** Subscribes to the live events. Called once, where the page wires its server updates. */
	subscribe: () => void;
}

export function createBoardModals(deps: BoardModalsDeps): BoardModals {
	const { say, quietly, returnToBoard, ensureRaceBoard } = deps;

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

	/** Open what the state asks for when its story has been told: the piece has arrived and its landing
	 *  is announced. By then the state may ask for something else. */
	function openWhenTold(stillWanted: () => boolean, open: () => void): void {
	const told = () => { if (stillWanted()) open(); };
	const queue = () => { const gate = deps.gate(); if (gate) gate.deferVisual(told); else told(); };
	void deps.packageWords().then(queue, queue);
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
	deps.builtRaceBoard()?.setMoveOptions(null, null);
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
		className: TRIVIA_DIALOG,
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
	const triviaBoard = deps.builtTriviaBoard();
	const pick = (node: string): void => {
		cancelChoiceOpening();
		dialogManager.closeNonModal();
		triviaBoard?.setMoveOptions(null, null);
		openTriviaDialogKey = null;
		returnToBoard();
		// Arm the gate NOW (the move is a separate action from the roll): the landing announcement
		// and the question dialog then pace to the piece's walk, releasing when it arrives.
		deps.gate()?.armForMove();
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
		className: TRIVIA_DIALOG,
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
		className: TRIVIA_DIALOG,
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
		className: TRIVIA_DIALOG,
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
		deps.builtTriviaBoard()?.setMoveOptions(null, null);
	} else if (document.querySelector(`dialog.${TRIVIA_DIALOG}[open]`)) {
		// Only while it is still OURS. The page has one modal, and whoever shows next takes it
		// over without closing it (the reconnection dialog does): closing by key alone would
		// close THEIR dialog, and hand its close to whatever opens in its place.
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
			deps.announceQueued('game.auction_terms', {
				seconds: desired.data.secondsRemaining, minimum: minimumBid(desired.data.currentBid), money: gameManager.getMyPlayer()?.money ?? 0,
			});
		}
	}
	else closeAuctionModal();

	if (desired.kind === 'tradeReview') openTradeReviewModal(desired.data);
	else if (desired.kind === 'tradeWaiting') openTradeWaitingModal(desired.data);
	else closeTradeModal();

	reconcileTriviaModals(gs, gameManager.getMyPlayerId());
	}

	function subscribe(): void {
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
		deps.announceQueued('game.auction_seconds_left', { seconds: data.secondsRemaining });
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
	}

	return { reconcileModals, reenterAuction, subscribe };
}
