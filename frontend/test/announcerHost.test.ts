import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { announceHistoryLast, announceHistoryNext, commitAnnouncerBeforeState, createAnnouncer, setAnnouncerHost, AFTER_FOCUS_MOVE_DELAY_MS, AFTER_INTERACTION_DELAY_MS } from '../src/announcer.js';
import { managePropertiesDialog } from '../src/managePropertiesDialog.js';
import { clearHandUpdatePacing, HAND_UPDATE_LEAD_MS, takeHandUpdateDelay } from '../src/handUpdatePacing.js';
// Regression: a native modal (showModal) makes the page background inert, which silences
// body-level ARIA live regions (JAWS stops reading). The fix hosts the live regions INSIDE
// the open dialog while it is up, and restores them to <body> on close. These tests verify
// that DOM re-parenting.

before(() => {
	setupDom();
	installFakeI18next('es');
	// Create the singleton once; both regions are appended to <body> on construction.
	createAnnouncer();
});

function polite() { return document.getElementById('sr-live')!; }
function assertive() { return document.getElementById('sr-live-assertive')!; }

test('live regions are appended to <body> by default', () => {
	assert.equal(polite().parentElement, document.body);
	assert.equal(assertive().parentElement, document.body);
});

test('setAnnouncerHost moves both live regions into the host dialog', () => {
	const dialog = document.createElement('dialog');
	document.body.appendChild(dialog);

	setAnnouncerHost(dialog);

	assert.equal(polite().parentElement, dialog);
	assert.equal(assertive().parentElement, dialog);
});

test('setAnnouncerHost(null) restores both live regions to <body>', () => {
	const dialog = document.createElement('dialog');
	document.body.appendChild(dialog);
	setAnnouncerHost(dialog);

	setAnnouncerHost(null);

	assert.equal(polite().parentElement, document.body);
	assert.equal(assertive().parentElement, document.body);
});

// Bug 2: an instant (assertive) announcement must be re-spoken even when the text is
// identical to the previous one. The old code only appended a trailing space, which some
// screen readers (JAWS) dedupe, so a repeated query (e.g. checking the same value twice)
// went silent. The fix clears the region and re-writes on the next frame, guaranteeing a
// real DOM mutation every time.
const nextFrame = () => new Promise(resolve => setTimeout(resolve, 30));

/** Capture the actual live-region mutation instead of racing a fixed test timer against
 * the announcer's window timer under parallel-suite load. */
function waitForText(region: HTMLElement, pattern: RegExp): Promise<string> {
	const current = region.textContent ?? '';
	if (pattern.test(current)) return Promise.resolve(current);
	return new Promise((resolve, reject) => {
		const observer = new window.MutationObserver(() => {
			const text = region.textContent ?? '';
			if (!pattern.test(text)) return;
			observer.disconnect();
			window.clearTimeout(timeout);
			resolve(text);
		});
		observer.observe(region, { childList: true, characterData: true, subtree: true });
		const timeout = window.setTimeout(() => {
			observer.disconnect();
			reject(new Error(`No live-region write matched ${pattern}`));
		}, 1000);
	});
}

test('an instant announcement clears the region then writes the message on the next frame', async () => {
	const announce = createAnnouncer();

	announce({ key: '_raw', vars: { text: 'Money 1500' } }, { instant: true });
	// Synchronously the region is cleared (the empty → text transition forces a re-read).
	assert.equal(assertive().textContent, '');

	await nextFrame();
	assert.equal(assertive().textContent, 'Money 1500.');
});

test('repeating the same instant message re-announces it (clears then re-writes)', async () => {
	const announce = createAnnouncer();

	announce({ key: '_raw', vars: { text: 'Money 1500' } }, { instant: true });
	await nextFrame();
	assert.equal(assertive().textContent, 'Money 1500.');

	// Same text again: the region must momentarily clear, then show the message anew.
	announce({ key: '_raw', vars: { text: 'Money 1500' } }, { instant: true });
	assert.equal(assertive().textContent, '');

	await nextFrame();
	assert.equal(assertive().textContent, 'Money 1500.');
});

