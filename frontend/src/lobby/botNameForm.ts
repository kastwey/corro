import type { DialogOptions } from '../dialogManager.js';
import type { BotStrengthRange } from './botSetup.js';

/**
 * The "add a bot" name form, split out so it can be exercised without spinning up the
 * whole lobby. Adding a bot asks for its NAME first: type one, roll the hat for a silly
 * road-trip name, or leave it empty and let the server fall back to a plain "Bot N".
 *
 * Both Enter in the name box and the dialog's Add button run the SAME `submit` — Enter
 * saves a trip to the button. Closing the dialog is the caller's job (it owns the dialog),
 * so `onSubmit` fires with the trimmed name (or `undefined` when left blank).
 *
 * A family whose bots play at a chosen strength adds one more field, the ELO. It starts on a
 * usable value, so Enter in the name box still seats a bot, and a value the bot cannot play at
 * keeps the dialog open with the reason beside the field — never quietly corrected.
 */
export interface BotNameFormOptions {
	/** Translation lookup (key → label). */
	t: (key: string, vars?: Record<string, unknown>) => string;
	/** The strengths on offer; absent or null leaves the field out altogether. */
	strength?: BotStrengthRange | null;
	/** The strength to start on (default: the range's own default). */
	initialStrength?: number;
	/** Roll a fresh random name, given whatever is currently typed. */
	rollName: (current: string) => string;
	/** Called with the chosen name, or `undefined` when the box is left blank, and with the
	 *  strength when this family has one. */
	onSubmit: (name: string | undefined, elo?: number) => void;
}

export interface BotNameForm {
	content: HTMLElement;
	input: HTMLInputElement;
	/** The strength box, for a family that has one. */
	strengthInput: HTMLInputElement | null;
	/** Read + trim the box and hand the result to `onSubmit`. */
	submit: () => void;
}

/** Why a typed strength cannot be used, or null when it can. */
export function botStrengthIssue(value: string, range: BotStrengthRange): 'range' | 'step' | null {
	const elo = value.trim() === '' ? NaN : Number(value);
	if (!Number.isFinite(elo) || elo < range.min || elo > range.max) return 'range';
	return Number.isInteger((elo - range.min) / range.step) ? null : 'step';
}

/**
 * Ask for the bot's name in a dialog and add it. Shared by the two places a host can seat one —
 * the table's own page and the lobby's waiting room — so the keyboard contract is written once:
 * Enter or the Add button submit the same value, Cancel closes, and focus returns to the chair
 * that was activated (passed explicitly, because a screen-reader activation may leave no DOM
 * focus on it).
 */
export function promptForBotName(opts: BotNameFormOptions & {
	/** The chair to return focus to when the dialog closes. */
	returnFocusTo: string;
	show: (options: DialogOptions) => void;
	close: () => void;
}): void {
	const { content, input, submit } = buildBotNameForm({
		t: opts.t,
		rollName: opts.rollName,
		strength: opts.strength,
		initialStrength: opts.initialStrength,
		onSubmit: (name, elo) => {
			opts.close();
			opts.onSubmit(name, elo);
		},
	});

	opts.show({
		title: opts.t(opts.strength ? 'lobby.botStrengthTitle' : 'lobby.botNameTitle'),
		contentElement: content,
		describeContent: false,
		initialFocus: input,
		plainButtons: true,
		className: 'dialog-bot-name',
		returnFocusTo: opts.returnFocusTo,
		buttons: [
			{ label: 'Cancel', i18nKey: 'common.cancel', variant: 'secondary', action: opts.close },
			{ label: 'Add', i18nKey: 'lobby.botNameAdd', variant: 'primary', action: submit },
		],
	});
}

export function buildBotNameForm(opts: BotNameFormOptions): BotNameForm {
	const { t, rollName, onSubmit } = opts;

	const content = document.createElement('div');
	content.className = 'bot-name-form';

	const label = document.createElement('label');
	label.setAttribute('for', 'bot-name-input');
	label.textContent = t('lobby.botNameLabel');
	content.appendChild(label);

	const input = document.createElement('input');
	input.type = 'text';
	input.id = 'bot-name-input';
	input.maxLength = 24;
	content.appendChild(input);

	const strength = opts.strength ? buildStrengthField(opts.strength, opts.initialStrength, t) : null;

	const submit = (): void => {
		if (strength && !strength.validate()) return;
		const name = input.value.trim();
		if (strength) onSubmit(name || undefined, Number(strength.input.value));
		else onSubmit(name || undefined);
	};

	// Enter in either box adds the bot straight away — no trip to the button.
	for (const box of [input, strength?.input]) {
		box?.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				submit();
			}
		});
	}

	const roll = document.createElement('button');
	roll.type = 'button';
	roll.id = 'bot-name-random';
	roll.className = 'secondary-button';
	roll.textContent = t('lobby.botNameRandom');
	roll.addEventListener('click', () => {
		input.value = rollName(input.value);
		input.focus();
	});
	content.appendChild(roll);
	if (strength) content.append(...strength.elements);

	return { content, input, strengthInput: strength?.input ?? null, submit };
}

/**
 * The strength box, its explanation and the place its refusal is written. A number box rather than
 * a list of levels because the host is choosing an ELO, and the hint says what the numbers mean.
 */
function buildStrengthField(
	range: BotStrengthRange,
	initial: number | undefined,
	t: BotNameFormOptions['t'],
): { elements: HTMLElement[]; input: HTMLInputElement; validate: () => boolean } {
	const label = document.createElement('label');
	label.setAttribute('for', 'bot-strength-input');
	label.textContent = t('lobby.botStrengthLabel');

	const input = document.createElement('input');
	input.type = 'number';
	input.id = 'bot-strength-input';
	input.inputMode = 'numeric';
	input.min = String(range.min);
	input.max = String(range.max);
	input.step = String(range.step);
	input.value = String(initial ?? range.default);
	input.setAttribute('aria-describedby', 'bot-strength-hint');

	const hint = document.createElement('p');
	hint.id = 'bot-strength-hint';
	hint.textContent = t('lobby.botStrengthHint', {
		min: range.min, max: range.max, step: range.step, approximateBelow: range.approximateBelow,
	});

	// An alert, because Enter leaves the focus where it already was and moving it says nothing.
	const error = document.createElement('p');
	error.id = 'bot-strength-error';
	error.className = 'bot-name-form__error';
	error.setAttribute('role', 'alert');
	error.hidden = true;

	const setError = (message: string): void => {
		error.hidden = !message;
		error.textContent = message;
		if (message) input.setAttribute('aria-invalid', 'true');
		else input.removeAttribute('aria-invalid');
		// The refusal first: it is the part that is new to somebody coming back to the box.
		input.setAttribute('aria-describedby',
			message ? 'bot-strength-error bot-strength-hint' : 'bot-strength-hint');
	};
	// A corrected value is not wrong until it is submitted again.
	input.addEventListener('input', () => setError(''));

	const validate = (): boolean => {
		const issue = botStrengthIssue(input.value, range);
		if (!issue) return true;
		if (issue === 'step') {
			const lower = range.min + Math.floor((Number(input.value) - range.min) / range.step) * range.step;
			setError(t('lobby.botStrengthStep', {
				step: range.step, lower, upper: Math.min(lower + range.step, range.max),
			}));
		} else {
			setError(t('lobby.botStrengthRange', { min: range.min, max: range.max }));
		}
		input.focus();
		input.select();
		return false;
	};

	return { elements: [label, input, error, hint], input, validate };
}
