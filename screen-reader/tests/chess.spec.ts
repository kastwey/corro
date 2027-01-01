// chess.spec.ts — what NVDA says while somebody plays chess.
//
// The gallery covers the board on its own: walking it, a piece in hand and the dialog a move is
// typed in. The match covers what needs the server, which is every sentence about a move: mine,
// then the bot's reply, in that order. Its bot answers from the script handed to /e2e/chess/moves.

import type { Page } from '@playwright/test';
import { test, expect } from '../helpers/nvdaTest';
import { openStory } from '../helpers/galleryStory';
import { heardDuring, heardOnBoard as heard, NVDA } from '../helpers/speech';
import { bringWindowToFront } from '../helpers/windowFocus';

/** The create form with chess chosen. */
async function openChessForm(page: Page) {
	await page.goto('/');
	// The home buttons render before the lobby has registered their event handlers.
	await expect(page.locator('#your-games-empty, #your-games-list li').first()).toBeVisible();
	await page.locator('#go-create-btn').click();
	await page.locator('#board-selector').click();
	await page.locator('#board-listbox [data-item-id="classic-chess"]').click();
	await expect(page.locator('#create-form')).not.toHaveAttribute('aria-busy', 'true');
	await page.locator('#host-name').fill('Ana');
}

/** A table with an empty chair, whose host plays White. */
async function openChessTable(page: Page) {
	await openChessForm(page);
	const white = page.locator('#side-list input[value="host"]');
	await white.dispatchEvent('click');
	await expect(white).toBeChecked();
	await page.locator('#create-button').click();
	await expect(page.locator('#table-code')).not.toBeEmpty();
}

/** Queue the bot's replies, dropping whatever an earlier attempt left behind. */
async function scriptBotMoves(page: Page, moves: string[]) {
	expect((await page.request.post('/e2e/reset')).ok()).toBe(true);
	expect((await page.request.post('/e2e/chess/moves', { data: { moves } })).ok()).toBe(true);
}

test('chess board: NVDA hears the squares, a piece in hand, its destinations and the typed move dialog', async ({ page, nvda }) => {
	await openStory(page, nvda, 'chess-board', '#board');
	expect(await heard(nvda)).toContain('chess board');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowUp');
	expect(await heard(nvda), 'the cursor starts on the king').toContain('empty, e2');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowLeft');
	expect(await heard(nvda)).toContain('white pawn, d2');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const pickedUp = await heard(nvda);
	expect(pickedUp).toContain('white pawn on d2 picked up');
	expect(pickedUp, 'its destinations come with it').toContain('2 destinations: d4 and d3');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('d');
	expect(await heard(nvda), 'D visits a destination').toContain('legal destination, empty, d4');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Escape');
	expect(await heard(nvda), 'Escape puts the piece back').toContain('white pawn back on d2');

	// From d4: a diagonal, the run to the next piece, and who attacks whom.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('i');
	expect(await heard(nvda), 'I goes up and to the right').toContain('black pawn, e5');

	await nvda.press('j');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+ArrowDown');
	expect(await heard(nvda), 'Shift runs to the next piece').toContain('1 empty square, then white pawn, d2');

	await nvda.press('ArrowRight');
	await nvda.press('i');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('x');
	expect(await heard(nvda)).toContain('white knight on f3, nobody attacks this piece, defended by queen d1 and pawn g2');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+X');
	expect(await heard(nvda)).toContain('attacking pawn e5, defending pawns d2 and h2');

	// The whole rank, any other by its number, and the file, all without leaving f3.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('r');
	expect(await heard(nvda)).toContain('rank 3: empty a3 to e3, white knight f3, empty g3 and h3');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('4');
	expect(await heard(nvda)).toContain('rank 4: empty a4 to d4, white pawn e4, empty f4 to h4');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+R');
	expect(await heard(nvda)).toContain('file f: empty f1, white pawn f2, white knight f3');

	// How far it gets, over to the piece it can capture, and back. Then the menu of the square.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('a');
	expect(await heard(nvda)).toContain('white knight on f3. it can capture pawn e5. it can go to g5, d4, h4, and g1');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('e');
	expect(await heard(nvda), 'E goes to the piece mentioned').toContain('black pawn, e5');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+E');
	expect(await heard(nvda), 'and Shift+E comes back').toContain('white knight, f3');

	// To a piece by its letter: the wait is said, and so is which of the two rooks it is.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('o');
	expect(await heard(nvda), 'O waits for a letter').toContain('which piece');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('r');
	expect(await heard(nvda), 'the letter goes to the rook').toContain('white rook, a1, 1 of 2');
	await nvda.press('o');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+Q');
	expect(await heard(nvda), 'with Shift, to a piece of the opponent').toContain('black queen, d8');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+E');
	expect(await heard(nvda), 'and back to where it began').toContain('white knight, f3');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+F10');
	await expect(page.getByRole('menuitem').first()).toBeFocused();
	// NVDA reads the item and not the name of the menu; e2e/ checks that the name says which square it is.
	// The X is the key that asks the same without the menu.
	expect(await heard(nvda)).toContain('who attacks it and who defends it, x, 1 of 5');
	await nvda.press('Escape');
	await expect(page.locator('#board')).toBeFocused();

	// The overview is a document: its title comes first, and the arrows read it line by line.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('v');
	await expect(page.locator('dialog[open] .chess-overview')).toBeVisible();
	expect(await heard(nvda)).toContain('board overview');
	await nvda.clearSpokenPhraseLog();
	for (let line = 0; line < 3; line++) await nvda.press('ArrowDown');
	const read = await heard(nvda);
	expect(read, 'the first area').toContain('kings');
	expect(read, 'the own king first').toContain('white king on e1, next to');
	await nvda.press('Escape');
	await expect(page.locator('#board')).toBeFocused();

	await nvda.clearSpokenPhraseLog();
	await nvda.press('g');
	await expect(page.locator('#chess-typed-move')).toBeFocused();
	const opened = await heard(nvda);
	expect(opened).toMatch(NVDA.dialog);
	expect(opened).toContain('type a move');
	expect(opened, 'the field is named').toContain('your move');
	expect(opened, 'and says how a move is written').toContain('such as e2e4');

	// Refusing and playing what was typed are heard in the match below: the gallery's log stays
	// behind an open dialog, while the game's announcer moves into it.
});