// Bug report: the virtual cursor could re-read the last message at the bottom of the page. The assertive region
// was written but never wiped, so the last instant line (board navigation, an on-demand
// query, history playback) stayed at the bottom of the page and could be re-read in browse
// mode. It must be cleared a short while after being spoken, like the polite region.
test('an instant announcement is wiped after the clear delay so it cannot be re-read in browse mode', async () => {
	const announce = createAnnouncer();
	// Capture the long "clear text" timer so the test does not have to wait the full delay.
	const realSetTimeout = window.setTimeout.bind(window);
	let clearCb: (() => void) | null = null;
	(window as any).setTimeout = (fn: () => void, ms?: number) => {
		if (ms && ms >= 200) { clearCb = fn; return 0 as any; }
		return realSetTimeout(fn, ms);
	};
	try {
		announce({ key: '_raw', vars: { text: 'Board Old Kent Road' } }, { instant: true });
		await nextFrame();
		assert.equal(assertive().textContent, 'Board Old Kent Road.');

		assert.ok(clearCb, 'a text-clear timer is scheduled after the instant message is written');
		clearCb!();
		assert.equal(assertive().textContent, '', 'the stale instant line is wiped');
	} finally {
		(window as any).setTimeout = realSetTimeout;
	}
});

// Bug 10: two instant announcements fired in the SAME frame (e.g. a navigation command
// that voices "who" then "where") used to clobber each other — both cleared and both
// scheduled a write, so only the last survived and the first line went silent. They must
// now be coalesced into a single assertive utterance so BOTH lines are spoken.
test('two instant messages in the same frame are both spoken (coalesced, no clobbering)', async () => {
	const announce = createAnnouncer();

	announce({ key: '_raw', vars: { text: 'Alice, Bob' } }, { instant: true });
	announce({ key: '_raw', vars: { text: 'on Old Kent Road' } }, { instant: true });
	// Synchronously the region is cleared once, ahead of the single batched write.
	assert.equal(assertive().textContent, '');

	await nextFrame();
	assert.equal(assertive().textContent, 'Alice, Bob. on Old Kent Road.');
});

// Bug report: pressing C spoke the money and then a stale "no active auction" line. Instant
// announcements used to flush via requestAnimationFrame, which the browser PAUSES while a
// tab is in the background. When testing multiplayer with two windows, an instant line
// spoken in the backgrounded window never flushed and piled up, then spilled out as a
// merged burst when the window regained focus. The flush must use a timer (which still
// fires in the background), so a stuck rAF can no longer swallow the announcement.
test('an instant announcement is spoken even when requestAnimationFrame never fires (backgrounded tab)', async () => {
	const announce = createAnnouncer();
	const originalRaf = window.requestAnimationFrame;
	// Simulate a backgrounded tab: rAF callbacks are never invoked.
	(window as any).requestAnimationFrame = () => 0;
	try {
		announce({ key: '_raw', vars: { text: 'You have 1500 euros' } }, { instant: true });
		await nextFrame();
		assert.equal(assertive().textContent, 'You have 1500 euros.');
	} finally {
		window.requestAnimationFrame = originalRaf;
	}
});


// Bug report: pressing C inside the manage-properties modal produced no response. The modal silenced read-only
// announcements because it never hosted the live region. It must host it while open
// and restore it to <body> on close.
test('the manage-properties modal hosts the live region while open and restores it on close', () => {
	setAnnouncerHost(null); // ensure a clean starting point
	managePropertiesDialog.open({
		getProperties: () => [{
			index: 1, name: 'Old Kent Road', color: 'brown', smallBuildings: 0, bigBuildings: 0,
			mortgaged: false, housePrice: 50, mortgageValue: 30, price: 60, canBuild: true,
		}],
		onBuild: () => {}, onSell: () => {}, onMortgage: () => {}, onUnmortgage: () => {},
	});

	const dialog = document.querySelector('dialog.manage-dialog') as HTMLElement;
	assert.ok(dialog, 'the manage dialog is rendered');
	assert.equal(polite().closest('dialog.manage-dialog'), dialog, 'polite region lives inside the open modal');
	assert.equal(assertive().closest('dialog.manage-dialog'), dialog, 'assertive region lives inside the open modal');

	managePropertiesDialog.close();
	assert.equal(polite().parentElement, document.body, 'polite region returns to body on close');
	assert.equal(assertive().parentElement, document.body, 'assertive region returns to body on close');
});

// Bug: an announcement triggered by an in-modal action could be dropped when the modal
// closed (its hosted live region was torn down before the screen reader read it). Closing
// the modal must re-emit a freshly written polite announcement in the restored body region.
const settle = () => new Promise(resolve => setTimeout(resolve, 240));

