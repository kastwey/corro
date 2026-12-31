import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { familyHomeSurface, familySideRule, familyTraitsFor, isRollOnlyFamily } from '../src/familyTraits.js';
import { familyFor, playerDetailLines } from '../src/gameFamilies.js';

// The family registry replaced app.ts's per-gameType branches: these pin its lookup contract
// (race/track registered, property = null default), the pure traits pure modules rely on, and
// the identity phrasing (players-panel line + the C key) each family owns.

setupDom();
installFakeI18next('en', {
	'seats.red': 'Red squadron',
	'tokens.duck': 'the duck',
});

const raceState = () => ({
	gameType: 'race',
	race: { seats: [{ seatId: 's-red', playerId: 'p1', pieces: [] }] },
	raceBoard: { seats: [{ id: 's-red', nameKey: 'seats.red' }] },
}) as any;

test('familyFor resolves registered families; property and unknown fall back to null', () => {
	assert.equal(familyFor('race')?.gameType, 'race');
	assert.equal(familyFor('track')?.gameType, 'track');
	assert.equal(familyFor('journey')?.gameType, 'journey');
	assert.equal(familyFor('shedding')?.gameType, 'shedding'); // "someday" arrived 2026-07-05
	assert.equal(familyFor('forbidden')?.gameType, 'forbidden');
	assert.equal(familyFor('property'), null);
	assert.equal(familyFor(undefined), null);
	assert.equal(familyFor('deckbuilder'), null); // an unknown genre still falls back
});

test('traits: race and track are roll-only; race hides "go to player"', () => {
	assert.equal(isRollOnlyFamily('race'), true);
	assert.equal(isRollOnlyFamily('track'), true);
	assert.equal(isRollOnlyFamily('property'), false);
	assert.equal(isRollOnlyFamily(undefined), false);
	assert.equal(familyTraitsFor('race')?.showGoToPlayer, false);
	assert.equal(familyTraitsFor('track')?.showGoToPlayer, true);
});

test('only chess gives its seats a side instead of a token', () => {
	assert.equal(familySideRule('chess'), 'chessWhite');
	for (const family of ['property', 'track', 'race', 'unknown', null]) assert.equal(familySideRule(family), null);
});

test('traits distinguish spatial boards from card hands', () => {
	for (const gameType of ['property', 'race', 'track', 'trivia', 'chess']) {
		assert.equal(familyHomeSurface(gameType), 'board', gameType);
	}
	for (const gameType of ['journey', 'assembly', 'draft', 'shedding', 'exploding']) {
		assert.equal(familyHomeSurface(gameType), 'hand', gameType);
	}
	assert.equal(familyHomeSurface('forbidden'), 'activity');
	assert.equal(familyHomeSurface('unknown'), 'board');
});

test('race identity: the seat name is the panel line and the C announcement', () => {
	const gs = raceState();
	const family = familyFor('race')!;
	assert.equal(family.boardIdentity(gs, 'p1', () => null), 'Red squadron');
	const said = family.identityAnnouncement!(gs, 'p1', () => null);
	assert.deepEqual(said, { key: 'game.identity_race', vars: { squadron: 'Red squadron' } });
});

test('race identity yields nothing for a player without a seat', () => {
	const gs = raceState();
	const family = familyFor('race')!;
	assert.equal(family.boardIdentity(gs, 'ghost', () => null), null);
	assert.equal(family.identityAnnouncement!(gs, 'ghost', () => null), null);
});

test('track identity: the token name is the panel line; C speaks token + colour word', () => {
	const family = familyFor('track')!;
	const me = { id: 'p1', token: 'duck', color: '#e53935' } as any;
	const getPlayer = (id: string) => (id === 'p1' ? me : null);
	const gs = { gameType: 'track' } as any;

	assert.equal(family.boardIdentity(gs, 'p1', getPlayer), 'the duck');

	const said = family.identityAnnouncement!(gs, 'p1', getPlayer)!;
	// The engine palette hex resolves to a spoken colour WORD ("your colour is #e53935"
	// would be meaningless aloud).
	assert.equal(said.key, 'game.identity_track');
	assert.equal(said.vars.token, 'the duck');
	assert.ok(String(said.vars.color).length > 0);
});

test('track identity without an engine colour uses the plain phrasing', () => {
	const family = familyFor('track')!;
	const me = { id: 'p1', token: 'duck' } as any;
	const said = family.identityAnnouncement!({ gameType: 'track' } as any, 'p1', () => me)!;
	assert.equal(said.key, 'game.identity_track_plain');
});

// The card families deliberately leave C alone: their status line is what S reads, so an
// identity announcement here would only be the same sentence under a second key — and the
// key layer no longer routes C to them at all. A new card family that adds one back would
// resurrect the ambiguity this test exists to prevent.
test('card families offer no C identity announcement: S already is that sentence', () => {
	for (const gameType of ['journey', 'assembly', 'draft', 'shedding', 'exploding', 'forbidden', 'categories']) {
		assert.equal(familyFor(gameType)?.identityAnnouncement, undefined, gameType);
	}
});

test('chess: the panel line, the colour C speaks, and what leaving means between two', () => {
	const family = familyFor('chess')!;
	const gs = {
		gameType: 'chess', players: [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Bot', botElo: 1500 }],
		chess: {
			whitePlayerId: 'a', blackPlayerId: 'b', legalMoves: [], inCheck: false, moves: [],
			startFen: '4k3/8/8/8/8/8/8/R3K3 w - - 0 1', fen: '4k3/8/8/8/8/8/8/R3K3 w - - 0 1',
		},
	} as unknown as GameState;
	installFakeI18next('en');
	assert.equal(family.boardIdentity(gs, 'b', () => null), 'Black, 5 points of material behind. ELO 1500.');
	assert.deepEqual(family.identityAnnouncement!(gs, 'a', () => null), { key: 'game.chess_identity_white', vars: {} });
	assert.deepEqual(family.identityAnnouncement!(gs, 'b', () => null), { key: 'game.chess_identity_black', vars: {} });
	for (const locale of ['en', 'es'] as const) {
		installFakeI18next(locale);
		for (const key of Object.values(family.leaveConfirmation!)) {
			assert.notEqual((globalThis as any).window.i18next.t(key), key, key);
		}
	}
	assert.equal(familyFor('race')!.leaveConfirmation, undefined, 'elsewhere the others play on');
});

test('the details of a player speak of the game being played, never of money it does not have', () => {
	installFakeI18next('en');
	const lines = (gs: unknown) => playerDetailLines(gs as GameState, 'p1', () => ({ id: 'p1', token: 'duck' }) as any);
	assert.equal(lines({ gameType: 'property' }), null, 'the property sheet');
	const track = { gameType: 'track', trackBoard: { trackLength: 30 }, track: { positions: [{ playerId: 'p1', square: 4 }] } };
	assert.deepEqual(lines(track), ['Square 4 of 30']);
	track.track.positions[0].square = 0;
	assert.deepEqual(lines(track), ['Start. Off the board']);
	assert.equal(lines({ gameType: 'trivia', trivia: { players: [{ playerId: 'p1', node: 'C', wedges: [1, 2] }] } })!.length, 1);
	for (const gameType of ['race', 'journey', 'assembly', 'draft', 'shedding', 'exploding', 'forbidden', 'categories', 'chess']) {
		assert.ok(Array.isArray(lines({ gameType, players: [] })), gameType);
	}
});