test('chess clock: NVDA hears the time of both sides when asked, and its own warning alone', async ({ page, nvda }) => {
	await openChessForm(page);
	await page.locator('#rules-details').evaluate(details => { (details as HTMLDetailsElement).open = true; });
	const chosen = page.locator('#package-rules [data-rule-id="chessClock"][value="5+3"]');
	await chosen.dispatchEvent('click');
	await expect(chosen).toBeChecked();
	const white = page.locator('#side-list input[value="host"]');
	await white.dispatchEvent('click');
	await expect(white).toBeChecked();
	await page.locator('#create-button').click();
	await expect(page.locator('#table-code')).not.toBeEmpty();
	await scriptBotMoves(page, ['e7e5']);
	await page.locator('#table-add-bot').click();
	await page.locator('#bot-name-input').fill('Berto');
	await page.locator('#bot-name-input').press('Enter');
	await expect(page.locator('#table-players')).toContainText('Berto');
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();
	await page.locator('#table-start-btn').focus();
	await nvda.press('Enter');
	await expect(page.locator('#board')).toBeFocused();

	await nvda.clearSpokenPhraseLog();
	await nvda.press('t');
	const waiting = await heard(nvda);
	expect(waiting).toContain('it is your turn. you have 5 minutes left. berto has 5 minutes left');
	expect(waiting, 'nobody is spending time yet').toContain('the clocks start once each player has made a move');

	await nvda.press('ArrowUp');
	await nvda.press('Enter');
	await nvda.press('d');
	await nvda.press('Enter');
	await expect(page.locator('#chess-square-e5')).toHaveAttribute('aria-label', 'Black pawn, e5.');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('t');
	const running = await heard(nvda);
	expect(running, 'my clock is already running').toMatch(/you have (5|4) minutes/);
	expect(running).not.toContain('the clocks start once');

	// Short of time: the warning comes by itself, and so does the end of the match.
	const gameId = new URL(page.url()).searchParams.get('gameId')!;
	const setMyClock = async (whiteMs: number) => {
		const set = await page.request.post(`/e2e/games/${gameId}/chess/clock`, { data: { whiteMs, blackMs: 200_000 } });
		expect(set.ok()).toBe(true);
	};
	const warned = await heardDuring(nvda, async () => {
		await setMyClock(29_000);
		await expect(page.locator('.chess-clock--white .chess-clock__time')).toHaveText(/^0:2\d$/);
	});
	expect(warned).toMatch(/you have 2\d seconds left/);
	expect(warned, 'the time of the other side is not in it').not.toContain('berto');

	// Nothing left at all: the flag falls on the next tick.
	const lost = await heardDuring(nvda, async () => {
		await setMyClock(1);
		await expect(page.locator('dialog[open] .end-screen')).toBeVisible({ timeout: 15_000 });
	});
	expect(lost, 'how it was lost').toContain('you run out of time');
});