test('closing a modal re-emits a freshly written polite announcement so it survives teardown', async () => {
	const announce = createAnnouncer();
	const dialog = document.createElement('dialog');
	document.body.appendChild(dialog);
	setAnnouncerHost(dialog);

	announce({ key: '_raw', vars: { text: 'You paid 120 euros' } });
	await settle(); // let the coalesced burst flush into the modal-hosted region
	assert.match(polite().textContent ?? '', /You paid 120 euros/);

	setAnnouncerHost(null);
	assert.equal(polite().parentElement, document.body, 'region is restored to body');
	assert.equal(polite().textContent, '', 'region is cleared before the re-emit');

	await new Promise(resolve => setTimeout(resolve, 10));
	assert.match(polite().textContent ?? '', /You paid 120 euros/, 're-emitted in the body region');
});

test('closing a modal long after the last announcement does not re-read a stale line', async () => {
	const announce = createAnnouncer();
	const dialog = document.createElement('dialog');
	document.body.appendChild(dialog);
	setAnnouncerHost(dialog);

	announce({ key: '_raw', vars: { text: 'An old event' } });
	await settle();
	// Simulate the announcement going stale (older than the recency gate).
	await new Promise(resolve => setTimeout(resolve, 500));

	const before = polite().textContent;
	setAnnouncerHost(null);
	await new Promise(resolve => setTimeout(resolve, 10));
	// A stale line must NOT be actively re-cleared and re-written; the text is left as-is.
	assert.equal(polite().textContent, before);
});

// Bug: stepping past the newest announcement used to speak a boundary message ("you're at
// the latest"). It must instead simply repeat the latest entry.
test('historyNext at the newest boundary repeats the latest entry', async () => {
	const announce = createAnnouncer();
	announce({ key: '_raw', vars: { text: 'First event' } });
	announce({ key: '_raw', vars: { text: 'Second event' } });

	announceHistoryNext(); // -1 -> latest
	await new Promise(resolve => setTimeout(resolve, 30));
	assert.match(assertive().textContent ?? '', /Second event/);

	announceHistoryNext(); // already at latest -> repeat, not a boundary message
	await new Promise(resolve => setTimeout(resolve, 30));
	assert.match(assertive().textContent ?? '', /Second event/);
	assert.ok(!(assertive().textContent ?? '').includes('history_at_latest'));
});

// Bug report: Eric rolled while held without doubles, but the roll was lost. A "move" line is spoken
// immediately, then a "resolve" line that involves NO token movement (staying in holding) is
// released right behind it. Both polite flushes landed inside the clearGapMs window, and
// the second flush cancelled the first's pending write — so JAWS only ever read the second
// holding-status line, silently dropping the dice roll. The two must now MERGE
// into one utterance so both lines are spoken.
test('a second polite flush within the clear gap merges with the first instead of dropping it', async () => {
	const announce = createAnnouncer();

	// First line flushes and schedules its write (clearGapMs away).
	announce({ key: '_raw', vars: { text: 'You rolled 3 + 1 = 4' } });
	// Let the first batch flush run, but stay well inside the clear gap before its write.
	await new Promise(resolve => setTimeout(resolve, 5));
	assert.equal(polite().textContent, '', 'first line not written yet (inside the clear gap)');

	// Second line arrives behind it (no token movement, so it is released immediately).
	announce({ key: '_raw', vars: { text: 'You stay in holding. 2 turns left' } });

	const spoken = await waitForText(polite(), /You stay in holding\. 2 turns left/);
	assert.match(spoken, /You rolled 3 \+ 1 = 4/, 'the dice roll line survives');
	assert.match(spoken, /You stay in holding\. 2 turns left/, 'the holding line is also present');
});

// Live-play ("tedioso de cojones"): when a played card leaves the hand, the screen reader
// reads the newly-focused card FIRST and the polite line describing the player's own action
// queues behind it. An own-action batch must therefore flush through the ASSERTIVE region
// (interrupting that focus reading) while keeping the polite pipeline's ordering, coalescing
// and history.
test('an assertive-flagged line flushes its whole batch through the assertive region, in order', async () => {
	const announce = createAnnouncer();

	announce({ key: '_raw', vars: { text: 'You play Reactor' } }, { assertive: true });
	announce({ key: '_raw', vars: { text: 'You draw 1: Coolant' } });

	const spoken = await waitForText(assertive(), /You play Reactor/);
	assert.equal(spoken, 'You play Reactor. You draw 1: Coolant.');
	assert.ok(!(polite().textContent ?? '').includes('You play Reactor'), 'the polite region is not used');
});

