// forbidden.spec.ts — the accessible spoken-clue family end to end.
//
// Four real browser contexts form two host-arranged teams. The host explicitly chooses one
// shared Spanish word deck while interfaces remain personal, proving that private words and UI
// locale are independent. The scenario reaches the protected-card, active timer,
// correct, violation and pass states, with an explicit Axe flush before each transition.

import { test, expect, type Page } from '../helpers/test';
import { shake } from '../helpers/touch';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	appI18n,
	createGame,
	expectAnnouncement,
	expireRoundClock,
	joinGame,
	newPlayerPage,
	resetDice,
	startGame,
	switchTheme,
} from '../helpers/game';

const BOARD = 'forbidden-words';

async function assign(host: Page, teamIndex: number, playerName: string): Promise<void> {
	await host.locator('#table-team-panel .team-box').nth(teamIndex).locator('.team-box__add').click();
	await host.locator('[role="menu"] [role="menuitem"]').filter({ hasText: playerName }).click();
	await expect(host.locator('#table-team-panel .team-box').nth(teamIndex)).toContainText(playerName);
}

test.beforeEach(async () => {
	await resetDice();
});

test('an assigned host is not reported as a complete two-team roster', async ({ browser }) => {
	const host = await newPlayerPage(browser, 'es-ES');
	await createGame(host, 'Ana', BOARD, { maxPlayers: 4, teamCount: 2 });

	await expect(host.locator('#table-team-panel .team-box')).toHaveCount(2);
	await assign(host, 0, 'Ana');
	await expect(host.locator('#table-team-panel .team-box').nth(0).locator('legend')).toHaveText(/1\/2/);
	await expect(host.locator('#table-team-panel .team-box').nth(1).locator('legend')).toHaveText(/0\/2/);
	// Nobody else has joined, so no Add button can act yet; use the assigned row as the safe fallback.
	await expect(host.locator('#table-team-panel .team-member').filter({ hasText: 'Ana' })).toBeFocused();

	const expected = (appI18n('es').lobby.teamRosterWaitingMany as string)
		.replace('{{assigned}}', '1')
		.replace('{{capacity}}', '4')
		.replace('{{missing}}', '3');
	await expect(host.locator('#table-team-panel .team-pool')).toHaveText(expected);
	await expect(host.locator('#table-team-panel .team-pool')).not.toContainText('completos');
	await flushAxeAudit(host);
});

