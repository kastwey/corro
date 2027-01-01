import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import { dialogManager } from '../src/dialogManager.js';
import { AssemblyBoard, type AssemblyBoardDeps } from '../src/assemblyBoard.js';
import type { AssemblyCardDef, AssemblySeatState, GameState } from '../src/models.js';

before(() => setupDom());

const DECK: AssemblyCardDef[] = [
	{ id: 'piece-a', type: 'piece', color: 'a', count: 4, nameKey: 'cards.piece_a', svg: 'M4 4h56v56z' },
	{ id: 'piece-b', type: 'piece', color: 'b', count: 4, nameKey: 'cards.piece_b' },
	{ id: 'piece-c', type: 'piece', color: 'c', count: 4, nameKey: 'cards.piece_c' },
	{ id: 'piece-d', type: 'piece', color: 'd', count: 4, nameKey: 'cards.piece_d' },
	{ id: 'attack-a', type: 'attack', color: 'a', count: 4, nameKey: 'cards.attack_a' },
];
const instance = (cardId: string, n = 0) => ({ instanceId: `${cardId}#${n}`, cardId });
const t = (key: string, vars?: Record<string, unknown>) =>
	vars && Object.keys(vars).length ? `${key}(${Object.values(vars).join('|')})` : key;

let boardElement: HTMLElement;
let state: GameState;
let view: AssemblyBoard;
let announced: string[];
let discarded: string[][];

function key(target: EventTarget, keyName: string, opts: Record<string, unknown> = {}): void {
	target.dispatchEvent(new KeyboardEvent('keydown', {
		key: keyName, bubbles: true, cancelable: true, ...opts,
	}));
}

function seat(id: string, hand: string[], withPiece = false): AssemblySeatState {
	return {
		playerId: id,
		hand: hand.map(instance),
		handCount: hand.length,
		slots: withPiece ? [{
			color: 'a', piece: instance('piece-a', 9),
			afflictions: [instance('attack-a', 8)], shields: [],
		}] : [],
	};
}

beforeEach(() => {
	try { localStorage.removeItem('corro.handPreferences'); } catch { /* jsdom may ship no storage */ }
	document.body.innerHTML = '<div id="board"></div>';
	// The dialog singleton keeps elements that the reset above detached.
	(dialogManager as any).dialog = null;
	boardElement = document.getElementById('board')!;
	announced = [];
	discarded = [];
	state = {
		gameType: 'assembly',
		assembly: {
			seats: [seat('me', ['piece-a', 'attack-a']), seat('rival', [], true)],
			drawPile: [], drawCount: 30, discardPile: [], discardCount: 4,
		},
		assemblyDeck: DECK,
		assemblyRules: { handSize: 3, slotsToWin: 4, maxDiscard: 3 },
		players: [
			{ id: 'me', name: 'Ana', color: '#ed4747' },
			{ id: 'rival', name: 'Berto', color: '#268be8' },
		],
		bank: { money: 0 }, currentTurn: 'me', ownership: [], squares: [],
	} as unknown as GameState;
	const deps: AssemblyBoardDeps = {
		getGameState: () => state,
		getMyPlayerId: () => 'me',
		announce: text => announced.push(text),
		tSync: t,
		motionDisabled: () => true,
		commands: { play: () => {}, discard: ids => { discarded.push(ids); } },
	};
	view = new AssemblyBoard(boardElement, deps);
	view.update(state);
});

test('assembly uses package art when present and neutral art otherwise without changing labels', () => {
	const rows = Array.from(boardElement.querySelectorAll<HTMLElement>('.hand-card'));
	assert.equal(rows.length, 2);
	const packageRow = rows.find(row => row.getAttribute('aria-label')?.startsWith('cards.piece_a'))!;
	const neutralRow = rows.find(row => row.getAttribute('aria-label')?.startsWith('cards.attack_a'))!;
	assert.ok(packageRow.querySelector('[data-card-art="package"]'));
	assert.ok(neutralRow.querySelector('[data-card-art="neutral"]'));
	assert.equal(packageRow.querySelector('.hand-card__art')?.getAttribute('aria-hidden'), 'true');
});

