// dialogDescription.ts — how a dialog says the message it opens with, and leads to its answers.
//
// NVDA and JAWS read the description of a dialog on entry, and the focus goes straight to its answer.
// VoiceOver does not: on a Mac it reads the title and ignores the description (WebKit bug 282773), and
// on iOS it reads it again before each button. There the message is not a description: the focus
// starts on the message itself, as the ARIA Authoring Practices allow, and the answers follow it.
//
// This is the only place that tells them apart. The day one way serves everybody, it is here.

import { speechYieldsToFocus } from './browserCapabilities.js';

/** Call it before the dialog shows. `id` names the element with the message, or null for none. */
export function describeDialog(dialog: HTMLDialogElement, id: string | null): void {
	if (id === null || speechYieldsToFocus(document)) dialog.removeAttribute('aria-describedby');
	else dialog.setAttribute('aria-describedby', id);
}

/**
 * Whether the answers are to be operated, not browsed. For NVDA that takes an application, which keeps
 * it in focus mode; to VoiceOver it is one more stop, "web application", before the first answer.
 */
export function operateAnswers(buttons: HTMLElement, on: boolean): void {
	buttons.toggleAttribute('data-arrow-keys', on);
	if (on && !speechYieldsToFocus(document)) buttons.setAttribute('role', 'application');
	else buttons.removeAttribute('role');
}

/**
 * The title of a dialog worked with the arrows, said on opening: JAWS and NVDA go straight to the row
 * with the focus. VoiceOver reads the title by itself, and would hear it again over that row.
 */
export function sayTitle(title: string, announce?: (text: string) => void): void {
	if (!speechYieldsToFocus(document)) announce?.(title);
}

/** The same for the whole surface of a dialog that is worked with the arrows, not only its answers. */
export function operateSurface(surface: HTMLElement, titleId: string): void {
	if (speechYieldsToFocus(document)) return;
	surface.setAttribute('role', 'application');
	surface.setAttribute('aria-labelledby', titleId);
}

/** Where a dialog with a message opens, when that is the message: its first paragraph. */
export function messageToFocus(content: HTMLElement): HTMLElement | null {
	if (!speechYieldsToFocus(document) || !content.textContent?.trim()) return null;
	const message = content.querySelector<HTMLElement>('p') ?? content;
	message.tabIndex = -1;
	return message;
}
