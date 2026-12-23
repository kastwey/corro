import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { dialogManager } from '../src/dialogManager.js';
import { resetEndScreen, showEndScreen } from '../src/endScreen.js';
import type { GameState } from '../src/models.js';

/** What the end screen says above its table: a match nobody won, and how a chess match ended. */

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

test('a chess match that was won repeats how, under the banner', () => {
	const read = (partial: object): string[] => {
		installFakeI18next('en');
		resetEndScreen();
		showEndScreen({
			winnerId: 'b', winnerName: 'Berto',
			players: [{ id: 'a', name: 'Ana', finishPlace: 2 }, { id: 'b', name: 'Berto', finishPlace: 1 }], ...partial,
		} as unknown as GameState, 'a', { onDismissed: () => undefined });
		const lines = [...document.querySelectorAll('.end-screen > p')].map(line => line.textContent ?? '');
		dialogManager.close();
		return lines;
	};
	const chess = { whitePlayerId: 'a', blackPlayerId: 'b', startFen: '', fen: '', legalMoves: [], inCheck: false };
	assert.deepEqual(read({ chess: { ...chess, outcome: 'checkmate',
		moves: [{ uci: 'd8h4', san: 'Qh4#', white: false, piece: 'q' }] } }),
	['🏆 Berto won the game!', 'Berto moves $t(game.chess_the_queen) from d8 to h4. Checkmate.']);
	assert.deepEqual(read({ chess: { ...chess, moves: [] } }), ['🏆 Berto won the game!', 'You resign the match.']);
	assert.deepEqual(read({}), ['🏆 Berto won the game!'], 'no other family says anything more');
});

test('a draw names no winner', () => {
	assert.equal(banner({}), 'The match ends in a draw.');
});

test('a chess draw says why', () => {
	assert.equal(banner({ chess: {
		whitePlayerId: 'a', blackPlayerId: 'b', startFen: '', fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',
		legalMoves: [], moves: [], inCheck: false, outcome: 'stalemate',
	} }), 'The match is a draw by stalemate: Berto has no legal move and is not in check.');
});
