// touch.ts — what every game owes its player on a phone, for the specs of each kind of game.

import { expect } from './test';
import type { Browser, Locator, Page } from './test';
import { flushAxeAudit } from './axeAudit';
import { captureScreenshot } from './screenshot';
import { expectNoSidewaysScroll } from './reflow';
import { appI18n, createGame, joinGame, newPlayerPage, startGame } from './game';

export const PHONE = { width: 393, height: 727 };
export const labels = appI18n('es').game;

export interface Seats { ana: Page; berto: Page }

export async function startOnPhone(browser: Browser, board: string, options: {
	players?: number;
	/** Two teams, dealt at the table before the match starts. */
	teams?: boolean;
	prepare?: (page: Page) => Promise<void>;
} = {}): Promise<Seats & { others: Page[] }> {
	const ana = await newPlayerPage(browser, 'es-ES', { touch: true, viewport: PHONE });
	await options.prepare?.(ana);
	const rest: Page[] = [];
	const code = await createGame(ana, 'Ana', board, options.teams ? { maxPlayers: options.players, teamCount: 2 } : undefined);
	for (const name of ['Berto', 'Carla', 'Dani'].slice(0, (options.players ?? 2) - 1)) {
		const page = await newPlayerPage(browser, 'es-ES', name === 'Berto' ? { touch: true, viewport: PHONE } : undefined);
		await joinGame(page, code, name);
		rest.push(page);
	}
	if (options.teams) {
		await ana.locator('#table-team-panel .team-panel__shuffle').tap();
		await expect(ana.locator('#table-team-panel .team-box .team-member[data-player-id]')).toHaveCount(options.players!);
	}
	await startGame(ana, [ana, ...rest]);
	return { ana, berto: rest[0], others: rest.slice(1) };
}

/** Whole on screen sideways and big enough to hit, for every match at once. */
export async function expectTargets(controls: Locator, smallest: number): Promise<void> {
	await expect(controls.first()).toBeVisible();
	const wrong = await controls.evaluateAll((elements, min) => elements.flatMap(el => {
		const box = el.getBoundingClientRect();
		const fits = box.width >= min - 0.5 && box.height >= min - 0.5
			&& box.left >= -0.5 && box.right <= document.documentElement.clientWidth + 0.5;
		return fits ? [] : [`${el.getAttribute('aria-label') ?? el.textContent}: ${Math.round(box.left)}, ${Math.round(box.width)}x${Math.round(box.height)}`];
	}), smallest);
	expect(wrong).toEqual([]);
}

/** Neighbouring squares never overlap, so a tap means one square. */
export async function expectApart(squares: Locator): Promise<void> {
	const overlaps = await squares.evaluateAll(elements => {
		const boxes = elements.map(el => ({ el, r: el.getBoundingClientRect(), round: getComputedStyle(el).borderRadius === '50%' }));
		return boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => {
			if (a.round && b.round) {
				const apart = Math.hypot(a.r.left + a.r.width / 2 - b.r.left - b.r.width / 2, a.r.top + a.r.height / 2 - b.r.top - b.r.height / 2);
				return apart < (a.r.width + b.r.width) / 2 - 1;
			}
			return a.r.left < b.r.right - 0.5 && a.r.right > b.r.left + 0.5 && a.r.top < b.r.bottom - 0.5 && a.r.bottom > b.r.top + 0.5;
		}).map(b => `${a.el.id} and ${b.el.id}`));
	});
	expect(overlaps).toEqual([]);
}

export async function reviewThemes(page: Page, testInfo: Parameters<typeof captureScreenshot>[1], name: string): Promise<void> {
	for (const theme of ['dark', 'light']) {
		await page.locator('html').evaluate((html, value) => html.setAttribute('data-theme', value), theme);
		await flushAxeAudit(page);
		await captureScreenshot(page, testInfo, `${name}-${theme}.png`);
	}
}

export const menu = (page: Page) => page.locator('.popup-menu[role="menu"]');
export const entry = (page: Page, name: string) => menu(page).getByRole('menuitem', { name, exact: true });
export const moreActions = (page: Page) => page.locator('#more-game-actions');

/** Sustain a touch on an element, as a long press arrives in iOS: with no contextmenu event. */
export async function hold(target: Locator): Promise<void> {
	await target.scrollIntoViewIfNeeded();
	await target.evaluate(async el => {
		const touch = { bubbles: true, pointerType: 'touch', pointerId: 81, isPrimary: true };
		el.dispatchEvent(new PointerEvent('pointerdown', touch));
		await new Promise(resolve => setTimeout(resolve, 600)); // the length of the press, not a UI wait
		el.dispatchEvent(new PointerEvent('pointerup', touch));
		el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
	});
}