test('shared Spanish cards, per-player UI and authoritative role actions', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'en-US');
	const berto = await newPlayerPage(browser, 'es-ES');
	const carla = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: { width: 390, height: 844 } });
	const david = await newPlayerPage(browser, 'es-ES');

	const code = await createGame(ana, 'Ana', BOARD, {
		maxPlayers: 4,
		teamCount: 2,
		contentLanguage: 'es',
	});
	await expect(ana.locator('#table-content-language-group')).toBeVisible();
	await expect(ana.locator('#table-content-language')).toHaveValue('es');
	await ana.reload();
	await expect(ana.locator('#table-view')).toBeVisible();
	await expect(ana.locator('#table-content-language')).toHaveValue('es');
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await joinGame(david, code, 'David');
	for (const page of [berto, carla, david]) {
		await expect(page.locator('#table-content-language-current')).toHaveText(
			appI18n('es').lobby.contentLanguageCurrent.replace('{{language}}', appI18n('es').language.spanish),
		);
	}

	// The host can still change the shared deck while everyone is in the waiting room. Every
	// listener sees and hears the authoritative update; the final Spanish choice survives start.
	await berto.evaluate(() => { ((window as any).__announcements as string[]).length = 0; });
	await ana.locator('#table-content-language').selectOption('en');
	await expect(berto.locator('#table-content-language-current')).toContainText('Inglés');
	await expectAnnouncement(berto, /idioma del contenido ahora es Inglés/);
	await ana.locator('#table-content-language').selectOption('es');
	await expect(berto.locator('#table-content-language-current')).toContainText('Español');

	await expect(ana.locator('#table-team-panel .team-box')).toHaveCount(2);
	await assign(ana, 0, 'Ana');
	await expect(ana.locator('#table-team-panel .team-box').nth(0).locator('.team-box__add')).toBeFocused();
	await assign(ana, 0, 'Berto');
	// Team zero is now full, so the vanished opener hands focus to the next usable Add button.
	await expect(ana.locator('#table-team-panel .team-box').nth(1).locator('.team-box__add')).toBeFocused();

	// Each team's players form one AccessibleList-style keyboard surface: arrows walk rows,
	// Right enters the action toolbar, Left returns, and Shift+F10 mirrors actions in a menu.
	const firstTeamRows = ana.locator('#table-team-panel .team-box').nth(0).locator('.team-member');
	await firstTeamRows.first().focus();
	await ana.keyboard.press('ArrowDown');
	await expect(firstTeamRows.nth(1)).toBeFocused();
	await ana.keyboard.press('ArrowRight');
	await expect(firstTeamRows.nth(1).locator('.team-member__actions button')).toBeFocused();
	await ana.keyboard.press('ArrowLeft');
	await expect(firstTeamRows.nth(1)).toBeFocused();
	await ana.keyboard.press('Shift+F10');
	const teamMenu = ana.locator('.team-context-menu');
	await expect(teamMenu).toBeVisible();
	await expect(teamMenu.locator('[role="menuitem"]')).toHaveText('Remove Berto from their team');
	expect(await teamMenu.evaluate(menu => menu.closest('main') !== null)).toBe(true);
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');
	await expect(firstTeamRows.nth(1)).toBeFocused();

	await assign(ana, 1, 'Carla');
	await expect(ana.locator('#table-team-panel .team-box').nth(1).locator('.team-box__add')).toBeFocused();
	await assign(ana, 1, 'David');
	await expect(ana.locator('#table-team-panel .team-box').nth(1)
		.locator('.team-member[data-player-id]').filter({ hasText: 'David' })).toBeFocused();
	await expect(ana.locator('#table-team-panel .team-pool'))
		.toHaveText(appI18n('en').lobby.teamPoolEmpty as string);
	await startGame(ana, [ana, berto, carla, david]);

	await expect(ana.locator('#game-surface-intro')).toContainText('role and actions');
	await expect(berto.locator('#game-surface-intro')).toContainText('función y tus acciones');
	await expect(carla.locator('#game-surface-intro')).toHaveText(appI18n('es').game.surface_intro.activity_touch);
	await expect(ana.locator('.forbidden-title')).toHaveText('Forbidden Words');
	await expect(berto.locator('.forbidden-title')).toHaveText('Palabras prohibidas');

	const anaCard = ana.locator('.forbidden-secret__text');
	const bertoCard = berto.locator('.forbidden-secret__text');
	const carlaCard = carla.locator('.forbidden-secret__text');
	const davidCard = david.locator('.forbidden-secret__text');

	// Ana gives clues and opposing Carla monitors: only those two projections contain the
	// private Spanish card. Berto (guesser) and David (supporter) receive no secret DOM value.
	await expect(anaCard).toBeVisible();
	await expect(carlaCard).toBeVisible();
	await expect(bertoCard).toBeHidden();
	await expect(davidCard).toBeHidden();
	await expect(anaCard).toHaveAttribute('aria-readonly', 'true');
	await expect(anaCard).not.toHaveAttribute('readonly', /.*/);
	await expect(anaCard).toHaveAttribute('rows', '7');
	// One word, the same for every role, and no paragraph read out on every single focus.
	await expect(anaCard).toHaveAccessibleName('Words');
	await expect(carlaCard).toHaveAccessibleName('Palabras');
	await expect(ana.locator('#forbidden-card-hint')).toHaveCount(0);
	await expect(anaCard).not.toHaveAttribute('aria-describedby', /.*/);
	// The turn has not started, so not even those two hold the words yet — the server keeps
	// them until the clock runs. The card is there, saying so in each player's own language.
	await expect(anaCard).toHaveValue('The word appears when the turn starts.');
	await expect(carlaCard).toHaveValue('La palabra aparece al empezar el turno.');
	await expect(bertoCard).toHaveValue('');
	await expect(davidCard).toHaveValue('');

	// "Who is playing" is its own section, and it is the same fact for everyone at the table.
	await expect(ana.locator('.forbidden-now h3')).toHaveText('Who is playing');
	await expect(berto.locator('.forbidden-now h3')).toHaveText('Quién juega');
	// Reported live: this line used to open with "Turn 1 of cycle 1", counting bookkeeping at a
	// player who had asked one thing — whose turn is it.
	await expect(ana.locator('.forbidden-now__line')).toHaveText('Your Red team is about to play.');
	await expect(david.locator('.forbidden-now__line')).toHaveText('El Equipo Rojo va a jugar.');
	// Three named sibling regions, no nesting and no skipped level.
	await expect(ana.locator('.forbidden-shell > section')).toHaveCount(3);
	await expect(ana.locator('.forbidden-shell h4')).toHaveCount(0);
	// Headings that ANNOUNCE as the same level must also LOOK like the same level: a new
	// section that misses the shared rule renders at the UA default, which no Axe rule sees.
	const headingSizes = await ana.evaluate(() =>
		[...document.querySelectorAll('.forbidden-shell > section > h3')]
			.map(h => getComputedStyle(h).fontSize));
	expect(new Set(headingSizes).size, `section headings differ in size: ${headingSizes}`).toBe(1);

	// The turn card says MY duty, and lists the three jobs the turn actually has.
	await expect(ana.locator('.forbidden-role-detail')).toHaveText(
		'You are the clue-giver: describe the target without saying it or using its forbidden words.');
	await expect(berto.locator('.forbidden-role-detail')).toHaveText(
		'Este turno adivinas la palabra objetivo, en voz alta.');
	await expect(carla.locator('.forbidden-role-detail')).toHaveText(
		'Eres el supervisor. Usa el botón «Objetivo o palabra prohibida» si Ana dice el objetivo o una palabra prohibida.');
	await expect(david.locator('.forbidden-role-detail')).toHaveText(
		'Este turno apoyas a tu equipo, sin ninguna acción propia.');
	// Three lines, one per job, and nobody is named for holding no job at all — David used to get
	// a line saying he was "supporting", which pushed the three that matter further down.
	await expect(ana.locator('.forbidden-role-list li')).toHaveText([
		'You give the clues.',
		'Berto guesses.',
		'Carla monitors.',
	]);
	await expect(david.locator('.forbidden-role-list li')).toHaveText([
		'Ana da las pistas.',
		'Berto adivina.',
		'Carla supervisa.',
	]);

	// T is short now: the team, then the three people the turn runs through. It used to read the
	// whole duty paragraph and every spectator's name, several times a turn.
	for (const [page, focus, announcement] of [
		[ana, anaCard, /^Your Red team is about to play\. You give the clues\. Berto guesses\. Carla monitors\.$/],
		[berto, berto.locator('.forbidden-shell'), /^Tu Equipo Rojo va a jugar\. Ana da las pistas\. Tú adivinas\. Carla supervisa\.$/],
		[carla, carlaCard, /^El Equipo Rojo va a jugar\. Ana da las pistas\. Berto adivina\. Tú supervisas\.$/],
		[david, david.locator('.forbidden-shell'), /^El Equipo Rojo va a jugar\. Ana da las pistas\. Berto adivina\. Carla supervisa\.$/],
	] as const) {
		await page.evaluate(() => { ((window as any).__announcements as string[]).length = 0; });
		await focus.focus();
		await page.keyboard.press('t');
		await expectAnnouncement(page, announcement);
		await expect(focus).toBeFocused();
	}
	await ana.evaluate(() => { ((window as any).__announcements as string[]).length = 0; });
	await anaCard.focus();
	await ana.keyboard.press('s');
	await expectAnnouncement(ana, /^Red team: 0 points; your role is clue-giver\.$/);
	await expect(anaCard).toBeFocused();

	const originalCard = await anaCard.inputValue();
	await anaCard.focus();
	await ana.keyboard.type('MUTATION');
	await expect(anaCard).toHaveValue(originalCard);

	// The untimed role assignment is a persistent state, so audit every projection before
	// the clue-giver starts. No one else has to confirm readiness.
	for (const page of [ana, berto, carla, david]) await flushAxeAudit(page);

	await expect(ana.locator('.forbidden-start')).toBeVisible();
	for (const page of [berto, carla, david]) {
		await expect(page.locator('.forbidden-controls button:not([hidden])')).toHaveCount(0);
	}
	await carlaCard.focus();
	await carla.keyboard.press('Enter');
	await expect(carlaCard).toBeFocused();
	await expect(ana.locator('.forbidden-start')).toBeVisible();
	await expect(carla.locator('.forbidden-timer')).toBeHidden();
	await anaCard.focus();
	await ana.keyboard.press('Enter');
	await expect(anaCard).toBeFocused();

	// Starting the clock is what delivers the card, to the clue-giver and the monitor alike,
	// in the one shared deck language. Nobody else's projection gains anything.
	await expect(anaCard).toHaveValue(
		'Target word: faro.\nForbidden words:\nluz,\ncosta,\ntorre,\nmar,\nbarco.');
	await expect(carlaCard).toHaveValue(
		'Palabra objetivo: faro.\nPalabras prohibidas:\nluz,\ncosta,\ntorre,\nmar,\nbarco.');
	await expect(bertoCard).toHaveValue('');
	await expect(davidCard).toHaveValue('');

	await expect(ana.locator('.forbidden-correct')).toBeVisible();
	await expect(ana.locator('.forbidden-pass')).toBeVisible();
	await expect(carla.locator('.forbidden-violation')).toBeVisible();
	await expect(carla.locator('.forbidden-violation')).toHaveAttribute('aria-keyshortcuts', 'V');
	await expect(berto.locator('.forbidden-controls button:not([hidden])')).toHaveCount(0);
	await expect(ana.locator('.forbidden-timer')).toBeVisible();
	await expect.poll(async () => ana.locator('.forbidden-timer__progress').evaluate(
		el => (el as HTMLProgressElement).value,
	), { timeout: 5_000 }).toBeLessThan(60);
	// Reported live: NVDA sonifies a progress bar, and this one moves every second and runs
	// BACKWARDS, so it beeped its way down the whole turn over the top of the conversation. The
	// clock is heard as the ticking loop and read on demand with R; the bar is for the sighted.
	await expect(ana.locator('.forbidden-timer')).toHaveAttribute('aria-hidden', 'true');
	await expect(ana.locator('.forbidden-timer__progress')).not.toHaveAttribute('aria-label', /.*/);
	await expectAnnouncement(berto, /Ana inicia el turno/);

	// R is a family-local, read-only timer query for every role. It works both from the
	// protected private card and from the role surface without moving focus or mutating state.
	for (const [page, focus, announcement] of [
		// The number FIRST: a listener who only wanted the seconds sits through no preamble.
		[ana, anaCard, /^\d+ seconds remaining\.$/],
		[berto, berto.locator('.forbidden-shell'), /^\d+ segundos restantes\.$/],
	] as const) {
		await page.evaluate(() => { ((window as any).__announcements as string[]).length = 0; });
		await focus.focus();
		await page.keyboard.press('r');
		await expectAnnouncement(page, announcement);
		await expect(focus).toBeFocused();
	}
	for (const page of [ana, berto, carla, david]) await flushAxeAudit(page);

	// V is role-authorized as well as family-local: the clue-giver cannot use it, and the
	// protected card remains unchanged rather than accepting the typed character.
	const beforeUnauthorizedViolation = await anaCard.inputValue();
	await anaCard.focus();
	await ana.keyboard.press('v');
	await expect(anaCard).toHaveValue(beforeUnauthorizedViolation);
	await expect(ana.locator('.forbidden-score').first()).toContainText('0');

	// Reported live: pressing "correct" left the clue-giver standing on a button while the next
	// word — the only thing they need — sat behind them. The words ARE the board here, so acting
	// comes straight back to them however the action was taken.
	await ana.locator('.forbidden-correct').focus();
	await ana.locator('.forbidden-correct').click();
	await expectAnnouncement(berto, /Berto acierta faro/);
	await expect(anaCard).not.toHaveValue(originalCard);
	await expect(anaCard).toBeFocused();
	await expect(ana.locator('.forbidden-score').first()).toContainText('1');
	await flushAxeAudit(ana);

	// …and Enter from the words does the same thing, so a clue-giver never leaves the card at all.
	const beforeEnterCorrect = await anaCard.inputValue();
	await ana.keyboard.press('Enter');
	await expect(anaCard).not.toHaveValue(beforeEnterCorrect);
	await expect(anaCard).toBeFocused();
	await expect(ana.locator('.forbidden-score').first()).toContainText('2');

	// Escape is how you leave anything else and land where you came from; here that is the words.
	await ana.locator('.forbidden-pass').focus();
	await ana.keyboard.press('Escape');
	await expect(anaCard).toBeFocused();

	// The monitor reports the word on their own screen. Until the new one arrives there, V is about
	// the word just banked, and the server rightly answers that the card has changed.
	const reported = (await anaCard.inputValue()).match(/^Target word: (.+)\.$/m)![1];
	await expect(carlaCard).toHaveValue(new RegExp(`^Palabra objetivo: ${reported}\\.`));
	await carlaCard.focus();
	await carla.keyboard.press('v');
	await expect(carlaCard).toBeFocused();
	await expectAnnouncement(david, /Carla señala.*objetivo o una palabra prohibida/);
	// Two banked words less one reported slip.
	await expect(ana.locator('.forbidden-score').first()).toContainText('1');
	await flushAxeAudit(carla);

	// P skips the word from the words themselves. Passing used to be the one clue-giver action
	// that needed a tab away from the card, with the clock running.
	const beforePass = await anaCard.inputValue();
	await anaCard.focus();
	await ana.keyboard.press('p');
	await expectAnnouncement(berto, /Ana pasa/);
	await expect(anaCard).not.toHaveValue(beforePass);
	await expect(anaCard).toBeFocused();
	await expect(ana.locator('.forbidden-score').first()).toContainText('1');

	// The button is the same action for a mouse or a switch, and the turn allows three passes.
	// Counting the lines rather than waiting for one more: `expectAnnouncement` scans the whole
	// log, so a second wait for "Ana pasa" would match the keyboard one and prove nothing.
	const beforeSecondPass = await anaCard.inputValue();
	await ana.locator('.forbidden-pass').click();
	await expect(anaCard).not.toHaveValue(beforeSecondPass);
	await expect(anaCard).toBeFocused();
	await expect.poll(async () => {
		const heard: string[] = await berto.evaluate(() => (window as any).__announcements ?? []);
		return heard.filter(line => /Ana pasa/.test(line)).length;
	}).toBe(2);

	// Reach a narrow, dark rendering of the live monitor state and verify it neither clips
	// horizontally nor loses its role control. Automatic teardown audits the final state too.
	await carla.setViewportSize({ width: 390, height: 844 });
	await switchTheme(carla);
	await expect(carla.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expect(carla.locator('.forbidden-violation')).toBeVisible();
	const overflow = await carla.evaluate(() => {
		const viewport = document.documentElement.clientWidth;
		return Array.from(document.querySelectorAll<HTMLElement>('body *'))
			.map(element => ({
				element: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${
					element.className && typeof element.className === 'string'
						? `.${element.className.trim().replace(/\s+/g, '.')}`
						: ''}`,
				left: Math.round(element.getBoundingClientRect().left),
				right: Math.round(element.getBoundingClientRect().right),
			}))
			.filter(entry => entry.right > viewport + 1)
			.slice(0, 20);
	});
	expect(overflow, `horizontal overflow at 390px: ${JSON.stringify(overflow)}`).toEqual([]);

	// The headline is two boxes in ONE grid cell's flow, never two items stacked in the same
	// cell: the subtitle used to be painted over the title, which no Axe rule can see.
	for (const page of [carla, berto]) {
		const headline = await page.evaluate(() => {
			const title = document.querySelector('.forbidden-title')!.getBoundingClientRect();
			const subtitle = document.querySelector('.forbidden-subtitle')!.getBoundingClientRect();
			return { titleBottom: title.bottom, titleHeight: title.height, subtitleTop: subtitle.top, subtitleHeight: subtitle.height };
		});
		expect(headline.titleHeight, 'the title is rendered').toBeGreaterThan(0);
		expect(headline.subtitleHeight, 'the subtitle is rendered').toBeGreaterThan(0);
		expect(headline.subtitleTop, `subtitle overlaps the title: ${JSON.stringify(headline)}`)
			.toBeGreaterThanOrEqual(headline.titleBottom - 1);
	}
	await flushAxeAudit(carla);
});

test('the host can deal the whole room into the teams in one move', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'es-ES');
	const berto = await newPlayerPage(browser, 'es-ES');
	const carla = await newPlayerPage(browser, 'es-ES');
	const david = await newPlayerPage(browser, 'es-ES');

	const code = await createGame(ana, 'Ana', BOARD, { maxPlayers: 4, teamCount: 2 });
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await joinGame(david, code, 'David');

	const shuffle = ana.locator('#table-team-panel .team-panel__shuffle');
	await expect(shuffle).toHaveText('Repartir los equipos al azar');
	// Guests watch the same picture without the controls.
	await expect(berto.locator('#table-team-panel .team-panel__shuffle')).toHaveCount(0);
	await flushAxeAudit(ana);

	await berto.evaluate(() => { ((window as any).__announcements as string[]).length = 0; });
	await shuffle.click();

	// Everybody is placed, the teams come out even, and the pool is empty.
	await expect(ana.locator('#table-team-panel .team-box').nth(0).locator('legend')).toHaveText(/2\/2/);
	await expect(ana.locator('#table-team-panel .team-box').nth(1).locator('legend')).toHaveText(/2\/2/);
	await expect(ana.locator('#table-team-panel .team-pool'))
		.toHaveText(appI18n('es').lobby.teamPoolEmpty as string);
	// The room HEARS the arrangement — the repaint alone says nothing to a screen reader.
	await expectAnnouncement(berto, /Equipos repartidos al azar\..*Equipo Rojo: .*Equipo azul: /);
	await flushAxeAudit(ana);

	// And the deal is a real arrangement the game can start from.
	await startGame(ana, [ana, berto, carla, david]);
	// A random deal may or may not put Ana on the team that opens, so only the team is asserted.
	await expect(ana.locator('.forbidden-now__line')).toContainText('Equipo Rojo va a jugar.');
});

test('a second match at the same table is dealt words the first one never used', async ({ browser }) => {
	// Reported from play: a group playing several matches in a row kept meeting the same words.
	// Every match reshuffled the whole deck as if it were the table's first, so with a short match
	// spending a handful of cards out of 556 a repeat was roughly even odds. The table now
	// remembers what it has been dealt and the next match starts with what is left.
	const pages = await Promise.all([
		newPlayerPage(browser, 'es-ES'),
		newPlayerPage(browser, 'es-ES'),
		newPlayerPage(browser, 'es-ES'),
		newPlayerPage(browser, 'es-ES'),
	]);
	const [ana, berto, carla, david] = pages;

	// One rotation, chosen here rather than inherited: what this test needs is the SHORTEST match
	// the rules allow, and the package's own figure is free to change — it went from 1 to 5 and
	// left this loop playing half a match. The lobby offers the rule, so the spec states it.
	const code = await createGame(ana, 'Ana', BOARD, {
		maxPlayers: 4, teamCount: 2, contentLanguage: 'es', houseRules: { forbiddenCycles: 1 },
	});
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await joinGame(david, code, 'David');
	await assign(ana, 0, 'Ana');
	await assign(ana, 0, 'Berto');
	await assign(ana, 1, 'Carla');
	await assign(ana, 1, 'David');

	const tableId = new URL(ana.url()).searchParams.get('gameId')!;
	expect(tableId, 'the table id is in the page URL').toBeTruthy();

	/**
	 * Whoever holds the clue-giver's start button right now — the role rotates between teams, so
	 * it is a different page every turn — or null once the match has ended instead.
	 */
	async function clueGiver(): Promise<Page | null> {
		const deadline = Date.now() + 15_000;
		while (Date.now() < deadline) {
			for (const page of pages) {
				if (await page.locator('.forbidden-start').isVisible()) return page;
				if (await page.locator('.end-screen').isVisible()) return null;
			}
			await ana.waitForTimeout(100);
		}
		const seen = [];
		for (const page of pages) {
			seen.push({
				duty: await page.locator('.forbidden-role-detail').textContent(),
				summary: await page.locator('.forbidden-turn-summary').textContent(),
				controls: await page.locator('.forbidden-controls button:not([hidden])').allTextContents(),
				end: await page.locator('.end-screen').count(),
			});
		}
		throw new Error(`no start button and no end screen anywhere: ${JSON.stringify(seen, null, 1)}`);
	}

	/** The target word on a page's private card, once the clock is running. */
	async function targetWord(page: Page): Promise<string> {
		const value = await page.locator('.forbidden-secret__text').inputValue();
		return /^Palabra objetivo: (.+)\.$/m.exec(value)?.[1]
			?? `unparsed:${value.slice(0, 40)}`;
	}

	/** Play a whole match by starting each turn and letting its clock run out. */
	async function playAMatch(): Promise<string[]> {
		const words: string[] = [];
		for (let turn = 0; turn < 8; turn++) {
			const giver = await clueGiver();
			if (!giver) break; // the match ended instead of offering another turn
			await giver.locator('.forbidden-start').click();
			await expect(giver.locator('.forbidden-correct')).toBeVisible();
			words.push(await targetWord(giver));
			// The opening team banks one word. Without a single point the rotation ends 0-0, and a
			// tie adds another COMPLETE rotation — a match that can never finish.
			if (turn === 0) {
				await giver.locator('.forbidden-correct').click();
				await expect(giver.locator('.forbidden-secret__text'))
					.not.toHaveValue(new RegExp(`objetivo: ${words[0]}\\.`));
				words.push(await targetWord(giver));
			}
			await expireRoundClock(tableId);
		}
		return words;
	}

	await startGame(ana, pages);
	const first = await playAMatch();
	expect(first.length, 'the first match dealt at least one word').toBeGreaterThan(0);
	await expect(ana.locator('.end-screen')).toBeVisible();

	// The final table of a TEAM game is teams: two rows for four players, each naming who was on
	// it and what it scored. Four loose names never said who played with whom, and the score —
	// the whole point of the match — lived only in the panels that vanish with the board.
	const standings = ana.locator('.end-screen__standings');
	await expect(standings.locator('thead th').nth(1)).toHaveText(appI18n('es').game.end_col_team as string);
	await expect(standings.locator('thead th').nth(2)).toHaveText(appI18n('es').game.end_measure_points as string);
	await expect(standings.locator('tbody tr')).toHaveCount(2);
	const winners = standings.locator('tbody tr').first();
	await expect(winners).toContainText('Ana');
	await expect(winners).toContainText('Berto');
	await expect(winners).toContainText(appI18n('es').game.end_your_team as string);
	await expect(winners.locator('td').last()).toHaveText('1'); // the one word they banked
	await flushAxeAudit(ana);

	// Back to the table, and away again: the same group, the same teams, the same deck.
	const backToTable = appI18n('es').game.end_back_to_table as string;
	for (const page of pages) {
		await page.getByRole('button', { name: backToTable }).click();
		await expect(page.locator('.end-screen')).toBeHidden();
	}
	await startGame(ana, pages);

	const second = await playAMatch();
	expect(second.length).toBeGreaterThan(0);
	expect(second.filter(word => first.includes(word)),
		`the second match repeated ${JSON.stringify(second.filter(w => first.includes(w)))} from ${JSON.stringify(first)}`,
	).toEqual([]);
});

// Asked for by a family of three. Two teams of two was the only seating the family knew, so
// three people could not play at all. "Everyone for themselves" seats them: the three roles of a
// turn rotate through the whole table, each turn's correct guess pays the clue-giver AND the
// guesser, and the match is won by a person, not a team.
test('three players play everyone for themselves, with no teams to arrange', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'en-US');
	const berto = await newPlayerPage(browser, 'es-ES');
	const carla = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: { width: 390, height: 844 } });
	const pages = [ana, berto, carla];

	// Three players and nothing else: the count alone seats the table for themselves.
	const code = await createGame(ana, 'Ana', BOARD, {
		houseRules: { forbiddenCycles: 2 },
		maxPlayers: 3,
		contentLanguage: 'es',
	});
	// No teams to arrange, so the host lands straight at the table, like any other board.
	await expect(ana.locator('#table-view')).toBeVisible();
	await expect(ana.locator('#table-team-panel')).toBeHidden();
	// The table's rules panel offers the next match's rules, and the one seating this table of
	// three can play is the one it has: the other stays focusable and says why.
	await ana.locator('#table-rules').evaluate(el => { (el as HTMLDetailsElement).open = true; });
	const tableSolo = ana.locator('#table-rules-fields [data-rule-id="forbiddenMode"][value="solo"]');
	const tableTeams = ana.locator('#table-rules-fields [data-rule-id="forbiddenMode"][value="teams"]');
	await expect(tableSolo).toBeChecked();
	await expect(tableTeams).toHaveAttribute('aria-disabled', 'true');
	await expect(tableTeams).toHaveAttribute('aria-describedby', 'seating-table-hint');
	await expect(ana.locator('#seating-table-hint')).toContainText('create another table');
	await tableTeams.dispatchEvent('click');
	await expect(tableSolo).toBeChecked();
	await flushAxeAudit(ana);
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await flushAxeAudit(ana);
	const tableId = new URL(ana.url()).searchParams.get('gameId')!;
	await startGame(ana, pages);

	// Every side is a person: the scoreboard, the headline and the turn's cast all say names.
	await expect(ana.locator('#forbidden-score-title')).toHaveText('Scores');
	await expect(berto.locator('#forbidden-score-title')).toHaveText('Puntuaciones');
	await expect(ana.locator('.forbidden-score')).toHaveText([
		'Ana: 0 points.', 'Berto: 0 points.', 'Carla: 0 points.',
	]);
	await expect(ana.locator('.forbidden-now__line')).toHaveText('You are about to play.');
	await expect(berto.locator('.forbidden-now__line')).toHaveText('Ana va a jugar.');
	await expect(ana.locator('.forbidden-role-list li')).toHaveText([
		'You give the clues.', 'Berto guesses.', 'Carla monitors.',
	]);
	await expect(carla.locator('.forbidden-role-detail')).toHaveText(
		'Eres el supervisor. Usa el botón «Objetivo o palabra prohibida» si Ana dice el objetivo o una palabra prohibida.');
	for (const page of pages) await flushAxeAudit(page);

	const anaCard = ana.locator('.forbidden-secret__text');
	const carlaCard = carla.locator('.forbidden-secret__text');
	await expect(anaCard).toBeVisible();
	await expect(carlaCard).toBeVisible();
	await expect(berto.locator('.forbidden-secret__text')).toBeHidden();

	// S and Shift+S speak about people too — "Red team" was never a thing at this table.
	await ana.evaluate(() => { ((window as any).__announcements as string[]).length = 0; });
	await anaCard.focus();
	await ana.keyboard.press('s');
	await expectAnnouncement(ana, /^You have 0 points; your role is clue-giver\.$/);
	await ana.keyboard.press('Shift+S');
	await expectAnnouncement(ana, /^Berto: 0 points\. Carla: 0 points\.$/);

	await ana.keyboard.press('Enter');
	await expectAnnouncement(berto, /Ana inicia su turno/);
	await expect(ana.locator('.forbidden-correct')).toBeVisible();
	await expect(carla.locator('.forbidden-violation')).toBeVisible();

	// A correct guess pays both the clue-giver and the guesser; the monitor stays where she was.
	await ana.keyboard.press('Enter');
	await expectAnnouncement(berto, /Berto acierta .*Ana y Berto suman 1 punto cada uno/);
	await expect(ana.locator('.forbidden-score')).toHaveText([
		'Ana: 1 points.', 'Berto: 1 points.', 'Carla: 0 points.',
	]);
	await ana.keyboard.press('Enter');
	await expect(ana.locator('.forbidden-score').first()).toHaveText('Ana: 2 points.');
	await flushAxeAudit(ana);

	// The words are marked with the language of the deck, whatever the interface speaks.
	await expect(anaCard).toHaveAttribute('lang', 'es');

	// A reported slip costs the clue-giver alone. On a phone, the button leads back to the card once
	// the new word is on it, and so does the menu.
	const slipped = await carlaCard.inputValue();
	await carlaCard.evaluate(card => card.addEventListener('focus', () => {
		card.dataset.readOnFocus = (card as HTMLTextAreaElement).value;
	}));
	await carla.locator('.forbidden-violation').tap();
	await expect(carlaCard).toBeFocused();
	await expect(carlaCard).not.toHaveValue(slipped);
	expect(await carlaCard.getAttribute('data-read-on-focus')).toBe(await carlaCard.inputValue());
	await carla.locator('#more-game-actions').tap();
	await flushAxeAudit(carla);
	await carla.getByRole('menuitem', { name: appI18n('es').game.help_cmd_forbidden_card }).tap();
	await expect(carlaCard).toBeFocused();
	await expectAnnouncement(berto, /Carla señala que Ana dijo .*Ana pierde 1 punto/);
	await expect(ana.locator('.forbidden-score')).toHaveText([
		'Ana: 1 points.', 'Berto: 2 points.', 'Carla: 0 points.',
	]);
	await flushAxeAudit(carla);

	// Time up: the three roles move one seat along — Berto gives, Carla guesses, Ana monitors.
	await expireRoundClock(tableId);
	await expectAnnouncement(berto, /Tiempo\. Ana ha acertado 2/);
	// Carla's card is gone with her job: she stands on a heading, not on a box without a name.
	await expect(carla.locator('#forbidden-turn-title')).toBeFocused();
	await expectAnnouncement(carla, /Siguiente turno: Berto da las pistas/);
	await expect(berto.locator('.forbidden-now__line')).toHaveText('Vas a jugar.');
	await expect(ana.locator('.forbidden-role-list li')).toHaveText([
		'Berto gives the clues.', 'Carla guesses.', 'You monitor.',
	]);
	await expect(ana.locator('.forbidden-role-detail')).toHaveText(
		'You are the monitor: press V if Berto says the target or any forbidden word.');
	await flushAxeAudit(ana);

	// Berto banks one word, then the last turn of the rotation runs out: Berto 3, Ana 1, Carla 1.
	const bertoCard = berto.locator('.forbidden-secret__text');
	await bertoCard.focus();
	await berto.keyboard.press('Enter');
	await expect(berto.locator('.forbidden-correct')).toBeVisible();
	await berto.keyboard.press('Enter');
	await expect(ana.locator('.forbidden-score')).toHaveText([
		'Ana: 1 points.', 'Berto: 3 points.', 'Carla: 1 points.',
	]);
	await expireRoundClock(tableId);
	await expect(carla.locator('.forbidden-start')).toBeVisible();
	// The shake is one setting for every game: off, it does nothing here either.
	await shake(carla);
	await expect(carla.locator('.forbidden-start')).toBeVisible();
	await carla.locator('#settings-button').tap();
	await carla.getByRole('menuitemcheckbox', { name: appI18n('es').game.actions.shake_default_action as string }).tap();
	// On, and with the focus on the words, it does what is mine to do.
	await carla.locator('.forbidden-secret__text').focus();
	await flushAxeAudit(carla);
	await shake(carla);
	await expect(carla.locator('.forbidden-correct')).toBeVisible();
	await expireRoundClock(tableId);

	// The second rotation turns the pairs round: Ana gives her clues to CARLA this time, with
	// Berto monitoring — the whole evening with the same partner was what a table of three
	// complained about. Everyone still gives, guesses and monitors once per rotation.
	await expect(ana.locator('.forbidden-now__line')).toHaveText('You are about to play.');
	await expect(ana.locator('.forbidden-role-list li')).toHaveText([
		'You give the clues.', 'Carla guesses.', 'Berto monitors.',
	]);
	await expect(berto.locator('.forbidden-role-detail')).toHaveText(
		'Eres el supervisor: pulsa V si Ana dice el objetivo o cualquiera de las palabras prohibidas.');
	await flushAxeAudit(ana);
	for (const giver of [ana, berto, carla]) {
		await expect(giver.locator('.forbidden-start')).toBeVisible();
		await giver.locator('.forbidden-start').click();
		await expect(giver.locator('.forbidden-correct')).toBeVisible();
		await expireRoundClock(tableId);
	}

	// Won by a person: the banner names Berto, nobody is told a team won, and the standings are a
	// real ranking with the two tied for second sharing their place.
	await expectAnnouncement(ana, /Berto wins with 3 points!/);
	await expect(ana.locator('.end-screen')).toBeVisible();
	await expect(ana.locator('.end-screen__banner')).toHaveText('🏆 Berto won the game!');
	await expect(berto.locator('.end-screen__banner')).toHaveText('🏆 ¡Has ganado! ¡Enhorabuena!');
	await expect(ana.locator('.end-screen__standings tbody td:first-child')).toHaveText(['1', '2', '2']);
	for (const page of pages) await flushAxeAudit(page);
});
