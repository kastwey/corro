import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, installFakeI18next } from './helpers/dom.js';
import { JourneyBoard, journeyStatusText, journeyDashFlag, type JourneyBoardDeps } from '../src/journeyBoard.js';
import { attackableRivals, canPlayCard } from '../src/journeyRules.js';
import type { GameState, JourneyCardInstance, JourneySeatState } from '../src/models.js';

/**
 * The journey surface: the hand renders from MY projected seat with server-mirrored
 * playability, Enter routes attacks through the victim picker (auto-target with one rival),
 * an attack is answered from the hand without any hint, S speaks the shared status line,
 * and the progress-strip cars sit at their kilometre positions (snapping under reduced
 * motion). The visual region stays aria-hidden.
 */

before(() => setupDom());

const DECK = [
	{ id: 'distance-25', type: 'distance', value: 25, count: 10, nameKey: 'cards.distance_25' },
	{ id: 'stop', type: 'attack', kind: 'stop', hazardClass: 'stopper', value: 0, count: 5, nameKey: 'cards.stop' },
	{ id: 'flat', type: 'attack', kind: 'flat', hazardClass: 'stopper', value: 0, count: 3, nameKey: 'cards.flat' },
	{ id: 'limit', type: 'attack', kind: 'speedLimit', hazardClass: 'limiter', value: 0, count: 4, nameKey: 'cards.limit' },
	{ id: 'go', type: 'remedy', kind: 'stop', value: 0, count: 14, nameKey: 'cards.go' },
	{ id: 'priority', type: 'immunity', shieldsKinds: ['stop', 'speedLimit'], value: 0, count: 1, nameKey: 'cards.priority' },
];

function seat(
	id: string,
	over: { hand?: JourneyCardInstance[]; handCount?: number } & Partial<Omit<JourneySeatState, 'members' | 'playerId'>> = {},
): JourneySeatState {
	const { hand = [], handCount = hand.length, ...rest } = over;
	return {
		playerId: id,
		members: [{ playerId: id, hand, handCount }],
		km: 0, hazards: [], immunities: [],
		premiumPlays: 0, coupFourres: 0, score: 0, ...rest,
	};
}

/** A shared TEAM seat: members in turn order, each with their own (possibly empty) hand. */
function teamSeat(
	ids: string[],
	hands: Record<string, JourneyCardInstance[]> = {},
	over: Partial<Omit<JourneySeatState, 'members' | 'playerId'>> = {},
): JourneySeatState {
	return {
		playerId: ids[0],
		members: ids.map(id => ({ playerId: id, hand: hands[id] ?? [], handCount: (hands[id] ?? []).length })),
		km: 0, hazards: [], immunities: [],
		premiumPlays: 0, coupFourres: 0, score: 0, ...over,
	};
}

function game(seats: JourneySeatState[], over: Record<string, unknown> = {}): GameState {
	return {
		gameType: 'journey',
		journey: {
			seats, drawPile: [], drawCount: 20, discardPile: [],
			hasDrawn: true, round: 1, lastHandScores: [],
		},
		journeyDeck: DECK,
		journeyRules: { goalKm: 1000, targetScore: 5000, handSize: 6, stackHazards: false, limitCap: 50, initialHazard: 'stop' },
		players: seats.flatMap(s => s.members).map(m => ({ id: m.playerId, name: `N-${m.playerId}`, color: '#e53935' })),
		bank: { money: 0 }, currentTurn: 'me', ownership: [], squares: [],
		...over,
	} as unknown as GameState;
}

let gs: GameState;
let deps: JourneyBoardDeps;
let boardEl: HTMLElement;
let view: JourneyBoard;
let played: [string, string | null | undefined][];
let drawn: number;
let coups: string[];
let announced: string[];
let motionOff: boolean;

/** Full-key fake translator: key + compact vars, so asserts read naturally. */
const t = (key: string, vars?: Record<string, unknown>) =>
	vars && Object.keys(vars).length ? `${key}(${Object.values(vars).join('|')})` : key;

function key(target: EventTarget, keyName: string, opts: Record<string, unknown> = {}): void {
	const w = (globalThis as any).window;
	target.dispatchEvent(new w.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...opts }));
}

function rows(): HTMLElement[] {
	return Array.from(document.querySelectorAll<HTMLElement>('.hand-card'));
}

