/**
 * The accessible name of a square of the property board: what a screen reader says when the
 * cursor lands on it. Pure: everything it says comes through its deps, so it owns no state.
 */
import { ownsWholeColorGroup } from './gameCommands.js';
import { squareGroupLabel } from './localizeSquare.js';
import type { Player, Square } from './models.js';

/** Where the label reads the board from, and the words it is said with. */
export interface SquareLabelDeps {
	square: (index: number) => Square;
	squares: () => Square[];
	players: () => Player[];
	/** The players where their tokens are DRAWN: a token mid-hop is on the square it is crossing. */
	visiblePlayers: () => Player[];
	myId: () => string | null;
	freeParkingPot: () => number;
	/** The game's own strings (prefix 'game.'). */
	t: (key: string, vars?: Record<string, any>) => string;
	/** Full keys, package words included. */
	tSync: (key: string) => string;
	money: (value: number | string) => string;
	localizeColor: (color?: string) => string;
	formatNumber: (value: number) => string;
}

export function propertySquareLabel(i: number, deps: SquareLabelDeps): string {
	const { t, tSync, money, localizeColor } = deps;
	const s = deps.square(i);
	const labelParts: string[] = [s.name || `${t('square')} ${i + 1}`];
	// Purchase price (ownable squares) vs the tax to pay (non-ownable tax squares) are distinct
	// fields, so a tax is never announced as a price.
	if (s.price) labelParts.push(`${t('price')}: ${money(s.price)}`);
	else if (s.amount) labelParts.push(`${t('tax')}: ${money(s.amount)}`);
	// Prefer the group's name ("Bro System") for screen readers; else a real colour word; a raw
	// hex value (e.g. "#8a5a2b") is meaningless read aloud, so it is skipped entirely.
	// Pass the raw full-key translator (NOT the game.-prefixing `t`): the group name key is already
	// a full key (e.g. "groups.g1"); squareGroupLabel prefixes its own fixed labels.
	const groupLabel = squareGroupLabel(s, tSync, localizeColor);
	if (groupLabel) labelParts.push(groupLabel);
	if (s.ownerId) {
		const myId = deps.myId();
		if (s.ownerId === myId) {
		// This is my property. Owning the WHOLE colour group is what unlocks building
		// houses and doubles the bare rent, so surface it distinctly from owning a
		// single square in the group.
		if (ownsWholeColorGroup(deps.squares(), s.color, myId)) {
			labelParts.push(t('you_own_whole_group'));
		} else {
			labelParts.push(t('you_own_property'));
		}
		} else {
		// Property belongs to another player
		const owner = deps.players().find(p => p.id === s.ownerId);
		const ownerName = owner ? owner.name : String(s.ownerId);
		labelParts.push(t('property_of', { owner: ownerName }));
		}
		// Buildings and mortgage state (so screen-reader users hear them too).
		const hotels = s.bigBuildings ?? 0;
		const houses = s.smallBuildings ?? 0;
		if (hotels > 0) labelParts.push(t('hotel_label'));
		else if (houses > 0) labelParts.push(t('houses_count', { count: houses }));
		if (s.mortgaged) labelParts.push(t('mortgaged_label'));
	}
	let label = labelParts.join('. ') + `. ${t('square')} ${i + 1}.`;
	if (s.key === 'free_parking') {
		// Surface the accumulated Free Parking pot right on the corner square so a
		// screen-reader user hears it while arrow-navigating (it is otherwise only shown
		// in the board centre). Stays silent when empty / the house rule is off (pot 0).
		const pot = deps.freeParkingPot();
		if (pot > 0) label += ` ${t('free_parking_pot_label', { amount: deps.formatNumber(pot) })}`;
	}
	const playersHere = deps.visiblePlayers().filter(p => p.position === i);
	if (playersHere.length > 0) {
		const playersList = playersHere.map(p => p.name).join(', ');
		label += ` ${t('players_label')}: ${playersList}.`;
	}
	return label;
}
