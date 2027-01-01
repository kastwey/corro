/**
 * Unlock codes: the hidden door (a key chord, or a shake on a phone) that reveals the boards
 * sharing a code, and keeping what has been unlocked with the account rather than one browser.
 */
import { ShippedBoard } from '../models.js';
import { gameClient } from '../gameClient.js';
import {
	hasUnlockCode, addUnlockCode, setAccountUnlockCodes, unlockCodesToAdopt, unlockHeaderValue,
} from '../unlockCodes.js';
import { i18nBinder } from '../i18nBinder.js';
import { dialogManager } from '../dialogManager.js';
import { adoptUnlockCodes, type AccountSession } from '../account.js';
import { listenForShake, requestShakePermission } from '../shakeGesture.js';
import { ShakeRoll } from '../shakeRoll.js';
import { refreshShakeSetting } from '../shakeSetting.js';
import { t, showError, getElement, pickPackageName } from './ui.js';

/** What the unlock door needs from the rest of the lobby. */
export interface BoardUnlockDeps {
	/** Say something through the lobby's spoken region. */
	announce(text: string): void;
	/** The shipped boards on offer right now (the create form owns them). */
	boards(): readonly ShippedBoard[];
	/** Replace the boards on offer and repaint the picker. */
	showBoards(boards: ShippedBoard[]): void;
	/** The shake setting, told when motion has just been granted. */
	shakeRoll: ShakeRoll;
}

export class BoardUnlock {
	/** Whether this page has a session, so unlock codes know if there is an account to reach. */
	private signedIn = false;

	constructor(private readonly deps: BoardUnlockDeps) {}

	/**
	 * Ctrl+Shift+Alt+C opens the unlock-code prompt (a self-hosting feature): entering a code reveals
	 * the hidden boards that share it. Keyed off `code` (physical C key) so an Alt-modified character on
	 * some layouts doesn't miss. A deliberately obscure chord — it isn't discoverable by accident, which
	 * is the point.
	 */
	setupUnlockShortcut(): void {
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
				this.deps.shakeRoll.adoptGrant();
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
			this.deps.announce(t('lobby.unlock.already', 'That code is already active.'));
			return;
		}
		try {
			const before = new Set(this.deps.boards().map(b => b.id));
			const boards = await gameClient.getShippedBoards(code);
			const revealed = boards.filter(b => !before.has(b.id));
			if (revealed.length === 0) {
				this.deps.announce(t('lobby.unlock.none', 'No board was unlocked with that code.'));
				return;
			}
			addUnlockCode(code);
			// Straight onto the account too, when there is one. Waiting for the next page load
			// would mean unlocking on a laptop and finding nothing on the phone until the laptop
			// happened to be opened again.
			void this.rememberUnlockCodeOnAccount(code);
			this.deps.showBoards(boards);
			const lang = i18nBinder.getCurrentLanguage();
			const names = revealed.map(b => pickPackageName(b.name, lang)).join(', ');
			this.deps.announce(t('lobby.unlock.revealed', 'Unlocked: {{names}}').replace('{{names}}', names));
		} catch (error) {
			console.error('Error applying unlock code:', error);
			showError(t('lobby.unlock.error', 'Could not check that code.'));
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
	async carryUnlockCodes(session: AccountSession): Promise<void> {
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
			if (boards.length === this.deps.boards().length) return;
			this.deps.showBoards(boards);
		} catch (error) {
			console.error('Error re-reading the boards this account unlocks:', error);
		}
	}
}
