// auctionDialog.ts - Accessible auction dialog built on the native <dialog> element.
//
// A FLOATING (non-modal), minimizable panel — the same shape as the bus and trade dialogs.
// An auction auto-opens so the player never hunts for where to bid, but bidding NEEDS the
// board (who owns each square, what would it cost?), so it is deliberately NOT a focus trap:
// Escape minimizes it to its title bar (the board is fully visible, the countdown keeps
// running) and Ctrl+D brings it back, exactly like the other floating dialogs. The shared
// 'dialog' panel region picks it up via data-modal="false".
//
// Voice ownership: the SERVER announces every auction event (bid placed, pass, won, no
// sale). This dialog therefore stays SILENT — it is purely the action surface + visual
// state. The per-second timer is NOT an aria-live region (that would spam the reader); the
// full status is exposed via aria-describedby so it is read once when the dialog opens and
// remains reachable on demand.

import { describeDialog } from './dialogDescription.js';
import { tSync, money } from './i18nBinder.js';
import { setAnnouncerHost } from './announcer.js';
import { makeDialogDraggable, makeDialogMinimizable } from './dialogDrag.js';

const t = (key: string, vars?: Record<string, any>) => tSync(`game.${key}`, vars);

export interface AuctionDialogData {
	squareIndex: number;
	squareName: string;
	currentBid: number;
	highestBidderName: string | null;
	/** The highest bid is mine. The rules do not let me pass then. */
	leading: boolean;
	secondsRemaining: number;
	playerMoney: number;
	onBid: (amount: number) => void | Promise<void>;
	onPass: () => void | Promise<void>;
}

/** Read-only snapshot for the on-demand "auction status" keyboard command. */
export interface AuctionStatusSnapshot {
	squareName: string;
	currentBid: number;
	highestBidderName: string | null;
	secondsRemaining: number;
	playerMoney: number;
}

/** What the next bid has to reach at least. */
export function minimumBid(currentBid: number): number {
	return currentBid + 1;
}

/** The clock repaints the dialog every second: what did not change is left alone. */
function setText(el: HTMLElement, text: string): void {
	if (el.textContent !== text) el.textContent = text;
}

/** Point a control to its reason while there is one. */
function describe(control: HTMLElement, reason: HTMLElement): void {
	if (reason.hidden) control.removeAttribute('aria-describedby');
	else control.setAttribute('aria-describedby', reason.id);
}

class AuctionDialogClass {
	private dialog: HTMLDialogElement | null = null;
	private titleEl!: HTMLElement;
	private descEl!: HTMLElement;
	private bidAmountEl!: HTMLElement;
	private bidderEl!: HTMLElement;
	private timerEl!: HTMLElement;
	private timerSrEl!: HTMLElement;
	private moneyEl!: HTMLElement;
	private input!: HTMLInputElement;
	private bidBtn!: HTMLButtonElement;
	private passBtn!: HTMLButtonElement;
	private bidLabelEl!: HTMLElement;
	private moneyLabelEl!: HTMLElement;
	private bidInputLabelEl!: HTMLElement;
	private unavailableHintEl!: HTMLElement;
	private passHintEl!: HTMLElement;
	/** The last amount tried was refused: its reason stays until the player changes it. */
	private bidRefused = false;
	/** A pass is on its way to the server. */
	private passing = false;
	private announceUnavailable: ((text: string) => void) | null = null;

	private data: AuctionDialogData | null = null;
	private previousFocus: HTMLElement | null = null;

