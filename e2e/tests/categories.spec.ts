// categories.spec.ts — the simultaneous written family end to end.
//
// Three real browser contexts play one full round: the host picks a shared Spanish category
// deck while the interfaces stay personal, everybody writes at once, and the rotating judge
// rules on the answers. The scenario reaches the preparing, writing, finished-writer, review
// and next-round states, with an explicit Axe flush before each transition — including the
// hidden-information check that a rival's answer never reaches another player's DOM.

import { test, expect, type Page } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	appI18n,
	createGame,
	expectAnnouncement,
	forgetAnnouncements,
	joinGame,
	newPlayerPage,
	resetDice,
	startGame,
} from '../helpers/game';
import { entry, expectTargets, hold, labels, moreActions, PHONE, reviewThemes } from '../helpers/touch';

const BOARD = 'letter-rush';

/** The scripted E2E randomness shuffles as the identity, so the deck arrives in file order. */
const LETTER = 'A';

const sheetInput = (page: Page, index: number) =>
	page.locator('.categories-sheet-input').nth(index);
const answerRows = (page: Page) => page.locator('.categories-answer');

async function writeSheet(page: Page, answers: string[]): Promise<void> {
	for (const [index, text] of answers.entries()) {
		await sheetInput(page, index).fill(text);
	}
	// Leaving the last field flushes the debounce, so the sheet is on the server before we act.
	await page.locator('.categories-finish').focus();
}

test.beforeEach(async () => {
	await resetDice();
});

