// explodingBoard.ts — The exploding family's surface. Like the other
// card families: NO spatial board — the HAND PANEL is the home surface. Enter plays an action
// card (or a Nope, off-turn), Space draws (which ends the turn and may detonate). When you draw
// a bomb you hold a defuse for, a depth picker opens to tuck it back secretly. N jumps focus
// to a Nope during the suspense window; P cycles the package-themed cards that form matching
// pairs. Everything visual is an aria-hidden echo. S / Shift+S speak player status; D reads
// the draw pile and discard top on demand.

import { safeCssColor } from './safeColor.js';
import type { BoardQuery } from './boardQueries.js';
import { HandPanel, type HandCard, type HandSorting } from './handPanel.js';
import {
	explodingCardArtHtml, explodingCardBackHtml, explodingEmptyCardHtml,
} from './explodingCardArt.js';
import { popupMenu, type PopupMenuItem } from './popupMenu.js';
import { escapeHtml } from './escapeHtml.js';
import { contrastingTextColor } from './colorContrast.js';
import {
	canPlayCard, catPairPartner, explodingCardHelp, explodingCatalog, explodingSeat,
	explodingStatusText, explodingTurnText, topDef,
} from './explodingRules.js';
import { AFTER_FOCUS_MOVE_DELAY_MS } from './announcer.js';
import { speechYieldsToFocus } from './browserCapabilities.js';
import { soundEvents } from './soundEvents.js';
import {
	cardBoardHelpShortcuts, cardBoardMenuItems, playerName, registerPileStatusKey, registerStatusKeys, resetCardBoard,
} from './cardBoardShell.js';
import { showGameRulesDialog } from './gameRulesDialog.js';
import type { GameState } from './models.js';
import type { HelpShortcut } from './shortcuts.js';

/** Focus entering the picker interrupts screen-reader speech. Leave enough time for the
 *  just-drawn-bomb announcement to be heard while the visual defuse plays. Where speech yields to the
 *  focus, that line starts only after the hand has changed, and the picker waits that much longer. */
const DEFUSE_PICKER_DELAY_MS = 2000;

/** A Nope activated this soon after a favor is asked was meant to stop it, not to be the card given. */
const LATE_NOPE_MS = 1500;

/** Exploding cards have no numeric value or rules colour. Its useful orders are semantic,
 *  while labels remain package-owned: prioritise the engine role, then alphabetise whatever
 *  that package calls each card. "Pair" deliberately avoids assuming that type `cat` is
 *  literally a cat (The Mine themes the same mechanic as mine creatures). */
const byLocalizedName = (a: HandCard, b: HandCard): number => a.label.localeCompare(b.label);
const withTypeFirst = (typeKey: string) => (a: HandCard, b: HandCard): number =>
	Number(b.typeKey === typeKey) - Number(a.typeKey === typeKey) || byLocalizedName(a, b);

const EXPLODING_HAND_SORTING: HandSorting = {
	preferenceScope: 'exploding',
	defaultId: 'pairs',
	options: [
		{
			id: 'pairs',
			labelKey: 'game.exploding_sort_pairs_first',
			announcementKey: 'game.exploding_sorted_pairs_first',
			compare: withTypeFirst('cat'),
		},
		{
			id: 'attacks',
			labelKey: 'game.exploding_sort_attacks_first',
			announcementKey: 'game.exploding_sorted_attacks_first',
			compare: withTypeFirst('attack'),
		},
		{
			id: 'name',
			labelKey: 'game.exploding_sort_name',
			announcementKey: 'game.exploding_sorted_name',
			compare: byLocalizedName,
		},
		{
			id: 'hand',
			labelKey: 'game.hand_sort_hand',
			announcementKey: 'game.hand_sorted_hand',
			compare: () => 0,
		},
	],
};

export interface ExplodingBoardDeps {
	getGameState: () => GameState | null;
	getMyPlayerId: () => string | null;
	announce: (text: string) => void;
	tSync: (key: string, vars?: Record<string, unknown>) => string;
	motionDisabled: () => boolean;
	openGameActions?: (opener: HTMLElement) => void;
	/** Injectable timer hooks keep the focus-delay regression deterministic in DOM tests. */
	setTimer?: (callback: () => void, delayMs: number) => unknown;
	clearTimer?: (handle: unknown) => void;
	commands: {
		/** Play an action card. `targetId` names a Favor / cat-steal victim; `secondInstanceId`
		 *  is the matching cat of a pair. */
		play: (instanceId: string, targetId?: string, secondInstanceId?: string) => void;
		/** Draw the top card — ends the turn; may detonate. */
		draw: () => void;
		/** Play a Nope on the pending action (off-turn). */
		nope: (instanceId: string) => void;
		/** Tuck the just-drawn (defused) bomb back at `depth` cards from the top. */
		defuse: (depth: number) => void;
		/** As a Favor's target, give the requester the chosen card. */
		give: (instanceId: string) => void;
	};
}

