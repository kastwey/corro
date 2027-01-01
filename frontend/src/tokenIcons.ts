/**
 * tokenIcons.ts — inline SVG icons for the player tokens (game pieces).
 *
 * These replace the previous emoji tokens. They are purely decorative:
 * every render marks the SVG `aria-hidden="true"` and `focusable="false"`,
 * and the accessible information is always the token's localized NAME, which
 * callers render as visible/located text next to the icon.
 *
 * Icons are package drawings on a 24x24 grid, server-sanitised to a closed SVG subset and
 * validated again here (svgArt.ts). A part drawn in `currentColor` inherits the surrounding
 * text/player color, so a token keeps its player's colour wherever the engine shows it.
 */

import type { TokenInfo } from './models.js';
import { escapeHtml } from './escapeHtml.js';
import { chessKingEmblem, type ChessSide } from './chessPieceArt.js';
import { sanitizeSvgArt } from './svgArt.js';

// Tokens a package brought (id -> {svg path-data, nameKey}); empty for built-in boards.
const packageTokens = new Map<string, TokenInfo>();

/** The engine's own tokens, for a family whose players choose none: the server gives each seat one
 *  of these (IGameFamily.SeatToken), so every surface that shows a token shows the colour. */
const ENGINE_TOKENS: Readonly<Record<string, { side: ChessSide; nameKey: string }>> = {
	'side-white': { side: 'white', nameKey: 'game.chess_side_white' },
	'side-black': { side: 'black', nameKey: 'game.chess_side_black' },
	'side-undecided': { side: 'undecided', nameKey: 'game.chess_side_undecided' },
};

/** Registers the current game/package's tokens so {@link tokenIconHtml} renders their icons. */
export function setPackageTokens(tokens: TokenInfo[] | undefined): void {
	packageTokens.clear();
	for (const t of tokens ?? []) packageTokens.set(t.id, t);
}

/** The package token ids (in declaration order), or [] when the built-in set is in use. */
export function packageTokenIds(): string[] { return [...packageTokens.keys()]; }

/** The i18n name key of a token (for the accessible/visible label), if it is known. */
export function tokenNameKey(id: string): string | undefined {
	return packageTokens.get(id)?.nameKey ?? ENGINE_TOKENS[id]?.nameKey;
}

/**
 * Return decorative inline SVG markup for a token. Always `aria-hidden`. A board whose players
 * choose a token ships its own set, and this renders the package's drawing; a generic disc is only a defensive fallback for an unknown id or a drawing that fails validation.
 * @param token Token id.
 * @param className CSS class for the <svg> element.
 */
export function tokenIconHtml(token: string, className = 'token-icon'): string {
	const engineToken = ENGINE_TOKENS[token];
	if (engineToken && !packageTokens.has(token)) return chessKingEmblem(engineToken.side, className);
	const inner = sanitizeSvgArt(packageTokens.get(token)?.svg)
		?? '<circle cx="12" cy="12" r="7"/>'; // unknown id or rejected drawing: neutral disc
	return `<svg class="${escapeHtml(className)}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">${inner}</svg>`;
}
