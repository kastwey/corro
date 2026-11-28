// Desktop: a manual-selection ARIA combobox. The textbox keeps DOM focus; arrows move
// the active descendant without committing a game. Touch: a textbox and native buttons
// reachable by swipe or Tab. Both show the count immediately and speak it after a pause.

import { prefersTouchInteraction } from './browserCapabilities.js';

export interface ComboBoxItem {
	readonly id: string;
	readonly label: string;
}

export interface ComboBoxOptions {
	/** The field. Must already carry role="combobox" and point at the listbox. */
	input: HTMLInputElement;
	/** The listbox element. Its options are built here. */
	listbox: HTMLElement;
	/** The count on screen: updated the moment the filter changes, and aria-hidden. */
	visualStatus: HTMLElement | null;
	/** The count for a screen reader: a live region, updated only once typing stops. */
	liveStatus: HTMLElement | null;
	/** "3 results found" / "No results" — the caller owns the words and their plurals. */
	describeResults: (count: number) => string;
	/** Fired when the reader picks something, and when a re-render invalidates the choice. */
	onSelect?: (item: ComboBoxItem | null) => void;
	/** Sorting language. Alphabetical means alphabetical for the reader, not for ASCII. */
	locale?: string;
	announceDelayMs?: number;
	/** Test seams, so the debounce can be driven without waiting in real time. */
	schedule?: (callback: () => void, ms: number) => number;
	cancel?: (handle: number) => void;
}

/** Long enough to cover the gap between keystrokes, short enough to feel like an answer. */
const ANNOUNCE_DELAY_MS = 500;