test('chess lobby: NVDA hears the colour to choose, and the one that is left for whoever joins', async ({ page, nvda }) => {
	await openChessForm(page);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();

	// From the name, the next stop is the colour, on the option that comes chosen.
	await page.locator('#host-name').focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Tab');
	await expect(page.locator('#side-list input[value="random"]')).toBeFocused();
	const choice = await heard(nvda);
	expect(choice, 'the group is named').toContain('your colour');
	expect(choice).toContain('at random');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowUp');
	expect(await heard(nvda)).toContain('black');
	await expect(page.locator('#side-list input[value="guest"]')).toBeChecked();

	await page.locator('#create-button').click();
	await expect(page.locator('#table-code')).not.toBeEmpty();
	const code = (await page.locator('#table-code').textContent())!.trim();
	await page.goto('/');
	await expect(page.locator('#your-games-list li').first()).toBeVisible();
	await page.locator('#go-join-btn').click();
	await page.locator('#lobby-code-input').fill(code);
	await page.locator('#validate-code-button').click();
	await expect(page.locator('#join-side')).toBeVisible();
	await page.locator('#player-name-step2').fill('Berto');

	// Nothing to choose: the button that joins says the colour before it is pressed.
	await page.locator('#back-button').focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Tab');
	await expect(page.locator('#join-final-button')).toBeFocused();
	expect(await heard(nvda)).toContain('you will play white and move first');
});

test('accessibility settings: NVDA hears the question, both answers and that the choice was saved', async ({ page, nvda }) => {
	await page.goto('/');
	await expect(page.locator('#your-games-empty, #your-games-list li').first()).toBeVisible();
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();

	const opener = page.locator('#settings-button');
	await opener.focus();
	await nvda.press('Enter');
	await expect(page.locator('.popup-menu__item').first()).toBeFocused();
	await nvda.press('ArrowDown');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	expect(await heard(nvda), 'after the sounds and the theme').toContain('accessibility settings');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const answers = page.locator('dialog[open] input[name="square-reading"]');
	await expect(answers.first()).toBeFocused();
	const opened = await heard(nvda);
	expect(opened).toMatch(NVDA.dialog);
	expect(opened).toContain('accessibility settings');
	expect(opened, 'whose question it is').toMatch(/chess\W+group/);
	expect(opened, 'the question').toContain('read first');
	expect(opened, 'the answer in force').toContain('what is on the square');
	expect(opened, 'and what it adds').toContain('whether it can go there');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	expect(await heard(nvda)).toContain('the name of the square');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(opener).toBeFocused();
	expect(await heard(nvda), 'the outcome is not lost to the closing dialog').toContain('settings saved in this browser');

	// The board is read that way from its first word.
	await openChessTable(page);
	await page.locator('#table-add-bot').click();
	await page.locator('#bot-name-input').fill('Berto');
	await page.locator('#bot-name-input').press('Enter');
	await expect(page.locator('#table-players')).toContainText('Berto');
	await page.locator('#table-start-btn').focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('#board')).toBeFocused();
	expect(await heard(nvda)).toContain('e1, white king');

	// The bar at the top, straight from the board: the help and the settings, each in its menu.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Control+Shift+F6');
	await expect(page.locator('#chat-toggle')).toBeFocused();
	const inBar = await heard(nvda);
	expect(inBar).toContain('chat, help and settings');
	expect(inBar).toContain('open text chat');
	// From the end, since the voice chat may stand between the chat and the help.
	const settings = page.locator('#settings-button');
	await nvda.press('End');
	await expect(settings).toBeFocused();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowLeft');
	await expect(page.locator('#help-button')).toBeFocused();
	expect(await heard(nvda)).toContain('help');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('.popup-menu__item').first()).toBeFocused();
	const helpMenu = await heard(nvda);
	expect(helpMenu).toContain('game guide');
	expect(helpMenu, 'and its key').toContain('f1');
	await nvda.press('Escape');
	await expect(page.locator('#help-button')).toBeFocused();

	await nvda.press('ArrowRight');
	await expect(settings).toBeFocused();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('.popup-menu__item').first()).toBeFocused();
	const soundItem = await heard(nvda);
	expect(soundItem).toContain('sound effects');
	expect(soundItem, 'and that they are on').toMatch(NVDA.checked);
	await nvda.press('ArrowDown');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	expect(await heard(nvda)).toContain('chess accessibility settings');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(answers.last()).toBeFocused();
	const inMatch = await heard(nvda);
	expect(inMatch).toContain('chess accessibility settings');
	expect(inMatch).toContain('the name of the square');
	// Not Escape: NVDA keeps the first one to go back to browsing, as in any form.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(settings).toBeFocused();
	expect(await heard(nvda)).toContain('settings saved in this browser');

	// Keyboard help, asked for from a button, where NVDA would keep the letters for browsing.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Alt+F1');
	await expect(page.locator('#keyboard-help')).toBeFocused();
	expect(await heard(nvda)).toContain('keyboard help on');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('h');
	expect(await heard(nvda), 'explained, not jumped to a heading').toContain('h: open the list of moves');
	await expect(page.locator('dialog[open]')).toHaveCount(0);
	await nvda.clearSpokenPhraseLog();
	await nvda.press('o');
	expect(await heard(nvda)).toContain('go to a piece');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('r');
	expect(await heard(nvda)).toContain('after o: find your rook');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Escape');
	await expect(settings).toBeFocused();
	expect(await heard(nvda)).toContain('keyboard help off');
});

