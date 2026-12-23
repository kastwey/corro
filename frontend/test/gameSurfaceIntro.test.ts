import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import {
	GAME_SURFACE_INTRO_KEYS,
	gameSurfaceIntroKey,
	updateGameSurfaceHeading,
	updateGameSurfaceIntro,
} from '../src/gameSurfaceIntro.js';

setupDom();

test('gameSurfaceIntroKey selects the spatial-board message for every board family and fallback', () => {
	for (const gameType of ['property', 'race', 'track', 'trivia', undefined, 'future-family']) {
		assert.equal(gameSurfaceIntroKey(gameType), GAME_SURFACE_INTRO_KEYS.board, String(gameType));
	}
});

test('gameSurfaceIntroKey selects the hand message for every card family', () => {
	for (const gameType of ['journey', 'assembly', 'draft', 'shedding', 'exploding']) {
		assert.equal(gameSurfaceIntroKey(gameType), GAME_SURFACE_INTRO_KEYS.hand, gameType);
	}
});

test('gameSurfaceIntroKey selects the non-spatial activity message for Forbidden Words', () => {
	assert.equal(gameSurfaceIntroKey('forbidden'), GAME_SURFACE_INTRO_KEYS.activity);
});

test('touch uses distinct localized guidance for the same three game surfaces', () => {
	assert.equal(gameSurfaceIntroKey('property', true), 'game.surface_intro.board_touch');
	assert.equal(gameSurfaceIntroKey('journey', true), 'game.surface_intro.hand_touch');
	assert.equal(gameSurfaceIntroKey('categories', true), 'game.surface_intro.activity_touch');
});

test('updateGameSurfaceIntro translates the selected message and keeps later state updates silent', () => {
	const intro = document.createElement('p');
	intro.setAttribute('data-i18n', 'game.surface_intro.loading');
	intro.textContent = 'Loading';
	let translations = 0;
	const translate = (key: string) => {
		translations++;
		if (key === GAME_SURFACE_INTRO_KEYS.hand) return 'Your hand instructions';
		if (key === GAME_SURFACE_INTRO_KEYS.activity) return 'Your activity instructions';
		return 'Your board instructions';
	};

	assert.equal(updateGameSurfaceIntro(intro, 'journey', translate), true);
	assert.equal(intro.getAttribute('data-i18n'), GAME_SURFACE_INTRO_KEYS.hand);
	assert.equal(intro.textContent, 'Your hand instructions');
	assert.equal(translations, 1);

	assert.equal(updateGameSurfaceIntro(intro, 'journey', translate), false);
	assert.equal(translations, 1, 'an unchanged family must not rewrite the accessible paragraph');

	assert.equal(updateGameSurfaceIntro(intro, 'track', translate), true);
	assert.equal(intro.getAttribute('data-i18n'), GAME_SURFACE_INTRO_KEYS.board);
	assert.equal(intro.textContent, 'Your board instructions');
	assert.equal(translations, 2);

	assert.equal(updateGameSurfaceIntro(intro, 'forbidden', translate), true);
	assert.equal(intro.getAttribute('data-i18n'), GAME_SURFACE_INTRO_KEYS.activity);
	assert.equal(intro.textContent, 'Your activity instructions');
	assert.equal(translations, 3);
});

test('updateGameSurfaceIntro preserves readable fallback text when a translation is unavailable', () => {
	const intro = document.createElement('p');
	intro.setAttribute('data-i18n', 'game.surface_intro.loading');
	intro.textContent = 'Readable fallback';

	updateGameSurfaceIntro(intro, 'property', key => key);

	assert.equal(intro.getAttribute('data-i18n'), GAME_SURFACE_INTRO_KEYS.board);
	assert.equal(intro.textContent, 'Readable fallback');
});

test('the shared heading names the board or hand and leaves activity headings to their own views', () => {
	const heading = document.createElement('h2');
	const labels = new Map([['game.panels.board', 'Board'], ['game.hand_list_label', 'Your hand']]);
	const translate = (key: string) => labels.get(key) ?? key;
	updateGameSurfaceHeading(heading, 'journey', translate);
	assert.equal(heading.hidden, false);
	assert.equal(heading.textContent, 'Your hand');
	updateGameSurfaceHeading(heading, 'categories', translate);
	assert.equal(heading.hidden, true);
	updateGameSurfaceHeading(heading, 'property', translate);
	assert.equal(heading.hidden, false);
	assert.equal(heading.textContent, 'Board');
});

test('a board played piece by piece is introduced as such, with no controls before it', () => {
	assert.equal(gameSurfaceIntroKey('chess'), 'game.surface_intro.board_direct');
	assert.equal(gameSurfaceIntroKey('chess', true), 'game.surface_intro.board_direct_touch');
});
