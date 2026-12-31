// dialogDescription.ts — the message a dialog reads when it opens.

import { prefersTouchInteraction } from './browserCapabilities.js';

/**
 * How long the message stays attached to its dialog on a touch screen. VoiceOver on iOS reads the
 * description of a dialog again before each of its buttons, not just on entry, so once it has been
 * read it goes. The message is still in the page to flick to.
 */
export const DESCRIPTION_HEARD_MS = 1000;

const pending = new WeakMap<HTMLDialogElement, number>();

/** Call it each time the dialog opens: `id` names the element to read, or null for none. */
export function describeOnOpening(dialog: HTMLDialogElement, id: string | null): void {
	window.clearTimeout(pending.get(dialog));
	pending.delete(dialog);
	if (id === null) {
		dialog.removeAttribute('aria-describedby');
		return;
	}
	dialog.setAttribute('aria-describedby', id);
	if (!prefersTouchInteraction(document)) return;
	pending.set(dialog, window.setTimeout(() => dialog.removeAttribute('aria-describedby'), DESCRIPTION_HEARD_MS));
}
