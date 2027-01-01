import { LinkedMenuActions, popupMenu, type PopupMenuItem } from './popupMenu.js';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

/** How far back the menu goes: what was missed a moment ago, not the whole match. */
const LAST_ANNOUNCEMENTS = 10;

/** The last things said, newest first, to read again or to hear again. The keys that walk them do
 *  not exist on a phone. */
export function lastAnnouncementsItem(
	history: readonly string[], say: (text: string) => void, t: Translate,
): PopupMenuItem {
	const label = t('game.actions.last_announcements');
	const actionKey = 'lastAnnouncements';
	if (history.length === 0) return { actionKey, label, disabled: true, reason: t('game.history_empty') };
	return {
		actionKey,
		label,
		submenu: {
			items: history.slice(-LAST_ANNOUNCEMENTS).reverse().map(text => ({ label: text, onSelect: () => say(text) })),
		},
	};
}

/** The floating questions that were left open to look at the board. An auction has an action of its own. */
export function openDialogItems(doc: Document, t: Translate): PopupMenuItem[] {
	return Array.from(doc.querySelectorAll<HTMLElement>('dialog[open][data-modal="false"]:not(.auction-dialog)'))
		.map((dialog, index) => ({
			actionKey: `dialog-${index}`,
			label: t('game.actions.back_to_dialog', { title: dialog.querySelector('.dialog-title')?.textContent?.trim() ?? '' }),
			onSelect: () => { enterDialog(dialog); },
		}));
}

/** Put the focus back inside an open floating dialog. Its first stop in document order, a line to
 *  read included (a phone opens on the question itself), is where it lands when it opens. */
export function enterDialog(dialog: HTMLElement): boolean {
	// Minimized to its title bar, its buttons are display:none and cannot take the focus.
	if (dialog.classList.contains('dialog--minimized')) {
		dialog.classList.remove('dialog--minimized');
		(dialog as unknown as { syncMinimize?: () => void }).syncMinimize?.();
	}
	const target = dialog.querySelector<HTMLElement>('[autofocus][tabindex="-1"], [tabindex="0"], button:not(.dialog-minimize), [href], input, select, textarea');
	target?.focus();
	return !!target;
}

/** Context menus share actual buttons with the rotor where the browser exposes the native API. */
export class BoardActionMenus {
	private readonly links = new Map<HTMLElement, LinkedMenuActions>();
	private anchors = new Set<HTMLElement>();

	constructor(
		private readonly getItems: (anchor: HTMLElement, opener: HTMLElement) => PopupMenuItem[],
		private readonly focus: (opener: HTMLElement) => void,
		private readonly announce: (text: string) => void,
	) {}

	sync(anchors: readonly HTMLElement[]): void {
		const current = new Set(anchors);
		for (const anchor of this.anchors) {
			if (!current.has(anchor) && popupMenu.isOpenFor(anchor)) popupMenu.close(false);
		}
		this.anchors = current;
		for (const [anchor, actions] of this.links) {
			if (current.has(anchor)) continue;
			actions.dispose();
			this.links.delete(anchor);
		}
		for (const anchor of anchors) {
			popupMenu.refreshAvailability(anchor);
			if (!('ariaActionsElements' in anchor) || popupMenu.isOpenFor(anchor)) continue;
			let actions = this.links.get(anchor);
			if (!actions) {
				actions = new LinkedMenuActions(anchor, key => this.activate(anchor, anchor, key, true));
				this.links.set(anchor, actions);
			}
			actions.sync(this.getItems(anchor, anchor));
		}
	}

	/** What an anchor offers has a new name: say it in its rotor as well. */
	refresh(anchor: HTMLElement): void {
		if (!popupMenu.isOpenFor(anchor)) this.links.get(anchor)?.sync(this.getItems(anchor, anchor));
	}

	/** `section` is one part of the menu, opened on its own: its entries answer for themselves. */
	open(anchor: HTMLElement, opener: HTMLElement, label: string, items = this.getItems(anchor, opener), onCancel?: () => void, section = false): void {
		if (popupMenu.isOpenFor(anchor)) return;
		const linkedActions = this.links.get(anchor);
		linkedActions?.sync(this.getItems(anchor, opener));
		const now = (key: string) => this.getItems(anchor, opener).find(item => item.actionKey === key);
		popupMenu.open({
			ariaLabel: label, anchor, linkedActions: section ? undefined : linkedActions, announce: this.announce,
			onCancel,
			reflectAnchorExpansion: anchor.hasAttribute('aria-expanded'),
			items: items.map(item => item.actionKey && !section
				? {
					...item,
					get disabled() { return now(item.actionKey!)?.disabled; },
					get reason() { return now(item.actionKey!)?.reason; },
					onSelect: () => this.activate(anchor, opener, item.actionKey!, false),
				}
				: item),
			onClose: () => {
				this.focus(opener);
				linkedActions?.sync(this.getItems(anchor, anchor));
			},
		});
	}

	private activate(anchor: HTMLElement, opener: HTMLElement, key: string, fromRotor: boolean): void {
		if (!anchor.isConnected || anchor.closest('[hidden]') || document.querySelector('dialog:modal')) return;
		const item = this.getItems(anchor, opener).find(item => item.actionKey === key);
		if (!item || item.disabled) {
			if (item?.reason) this.announce(item.reason);
		} else if (item.submenu) {
			// The rotor has no levels: it opens this part of the menu.
			this.open(anchor, opener, item.submenu.ariaLabel ?? item.label, item.submenu.items, undefined, true);
		} else {
			item.onSelect?.();
		}
		// Older WebKit can leave focus on the target. Do not touch an intentional focus change
		// (a dialog or submenu), or re-focus the opener when WebKit already preserved it.
		if (fromRotor) setTimeout(() => {
			const target = this.links.get(anchor)?.get(key);
			if (target && document.activeElement === target) this.focus(opener);
		}, 0);
	}
}