test('an assertive batch is still recorded in the reviewable history', async () => {
	const announce = createAnnouncer();

	announce({ key: '_raw', vars: { text: 'You place the flux capacitor' } }, { assertive: true });
	await nextFrame();

	announceHistoryLast();
	await nextFrame();
	assert.match(assertive().textContent ?? '', /You place the flux capacitor/);
});

test('the assertive upgrade does not leak into the next (rival) batch', async () => {
	const announce = createAnnouncer();

	announce({ key: '_raw', vars: { text: 'Mine goes loud' } }, { assertive: true });
	await nextFrame();

	announce({ key: '_raw', vars: { text: 'Rival plays quietly' } });
	const spoken = await waitForText(polite(), /Rival plays quietly/);
	assert.match(spoken, /Rival plays quietly/, 'the rival line stays polite');
	assert.ok(!(assertive().textContent ?? '').includes('Rival plays quietly'));
});

test('commitAnnouncerBeforeState yields an accessibility turn after an assertive write', async () => {
	const announce = createAnnouncer();
	let liveMutationObserved = false;
	let laterTaskObserved = false;
	const observer = new window.MutationObserver(records => {
		if (!records.some(record => record.target === assertive()
			|| record.target.parentElement === assertive())) return;
		liveMutationObserved = true;
		window.setTimeout(() => { laterTaskObserved = true; }, 0);
	});
	observer.observe(assertive(), { childList: true, characterData: true, subtree: true });

	announce({ key: '_raw', vars: { text: 'You discard Reactor' } }, { assertive: true });
	await commitAnnouncerBeforeState();

	observer.disconnect();
	assert.equal(liveMutationObserved, true, 'the live-region mutation was observable');
	assert.equal(laterTaskObserved, true, 'state is released after a later event-loop task');
	assert.equal(assertive().textContent, 'You discard Reactor.');
});

test('on a computer too, a state that takes the focus somewhere is applied before its story is told', async () => {
	const announce = createAnnouncer();
	announce({ key: '_raw', vars: { text: 'Round 2 starts' } }, { assertive: true });
	assert.equal(commitAnnouncerBeforeState({ movesFocus: true }), undefined, 'the state does not wait');
	assert.doesNotMatch(assertive().textContent ?? '', /Round 2/);
	const button = document.createElement('button');
	document.body.append(button);
	button.focus();
	await new Promise(resolve => setTimeout(resolve, 100));
	assert.doesNotMatch(assertive().textContent ?? '', /Round 2/, 'nor right after the focus moved');
	await new Promise(resolve => setTimeout(resolve, AFTER_FOCUS_MOVE_DELAY_MS + 50));
	assert.match(assertive().textContent ?? '', /Round 2/);
	button.remove();
});

test('commitAnnouncerBeforeState waits for the polite region write too', async () => {
	const announce = createAnnouncer();

	announce({ key: '_raw', vars: { text: 'A rival draws a card' } });
	await commitAnnouncerBeforeState();

	assert.equal(polite().textContent, 'A rival draws a card.');
});

test('a changing hand is paced only after its utterance reaches the live region', async () => {
	const announce = createAnnouncer();
	clearHandUpdatePacing();
	try {
		announce({ key: '_raw', vars: { text: 'You play Bone' } }, { assertive: true });
		announce({ key: '_raw', vars: { text: 'You draw Brain' } });
		await commitAnnouncerBeforeState({ paceChangingHand: true });

		assert.equal(assertive().textContent, 'You play Bone. You draw Brain.');
		const delay = takeHandUpdateDelay();
		assert.ok(delay > HAND_UPDATE_LEAD_MS - 100,
			`the list keeps almost the full ${HAND_UPDATE_LEAD_MS} ms lead; got ${delay}`);
	} finally {
		clearHandUpdatePacing();
	}
});