test('assembly keeps both hidden piles on the visual table, never at the end of the hand', () => {
	const visual = boardElement.querySelector('.assembly-visual')!;
	assert.equal(visual.getAttribute('aria-hidden'), 'true');
	assert.ok(visual.querySelector('.assembly-module [data-card-art="package"]'));
	assert.ok(visual.querySelector('.assembly-module__attachments [data-card-art="neutral"]'));
	assert.equal(boardElement.querySelector('.hand-card--info'), null);
	assert.equal(boardElement.querySelectorAll('.hand-card').length, 2);
	assert.equal(visual.querySelector('[data-pile="deck"] .gcard__back-label')?.textContent, '30');
	assert.equal(visual.querySelector('[data-pile="discard"] .gcard__back-label')?.textContent, '4');
	assert.equal(visual.querySelector('[data-pile="deck"] .card-table-pile__label')?.textContent,
		'game.assembly_pile_deck');
	assert.equal(visual.querySelector('[data-pile="discard"] .card-table-pile__label')?.textContent,
		'game.assembly_pile_discard');
});

test('D reads both pile counts and is listed in the localized shortcuts help', () => {
	const card = boardElement.querySelector<HTMLElement>('.hand-card')!;
	card.focus();
	key(card, 'd');
	assert.deepEqual(announced, ['game.assembly_status_piles(30|4)']);
	assert.equal(document.activeElement, card);
	assert.deepEqual(view.helpShortcuts().at(-1), {
		keys: 'd', descKey: 'game.help_cmd_assembly_piles',
	});

	announced = [];
	key(card, 'd', { ctrlKey: true });
	assert.deepEqual(announced, [], 'Ctrl+D remains available to the global dialog shortcut');
});

test('a victim whose only reachable piece is known reads with that piece and its state', () => {
	// Two rivals, one piece each of the attack's colour: a clean one and a damaged one. The
	// slot step would auto-select, so the victim list must carry what the play will hit.
	state.assembly!.seats = [
		seat('me', ['attack-a']),
		{ ...seat('berto', [], true), slots: [{ color: 'a', piece: instance('piece-a', 1), afflictions: [], shields: [] }] },
		seat('carla', [], true),
	];
	state.players = [
		{ id: 'me', name: 'Ana', color: '#ed4747' },
		{ id: 'berto', name: 'Berto', color: '#268be8' },
		{ id: 'carla', name: 'Carla', color: '#2e9e4f' },
	] as GameState['players'];
	view.update(state);
	const card = boardElement.querySelector<HTMLElement>('.hand-card')!;
	card.focus();
	key(card, 'Enter');
	const items = Array.from(document.querySelectorAll('.popup-menu [role="menuitem"]')).map(item => item.textContent?.trim());
	assert.deepEqual(items, [
		'game.assembly_pick_victim_slot(Berto|cards.piece_a (game.assembly_state_ok))',
		'game.assembly_pick_victim_slot(Carla|cards.piece_a (game.assembly_state_afflicted))',
	]);
});

test('a discard out of turn gives the reason instead of asking, and works on my turn', () => {
	const card = boardElement.querySelector<HTMLElement>('.hand-card')!;
	const question = () => document.querySelector<HTMLElement>('.game-dialog.dialog-confirm');
	state.currentTurn = 'rival';
	view.update(state);
	card.focus();
	key(card, 'Delete');
	assert.equal(question(), null);
	assert.deepEqual(announced, ['game.assembly_not_your_turn']);

	state.currentTurn = 'me';
	view.update(state);
	key(card, 'Delete');
	question()!.querySelector<HTMLElement>('.btn-primary')!.click();
	assert.deepEqual(discarded, [['piece-a#0']]);
});