test('chess match: NVDA hears the bot strength, my move, the reply after it and the status', async ({ page, nvda }) => {
	await openChessTable(page);
	await scriptBotMoves(page, ['e7e5', 'b8c6']);
	await page.bringToFront();
	await bringWindowToFront(await page.title());
	await nvda.navigateToWebContent();

	await page.locator('#table-add-bot').focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('#bot-name-input')).toBeFocused();
	const seating = await heard(nvda);
	expect(seating).toMatch(NVDA.dialog);
	expect(seating).toContain('set its strength');

	await nvda.type('Berto');
	await nvda.press('Tab'); // the random name button
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Tab');
	await expect(page.locator('#bot-strength-input')).toBeFocused();
	const strength = await heard(nvda);
	expect(strength).toContain('strength, in elo points');
	expect(strength, 'the current value').toContain('1200');
	expect(strength, 'the hint gives the limits').toContain('from 400 to 3190');
	expect(strength, 'and says the low ones are approximate').toContain('approximate');

	await nvda.press('Enter');
	await expect(page.locator('#table-players')).toContainText('Berto');

	await page.locator('#table-start-btn').focus();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	const board = page.locator('#board');
	await expect(board).toBeFocused();
	const started = await heard(nvda);
	expect(started, 'the colour is the first thing the board says').toContain('you play white');
	expect(started).toContain('white king, e1');

	await nvda.press('ArrowUp');
	await nvda.press('Enter');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('d');
	expect(await heard(nvda)).toContain('legal destination, empty, e4');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(page.locator('#chess-square-e5')).toHaveAttribute('aria-label', 'Black pawn, e5.');
	const exchange = await heard(nvda);
	const mine = exchange.indexOf('you move the pawn from e2 to e4');
	const reply = exchange.indexOf('berto moves the pawn from e7 to e5');
	expect(mine, `my move is spoken: ${exchange}`).toBeGreaterThanOrEqual(0);
	expect(reply, `the reply is spoken after it: ${exchange}`).toBeGreaterThan(mine);
	expect(exchange.slice(reply), 'and hands me the turn').toContain("it's your turn");

	await nvda.clearSpokenPhraseLog();
	await nvda.press('s');
	const status = await heard(nvda);
	expect(status).toContain('you play white, level on material');
	expect(status).toContain('it is your turn');

	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+S');
	const rival = await heard(nvda);
	expect(rival).toContain('berto plays black');
	expect(rival).toContain('approximate elo 1200');

	// A typed move: the dialog closes over the board, and neither sentence may be lost to it.
	await nvda.press('g');
	const typedMove = page.locator('#chess-typed-move');
	await expect(typedMove).toBeFocused();
	await nvda.type('zz');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(typedMove).toBeFocused();
	expect(await heard(nvda), 'a refusal is spoken and the dialog stays').toContain('does not read as a move');

	// The refused text is selected, so typing replaces it.
	await nvda.type('Nf3');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(board).toBeFocused();
	await expect(page.locator('#chess-square-c6')).toHaveAttribute('aria-label', 'Black knight, c6.');
	const typed = await heard(nvda);
	const typedMine = typed.indexOf('you move the knight from g1 to f3');
	expect(typedMine, `the typed move is spoken: ${typed}`).toBeGreaterThanOrEqual(0);
	expect(typed.indexOf('berto moves the knight from b8 to c6'), `the reply is spoken after it: ${typed}`)
		.toBeGreaterThan(typedMine);

	// What that reply opened, and the pieces it names in a menu.
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Shift+L');
	expect(await heard(nvda)).toContain('black rook on a8 now gets as far as b8, because there is a black bishop on c8');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('e');
	await expect(page.getByRole('menuitem', { name: 'Black rook, a8' })).toBeFocused();
	expect(await heard(nvda)).toContain('black rook, a8');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(board).toBeFocused();
	expect(await heard(nvda)).toContain('black rook, a8');

	// The last move again, from the menu, for whoever does not use its key.
	const more = page.locator('#more-game-actions');
	await more.focus();
	await nvda.press('Enter');
	await expect(page.getByRole('menuitem').first()).toBeFocused();
	await nvda.clearSpokenPhraseLog();
	await nvda.press('ArrowDown');
	expect(await heard(nvda)).toContain('hear the last move again');
	await nvda.clearSpokenPhraseLog();
	await nvda.press('Enter');
	await expect(more).toBeFocused();
	expect(await heard(nvda)).toContain('berto moves the knight from b8 to c6');
});
