import test from 'node:test';
import assert from 'node:assert/strict';
import { TurnSequencer } from '../src/turnSequencer.js';
import type { AnnouncementEvent } from '../src/gameClient.js';
import type { GameState, WireGameState } from '../src/models.js';

// A minimal GameState stand-in: the sequencer never inspects its shape, it only forwards it.
function state(label: string): GameState {
	return { label } as unknown as GameState;
}

// Most tests are about pacing, not content: their states arrive complete.
const complete = (wire: WireGameState): GameState => wire as GameState;

function ev(key: string, phase?: 'move' | 'resolve'): AnnouncementEvent {
	return { key, vars: {}, phase } as AnnouncementEvent;
}

interface Recorder {
	sequencer: TurnSequencer;
	log: string[];
	/** Toggle the "is a token hopping" probe (true after an animating state is applied). */
	setAnimating: (v: boolean) => void;
}

function recorder(): Recorder {
	const log: string[] = [];
	let animating = false;
	const sequencer = new TurnSequencer({
		resolveState: complete,
		deliverEvents: (events) => {
			for (const e of events) log.push(`event:${e.key}`);
		},
		applyState: (s) => log.push(`state:${(s as unknown as { label: string }).label}`),
		isAnimating: () => animating,
	});
	return { sequencer, log, setAnimating: (v) => { animating = v; } };
}

// ── Single segment (the common case) ────────────────────────────────────────────

test('a single segment plays immediately: events then state, in order', () => {
	const r = recorder();
	r.sequencer.enqueueEvents([ev('dice', 'move'), ev('rent', 'resolve')]);
	r.sequencer.enqueueState(state('X'));
	assert.deepEqual(r.log, ['event:dice', 'event:rent', 'state:X']);
});

test('an asynchronous announcement barrier holds the state and every following segment', async () => {
	const log: string[] = [];
	let release!: () => void;
	let barrierCalls = 0;
	const sequencer = new TurnSequencer({
		resolveState: complete,
		deliverEvents: events => events.forEach(event => log.push(`event:${event.key}`)),
		beforeApplyState: () => {
			barrierCalls++;
			return new Promise<void>(resolve => { release = resolve; });
		},
		applyState: s => log.push(`state:${(s as unknown as { label: string }).label}`),
		isAnimating: () => false,
	});

	sequencer.enqueueEvents([ev('draw')]);
	sequencer.enqueueState(state('X'));
	assert.deepEqual(log, ['event:draw'], 'the hand state waits while the live region commits');

	sequencer.enqueueEvents([ev('play')]);
	sequencer.enqueueState(state('Y'));
	assert.deepEqual(log, ['event:draw'], 'later segments cannot overtake the held state');
	assert.equal(barrierCalls, 1);

	release();
	await Promise.resolve();
	assert.deepEqual(log, ['event:draw', 'state:X', 'event:play']);
	assert.equal(barrierCalls, 2, 'the next segment starts only after the first state applies');
});

test('a rejected announcement barrier still applies authoritative state', async () => {
	const log: string[] = [];
	const sequencer = new TurnSequencer({
		resolveState: complete,
		deliverEvents: events => events.forEach(event => log.push(`event:${event.key}`)),
		beforeApplyState: () => Promise.reject(new Error('live region unavailable')),
		applyState: s => log.push(`state:${(s as unknown as { label: string }).label}`),
		isAnimating: () => false,
	});

	sequencer.enqueueEvents([ev('draw')]);
	sequencer.enqueueState(state('X'));
	await Promise.resolve();
	assert.deepEqual(log, ['event:draw', 'state:X']);
});

test('a non-animating second segment follows immediately with no settle needed', () => {
	const r = recorder();
	// First segment does not animate (e.g. no movement), so the queued second segment runs
	// right after without waiting for a hop.
	r.sequencer.enqueueEvents([ev('a')]);
	r.sequencer.enqueueState(state('X'));
	r.sequencer.enqueueEvents([ev('b')]);
	r.sequencer.enqueueState(state('Y'));
	assert.deepEqual(r.log, ['event:a', 'state:X', 'event:b', 'state:Y']);
});

// ── Compound move: two segments serialized to the hop ───────────────────────