test('the hand is ordered by piece, by type or as it came, never by a value no card has', () => {
	state.assembly!.seats[0] = seat('me', ['piece-b', 'attack-a', 'piece-a']);
	view.update(state);
	const tool = (id: string) => boardElement.querySelector<HTMLElement>(`.hand-panel__list-actions [data-focus-id="${id}"]`);
	const cards = () => Array.from(boardElement.querySelectorAll<HTMLElement>('.hand-card')).map(row => row.dataset.focusId);
	assert.deepEqual(Array.from(boardElement.querySelectorAll<HTMLElement>('.hand-panel__list-actions [data-focus-id^="sort-"]'))
		.map(button => button.dataset.focusId), ['sort-piece', 'sort-type', 'sort-hand']);
	assert.deepEqual(cards(), ['piece-b#0', 'attack-a#1', 'piece-a#2']);
	tool('sort-piece')!.click();
	assert.deepEqual(cards(), ['attack-a#1', 'piece-a#2', 'piece-b#0']);
	assert.equal(announced.at(-1), 'game.assembly_sorted_piece');
	tool('sort-type')!.click();
	assert.deepEqual(cards(), ['attack-a#1', 'piece-b#0', 'piece-a#2']);
});

const discardQuestion = () => document.querySelector<HTMLElement>('.game-dialog.dialog-confirm')!;
const discardBoxes = () => Array.from(discardQuestion().querySelectorAll<HTMLInputElement>('.hand-discard-more input'));

test('the discard question offers the rest of the hand, and sends the marked cards together', () => {
	state.assembly!.seats[0] = seat('me', ['piece-b', 'attack-a', 'piece-a']);
	view.update(state);
	const card = boardElement.querySelector<HTMLElement>('[data-focus-id="piece-b#0"]')!;
	card.focus();
	key(card, 'Delete');
	assert.deepEqual(discardBoxes().map(box => box.value).sort(), ['attack-a#1', 'piece-a#2'], 'not the card already asked about');
	assert.ok(discardBoxes().every(box => !box.checked));
	const described = document.getElementById(discardQuestion().getAttribute('aria-describedby')!)!;
	assert.match(described.textContent!, /hand_discard_question.*hand_discard_more\(2\)/);
	assert.equal(described.querySelector('input'), null, 'opening it does not read every card');
	discardBoxes().find(box => box.value === 'piece-a#2')!.click();
	discardQuestion().querySelector<HTMLElement>('.btn-primary')!.click();
	assert.deepEqual(discarded, [['piece-b#0', 'piece-a#2']]);

	key(card, 'Delete');
	assert.equal(announced.at(-1), 'game.hand_discard_travelling(cards.piece_b)');
	const other = boardElement.querySelector<HTMLElement>('[data-focus-id="piece-a#2"]')!;
	other.focus();
	key(other, 'Delete');
	assert.equal(announced.at(-1), 'game.hand_discard_travelling(cards.piece_a)', 'the added card is on its way too');
});

test('one card more than the rules allow is refused with the reason, and one alone gets no list', () => {
	state.assembly!.seats[0] = seat('me', ['piece-b', 'attack-a', 'piece-a']);
	state.assemblyRules!.maxDiscard = 2;
	view.update(state);
	const card = boardElement.querySelector<HTMLElement>('[data-focus-id="piece-b#0"]')!;
	card.focus();
	key(card, 'Delete');
	discardBoxes()[0].click();
	discardBoxes()[1].click();
	assert.deepEqual(discardBoxes().map(box => box.checked), [true, false]);
	assert.equal(announced.at(-1), 'game.assembly_discard_too_many');
	discardQuestion().querySelector<HTMLElement>('.btn-secondary')!.click();
	assert.deepEqual(discarded, []);

	state.assemblyRules!.maxDiscard = 1;
	view.update(state);
	key(card, 'Delete');
	assert.deepEqual(discardBoxes(), []);
});
