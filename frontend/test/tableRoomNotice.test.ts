import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { auctionDialog } from '../src/auctionDialog.js';
import { watchConnection } from '../src/boardConnection.js';
import { createBoardModals, type BoardModals } from '../src/boardModals.js';
import { dialogManager } from '../src/dialogManager.js';
import { gameClient } from '../src/gameClient.js';
import { gameManager } from '../src/gameManager.js';
import { soundEvents } from '../src/soundEvents.js';
import { createTableRoom } from '../src/tableRoom.js';
import { tableView } from '../src/tableView.js';
import type { GameInfo, GameState } from '../src/models.js';

/**
 * The notice of a match that could not be recovered, as the table page raises it: from the table
 * documents the server sends, through the page's one shared modal, which the connection's own
 * dialog also uses. The rule and the dialog are tested in `interruptedMatchNotice.test.ts`; here
 * it is the page's wiring, with the real table room, connection watcher and dialog manager.
 */

const TITLE = 'The match could not be recovered';

/** What the seat has told the server, and whether the page asked for focus to enter the game. */
let sent: string[] = [];
let focusGameOnNextState: boolean[] = [];
/** How many times the table asked for the match's own dialogs to be closed. */
let matchDialogsClosed = 0;
/** The dialogs a match's state asks for, as the page builds them. */
let modals: BoardModals;

/** What the page knows of the match: the last state it was sent, or none. */
const lastState = (state: Partial<GameState> | null) => { (gameManager as any).GameState = state; };
/** A match in the middle of an auction this seat is still bidding in. */
const auctionState = (): GameState => ({
	isGameOver: false,
	squares: [],
	players: [],
	activeAuction: {
		isActive: true, squareIndex: 1, squareName: 'Main Square', currentBid: 0,
		bidTimeout: 20, currentPhaseStartedAt: new Date().toISOString(), passedPlayers: [],
	},
} as unknown as GameState);
const auction = () => document.querySelector('#auction-dialog[open]');

/** The events the server and the connection raise, delivered as their emitters deliver them. */
const fromServer = (event: string, data?: unknown) => (gameClient as any).emit(event, data);
const fromConnection = (data: unknown) => (gameManager as any).emit('reconnectionAttempt', data);

/** The look the notice takes after a dialog has closed. */
const afterClose = () => new Promise(resolve => setTimeout(resolve, 0));

const notice = () => document.querySelector('dialog.dialog-match-lost[open]') as HTMLDialogElement | null;
const openDialogs = () => document.querySelectorAll('dialog[open]').length;
const shownTitle = () => document.querySelector('dialog[open] .dialog-title')?.textContent ?? null;

/**
 * A table at rest; `pendingFor` lists the seats that have yet to hear about its lost match. The
 * room lives for the whole file and remembers what was closed, so each test loses its own match.
 */
let lostMatches = 0;
let noticeId = '';
const table = (pendingFor: string[] | null = null): GameInfo => ({
	gameId: 'g1', hostId: 'ana', inviteCode: 'CODE', status: 'WaitingForPlayers', maxPlayers: 4,
	players: [],
	interruptedMatch: pendingFor ? { id: noticeId, atUtc: '2027-01-02T10:00:00Z', pendingFor } : null,
} as unknown as GameInfo);

before(() => {
	setupDom();
	installFakeI18next('en');
	document.body.innerHTML = `
		<section id="table-view" hidden>
			<h2 id="table-heading" tabindex="-1">At the table</h2>
			<ul id="table-players" role="list"></ul>
			<div id="table-actions"></div>
		</section>
		<div id="game-layout"></div>`;
	dialogManager.init();
	auctionDialog.init();
	modals = createBoardModals({
		say: () => {},
		announceQueued: () => {},
		quietly: giveBack => giveBack(),
		returnToBoard: () => {},
		gate: () => undefined,
		packageWords: () => Promise.resolve(),
		ensureRaceBoard: () => { throw new Error('no race is played here'); },
		builtRaceBoard: () => undefined,
		builtTriviaBoard: () => undefined,
	});
	(gameClient as any).acknowledgeInterruptedMatch = async (id: string) => { sent.push(id); };

	const room = createTableRoom({
		gameId: 'g1',
		session: { playerId: 'berto', playerSecretId: 'secret' },
		touch: false,
		announce: () => {},
		tableExit: { confirmLeaveTable: () => {}, confirmDeleteTable: () => {} },
		packageClaimed: () => true,
		claimPackage: () => {},
		loadPackageAssets: async () => {},
		setTableGame: () => {},
		setFocusGameOnNextState: focus => { focusGameOnNextState.push(focus); },
		gate: () => undefined,
		closeMatchDialogs: () => { matchDialogsClosed++; modals.reconcileModals(null); },
	});
	room.init();
	room.subscribe();
	watchConnection();
});

