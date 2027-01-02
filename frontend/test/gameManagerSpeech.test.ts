import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import type { AnnounceOptions } from '../src/announcer.js';
import type { AnnouncementEvent } from '../src/gameClient.js';
import type { MatchContentMessage } from '../src/models.js';

let gameManager: typeof import('../src/gameManager.js').gameManager;
let receive: (event: string, data: unknown) => void;
/** Every pull of the match content, answered by whatever the test puts in `serverContent`. */
let fetches = 0;
let serverContent: () => Promise<MatchContentMessage | null> = async () => null;

const content = (contentId: string, boardName = contentId): MatchContentMessage =>
	({ contentId, content: { squares: [{ id: 0, name: 'Start' }], boardName: { en: boardName } } }) as unknown as MatchContentMessage;
const wireState = (contentId: string, gameId: string, extra: object = {}) => ({ contentId, gameId, players: [], ...extra });
/** Let an answered fetch, and the segment it was holding, play out. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

before(async () => {
	setupDom();
	installFakeI18next('en');
	({ gameManager } = await import('../src/gameManager.js'));
	const { gameClient } = await import('../src/gameClient.js');
	receive = (event, data) => (gameClient as any).emit(event, data);
	gameClient.getMatchContent = () => {
		fetches++;
		return serverContent();
	};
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
	const record = (state: unknown) => applied.push((state as { gameId: string }).gameId);
	gameManager.on('gameStateUpdated', record);
	receive('matchContent', content('pacing'));
	const state = (gameId: string) => wireState('pacing', gameId);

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
	gameManager.off('gameStateUpdated', record);
	gameManager.setAnimationProbe(() => false);
});

// ── Match content ───────────────────────────────────────────────────────────

/** What the page was given and what was said, from here until `stop()`. */
function listen() {
	const applied: any[] = [];
	const said: string[] = [];
	const onState = (state: unknown) => applied.push(state);
	gameManager.on('gameStateUpdated', onState);
	gameManager.initialize(event => said.push(event.key));
	fetches = 0;
	return { applied, said, stop: () => gameManager.off('gameStateUpdated', onState) };
}

test('content then state, as a match starts: the state is complete at once and nothing is fetched', () => {
	const page = listen();
	receive('matchContent', content('start'));
	receive('gameEvents', [{ key: 'game.turn_started', vars: {} }]);
	receive('gameStateChanged', wireState('start', 'g', {
		squareStates: [{ index: 0, ownerId: 'ana', smallBuildings: 0, bigBuildings: 0, mortgaged: false }],
	}));

	assert.equal(page.applied.length, 1, 'applied in the same task, as before the split');
	assert.deepEqual(page.applied[0].boardName, { en: 'start' });
	assert.deepEqual(page.applied[0].squares, [{ id: 0, name: 'Start', ownerId: 'ana', smallBuildings: 0, bigBuildings: 0, mortgaged: false }]);
	assert.equal(gameManager.getCurrentGameState(), page.applied[0], 'one object per state, everywhere');
	assert.deepEqual(page.said, ['game.turn_started']);
	assert.equal(fetches, 0);
	page.stop();
});

test('a state before its content is held for ONE fetch, and its events are spoken once, with it', async () => {
	const page = listen();
	let answer!: (message: MatchContentMessage) => void;
	serverContent = () => new Promise(resolve => { answer = resolve; });

	receive('gameEvents', [{ key: 'game.player_reconnected', vars: {} }]);
	receive('gameStateChanged', wireState('cold', 'first'));
	receive('gameEvents', [{ key: 'game.dice_rolled', vars: {} }]);
	receive('gameStateChanged', wireState('cold', 'second'));

	assert.deepEqual(page.applied, [], 'no board is drawn from a state without its content');
	assert.deepEqual(page.said, [], 'and nothing is said over a page that cannot show it');
	assert.equal(fetches, 1);

	answer(content('cold'));
	await settled();
	assert.deepEqual(page.applied.map(state => state.gameId), ['first', 'second']);
	assert.ok(page.applied.every(state => state.boardName.en === 'cold'));
	assert.deepEqual(page.said, ['game.player_reconnected', 'game.dice_rolled']);
	assert.equal(fetches, 1, 'the state that waited behind composes from the cache');
	page.stop();
});