test('the second segment waits for the first hop to settle', () => {
	const r = recorder();

	// Segment 1 arrives and starts a hop.
	r.setAnimating(true);
	r.sequencer.enqueueEvents([ev('dice', 'move'), ev('landingA', 'resolve')]);
	r.sequencer.enqueueState(state('X'));
	assert.deepEqual(r.log, ['event:dice', 'event:landingA', 'state:X']);

	// Segment 2 arrives mid-hop: it must NOT play yet.
	r.sequencer.enqueueEvents([ev('advance', 'move'), ev('landingB', 'resolve')]);
	r.sequencer.enqueueState(state('Y'));
	assert.deepEqual(r.log, ['event:dice', 'event:landingA', 'state:X'], 'segment 2 held until settle');

	// Hop settles → segment 2 plays (and starts its own hop).
	r.setAnimating(true);
	r.sequencer.onSettle();
	assert.deepEqual(r.log, [
		'event:dice', 'event:landingA', 'state:X',
		'event:advance', 'event:landingB', 'state:Y',
	]);
});

test('events buffered before a state pair into that state\'s segment', () => {
	const r = recorder();
	// Two GameEvents batches can arrive before the single state that closes the segment.
	r.sequencer.enqueueEvents([ev('a')]);
	r.sequencer.enqueueEvents([ev('b')]);
	r.sequencer.enqueueState(state('X'));
	assert.deepEqual(r.log, ['event:a', 'event:b', 'state:X']);
});

test('onSettle is a no-op when nothing is waiting', () => {
	const r = recorder();
	r.sequencer.onSettle(); // no busy segment
	r.sequencer.enqueueEvents([ev('a')]);
	r.sequencer.enqueueState(state('X'));
	r.sequencer.onSettle(); // segment already finished (non-animating)
	assert.deepEqual(r.log, ['event:a', 'state:X']);
});

test('a state with no preceding events still forms a segment', () => {
	const r = recorder();
	r.sequencer.enqueueState(state('X'));
	assert.deepEqual(r.log, ['state:X']);
});

test('three segments serialize one hop at a time', () => {
	const r = recorder();

	r.setAnimating(true);
	r.sequencer.enqueueEvents([ev('s1')]);
	r.sequencer.enqueueState(state('1'));

	r.sequencer.enqueueEvents([ev('s2')]);
	r.sequencer.enqueueState(state('2'));

	r.sequencer.enqueueEvents([ev('s3')]);
	r.sequencer.enqueueState(state('3'));

	assert.deepEqual(r.log, ['event:s1', 'state:1'], 'only first segment plays');

	r.setAnimating(true);
	r.sequencer.onSettle();
	assert.deepEqual(r.log, ['event:s1', 'state:1', 'event:s2', 'state:2']);

	// Last segment does not animate, so onSettle drains it immediately.
	r.setAnimating(false);
	r.sequencer.onSettle();
	assert.deepEqual(r.log, ['event:s1', 'state:1', 'event:s2', 'state:2', 'event:s3', 'state:3']);
});

test('catching up waits for the state still behind the barrier, and is immediate with none', async () => {
	const log: string[] = [];
	const sequencer = new TurnSequencer({
		resolveState: complete,
		deliverEvents: () => undefined,
		beforeApplyState: () => new Promise<void>(resolve => setTimeout(resolve, 5)),
		applyState: s => log.push((s as unknown as { label: string }).label),
		isAnimating: () => false,
	});
	await sequencer.whenCaughtUp();
	sequencer.enqueueState(state('X'));
	sequencer.enqueueState(state('Y'));
	assert.deepEqual(log, []);
	await sequencer.whenCaughtUp();
	assert.deepEqual(log, ['X', 'Y']);
});

// ── Resolving a state's content ─────────────────────────────────────────────

/** A sequencer whose states are resolved by hand: `settle[label](state | null)`. */
function resolving(sync: Record<string, GameState | null> = {}) {
	const log: string[] = [];
	const settle: Record<string, (state: GameState | null) => void> = {};
	const fail: Record<string, () => void> = {};
	const asked: string[] = [];
	const sequencer = new TurnSequencer({
		resolveState: wire => {
			const label = (wire as unknown as { label: string }).label;
			asked.push(label);
			if (label in sync) return sync[label];
			return new Promise<GameState | null>((resolve, reject) => {
				settle[label] = resolve;
				fail[label] = () => reject(new Error('connection lost'));
			});
		},
		deliverEvents: events => events.forEach(event => log.push(`event:${event.key}`)),
		applyState: s => log.push(`state:${(s as unknown as { label: string }).label}`),
		isAnimating: () => false,
	});
	return { sequencer, log, settle, fail, asked };
}

