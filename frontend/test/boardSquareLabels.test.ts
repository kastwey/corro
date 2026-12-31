import test from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/board.js';
import type { GameManager } from '../src/gameManager.js';
import type { Square } from '../src/models.js';
import { installFakeI18next, setupDom } from './helpers/dom.js';

function makeBoard(touch: boolean) {
	setupDom();
	installFakeI18next('en');
	window.matchMedia = media => ({ media, matches: touch && media === '(pointer: coarse)' }) as MediaQueryList;
	const el = document.createElement('div');
	document.body.appendChild(el);
	const squares: Square[] = [
		{ id: 0, name: 'Rest zone', x: 0, y: 0 },
		{ id: 1, name: 'Station', x: 10, y: 5 },
		{ id: 2, name: 'Interior', x: 5, y: 5 },
	];
	const board = new Board(el, 11, () => [], () => squares, { getFreeParkingPot: () => 0 } as GameManager);
	const button = (index: number) => el.querySelector<HTMLButtonElement>(`[data-index="${index}"]`)!;
	return { board, button };
}

test('touch labels use coordinates, separate the zone from the pot, and leave the visible name unchanged', () => {
	const { board, button } = makeBoard(true);
	const labels = ['Rest zone. Square 1. Jackpot: 200', 'Station. Square 2.', 'Interior. Square 3.'];
	board.render(i => labels[i]);

	assert.equal(button(0).getAttribute('aria-label'), 'Rest zone. Square 1. Jackpot: 200. Top-left corner.');
	assert.equal(button(1).getAttribute('aria-label'), 'Station. Square 2. Middle section of the right edge.');
	assert.equal(button(2).getAttribute('aria-label'), labels[2]);
	assert.equal(button(0).querySelector('.label')?.textContent, 'Rest zone');
});

test('updating and explicitly focusing squares preserves the touch zone without changing cursor speech', () => {
	const { board, button } = makeBoard(true);
	const names = ['Rest zone. Square 1.', 'Station. Square 2.', 'Interior. Square 3.'];
	const heard: string[] = [];
	board.setAnnouncer(text => heard.push(text));
	board.render(i => names[i]);
	board.setActiveIndex(1, false);
	assert.deepEqual(heard, ['Station. Square 2.']);

	names[0] += ' Players: Ana.';
	names[1] += ' Owned by Bert.';
	board.updateLabels();
	assert.equal(button(0).getAttribute('aria-label'), `${names[0]} Top-left corner.`);
	// The one under the cursor too: after a purchase it is mine, and its name is what a finger reads.
	assert.equal(button(1).getAttribute('aria-label'), `${names[1]} Middle section of the right edge.`);
	board.focusSquare(1);
	assert.equal(document.activeElement, button(1));
	assert.equal(button(1).getAttribute('aria-label'), `${names[1]} Middle section of the right edge.`);
	names[1] += ' 1 house.';
	board.updateLabels();
	assert.equal(document.activeElement, button(1));
	assert.equal(button(1).getAttribute('aria-label'), `${names[1]} Middle section of the right edge.`, 'even with the focus on it');
	assert.deepEqual(heard, ['Station. Square 2.']);
});

test('desktop square names stay identical when rendered, updated and explicitly focused', () => {
	const { board, button } = makeBoard(false);
	let suffix = '';
	board.render(i => `Square ${i + 1}.${suffix}`);
	assert.equal(button(0).getAttribute('aria-label'), 'Square 1.');
	board.setActiveIndex(0, false, false);
	suffix = ' Owned by Ana.';
	board.updateLabels();
	assert.equal(button(1).getAttribute('aria-label'), 'Square 2. Owned by Ana.');
	assert.equal(button(0).getAttribute('aria-label'), 'Square 1. Owned by Ana.', 'the cursor alone is not the focus');
	board.focusSquare(0);
	suffix = ' Mortgaged.';
	board.updateLabels();
	assert.equal(button(0).getAttribute('aria-label'), 'Square 1. Owned by Ana.', 'JAWS reads a focused name again when it changes');
	assert.equal(button(1).getAttribute('aria-label'), 'Square 2. Mortgaged.');
});

test('a tap on nothing does not bring the focus back to the board on a touch screen; a square that goes away does', async () => {
	const real = window.matchMedia;
	window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
	const el = document.createElement('div');
	el.tabIndex = 0;
	el.innerHTML = '<button>1</button>';
	document.body.append(el);
	new Board(el, 11, () => [], () => [], {} as never);
	const square = el.querySelector('button')!;
	const lose = async () => {
		square.dispatchEvent(new (globalThis as any).window.FocusEvent('focusout', { bubbles: true }));
		(document.activeElement as HTMLElement | null)?.blur();
		await new Promise(resolve => setTimeout(resolve, 5));
	};
	try {
		await lose();
		assert.notEqual(document.activeElement, el);
		const lost = lose();
		square.remove();
		await lost;
		assert.equal(document.activeElement, el);
	} finally {
		el.remove();
		window.matchMedia = real;
	}
});
