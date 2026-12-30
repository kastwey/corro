// gameClient.test.ts — how the client gets a dropped connection back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UnifiedGameClient, reconnectPolicy } from '../src/gameClient.js';

const delay = (previousRetryCount: number) => reconnectPolicy.nextRetryDelayInMilliseconds({ previousRetryCount });

test('a dropped connection is retried at once, then every two seconds, and never given up', () => {
	assert.equal(delay(0), 0);
	for (const retries of [1, 2, 5, 1000]) assert.equal(delay(retries), 2000);
});

/** A SignalR connection whose network can be pulled out. */
class FakeConnection {
	state = 'Disconnected';
	online = true;
	starts = 0;
	private closed = () => {};
	on(): void {}
	onreconnecting(): void {}
	onreconnected(): void {}
	onclose(handler: () => void): void { this.closed = handler; }
	async invoke(): Promise<void> {}
	async start(): Promise<void> {
		this.starts++;
		if (!this.online) throw new Error('offline');
		this.state = 'Connected';
	}
	async stop(): Promise<void> { this.state = 'Disconnected'; this.closed(); }
}

async function connected(): Promise<{ client: UnifiedGameClient; connection: FakeConnection; heard: string[] }> {
	const connection = new FakeConnection();
	const builder = {
		withUrl: () => builder, withAutomaticReconnect: () => builder,
		withServerTimeout: () => builder, build: () => connection,
	};
	Object.assign(globalThis, {
		window: globalThis,
		signalR: {
			HubConnectionBuilder: function () { return builder; },
			HubConnectionState: { Connected: 'Connected', Disconnected: 'Disconnected', Reconnecting: 'Reconnecting' },
		},
	});
	const client = new UnifiedGameClient();
	const heard: string[] = [];
	for (const name of ['reconnecting', 'reconnected', 'disconnected'] as const) client.on(name, () => heard.push(name));
	client.on('reconnected', () => (client as any).emit('gameJoined', {}));
	await client.connect();
	return { client, connection, heard };
}

const act = (client: UnifiedGameClient) => client.executeCommand({ $type: 'ROLL_DICE', playerId: 'p1' });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('actions that fail offline leave ONE retry running, and it recovers the connection', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { client, connection, heard } = await connected();
	connection.online = false;
	await connection.stop();
	for (let i = 0; i < 3; i++) await assert.rejects(act(client));
	assert.equal(heard.at(-1), 'reconnecting');

	connection.starts = 0;
	t.mock.timers.tick(2000);
	await flush();
	assert.equal(connection.starts, 1);

	connection.online = true;
	t.mock.timers.tick(2000);
	await flush();
	assert.equal(heard.at(-1), 'reconnected');
	await act(client);
});

test('a connection the player closed is not brought back', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { client, connection } = await connected();
	connection.online = false;
	await connection.stop();
	await assert.rejects(act(client));
	await client.disconnect();
	connection.starts = 0;
	connection.online = true;
	t.mock.timers.tick(10_000);
	await flush();
	assert.equal(connection.starts, 0);
});
