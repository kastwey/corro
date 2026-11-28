import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './helpers/dom.js';
import { ComboBox, filterItems, normalizeForSearch, sortItems } from '../src/comboBox.js';

/**
 * Desktop uses virtual focus; touch uses native result buttons. Neither commits a
 * game while the reader is still exploring suggestions.
 */

setupDom();

const GAMES = [
	{ id: 'uno', label: 'Uno' },
	{ id: 'espana', label: 'España moderna' },
	{ id: 'mine', label: 'La mina' },
	{ id: 'sushi', label: 'Sushi Go' },
];

interface Harness {
	combo: ComboBox;
	input: HTMLInputElement;
	listbox: HTMLElement;
	visual: HTMLElement;
	live: HTMLElement;
	options: () => HTMLElement[];
	labels: () => string[];
	press: (key: string, from?: HTMLElement) => void;
	type: (text: string) => void;
	/** Run the pending debounced announcement, as a real 500 ms pause would. */
	settle: () => void;
	selected: string[];
}

function harness(items = GAMES, touch = false): Harness {
	window.matchMedia = query => ({ matches: touch && query === '(pointer: coarse)' }) as MediaQueryList;
	document.body.innerHTML = `
		<input id="board-selector" role="combobox" aria-expanded="false" aria-controls="board-listbox">
		<ul id="board-listbox" role="listbox"></ul>
		<p id="board-results" aria-hidden="true"></p>
		<p id="board-results-live" role="status" aria-live="polite"></p>`;
	const input = document.getElementById('board-selector') as HTMLInputElement;
	const listbox = document.getElementById('board-listbox') as HTMLElement;
	const visual = document.getElementById('board-results') as HTMLElement;
	const live = document.getElementById('board-results-live') as HTMLElement;
	const selected: string[] = [];

	let pending: (() => void) | null = null;
	const combo = new ComboBox({
		input,
		listbox,
		visualStatus: visual,
		liveStatus: live,
		locale: 'es',
		describeResults: count => (count === 0 ? 'Sin resultados' : `${count} resultados`),
		onSelect: item => selected.push(item?.id ?? '<none>'),
		schedule: callback => { pending = callback; return 1; },
		cancel: () => { pending = null; },
	});
	combo.setItems(items);

	const options = () => Array.from(listbox.querySelectorAll<HTMLElement>('[data-item-id]'));
	const press = (key: string, from?: HTMLElement) => {
		(from ?? (document.activeElement as HTMLElement) ?? input).dispatchEvent(
			new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	};
	return {
		combo, input, listbox, visual, live, options, selected,
		labels: () => options().map(option => option.textContent ?? ''),
		press,
		type: (text: string) => {
			input.value = text;
			input.dispatchEvent(new window.Event('input', { bubbles: true }));
		},
		settle: () => { const run = pending; pending = null; run?.(); },
	};
}

test('the catalogue is alphabetical in the reader language, not in code-point order', () => {
	// "España" sorts under E in Spanish; a naive sort would file it after every ASCII letter.
	assert.deepEqual(
		sortItems(GAMES, 'es').map(item => item.label),
		['España moderna', 'La mina', 'Sushi Go', 'Uno']);
});

test('searching ignores case and accents', () => {
	assert.equal(normalizeForSearch('  España  '), 'espana');
	assert.deepEqual(filterItems(GAMES, 'espana').map(item => item.id), ['espana']);
	assert.deepEqual(filterItems(GAMES, 'ESPAÑA').map(item => item.id), ['espana']);
	assert.deepEqual(filterItems(GAMES, 'go').map(item => item.id), ['sushi']);
	assert.deepEqual(filterItems(GAMES, '').length, GAMES.length, 'no query means everything');
});

test('desktop exploration exposes the active suggestion without changing the confirmed game', () => {
	const h = harness();
	h.combo.setValue('sushi', { notify: false });
	h.input.focus();
	h.press('ArrowDown');
	assert.equal(document.activeElement, h.input);
	assert.equal(h.input.getAttribute('aria-activedescendant'), h.options()[0].id);
	assert.equal(h.options()[0].getAttribute('aria-selected'), 'true');
	assert.equal(h.options()[2].getAttribute('aria-selected'), 'false');
	assert.equal(h.combo.value, 'sushi');
	assert.deepEqual(h.selected, []);
});

test('the full catalogue is available on demand but starts collapsed', () => {
	const h = harness();

	assert.deepEqual(h.labels(), ['España moderna', 'La mina', 'Sushi Go', 'Uno']);
	assert.deepEqual(h.options().map(option => option.tabIndex), [-1, -1, -1, -1]);
	assert.equal(h.input.getAttribute('aria-expanded'), 'false');
	assert.equal(h.listbox.hidden, true);
	assert.equal(h.visual.hidden, true);
	assert.equal(h.listbox.getAttribute('role'), 'listbox');
});

test('Down enters the list at the top; Up jumps straight to its end', () => {
	const h = harness();
	h.input.focus();

	h.press('ArrowDown');
	assert.equal(h.input.getAttribute('aria-activedescendant'), h.options()[0].id);
	assert.equal(h.input.getAttribute('aria-expanded'), 'true');

	h.press('Escape');
	h.press('ArrowUp');
	assert.equal(h.input.getAttribute('aria-activedescendant'), h.options()[3].id);
	assert.equal(document.activeElement, h.input);
});

test('a chosen game filtered out of view does not drag Down away from the top', () => {
	const h = harness();
	h.combo.setValue('uno');
	h.type('s');                          // "Uno" is not among these

	h.input.focus();
	h.press('ArrowDown');

	assert.equal(h.input.getAttribute('aria-activedescendant'), h.options()[0].id);
	assert.deepEqual(h.labels(), ['España moderna', 'Sushi Go']);
});

test('arrows past either end clear virtual focus without closing the popup', () => {
	const h = harness();
	h.input.focus();

	h.press('ArrowDown');
	h.press('ArrowUp');
	assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
	assert.equal(h.input.getAttribute('aria-expanded'), 'true');

	h.press('ArrowUp');           // to the last
	h.press('ArrowDown');
	assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
	assert.equal(document.activeElement, h.input);
});

test('the caret keys clear virtual focus but are not intercepted', () => {
	const h = harness();
	h.input.focus();
	for (const key of ['Home', 'End', 'ArrowLeft', 'ArrowRight']) {
		h.press('ArrowDown');
		const caretKey = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
		h.input.dispatchEvent(caretKey);
		assert.equal(caretKey.defaultPrevented, false);
		assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
		assert.equal(h.options().some(option => option.getAttribute('aria-selected') === 'true'), false);
	}
});

test('typing filters, and the field keeps the whole catalogue when emptied', () => {
	const h = harness();

	h.type('s');
	assert.deepEqual(h.labels(), ['España moderna', 'Sushi Go']);
	h.type('sus');
	assert.deepEqual(h.labels(), ['Sushi Go']);
	h.type('');
	assert.equal(h.labels().length, 4);
});

test('native input clears the active suggestion and replaces its results', () => {
	const h = harness();
	h.input.focus();
	h.press('ArrowDown');
	h.type('s');
	assert.equal(document.activeElement, h.input);
	assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
	assert.equal(h.input.value, 's');
	assert.deepEqual(h.labels(), ['España moderna', 'Sushi Go']);
	h.press('ArrowDown');
	h.type('');
	assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
	assert.equal(h.labels().length, 4);
});

test('choosing an item names it in the field and reports it once', () => {
	const h = harness();
	h.input.focus();
	h.press('ArrowDown');
	h.press('Enter');

	assert.equal(h.combo.value, 'espana');
	assert.equal(h.input.value, 'España moderna');
	assert.equal(document.activeElement, h.input, 'the reader is put back where they can carry on');
	assert.deepEqual(h.selected, ['espana']);
	assert.equal(h.listbox.hidden, true);
	assert.equal(h.input.selectionStart, h.input.value.length);
	assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
	h.press('ArrowDown');
	assert.equal(h.labels().length, 4, 'the confirmed label is not a search filter');
});

test('with one candidate left, Enter in the field takes it — and never submits the form', () => {
	const h = harness();
	h.type('sus');
	const enter = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
	h.input.dispatchEvent(enter);

	assert.equal(enter.defaultPrevented, true, 'Enter must not reach the create form');
	assert.equal(h.combo.value, 'sushi');
});

test('an empty result set is not an expanded popup, whatever is on screen', () => {
	const h = harness();
	h.type('zzzz');

	assert.deepEqual(h.labels(), []);
	assert.equal(h.input.getAttribute('aria-expanded'), 'false');
	assert.equal(h.visual.textContent, 'Sin resultados');
});

// One element cannot be both instant and patient, which is why there are two.
test('the count is shown at once and spoken only once the typing stops', () => {
	const h = harness();

	h.type('s');
	assert.equal(h.visual.textContent, '2 resultados', 'the eye gets it immediately');
	assert.equal(h.live.textContent, '', 'nothing is spoken mid-word');

	h.type('su');
	h.type('sus');
	assert.equal(h.visual.textContent, '1 resultados');
	assert.equal(h.live.textContent, '', 'still nothing: every keystroke pushed it back');

	h.settle();
	assert.equal(h.live.textContent, '1 resultados', 'one announcement for the whole search');
});

test('the visible count is hidden from assistive tech, so it is never said twice', () => {
	const h = harness();
	assert.equal(h.visual.getAttribute('aria-hidden'), 'true');
	assert.equal(h.live.getAttribute('aria-live'), 'polite');
});

test('Escape restores the chosen game, closes the list and cancels a pending count', () => {
	const h = harness();
	h.combo.setValue('uno');
	h.type('sus');
	assert.deepEqual(h.labels(), ['Sushi Go']);

	h.input.focus();
	h.press('Escape');
	assert.equal(h.input.value, 'Uno');
	assert.equal(h.listbox.hidden, true);
	h.settle();
	assert.equal(h.live.textContent, '');
	assert.equal(h.combo.value, 'uno', 'looking around is not choosing');
});

test('leaving an unconfirmed query restores the confirmed name and cancels its count', () => {
	const h = harness();
	h.combo.setValue('uno', { notify: false });
	h.input.focus();
	h.type('sus');
	h.press('ArrowDown');
	const next = document.createElement('button');
	document.body.appendChild(next);
	next.focus();
	h.settle();
	assert.equal(document.activeElement, next);
	assert.equal(h.listbox.hidden, true);
	assert.equal(h.input.value, 'Uno');
	assert.equal(h.live.textContent, '');
	assert.deepEqual(h.selected, []);
});

test('a catalogue that loses the chosen game says so instead of silently picking another', () => {
	const h = harness();
	h.combo.setValue('uno');
	h.selected.length = 0;

	h.combo.setItems([{ id: 'mine', label: 'La mina' }]);

	assert.equal(h.combo.value, null);
	assert.equal(h.input.value, '');
	assert.deepEqual(h.selected, ['<none>']);
});

test('a catalogue refresh removes virtual focus rather than pointing at a different option', () => {
	const h = harness();
	h.input.focus();
	h.press('ArrowDown');
	h.combo.setItems([{ id: 'mine', label: 'La mina' }]);
	assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
	assert.equal(h.options()[0].getAttribute('aria-selected'), 'false');
});

test('Escape clears the active descendant without choosing it', () => {
	const h = harness();
	h.input.focus();
	h.press('ArrowDown');
	h.press('Escape');

	assert.equal(document.activeElement, h.input);
	assert.equal(h.combo.value, null);
	assert.equal(h.input.hasAttribute('aria-activedescendant'), false);
});

test('touch results are native buttons and selection closes the list without a stale result announcement', () => {
	const h = harness(GAMES, true);
	h.combo.setValue('uno', { notify: false });
	assert.equal(h.input.getAttribute('role'), null);
	assert.equal(h.input.hasAttribute('aria-expanded'), false);
	assert.equal(h.input.hasAttribute('aria-controls'), false);
	assert.equal(h.listbox.getAttribute('role'), 'list');
	assert.equal(h.listbox.hidden, false);

	h.type('s');
	assert.deepEqual(h.labels(), ['España moderna', 'Sushi Go']);
	const [first, second] = h.options() as HTMLButtonElement[];
	assert.equal(first.tagName, 'BUTTON');
	assert.equal(first.type, 'button');
	assert.equal(first.tabIndex, 0);
	second.focus();
	second.click();
	h.settle();
	assert.equal(h.live.textContent, '');
	assert.deepEqual(h.selected, ['sushi']);
	assert.equal(h.input.value, 'Sushi Go');
	assert.equal(h.listbox.hidden, true);
	assert.equal(document.activeElement, h.input);

	h.combo.setItems(GAMES);
	assert.equal(h.listbox.hidden, true, 'refreshing the catalogue does not reopen a choice');
	h.input.click();
	assert.equal(h.listbox.hidden, false);
	assert.deepEqual(h.options().filter(button => button.getAttribute('aria-current') === 'true').map(button => button.textContent), ['Sushi Go']);
	h.type('sus');
	h.press('Escape');
	assert.equal(h.listbox.hidden, true);
	assert.equal(h.input.value, 'Sushi Go');
	h.type('mine');
	assert.equal(h.listbox.hidden, true, 'no matching buttons are exposed');
	h.type('mina');
	assert.equal(h.listbox.hidden, false, 'typing reopens matching suggestions');
	assert.deepEqual(h.labels(), ['La mina']);
});
