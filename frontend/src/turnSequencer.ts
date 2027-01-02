// turnSequencer.ts — Serialize an action's authoritative segments to the token animation.
//
// The server is authoritative and usually sends ONE announcement batch + ONE state per
// action. But a compound card move can be split by the server (via
// CheckpointTurnSegmentAsync)
// into two segments:
//   segment 1: [landing-here + card draw] then [state at the card square]
//   segment 2: [card move + landing-there] then [state at the destination]
//
// The two SignalR messages of a segment arrive within milliseconds, but a token hop takes
// seconds. If segment 2's state were applied straight away, the animator would recompute
// its path from the start directly to the final square (skipping the visible stop at the
// first one) and the announcement gate would dump both consequences together. This
// sequencer plays one segment at a time: deliver its announcements, cross the optional
// accessibility barrier, apply its state (which starts the hop), and only advance to the
// next segment once that hop settles — so the turn reads
// "announcement → state/move → consequence → announcement → state/move → consequence".
//
// With a single segment (the overwhelmingly common case), only an audible batch adds the
// short accessibility commit lead; states without announcements still apply immediately.
//
// A state arrives WITHOUT its match's content (see matchContent.ts). Each segment's state is
// resolved to a complete one here, before anything of the segment is delivered: a state whose
// content has to be fetched holds its announcements and every later segment, so a line is never
// spoken over a board that cannot be drawn yet, and nothing overtakes it.

import type { AnnouncementEvent } from './gameClient.js';
import type { GameState, WireGameState } from './models.js';

export interface TurnSequencerOptions {
	/**
	 * Turn a segment's state, as it arrived, into a complete one. A promise holds the segment and
	 * all that follow until it settles; null (or a failure) DROPS the segment, announcements
	 * included, because a state that cannot be completed belongs to a match this client is not in.
	 */
	resolveState: (wire: WireGameState) => GameState | null | Promise<GameState | null>;
	/** Deliver a segment's announcements (each goes through the announcement gate). */
	deliverEvents: (events: AnnouncementEvent[]) => void;
	/**
	 * Optional accessibility barrier after event delivery and before state application.
	 * Card surfaces use it to commit the live-region utterance before their hand mutates.
	 */
	beforeApplyState?: (events: AnnouncementEvent[], state: GameState) => void | Promise<void>;
	/** Apply a segment's authoritative state (assigns it and starts the token hop). */
	applyState: (state: GameState) => void;
	/** Whether a token is currently mid-hop (typically `() => tokenAnimator.isAnimating`). */
	isAnimating: () => boolean;
}

interface Segment {
	events: AnnouncementEvent[];
	state: WireGameState;
}

/**
 * Serializes (events + state) segments of an action to token-hop completion. Feed it the
 * raw server streams — {@link enqueueEvents} for each `GameEvents` batch and
 * {@link enqueueState} for each `GameStateChanged` — and call {@link onSettle} when a hop
 * finishes. Announcements buffered since the last state pair with the NEXT state into one
 * segment, mirroring how the server flushes a segment (events) right before its state.
 */
export class TurnSequencer {
	private pendingEvents: AnnouncementEvent[] = [];
	private readonly queue: Segment[] = [];
	/** True while the current segment's state is being resolved, or while its announcements are
	 *  crossing the accessibility barrier. */
	private preparingState = false;
	/** True while the current segment's hop is animating: the next segment waits. */
	private waitingForAnimation = false;
	/** Who is waiting for every state received so far to be applied. */
	private readonly caughtUp: (() => void)[] = [];

	private readonly resolveState: TurnSequencerOptions['resolveState'];
	private readonly deliverEvents: (events: AnnouncementEvent[]) => void;
	private readonly beforeApplyState?: (events: AnnouncementEvent[], state: GameState) => void | Promise<void>;
	private readonly applyState: (state: GameState) => void;
	private readonly isAnimating: () => boolean;

	constructor(opts: TurnSequencerOptions) {
		this.resolveState = opts.resolveState;
		this.deliverEvents = opts.deliverEvents;
		this.beforeApplyState = opts.beforeApplyState;
		this.applyState = opts.applyState;
		this.isAnimating = opts.isAnimating;
	}

	/** Buffer a server announcement batch; it pairs with the NEXT state into one segment. */
	enqueueEvents(events: AnnouncementEvent[]): void {
		if (events.length > 0) this.pendingEvents.push(...events);
	}

	/** Close a segment with its authoritative state and play it (or queue it if busy). */
	enqueueState(state: WireGameState): void {
		const events = this.pendingEvents;
		this.pendingEvents = [];
		this.queue.push({ events, state });
		this.pump();
	}

	/** Call when the current segment's token hop settles, to advance to the next segment. */
	onSettle(): void {
		if (!this.waitingForAnimation) return;
		this.waitingForAnimation = false;
		this.pump();
	}

	/** Resolves once every state received so far has been applied (or dropped). A command is
	 *  acknowledged right after its state is SENT, which may still be waiting for its content or
	 *  crossing the accessibility barrier here. */
	whenCaughtUp(): Promise<void> {
		if (!this.preparingState && this.queue.length === 0) return Promise.resolve();
		return new Promise(resolve => this.caughtUp.push(resolve));
	}

	private pump(): void {
		if (this.preparingState || this.waitingForAnimation) return;
		const segment = this.queue.shift();
		if (!segment) {
			this.caughtUp.splice(0).forEach(resolve => resolve());
			return;
		}

		let resolved: GameState | null | Promise<GameState | null>;
		try {
			resolved = this.resolveState(segment.state);
		} catch {
			resolved = null;
		}
		if (resolved instanceof Promise) {
			this.preparingState = true;
			const settle = (state: GameState | null): void => {
				this.preparingState = false;
				this.play(segment.events, state);
			};
			void resolved.then(settle, () => settle(null));
			return;
		}
		this.play(segment.events, resolved);
	}

	/** Play a segment whose state is resolved; without one the segment is dropped whole. */
	private play(events: AnnouncementEvent[], state: GameState | null): void {
		if (!state) {
			this.pump();
			return;
		}
		this.deliverEvents(events);

		let barrier: void | Promise<void>;
		try {
			barrier = this.beforeApplyState?.(events, state);
		} catch {
			// Accessibility pacing must never strand authoritative state if its hook fails.
			this.applySegmentState(state);
			return;
		}
		if (barrier) {
			this.preparingState = true;
			void barrier.then(
				() => this.applySegmentState(state),
				() => this.applySegmentState(state),
			);
			return;
		}

		this.applySegmentState(state);
	}

	private applySegmentState(state: GameState): void {
		this.preparingState = false;
		this.applyState(state);
		// If applying the state started a hop, hold the next segment until it settles;
		// otherwise (a snap, or no movement at all) this segment is already done, so
		// continue immediately.
		if (this.isAnimating()) {
			this.waitingForAnimation = true;
		} else {
			this.pump();
		}
		if (!this.preparingState && this.queue.length === 0) this.caughtUp.splice(0).forEach(resolve => resolve());
	}
}
