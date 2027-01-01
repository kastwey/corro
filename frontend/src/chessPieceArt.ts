// chessPieceArt.ts — the six chess pieces, drawn for this board.
//
// One silhouette per piece and nothing about its colour: the stylesheet fills and outlines it
// (.chess-piece--light / --dark), so both sides are the same drawing and every piece keeps an
// outline that reads on both square colours. Purely decorative; the square's name says what
// stands on it.

import { escapeHtml } from './escapeHtml.js';

/** Keyed by lowercase FEN letter, in a 45×45 box. `lines` are the inner strokes. */
const PIECES: Readonly<Record<string, { shapes: string; lines: string }>> = {
	p: {
		shapes: '<path d="M22.5 9a6 6 0 0 1 4 10.5h2.2v3.2h-2.6c.5 4.6 2.5 7.7 5.5 10.3 1.6 1.4 2.4 2.7 2.4 4.5V40h-23v-2.5c0-1.8.8-3.1 2.4-4.5 3-2.6 5-5.7 5.5-10.3h-2.6v-3.2h2.2A6 6 0 0 1 22.5 9z"/>',
		lines: '<path d="M19 22.7h7M13.5 35.2h18"/>',
	},
	r: {
		shapes: '<path d="M11.5 8h5.3v3.6h3.2V8h5v3.6h3.2V8h5.3v8.7l-3.5 3.1 1.2 11.4 3.5 3.3V40h-23v-5.5l3.5-3.3 1.2-11.4-3.5-3.1z"/>',
		lines: '<path d="M15 19.8h15M14 31.2h17M12.5 35.6h20"/>',
	},
	n: {
		shapes: '<path d="M13.5 40c-.4-7.3 5.2-10.6 7-16.2-2.3 1.5-4.9 1.6-6.7 3.3-1.2 1.1-1.3 3-2.9 3.3-2 .4-4.3-1.9-3.9-4 .6-3.2 4.2-7 5.3-10.7.6-2 1.7-3.6 3.4-4.8L15 6.5l5.5 2.4L23 5.5l2.2 4.3C32.2 11.5 36 19 36 28.5V40z"/>',
		lines: '<path d="M25.2 9.8c5 4.2 6.8 11 6.5 21M20.5 23.8c1.3-.9 2.3-2.2 2.8-3.8"/><circle cx="17.3" cy="16.3" r="1.3" class="chess-piece__dot"/><circle cx="10.2" cy="26.6" r=".9" class="chess-piece__dot"/>',
	},
	b: {
		shapes: '<path d="M22.5 10.5c5 3.4 8.5 7.9 8.5 12.9 0 2.9-1.4 5.1-3.6 6.8l1.3 4c3.4.4 5.8 1.5 5.8 4V40h-24v-1.8c0-2.5 2.4-3.6 5.8-4l1.3-4c-2.2-1.7-3.6-3.9-3.6-6.8 0-5 3.5-9.5 8.5-12.9z"/><circle cx="22.5" cy="8" r="2.8"/>',
		lines: '<path d="M26.3 14.5l-4.3 8.3M17.6 30.2h9.8M16.3 34.2h12.4"/>',
	},
	q: {
		shapes: '<path d="M8.5 14.5l6 10.5 1.3-13.5 4.5 12 2.2-14 2.2 14 4.5-12 1.3 13.5 6-10.5-3.6 17.6 1.6 4.4V40h-24v-3.5l1.6-4.4z"/>'
			+ '<circle cx="8.3" cy="13" r="2.3"/><circle cx="15.7" cy="9.8" r="2.3"/><circle cx="22.5" cy="7.8" r="2.3"/><circle cx="29.3" cy="9.8" r="2.3"/><circle cx="36.7" cy="13" r="2.3"/>',
		lines: '<path d="M12.3 29.3c6.5-1.9 13.9-1.9 20.4 0M12.8 33.4c6.3-1.7 13.1-1.7 19.4 0"/>',
	},
	k: {
		shapes: '<path d="M21 4h3v3h3v3h-3v4.5h-3V10h-3V7h3z"/><path d="M22.5 15.5c3-4.8 13.5-4.5 13.5 3.2 0 4.8-4.2 7.9-5.2 12.3l3.2 4.5V40H11v-4.5l3.2-4.5C13.2 26.6 9 23.5 9 18.7c0-7.7 10.5-8 13.5-3.2z"/>',
		lines: '<path d="M22.5 15.5V28M14.2 31c5.3-1.7 11.3-1.7 16.6 0M12.6 35.3c6.3-1.7 13.5-1.7 19.8 0"/>',
	},
};

/** The part of the 45×45 box the drawings use. */
const VIEW_BOX = '3.5 3 38 39';

/** What a king emblem is painted with. Both sides carry an outline of the opposite tone, so they
 *  read on any player colour and in both themes. */
const EMBLEM_INK = {
	white: { fill: '#ffffff', line: '#14161f' },
	black: { fill: '#14161f', line: '#ffffff' },
} as const;

/** The side a player stands for, or both while the colours are still to be drawn. */
export type ChessSide = keyof typeof EMBLEM_INK | 'undecided';

function paintedKing(side: keyof typeof EMBLEM_INK): string {
	const { shapes, lines } = PIECES.k;
	const { fill, line } = EMBLEM_INK[side];
	return `<g fill="${fill}" stroke="${line}" stroke-width="2" stroke-linejoin="round">${shapes}</g>`
		+ `<g fill="none" stroke="${line}" stroke-width="1.8" stroke-linecap="round">${lines}</g>`;
}

/** One vertical half of the drawing: an inner viewport cuts at its own edges, with no clip ids. */
const half = (x: number, drawing: string): string =>
	`<svg x="${x}" y="3" width="19" height="39" viewBox="${x} 3 19 39">${drawing}</svg>`;

/** The king that stands for a player beside their name, as decorative inline SVG. Painted with
 *  attributes instead of the board's stylesheet, which the lobby does not load. */
export function chessKingEmblem(side: ChessSide, className: string): string {
	const drawing = side === 'undecided'
		? half(3.5, paintedKing('white')) + half(22.5, paintedKing('black'))
		: paintedKing(side);
	return `<svg class="${escapeHtml(className)}" viewBox="${VIEW_BOX}" aria-hidden="true" focusable="false">${drawing}</svg>`;
}

/** The drawing for a lowercase FEN letter, as markup for an aria-hidden host. */
export function chessPieceSvg(letter: string): string {
	const { shapes, lines } = PIECES[letter];
	return `<svg viewBox="${VIEW_BOX}" focusable="false"><g class="chess-piece__shape">${shapes}</g>`
		+ `<g class="chess-piece__lines">${lines}</g></svg>`;
}
