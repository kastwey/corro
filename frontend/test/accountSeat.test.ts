// accountSeat.test.ts — the row for a table the ACCOUNT holds and this browser has never stored.
//
// The empty secret is the whole contract: it is what sends "Resume" through the account claim
// instead of a stored session that does not exist.

import test from 'node:test';
import assert from 'node:assert/strict';
import { seatFromAccountTable } from '../src/lobby/accountSeat.js';
import type { SavedGameInfo } from '../src/models.js';

function table(overrides: Partial<SavedGameInfo> = {}): SavedGameInfo {
	return {
		gameId: 'g1',
		status: 'InProgress',
		board: 'Spain',
		hostId: 'p1',
		maxPlayers: 4,
		createdAt: '2026-03-01T10:00:00Z',
		players: [
			{ id: 'p1', name: 'Ana', token: 'hat', isHost: true, connected: true },
			{ id: 'p2', name: 'Berto', token: 'car', isHost: false, connected: false },
		],
		yourPlayerId: 'p2',
		...overrides,
	} as SavedGameInfo;
}

test('the row is the seat the server pointed at', () => {
	const seat = seatFromAccountTable(table());
	assert.equal(seat.gameId, 'g1');
	assert.equal(seat.playerId, 'p2');
	assert.equal(seat.playerName, 'Berto');
	assert.equal(seat.token, 'car');
	assert.equal(seat.board, 'Spain');
	assert.equal(seat.isHost, false);
	assert.equal(seat.updatedAt, Date.parse('2026-03-01T10:00:00Z'));
});

test('it carries no credentials, which is what makes resuming claim the seat first', () => {
	const seat = seatFromAccountTable(table());
	assert.equal(seat.playerSecretId, '');
	assert.equal(seat.rejoinCode, undefined);
});

test('the host flag is the seat\'s own, not the table\'s', () => {
	assert.equal(seatFromAccountTable(table({ yourPlayerId: 'p1' })).isHost, true);
});

test('a table that names no seat still makes a row, with nothing invented', () => {
	const seat = seatFromAccountTable(table({ yourPlayerId: undefined }));
	assert.equal(seat.playerId, '');
	assert.equal(seat.playerName, '');
	assert.equal(seat.token, '');
	assert.equal(seat.isHost, false);
	assert.equal(seat.playerSecretId, '');
});

test('an unreadable creation date falls back to now rather than to NaN', () => {
	const before = Date.now();
	const seat = seatFromAccountTable(table({ createdAt: 'not a date' }));
	assert.ok(seat.updatedAt >= before && seat.updatedAt <= Date.now());
});