beforeEach(() => {
	installFakeI18next('en');
	document.body.innerHTML = '<div id="board"></div>';
	boardEl = document.getElementById('board')!;
	played = []; coups = []; announced = [];
	drawn = 0; motionOff = true; // snap by default: tests stay timer-free
	gs = game([
		seat('me', { hand: [{ instanceId: 'go#0', cardId: 'go' }, { instanceId: 'stop#0', cardId: 'stop' }], handCount: 2, hazards: ['stop'] }),
		seat('r1', { handCount: 6 }),
		seat('r2', { handCount: 6 }),
	]);
	deps = {
		getGameState: () => gs,
		getMyPlayerId: () => 'me',
		announce: text => { announced.push(text); },
		tSync: t,
		motionDisabled: () => motionOff,
		commands: {
			draw: () => { drawn++; },
			play: (instanceId, targetId) => { played.push([instanceId, targetId]); },
			discard: () => {},
			coup: instanceId => { coups.push(instanceId); },
		},
	};
	view = new JourneyBoard(boardEl, deps);
	view.update(gs);
});

test('helpShortcuts reports the REAL wiring: hand actions, player status and D deck query', () => {
	assert.deepEqual(view.helpShortcuts(), [
		{ keys: 'enter', descKey: 'game.help_cmd_play_card' },
		{ keys: 'space', descKey: 'game.help_cmd_draw_card' },
		{ keys: 'delete', descKey: 'game.help_cmd_discard_card' },
		{ keys: 'shift+f1', descKey: 'game.help_cmd_card_help' },
		{ keys: 's', descKey: 'game.help_cmd_status_mine' },
		{ keys: 'shift+s', descKey: 'game.help_cmd_status_rivals' },
		{ keys: 'd', descKey: 'game.help_cmd_journey_deck' },
	]);
});

test('the hand renders my projected cards with server-mirrored playability', () => {
	const labels = rows().map(r => r.getAttribute("aria-label"));
	assert.equal(rows().length, 2);
	assert.equal(labels[0], 'cards.go'); // remedy for my "stop": playable
	// Both rivals are rolling and unshielded, so the attack is playable too.
	assert.equal(labels[1], 'cards.stop');
	assert.equal(document.querySelector('.hand-card--info'), null, 'the deck is not a hand row');
	// The VISUAL layer (all aria-hidden): faces on the rows, the centre piles, the odometer
	// dashboards and the road furniture.
	assert.ok(rows()[0].querySelector('.jcard--remedy'));
	assert.ok(rows()[1].querySelector('.jcard--attack'));
	assert.ok(boardEl.querySelector('.journey-centre__stack .jcard--back'));
	assert.ok(boardEl.querySelector('.journey-centre__discard .jcard--empty')); // nothing discarded yet
	assert.equal(boardEl.querySelectorAll('.journey-dash__digit').length, 12); // 3 seats × 4 digits
	assert.ok(boardEl.querySelector('.journey-road__finish'));
	// The visual region never talks to the screen reader.
	assert.equal(boardEl.querySelector('.journey-visual')?.getAttribute('aria-hidden'), 'true');
	// No board in this family — and no container label either (the hand LIST names itself;
	// a container label would make "Tu mano" read twice). The i18n binding goes with it.
	assert.equal(boardEl.getAttribute('aria-label'), null);
	assert.equal(boardEl.getAttribute('data-i18n-attr:aria-label'), null);
	// And the visible draw affordance replaces the die.
	assert.ok(boardEl.querySelector('.hand-panel__draw'));
});

test('D reads the remaining deck on demand without moving hand focus', () => {
	const card = rows()[0];
	card.focus();
	key(card, 'd');
	assert.deepEqual(announced, ['game.journey_deck_count(20)']);
	assert.equal(document.activeElement, card);
});

test('the turn never rewrites the rows: acting off-turn is refused ALOUD instead', () => {
	gs.currentTurn = 'r1';
	view.update(gs);
	const row = rows()[0];
	// The rows carry the card's OWN legality only. Baking the turn into them made every
	// turn change rewrite all the labels — heard as "the list got recreated".
	assert.equal(row.getAttribute("aria-label"), 'cards.go');
	row.focus();
	key(row, 'Enter');
	assert.deepEqual(played, []);
	assert.deepEqual(announced, ['game.journey_not_your_turn']);
});

test('Enter plays a remedy directly and Space draws through the gate', () => {
	const row = rows()[0];
	row.focus();
	key(row, 'Enter');
	assert.deepEqual(played, [['go#0', undefined]]);

	gs.journey!.hasDrawn = false;
	view.update(gs);
	key(rows()[0], ' ');
	assert.equal(drawn, 1);
});