test('a shared Spanish deck, per-player interfaces and one full judged round', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'en-US');
	const berto = await newPlayerPage(browser, 'es-ES');
	const carla = await newPlayerPage(browser, 'es-ES');

	const code = await createGame(ana, 'Ana', BOARD, { maxPlayers: 3, contentLanguage: 'es' });
	await expect(ana.locator('#table-content-language')).toHaveValue('es');
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await startGame(ana, [ana, berto, carla]);

	// The interface is each player's own; the categories are the table's, and Spanish for all.
	await expect(ana.locator('.categories-title')).toHaveText('Categories');
	await expect(berto.locator('.categories-title')).toHaveText('Categorías');
	await expect(berto.locator('.categories-sheet-label').first()).toHaveText('Un animal');
	await expect(carla.locator('.categories-sheet-label').first()).toHaveText('Un animal');

	// Ana judges the first round, so she has no sheet at all and the others do.
	await expect(ana.locator('.categories-sheet')).toBeHidden();
	await expect(ana.locator('.categories-start')).toBeVisible();
	await expect(berto.locator('.categories-sheet-input')).toHaveCount(12);
	await expect(berto.locator('.categories-start')).toBeHidden();
	await expect(ana.locator('.categories-duty')).toHaveText(/do not write this round/i);
	await expect(berto.locator('.categories-duty')).toContainText('Ana');

	// The letter is dealt WITH the clock, never before it. Reading the categories is what this
	// phase is for; knowing the letter here would hand every writer unlimited time to think of
	// answers, and the round's clock would stop measuring anything.
	await expect(berto.locator('.categories-die__letter')).toHaveText('?');
	await expect(berto.locator('#categories-sheet-title')).not.toContainText('empezando por');
	await berto.locator('.categories-shell').focus();
	await berto.keyboard.press('l');
	await expectAnnouncement(berto, /La letra se reparte/i);

	// Named sibling regions, no nesting and no skipped level; the headings that ANNOUNCE as one
	// level also LOOK like one level (a miss no Axe rule would ever see).
	await expect(ana.locator('.categories-shell > section:not([hidden])')).toHaveCount(2);
	await expect(ana.locator('.categories-shell h4')).toHaveCount(0);
	const headingSizes = await berto.evaluate(() =>
		[...document.querySelectorAll('.categories-shell > section:not([hidden]) > h3')]
			.map(h => getComputedStyle(h).fontSize));
	expect(new Set(headingSizes).size, `section headings differ in size: ${headingSizes}`).toBe(1);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);

	// ── The clock starts ──────────────────────────────────────────────────────
	await ana.locator('.categories-start').click();
	await expectAnnouncement(berto, new RegExp(`letra ${LETTER}`));
	await expect(berto.locator('.categories-sheet-title, #categories-sheet-title'))
		.toContainText(LETTER);
	await expect(ana.locator('.categories-timer')).toBeVisible();
	// The clock is decoration for everyone: it is hidden from assistive technology outright.
	await expect(ana.locator('.categories-timer')).toHaveAttribute('aria-hidden', 'true');
	await flushAxeAudit(ana);

	// ── Writing ───────────────────────────────────────────────────────────────
	// ONE named group holds the whole sheet, and it borrows the heading's words rather than
	// paraphrasing them — entering the sheet must not say the same fact twice.
	const sheetGroup = berto.locator('.categories-sheet-group');
	await expect(sheetGroup).toHaveAttribute('role', 'group');
	await expect(sheetGroup).toHaveAttribute('aria-labelledby', 'categories-sheet-title');
	await expect(berto.getByRole('group')).toHaveAccessibleName(new RegExp(`empezando por ${LETTER}`));
	await expect(berto.locator('.categories-sheet [role="group"]')).toHaveCount(1);

	// Enter walks the sheet and stops ON the finish button rather than pressing it.
	await sheetInput(berto, 0).focus();
	await berto.keyboard.type('avestruz');
	await berto.keyboard.press('Enter');
	await expect(sheetInput(berto, 1)).toBeFocused();
	// The letters this surface uses as commands are typed, not swallowed, inside a field.
	await berto.keyboard.type('Argentina');
	await expect(sheetInput(berto, 1)).toHaveValue('Argentina');

	await writeSheet(berto, ['avestruz', 'Argentina', 'Ávila', 'arroz', 'agua', 'azul']);
	await writeSheet(carla, ['araña', 'Argentina', 'Alicante', '', 'anís', 'cereza']);
	// Twelve categories are dealt; the six left blank exercise the "nothing to rule" path.

	// Hidden information: while the clock runs, an answer is in its writer's page and nowhere
	// else — not in a rival's DOM, and not in the judge's.
	await expect(sheetInput(berto, 0)).toHaveValue('avestruz');
	expect(await carla.locator('body').innerText()).not.toContain('avestruz');
	expect(await ana.locator('body').innerText()).not.toContain('avestruz');
	await flushAxeAudit(carla);

	// Finishing early is on offer, keeps its place once used, and says why it no longer acts.
	await berto.locator('.categories-finish').click();
	await expectAnnouncement(carla, /Berto/);
	const bertoFinish = berto.locator('.categories-finish');
	await expect(bertoFinish).toBeVisible();
	await expect(bertoFinish).toHaveAttribute('aria-disabled', 'true');
	await expect(bertoFinish).not.toHaveAttribute('disabled', /.*/);
	await expect(berto.locator('.categories-control-hint')).toBeVisible();
	await expect(ana.locator('.categories-progress')).toContainText('1');
	await flushAxeAudit(berto);

	// ── Review ────────────────────────────────────────────────────────────────
	await carla.locator('.categories-finish').click();
	await expect(ana.locator('.categories-review')).toBeVisible();
	await expect(berto.locator('.categories-sheet')).toBeHidden();
	await expect(ana.locator('.categories-review__category')).toContainText('Un animal');

	// Every answer is one focus stop that reads as a single sentence, and the judge's rows carry
	// the three verdicts. A writer reads the same rows with nothing to press.
	await expect(answerRows(ana)).toHaveCount(2);
	await expect(answerRows(berto)).toHaveCount(2);
	await expect(berto.locator('.categories-verdict')).toHaveCount(0);
	await expect(berto.locator('.categories-confirm')).toBeHidden();
	await expect(answerRows(ana).first()).toHaveAttribute('aria-label', /Berto wrote avestruz\./);
	// A hint is not a ruling: a writer is never told a verdict the judge has not made.
	await expect(answerRows(berto).first())
		.not.toHaveAttribute('aria-label', /marcada como/i);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);

	// Up/Down walk the answers; Right enters the verdicts and Left comes back out.
	await answerRows(ana).first().focus();
	await ana.keyboard.press('ArrowDown');
	await expect(answerRows(ana).nth(1)).toBeFocused();
	await ana.keyboard.press('ArrowRight');
	await expect(answerRows(ana).nth(1).locator('.categories-verdict').first()).toBeFocused();
	await ana.keyboard.press('ArrowLeft');
	await expect(answerRows(ana).nth(1)).toBeFocused();

	// The hints open the category pre-marked; the judge has the last word over any of them.
	await expect(answerRows(ana).first().locator('.categories-verdict[data-verdict="accepted"]'))
		.toHaveAttribute('aria-pressed', 'true');
	await answerRows(ana).nth(1).locator('.categories-verdict[data-verdict="rejected"]').click();
	await expect(answerRows(ana).nth(1).locator('.categories-verdict[data-verdict="rejected"]'))
		.toHaveAttribute('aria-pressed', 'true');
	await ana.locator('.categories-confirm').click();

	// The table hears the shape of the ruling; each writer hears their own answer's fate.
	await expectAnnouncement(berto, /avestruz/);
	await expectAnnouncement(carla, /araña/);
	await expect(ana.locator('.categories-review__category')).toContainText('Un país');

	// …and every player SEES what was just decided, which is the part a watcher would otherwise
	// miss entirely: the review moves straight on to the next category.
	for (const page of [ana, berto, carla]) {
		const strip = page.locator('.categories-last-ruling');
		await expect(strip).toBeVisible();
		await expect(strip).toHaveAttribute('aria-hidden', 'true');
		await expect(strip).toContainText('Un animal');
		await expect(strip).toContainText('avestruz');
		await expect(strip).toContainText('araña');
	}
	await flushAxeAudit(ana);

	// ── The rest of the round, and the rotation ───────────────────────────────
	for (let category = 2; category <= 12; category++) {
		// The same button survives between rulings. Wait for the server to advance the
		// category before clicking it again, rather than racing the previous confirmation.
		await expect(ana.locator('.categories-review__category')).toContainText(`Category ${category} of 12`);
		await ana.locator('.categories-confirm').click();
	}

	// Scoring is announced per writer, and the judge moves on to the next player.
	await expectAnnouncement(berto, /Ronda 1/);
	await expect(berto.locator('.categories-start')).toBeVisible();
	await expect(ana.locator('.categories-sheet-input')).toHaveCount(12);
	await expect(ana.locator('.categories-duty')).toContainText('Berto');
	await expect(berto.locator('.categories-review')).toBeHidden();
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
	await flushAxeAudit(carla);
});

