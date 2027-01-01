import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildPropertyRulesLines, buildRaceRulesLines, buildTrackRulesLines,
	buildJourneyRulesLines, buildAssemblyRulesLines, buildDraftRulesLines,
	buildSheddingRulesLines, buildForbiddenRulesLines, buildCategoriesRulesLines, buildChessRulesLines,
} from '../src/rulesSummaries.js';
import type {
	GameSettings, RaceRulesConfig, RaceBoardDef, TrackRulesConfig, TrackBoardDef,
	JourneyRulesConfig, AssemblyRulesConfig, DraftRulesConfig, SheddingRulesConfig,
	ForbiddenRulesConfig, CategoriesRulesConfig,
} from '../src/models.js';

// The in-game "active rules" dialog content (Ctrl+Shift+F1): each family's effective config
// turned into readable lines. Pure — DOM-free. The fake `t` echoes key(vars) so the asserts
// read the shape; on/off resolves to the shared game.rules_on / game.rules_off keys.

const t = (key: string, vars?: Record<string, unknown>) =>
	vars && Object.keys(vars).length ? `${key}(${Object.values(vars).join('|')})` : key;

// ── Shedding ───────────────────────────────────────────────────────────────────

const sheddingBase: SheddingRulesConfig = {
	handSize: 7, targetScore: 500, drawnCardPlayable: true, wildDrawRequiresNoMatch: true,
};

test('shedding: lists the house rules by their state, shared on/off keys', () => {
	const lines = buildSheddingRulesLines(
		{ ...sheddingBase, allowDoubles: true, stacking: 'cross', lastCardCall: true }, t);
	assert.deepEqual(lines, [
		'game.shedding_rules_hand_size(7)',
		'game.shedding_rules_scoring(game.shedding_rules_scoring_collect)',
		'game.shedding_rules_target(500)',
		'game.shedding_rules_draw_play(game.rules_on)',
		'game.shedding_rules_honest_wild(game.rules_on)',
		'game.shedding_rules_doubles(game.rules_on)',
		'game.shedding_rules_stacking(game.shedding_rules_stacking_cross)',
		'game.shedding_rules_last_card(game.rules_on)',
	]);
});

test('shedding: penalty scoring says so AND flips the target line, which would otherwise lie', () => {
	const lines = buildSheddingRulesLines({ ...sheddingBase, scoring: 'penalty' }, t);
	assert.equal(lines[1], 'game.shedding_rules_scoring(game.shedding_rules_scoring_penalty)');
	assert.equal(lines[2], 'game.shedding_rules_target_penalty(500)');
	// An unset (or unknown) mode is the classic count, target line included.
	assert.equal(buildSheddingRulesLines({ ...sheddingBase, scoring: 'wobble' }, t)[2],
		'game.shedding_rules_target(500)');
});

test('shedding: a rounds ending replaces the target line, never sits beside it', () => {
	// Only one of the two numbers decides the match. Reading both would leave the table working
	// out which — and the target is deliberately kept, so switching back needs no retyping.
	const lines = buildSheddingRulesLines(
		{ ...sheddingBase, endMode: 'rounds', rounds: 15, targetScore: 500 }, t);
	assert.equal(lines[2], 'game.shedding_rules_rounds(15)');
	assert.ok(!lines.some(l => l.startsWith('game.shedding_rules_target')));
	// Under penalty scoring the winner is the LOWEST score, which the scoring line already says;
	// the ending line stays the same either way.
	assert.equal(
		buildSheddingRulesLines({ ...sheddingBase, endMode: 'rounds', rounds: 3, scoring: 'penalty' }, t)[2],
		'game.shedding_rules_rounds(3)');
	// The classic ending is what an unset or unknown mode keeps.
	assert.equal(buildSheddingRulesLines({ ...sheddingBase, endMode: 'whenever' }, t)[2],
		'game.shedding_rules_target(500)');
});

test('shedding: a zero target is a single round; missing rules fall back to defaults', () => {
	assert.equal(buildSheddingRulesLines({ ...sheddingBase, targetScore: 0 }, t)[2],
		'game.shedding_rules_target_single');
	// The single-round line wins over BOTH target wordings.
	assert.equal(buildSheddingRulesLines({ ...sheddingBase, targetScore: 0, scoring: 'penalty' }, t)[2],
		'game.shedding_rules_target_single');
	assert.equal(buildSheddingRulesLines(null, t)[0], 'game.shedding_rules_hand_size(7)');
	assert.equal(buildSheddingRulesLines(null, t)[1],
		'game.shedding_rules_scoring(game.shedding_rules_scoring_collect)');
});

// ── Property ─────────────────────────────────────────────────────────────────---

