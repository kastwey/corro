import test from 'node:test';
import assert from 'node:assert/strict';
import { boardShortcutOptions, keyOfCommand, withCommandKeys } from '../src/boardShortcuts.js';
import type { PopupMenuItem } from '../src/popupMenu.js';

/**
 * A menu entry that a key does as well says that key, and the help of a game lists the keys
 * that game answers. Both are decided here from plain data.
 */

const keyMap = {
	t: 'AnnounceTurn',
	m: { cmd: 'GoToMe', forward: true },
	'shift+m': { cmd: 'GoToMe', forward: false },
	'ctrl+m': 'ManageProperties',
};

const item = (p: Partial<PopupMenuItem>): PopupMenuItem => ({ label: 'x', onSelect: () => {}, ...p });

test('a command is found whether its binding is a name or an object', () => {
	assert.equal(keyOfCommand(keyMap, 'AnnounceTurn'), 't');
	assert.equal(keyOfCommand(keyMap, 'ManageProperties'), 'ctrl+m');
});

test('of the two directions of a command, the key is the first one the keymap lists', () => {
	assert.equal(keyOfCommand(keyMap, 'GoToMe'), 'm');
});

test('a command nobody binds has no key', () => {
	assert.equal(keyOfCommand(keyMap, 'ShowHelp'), undefined);
	assert.equal(keyOfCommand({}, 'AnnounceTurn'), undefined);
});

test('an entry gets the key of the command that does the same', () => {
	const items = withCommandKeys(
		[item({ actionKey: 'turn' }), item({ actionKey: 'focusMySquare' }), item({ actionKey: 'manageProperties' })],
		command => keyOfCommand(keyMap, command));
	assert.deepEqual(items.map(entry => entry.shortcut), ['t', 'm', 'ctrl+m']);
});

test('an entry that names its own key keeps it, and one no command does gets none', () => {
	const asked: string[] = [];
	const items = withCommandKeys(
		[item({ actionKey: 'turn', shortcut: 'f2' }), item({ actionKey: 'game' }), item({})],
		command => { asked.push(command); return 'z'; });
	assert.deepEqual(items.map(entry => entry.shortcut), ['f2', undefined, undefined]);
	assert.deepEqual(asked, [], 'no key is looked up for an entry that cannot take one');
});

test('the same list comes back, so menu and rotor are built from one', () => {
	const items = [item({ actionKey: 'turn' })];
	assert.equal(withCommandKeys(items, () => 't'), items);
});

const facts = { family: 'property', voiceAvailable: true, extraShortcuts: [], matchStarted: true };

test('the property board hides nothing and jumps to squares by number', () => {
	const options = boardShortcutOptions(facts);
	assert.equal(options.hiddenCommands?.size, 0);
	assert.equal(options.activeFamily, 'property');
	assert.equal(options.showNumberNav, true);
	assert.equal(options.beforeMatch, false);
});

test('without voice, its three keys leave the help of every game', () => {
	for (const family of ['property', 'journey', 'race']) {
		const hidden = boardShortcutOptions({ ...facts, family, voiceAvailable: false }).hiddenCommands!;
		for (const command of ['ToggleVoicePanel', 'ToggleVoiceMute', 'AnnounceVoiceSpeakers']) {
			assert.ok(hidden.has(command), `${family} hides ${command}`);
		}
		const shown = boardShortcutOptions({ ...facts, family }).hiddenCommands!;
		assert.ok(!shown.has('ToggleVoicePanel'), `${family} keeps the voice keys when there is voice`);
	}
});

test('a hand of cards has no squares to jump to', () => {
	assert.equal(boardShortcutOptions({ ...facts, family: 'journey' }).showNumberNav, false);
	assert.equal(boardShortcutOptions({ ...facts, family: 'race' }).showNumberNav, true);
});

test('before the match, only a game other than property still has keys to learn', () => {
	assert.equal(boardShortcutOptions({ ...facts, matchStarted: false }).beforeMatch, false);
	assert.equal(boardShortcutOptions({ ...facts, family: 'journey', matchStarted: false }).beforeMatch, true);
	assert.equal(boardShortcutOptions({ ...facts, family: 'journey', matchStarted: true }).beforeMatch, false);
});

test("the active board's own keys are passed on as they are", () => {
	const extraShortcuts = [{ keys: 's', descKey: 'game.help_cmd_status' }];
	assert.equal(boardShortcutOptions({ ...facts, extraShortcuts }).extraShortcuts, extraShortcuts);
});