test('the rules the host settled on are the ones the table plays', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'es-ES');
	const berto = await newPlayerPage(browser, 'es-ES');
	const carla = await newPlayerPage(browser, 'es-ES');

	// A short sheet, a short clock, and a match that ends on points rather than on rotations.
	const code = await createGame(ana, 'Ana', BOARD, {
		maxPlayers: 3,
		contentLanguage: 'es',
		houseRules: {
			categoriesPerRound: 3,
			categoriesRoundSeconds: 45,
			categoriesEndMode: 'score',
			categoriesTargetScore: 5,
		},
	});
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await startGame(ana, [ana, berto, carla]);

	// Three categories, not the package's twelve.
	await expect(berto.locator('.categories-sheet-input')).toHaveCount(3);

	// The clock the host chose is the authoritative one: R answers from it.
	await ana.locator('.categories-start').click();
	await expect(ana.locator('.categories-timer')).toBeVisible();
	await ana.locator('.categories-shell').focus();
	await ana.keyboard.press('r');
	await expectAnnouncement(ana, /4[0-5] segundos/);

	// The active-rules dialog reads back what this table agreed to, and only the ending in force.
	await ana.keyboard.press('Control+Shift+F1');
	const rules = ana.locator('.game-dialog.dialog-game-rules');
	await expect(rules).toBeVisible();
	const lines = rules.locator('.game-rules-list li');
	await expect(lines.filter({ hasText: '45' })).toHaveCount(1);
	await expect(lines.filter({ hasText: 'Gana quien llegue a 5 puntos' })).toHaveCount(1);
	// Only the ending in force: two numbers to choose between is a puzzle for the table.
	await expect(lines.filter({ hasText: 'Rotaciones' })).toHaveCount(0);
	await flushAxeAudit(ana);
	await ana.keyboard.press('Escape');

	// A match played to a score keeps dealing while nobody has reached it: the round after this
	// one exists, under the next judge.
	await berto.locator('.categories-finish').click();
	await carla.locator('.categories-finish').click();
	await expect(ana.locator('.categories-review')).toBeVisible();
	for (let category = 0; category < 3; category++) {
		await ana.locator('.categories-confirm').click();
	}
	await expect(berto.locator('.categories-start')).toBeVisible();
	await berto.locator('.categories-start').click();
	await expect(ana.locator('.categories-sheet-input')).toHaveCount(3);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
	await flushAxeAudit(carla);
});