beforeEach(async () => {
	// Back to a table at rest with nothing owed and nothing open, on a page that knows no match.
	lastState(null);
	auctionDialog.end();
	fromServer('gameStarted', {});
	dialogManager.close();
	fromServer('lobbyState', table());
	await afterClose();
	sent = [];
	focusGameOnNextState = [];
	matchDialogsClosed = 0;
	noticeId = `notice-${++lostMatches}`;
	assert.equal(openDialogs(), 0);
	assert.equal(tableView.isVisible(), true);
});

test('a table document that arrives as an update raises the notice for a listed seat', () => {
	fromServer('lobbyUpdated', table(['ana', 'berto']));

	assert.equal(shownTitle(), TITLE);
	assert.ok(notice()!.textContent!.includes('the host can start a new one'), 'berto is a guest');
});

test('an update does not raise it for a seat that is not listed', () => {
	fromServer('lobbyUpdated', table(['ana']));
	assert.equal(openDialogs(), 0);
});

test('an update does not raise it while a match is what the page shows', () => {
	fromServer('gameStarted', {});
	assert.equal(tableView.isVisible(), false);

	fromServer('lobbyUpdated', table(['berto']));

	assert.equal(openDialogs(), 0);
});

test('arriving at the table raises it', () => {
	fromServer('lobbyState', table(['berto']));
	assert.equal(shownTitle(), TITLE);
});

test('a notice that lands while the page reconnects is shown once the reconnection dialog closes', async () => {
	// The server restarted. The page says it is reconnecting BEFORE it joins again, and the
	// join's table document is the one that carries the notice.
	fromConnection({ state: 'connecting', attempt: 1 });
	assert.notEqual(shownTitle(), TITLE);
	fromServer('lobbyState', table(['berto']));
	assert.equal(notice(), null, 'the reconnection dialog is still what is shown');

	fromConnection({ state: 'success' });
	await afterClose();

	assert.equal(shownTitle(), TITLE);
	assert.deepEqual(sent, []);
	notice()!.querySelector('button')!.click();
	await afterClose();
	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, [noticeId]);
});

test('an open notice survives a reconnection, and is answered once', async () => {
	fromServer('lobbyState', table(['berto']));
	assert.equal(shownTitle(), TITLE);

	// The connection drops with the notice on screen; the rejoin brings the same table document.
	fromConnection({ state: 'connecting', attempt: 1 });
	assert.equal(notice(), null, 'the reconnection dialog took the shared modal');
	fromServer('lobbyState', table(['berto']));
	fromConnection({ state: 'success' });
	assert.deepEqual(sent, [], 'nobody closed the notice');
	await afterClose();

	assert.equal(shownTitle(), TITLE, 'it is back');
	assert.equal(openDialogs(), 1);
	notice()!.querySelector('button')!.click();
	await afterClose();

	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, [noticeId]);
	assert.equal(document.activeElement?.id, 'table-heading');
});

test('a match starting takes the notice away before the table, and lets focus enter the game', async () => {
	fromServer('lobbyState', table(['berto']));
	assert.equal(shownTitle(), TITLE);
	focusGameOnNextState = [];

	// What was open at the moment the table went out of sight: a modal still up there keeps the
	// page inert, and the first state could not place focus in the game.
	const root = document.getElementById('table-view')!;
	let openWhenTableHid = -1;
	Object.defineProperty(root, 'hidden', {
		configurable: true,
		get: () => root.hasAttribute('hidden'),
		set: (hidden: boolean) => {
			if (hidden) openWhenTableHid = openDialogs();
			root.toggleAttribute('hidden', hidden);
		},
	});
	try {
		fromServer('gameStarted', {});
	} finally {
		delete (root as any).hidden;
	}
	await afterClose();

	assert.equal(openWhenTableHid, 0);
	assert.equal(openDialogs(), 0);
	assert.equal(tableView.isVisible(), false);
	assert.deepEqual(sent, [], 'the server cleared the notice when the match started');
	assert.deepEqual(focusGameOnNextState, [true]);
});

/**
 * What the page does with the first state of a running match (app.ts, on every state that is not
 * a finished game): the match owns the page, so the table is put away.
 */
const runningStateArrives = () => tableView.hide();

test('a match found running after a reconnection does not get the notice of the one before it', async () => {
	fromServer('lobbyState', table(['berto']));
	assert.equal(shownTitle(), TITLE);

	// The connection drops with the notice unanswered. While this seat is away the host starts
	// another match, so the rejoin brings a state and no `gameStarted`, and no table document.
	fromConnection({ state: 'connecting', attempt: 1 });
	assert.equal(notice(), null, 'the reconnection dialog took the shared modal');
	runningStateArrives();
	fromConnection({ state: 'success' });
	await afterClose();

	assert.equal(tableView.isVisible(), false);
	assert.equal(openDialogs(), 0, 'nothing stands over the board');
	assert.deepEqual(sent, [], 'the server cleared the notice when the match started');
});

test('a notice still waiting for the reconnection dialog is not raised over a match found running', async () => {
	fromConnection({ state: 'connecting', attempt: 1 });
	fromServer('lobbyState', table(['berto']));
	assert.equal(notice(), null, 'it waits for the reconnection dialog');

	runningStateArrives();
	fromConnection({ state: 'success' });
	await afterClose();

	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, []);
});

