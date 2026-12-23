import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import type { DialogOptions } from '../src/dialogManager.js';
import { botStrengthIssue, buildBotNameForm, promptForBotName } from '../src/lobby/botNameForm.js';

/**
 * The "add a bot" name form. The point of this whole change: pressing Enter in the name
 * box adds the bot straight away, exactly as the Add button does — no trip to the button.
 */

before(() => setupDom());

const t = (key: string) => key;

/** jsdom needs ITS OWN KeyboardEvent constructor, not Node's global one. */
const keydown = (key: string) =>
	new (globalThis as any).window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });

test('Enter in the name box submits the trimmed name — same path as the Add button', () => {
	const submitted: (string | undefined)[] = [];
	const { input } = buildBotNameForm({ t, rollName: () => 'x', onSubmit: (n) => submitted.push(n) });

	input.value = '  Rueda Libre  ';
	input.dispatchEvent(keydown('Enter'));

	assert.deepEqual(submitted, ['Rueda Libre']);
});

test('Enter with an empty box submits undefined so the server picks "Bot N"', () => {
	const submitted: (string | undefined)[] = [];
	const { input } = buildBotNameForm({ t, rollName: () => 'x', onSubmit: (n) => submitted.push(n) });

	input.value = '   ';
	input.dispatchEvent(keydown('Enter'));

	assert.deepEqual(submitted, [undefined]);
});

test('Enter cancels the default so it never bubbles into a form submit', () => {
	const { input } = buildBotNameForm({ t, rollName: () => 'x', onSubmit: () => {} });
	const evt = keydown('Enter');
	input.dispatchEvent(evt);
	assert.equal(evt.defaultPrevented, true);
});

test('other keys are left alone — typing does not add the bot', () => {
	let calls = 0;
	const { input } = buildBotNameForm({ t, rollName: () => 'x', onSubmit: () => { calls++; } });

	input.value = 'Pit';
	input.dispatchEvent(keydown('t'));

	assert.equal(calls, 0);
});

test('the explicit submit() (wired to the Add button) shares the same behaviour', () => {
	const submitted: (string | undefined)[] = [];
	const { input, submit } = buildBotNameForm({ t, rollName: () => 'x', onSubmit: (n) => submitted.push(n) });

	input.value = 'Chispa';
	submit();

	assert.deepEqual(submitted, ['Chispa']);
});

test('rolling the hat fills the box from rollName and keeps focus for typing', () => {
	const { content, input } = buildBotNameForm({ t, rollName: (cur) => `${cur || ''}rolled`, onSubmit: () => {} });
	document.body.appendChild(content);

	content.querySelector<HTMLButtonElement>('#bot-name-random')!.click();

	assert.equal(input.value, 'rolled');
	assert.equal(document.activeElement, input);
	content.remove();
});

// ── A family whose bots play at a chosen strength ───────────────────────────

const RANGE = { min: 400, max: 3190, step: 10, default: 1200, approximateBelow: 1320 };

function strengthForm(initialStrength?: number) {
	const submitted: [string | undefined, number | undefined][] = [];
	const form = buildBotNameForm({
		t: (key, vars) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
		rollName: () => 'x',
		strength: RANGE,
		initialStrength,
		onSubmit: (name, elo) => submitted.push([name, elo]),
	});
	document.body.replaceChildren(form.content);
	return { ...form, box: form.strengthInput!, submitted };
}

const error = () => document.getElementById('bot-strength-error')!;

test('a family without a strength gets no field, no title change and no second argument', () => {
	const calls: unknown[][] = [];
	const { content, strengthInput, submit } =
		buildBotNameForm({ t, rollName: () => 'x', strength: null, onSubmit: (...args) => calls.push(args) });
	submit();

	assert.equal(strengthInput, null);
	assert.equal(content.querySelectorAll('input').length, 1);
	assert.deepEqual(calls, [[undefined]]);
});

