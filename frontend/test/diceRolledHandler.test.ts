import test from 'node:test';
import assert from 'node:assert/strict';
import { DiceRolledHandler } from '../src/commands/DiceRolledHandler.js';
import type { CommandContext } from '../src/commands/index.js';
import type { CommandResponse, DiceRolledResponse, GameState } from '../src/models.js';

function buildContext(myPlayerId: string) {
	let armed = 0;
	const emitted: { event: string; data: unknown }[] = [];
	const context: CommandContext = {
		gameState: null,
		myPlayerId,
		announce: () => {},
		emit: (event, data) => { emitted.push({ event, data }); },
		updateGameState: () => {},
		armForMove: () => { armed++; },
	};
	return { context, emitted, get armed() { return armed; } };
}

function diceRolled(overrides: Partial<DiceRolledResponse> = {}): CommandResponse {
	const base: DiceRolledResponse = {
		type: 'DICE_ROLLED',
		playerId: 'me',
		playerName: 'Me',
		die1: 2,
		die2: 5,
		total: 7,
		isDoubles: false,
		fromPosition: 0,
		toPosition: 7,
		canBuySquare: false,
		canAfford: false,
		...overrides,
	};
	return base as unknown as CommandResponse;
}

test('DICE_ROLLED primes only the local roll gate, before the state arrives', () => {
	const h = buildContext('me');
	new DiceRolledHandler().handle(diceRolled(), h.context);
	assert.equal(h.armed, 1);
	assert.deepEqual(h.emitted, [{ event: 'diceRolled', data: {
		playerId: 'me', die1: 2, die2: 5, isDoubles: false, bonusDie: undefined, bonusDieValue: undefined, isMe: true,
	} }]);
});

for (const [scenario, response] of Object.entries({
	'rival roll': { playerId: 'rival', toPosition: 20 },
	'failed holding escape': { stillHeld: true },
	'pending Bus choice': { requiresBusChoice: true },
})) {
	test(`DICE_ROLLED still paints the dice without priming the movement gate for a ${scenario}`, () => {
		const h = buildContext('me');
		new DiceRolledHandler().handle(diceRolled(response), h.context);
		assert.equal(h.armed, 0);
		assert.deepEqual(h.emitted.map(e => e.event), ['diceRolled']);
	});
}

/**
 * A deferred turn refresh must read the live game state rather than the snapshot captured
 * when the response arrived; otherwise a completed state-driven operation can be resurrected.
 */
test('the deferred turn refresh emits the CURRENT game state, not the one captured at response time', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });

	const staleState = { currentTurn: 'rival' } as unknown as GameState;
	const currentState = { currentTurn: 'me' } as unknown as GameState;

	// A LIVE context (getter), mirroring gameManager.createCommandContext: reading
	// `gameState` always returns whatever is current — not the value at handle() time.
	let current: GameState = staleState;
	const emittedStates: (GameState | null | undefined)[] = [];
	const context: CommandContext = {
		get gameState() { return current; },
		myPlayerId: 'me',
		announce: () => {},
		emit: (event: string, data?: unknown) => {
			if (event === 'gameStateUpdated') emittedStates.push(data as GameState);
		},
		updateGameState: () => {},
		armForMove: () => {},
	};

	new DiceRolledHandler().handle(diceRolled({ playerId: 'me', toPosition: 13 }), context);

	// A newer authoritative state arrives before the timer fires.
	current = currentState;
	t.mock.timers.tick(600);

	assert.deepEqual(emittedStates, [currentState], 'must emit the live state, not the stale snapshot');
});