for (const [device, target, property, value] of [
	['a touch screen', window, 'matchMedia', () => ({ matches: true })],
	['a Mac', window.navigator, 'platform', 'MacIntel'],
] as const) test(`on ${device} the hand changes first and the story follows it, whole`, async (t) => {
	const original = Object.getOwnPropertyDescriptor(target, property);
	Object.defineProperty(target, property, { configurable: true, value });
	t.after(() => {
		if (original) Object.defineProperty(target, property, original);
		else Reflect.deleteProperty(target, property);
	});
	clearHandUpdatePacing();
	assertive().textContent = '';
	const announce = createAnnouncer();
	const start = performance.now();

	announce({ key: '_raw', vars: { text: 'You play 100 km' } }, { assertive: true });
	assert.equal(commitAnnouncerBeforeState({ paceChangingHand: true, cardLeavesHand: true }), undefined, 'the state does not wait');
	assert.equal(takeHandUpdateDelay(), 0, 'nor does the hand');
	announce({ key: '_raw', vars: { text: 'It is Berto\'s turn' } });
	assert.equal(commitAnnouncerBeforeState(), undefined, 'the next state does not send the story out early');
	assert.equal(assertive().textContent, '');

	assert.equal(await waitForText(assertive(), /100 km/), "You play 100 km. It is Berto's turn.");
	assert.ok(performance.now() - start >= AFTER_FOCUS_MOVE_DELAY_MS - 2);

	const drawnAt = performance.now();
	announce({ key: '_raw', vars: { text: 'You draw Spare wheel' } }, { assertive: true });
	assert.equal(commitAnnouncerBeforeState({ paceChangingHand: true }), undefined);
	assert.equal(await waitForText(assertive(), /Spare wheel/), 'You draw Spare wheel.');
	const wait = performance.now() - drawnAt;
	assert.ok(wait >= AFTER_INTERACTION_DELAY_MS - 2 && wait < AFTER_FOCUS_MOVE_DELAY_MS - 100, `a drawn card moves no focus, so it is said soon: ${wait} ms`);

	announce({ key: '_raw', vars: { text: 'Berto draws' } });
	const rivalAt = performance.now();
	assert.equal(commitAnnouncerBeforeState(), undefined);
	assert.equal(await waitForText(polite(), /Berto draws/), 'Berto draws.');
	const rivalWait = performance.now() - rivalAt;
	assert.ok(rivalWait < AFTER_INTERACTION_DELAY_MS, `a move that leaves hand and focus alone waits for nothing: ${rivalWait} ms`);

	announce({ key: '_raw', vars: { text: 'You buy the station' } }, { assertive: true });
	const boughtAt = performance.now();
	assert.equal(commitAnnouncerBeforeState(), undefined);
	await waitForText(assertive(), /You buy/);
	assert.ok(performance.now() - boughtAt >= AFTER_INTERACTION_DELAY_MS - 2, 'the answer to my own move waits although no card changes');

	announce({ key: '_raw', vars: { text: 'Not allowed' } }, { priority: true, afterInteraction: true });
	const refusedAt = performance.now();
	await waitForText(polite(), /Not allowed/);
	assert.ok(performance.now() - refusedAt >= AFTER_INTERACTION_DELAY_MS - 2, 'so does a refusal');
});

/** What a state can do to the focus, whatever the game family. */
const focusMoves: [string, (focused: HTMLElement) => void][] = [
	['removes the focused control', focused => focused.remove()],
	['moves the focus to another control', () => document.getElementById('elsewhere')!.focus()],
	['moves the focus from a timer', () => { setTimeout(() => document.getElementById('elsewhere')!.focus(), 0); }],
	['opens a dialog', () => {
		const dialog = document.createElement('dialog');
		dialog.innerHTML = '<h2 tabindex="-1">Game over</h2>';
		document.body.append(dialog);
		dialog.setAttribute('open', '');
		setAnnouncerHost(dialog);
		dialog.querySelector('h2')!.focus();
	}],
];
for (const [what, applyState] of focusMoves) test(`where speech yields to focus, a state that ${what} is told afterwards`, async (t) => {
	const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
	Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
	const button = document.createElement('button');
	const elsewhere = document.createElement('button');
	elsewhere.id = 'elsewhere';
	document.body.append(button, elsewhere);
	button.focus();
	t.after(() => {
		if (original) Object.defineProperty(window, 'matchMedia', original);
		else Reflect.deleteProperty(window, 'matchMedia');
		setAnnouncerHost(null);
		for (const element of [button, elsewhere, ...document.querySelectorAll('dialog')]) element.remove();
	});
	polite().textContent = '';
	const announce = createAnnouncer();
	const start = performance.now();

	announce({ key: '_raw', vars: { text: `Told after a state that ${what}` } });
	assert.equal(commitAnnouncerBeforeState(), undefined, 'the state goes first');
	applyState(button);
	await waitForText(polite(), new RegExp(what));
	const wait = performance.now() - start;
	assert.ok(wait >= AFTER_FOCUS_MOVE_DELAY_MS - 2, `said ${wait} ms after`);
});