export class ExplodingBoard {
	private built = false;
	private readonly hand = new HandPanel();
	/** The questions this surface answers by key, also offered in the game's menu. */
	private queries: BoardQuery[] = [];
	private table!: HTMLElement;
	/** The bomb instance whose depth picker is scheduled or open (so update() doesn't repeat it). */
	private bombPickerFor: string | null = null;
	private bombPickerTimer: unknown = null;
	/** Who asked me for a card, while the request is pending. */
	private favorFrom: string | null = null;
	/** Runs while a Nope can still be one that arrived late. */
	private lateNopeTimer: unknown = null;
	private readonly setTimer: (callback: () => void, delayMs: number) => unknown;
	private readonly clearTimer: (handle: unknown) => void;

	constructor(
		private readonly element: HTMLElement,
		private readonly deps: ExplodingBoardDeps,
	) {
		this.setTimer = deps.setTimer ?? ((callback, delayMs) => window.setTimeout(callback, delayMs));
		this.clearTimer = deps.clearTimer ?? (handle => window.clearTimeout(handle as number));
	}

	update(gs: GameState): void {
		const firstBuild = !this.built;
		if (firstBuild) this.build();
		// Schedule before painting so the very first pending-bomb frame already carries the
		// defuse animation. The menu itself opens only after the announcement grace period.
		this.maybeOpenDefusePicker(gs);
		this.noteFavor(gs);
		this.renderTable(gs);
		this.hand.update();
		this.element.querySelector<HTMLElement>('.hand-panel')?.classList.toggle(
			'hand-panel--favor-choice',
			gs.exploding?.pendingFavor?.targetId === this.deps.getMyPlayerId(),
		);
		if (firstBuild && document.activeElement === this.element) this.hand.focus();
		// Back in a match that waits for a card of mine: the request was said before I arrived.
		if (firstBuild && this.favorFrom) this.announceTurn();
	}

	/** T: what the table waits for, when that is more than a turn. */
	announceTurn(): boolean {
		const gs = this.deps.getGameState();
		const myId = this.deps.getMyPlayerId();
		const text = gs && myId ? explodingTurnText(gs, myId, this.deps.tSync) : null;
		if (text) this.deps.announce(text);
		return !!text;
	}

	focusHand(): void {
		this.hand.focus();
	}

	helpShortcuts(): HelpShortcut[] {
		const shortcuts = cardBoardHelpShortcuts(this.hand, 'game.help_cmd_exploding_top');
		shortcuts.push({ keys: 'n', descKey: 'game.help_cmd_exploding_nope' });
		shortcuts.push({ keys: 'p', descKey: 'game.help_cmd_exploding_pair' });
		return shortcuts;
	}

	/** What this game adds to "More game actions". */
	gameMenuItems(): PopupMenuItem[] {
		return cardBoardMenuItems(this.hand, this.queries, this.deps.tSync);
	}

	/** Every RIVAL's status (Shift+S), each led by their name; mine is the plain S. */
	private allSeatsStatus(gs: GameState, myId: string): string | null {
		const lines = (gs.exploding?.seats ?? []).filter(seat => seat.playerId !== myId).map(seat => {
			const name = playerName(gs, seat.playerId);
			if (seat.retired) return `${name}: ${this.deps.tSync('game.status_retired')}`;
			const cards = seat.handCount === 1
				? this.deps.tSync('game.exploding_status_cards_one')
				: this.deps.tSync('game.exploding_status_cards', { count: seat.handCount });
			return `${name}: ${cards}`;
		});
		return lines.length > 0 ? lines.join('. ') : null;
	}

	// ── Construction ──────────────────────────────────────────────────────────

