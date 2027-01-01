// tableSizes.test.ts — which table sizes and team layouts the create form offers.
//
// The count decides the seating: a size that is not offered reads, with a screen reader, as "that
// many cannot play". These are the rules behind the two selects, without a form around them.

import test from 'node:test';
import assert from 'node:assert/strict';
import { playerCountChoices, teamCountChoices } from '../src/lobby/tableSizes.js';

test('a board with no team requirement offers every size in its range', () => {
	assert.deepEqual(playerCountChoices(2, 6, 0), [2, 3, 4, 5, 6]);
	assert.deepEqual(playerCountChoices(4, 4, 0), [4]);
});

test('a team-only board offers only the sizes that split into its teams, two players each at least', () => {
	// Two teams: 2 would leave one player a side, and odd tables do not split.
	assert.deepEqual(playerCountChoices(2, 8, 2), [4, 6, 8]);
	assert.deepEqual(playerCountChoices(2, 12, 3), [6, 9, 12]);
});

test('a range with no size that splits offers nothing', () => {
	assert.deepEqual(playerCountChoices(2, 3, 2), []);
	assert.deepEqual(playerCountChoices(5, 4, 0), []);
});

test('a required team count is the only one offered, and only when the table splits into it', () => {
	assert.deepEqual(teamCountChoices(6, 2, 'forbidden'), [2]);
	assert.deepEqual(teamCountChoices(5, 2, 'forbidden'), []);
	// One player a side is not a team.
	assert.deepEqual(teamCountChoices(2, 2, 'forbidden'), []);
	// The requirement outranks the family's own optional teams.
	assert.deepEqual(teamCountChoices(6, 2, 'journey'), [2]);
});

test('journey offers every equal split into teams of two or more', () => {
	assert.deepEqual(teamCountChoices(4, null, 'journey'), [2]);
	assert.deepEqual(teamCountChoices(6, null, 'journey'), [2, 3]);
	assert.deepEqual(teamCountChoices(8, null, 'journey'), [2, 4]);
	assert.deepEqual(teamCountChoices(12, null, 'journey'), [2, 3, 4, 6]);
});

test('a journey table that cannot split evenly offers no teams', () => {
	assert.deepEqual(teamCountChoices(5, null, 'journey'), []);
	assert.deepEqual(teamCountChoices(3, null, 'journey'), []);
	assert.deepEqual(teamCountChoices(2, null, 'journey'), []);
});

test('a family without teams offers none, whatever the table size', () => {
	assert.deepEqual(teamCountChoices(8, null, 'property'), []);
	assert.deepEqual(teamCountChoices(4, 0, 'race'), []);
});