test('a new line whose state moves the focus also keeps back the line already waiting', async (t) => {
	const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
	Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
	const button = document.createElement('button');
	document.body.append(button);
	button.focus();
	t.after(() => {
		if (original) Object.defineProperty(window, 'matchMedia', original);
		else Reflect.deleteProperty(window, 'matchMedia');
	});
	assertive().textContent = '';
	const announce = createAnnouncer();
	announce({ key: '_raw', vars: { text: 'You roll 5' } }, { assertive: true });
	await nextFrame();
	assert.equal(assertive().textContent, '');
	const start = performance.now();
	announce({ key: '_raw', vars: { text: 'You win' } });
	button.remove();
	assert.equal(await waitForText(assertive(), /You win/), 'You roll 5. You win.');
	assert.ok(performance.now() - start >= AFTER_FOCUS_MOVE_DELAY_MS - 2);
});

test('JAWS and NVDA still hear the line before a state that moves the focus', async () => {
	const announce = createAnnouncer();
	const button = document.createElement('button');
	document.body.append(button);
	button.focus();
	announce({ key: '_raw', vars: { text: 'Berto wins now' } });
	await commitAnnouncerBeforeState();
	assert.equal(polite().textContent, 'Berto wins now.');
	button.remove();
});

test('native announcements preserve priorities, batching, history and the commit before state', async (t) => {
	const calls: { text: string; priority: string }[] = [];
	const target = document as Document & { ariaNotify?: (text: string, options: { priority: string }) => void };
	target.ariaNotify = function (text, { priority }) {
		assert.equal(this, document);
		calls.push({ text, priority });
	};
	t.after(() => { delete target.ariaNotify; });
	polite().textContent = assertive().textContent = '';
	const announce = createAnnouncer();
	const line = (text: string) => ({ key: '_raw', vars: { text } });

	announce(line('Opponent rolls'));
	announce(line('Opponent lands'));
	await commitAnnouncerBeforeState();
	assert.deepEqual(calls, [{ text: 'Opponent rolls. Opponent lands.', priority: 'normal' }]);
	announce(line('You play a card'), { assertive: true });
	announce(line('You draw another'));
	await commitAnnouncerBeforeState({ paceChangingHand: true });
	try {
		assert.deepEqual(calls.at(-1), { text: 'You play a card. You draw another.', priority: 'high' });
		assert.ok(takeHandUpdateDelay() > 0, 'hand pacing also works without a live-region write');
	} finally {
		clearHandUpdatePacing();
	}
	announce(line('Balance 120'), { instant: true });
	await nextFrame();
	announceHistoryLast();
	await nextFrame();
	assert.equal(calls.length, 4);
	assert.deepEqual(calls[2], { text: 'Balance 120.', priority: 'high' });
	assert.match(calls[3].text, /^You draw another\./);
	assert.equal(calls[3].priority, 'high');
	assert.equal(polite().textContent, '');
	assert.equal(assertive().textContent, '');
});

test('a line after an interaction waits on a touch screen, and takes the burst with it', async (t) => {
	const announce = createAnnouncer();
	const heardAfter = async (coarse: boolean, afterInteraction: boolean, text: string) => {
		Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: coarse }) });
		assertive().textContent = '';
		const start = performance.now();
		announce({ key: '_raw', vars: { text: 'Berto leaves' } }, { instant: true });
		announce({ key: '_raw', vars: { text } }, { instant: true, afterInteraction });
		assert.equal(await waitForText(assertive(), new RegExp(text)), `Berto leaves. ${text}.`);
		return performance.now() - start;
	};
	const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
	t.after(() => {
		if (original) Object.defineProperty(window, 'matchMedia', original);
		else Reflect.deleteProperty(window, 'matchMedia');
	});
	assert.ok(await heardAfter(true, true, 'Five minutes left') >= AFTER_INTERACTION_DELAY_MS - 2);
	assert.ok(await heardAfter(false, true, 'Four minutes left') < AFTER_INTERACTION_DELAY_MS, 'a keyboard waits for nothing');
	assert.ok(await heardAfter(true, false, 'Three minutes left') < AFTER_INTERACTION_DELAY_MS, 'nor does what nobody asked for');
});