	private build(): void {
		resetCardBoard(this.element, 'exploding-mode');

		const bar = document.createElement('div');
		bar.className = 'exploding-toolbar';
		const rulesBtn = document.createElement('button');
		rulesBtn.type = 'button';
		rulesBtn.className = 'secondary-button exploding-rules-button';
		rulesBtn.textContent = this.deps.tSync('game.exploding_rules_button');
		rulesBtn.addEventListener('click', () => showGameRulesDialog(this.rulesSummary()));
		bar.appendChild(rulesBtn);
		this.element.appendChild(bar);

		const visual = document.createElement('div');
		visual.className = 'exploding-visual';
		visual.setAttribute('aria-hidden', 'true');
		this.table = document.createElement('div');
		this.table.className = 'exploding-table';
		visual.appendChild(this.table);
		this.element.appendChild(visual);

		const handMount = document.createElement('div');
		handMount.className = 'exploding-hand';
		this.element.appendChild(handMount);

		this.hand.init(handMount, {
			openGameActions: this.deps.openGameActions,
			getCards: () => this.myHandCards(),
			maxVisualColumns: 4,
			sorting: EXPLODING_HAND_SORTING,
			canDraw: () => this.canDrawNow(),
			onDraw: () => this.drawOrHideBomb(),
			drawLabel: () => this.bombWaits() ? this.deps.tSync('game.exploding_choose_depth') : null,
			onPlay: card => this.playCard(card),
			playLabel: () => this.favorFrom ? this.deps.tSync('game.exploding_give') : null,
			playSound: event => soundEvents.playEvent(event),
			announce: text => this.deps.announce(text),
			t: (key, vars) => this.deps.tSync(key, vars),
			shortcutText: {
				play: 'game.help_cmd_exploding_play',
				draw: 'game.help_cmd_exploding_draw',
			},
		});

		const status = registerStatusKeys(this.element, {
			getGameState: this.deps.getGameState,
			getMyPlayerId: this.deps.getMyPlayerId,
			announce: this.deps.announce,
			mine: (gs, myId) => explodingStatusText(gs, myId, this.deps.tSync),
			rivals: (gs, myId) => this.allSeatsStatus(gs, myId),
		});
		const piles = registerPileStatusKey(this.element, {
			descKey: 'game.help_cmd_exploding_top',
			announce: this.deps.announce,
			read: () => this.pileStatusText(),
		});

		// N — the REACTION key: jump hand focus to a Nope card so I can Enter it during the
		// suspense window. Announces the miss when I hold none.
		this.element.addEventListener('keydown', (e) => {
			if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
			if (e.key.toLowerCase() !== 'n') return;
			e.preventDefault();
			e.stopPropagation();
			this.jumpToNope();
		});

		// P — PAIR cards: cycle the package-themed cards whose matching copies steal. P means
		// both pair and pareja, and avoids naming them "cats" in packages that theme them.
		this.element.addEventListener('keydown', (e) => {
			if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
			if (e.key.toLowerCase() !== 'p') return;
			e.preventDefault();
			e.stopPropagation();
			this.jumpToPair();
		});

		this.queries = [
			...status, piles,
			{ actionKey: 'nope', shortcut: 'n', labelKey: 'game.help_cmd_exploding_nope', run: () => this.jumpToNope() },
			{ actionKey: 'pair', shortcut: 'p', labelKey: 'game.help_cmd_exploding_pair', run: () => this.jumpToPair() },
		];
		this.built = true;
	}

	private pileStatusText(): string | null {
		const gs = this.deps.getGameState();
		const ex = gs?.exploding;
		if (!ex) return null;
		const top = topDef(gs!);
		return this.deps.tSync('game.exploding_status_deck', {
			count: ex.drawCount,
			card: top ? this.deps.tSync(top.nameKey) : this.deps.tSync('game.exploding_no_top'),
		});
	}

	/** Reaction key (N): move hand focus to a Nope card so the player can Enter it. */
	private jumpToNope(): void {
		const found = this.hand.focusNextMatching(c => c.typeKey === 'nope');
		if (!found) this.deps.announce(this.deps.tSync('game.exploding_no_nope'));
	}

	/** Pair key (P): cycle cards that can form an identical pair, whatever the package calls them. */
	private jumpToPair(): void {
		const found = this.hand.focusNextMatching(c => c.typeKey === 'cat');
		if (!found) this.deps.announce(this.deps.tSync('game.exploding_no_pair'));
	}

