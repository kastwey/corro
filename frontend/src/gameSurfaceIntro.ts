import { familyHomeSurface, isToolbarlessFamily } from './familyTraits.js';
import type { GameHomeSurface } from './familyTraits.js';

export const GAME_SURFACE_INTRO_KEYS = {
	board: 'game.surface_intro.board',
	hand: 'game.surface_intro.hand',
	activity: 'game.surface_intro.activity',
} as const satisfies Record<GameHomeSurface, string>;

const TOUCH_INTRO_KEYS = {
	board: 'game.surface_intro.board_touch',
	hand: 'game.surface_intro.hand_touch',
	activity: 'game.surface_intro.activity_touch',
} as const satisfies Record<GameHomeSurface, string>;

/** A board played piece by piece: the squares themselves are the controls. */
const DIRECT_BOARD_INTRO_KEY = 'game.surface_intro.board_direct';
const DIRECT_BOARD_TOUCH_INTRO_KEY = 'game.surface_intro.board_direct_touch';

/** The introduction that matches both the family's home surface and the input mode. */
export function gameSurfaceIntroKey(gameType: string | null | undefined, touch = false): string {
	if (familyHomeSurface(gameType) === 'board' && isToolbarlessFamily(gameType)) {
		return touch ? DIRECT_BOARD_TOUCH_INTRO_KEY : DIRECT_BOARD_INTRO_KEY;
	}
	return (touch ? TOUCH_INTRO_KEYS : GAME_SURFACE_INTRO_KEYS)[familyHomeSurface(gameType)];
}

/** A heading outside the focus-managed surface is reachable with heading navigation. */
export function updateGameSurfaceHeading(
	element: HTMLElement,
	gameType: string | null | undefined,
	translate: (key: string) => string,
): void {
	const surface = familyHomeSurface(gameType);
	// Activity families already render a heading for their own content.
	element.hidden = surface === 'activity';
	if (!element.hidden) updateLocalizedText(element, surface === 'hand' ? 'game.hand_list_label' : 'game.panels.board', translate);
}

/**
 * Switch the initially generic introduction once the first authoritative state names the
 * family. The update is idempotent: rewriting this paragraph on every state change would
 * create needless accessibility-tree churn while a screen reader is reading the page.
 */
export function updateGameSurfaceIntro(
	element: HTMLElement,
	gameType: string | null | undefined,
	translate: (key: string) => string,
	touch = false,
): boolean {
	return updateLocalizedText(element, gameSurfaceIntroKey(gameType, touch), translate);
}

function updateLocalizedText(element: HTMLElement, key: string, translate: (key: string) => string): boolean {
	if (element.getAttribute('data-i18n') === key) return false;

	element.setAttribute('data-i18n', key);
	const translated = translate(key);
	if (translated !== key) element.textContent = translated;
	return true;
}