test('the surface answers the reading keys without a screen reader having to hunt', async ({ browser }) => {
	const ana = await newPlayerPage(browser, 'en-US');
	const berto = await newPlayerPage(browser, 'en-US');
	const carla = await newPlayerPage(browser, 'en-US');

	const code = await createGame(ana, 'Ana', BOARD, { maxPlayers: 3, contentLanguage: 'en' });
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await startGame(ana, [ana, berto, carla]);

	// R before the round starts confirms the clock is idle rather than inventing a number.
	await ana.locator('.categories-shell').focus();
	await ana.keyboard.press('r');
	await expectAnnouncement(ana, new RegExp(appI18n('en').game.categories_timer_not_running as string));

	// L before the round starts says when the letter comes, rather than "the letter is" and then
	// nothing — there is no letter on the wire yet.
	await ana.keyboard.press('l');
	await expectAnnouncement(ana, new RegExp(appI18n('en').game.categories_letter_waiting as string));

	// S is my own standing; Shift+S surveys the others and leaves me out.
	await ana.keyboard.press('s');
	await expectAnnouncement(ana, /judge/i);
	await ana.keyboard.press('Shift+S');
	await expectAnnouncement(ana, /Berto/);

	// R reports the AUTHORITATIVE clock, so wait for the started round to arrive before asking:
	// pressed between the click and the state, it would correctly still say "not running".
	await ana.locator('.categories-start').click();
	await expect(ana.locator('.categories-timer')).toBeVisible();
	await ana.keyboard.press('r');
	await expectAnnouncement(ana, /seconds remaining/i);

	// L says the round's letter, and what you asked for is also shown — quietly, and hidden
	// from assistive technology, because the live region has already said it.
	await ana.keyboard.press('l');
	await expectAnnouncement(ana, new RegExp(`letter is ${LETTER}`, 'i'));
	const echo = ana.locator('.categories-echo');
	await expect(echo).toBeVisible();
	await expect(echo).toHaveAttribute('aria-hidden', 'true');
	await expect(echo).toContainText(LETTER);

	// Inside an answer box the bare letters type themselves. The command prefix arms exactly
	// one keystroke and it acts from right there, without ever reaching the field. This is the
	// only place it can be proven: a real focused text box in a real browser.
	const field = berto.locator('.categories-sheet-input').first();
	await field.focus();
	await berto.keyboard.type('l');
	await expect(field).toHaveValue('l');
	await berto.keyboard.press('Control+Shift+Space');
	await berto.keyboard.press('l');
	await expectAnnouncement(berto, new RegExp(`letter is ${LETTER}`, 'i'));
	await berto.keyboard.press('Control+Shift+Space');
	await berto.keyboard.press('r');
	await expectAnnouncement(berto, /seconds remaining/i);
	await expect(field).toHaveValue('l', 'neither the prefix nor the command typed anything');

	// One keystroke only: the letter after a spent prefix is a letter again.
	await berto.keyboard.press('r');
	await expect(field).toHaveValue('lr');

	// The shortcuts list says how to do that once, above the table, and the table itself keeps
	// to two columns — it describes what a key does, never what it does while typing.
	await berto.keyboard.press('Control+F1');
	const help = berto.locator('.help-shortcuts');
	await expect(help).toBeVisible();
	await expect(help.locator('thead th')).toHaveCount(2);
	await expect(berto.locator('.help-typing-hint')).toContainText('Ctrl + Shift + Space');
	await flushAxeAudit(berto);
	await berto.keyboard.press('Escape');
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
	await flushAxeAudit(carla);
});


