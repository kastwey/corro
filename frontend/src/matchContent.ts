// matchContent.ts — Put a match's content back into the states the server sends without it.
//
// Boards, deck catalogues, rules in effect and the static part of every square do not change
// while a match is played, so the server sends them once (MatchContent) and each state names
// the content it belongs to (contentId). This is the one place the two are joined again: the
// rest of the client keeps reading a complete GameState. Pure: no DOM, no connection.

import type { GameState, MatchContent, MatchContentMessage, Square, SquareState, WireGameState } from './models.js';

/** The squares of a state: the content's squares, each with what the match has done to it. */
function overlaySquares(squares: Square[] | undefined, states: SquareState[] | null | undefined): Square[] {
	const byIndex = new Map((states ?? []).map(state => [state.index, state]));
	return (squares ?? []).map((square, index) => {
		const state = byIndex.get(index);
		if (!state) return square;
		const changed: Square = {
			...square,
			smallBuildings: state.smallBuildings,
			bigBuildings: state.bigBuildings,
			mortgaged: state.mortgaged,
		};
		if (state.ownerId) changed.ownerId = state.ownerId;
		return changed;
	});
}

/** A wire state and its content as one GameState. A new object each call: compose once per state. */
export function composeState(wire: WireGameState, content: MatchContent): GameState {
	const { squareStates, ...state } = wire;
	return { ...state, ...content, squares: overlaySquares(content.squares, squareStates) };
}

/** The content of the match being played. One match at a time: a new one replaces the last. */
export class MatchContentCache {
	private contentId: string | null = null;
	private content: MatchContent | null = null;

	store(message: MatchContentMessage): void {
		this.contentId = message.contentId;
		this.content = message.content;
	}

	/** The composed state, or null when this state belongs to content that is not held. */
	compose(wire: WireGameState): GameState | null {
		if (this.content === null || this.contentId !== wire.contentId) return null;
		return composeState(wire, this.content);
	}
}
