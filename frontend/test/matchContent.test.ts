import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchContentCache, composeState } from '../src/matchContent.js';
import { MATCH_CONTENT_KEYS } from '../src/models.js';
import type { MatchContent, Square, WireGameState } from '../src/models.js';

const square = (id: number, extra: Partial<Square> = {}): Square =>
	({ id, name: `Square ${id}`, x: id, y: 0, smallBuildings: 0, bigBuildings: 0, mortgaged: false, ...extra });

function content(): MatchContent {
	return {
		squares: [square(10), square(11, { price: 60, rent: [2, 10] }), square(12, { price: 100 })],
		decks: [{ id: 'luck' }],
		currency: { symbol: 'C', code: 'CRD' },
		settings: { startingMoney: 1500 },
		boardName: { en: 'Test board' },
	} as unknown as MatchContent;
}

function wire(extra: Partial<WireGameState> = {}): WireGameState {
	return {
		contentId: 'match-1',
		gameType: 'property',
		players: [{ id: 'ana', name: 'Ana' }],
		bank: { money: 1000 },
		currentTurn: 'ana',
		ownership: [],
		...extra,
	} as unknown as WireGameState;
}

test('a composed state carries the state as it arrived and the content beside it', () => {
	const held = content();
	const state = composeState(wire(), held);

	assert.equal(state.contentId, 'match-1');
	assert.equal(state.currentTurn, 'ana');
	assert.deepEqual(state.players, [{ id: 'ana', name: 'Ana' }]);
	assert.equal(state.decks, held.decks);
	assert.equal(state.currency, held.currency);
	assert.equal(state.settings, held.settings);
	assert.deepEqual(state.boardName, { en: 'Test board' });
	assert.equal('squareStates' in state, false, 'the overlay is folded into the squares');
});

test('content wins over an empty placeholder left in the state', () => {
	const held = content();
	const state = composeState(wire({ decks: [], squares: [] } as unknown as Partial<WireGameState>), held);
	assert.equal(state.decks, held.decks);
	assert.equal(state.squares.length, 3);
});

test('the squares are the content squares with what happened to them, matched by position', () => {
	const held = content();
	const state = composeState(wire({
		squareStates: [
			{ index: 2, ownerId: 'ana', smallBuildings: 0, bigBuildings: 0, mortgaged: true },
			{ index: 1, ownerId: 'berto', smallBuildings: 3, bigBuildings: 1, mortgaged: false },
		],
	}), held);

	assert.deepEqual(state.squares.map(s => s.id), [10, 11, 12]);
	assert.deepEqual(state.squares[1], square(11, { price: 60, rent: [2, 10], ownerId: 'berto', smallBuildings: 3, bigBuildings: 1 }));
	assert.deepEqual(state.squares[2], square(12, { price: 100, ownerId: 'ana', mortgaged: true }));
});

test('a square nothing happened to is the content square: unowned, unbuilt, unmortgaged', () => {
	const held = content();
	const state = composeState(wire({
		squareStates: [{ index: 1, ownerId: 'ana', smallBuildings: 0, bigBuildings: 0, mortgaged: false }],
	}), held);

	assert.equal(state.squares[0], held.squares[0]);
	assert.equal(state.squares[0].ownerId, undefined);
	assert.equal(state.squares[0].smallBuildings, 0);
	assert.equal(state.squares[0].mortgaged, false);
});

test('a state with no square list, or a null one, leaves every square as the content has it', () => {
	const held = content();
	assert.deepEqual(composeState(wire(), held).squares, held.squares);
	assert.deepEqual(composeState(wire({ squareStates: null }), held).squares, held.squares);
});

test('an entry without an owner changes the square and names no owner', () => {
	const state = composeState(wire({
		squareStates: [{ index: 0, ownerId: null, smallBuildings: 1, bigBuildings: 0, mortgaged: false }],
	}), content());
	assert.equal('ownerId' in state.squares[0], false);
	assert.equal(state.squares[0].smallBuildings, 1);
});

test('composing never writes to the content: the next state starts from clean squares', () => {
	const held = content();
	const before = structuredClone(held);
	composeState(wire({
		squareStates: [{ index: 1, ownerId: 'ana', smallBuildings: 2, bigBuildings: 0, mortgaged: false }],
	}), held);
	assert.deepEqual(held, before);
	assert.equal(composeState(wire(), held).squares[1].ownerId, undefined, 'a square sold back is unowned again');
});

test('a family without squares composes an empty board', () => {
	const state = composeState(wire(), { journeyDeck: [{ id: 'go' }] } as unknown as MatchContent);
	assert.deepEqual(state.squares, []);
	assert.deepEqual(state.journeyDeck, [{ id: 'go' }]);
});

test('the cache composes only the states of the content it holds', () => {
	const cache = new MatchContentCache();
	assert.equal(cache.compose(wire()), null, 'nothing is held yet');
	assert.equal(cache.compose(wire({ contentId: undefined } as unknown as Partial<WireGameState>)), null,
		'a state naming no content is not completed from thin air');

	cache.store({ contentId: 'match-1', content: content() });
	assert.equal(cache.compose(wire())?.squares.length, 3);
	assert.equal(cache.compose(wire({ contentId: 'match-2' })), null);
});

test('a new match replaces the held content', () => {
	const cache = new MatchContentCache();
	cache.store({ contentId: 'match-1', content: content() });
	cache.store({ contentId: 'match-2', content: { ...content(), boardName: { en: 'Rematch' } } });

	assert.equal(cache.compose(wire()), null, 'the last match is gone');
	assert.deepEqual(cache.compose(wire({ contentId: 'match-2' }))?.boardName, { en: 'Rematch' });
});

test('each composition is its own object, and nothing recomposes a state behind its back', () => {
	const cache = new MatchContentCache();
	cache.store({ contentId: 'match-1', content: content() });
	const arrived = wire();
	const first = cache.compose(arrived);
	assert.notEqual(first, arrived);
	assert.notEqual(cache.compose(arrived), first, 'the caller composes once and keeps the result');
});

test('the content keys are exactly the members a state travels without', () => {
	assert.equal(new Set(MATCH_CONTENT_KEYS).size, MATCH_CONTENT_KEYS.length);
	for (const key of ['squares', 'decks', 'tokens', 'groups', 'settings', 'currency', 'sheddingDeck', 'chessRules']) {
		assert.ok((MATCH_CONTENT_KEYS as readonly string[]).includes(key), key);
	}
	for (const key of ['players', 'bank', 'currentTurn', 'packageToken', 'gameType', 'contentId', 'chess', 'shedding']) {
		assert.equal((MATCH_CONTENT_KEYS as readonly string[]).includes(key), false, key);
	}
});