	/** Create the <dialog> once and wire its static handlers. */
	init(): void {
		if (this.dialog) return;

		const dialog = document.createElement('dialog');
		dialog.id = 'auction-dialog';
		dialog.className = 'game-dialog auction-dialog';
		dialog.setAttribute('aria-labelledby', 'auction-dialog-title');
		dialog.innerHTML = `
			<h2 class="dialog-title" id="auction-dialog-title"></h2>
			<div class="dialog-content auction-dialog-content">
				<p id="auction-dialog-desc" class="auction-dialog-desc"></p>
				<ul class="auction-dialog-stats">
					<li class="auction-dlg-stat">
						<span class="auction-dlg-stat-label auction-dlg-bid-label"></span>
						<span class="auction-dlg-bid"></span>
						<span class="auction-dlg-bidder"></span>
					</li>
					<li class="auction-dlg-stat">
						<span class="auction-dlg-stat-label auction-dlg-money-label"></span>
						<span class="auction-dlg-money"></span>
					</li>
					<li class="auction-dlg-stat auction-dlg-timer">
						<span class="auction-dlg-timer-value" aria-hidden="true"></span><span aria-hidden="true">s</span>
						<span class="sr-only auction-dlg-timer-sr"></span>
					</li>
				</ul>
				<div class="auction-dlg-input-row">
					<label for="auction-bid-input" class="auction-dlg-bid-input-label"></label>
					<input type="number" id="auction-bid-input" class="auction-dlg-input" inputmode="numeric" />
					<p id="auction-bid-unavailable" class="auction-bid-hint" hidden></p>
				</div>
				<p id="auction-pass-unavailable" class="auction-pass-hint" hidden></p>
			</div>
			<div class="dialog-buttons">
				<button type="button" class="btn btn-primary auction-bid-btn"></button>
				<button type="button" class="btn btn-secondary auction-pass-btn"></button>
			</div>
		`;
		document.body.appendChild(dialog);
		this.dialog = dialog;

		this.titleEl = dialog.querySelector('#auction-dialog-title')!;
		this.descEl = dialog.querySelector('#auction-dialog-desc')!;
		this.bidAmountEl = dialog.querySelector('.auction-dlg-bid')!;
		this.bidderEl = dialog.querySelector('.auction-dlg-bidder')!;
		this.timerEl = dialog.querySelector('.auction-dlg-timer-value')!;
		this.timerSrEl = dialog.querySelector('.auction-dlg-timer-sr')!;
		this.moneyEl = dialog.querySelector('.auction-dlg-money')!;
		this.input = dialog.querySelector('.auction-dlg-input')!;
		this.bidBtn = dialog.querySelector('.auction-bid-btn')!;
		this.passBtn = dialog.querySelector('.auction-pass-btn')!;
		this.bidLabelEl = dialog.querySelector('.auction-dlg-bid-label')!;
		this.moneyLabelEl = dialog.querySelector('.auction-dlg-money-label')!;
		this.bidInputLabelEl = dialog.querySelector('.auction-dlg-bid-input-label')!;
		this.unavailableHintEl = dialog.querySelector('#auction-bid-unavailable')!;
		this.passHintEl = dialog.querySelector('#auction-pass-unavailable')!;

		this.bidBtn.addEventListener('click', () => this.submitBid());
		this.passBtn.addEventListener('click', () => void this.pass());
		this.input.addEventListener('input', () => { this.bidRefused = false; this.renderAvailability(); });
		this.input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				this.submitBid();
			}
		});
		// Select the whole amount whenever the field gains focus (Tab, click, or a later reopen),
		// so typing a new bid REPLACES the old one instead of appending to it — otherwise refocusing
		// a "100" and typing "150" produced "100150" (playtest bug #8).
		this.input.addEventListener('focus', () => this.input.select());

		// One more floating panel, not a focus trap: mark it non-modal, let the player drag it by
		// its title, and minimize it to just the title bar so they can read the board before bidding.
		// Escape then minimizes it (handled globally in keys.ts for any data-modal="false" dialog that
		// carries syncMinimize), and Ctrl+D re-expands it via the shared 'dialog' panel region.
		// Escape never PASSES — the player stays an active bidder; passing is only the Pass button.
		dialog.dataset.modal = 'false';
		makeDialogDraggable(dialog);
		makeDialogMinimizable(dialog, {
			minimize: () => tSync('game.dialog_minimize'),
			expand: () => tSync('game.dialog_expand'),
		}, () => document.getElementById('board')?.focus());
	}

	/** Supply local, user-initiated feedback for unavailable bid controls. */
	setUnavailableAnnouncer(announce: (text: string) => void): void {
		this.announceUnavailable = announce;
	}

	isOpen(): boolean {
		return !!this.dialog?.open;
	}

	/** Snapshot for the on-demand auction-status keyboard command. */
	getStatus(): AuctionStatusSnapshot | null {
		if (!this.isOpen() || !this.data) return null;
		const d = this.data;
		return {
			squareName: d.squareName,
			currentBid: d.currentBid,
			highestBidderName: d.highestBidderName,
			secondsRemaining: d.secondsRemaining,
			playerMoney: d.playerMoney
		};
	}

	/** Open (or refresh) the dialog for a freshly started auction. */
	open(data: AuctionDialogData): void {
		if (!this.dialog) this.init();
		this.data = { ...data };
		this.bidRefused = false;
		// Safari does not focus a button that is tapped, and the page itself is nowhere to go back to.
		this.previousFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
			? document.activeElement : null;
		this.render();
		// A fresh open always proposes the CURRENT minimum bid, set explicitly AFTER render:
		// render()'s "don't clobber what the player is typing" guard would otherwise keep
		// whatever was typed in the PREVIOUS auction when focus never left the field
		// (live-play bug: "the second auction opened with the last value instead of 1").
		this.input.value = String(Math.min(this.minBid(), data.playerMoney));
		// Floating (non-modal), so the player can reach the board to weigh the square. The
		// page background is NOT inert, so the body-level aria-live regions keep working — leave
		// announcements hosted on <body> (a minimized dialog is still open, so they still play).
		if (!this.dialog!.open) {
			describeDialog(this.dialog!, 'auction-dialog-desc');
			const canBid = data.playerMoney >= this.minBid();
			this.input.toggleAttribute('autofocus', canBid);
			this.passBtn.toggleAttribute('autofocus', !canBid);
			this.dialog!.show();
		}
		setAnnouncerHost(null);

		// Land focus on the action the player most likely wants: the bid field when they can
		// afford the minimum bid, otherwise the only thing they can do — pass.
		if (data.playerMoney >= this.minBid()) {
			this.input.focus();
			this.input.select();
		} else {
			this.passBtn.focus();
		}
	}

	/**
	 * Put keyboard focus back into the OPEN dialog, on the same control a fresh open would
	 * land on. This is what "reenter auction" needs: the player left the panel (Escape parks
	 * focus on the board and minimizes it) or never got in, and wants back — the auction
	 * itself must not be restarted, so `open()` is the wrong door.
	 *
	 * Expands it first when minimized: its controls are `display:none` there and cannot take
	 * focus (same restore the Ctrl+D panel entry does).
	 */
	focus(): boolean {
		if (!this.isOpen() || !this.data) return false;
		const dialog = this.dialog!;
		if (dialog.classList.contains('dialog--minimized')) {
			dialog.classList.remove('dialog--minimized');
			(dialog as unknown as { syncMinimize?: () => void }).syncMinimize?.();
		}
		if (this.data.playerMoney >= this.minBid()) {
			this.input.focus();
			this.input.select();
		} else {
			this.passBtn.focus();
		}
		return true;
	}

	/** Apply a partial update (new bid, timer tick, money change) without re-opening. */
	update(partial: Partial<AuctionDialogData>): void {
		if (!this.data) return;
		const acceptedBidChanged = partial.currentBid !== undefined
			&& partial.currentBid !== this.data.currentBid;
		this.data = { ...this.data, ...partial };
		if (acceptedBidChanged) this.bidRefused = false;
		this.render();
		// An accepted bid proposes a new minimum. If the player is already typing here,
		// select the whole amount so their next digits replace it; never focus the field
		// from elsewhere in the floating panel or steal focus from the board.
		if (acceptedBidChanged && document.activeElement === this.input) this.input.select();
	}

	/** Close because the auction ended (server-driven). Restores focus to the board. */
	end(): void {
		if (!this.isOpen()) return;
		this.closeAndRestore();
	}

	private async pass(): Promise<void> {
		if (!this.isOpen() || !this.data || this.passing) return;
		if (this.data.leading) {
			this.announceUnavailable?.(this.passHintEl.textContent!);
			return;
		}
		// Only the state of the game closes the dialog: a pass can be refused, when a bid of mine
		// was still on its way, and then I am still in the auction.
		this.passing = true;
		try { await this.data.onPass(); } finally { this.passing = false; }
	}

	private submitBid(): void {
		if (!this.data) return;
		const min = this.minBid();
		const amount = parseInt(this.input.value, 10);
		if (!Number.isFinite(amount) || amount < min || amount > this.data.playerMoney) {
			// This is local input feedback, not a game event: explain why activation cannot
			// proceed while leaving the server as the sole voice for accepted auction actions.
			this.bidRefused = true;
			this.renderAvailability();
			this.input.focus();
			this.input.select();
			this.announceUnavailable?.(this.unavailableHintEl.textContent!);
			return;
		}
		void this.data.onBid(amount);
		// Stay open: the server pushes the accepted bid back via update().
	}

	private minBid(): number {
		return minimumBid(this.data!.currentBid);
	}

	private render(): void {
		const d = this.data!;
		const min = this.minBid();

		// Re-localize static text on every render: init() may run before i18next has
		// finished loading, so the labels/buttons must be (re)translated once strings are
		// available (an auction always starts well after load).
		setText(this.bidBtn, t('auction_bid_button'));
		setText(this.passBtn, t('auction_pass_button'));
		setText(this.bidLabelEl, `${t('auction_current_bid')}:`);
		setText(this.moneyLabelEl, `${t('auction_your_money')}:`);
		setText(this.bidInputLabelEl, `${t('auction_your_bid')}:`);

		setText(this.titleEl, `${t('auction_title')} — ${d.squareName}`);
		// Full status, read by the screen reader when the dialog opens (aria-describedby).
		setText(this.descEl, d.currentBid > 0
			? t('auction_status_with_bid', {
				property: d.squareName,
				amount: d.currentBid,
				bidder: d.highestBidderName ?? '',
				seconds: d.secondsRemaining,
				money: d.playerMoney
			})
			: t('auction_status_no_bid', {
				property: d.squareName,
				seconds: d.secondsRemaining,
				money: d.playerMoney
			}));

		setText(this.bidAmountEl, d.currentBid > 0 ? money(d.currentBid) : t('auction_no_bids_yet'));
		// The bidder needs its connective ("de Berto"): the screen reader runs the row's
		// spans together as one line, and a bare name glued to the amount reads wrong.
		setText(this.bidderEl, d.highestBidderName ? t('auction_bid_by', { bidder: d.highestBidderName }) : '');
		setText(this.timerEl, String(d.secondsRemaining));
		// The reader's version of the big "58 s": a full sentence, since a bare number in
		// the reading order says nothing about what is counting down.
		setText(this.timerSrEl, t('auction_seconds_left', { seconds: d.secondsRemaining }));
		setText(this.moneyEl, money(d.playerMoney));

		this.input.min = String(min);
		this.input.max = String(d.playerMoney);
		// Don't clobber what the player is typing; only fix an empty / below-minimum value.
		if (document.activeElement !== this.input) {
			const current = parseInt(this.input.value, 10);
			if (!Number.isFinite(current) || current < min) {
				this.input.value = String(Math.min(min, d.playerMoney));
			}
		}
		this.renderAvailability();
	}

	/**
	 * What cannot be done now, and why: aria-disabled, NEVER the disabled attribute (project rule), so
	 * the controls stay focusable and activating them says the reason.
	 */
	private renderAvailability(): void {
		if (!this.data) return;
		const { playerMoney: money, leading } = this.data;
		const minimum = this.minBid();
		const canAfford = money >= minimum;
		setText(this.unavailableHintEl, !canAfford ? t('auction_cannot_afford', { minimum, money })
			: this.bidRefused ? t('auction_bid_out_of_range', { minimum, money }) : '');
		this.unavailableHintEl.hidden = !this.unavailableHintEl.textContent;
		describe(this.input, this.unavailableHintEl);
		describe(this.bidBtn, this.unavailableHintEl);
		this.input.setAttribute('aria-disabled', String(!canAfford));
		if (this.bidRefused) this.input.setAttribute('aria-invalid', 'true');
		else this.input.removeAttribute('aria-invalid');
		if (canAfford) this.bidBtn.removeAttribute('aria-disabled');
		else this.bidBtn.setAttribute('aria-disabled', 'true');

		setText(this.passHintEl, leading ? tSync('serverErrors.HIGHEST_BIDDER_CANNOT_PASS') : '');
		this.passHintEl.hidden = !leading;
		describe(this.passBtn, this.passHintEl);
		if (leading) this.passBtn.setAttribute('aria-disabled', 'true');
		else this.passBtn.removeAttribute('aria-disabled');
	}

	private closeAndRestore(): void {
		// Return the live regions to <body> before closing so later page-level
		// announcements are not trapped inside a hidden dialog.
		setAnnouncerHost(null);
		if (this.dialog?.open) this.dialog.close();
		this.data = null;
		const board = document.getElementById('board');
		const target = this.previousFocus && document.contains(this.previousFocus)
			? this.previousFocus
			: board;
		target?.focus();
		this.previousFocus = null;
	}
}

export const auctionDialog = new AuctionDialogClass();
