// defuse.ts — what happens in the page from a drawn bomb to the question of where to hide it. The
// question comes two seconds later, less than a loaded runner may take between two checks, so the
// page takes the times and the test reads them afterwards.

import { expect, type Page } from './test';

export interface DefuseTimeline {
	/** performance.now() of each moment; 0 when it has not come. */
	announcement: number;
	reveal: number;
	menu: number;
	/** A card was seen leaving the draw pile. */
	flight: boolean;
	/** As the reveal was when it appeared. */
	still: boolean;
	animations: string[];
}

/** Call it before the draw; the function it returns waits for the picker and gives the times. */
export async function watchDefuse(page: Page, line: RegExp): Promise<() => Promise<DefuseTimeline>> {
	await page.evaluate(({ source, flags }) => {
		const timeline: DefuseTimeline = { announcement: 0, reveal: 0, menu: 0, flight: false, still: false, animations: [] };
		const heard = new RegExp(source, flags);
		const sample = () => {
			const now = performance.now();
			const liveText = [...document.querySelectorAll('#sr-live, #sr-live-assertive')]
				.map(node => node.textContent ?? '').join(' ');
			if (!timeline.announcement && heard.test(liveText)) timeline.announcement = now;
			const reveal = document.querySelector('.exploding-reveal--defusing');
			if (!timeline.reveal && reveal) {
				timeline.reveal = now;
				timeline.still = reveal.classList.contains('exploding-reveal--static');
				timeline.animations = ['bomb', 'defuse', 'safe'].map(part =>
					getComputedStyle(reveal.querySelector(`.exploding-reveal__${part}`)!).animationName);
			}
			if (!timeline.menu && document.querySelector('.popup-menu[role="menu"]')) timeline.menu = now;
			if (document.querySelector('.visual-card-flight')) timeline.flight = true;
		};
		const observer = new MutationObserver(sample);
		observer.observe(document.body, { subtree: true, childList: true, characterData: true });
		Object.assign(window, { __defuseTimeline: timeline, __defuseObserver: observer });
	}, { source: line.source, flags: line.flags });

	return async () => {
		await expect(page.locator('.popup-menu[role="menu"]')).toBeVisible();
		return page.evaluate(() => {
			const watched = window as unknown as { __defuseTimeline: DefuseTimeline; __defuseObserver: MutationObserver };
			watched.__defuseObserver.disconnect();
			return watched.__defuseTimeline;
		});
	};
}