/** The menu is in the page where it is seen: right after what opened it, or last in its row. */
export async function expectBesideOpener(open: Locator, opener: Locator): Promise<void> {
	await expect(open).toBeVisible();
	const from = (await opener.elementHandle())!;
	expect(await open.evaluate((el, from) => {
		const row = from.closest('li');
		return el.previousElementSibling === from || (!!row && el.parentElement === row && el === row.lastElementChild);
	}, from as never), 'a flick from the opener reaches its menu').toBe(true);
	// Over everything, whatever its opener is inside of.
	expect(await open.evaluate(el => [...el.querySelectorAll('button')].every(item => {
		item.scrollIntoView({ block: 'nearest' });
		const { left, top, width, height } = item.getBoundingClientRect();
		return item.contains(document.elementFromPoint(left + width / 2, top + height / 2));
	})), 'nothing covers it').toBe(true);
}

/** What every game owes its player on a phone, from both seats. */
export async function expectPhoneReady({ ana, berto }: Seats, name: string): Promise<void> {
	for (const page of [ana, berto]) {
		await expectNoSidewaysScroll(page, `${name} on a phone`);
		await expectTargets(moreActions(page), 44);
		await expectTargets(page.locator('.player-card__btn:visible, .connection-panel__btn:visible, .action-bar-button:visible'), 44);
	}
	// Out of turn as well: the menu is the way to ask how the game is going.
	await moreActions(berto).tap();
	await expectBesideOpener(menu(berto), moreActions(berto));
	await expectTargets(menu(berto).locator('[role^="menuitem"]'), 44);
	await expect(entry(berto, labels.help_cmd_turn)).toBeVisible();
	await flushAxeAudit(berto);
	await entry(berto, labels.actions.close_menu).tap();
	await expect(menu(berto)).toHaveCount(0);
	await expect(moreActions(berto)).toBeFocused();
}

/** Chromium has no actions rotor. This stands in for a browser with one, to read what it would be
 *  handed; it says nothing about VoiceOver itself. */
export const pretendRotor = (page: Page) => page.addInitScript(() => {
	const linked = new WeakMap<Element, Element[]>();
	// WebKit forgets the actions of what leaves the page, and every link to it, even if it comes back
	// at once: only writing the attribute again links them (AXObjectCache::removeAllRelations).
	const known = new Map<Element, string[]>();
	(window as any).__rotor = known;
	new MutationObserver(records => {
		for (const { type, target, removedNodes } of records) {
			if (type === 'attributes') {
				const ids = (target as Element).getAttribute('aria-actions');
				if (ids) known.set(target as Element, ids.split(' ')); else known.delete(target as Element);
			}
			for (const gone of removedNodes) {
				for (const [owner, ids] of known) {
					if (gone.contains(owner)) known.delete(owner);
					else known.set(owner, ids.filter(id => {
						const button = document.getElementById(id);
						return button && !gone.contains(button);
					}));
				}
			}
		}
	}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-actions'] });
	Object.defineProperty(HTMLElement.prototype, 'ariaActionsElements', {
		configurable: true,
		get(this: Element) { return linked.get(this) ?? []; },
		set(this: Element, value: Element[]) { linked.set(this, value); },
	});
});

/** What the rotor of a card or a square offers, in order. */
export async function rotorOf(thing: Locator): Promise<string[]> {
	await expect(thing).toHaveAttribute('aria-actions', /./);
	return thing.evaluate(el => ((window as any).__rotor.get(el) ?? []).map((id: string) => document.getElementById(id)!.textContent!));
}

/** Press an action as the rotor does: on its button, painted or not. */
export async function pressInRotor(thing: Locator, name: string): Promise<void> {
	await thing.evaluate((el, name) => {
		const buttons = el.getAttribute('aria-actions')!.split(' ').map(id => document.getElementById(id)!);
		buttons.find(button => button.textContent === name)!.click();
	}, name);
}

const nextShake = new WeakMap<Page, { at: number; x: number }>();

/** One shake of the phone, as its motion sensor reports it. */
export function shake(page: Page) {
	const sample = nextShake.get(page) ?? { at: Date.now(), x: 0 };
	nextShake.set(page, { at: sample.at + 1500, x: 40 - sample.x });
	return page.evaluate(({ at, x }) => {
		const now = Date.now;
		const dispatch = (time: number, x: number) => {
			Date.now = () => time;
			window.dispatchEvent(new DeviceMotionEvent('devicemotion', {
				acceleration: { x, y: 0, z: 0 },
			}));
		};
		// Stamp only these synchronous events, independently of browser and runner load.
		try {
			dispatch(at, x);
			dispatch(at + 105, 40 - x);
		} finally {
			Date.now = now;
		}
	}, sample);
}
