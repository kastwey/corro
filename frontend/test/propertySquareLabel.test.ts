import test from 'node:test';
import assert from 'node:assert/strict';
import { propertySquareLabel, type SquareLabelDeps } from '../src/propertySquareLabel.js';
import type { Player, Square } from '../src/models.js';

/**
 * The accessible name of a property square is one spoken line. These pin what it says and in
 * which order, with the words echoed back as their keys so that the assertions read the structure
 * rather than a translation.
 */

function sq(p: Partial<Square>): Square {
	return { id: 0, name: '', x: 0, y: 0, ...p } as Square;
}

function player(p: Partial<Player>): Player {
	return { id: 'p', name: 'P', token: 'car', position: 0, money: 0, properties: [], releasePasses: 0, ...p } as Player;
}

function deps(squares: Square[], overrides: Partial<SquareLabelDeps> = {}): SquareLabelDeps {
	const players: Player[] = [];
	return {
		square: index => squares[index],
		squares: () => squares,
		players: () => players,
		visiblePlayers: () => players,
		myId: () => 'me',
		freeParkingPot: () => 0,
		t: (key, vars) => vars ? `${key}(${Object.values(vars).join(',')})` : key,
		tSync: key => key,
		money: value => `$${value}`,
		localizeColor: color => `the ${color}`,
		formatNumber: value => `#${value}`,
		...overrides,
	};
}

test('a bare square says its name and its number', () => {
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'Go' })])), 'Go. square 1.');
});

test('a nameless square is named by its number', () => {
	assert.equal(propertySquareLabel(2, deps([sq({}), sq({}), sq({})])), 'square 3. square 3.');
});

test('a price is a price and a tax is a tax, never both', () => {
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'Lot', price: 60 })])), 'Lot. price: $60. square 1.');
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'Tax', amount: 200 })])), 'Tax. tax: $200. square 1.');
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'Both', price: 60, amount: 200 })])), 'Both. price: $60. square 1.');
});

test('the group is its name when it has one, a colour word otherwise, and never a hex value', () => {
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'A', groupNameKey: 'groups.g1' })])), 'A. game.group: groups.g1. square 1.');
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'A', color: 'brown' })])), 'A. game.color: the brown. square 1.');
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'A', color: '#8a5a2b' })])), 'A. square 1.');
});

test('my own square tells a single lot from the whole group', () => {
	const single = [sq({ name: 'A', color: 'brown', ownerId: 'me' }), sq({ name: 'B', color: 'brown' })];
	assert.match(propertySquareLabel(0, deps(single)), /\. you_own_property\. square 1\.$/);
	const whole = [sq({ name: 'A', color: 'brown', ownerId: 'me' }), sq({ name: 'B', color: 'brown', ownerId: 'me' })];
	assert.match(propertySquareLabel(0, deps(whole)), /\. you_own_whole_group\. square 1\.$/);
});

test("somebody else's square names its owner, and falls back to the id of one who is gone", () => {
	const squares = [sq({ name: 'A', ownerId: 'ana' })];
	assert.equal(
		propertySquareLabel(0, deps(squares, { players: () => [player({ id: 'ana', name: 'Ana' })] })),
		'A. property_of(Ana). square 1.');
	assert.equal(propertySquareLabel(0, deps(squares)), 'A. property_of(ana). square 1.');
});

test('buildings and a mortgage are said only on an owned square, a hotel instead of its houses', () => {
	assert.equal(
		propertySquareLabel(0, deps([sq({ name: 'A', ownerId: 'ana', smallBuildings: 3, mortgaged: true })])),
		'A. property_of(ana). houses_count(3). mortgaged_label. square 1.');
	assert.equal(
		propertySquareLabel(0, deps([sq({ name: 'A', ownerId: 'ana', smallBuildings: 4, bigBuildings: 1 })])),
		'A. property_of(ana). hotel_label. square 1.');
	assert.equal(propertySquareLabel(0, deps([sq({ name: 'A', smallBuildings: 3, mortgaged: true })])), 'A. square 1.');
});

test('the pot is said on its own corner and only while there is one', () => {
	const squares = [sq({ name: 'Parking', key: 'free_parking' }), sq({ name: 'Other' })];
	assert.equal(propertySquareLabel(0, deps(squares)), 'Parking. square 1.');
	assert.equal(
		propertySquareLabel(0, deps(squares, { freeParkingPot: () => 500 })),
		'Parking. square 1. free_parking_pot_label(#500)');
	assert.equal(propertySquareLabel(1, deps(squares, { freeParkingPot: () => 500 })), 'Other. square 2.');
});

test('the players named are those whose tokens are drawn there, not those who will land there', () => {
	const squares = [sq({ name: 'A' }), sq({ name: 'B' })];
	const arrived = [player({ id: 'ana', name: 'Ana', position: 1 }), player({ id: 'ben', name: 'Ben', position: 1 })];
	const stillWalking = [player({ id: 'ana', name: 'Ana', position: 0 }), player({ id: 'ben', name: 'Ben', position: 1 })];
	const walking = deps(squares, { players: () => arrived, visiblePlayers: () => stillWalking });
	assert.equal(propertySquareLabel(0, walking), 'A. square 1. players_label: Ana.');
	assert.equal(propertySquareLabel(1, walking), 'B. square 2. players_label: Ben.');
	assert.equal(
		propertySquareLabel(1, deps(squares, { visiblePlayers: () => arrived })),
		'B. square 2. players_label: Ana, Ben.');
});
