/**
 * The one grammar for a colour that arrives as DATA (a player, a seat, a group — all of which can
 * originate in an uploaded package) before it is written into a `style`.
 *
 * Accepted: a hexadecimal colour (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) or a single CSS colour
 * word (`red`, `lightblue`). Nothing else: no functions, so no `url(...)` that would make every
 * client fetch a foreign address, and no `;` that would add declarations of its own.
 */
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_WORD = /^[a-z]{3,32}$/i;

/** The neutral grey a piece wears when its colour is missing or refused. */
export const NEUTRAL_COLOR = '#888888';

/** `value` when it is a plain colour, `fallback` (neutral grey unless told otherwise) when not. */
export function safeCssColor(value: string | null | undefined, fallback: string = NEUTRAL_COLOR): string {
	return value && (HEX_COLOR.test(value) || COLOR_WORD.test(value)) ? value : fallback;
}
