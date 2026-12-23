import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import type { PackageUploadResponse } from '../src/models.js';
import { BOT_SETUP_NOTICE_MS, TableBotSetup, type BotStrengthRange } from '../src/lobby/botSetup.js';

/**
 * The bot dialog and the package that describes it race each other: the host can reach the chair
 * before the package arrives. A strength field that silently went missing would seat a bot of a
 * strength nobody chose.
 */

const RANGE: BotStrengthRange = { min: 400, max: 3190, step: 10, default: 1200, approximateBelow: 1320 };
const pkg = (extra: Partial<PackageUploadResponse> = {}) =>
	({ botNames: ['bots.a'], botStrength: RANGE, ...extra }) as PackageUploadResponse;

function harness(fetchPackage: () => Promise<PackageUploadResponse | null>, offered = () => true) {
	const log: unknown[] = [];
	const setup = new TableBotSetup(fetchPackage);
	const open = (needsStrength: boolean) => setup.open({
		needsStrength,
		show: strength => log.push(['show', strength]),
		stillOffered: offered,
		onSlow: () => log.push('slow'),
		onFailed: () => log.push('failed'),
	});
	return { setup, open, log };
}

test('with the package here the form opens in the same turn as the click', async () => {
	const { setup, open, log } = harness(async () => pkg());
	assert.equal(setup.ready, false);
	await setup.load();
	assert.equal(setup.ready, true);
	void open(true);
	assert.deepEqual(log, [['show', RANGE]]);
	assert.deepEqual(setup.nameKeys, ['bots.a']);
	assert.equal(setup.initialStrength, 1200);
});

test('a family without strengths never waits for its package', () => {
	const { open, log } = harness(() => new Promise(() => {}));
	void open(false);
	assert.deepEqual(log, [['show', null]]);
});

test('a family with strengths waits, asks for the package once and opens once', async () => {
	let arrive!: (value: PackageUploadResponse) => void;
	let fetches = 0;
	const { setup, open, log } = harness(() => { fetches++; return new Promise(resolve => { arrive = resolve; }); });
	const preload = setup.load();
	const first = open(true);
	const second = open(true); // an impatient second press
	assert.deepEqual(log, []);
	arrive(pkg());
	await Promise.all([preload, first, second]);
	assert.equal(fetches, 1);
	assert.deepEqual(log, [['show', RANGE]]);
});

test('a long wait is said out loud, once, and a short one is not', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		let arrive!: (value: PackageUploadResponse) => void;
		const { open, log } = harness(() => new Promise(resolve => { arrive = resolve; }));
		const opened = open(true);
		mock.timers.tick(BOT_SETUP_NOTICE_MS - 1);
		assert.deepEqual(log, []);
		mock.timers.tick(1);
		assert.deepEqual(log, ['slow']);
		arrive(pkg());
		await opened;
		mock.timers.tick(BOT_SETUP_NOTICE_MS);
		assert.deepEqual(log, ['slow', ['show', RANGE]]);
	} finally {
		mock.timers.reset();
	}
});

test('a package that does not arrive is reported, and the next press asks again', async () => {
	const silenced = mock.method(console, 'error', () => {});
	const answers = [
		() => Promise.reject(new Error('offline')),
		() => Promise.resolve(null),
		() => Promise.resolve(pkg({ botStrength: null })),
	];
	try {
		const { open, log } = harness(() => answers.shift()!());
		await open(true);
		await open(true);
		await open(true);
		assert.deepEqual(log, ['failed', 'failed', 'failed'], 'never a form with the strength missing');
	} finally {
		silenced.mock.restore();
	}
});

test('a chair filled while waiting opens nothing', async () => {
	const { open, log } = harness(async () => pkg(), () => false);
	await open(true);
	assert.deepEqual(log, []);
});

test('the last strength chosen is where the next form starts', async () => {
	const { setup } = harness(async () => pkg());
	await setup.load();
	setup.rememberStrength(2100);
	setup.rememberStrength(undefined);
	assert.equal(setup.initialStrength, 2100);
});
