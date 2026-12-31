import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import type { AnnounceOptions } from '../src/announcer.js';
import type { AnnouncementEvent } from '../src/gameClient.js';
import type { GameState } from '../src/models.js';

let gameManager: typeof import('../src/gameManager.js').gameManager;
let receive: (event: string, data: unknown) => void;

before(async () => {
	setupDom();
	installFakeI18next('en');
	({ gameManager } = await import('../src/gameManager.js'));
	const { gameClient } = await import('../src/gameClient.js');
	receive = (event, data) => (gameClient as any).emit(event, data);
});

test('a refusal says its reason and waits like any answer to a tap', () => {
	const said: [AnnouncementEvent, AnnounceOptions?][] = [];
	gameManager.initialize((event, options) => said.push([event, options]));
	const shown: string[] = [];
	gameManager.on('serverError', error => shown.push(error.message));

	receive('commandResponse', { type: 'ERROR', code: 'JOURNEY_ILLEGAL_PLAY', message: 'game.journey_over_limit' });

	assert.equal(said.length, 1);
	assert.equal(said[0][0].key, 'game.journey_over_limit');
	assert.deepEqual(said[0][1], { priority: true, afterInteraction: true });
	assert.deepEqual(shown, ['That exceeds your speed limit']);
});

test('the table that follows a match waits for the last state, not only for the message', async () => {
	let walking = true;
	gameManager.setAnimationProbe(() => walking);
	const applied: string[] = [];
	gameManager.on('gameStateUpdated', state => applied.push(state!.gameId));
	const state = (gameId: string) => ({ gameId, players: [], squares: [{}] }) as unknown as GameState;

	receive('gameStateChanged', state('one'));
	receive('gameStateChanged', state('last'));
	let caughtUp = false;
	const waiting = gameManager.whenCaughtUp().then(() => { caughtUp = true; });
	await Promise.resolve();
	assert.deepEqual(applied, ['one']);
	assert.equal(caughtUp, false, 'the last move has not been played yet');

	walking = false;
	gameManager.notifyAnimationSettled();
	await waiting;
	assert.deepEqual(applied, ['one', 'last']);
});
