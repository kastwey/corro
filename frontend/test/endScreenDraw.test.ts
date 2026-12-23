import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { dialogManager } from '../src/dialogManager.js';
import { resetEndScreen, showEndScreen } from '../src/endScreen.js';
import type { GameState } from '../src/models.js';

/** The end screen of a match nobody won, as it is read. */

setupDom();

function banner(partial: Partial<GameState>): string {
	installFakeI18next('en');
	resetEndScreen();
	showEndScreen({
		players: [{ id: 'a', name: 'Ana', finishPlace: 1 }, { id: 'b', name: 'Berto', finishPlace: 1 }], ...partial,
	} as unknown as GameState, 'a', { onDismissed: () => undefined });
	const text = document.querySelector('.end-screen__banner')!.textContent ?? '';
	assert.equal(document.querySelector('.end-screen__banner--win'), null);
	assert.equal(document.querySelector('.end-screen__winner-row'), null);
	dialogManager.close();
	return text;
}

test('a draw names no winner', () => {
	assert.equal(banner({}), 'The match ends in a draw.');
});

test('a chess draw says why', () => {
	assert.equal(banner({ chess: {
		whitePlayerId: 'a', blackPlayerId: 'b', startFen: '', fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',
		legalMoves: [], moves: [], inCheck: false, outcome: 'stalemate',
	} }), 'The match is a draw by stalemate: Berto has no legal move and is not in check.');
});