test('the strength box comes after the name row, labelled, described and already usable', () => {
	const { content, box, submit, submitted } = strengthForm();

	const stops = [...content.querySelectorAll('input, button')].map(el => el.id);
	assert.deepEqual(stops, ['bot-name-input', 'bot-name-random', 'bot-strength-input']);
	assert.equal(box.labels![0].textContent, 'lobby.botStrengthLabel');
	assert.deepEqual([box.type, box.min, box.max, box.step, box.value], ['number', '400', '3190', '10', '1200']);
	const hint = document.getElementById(box.getAttribute('aria-describedby')!)!;
	assert.match(hint.textContent!, /"min":400,"max":3190,"step":10,"approximateBelow":1320/);
	assert.equal(box.disabled, false);

	submit();
	assert.deepEqual(submitted, [[undefined, 1200]]);
});

test('Enter in the strength box adds the bot with the name and the strength', () => {
	const { input, box, submitted } = strengthForm(1850);
	assert.equal(box.value, '1850', 'it starts on the strength chosen last');
	input.value = 'Ada';
	box.value = '2000';
	const enter = keydown('Enter');
	box.dispatchEvent(enter);

	assert.equal(enter.defaultPrevented, true);
	assert.deepEqual(submitted, [['Ada', 2000]]);
});

test('a strength out of range is refused beside the box, which takes the focus', () => {
	const { input, box, submit, submitted } = strengthForm();
	for (const value of ['390', '3200', '']) {
		input.focus();
		box.value = value;
		submit();

		assert.equal(box.getAttribute('aria-invalid'), 'true');
		assert.equal(error().hidden, false);
		assert.equal(error().getAttribute('role'), 'alert');
		assert.match(error().textContent!, /lobby\.botStrengthRange .*400.*3190/);
		assert.equal(box.getAttribute('aria-describedby'), 'bot-strength-error bot-strength-hint');
		assert.equal(document.activeElement, box);
		assert.equal(box.value, value, 'what was typed is never corrected behind the host');
	}
	assert.deepEqual(submitted, []);
});

test('a strength between two steps names both neighbours', () => {
	const { box, submit, submitted } = strengthForm();
	box.value = '1205';
	submit();
	assert.match(error().textContent!, /lobby\.botStrengthStep .*"lower":1200,"upper":1210/);
	assert.deepEqual(submitted, []);
});

test('correcting the strength withdraws the complaint, and then it is accepted', () => {
	const { box, submit, submitted } = strengthForm();
	box.value = '1';
	submit();
	box.value = '1500';
	box.dispatchEvent(new (globalThis as any).window.Event('input', { bubbles: true }));

	assert.equal(box.hasAttribute('aria-invalid'), false);
	assert.equal(error().hidden, true);
	assert.equal(box.getAttribute('aria-describedby'), 'bot-strength-hint');
	submit();
	assert.deepEqual(submitted, [[undefined, 1500]]);
});

test('the ends of the range are playable', () => {
	assert.equal(botStrengthIssue('400', RANGE), null);
	assert.equal(botStrengthIssue('3190', RANGE), null);
	assert.equal(botStrengthIssue('1200.5', RANGE), 'step');
	assert.equal(botStrengthIssue('  ', RANGE), 'range');
});

test('the dialog stays open on a refusal and closes once, before the bot is asked for', () => {
	const log: string[] = [];
	let shown: DialogOptions | undefined;
	promptForBotName({
		t, rollName: () => 'x', strength: RANGE, returnFocusTo: 'chair',
		show: options => { shown = options; document.body.replaceChildren(options.contentElement!); },
		close: () => log.push('close'),
		onSubmit: (name, elo) => log.push(`${name} ${elo}`),
	});
	assert.equal(shown!.title, 'lobby.botStrengthTitle', 'the title says there is a strength to set');
	assert.equal((shown!.initialFocus as HTMLElement).id, 'bot-name-input');

	const add = shown!.buttons[1].action;
	const box = document.getElementById('bot-strength-input') as HTMLInputElement;
	box.value = '9000';
	void add();
	assert.deepEqual(log, []);
	box.value = '900';
	void add();
	assert.deepEqual(log, ['close', 'undefined 900']);
});