test('a reconnect with the content already held fetches nothing', () => {
	const page = listen();
	receive('matchContent', content('warm'));
	receive('gameStateChanged', wireState('warm', 'before'));
	// The transport came back: the re-join answers with a fresh state of the same match.
	receive('gameStateChanged', wireState('warm', 'after'));

	assert.deepEqual(page.applied.map(state => state.gameId), ['before', 'after']);
	assert.equal(fetches, 0);
	page.stop();
});

test('a rematch replaces the content: its states show the new board and the old match is gone', async () => {
	const page = listen();
	receive('matchContent', content('match-1', 'Old rules'));
	receive('gameStateChanged', wireState('match-1', 'a'));
	receive('matchContent', content('match-2', 'New rules'));
	receive('gameStateChanged', wireState('match-2', 'b'));

	assert.deepEqual(page.applied.map(state => state.boardName.en), ['Old rules', 'New rules']);
	assert.equal(fetches, 0);

	// A straggler of the finished match is not drawn with the new match's content.
	serverContent = async () => content('match-2', 'New rules');
	receive('gameEvents', [{ key: 'game.stale', vars: {} }]);
	receive('gameStateChanged', wireState('match-1', 'late'));
	await settled();
	assert.equal(page.applied.length, 2);
	assert.deepEqual(page.said, []);
	page.stop();
});

test('a rematch whose start message was missed: the old state is dropped, the new one composes', async () => {
	const page = listen();
	receive('matchContent', content('ended'));
	serverContent = async () => content('rematch');

	receive('gameStateChanged', wireState('rematch', 'new'));
	await settled();
	assert.deepEqual(page.applied.map(state => state.boardName.en), ['rematch']);
	assert.equal(fetches, 1);
	page.stop();
});

test('no content to be had — the match is over, or the connection went — drops the state and moves on', async () => {
	const page = listen();
	serverContent = async () => null;
	receive('gameEvents', [{ key: 'game.lost', vars: {} }]);
	receive('gameStateChanged', wireState('gone', 'x'));
	await gameManager.whenCaughtUp();
	assert.deepEqual(page.applied, []);

	serverContent = async () => { throw new Error('Not connected to server'); };
	receive('gameStateChanged', wireState('gone', 'y'));
	await gameManager.whenCaughtUp();
	assert.deepEqual(page.applied, []);
	assert.deepEqual(page.said, []);
	assert.equal(fetches, 2);

	// The sequencer is not stranded: the next match plays.
	receive('matchContent', content('next'));
	receive('gameStateChanged', wireState('next', 'z'));
	assert.deepEqual(page.applied.map(state => state.gameId), ['z']);
	page.stop();
});

test('a refused pull of the content is said and shown: the board does not sit silent on its loading message', async () => {
	const said: [AnnouncementEvent, AnnounceOptions?][] = [];
	gameManager.initialize((event, options) => said.push([event, options]));
	const shown: { code?: string; message: string }[] = [];
	const record = (error: { code?: string; message: string }) => shown.push(error);
	gameManager.on('serverError', record);

	serverContent = async () => { throw new Error('An unexpected error occurred invoking \'GetMatchContent\' on the server. HubException: RATE_LIMITED'); };
	receive('gameStateChanged', wireState('refused', 'x'));
	await gameManager.whenCaughtUp();

	assert.deepEqual(shown.map(error => error.message), ['Too many requests. Wait a moment and try again.']);
	assert.equal(said.length, 1);
	assert.deepEqual(said[0][1], { priority: true, afterInteraction: true });

	// A connection that simply went is NOT an error to report: the re-join brings a fresh state.
	serverContent = async () => { throw new Error('Not connected to server'); };
	receive('gameStateChanged', wireState('refused', 'y'));
	await gameManager.whenCaughtUp();
	assert.equal(shown.length, 1);
});