test('property: reads the economy settings, defaulting the classic values', () => {
	const s: GameSettings = { startingMoney: 1500 };
	const lines = buildPropertyRulesLines(s, t);
	assert.ok(lines.includes('game.property_rules_starting_money(1500)'));
	// An unspecified toggle takes its classic default (auction on decline = on).
	assert.ok(lines.includes('game.property_rules_auction(game.rules_on)'));
	// Empty settings still produce the full defaulted list without throwing.
	assert.equal(buildPropertyRulesLines(null, t).length, lines.length);
});

// ── Race ─────────────────────────────────────────────────────────────────────---

const raceRules: RaceRulesConfig = {
	exitOn: 5, extraRollOn: 6, threeSixesPenalty: true, captureBonus: 20, goalBonus: 10,
	sixWorthSevenWhenNoneHome: true, barriers: true,
};
const raceBoard = { piecesPerPlayer: 4 } as RaceBoardDef;

test('race: pieces from the board, the die rules, and the pairs flag', () => {
	const lines = buildRaceRulesLines(raceRules, raceBoard, true, t);
	assert.equal(lines[0], 'game.race_rules_pieces(4)');
	assert.ok(lines.includes('game.race_rules_exit_on(5)'));
	assert.ok(lines.includes('game.race_rules_barriers(game.rules_on)'));
	assert.ok(lines.includes('game.race_rules_pairs(game.rules_on)'));
});

// ── Track ────────────────────────────────────────────────────────────────────---

test('track: board size and the exact-finish behaviour', () => {
	const rules: TrackRulesConfig = { exactFinish: 'stay', rollAgainOnMax: true };
	const board = { trackLength: 100 } as TrackBoardDef;
	const lines = buildTrackRulesLines(rules, board, t);
	assert.equal(lines[0], 'game.track_rules_size(100)');
	assert.equal(lines[1], 'game.track_rules_exact_finish(game.track_rules_finish_stay)');
	assert.equal(lines[2], 'game.track_rules_roll_again(game.rules_on)');
});

// ── Forbidden Words ───────────────────────────────────────────────────────────

test('forbidden: reads the authoritative clock, pass, score and cycle rules', () => {
	const rules: ForbiddenRulesConfig = {
		turnSeconds: 75,
		passesPerTurn: 2,
		correctPoints: 3,
		violationPenalty: 2,
		cycles: 4,
	};
	assert.deepEqual(buildForbiddenRulesLines(rules, t), [
		'game.forbidden_rules_mode_teams',
		'game.forbidden_rules_time(75)',
		'game.forbidden_rules_passes(2)',
		'game.forbidden_rules_correct(3)',
		'game.forbidden_rules_violation(2)',
		'game.forbidden_rules_cycles(4)',
	]);
	assert.equal(buildForbiddenRulesLines(null, t)[1], 'game.forbidden_rules_time(60)');
});

test('forbidden: a target-score ending replaces the rotation line, never sits beside it', () => {
	const rules: ForbiddenRulesConfig = {
		turnSeconds: 60, passesPerTurn: 3, correctPoints: 1, violationPenalty: 1,
		cycles: 5, endMode: 'score', targetScore: 30,
	};
	const lines = buildForbiddenRulesLines(rules, t);
	assert.equal(lines[5], 'game.forbidden_rules_target(30)');
	assert.ok(!lines.some(l => l.startsWith('game.forbidden_rules_cycles')));
	// The rotation count is kept, simply not what ends this match — switching back needs no
	// retyping. And an unknown mode keeps the classic ending.
	assert.equal(buildForbiddenRulesLines({ ...rules, endMode: 'whenever' }, t)[5],
		'game.forbidden_rules_cycles(5)');
});

test('forbidden: everyone for themselves is said first, and a target is won by a player', () => {
	// The seating changes who the rules are about: the first line says so, and a target score is
	// reached by a person rather than a team. The clock, passes and points read the same.
	const rules: ForbiddenRulesConfig = {
		turnSeconds: 60, passesPerTurn: 3, correctPoints: 1, violationPenalty: 1,
		cycles: 5, endMode: 'score', targetScore: 30, mode: 'solo',
	};
	const lines = buildForbiddenRulesLines(rules, t);
	assert.equal(lines[0], 'game.forbidden_rules_mode_solo');
	assert.equal(lines[5], 'game.forbidden_rules_target_solo(30)');
	assert.equal(buildForbiddenRulesLines({ ...rules, mode: 'teams' }, t)[5], 'game.forbidden_rules_target(30)');
	// Rounds are rounds in either seating.
	assert.equal(buildForbiddenRulesLines({ ...rules, endMode: 'rounds' }, t)[5], 'game.forbidden_rules_cycles(5)');
});

// ── Journey / Assembly / Draft ─────────────────────────────────────────────────