test('an attack with several attackable rivals opens the victim picker', () => {
	const attack = rows()[1];
	attack.focus();
	key(attack, 'Enter');
	assert.deepEqual(played, []); // nothing sent yet: the picker owns the choice

	const menu = document.querySelector('[role="menu"]');
	assert.ok(menu, 'victim picker opened');
	const options = Array.from(menu!.querySelectorAll<HTMLElement>('[role="menuitem"]'));
	assert.deepEqual(options.map(o => o.textContent), ['N-r1', 'N-r2']);
	options[1].click();
	assert.deepEqual(played, [['stop#0', 'r2']]);
});

// Live-play report: pressing Tab made the picker disappear. Escape/Tab aborts the attack in
// silence — the player is left wondering whether the card was played. Cancelling must SAY so.
test('cancelling the victim picker announces it and plays nothing', () => {
	const attack = rows()[1];
	attack.focus();
	key(attack, 'Enter');
	const item = document.querySelector('[role="menuitem"]')!;

	key(item, 'Escape');

	assert.equal(document.querySelector('[role="menu"]'), null, 'the picker closed');
	assert.deepEqual(played, [], 'nothing was sent');
	assert.ok(announced.includes('game.pick_cancelled'), 'the cancellation is voiced');
});

test('an attack with a single attackable rival auto-targets them', () => {
	gs.journey!.seats[2].immunities.push('priority'); // r2 shielded → only r1 remains
	view.update(gs);
	const attack = rows()[1];
	attack.focus();
	key(attack, 'Enter');
	assert.deepEqual(played, [['stop#0', 'r1']]);
	assert.equal(document.querySelector('[role="menu"]'), null);
});

test('an attack on me is answered from the hand, out of turn, with that immunity and no other card', () => {
	gs.journey!.seats[0].members[0].hand.push({ instanceId: 'priority#0', cardId: 'priority' });
	gs.currentTurn = 'r1';
	const before = rows().map(r => r.outerHTML);
	gs.journey!.openAttack = { victimId: 'me', attackerId: 'r1', hazardKind: 'stop', heldSince: '2027-01-01T00:00:00Z' };
	view.update(gs);
	// Nothing tells me that I could answer: no question, no line, no mark on a card.
	assert.equal(document.querySelector('dialog'), null);
	assert.deepEqual(announced, []);
	assert.deepEqual(rows().slice(0, 2).map(r => r.outerHTML), before);

	key(rows()[0], 'Enter');
	assert.deepEqual([coups, played, announced], [[], [], ['game.journey_not_your_turn']]);
	key(rows()[2], 'Enter');
	assert.deepEqual([coups, played], [['priority#0'], []]);

	// Once somebody draws, it is a card like any other.
	gs.journey!.openAttack = null;
	view.update(gs);
	announced = [];
	key(rows()[2], 'Enter');
	assert.deepEqual([coups.length, announced], [1, ['game.journey_not_your_turn']]);
});

test('while the turn is held, T says what the table waits for, and I hear why I cannot act', () => {
	assert.equal(view.announceTurn(), false);
	const attack = { victimId: 'r1', attackerId: 'me', hazardKind: 'stop', heldSince: '2027-01-01T00:00:00Z' };
	gs.journey!.openAttack = attack;
	key(rows()[0], 'Enter');
	assert.deepEqual([played, announced], [[], ['serverErrors.ATTACK_CAN_BE_ANSWERED']]);

	announced = [];
	assert.equal(view.announceTurn(), true);
	gs.journey!.openAttack = { ...attack, victimId: 'me', attackerId: 'r1' };
	view.announceTurn();
	gs.journey!.openAttack = { ...attack, victimId: 'r2', attackerId: 'r1' };
	view.announceTurn();
	assert.deepEqual(announced, [
		'game.journey_turn_held_self(N-me|N-r1)',
		'game.journey_turn_held_victim(N-r1|N-me)',
		'game.journey_turn_held(N-r1|N-r2)',
	]);
	// The turn has passed, with the attack still open: it is an ordinary turn.
	gs.journey!.openAttack.heldSince = null;
	assert.equal(view.announceTurn(), false);
});

