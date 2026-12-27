import { LinkedMenuActions, popupMenu, type PopupMenuItem } from './popupMenu.js';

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

	open(anchor: HTMLElement, opener: HTMLElement, label: string, items = this.getItems(anchor, opener), onCancel?: () => void): void {
		if (popupMenu.isOpenFor(anchor)) return;
		const linkedActions = this.links.get(anchor);
		linkedActions?.sync(items);
		const now = (key: string) => this.getItems(anchor, opener).find(item => item.actionKey === key);
		popupMenu.open({
			ariaLabel: label, anchor, linkedActions, announce: this.announce,
			onCancel,
			reflectAnchorExpansion: anchor.hasAttribute('aria-expanded'),
			items: items.map(item => item.actionKey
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