test('journey: goal, target (single when zero), caps and bonuses', () => {
	const r = { goalKm: 700, targetScore: 0, handSize: 6, stackHazards: true, limitCap: 2,
		initialHazard: 'stop', allImmunitiesBonus: 300 } as JourneyRulesConfig;
	const lines = buildJourneyRulesLines(r, t);
	assert.equal(lines[0], 'game.journey_rules_goal(700)');
	assert.equal(lines[1], 'game.journey_rules_target_single');
	assert.ok(lines.includes('game.journey_rules_stack(game.rules_on)'));
	assert.ok(lines.includes('game.journey_rules_extra_turn(game.rules_off)'));
	assert.ok(buildJourneyRulesLines({ ...r, extraTurnOnImmunity: true }, t).includes('game.journey_rules_extra_turn(game.rules_on)'));
	assert.deepEqual(buildJourneyRulesLines(null, t), []);
});

test('assembly + draft: their handful of tunables', () => {
	const a = { handSize: 3, slotsToWin: 4, maxDiscard: 3 } as AssemblyRulesConfig;
	assert.deepEqual(buildAssemblyRulesLines(a, t), [
		'game.assembly_rules_slots(4)',
		'game.assembly_rules_hand(3)',
		'game.assembly_rules_max_discard(3)',
	]);
	const d = { rounds: 3, handSizeBase: 10, majorityFirst: 6, majoritySecond: 3,
		dessertBonus: 6, dessertPenalty: -6 } as DraftRulesConfig;
	assert.deepEqual(buildDraftRulesLines(d, t), [
		'game.draft_rules_rounds(3)',
		'game.draft_rules_hand(10)',
		'game.draft_rules_majority(6|3)',
		'game.draft_rules_dessert(6|-6)',
	]);
});

// ── Letter Rush (categories) ───────────────────────────────────────────────────

test('categories: the clock, the sheet size and whichever ending is in force', () => {
	const rules: CategoriesRulesConfig = {
		roundSeconds: 45, categoriesPerRound: 8, pointsPerAnswer: 1, cycles: 3,
	};
	assert.deepEqual(buildCategoriesRulesLines(rules, t), [
		'game.categories_rules_time(45)',
		'game.categories_rules_categories(8)',
		'game.categories_rules_points(1)',
		'game.categories_rules_cycles(3)',
	]);

	// The target-score ending replaces the rotation line rather than sitting beside it: two
	// numbers, only one of which decides the match, is a puzzle for the table to solve.
	const toScore = { ...rules, endMode: 'score', targetScore: 25 };
	const lines = buildCategoriesRulesLines(toScore, t);
	assert.equal(lines[3], 'game.categories_rules_target(25)');
	assert.ok(!lines.some(line => line.startsWith('game.categories_rules_cycles')));
	// An ending the engine never heard of keeps the classic one.
	assert.equal(
		buildCategoriesRulesLines({ ...toScore, endMode: 'whenever' }, t)[3],
		'game.categories_rules_cycles(3)');
});

test('categories: with no rules at all the package defaults still read', () => {
	assert.equal(buildCategoriesRulesLines(null, t)[0], 'game.categories_rules_time(120)');
});

test('chess: who plays White, the automatic draws, the offers and the missing clock', () => {
	const rest = ['game.chess_rules_draws', 'game.chess_rules_offer', 'game.chess_rules_clock'];
	assert.deepEqual(buildChessRulesLines({ white: 'host' }, t), ['game.chess_rules_white_host', ...rest]);
	assert.deepEqual(buildChessRulesLines({ white: 'guest' }, t), ['game.chess_rules_white_guest', ...rest]);
	assert.deepEqual(buildChessRulesLines({ white: 'random' }, t), ['game.chess_rules_white_random', ...rest]);
	assert.deepEqual(buildChessRulesLines(null, t), ['game.chess_rules_white_random', ...rest]);
	assert.deepEqual(buildChessRulesLines({ white: 'random', clock: 'none' }, t).slice(-1), ['game.chess_rules_clock']);
});

test('chess: a match with a clock says its time, its increment, when it starts and what it costs', () => {
	const told = (rules: object) => {
		const seen: [string, Record<string, unknown> | undefined][] = [];
		buildChessRulesLines({ white: 'random', ...rules }, (key, vars) => { seen.push([key, vars]); return key; });
		return seen.slice(3);
	};
	const rest = [['game.chess_rules_clock_start', undefined], ['game.chess_rules_clock_flag', undefined]];
	assert.deepEqual(told({ clock: '5+3', clockMinutes: 10, clockIncrement: 5 }),
		[['game.chess_rules_clock_increment', { time: '5 minutes', increment: '3 seconds' }], ...rest]);
	assert.deepEqual(told({ clock: 'custom', clockMinutes: 90, clockIncrement: 0 }),
		[['game.chess_rules_clock_timed', { time: '1 hour and 30 minutes' }], ...rest]);
});