/** Case- and accent-insensitive, because "Espana" must find "España". */
export function normalizeForSearch(value: string): string {
	return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

/** The items whose label contains the query. An empty query matches everything. */
export function filterItems(
	items: readonly ComboBoxItem[],
	query: string,
): ComboBoxItem[] {
	const needle = normalizeForSearch(query);
	if (!needle) return [...items];
	return items.filter(item => normalizeForSearch(item.label).includes(needle));
}

/** Alphabetical in the reader's language: localeCompare, not code-point order. */
export function sortItems(items: readonly ComboBoxItem[], locale: string): ComboBoxItem[] {
	return [...items].sort((a, b) => a.label.localeCompare(b.label, locale));
}

export class ComboBox {
	private items: ComboBoxItem[] = [];
	private visible: ComboBoxItem[] = [];
	/**
	 * What the reader is SEARCHING for, which is not the same as what the field says. After a
	 * choice the field holds the game's name, and filtering by that would leave one item on
	 * screen — which reads as "there is only one" rather than "this is the one you picked".
	 * The query is only ever set by typing.
	 */
	private query = '';
	private selectedId: string | null = null;
	private activeIndex = -1;
	private announceHandle: number | null = null;
	private readonly optionIdPrefix: string;
	private readonly touchOptions: boolean;
	private open: boolean;

	constructor(private readonly options: ComboBoxOptions) {
		this.optionIdPrefix = `${options.listbox.id || 'combo'}-option`;
		const { input, listbox } = options;
		this.touchOptions = prefersTouchInteraction(input.ownerDocument);
		this.open = this.touchOptions;
		if (this.touchOptions) {
			// These are ordinary sequential controls, not options in an ARIA combobox popup.
			for (const attribute of ['role', 'aria-autocomplete', 'aria-expanded', 'aria-controls']) input.removeAttribute(attribute);
			listbox.setAttribute('role', 'list'); // Safari can drop native list semantics with list-style: none.
			listbox.removeAttribute('tabindex');
			listbox.classList.add('combo-listbox--touch');
			listbox.addEventListener('keydown', event => this.onTouchOptionKeyDown(event));
			listbox.addEventListener('focusout', event => this.onFocusOut(event));
		} else {
			// Prevent browser auto-tabbing into the scroll container on the desktop path.
			listbox.tabIndex = -1;
			// Pointer selection must not blur the textbox and dismiss the popup before click.
			listbox.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
		}
		input.addEventListener('input', () => this.onInput());
		input.addEventListener('focus', () => { if (this.query === '') input.select(); });
		input.addEventListener('focusout', event => this.onFocusOut(event));
		input.addEventListener('click', () => {
			if (!this.open && this.query === '') input.select();
			this.reopen();
		});
		input.addEventListener('keydown', event => this.onInputKeyDown(event));
		listbox.addEventListener('click', event => this.onOptionClick(event));
	}

	/**
	 * Replace the catalogue. The list is sorted here rather than by the caller so every combobox
	 * is ordered the same way, and a selection that survives the change is kept — re-rendering
	 * because a language arrived must not silently pick a different game.
	 */
	setItems(items: readonly ComboBoxItem[]): void {
		this.items = sortItems(items, this.options.locale ?? document.documentElement.lang ?? 'en');
		if (this.selectedId && !this.items.some(item => item.id === this.selectedId)) {
			this.selectedId = null;
			this.options.onSelect?.(null);
		}
		if (this.query === '') this.options.input.value = this.confirmedLabel();
		this.clearAnnouncement();
		this.render({ announce: false });
	}

	/** The chosen item's id, or null while nothing is chosen. */
	get value(): string | null {
		return this.selectedId;
	}

	/**
	 * Choose an item programmatically (restoring a saved choice, or defaulting to the first). The
	 * field shows its name and the SEARCH is cleared, because a field showing "Tundra" that is also
	 * filtering by "Tundra" is a trap: the reader sees one item and assumes there is only one.
	 */
	setValue(id: string | null, options: { notify?: boolean } = {}): void {
		const item = this.items.find(candidate => candidate.id === id) ?? null;
		this.selectedId = item?.id ?? null;
		if (!this.touchOptions) this.open = false;
		this.restoreConfirmedValue();
		if (options.notify !== false) this.options.onSelect?.(item);
	}

	/** The items currently on offer, in the order they are shown. Exposed for tests. */
	get visibleItems(): readonly ComboBoxItem[] {
		return this.visible;
	}

	private onInput(): void {
		this.query = this.options.input.value;
		this.open = true;
		this.clearAnnouncement();
		this.render({ announce: true });
	}

	private reopen(): void {
		if (this.open) return;
		this.open = true;
		this.render({ announce: false });
	}

	private confirmedLabel(): string {
		return this.items.find(item => item.id === this.selectedId)?.label ?? '';
	}

	private restoreConfirmedValue(): void {
		this.options.input.value = this.confirmedLabel();
		this.query = '';
		this.clearAnnouncement();
		this.render({ announce: false });
	}

	private cancelSearch(): void {
		this.open = false;
		this.restoreConfirmedValue();
	}

	private onFocusOut(event: FocusEvent): void {
		const next = event.relatedTarget;
		if (this.touchOptions) {
			// Tab from the field into the buttons is still inside this search. A touch
			// activation can also arrive as a click without a focusable related target.
			if (next instanceof Node && !this.options.listbox.contains(next) && next !== this.options.input) {
				this.clearAnnouncement();
			}
		} else if (this.open) {
			this.cancelSearch();
		}
	}

	private onInputKeyDown(event: KeyboardEvent): void {
		if (event.isComposing) return;
		if (this.activeIndex >= 0 && (event.key === 'Home' || event.key === 'End'
			|| event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
			this.setActiveIndex(-1); // Native caret movement/selection continues in the field.
		}
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp': {
				event.preventDefault();
				this.reopen();
				const down = event.key === 'ArrowDown';
				if (this.touchOptions) {
					const selected = this.visible.findIndex(item => item.id === this.selectedId);
					this.focusTouchOption(down ? Math.max(0, selected) : this.visible.length - 1);
				} else {
					const index = this.activeIndex < 0 ? (down ? 0 : this.visible.length - 1)
						: this.activeIndex + (down ? 1 : -1);
					this.setActiveIndex(index);
				}
				break;
			}
			case 'Enter':
				// Do not submit the enclosing form from its search field. An exact single
				// search result can still be confirmed directly, without an extra arrow press.
				event.preventDefault();
				if (this.activeIndex >= 0) this.choose(this.visible[this.activeIndex]);
				else if (this.open && this.visible.length === 1 && (this.touchOptions || this.query !== '')) this.choose(this.visible[0]);
				break;
			case 'Escape':
				if (!this.open) break;
				event.preventDefault();
				this.cancelSearch();
				this.options.input.select();
				break;
		}
	}

	private onTouchOptionKeyDown(event: KeyboardEvent): void {
		if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
		const options = this.optionElements();
		const index = options.indexOf(this.options.input.ownerDocument.activeElement as HTMLElement);
		if (index < 0) return;

		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				// Past the end is back to the field: the list hangs off it, so it is where you
				// come back to rather than a wall.
				if (index === options.length - 1) this.options.input.focus();
				else this.focusTouchOption(index + 1);
				return;
			case 'ArrowUp':
				event.preventDefault();
				if (index === 0) this.options.input.focus();
				else this.focusTouchOption(index - 1);
				return;
			case 'Home':
				event.preventDefault();
				this.focusTouchOption(0);
				return;
			case 'End':
				event.preventDefault();
				this.focusTouchOption(options.length - 1);
				return;
			case 'Enter':
			case ' ':
			case 'Tab':
				// Use native activation and sequential navigation on the result buttons.
				return;
			case 'Escape':
				event.preventDefault();
				this.options.input.focus();
				this.cancelSearch();
				this.options.input.select();
				return;
			case 'Backspace':
			case 'Delete':
				// Correcting the search from inside the list, without having to know you must
				// travel back to the field first.
				event.preventDefault();
				this.editFromList(current => current.slice(0, -1));
				return;
		}

		if (event.key.length === 1) {
			event.preventDefault();
			this.editFromList(current => current + event.key);
		}
	}

	private onOptionClick(event: MouseEvent): void {
		const option = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-item-id]');
		if (!option) return;
		const item = this.visible.find(candidate => candidate.id === option.dataset.itemId);
		if (item) this.choose(item);
	}

	/**
	 * Hand the keystroke to the field, where it belongs, and let the filter follow.
	 *
	 * The edit continues the SEARCH, not the text on screen. After a choice the field holds the
	 * game's name, and appending to that ("Carrera Galácticas" + "s") searches for something
	 * nobody asked for and finds nothing — whereas typing a letter while looking at the list
	 * plainly means "start looking for this".
	 */
	private editFromList(edit: (current: string) => string): void {
		const input = this.options.input;
		input.value = edit(this.query);
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
		this.onInput();
	}

	private choose(item: ComboBoxItem | undefined): void {
		if (!item) return;
		this.open = false;
		this.setValue(item.id);
		const { input } = this.options;
		input.focus();
		if (!this.touchOptions) input.setSelectionRange(input.value.length, input.value.length);
	}

	private focusTouchOption(index: number): void {
		const options = this.optionElements();
		options[index]?.focus();
	}

	private setActiveIndex(index: number): void {
		const { input } = this.options;
		const options = this.optionElements();
		options[this.activeIndex]?.setAttribute('aria-selected', 'false');
		const active = options[index];
		this.activeIndex = active ? index : -1;
		if (!active) {
			input.removeAttribute('aria-activedescendant');
			return;
		}
		active.setAttribute('aria-selected', 'true');
		input.setAttribute('aria-activedescendant', active.id);
		// The browser only scrolls DOM focus into view, not the active descendant.
		active.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
	}

	private optionElements(): HTMLElement[] {
		return Array.from(this.options.listbox.querySelectorAll<HTMLElement>('[data-item-id]'));
	}

	private render(options: { announce: boolean }): void {
		this.visible = filterItems(this.items, this.query);

		const { input, listbox, visualStatus } = this.options;
		this.activeIndex = -1;
		input.removeAttribute('aria-activedescendant');
		listbox.replaceChildren(...this.visible.map((item, index) => {
			const row = document.createElement('li');
			const button = this.touchOptions ? document.createElement('button') : null;
			const option = button ?? row;
			option.id = `${this.optionIdPrefix}-${index}`;
			option.className = 'combo-option';
			option.dataset.itemId = item.id;
			option.textContent = item.label;
			if (button) {
				button.type = 'button';
				if (item.id === this.selectedId) button.setAttribute('aria-current', 'true');
				row.appendChild(button);
			} else {
				option.setAttribute('role', 'option');
				option.setAttribute('aria-selected', 'false');
			}
			return row;
		}));

		listbox.hidden = !this.open || this.visible.length === 0;
		if (!this.touchOptions) input.setAttribute('aria-expanded', String(!listbox.hidden));

		const described = this.options.describeResults(this.visible.length);
		if (visualStatus) {
			visualStatus.hidden = !this.open;
			visualStatus.textContent = described;
		}
		if (options.announce) this.scheduleAnnouncement(described);
	}

	private clearAnnouncement(): void {
		if (this.announceHandle !== null) {
			const cancel = this.options.cancel ?? ((handle: number) => window.clearTimeout(handle));
			cancel(this.announceHandle);
			this.announceHandle = null;
		}
		if (this.options.liveStatus) this.options.liveStatus.textContent = '';
	}

	/**
	 * Speak the count once the typing stops. Every keystroke cancels the pending one, so a
	 * four-letter search is one announcement rather than four — the reader hears the answer, not
	 * the search being carried out.
	 */
	private scheduleAnnouncement(text: string): void {
		const schedule = this.options.schedule
			?? ((callback: () => void, ms: number) => window.setTimeout(callback, ms));

		this.announceHandle = schedule(() => {
			this.announceHandle = null;
			if (this.options.liveStatus) this.options.liveStatus.textContent = text;
		}, this.options.announceDelayMs ?? ANNOUNCE_DELAY_MS);
	}
}
