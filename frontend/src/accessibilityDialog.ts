// accessibilityDialog.ts — the button and dialog for how each game is read. A setting belongs to one
// kind of game: a match offers those of the game being played, and no button at all when it has
// none, while the lobby offers every game's under its name. What is saved applies at once.

import type { AccessibilitySettings, SquareReading } from './account.js';
import { accessibility } from './accessibilitySettings.js';
import { dialogManager } from './dialogManager.js';
import { tSync } from './i18nBinder.js';

const ICON =
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
	+ 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
	+ '<circle cx="12" cy="4.5" r="1.8"/>'
	+ '<path d="M4.5 9 12 10.5 19.5 9M12 10.5V15M12 15l-3.5 6M12 15l3.5 6"/>'
	+ '</svg>';

export interface AccessibilityButtonOptions {
	/** Says the outcome once the dialog is closed, through the page's own live region. */
	announce: (text: string) => void;
	fetchImpl?: typeof fetch;
}

/** The questions one kind of game asks. */
interface GameQuestions {
	gameType: string;
	/** The game's name, over its questions where several games may stand together. */
	nameKey: string;
	/** The button and the dialog, during a match of that game. */
	titleKey: string;
	build: () => Questions;
}

interface Questions {
	element: HTMLElement;
	/** The answer in force, where the focus starts. */
	current: HTMLElement;
	read: () => Partial<AccessibilitySettings>;
}

const GAMES: readonly GameQuestions[] = [
	{ gameType: 'chess', nameKey: 'accessibility.chess', titleKey: 'accessibility.chessTitle', build: squareReadingQuestion },
];

/** The lobby's button, which leads to the settings of every game. */
export function initAccessibilityButton(mount: HTMLElement, options: AccessibilityButtonOptions): void {
	const button = createButton(mount);
	name(button, tSync('accessibility.title'));
	button.addEventListener('click', () => openDialog(button, null, options));
}

/** The button of a match. It stays hidden until the function returned is told of a game that has
 *  something to choose. */
export function initGameAccessibilityButton(
	mount: HTMLElement, options: AccessibilityButtonOptions,
): (gameType: string | undefined) => void {
	const button = createButton(mount);
	button.hidden = true;
	let game: GameQuestions | undefined;
	button.addEventListener('click', () => { if (game) openDialog(button, game, options); });
	return gameType => {
		game = GAMES.find(item => item.gameType === gameType);
		button.hidden = !game;
		if (game) name(button, tSync(game.titleKey));
	};
}

function createButton(mount: HTMLElement): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.id = 'accessibility-settings-btn';
	button.className = 'icon-btn';
	button.innerHTML = ICON;
	mount.appendChild(button);
	return button;
}

function name(button: HTMLElement, label: string): void {
	button.setAttribute('aria-label', label);
	button.title = label;
}

function squareReadingQuestion(): Questions {
	const element = document.createElement('fieldset');
	element.className = 'settings-choice';
	const legend = document.createElement('legend');
	legend.textContent = tSync('accessibility.squareReading');

	const chosen = accessibility.settings.squareReading;
	const option = (value: SquareReading, text: string): HTMLInputElement => {
		const label = document.createElement('label');
		label.className = 'settings-choice__option';
		const input = document.createElement('input');
		input.type = 'radio';
		input.name = 'square-reading';
		input.value = value;
		input.checked = value === chosen;
		label.append(input, text);
		element.append(label);
		return input;
	};

	element.append(legend);
	const content = option('Content', tSync('accessibility.squareReadingContent'));
	const hint = document.createElement('p');
	hint.id = 'square-reading-content-hint';
	hint.className = 'settings-choice__hint';
	hint.textContent = tSync('accessibility.squareReadingContentHint');
	content.setAttribute('aria-describedby', hint.id);
	element.append(hint);
	const square = option('Square', tSync('accessibility.squareReadingSquare'));
	return {
		element,
		current: square.checked ? square : content,
		read: () => ({ squareReading: square.checked ? 'Square' : 'Content' }),
	};
}

/** A game's questions under its name. The name is a heading to jump to, and names the group too, so
 *  it is heard on the way in: the focus starts on an answer, past the heading. */
function underItsName(game: GameQuestions, questions: Questions): HTMLElement {
	const section = document.createElement('div');
	section.setAttribute('role', 'group');
	const heading = document.createElement('h3');
	heading.id = `accessibility-${game.gameType}`;
	heading.className = 'settings-game';
	heading.textContent = tSync(game.nameKey);
	section.setAttribute('aria-labelledby', heading.id);
	section.append(heading, questions.element);
	return section;
}

/** Asks what one game has to ask, or every game when none is given. */
function openDialog(opener: HTMLElement, only: GameQuestions | null, options: AccessibilityButtonOptions): void {
	const asked = (only ? [only] : GAMES).map(game => ({ game, questions: game.build() }));
	const content = document.createElement('div');
	content.append(...asked.map(({ game, questions }) => only ? questions.element : underItsName(game, questions)));

	const save = async () => {
		dialogManager.close();
		const settings = asked.reduce<AccessibilitySettings>(
			(all, { questions }) => ({ ...all, ...questions.read() }), accessibility.settings);
		const outcome = await accessibility.save(options.fetchImpl ?? fetch, settings);
		options.announce(outcome === 'account' ? tSync('accessibility.savedAccount')
			: outcome === 'browser' ? tSync('accessibility.savedBrowser')
			: tSync('accessibility.saveFailed'));
	};
	content.addEventListener('keydown', event => {
		if (event.key !== 'Enter') return;
		event.preventDefault();
		void save();
	});

	dialogManager.show({
		title: tSync(only ? only.titleKey : 'accessibility.title'),
		contentElement: content,
		describeContent: false,
		plainButtons: true,
		initialFocus: asked[0].questions.current,
		returnFocusTo: opener,
		buttons: [
			{ label: tSync('common.cancel'), variant: 'secondary', action: () => dialogManager.close() },
			{ label: tSync('accessibility.save'), variant: 'primary', action: save },
		],
	});
}