test('a state still being resolved holds its own events and every later segment, in order', async () => {
	const r = resolving({ Y: state('Y') });
	r.sequencer.enqueueEvents([ev('first')]);
	r.sequencer.enqueueState(state('X'));
	r.sequencer.enqueueEvents([ev('second')]);
	r.sequencer.enqueueState(state('Y'));

	assert.deepEqual(r.log, [], 'nothing is spoken for a state that cannot be shown yet');
	assert.deepEqual(r.asked, ['X'], 'one state is resolved at a time');

	r.settle.X(state('X composed'));
	await Promise.resolve();
	assert.deepEqual(r.log, ['event:first', 'state:X composed', 'event:second', 'state:Y']);
});

test('the barrier and the page receive the resolved state, not the one that arrived', () => {
	const seen: unknown[] = [];
	const composed = state('composed');
	const sequencer = new TurnSequencer({
		resolveState: () => composed,
		deliverEvents: () => undefined,
		beforeApplyState: (_events, s) => { seen.push(s); },
		applyState: s => seen.push(s),
		isAnimating: () => false,
	});
	sequencer.enqueueState(state('wire'));
	assert.equal(seen.length, 2);
	assert.ok(seen.every(s => s === composed));
});

test('a state that resolves to nothing is dropped with its events, and the next one plays', () => {
	const r = resolving({ X: null, Y: state('Y') });
	r.sequencer.enqueueEvents([ev('stale')]);
	r.sequencer.enqueueState(state('X'));
	r.sequencer.enqueueEvents([ev('fresh')]);
	r.sequencer.enqueueState(state('Y'));
	assert.deepEqual(r.log, ['event:fresh', 'state:Y']);
});

test('a state dropped after waiting lets the held segments through', async () => {
	const r = resolving({ Y: state('Y') });
	r.sequencer.enqueueEvents([ev('stale')]);
	r.sequencer.enqueueState(state('X'));
	r.sequencer.enqueueEvents([ev('fresh')]);
	r.sequencer.enqueueState(state('Y'));

	r.settle.X(null);
	await Promise.resolve();
	assert.deepEqual(r.log, ['event:fresh', 'state:Y']);
});

test('a resolve that fails drops its segment instead of stranding the queue', async () => {
	const r = resolving({ Y: state('Y') });
	r.sequencer.enqueueEvents([ev('stale')]);
	r.sequencer.enqueueState(state('X'));
	r.sequencer.enqueueState(state('Y'));

	r.fail.X();
	await Promise.resolve();
	assert.deepEqual(r.log, ['state:Y']);

	const throwing = new TurnSequencer({
		resolveState: () => { throw new Error('broken'); },
		deliverEvents: () => assert.fail('a dropped segment is not spoken'),
		applyState: () => assert.fail('a dropped segment is not applied'),
		isAnimating: () => false,
	});
	throwing.enqueueEvents([ev('stale')]);
	throwing.enqueueState(state('X'));
	await throwing.whenCaughtUp();
});

test('a hop still running holds a resolved segment until it settles', async () => {
	const log: string[] = [];
	let animating = true;
	let settle!: (state: GameState) => void;
	const sequencer = new TurnSequencer({
		resolveState: wire => (wire as unknown as { label: string }).label === 'Y'
			? new Promise<GameState>(resolve => { settle = resolve; })
			: complete(wire),
		deliverEvents: events => events.forEach(event => log.push(`event:${event.key}`)),
		applyState: s => log.push(`state:${(s as unknown as { label: string }).label}`),
		isAnimating: () => animating,
	});
	sequencer.enqueueState(state('X'));
	sequencer.enqueueEvents([ev('landing')]);
	sequencer.enqueueState(state('Y'));
	assert.deepEqual(log, ['state:X'], 'the second state is not even resolved mid-hop');

	animating = false;
	sequencer.onSettle();
	assert.deepEqual(log, ['state:X']);
	settle(state('Y'));
	await Promise.resolve();
	assert.deepEqual(log, ['state:X', 'event:landing', 'state:Y']);
});

test('catching up waits for a state being resolved, and for one that ends up dropped', async () => {
	const r = resolving();
	r.sequencer.enqueueState(state('X'));
	let caughtUp = false;
	const waiting = r.sequencer.whenCaughtUp().then(() => { caughtUp = true; });
	await Promise.resolve();
	assert.equal(caughtUp, false, 'the state is not on the page yet');

	r.settle.X(state('X'));
	await waiting;
	assert.deepEqual(r.log, ['state:X']);

	r.sequencer.enqueueState(state('Z'));
	caughtUp = false;
	const dropped = r.sequencer.whenCaughtUp().then(() => { caughtUp = true; });
	await Promise.resolve();
	assert.equal(caughtUp, false);
	r.settle.Z(null);
	await dropped;
	assert.deepEqual(r.log, ['state:X'], 'nothing is left to wait for once the state is dropped');
});