test('a throwing native API falls back to the live region without leaving state waiting', async (t) => {
	const target = document as Document & { ariaNotify?: () => void };
	let attempts = 0;
	target.ariaNotify = () => { attempts++; throw new Error('Notification unavailable'); };
	t.after(() => { delete target.ariaNotify; });

	const announce = createAnnouncer();
	announce({ key: '_raw', vars: { text: 'Fallback announcement' } });
	await commitAnnouncerBeforeState();
	assert.equal(attempts, 1);
	assert.equal(polite().textContent, 'Fallback announcement.');
});

test('a policy-blocked native API uses the live region despite exposing the method', async (t) => {
	const notify = t.mock.fn();
	Object.defineProperties(document, {
		ariaNotify: { value: notify, configurable: true },
		featurePolicy: { value: { features: () => ['aria-notify'], allowsFeature: () => false }, configurable: true },
	});
	t.after(() => {
		Reflect.deleteProperty(document, 'ariaNotify');
		Reflect.deleteProperty(document, 'featurePolicy');
	});
	createAnnouncer()({ key: '_raw', vars: { text: 'Policy fallback' } }, { assertive: true });
	await commitAnnouncerBeforeState();
	assert.equal(notify.mock.callCount(), 0);
	assert.equal(assertive().textContent, 'Policy fallback.');
});

test('ChromeOS falls back to the live region even when ariaNotify is callable', async (t) => {
	const notify = t.mock.fn();
	const navigator = document.defaultView!.navigator;
	Object.defineProperty(document, 'ariaNotify', { value: notify, configurable: true });
	Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)', configurable: true });
	t.after(() => {
		Reflect.deleteProperty(document, 'ariaNotify');
		Reflect.deleteProperty(navigator, 'userAgent');
	});
	createAnnouncer()({ key: '_raw', vars: { text: 'ChromeOS fallback' } });
	await commitAnnouncerBeforeState();
	assert.equal(notify.mock.callCount(), 0);
	assert.equal(polite().textContent, 'ChromeOS fallback.');
	// Don't let subsequent dialog tests replay this live-region message on teardown.
	polite().textContent = '';
});

test('a modal without its own native API falls back inside the modal', async (t) => {
	const dialog = document.createElement('dialog');
	const notify = t.mock.fn();
	document.body.append(dialog);
	dialog.showModal();
	setAnnouncerHost(dialog);
	Object.defineProperty(document, 'ariaNotify', { value: notify, configurable: true });
	t.after(() => {
		setAnnouncerHost(null);
		dialog.remove();
		Reflect.deleteProperty(document, 'ariaNotify');
	});
	createAnnouncer()({ key: '_raw', vars: { text: 'Modal fallback' } }, { assertive: true });
	await commitAnnouncerBeforeState();
	assert.equal(notify.mock.callCount(), 0);
	assert.equal(assertive().parentElement, dialog);
	assert.equal(assertive().textContent, 'Modal fallback.');
});

test('native delivery uses the modal host when supported and does not replay on close', async (t) => {
	const dialog = document.createElement('dialog');
	const documentNotify = t.mock.fn();
	const dialogNotify = t.mock.fn();
	document.body.append(dialog);
	dialog.showModal();
	setAnnouncerHost(dialog);
	Object.defineProperty(document, 'ariaNotify', { value: documentNotify, configurable: true });
	Object.defineProperty(dialog, 'ariaNotify', { value: dialogNotify });
	t.after(() => {
		setAnnouncerHost(null);
		dialog.remove();
		Reflect.deleteProperty(document, 'ariaNotify');
	});
	createAnnouncer()({ key: '_raw', vars: { text: 'In-modal announcement' } });
	await commitAnnouncerBeforeState();
	assert.equal(dialogNotify.mock.callCount(), 1);
	assert.deepEqual(dialogNotify.mock.calls[0].arguments, ['In-modal announcement.', { priority: 'normal' }]);
	assert.equal(polite().textContent, '');
	dialog.close();
	setAnnouncerHost(null);
	await nextFrame();
	assert.equal(documentNotify.mock.callCount(), 0);
	assert.equal(polite().textContent, '');
});

