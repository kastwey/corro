import { tokenIconHtml } from '../tokenIcons.js';

export interface SavedGameRowData {
	/** Token id of the seat, or '' when the seat has none (no icon is drawn then). */
	tokenKey: string;
	/** Display name of the table: the board name, or the game id when there is none. */
	name: string;
	statusText: string;
	connectedText: string;
	createdText: string;
}

/**
 * Build the text part of a "your games" row. The board name is free text chosen by whoever created
 * the table and the other labels are translations a package may have replaced, so every piece is
 * written as TEXT: none of them is ever parsed as markup.
 */
export function createSavedGameInfo(data: SavedGameRowData): HTMLElement {
	const info = document.createElement('div');
	info.className = 'saved-game-info';

	const icon = document.createElement('span');
	icon.className = 'saved-game-icon';
	// tokenIconHtml is engine-owned markup whose only package input is server-sanitized SVG path data.
	if (data.tokenKey) icon.innerHTML = tokenIconHtml(data.tokenKey);
	info.appendChild(icon);

	// The pieces are joined with a non-breaking space so screen readers do not run the
	// texts together (a flex `gap` is purely visual and is not spoken).
	const piece = (className: string, text: string, lead = '\u00a0'): void => {
		const span = document.createElement('span');
		span.className = className;
		span.textContent = `${lead}${text}`;
		info.appendChild(span);
	};
	piece('saved-game-name', data.name, '');
	piece('saved-game-status', data.statusText);
	if (data.connectedText) piece('saved-game-connected', data.connectedText);
	if (data.createdText) piece('saved-game-created', data.createdText);
	return info;
}