test('a running state with no start before it takes an open notice away without answering', async () => {
	fromServer('lobbyState', table(['berto']));
	assert.equal(shownTitle(), TITLE);

	runningStateArrives();
	await afterClose();

	assert.equal(openDialogs(), 0);
	assert.deepEqual(sent, []);
});

test('a page that was in the lost match has its auction closed, and then the notice once', async () => {
	// This seat was bidding when the server went away. The match could not be recovered, so
	// no state will ever come to close the auction: the table document is all the page is sent.
	const stops: string[] = [];
	const stopLoop = soundEvents.stopLoop;
	soundEvents.stopLoop = function (this: typeof soundEvents, key: string) {
		stops.push(key);
		return stopLoop.call(this, key);
	};
	try {
		fromServer('gameStarted', {});
		lastState(auctionState());
		modals.reconcileModals(auctionState());
		assert.ok(auction(), 'the auction is open');
		stops.length = 0;

		fromServer('lobbyState', table(['berto']));
		await afterClose();

		assert.equal(auction(), null, 'the auction of a match that is gone');
		assert.ok(stops.includes('auction.tick'), 'its clock stops with it');
		assert.equal(shownTitle(), TITLE);
		assert.equal(openDialogs(), 1);

		// The same document again changes nothing, and closing it answers once.
		fromServer('lobbyUpdated', table(['berto']));
		assert.equal(openDialogs(), 1);
		notice()!.querySelector('button')!.click();
		await afterClose();
		assert.equal(openDialogs(), 0);
		assert.deepEqual(sent, [noticeId]);
	} finally {
		soundEvents.stopLoop = stopLoop;
	}
});

test('a lost match told as a match that ended closes its auction before the notice too', async () => {
	fromServer('gameStarted', {});
	lastState(auctionState());
	modals.reconcileModals(auctionState());
	assert.ok(auction());

	// The other way the page hears of it: `matchEnded` with the table, revealed once the page
	// has caught up with what was being told.
	fromServer('matchEnded', table(['berto']));
	await gameManager.whenCaughtUp();
	await afterClose();
	await afterClose();

	assert.equal(auction(), null);
	assert.equal(shownTitle(), TITLE);
	assert.equal(openDialogs(), 1);
	assert.deepEqual(sent, []);
});

test('a match that ended normally keeps its end screen when the table comes back behind it', async () => {
	// The last state settled the match's own dialogs, and the end screen went up on the shared
	// modal. The table is revealed behind it; nothing of the match is there to close.
	fromServer('gameStarted', {});
	lastState({ isGameOver: true });
	dialogManager.show({ title: 'Game over', message: 'Ana wins.', buttons: [] });

	fromServer('matchEnded', table());
	await gameManager.whenCaughtUp();
	await afterClose();
	await afterClose();

	assert.equal(tableView.isVisible(), true);
	assert.equal(shownTitle(), 'Game over');
	assert.equal(openDialogs(), 1);
	assert.equal(matchDialogsClosed, 0, 'the end screen shares the modal a stale dialog would close');
	assert.deepEqual(sent, []);
});

test('a trivia dialog the reconnection took over is not closed in its name: the notice waits and is answered by the player', async () => {
	// This seat was choosing the judge when the server went away. The reconnection dialog takes
	// the page's one modal WITHOUT closing it, so the trivia dialog's key is still set when the
	// table comes back. Closing "the trivia dialog" then would close the reconnection dialog, and
	// the notice raised in its place would inherit that close and be answered by nobody.
	const judgeSetup = {
		isGameOver: false, squares: [], players: [{ id: 'berto', name: 'Berto' }],
		trivia: { players: [], pendingJudgeSetup: { hostId: 'berto' } },
	} as unknown as GameState;
	const myId = gameManager.getMyPlayerId;
	gameManager.getMyPlayerId = () => 'berto';
	try {
		fromServer('gameStarted', {});
		lastState(judgeSetup);
		modals.reconcileModals(judgeSetup);
		await afterClose();
		assert.ok(document.querySelector('dialog.dialog-trivia[open]'), 'the judge is being chosen');

		fromConnection({ state: 'connecting', attempt: 1 });
		assert.equal(document.querySelector('dialog.dialog-trivia[open]'), null, 'the reconnection dialog took the modal');
		fromServer('lobbyState', table(['berto']));
		await afterClose();
		assert.equal(openDialogs(), 1, 'the reconnection dialog is still up');
		assert.equal(notice(), null);
		assert.deepEqual(sent, []);

		fromConnection({ state: 'success' });
		await afterClose();
		assert.equal(shownTitle(), TITLE);
		assert.deepEqual(sent, [], 'nobody has closed it yet');

		notice()!.querySelector('button')!.click();
		await afterClose();
		assert.equal(openDialogs(), 0);
		assert.deepEqual(sent, [noticeId]);
	} finally {
		gameManager.getMyPlayerId = myId;
	}
});