test('S speaks the shared status line: plain «parado», named breakdowns, LIVE points', () => {
	gs.journey!.seats[0].km = 425;
	gs.journey!.seats[0].immunities.push('priority');
	view.update(gs);

	const status = journeyStatusText(gs, 'me', t)!;
	assert.match(status, /game\.journey_status_km\(425\)/);
	// The INITIAL hazard ("stop") is never blamed on a card nobody threw: plain «parado».
	assert.match(status, /game\.journey_status_stopped_plain/);
	assert.doesNotMatch(status, /cards\.stop/);
	assert.match(status, /game\.journey_status_immunities\(cards\.priority\)/);
	// The points are LIVE: 425 km + 100 (immunity) + 300 (ALL of this deck's immunities).
	assert.match(status, /game\.journey_status_score\(825\)/);

	const row = rows()[0];
	row.focus();
	key(row, 's');
	assert.deepEqual(announced, [status]);

	// A real breakdown keeps its name — each one needs its own cure.
	gs.journey!.seats[0].hazards.push('flat');
	assert.match(journeyStatusText(gs, 'me', t)!, /game\.journey_status_stopped\(cards\.flat\)/);
});

test('a retired seat tells its exit and banked score, and takes no more attacks', () => {
	gs.journey!.seats[1].retired = true;
	gs.journey!.seats[1].score = 1200;
	gs.journey!.seats[2].retired = true;

	assert.equal(journeyStatusText(gs, 'r1', t),
		'game.status_retired, game.journey_status_score(1200)');

	// Both rivals retired: the stop in my hand has NO victim left — its row goes
	// unplayable with the server's own reason instead of aiming at a ghost.
	view.update(gs);
	const stopDef = gs.journeyDeck!.find(c => c.id === 'stop')!;
	assert.equal(attackableRivals(gs, 'me', stopDef).length, 0);
	const play = canPlayCard(gs, 'me', 'stop');
	assert.equal(play.playable, false);
	assert.equal(play.reasonKey, 'game.journey_no_attackable');
});

// Live-play request: Shift+S should read only the other players because S already reads
// the local player's information. Shift+S therefore surveys the RIVAL seats only.
test('Shift+S reads the other seats only — mine is left out (S already covers it)', () => {
	const row = rows()[0];
	row.focus();
	key(row, 'S', { shiftKey: true });

	assert.equal(announced.length, 1);
	assert.match(announced[0], /N-r1: /);
	assert.match(announced[0], /N-r2: /);
	assert.ok(!announced[0].includes('N-me:'), 'my own status is not repeated');
});

test('team mode: Shift+S skips my WHOLE shared seat, partner included', () => {
	gs = game([
		teamSeat(['me', 'p2']),
		teamSeat(['r1', 'r2']),
	]);
	view.update(gs);

	key(boardEl, 'S', { shiftKey: true });

	assert.equal(announced.length, 1);
	// The rival team's line leads with its colour word (seat 1 → blue)…
	assert.match(announced[0], /game\.team_name\(game\.color_blue\)/);
	// …and my shared seat (red, my partner included) is not read back.
	assert.ok(!announced[0].includes('game.color_red'), 'my team is not repeated');
});

test('team mode: my hand is MINE alone, any member id targets the seat, one shared status', () => {
	gs = game([
		teamSeat(['me', 'p2'], {
			me: [{ instanceId: 'stop#0', cardId: 'stop' }],
			p2: [{ instanceId: 'go#0', cardId: 'go' }],
		}),
		teamSeat(['r1', 'r2']),
	]);
	view.update(gs);

	// Only MY cards render — the partner's hand is private, even from me.
	const cardRows = rows();
	assert.deepEqual(cardRows.map(r => r.getAttribute("aria-label")), ['cards.stop']);

	// With a single rival SEAT the attack auto-targets it (partners are never targets):
	// any member id names the seat on the wire.
	cardRows[0].focus();
	key(cardRows[0], 'Enter');
	assert.deepEqual(played, [['stop#0', 'r1']]);

	// Both partners share ONE status line, led by the team's colour word (seat 0 → red).
	const status = journeyStatusText(gs, 'me', t)!;
	assert.match(status, /^game\.team_name\(game\.color_red\)/);
	assert.equal(status, journeyStatusText(gs, 'p2', t));

	// The dashboard shows the seat as its members together.
	const dash = document.querySelector('.journey-dash__name');
	assert.equal(dash?.textContent, 'N-me + N-p2');
});