test('a round on a phone: writing, finishing, ruling by touch and the next round', async ({ browser }, testInfo) => {
	const phone = { touch: true, viewport: PHONE };
	const ana = await newPlayerPage(browser, 'es-ES', phone);
	const berto = await newPlayerPage(browser, 'es-ES', phone);
	const carla = await newPlayerPage(browser, 'es-ES');
	const code = await createGame(ana, 'Ana', BOARD, { maxPlayers: 3, contentLanguage: 'es', houseRules: { categoriesPerRound: 3 } });
	await joinGame(berto, code, 'Berto');
	await joinGame(carla, code, 'Carla');
	await startGame(ana, [ana, berto, carla]);

	// The button used goes away: the focus stays on the round and the line comes after it.
	await ana.locator('.categories-start').tap();
	await expectAnnouncement(ana, new RegExp(`Pones el reloj en marcha.*letra ${LETTER}`));
	await expect(ana.locator('.categories-shell')).toBeFocused();

	// A question from the menu, and back to the box that was being written.
	await writeSheet(berto, ['avestruz', 'Argentina']);
	await sheetInput(berto, 1).focus();
	await moreActions(berto).tap();
	await entry(berto, labels.help_cmd_categories_home).tap();
	await expect(sheetInput(berto, 1)).toBeFocused();
	await expectTargets(berto.locator('.categories-sheet-input, .categories-finish'), 44);

	await berto.locator('.categories-finish').tap();
	await expect(sheetInput(berto, 0)).toHaveJSProperty('readOnly', true);
	await expect(sheetInput(berto, 0)).toHaveAccessibleDescription(labels.categories_already_finished);
	await reviewThemes(berto, testInfo, 'touch-categories-finished');
	await writeSheet(carla, ['araña', 'Argentina', 'Alicante']);
	await carla.locator('.categories-finish').click();

	// To a screen reader each answer is one button that says its verdict and opens the three.
	const answers = ana.locator('.categories-review-list').getByRole('button');
	await expect(answers).toHaveCount(2);
	await expect(answers.first()).toHaveAccessibleName(/Berto ha escrito avestruz\. Ahora mismo está marcada como Válida/);
	await expectTargets(ana.locator('.categories-answer__main, .categories-verdict, .categories-confirm'), 44);
	await reviewThemes(ana, testInfo, 'touch-categories-review');
	await answers.first().tap();
	const verdicts = ana.locator('.categories-answer-context-menu');
	await expect(verdicts).toBeVisible();
	await expectTargets(verdicts.locator('button'), 44);
	await flushAxeAudit(ana);
	await verdicts.getByRole('menuitemcheckbox', { name: labels.categories_verdict_rejected }).tap();
	await expectAnnouncement(ana, /Berto: No válida/);
	await expect(answers.first()).toBeFocused();
	await expect(answers.first()).toHaveAccessibleName(/marcada como No válida/);
	await hold(answers.first());
	await verdicts.getByRole('menuitem', { name: labels.actions.more }).tap();
	await expect(entry(ana, labels.help_cmd_categories_letter)).toBeVisible();
	await entry(ana, labels.actions.close_menu).tap();
	await expect(answers.first()).toBeFocused();
	await ana.locator('.categories-verdict[data-verdict="accepted"]').first().tap();
	await expect(answers.first()).toHaveAccessibleName(/marcada como Válida/);

	// Whoever reads the answers is not thrown to another player's when the judge goes on.
	await expect(berto.locator('.categories-review-list [role="button"]')).toHaveCount(0);
	await berto.locator('.categories-answer__main').nth(1).focus();
	await forgetAnnouncements(berto);
	await ana.locator('.categories-confirm').tap();
	await expectAnnouncement(berto, /Tu respuesta a Un animal, avestruz, es válida/);
	await expect(berto.locator('.categories-answer__main').nth(1)).toBeFocused();
	await expect(berto.locator('.categories-answer__main').nth(1)).toHaveText(/Carla ha escrito Argentina/);
	await flushAxeAudit(berto);

	// The blank answer of the last category is plain text for the judge.
	await ana.locator('.categories-confirm').tap();
	await expect(ana.locator('.categories-review__category')).toContainText('Categoría 3 de 3');
	await expect(answers).toHaveCount(1);
	await flushAxeAudit(ana);
	await ana.locator('.categories-confirm').tap();
	await expect(berto.locator('.categories-start')).toBeFocused();
	await expectAnnouncement(berto, /Ronda 1: sumas/);
	await expect(ana.locator('.categories-sheet-input').first()).toBeFocused();
	await expect(sheetInput(ana, 0)).toHaveJSProperty('readOnly', false);
	await flushAxeAudit(ana);
	await flushAxeAudit(berto);
	await flushAxeAudit(carla);
});
