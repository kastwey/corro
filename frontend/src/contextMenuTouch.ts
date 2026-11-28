/** A stationary touch can request the same menu as the native contextmenu event.
 * Open after release: moving focus mid-gesture can leave VoiceOver on the opener. */
export function installContextMenuTouch(
	surface: HTMLElement,
	getAnchor: (target: EventTarget | null) => HTMLElement | null,
	open: (anchor: HTMLElement) => void,
): void {
	let touch: { id: number; anchor: HTMLElement; x: number; y: number; at: number; context: boolean } | undefined;
	let consumed: { anchor: HTMLElement; until: number } | undefined;
	const doc = surface.ownerDocument;

	doc.addEventListener('pointerdown', event => {
		consumed = undefined;
		const anchor = getAnchor(event.target);
		touch = event.pointerType === 'touch' && event.isPrimary && anchor
			? { id: event.pointerId, anchor, x: event.clientX, y: event.clientY, at: event.timeStamp, context: false }
			: undefined;
	}, true);
	doc.addEventListener('pointermove', event => {
		if (touch?.id === event.pointerId && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 12) touch = undefined;
	}, true);
	const finish = (event: PointerEvent) => {
		if (touch?.id !== event.pointerId) return;
		const { anchor, at, context } = touch;
		touch = undefined;
		if (!context && (event.type !== 'pointerup' || event.timeStamp - at < 550)) return;
		const completed = { anchor, until: event.timeStamp + 350 };
		consumed = completed;
		setTimeout(() => { if (consumed === completed && anchor.isConnected) open(anchor); }, 0);
	};
	doc.addEventListener('pointerup', finish, true);
	doc.addEventListener('pointercancel', finish, true);
	surface.addEventListener('contextmenu', event => {
		const anchor = getAnchor(event.target);
		if (!anchor) return;
		// Some engines dispatch a plain MouseEvent even for a touch-generated context menu.
		const pointerType = (event as PointerEvent).pointerType;
		if (touch?.anchor === anchor && (!pointerType || pointerType === 'touch')) {
			event.preventDefault();
			event.stopImmediatePropagation();
			touch.context = true;
		} else if (consumed?.anchor === anchor && event.timeStamp <= consumed.until) {
			event.preventDefault();
			event.stopImmediatePropagation();
		}
	}, true);
	surface.addEventListener('click', event => {
		if (!consumed || consumed.anchor !== getAnchor(event.target) || event.timeStamp > consumed.until) return;
		event.preventDefault();
		event.stopImmediatePropagation();
	}, true);
	// A keyboard or screen-reader activation is a fresh interaction, not the touch's trailing click.
	doc.addEventListener('keydown', () => { consumed = undefined; }, true);
}