	rulesSummary(): string[] {
		const r = this.deps.getGameState()?.explodingRules;
		if (!r) return [];
		return [
			this.deps.tSync('game.exploding_rules_hand', { count: r.handSize }),
			this.deps.tSync('game.exploding_rules_future', { count: r.seeFutureCount }),
			this.deps.tSync('game.exploding_rules_attack', { count: r.attackDraws }),
			this.deps.tSync('game.exploding_rules_window', { count: r.nopeWindowMillis / 1000 }),
		];
	}

	// ── The hand ────────────────────────────────────────────────────────────────

	private myHandCards(): HandCard[] {
		const gs = this.deps.getGameState();
		const myId = this.deps.getMyPlayerId();
		if (!gs || !myId) return [];
		const seat = explodingSeat(gs, myId);
		if (!seat) return [];
		const catalog = explodingCatalog(gs);

		return seat.hand.map(instance => {
			const def = catalog.get(instance.cardId);
			const play = canPlayCard(gs, myId, instance.instanceId);
			const label = def ? this.deps.tSync(def.nameKey) : instance.cardId;
			return {
				id: instance.instanceId,
				cardId: instance.cardId,
				label,
				typeKey: def?.type ?? 'unknown',
				value: 0,
				playable: play.playable,
				unplayableReason: this.deps.tSync(play.reasonKey ?? 'game.hand_not_playable'),
				art: def ? explodingCardArtHtml(def, label) : undefined,
				help: explodingCardHelp(gs, instance.cardId, this.deps.tSync) ?? undefined,
			};
		});
	}

	private canDrawNow(): { ok: true } | { ok: false; reason: string } {
		const gs = this.deps.getGameState();
		const myId = this.deps.getMyPlayerId();
		if (!gs || !myId) return { ok: false, reason: '' };
		return this.bombWaits() ? { ok: true } : this.turnActionGate(gs, myId);
	}

	/** I was asked where my bomb goes and have not answered: the draw asks again. Until the picker
	 *  first opens, what happened is still being said. */
	private bombWaits(): boolean {
		const bomb = this.deps.getGameState()?.exploding?.pendingBomb;
		return !!bomb && this.bombPickerFor === bomb.instanceId && this.bombPickerTimer === null;
	}

	private drawOrHideBomb(): void {
		if (this.bombWaits()) this.openDefusePicker(this.bombPickerFor!);
		else this.deps.commands.draw();
	}

	/** Global action gate shared by drawing and ordinary card plays. Card rows deliberately
	 *  keep their rule-level playability across these temporary states; the refusal belongs
	 *  here, at activation time, so a filtered hand remains stable between turns. */
	private turnActionGate(gs: GameState, myId: string): { ok: true } | { ok: false; reason: string } {
		const ex = gs.exploding;
		if (gs.isGameOver) return { ok: false, reason: this.deps.tSync('game.exploding_game_over') };
		if (gs.currentTurn !== myId) return { ok: false, reason: this.deps.tSync('game.exploding_not_your_turn') };
		if (ex?.pendingAction) return { ok: false, reason: this.deps.tSync('game.exploding_window_open') };
		if (ex?.pendingBomb) return { ok: false, reason: this.deps.tSync('game.exploding_resolve_bomb_first') };
		if (ex?.pendingFavor) return { ok: false, reason: explodingTurnText(gs, myId, this.deps.tSync)! };
		return { ok: true };
	}

	/** Enter on a card: give it (as a Favor's target), react with a Nope (off-turn), pick a
	 *  target for a Favor or a cat pair, or a plain on-turn action play. Only playable cards
	 *  reach here (the panel gates the rest). */
	private playCard(card: HandCard): void {
		const gs = this.deps.getGameState();
		const myId = this.deps.getMyPlayerId();
		if (!gs || !myId) return;

		// As a Favor's target: Enter GIVES the focused card to the requester.
		if (gs.exploding?.pendingFavor?.targetId === myId) {
			if (this.lateNopeTimer !== null && card.typeKey === 'nope') {
				this.forgetLateNope();
				this.deps.announce(this.deps.tSync('game.exploding_favor_late_nope', { player: playerName(gs, this.favorFrom!) }));
				return;
			}
			this.deps.commands.give(card.id);
			return;
		}
		if (card.typeKey === 'nope') {
			this.deps.commands.nope(card.id);
			return;
		}
		const gate = this.turnActionGate(gs, myId);
		if (!gate.ok) {
			this.deps.announce(gate.reason);
			return;
		}
		if (card.typeKey === 'favor') {
			this.playTargetedCard(card, null);
			return;
		}
		if (card.typeKey === 'cat') {
			const partner = catPairPartner(gs, myId, card.id);
			if (partner) this.playTargetedCard(card, partner);
			return;
		}
		this.deps.commands.play(card.id);
	}