test('team mode: with several rival TEAMS the picker offers their colour words', () => {
	gs = game([
		teamSeat(['me', 'p2'], { me: [{ instanceId: 'stop#0', cardId: 'stop' }] }),
		teamSeat(['r1', 'r2']),
		teamSeat(['r3', 'r4']),
	]);
	view.update(gs);

	const attack = rows()[0];
	attack.focus();
	key(attack, 'Enter');
	assert.deepEqual(played, []); // two rival seats: the picker owns the choice

	const menu = document.querySelector('[role="menu"]');
	assert.ok(menu, 'victim picker opened');
	const options = Array.from(menu!.querySelectorAll<HTMLElement>('[role="menuitem"]'));
	assert.deepEqual(options.map(o => o.textContent), [
		'game.team_name(game.color_blue)',
		'game.team_name(game.color_yellow)',
	]);
	options[1].click();
	assert.deepEqual(played, [['stop#0', 'r3']]);
});

test('a car goes to its latest kilometres at once, however soon the last ones came', () => {
	motionOff = false;
	const car = () => Array.from(boardEl.querySelectorAll<HTMLElement>('.journey-car'))
		.find(el => el.dataset.playerId === 'r1')!;
	view.update(gs);
	for (const km of [200, 300, 0]) {
		gs.journey!.seats[1].km = km;
		view.update(gs);
		assert.equal(car().style.left, `${km / 10}%`);
	}
});

test('cars sit at their kilometre share of the strip', () => {
	gs.journey!.seats[0].km = 250;
	gs.journey!.seats[1].km = 1000;
	view.update(gs);

	const cars = Array.from(boardEl.querySelectorAll<HTMLElement>('.journey-car'));
	assert.equal(cars.length, 3);
	const byId = new Map(cars.map(c => [c.dataset.playerId, c.style.left]));
	assert.equal(byId.get('me'), '25%');
	assert.equal(byId.get('r1'), '100%');
	assert.equal(byId.get('r2'), '0%');
});

// ── The dashboard's battle-state flag (live-play request: Eric couldn't read his own
// state from the tiny icons). One colour-coded chip: red stopped / amber limited /
// green rolling, with the same naming rules as the spoken status line.

test('dash flag: the initial wait for the green light reads plain stopped', () => {
	const g = game([seat('me', { hazards: ['stop'] })]);
	const flag = journeyDashFlag(g, g.journey!.seats[0], t);
	assert.equal(flag.kind, 'stopped');
	assert.equal(flag.label, 'game.journey_status_stopped_plain');
});

test('dash flag: a real breakdown is stopped AND named by its card', () => {
	const g = game([seat('me', { hazards: ['flat'] })]);
	const flag = journeyDashFlag(g, g.journey!.seats[0], t);
	assert.equal(flag.kind, 'stopped');
	assert.equal(flag.label, 'cards.flat');
});

test('dash flag: a speed limit alone reads limited with the limiter card name', () => {
	const g = game([seat('me', { hazards: ['speedLimit'] })]);
	const flag = journeyDashFlag(g, g.journey!.seats[0], t);
	assert.equal(flag.kind, 'limited');
	assert.equal(flag.label, 'cards.limit');
});

test('dash flag: stopped wins over limited when both apply', () => {
	const g = game([seat('me', { hazards: ['speedLimit', 'flat'] })]);
	const flag = journeyDashFlag(g, g.journey!.seats[0], t);
	assert.equal(flag.kind, 'stopped');
	assert.equal(flag.label, 'cards.flat');
});

test('dash flag: a clear seat rolls (green)', () => {
	const g = game([seat('me', { hazards: [] })]);
	const flag = journeyDashFlag(g, g.journey!.seats[0], t);
	assert.equal(flag.kind, 'rolling');
	assert.equal(flag.label, 'game.journey_status_rolling');
});

test('the card that flies to the table is only a picture: it is not one more thing on the page', () => {
	const proto = (globalThis as any).window.HTMLElement.prototype;
	const measure = proto.getBoundingClientRect;
	proto.getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 10 });
	motionOff = false;
	try {
		key(rows()[0], 'Enter');
		assert.equal(document.querySelector('body > .jcard-flight')?.getAttribute('aria-hidden'), 'true');
	} finally { proto.getBoundingClientRect = measure; }
});

test("a light seat colour gets dark ink under the points, and a dark one light ink", () => {
	gs.players[0].color = '#fdd835';
	gs.players[1].color = '#1a237e';
	view.update(gs);
	const ink = [...boardEl.querySelectorAll<HTMLElement>('.journey-dash')].map(d => d.style.getPropertyValue('--seat-ink'));
	assert.deepEqual(ink.slice(0, 2), ['#000000', '#ffffff']);
});