	/** Play against the sole remaining rival directly; ask only when there is a real choice. */
	private playTargetedCard(card: HandCard, second: string | null): void {
		const gs = this.deps.getGameState();
		const myId = this.deps.getMyPlayerId();
		if (!gs || !myId) return;
		const rivals = (gs.exploding?.seats ?? []).filter(s => s.playerId !== myId && !s.retired);
		if (rivals.length === 0) return;
		if (rivals.length === 1) {
			this.deps.commands.play(card.id, rivals[0].playerId, second ?? undefined);
			return;
		}
		const prompt = this.deps.tSync(
			second ? 'game.exploding_pick_target_pair' : 'game.exploding_pick_target',
			{ card: card.label },
		);
		popupMenu.ask({
			question: prompt,
			about: this.hand.cardElement(card.id),
			choices: rivals.map(seat => ({
				label: this.deps.tSync('game.exploding_pick_target_seat', {
					player: playerName(gs, seat.playerId),
					cards: explodingStatusText(gs, seat.playerId, this.deps.tSync),
				}),
				onSelect: () => this.deps.commands.play(card.id, seat.playerId, second ?? undefined),
			})),
			announce: text => this.deps.announce(text),
			onClose: () => this.hand.focus(),
			onCancel: () => this.deps.announce(this.deps.tSync('game.pick_cancelled')),
		});
	}

	/** When I have just drawn a bomb (and hold a defuse), open the depth picker: where does it
	 *  go back? Top, middle, bottom. Opened once per pending bomb. */
	private maybeOpenDefusePicker(gs: GameState): void {
		const myId = this.deps.getMyPlayerId();
		const bomb = gs.exploding?.pendingBomb;
		if (!myId || bomb?.playerId !== myId) {
			this.cancelDefusePickerTimer();
			const draw = this.hand.drawButton;
			if (draw && popupMenu.isOpenFor(draw)) popupMenu.close(false);
			this.bombPickerFor = null;
			return;
		}
		if (this.bombPickerFor === bomb.instanceId) return; // already scheduled or asking

		this.cancelDefusePickerTimer();
		this.bombPickerFor = bomb.instanceId;
		const instanceId = bomb.instanceId;
		this.bombPickerTimer = this.setTimer(() => {
			this.bombPickerTimer = null;
			this.hand.update(); // the draw button asks from now on
			this.openDefusePicker(instanceId);
		}, DEFUSE_PICKER_DELAY_MS + (speechYieldsToFocus(document) ? AFTER_FOCUS_MOVE_DELAY_MS : 0));
	}

	/** Follow the request for a card of mine from the moment it is made. */
	private noteFavor(gs: GameState): void {
		const favor = gs.exploding?.pendingFavor;
		const from = favor && favor.targetId === this.deps.getMyPlayerId() ? favor.requesterId : null;
		if (from === this.favorFrom) return;
		this.favorFrom = from;
		this.forgetLateNope();
		if (from) this.lateNopeTimer = this.setTimer(() => { this.lateNopeTimer = null; }, LATE_NOPE_MS);
	}

	private forgetLateNope(): void {
		if (this.lateNopeTimer !== null) this.clearTimer(this.lateNopeTimer);
		this.lateNopeTimer = null;
	}

	/** Open only if the same bomb is still pending. A reconnect/state refresh may resolve it
	 *  during the grace period, in which case a stale picker must never steal focus later. */
	private openDefusePicker(instanceId: string): void {
		const gs = this.deps.getGameState();
		const myId = this.deps.getMyPlayerId();
		const bomb = gs?.exploding?.pendingBomb;
		if (!gs || !myId || bomb?.playerId !== myId || bomb.instanceId !== instanceId) {
			if (this.bombPickerFor === instanceId) this.bombPickerFor = null;
			return;
		}

		const drawCount = gs.exploding?.drawCount ?? 0;
		const middle = Math.floor(drawCount / 2);
		popupMenu.ask({
			question: this.deps.tSync('game.exploding_pick_depth'),
			about: this.hand.drawButton,
			mustAnswer: true,
			choices: [
				{ label: this.deps.tSync('game.exploding_depth_top'), onSelect: () => this.deps.commands.defuse(0) },
				{ label: this.deps.tSync('game.exploding_depth_middle'), onSelect: () => this.deps.commands.defuse(middle) },
				{ label: this.deps.tSync('game.exploding_depth_bottom'), onSelect: () => this.deps.commands.defuse(drawCount) },
			],
			announce: text => this.deps.announce(text),
			onClose: () => this.hand.focus(),
			// Leaving answers nothing: say that the bomb still waits, and how to come back to it.
			onCancel: () => this.deps.announce(this.deps.tSync('game.exploding_bomb_waits')),
		});
	}

	private cancelDefusePickerTimer(): void {
		if (this.bombPickerTimer === null) return;
		this.clearTimer(this.bombPickerTimer);
		this.bombPickerTimer = null;
	}

	// ── Visual echoes (aria-hidden) ───────────────────────────────────────────

	private renderTable(gs: GameState): void {
		const exploding = gs.exploding;
		if (!exploding) return;
		const top = topDef(gs);
		const topFace = top
			? explodingCardArtHtml(top, this.deps.tSync(top.nameKey))
			: explodingEmptyCardHtml();
		const catalog = explodingCatalog(gs);
		const revealedBomb = exploding.pendingBomb
			? catalog.get(exploding.pendingBomb.cardId) ?? null
			: null;
		// PendingBomb only exists after a defuse was consumed. Reuse the package's generic
		// `defuse` card face for the visual save, so every package supplies its own artwork and
		// wording without requiring a themed branch in the engine.
		const defuseCard = revealedBomb
			? [...catalog.values()].find(card => card.type === 'defuse') ?? null
			: null;
		const staticDefuse = this.deps.motionDisabled() ? ' exploding-reveal--static' : '';
		const bombFace = revealedBomb
			? `<div class="exploding-reveal exploding-reveal--defusing${staticDefuse}">`
				+ `<span class="exploding-reveal__bomb">${explodingCardArtHtml(
					revealedBomb, this.deps.tSync(revealedBomb.nameKey),
				)}</span>`
				+ (defuseCard
					? `<span class="exploding-reveal__defuse">${explodingCardArtHtml(
						defuseCard, this.deps.tSync(defuseCard.nameKey),
					)}</span>`
					: '')
				+ `<span class="exploding-reveal__safe">✓</span>`
				+ `</div>`
			: '';
		const pending = exploding.pendingAction ? ' exploding-discard--pending' : '';

		const rivals = exploding.seats.map(seat => {
			const player = gs.players.find(p => p.id === seat.playerId);
			const color = safeCssColor(player?.color);
			const ink = contrastingTextColor(color);
			const name = escapeHtml(player?.name ?? seat.playerId);
			// A buried miner does not hold the turn, whatever the last state left in currentTurn
			// when the game ended. Painting them as if they did also stacked the turn colour under
			// the faded "exploded" treatment, and the name stopped being readable — which is how
			// this was found, once the end screen stopped covering the table on its way home.
			const turn = gs.currentTurn === seat.playerId && !seat.retired ? ' exploding-seat--turn' : '';
			const dead = seat.retired ? ' exploding-seat--exploded' : '';
			const cards = seat.retired ? '💥' : `🂠 ${seat.handCount}`;
			return `<div class="exploding-seat${turn}${dead}" data-player-id="${escapeHtml(seat.playerId)}" style="--seat-color:${color};--seat-ink:${ink}">`
				+ `<span class="exploding-seat__name">${name}</span>`
				+ `<span class="exploding-seat__cards">${cards}</span>`
				+ `</div>`;
		}).join('');

		// The table centre: the discard's top card as a card face, beside the draw pile — the
		// tense heart of the game (a bomb lurks in it) — as a danger-tinged card-back stack. All
		// aria-hidden; D reads the same state on demand without putting it in the hand list.
		this.table.innerHTML =
			`<div class="exploding-piles">`
			+ `<div class="exploding-discard${pending}">${topFace}</div>`
			+ `<div class="exploding-draw">${explodingCardBackHtml(String(exploding.drawCount))}</div>`
			+ bombFace
			+ `</div>`
			+ `<div class="exploding-seats">${rivals}</div>`;
	}
}
