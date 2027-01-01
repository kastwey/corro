/**
 * The create-game form. Everything on it follows the STAGED package — a shipped board chosen in
 * the picker or a custom upload: its tokens, seats, sides, rules, table sizes and word decks.
 */
import {
	TokenKey, CreateGameRequest, GameSettings, HouseRuleDef, PackageUploadResponse, ShippedBoard,
} from '../models.js';
import { gameClient } from '../gameClient.js';
import { i18nBinder } from '../i18nBinder.js';
import {
	renderHouseRules, readHouseRuleValues, syncHouseRuleVisibility, watchHouseRuleVisibility,
	requiredTeamCountUnder, houseRuleDefaults, syncSeatingWithPlayerCount, bounceLockedChoice,
} from '../houseRules.js';
import { dialogManager } from '../dialogManager.js';
import { makeInFlightGuard } from '../inFlightGuard.js';
import { renderTokenSelector } from './tokens.js';
import { renderSeatSelector, renderSideSelector } from './seats.js';
import { familySideRule } from '../familyTraits.js';
import { LatestOnly } from './latestOnly.js';
import { setPackageTokens } from '../tokenIcons.js';
import { ComboBox } from '../comboBox.js';
import { applyRuleSettings, readRuleSettings } from './ruleFields.js';
import { chooseContentLanguage, fillContentLanguageSelect } from './contentLanguage.js';
import { playerCountChoices, teamCountChoices } from './tableSizes.js';
import {
	t, showLoading, showError, getElement, getInputValue, getSelectedRadio,
	pickPackageName, syncSelectOptions, type SelectOption,
} from './ui.js';

/** What the create form needs from the rest of the lobby. */
export interface CreateGameFormDeps {
	/** Say something through the lobby's spoken region. */
	announce(text: string): void;
}

export class CreateGameForm {
	/** The shipped boards offered in the picker (engine boards served as packages). */
	private shippedBoards: ShippedBoard[] = [];
	/** The staged package for this game (a shipped board OR a custom upload) — always set once ready. */
	private uploadedPackage: PackageUploadResponse | null = null;
	/** Serialises board staging so a superseded selection's late result never overwrites the current one. */
	private staging = new LatestOnly();
	/** The package operation Create must wait for. A user can select a board and submit before its
	 *  POST+i18n chain settles; reading uploadedPackage earlier created the PREVIOUS game instead. */
	private pendingPackageStage: Promise<void> = Promise.resolve();
	/** The game picker. Owns the catalogue, its ordering and its filtering. */
	private boardPicker: ComboBox | null = null;
	/** An accepted board notice whose create request is still travelling, so a repeat activation
	 *  in the window the confirmation leaves behind never creates the table twice (see inFlightGuard). */
	private readonly createCommands = makeInFlightGuard();

	constructor(private readonly deps: CreateGameFormDeps) {}

	/** Wire the form's own controls. Nothing here waits on the network. */
	setup(): void {
		this.setupBoardUpload();
		this.setupCreateGameForm();
	}

	/** The staged package, or null while one is still on its way. */
	get stagedPackage(): PackageUploadResponse | null {
		return this.uploadedPackage;
	}

	/** The shipped boards on offer right now. */
	get boards(): readonly ShippedBoard[] {
		return this.shippedBoards;
	}

	/** Replace the boards on offer (an unlock code revealed more) and repaint the picker. */
	showBoards(boards: ShippedBoard[]): void {
		this.shippedBoards = boards;
		this.renderBoardSelector();
	}

	async fetchLobbyOptions(): Promise<void> {
		try {
			this.shippedBoards = await gameClient.getShippedBoards();
			this.renderBoardSelector();
			this.renderAllTokenSelectors();
			// Stage the initially-selected shipped board so the lobby has a valid package from the
			// start (its rules + tokens fill the panel), exactly as if it had been uploaded.
			// Nothing is chosen on a fresh lobby, so the first game in the sorted list becomes the
			// default — and choosing it through the picker keeps the field, the list's selected
			// mark and the staged package all saying the same thing.
			const first = this.selectedBoardId() ?? this.boardPicker?.visibleItems[0]?.id;
			if (first) await this.trackPackageStage(this.stageSelectedBoard(first));
		} catch (error) {
			console.error('Error fetching lobby options:', error);
		}
	}

	private setupCreateGameForm(): void {
		const form = getElement('create-form');
		const btn = getElement('create-button');
		const handler = async (e: Event) => { e.preventDefault(); await this.createGame(); };
		form?.addEventListener('submit', handler);
		btn?.addEventListener('click', handler);
		// The seating follows the CHOSEN player count (a count that cannot split into teams is
		// seated without them), and the valid team counts follow both: refresh them together.
		getElement<HTMLSelectElement>('max-players')?.addEventListener('change', () => {
			if (this.uploadedPackage) this.syncSeating(this.uploadedPackage, { speak: true });
		});
		// A board whose team requirement hangs on one of its own house rules (Forbidden Words,
		// "everyone for themselves") changes shape when that rule is flipped: whether there are
		// teams to count at all is re-offered on the spot. An option the player count has locked
		// is bounced back, and the reason is spoken — the browser already moved the radio.
		getElement('package-rules')?.addEventListener('change', event => {
			const pkg = this.uploadedPackage;
			const panel = getElement('package-rules');
			if (!pkg || !panel) return;
			const bounced = bounceLockedChoice(panel, event.target);
			if (bounced !== null) {
				if (bounced) this.deps.announce(bounced);
				return;
			}
			const rule = (event.target as HTMLElement | null)?.dataset?.ruleId;
			if (rule && rule === pkg.teamsWaivedWhen?.rule) this.renderTeamCountOptions(pkg);
		});
	}

	/** Wires the .corro upload control: upload on file pick; a Remove button clears it. */
	private setupBoardUpload(): void {
		const input = getElement<HTMLInputElement>('board-upload');
		input?.addEventListener('change', () => {
			const file = input.files?.[0];
			if (file) void this.trackPackageStage(this.uploadSelectedPackage(file));
		});
		getElement('board-upload-remove')?.addEventListener('click', () => this.clearUploadedPackage());
	}

	/** Record the newest package operation. Create waits until this exact chain — including any
	 *  fallback stage it starts — is the last one still pending. */
	private trackPackageStage(stage: Promise<void>): Promise<void> {
		this.pendingPackageStage = stage;
		return stage;
	}

	private async waitForPackageStage(): Promise<void> {
		for (;;) {
			const pending = this.pendingPackageStage;
			await pending;
			if (pending === this.pendingPackageStage) return;
		}
	}

	/**
	 * Swaps the UI between the built-in board picker and the "uploaded board" state: with a package
	 * active the picker is hidden (no stale "Spain" showing) and replaced by the uploaded-board
	 * name plus a Remove button; without one, the picker is shown again.
	 */
	private setUploadedPackageActive(active: boolean): void {
		getElement('board-selector-group')?.classList.toggle('hidden', active);
		getElement('board-uploaded-group')?.classList.toggle('hidden', !active);
		getElement('board-upload-remove')?.classList.toggle('hidden', !active);
	}

	/**
	 * Applies a freshly-staged package (shipped or uploaded) to the lobby: merge its i18n, offer its
	 * tokens, and fill the rules panel from its declarations (or its defaults). Shared by the
	 * shipped-board picker and the upload control so both drive the identical package flow.
	 */
	private async applyStagedPackage(pkg: PackageUploadResponse, ticket?: number): Promise<void> {
		// Merge the package's i18n so its rule names (and other keys) resolve here in the lobby.
		await i18nBinder.loadPackageResources(pkg.token);
				// A newer board selection may have superseded this one while the i18n loaded: stop so a
		// stale default can't overwrite the chosen board's tokens/rules (see LatestOnly).
		if (ticket !== undefined && !this.staging.isCurrent(ticket)) return;
		this.uploadedPackage = pkg;
		// Offer the package's own tokens (if any); empty falls back to the built-in set.
		setPackageTokens(pkg.tokens);
		this.renderAllTokenSelectors();
		// A race board also offers its seats (squadron colours): the host picks theirs here;
		// joiners pick from the remaining ones. Hidden (and never submitted) for property.
		const seatFieldset = getElement('seat-fieldset');
		const seatList = getElement('seat-list');
		const raceSeats = pkg.seats ?? [];
		seatFieldset?.classList.toggle('hidden', raceSeats.length === 0);
		if (seatList && raceSeats.length > 0) renderSeatSelector(seatList, raceSeats, t);
		// Classic pairs need two teams of two on opposite seats: exactly a 4-seat board.
		const teamsGroup = getElement('teams-group');
		teamsGroup?.classList.toggle('hidden', raceSeats.length !== 4);
		const teamsBox = getElement<HTMLInputElement>('race-teams');
		if (teamsBox) teamsBox.checked = false;
		// Forbidden Words exposes each real word deck as one shared match-language choice.
		this.renderCreateContentLanguages(pkg, i18nBinder.getCurrentLanguage());
		// Where the sides ARE the seats, the host picks a colour and nobody picks a piece.
		const sideRule = this.renderSideChoice(pkg);
		// Reset any previous board's dynamic rules, then render this board's. The colour has just
		// been asked for in the host's own terms, so the rule behind it is not asked again.
		const formRules = (pkg.houseRules ?? []).filter(rule => rule !== sideRule);
		const pkgRules = getElement('package-rules');
		if (pkgRules) { pkgRules.innerHTML = ''; pkgRules.classList.add('hidden'); }
		const details = getElement<HTMLDetailsElement>('rules-details');
		details?.classList.remove('rules-details--package');
		details?.classList.remove('hidden');
		if (formRules.length > 0) {
			this.renderPackageRules(pkg, formRules);  // the package declares its own rules
		} else if ((pkg.gameType ?? 'property') === 'property') {
			this.applyPackageSettingsToRulesPanel(pkg.settings); // built-in PROPERTY panel fallback
		} else {
			// Another family with no declared rules (e.g. a race board): the built-in fieldsets
			// are property rules and would be nonsense here — hide the whole panel.
			details?.classList.add('hidden');
		}
		// Fill the player-count selector from this board's supported range (min..max). After the
		// rules, on purpose: the seating rule follows the count, and that rule has to be on the
		// form before it can.
		this.renderPlayerCount(pkg);
		// The seating for that count, then the equal-team layouts it leaves.
		this.syncSeating(pkg, { speak: false });
		// Open the rules panel so the host actually sees the board's rules (both the shipped-board
		// picker and the upload land here; previously only the upload path opened it, so a shipped
		// board rendered its rules into a still-collapsed <details> — "nothing showed up inside").
		if (details && !details.classList.contains('hidden')) details.open = true;
	}

	/**
	 * Swaps the piece picker for the colour choice in a family that tells its players apart by
	 * side. Returns the rule the choice stands for, or undefined when the package settles the
	 * colours itself or its players choose a piece.
	 */
	private renderSideChoice(pkg: PackageUploadResponse): HouseRuleDef | undefined {
		const ruleId = familySideRule(pkg.gameType);
		const rule = pkg.houseRules?.find(candidate => candidate.id === ruleId && candidate.editableByHost !== false);
		getElement('token-fieldset')?.classList.toggle('hidden', ruleId !== null);
		getElement('side-fieldset')?.classList.toggle('hidden', !rule);
		const list = getElement('side-list');
		if (rule && list) renderSideSelector(list, rule, t);
		else list?.replaceChildren();
		return rule;
	}

	/** Stages the chosen shipped board and applies it; the picker stays visible (no Remove button). */
	private async selectShippedBoard(id: string): Promise<void> {
		// Arrowing through the picker can stage several boards in quick succession. This status is
		// deliberately outside any live region and aria-hidden: the select already voices each
		// option, so announcing "Loading game board" after every Arrow press only interrupts it.
		const status = getElement('board-loading-status');
		const uploadStatus = getElement('board-upload-status');
		const ticket = this.staging.begin();
		this.uploadedPackage = null;
		getElement('create-form')?.setAttribute('aria-busy', 'true');
		if (uploadStatus) uploadStatus.textContent = '';
		if (status) status.textContent = t('game.loading_board', 'Loading game…');
		try {
			const pkg = await gameClient.stageShippedBoard(id);
			// Superseded by a newer pick while this one staged: drop it so it can't win the race.
			if (!this.staging.isCurrent(ticket)) return;
			await this.applyStagedPackage(pkg, ticket);
			if (!this.staging.isCurrent(ticket)) return;
			if (status) status.textContent = '';
			// A shipped board is the default state: keep the picker, drop the uploaded-board chrome.
			const input = getElement<HTMLInputElement>('board-upload');
			if (input) input.value = '';
			this.setUploadedPackageActive(false);
		} catch (error) {
			if (!this.staging.isCurrent(ticket)) return;
			const message = (error instanceof Error && error.message) ? error.message
				: t('lobby.uploadError', 'Could not load the package');
			if (status) status.textContent = message;
			showError(message);
			console.error('Error staging shipped board:', error);
		} finally {
			if (this.staging.isCurrent(ticket)) getElement('create-form')?.removeAttribute('aria-busy');
		}
	}

	/** Uploads the chosen .corro and pre-fills the rules panel from the package's defaults. */
	private async uploadSelectedPackage(file: File): Promise<void> {
		const status = getElement('board-upload-status');
		const ticket = this.staging.begin();
		this.uploadedPackage = null;
		getElement('create-form')?.setAttribute('aria-busy', 'true');
		if (status) status.textContent = t('lobby.uploading', 'Uploading…');
		try {
			const pkg = await gameClient.uploadPackage(file);
			// A shipped-board pick made while the upload was in flight wins; abandon the upload.
			if (!this.staging.isCurrent(ticket)) return;
			await this.applyStagedPackage(pkg, ticket);
			if (!this.staging.isCurrent(ticket)) return;
			// Replace the board picker with the uploaded-board name; clear the transient status.
			const uploadedName = getElement('board-uploaded-name');
			if (uploadedName) {
				uploadedName.textContent = t('lobby.uploadUsing', 'Uploaded board: {{name}}')
					.replace('{{name}}', this.localizePackageName(pkg.name));
			}
			if (status) status.textContent = '';
			this.setUploadedPackageActive(true);
			// Open the rules panel so the host sees (and can tweak) the package's defaults.
			const details = getElement<HTMLDetailsElement>('rules-details');
			if (details) details.open = true;
		} catch (error) {
			// Surface the server's specific reason ("board must have 40 squares…") when it sent one,
			// so the host knows why the board was rejected; fall back to a generic message.
			const reason = (error instanceof Error && error.message) ? error.message : '';
			const message = reason || t('lobby.uploadError', 'Could not load the package');
			if (status) status.textContent = message;
			showError(message);
			console.error('Error uploading package:', error);
			this.clearUploadedPackage(); // revert to the selected shipped board
		} finally {
			if (this.staging.isCurrent(ticket)) getElement('create-form')?.removeAttribute('aria-busy');
		}
	}

	/** Discards a custom upload and reverts to the shipped board currently chosen in the picker. */
	private clearUploadedPackage(): void {
		const input = getElement<HTMLInputElement>('board-upload');
		if (input) input.value = '';
		const uploadedName = getElement('board-uploaded-name');
		if (uploadedName) uploadedName.textContent = '';
		const id = this.selectedBoardId() ?? this.boardPicker?.visibleItems[0]?.id;
		if (id) void this.trackPackageStage(this.stageSelectedBoard(id));
		else this.setUploadedPackageActive(false);
	}

	/**
	 * The team count a board requires under the host's CURRENT rule choices — read off the rules
	 * panel once it is rendered, off the package defaults before that. The SERVER says which rule
	 * waives the requirement; the lobby only follows it.
	 */
	private requiredTeamCount(pkg: PackageUploadResponse): number | null {
		const panel = getElement('package-rules');
		const values = panel && !panel.classList.contains('hidden')
			? readHouseRuleValues(panel)
			: houseRuleDefaults(pkg.houseRules);
		return requiredTeamCountUnder(pkg, values);
	}

	/**
	 * The count decides the seating, not the other way round. Reported from the first evening a
	 * family of three tried it: the player count offered only even tables until a rule further
	 * down the form was flipped, and nothing on the count said so — with a screen reader that
	 * reads as "three cannot play". Now every size the package seats is offered; a size that
	 * cannot split into teams locks the seating onto the option that needs none, and says why on
	 * the option itself. The change is spoken when the host caused it with the count.
	 */
	private syncSeating(pkg: PackageUploadResponse, options: { speak: boolean }): void {
		const panel = getElement('package-rules');
		const players = Number(getElement<HTMLSelectElement>('max-players')?.value) || pkg.maxPlayers || 0;
		if (panel && pkg.teamsWaivedWhen && pkg.requiredTeamCount) {
			const { forced, changed } = syncSeatingWithPlayerCount(panel, pkg, players, option =>
				i18nBinder.tSync('lobby.seatingForcedByCount', { count: players, option }));
			if (changed) {
				// Which conditional rules apply depends on the value that just moved.
				syncHouseRuleVisibility(panel);
				if (options.speak) {
					this.deps.announce(forced
						? panel.querySelector('#seating-count-hint')?.textContent ?? ''
						: i18nBinder.tSync('lobby.seatingFree', { count: players }));
				}
			}
		}
		this.renderTeamCountOptions(pkg);
	}

	/**
	 * Journey offers optional equal teams. A team-only board (Forbidden Words in teams) requires
	 * exactly its team count, and offers nothing else. Hidden for other families — and for a
	 * team-only board playing without teams — and rebuilt with the chosen player count.
	 */
	private renderTeamCountOptions(pkg: PackageUploadResponse): void {
		const group = getElement('team-count-group');
		const select = getElement<HTMLSelectElement>('team-count');
		if (!group || !select) return;

		const chosen = select.value;
		const players = Number(getElement<HTMLSelectElement>('max-players')?.value) || pkg.maxPlayers || 0;
		const required = this.requiredTeamCount(pkg);
		const counts = teamCountChoices(players, required, pkg.gameType ?? 'property');

		const entries: SelectOption[] = required
			? []
			: [{ value: '0', label: t('lobby.teamsNone') }];
		for (const n of counts) {
			entries.push({
				value: String(n),
				label: t('lobby.teamsOf')
					.replace('{{teams}}', String(n))
					.replace('{{size}}', String(players / n)),
			});
		}
		syncSelectOptions(select, entries);
		// Keep the host's pick when it survives the new player count; else back to "none".
		select.value = counts.includes(Number(chosen)) ? chosen : (required ? String(required) : '0');
		group.classList.toggle('hidden', counts.length === 0);
	}

	/** Populate the create-time word-deck selector. It is visible only when there is an
	 * actual choice, but remains populated for a one-language package so creation submits
	 * that sole valid deck instead of silently borrowing the interface locale. */
	private renderCreateContentLanguages(pkg: PackageUploadResponse, preferred: string): void {
		const group = getElement('content-language-group');
		const select = getElement<HTMLSelectElement>('content-language');
		if (!group || !select) return;

		const languages = pkg.contentLanguages ?? [];
		const selected = chooseContentLanguage(languages, preferred);
		this.fillContentLanguageSelect(select, languages, selected);
		const visible = languages.length > 1;
		group.hidden = !visible;
		group.classList.toggle('hidden', !visible);
	}

	private fillContentLanguageSelect(
		select: HTMLSelectElement,
		languages: readonly string[],
		selected: string,
	): void {
		fillContentLanguageSelect(select, languages, selected, t);
	}

	/**
	 * Fills the player-count selector with this board's supported range (min..max), defaulting to the
	 * maximum. The range is per-board, so the options are rebuilt every time a board is staged.
	 */
	private renderPlayerCount(pkg: PackageUploadResponse): void {
		const select = getElement<HTMLSelectElement>('max-players');
		if (!select) return;
		const min = pkg.minPlayers || 2;
		const max = Math.max(pkg.maxPlayers || 8, min);
		// A team-only board (forbidden: clue-giver vs the opposing monitor) only seats tables that
		// split evenly into its teams, with at least two players each. The SERVER says how many —
		// the lobby no longer guesses which family that is. A board with a house rule that waives
		// its teams offers every size in its range instead, and the seating follows the count
		// (syncSeating): the host picks how many, never a rule first.
		const teams = pkg.teamsWaivedWhen ? 0 : (pkg.requiredTeamCount ?? 0);
		const counts: SelectOption[] = playerCountChoices(min, max, teams).map(n => ({
			value: String(n),
			label: t('lobby.playersOption', '{{count}} players').replace('{{count}}', String(n)),
		}));

		// Only rebuilt when the range genuinely differs — see syncSelectOptions. A board offering
		// the same choices leaves this control completely alone, along with the answer the host
		// may already have given it.
		const rebuilt = syncSelectOptions(select, counts);
		const stillOffered = counts.some(option => option.value === select.value);
		if (rebuilt || !stillOffered) select.value = String(max); // a new range defaults to a full table
	}

	/** Renders the package's declared rules into the panel and hides the built-in fieldsets. */
	private renderPackageRules(pkg: PackageUploadResponse, rules: HouseRuleDef[]): void {
		const container = getElement('package-rules');
		if (!container) return;
		container.innerHTML = renderHouseRules(pkg.ruleGroups ?? [], rules, k => i18nBinder.tSync(k));
		// A rule that belongs to one branch of a choice appears only under that branch.
		syncHouseRuleVisibility(container);
		watchHouseRuleVisibility(container);
		container.classList.remove('hidden');
		getElement('rules-details')?.classList.add('rules-details--package');
	}

	/** Picks the package name in the active UI language, via the pure (tested) helper. */
	private localizePackageName(name: Record<string, string>): string {
		return pickPackageName(name, i18nBinder.getCurrentLanguage());
	}

	/** Mirrors a package's rule defaults into the rules-panel inputs (the host can still tweak them). */
	private applyPackageSettingsToRulesPanel(s: GameSettings): void {
		applyRuleSettings(s,
			(id, value) => { const el = getElement<HTMLInputElement>(id); if (el) el.value = String(value); },
			(id, value) => { const el = getElement<HTMLInputElement>(id); if (el) el.checked = value; });
	}

	/** A shipped board's name in this player's language, or null when it cannot be named. */
	boardNameFor(boardId: string | null): string | null {
		if (!boardId) return null;
		const board = this.shippedBoards.find(b => b.id === boardId);
		return board ? pickPackageName(board.name, i18nBinder.getCurrentLanguage()) : null;
	}

	private async createGame(): Promise<void> {
		// A board selection starts a POST + package-i18n chain. A fast submit must use the NEW
		// package, never the previous staged one (hidden packages made this race easy to hit).
		await this.waitForPackageStage();
		const hostName = getInputValue('host-name');
		const token = getSelectedRadio('#create-form', 'token') as TokenKey | null;

		if (!hostName) return showError(t('lobby.errors.enterName'));
		// Every board is a staged package now (shipped or uploaded); one must be ready.
		if (!this.uploadedPackage) return showError(t('lobby.errors.selectBoard'));
		const sideRule = familySideRule(this.uploadedPackage.gameType);
		if (!token && !sideRule) return showError(t('lobby.errors.selectToken'));

		// A package that declares its own rules sends the host's chosen values; otherwise the
		// built-in rules panel is read into settings.
		const pkgRules = getElement('package-rules');
		const ruleValues = (this.uploadedPackage.houseRules?.length && pkgRules)
			? readHouseRuleValues(pkgRules) : undefined;
		const side = getSelectedRadio('#side-list', 'side');
		if (sideRule && side && ruleValues) ruleValues[sideRule] = side;

		// The player-count selector is populated from the staged board's min..max range.
		const maxPlayers = Number(getElement<HTMLSelectElement>('max-players')?.value) || this.uploadedPackage.maxPlayers || 8;

		// The host's seat pick (race boards only; the fieldset stays hidden for property).
		const hostSeatId = getSelectedRadio('#seat-list', 'seat') ?? undefined;
		// Classic pairs: only offered (and only submitted) for 4-seat race boards.
		// Left UNDEFINED rather than false when unticked: the field is then omitted from the
		// request entirely, which is what tells the server "this board has no classic pairs".
		const raceTeams = getElement<HTMLInputElement>('race-teams')?.checked
			&& !getElement('teams-group')?.classList.contains('hidden')
			? true
			: undefined;

		// Journey team mode: only when the combo is offered and a count is picked.
		const teamCount = (!getElement('team-count-group')?.classList.contains('hidden')
			&& Number(getElement<HTMLSelectElement>('team-count')?.value)) || undefined;

		// A package whose CONTENT is language-split (a word deck, a question deck) needs the host to
		// name one deck for the whole table; every other package just travels with my own locale.
		const interfaceLanguage = i18nBinder.getCurrentLanguage();
		const contentLanguages = this.uploadedPackage.contentLanguages ?? [];
		const language = contentLanguages.length > 0
			? chooseContentLanguage(
				contentLanguages,
				getElement<HTMLSelectElement>('content-language')?.value || interfaceLanguage,
			)
			: interfaceLanguage;
		if (contentLanguages.length > 0 && !language) {
			return showError(t('lobby.errors.selectContentLanguage'));
		}

		const request: CreateGameRequest = {
			hostName, hostToken: sideRule ? undefined : token ?? undefined, language, maxPlayers,
			// `board` is just the display label; the server uses packageToken.
			board: this.localizePackageName(this.uploadedPackage.name),
			packageToken: this.uploadedPackage.token,
			ruleValues,
			hostSeatId,
			raceTeams,
			teamCount,
			settings: this.readGameSettings()
		};

		// A board may carry a create-time NOTICE (a package-authored warning key, e.g. "play this only
		// with blind people"). The engine doesn't know or interpret the text — it resolves the package's
		// key and asks the host to confirm before the game is created. Shown EVERY time, by design.
		const warningKey = this.uploadedPackage.warning;
		if (warningKey) {
			// Accepting the notice creates the game, and the confirmation closes before that
			// request goes out — so a repeat activation on the restored Create button would
			// accept twice and create the table TWICE. One acceptance at a time.
			const key = 'createGame';
			if (this.createCommands.busy(key)) return;
			dialogManager.showConfirm({
				title: t('lobby.boardNotice.title', 'Notice'),
				titleI18nKey: 'lobby.boardNotice.title',
				message: t(warningKey),
				confirmI18nKey: 'lobby.boardNotice.confirm',
				cancelI18nKey: 'common.cancel',
				focusConfirm: true,
				onConfirm: () => this.createCommands.run(key, () => this.submitCreateGame(request)),
			});
			return;
		}

		await this.submitCreateGame(request);
	}

	/** Sends the create-game request. Shared by the direct path and the post-notice confirmation. */
	private async submitCreateGame(request: CreateGameRequest): Promise<void> {
		try {
			showLoading(true);
			await gameClient.createGame(request);
		} catch (error) {
			console.error('Error creating game:', error);
			showError(t('lobby.errors.createGame'));
		} finally {
			showLoading(false);
		}
	}

	/** Reads the optional "Game rules" panel into a GameSettings payload (via the shared rule table). */
	private readGameSettings(): GameSettings {
		return readRuleSettings(
			id => getElement<HTMLInputElement>(id)?.value,
			id => getElement<HTMLInputElement>(id)?.checked ?? false);
	}

	/**
	 * Fill the game picker. The combobox sorts and filters; this only decides what is IN it and
	 * what each game is called in the reader's language.
	 */
	private renderBoardSelector(): void {
		const picker = this.ensureBoardPicker();
		if (!picker) return;
		const lang = i18nBinder.getCurrentLanguage();
		picker.setItems(this.shippedBoards.map(board => ({
			id: board.id,
			label: pickPackageName(board.name, lang),
		})));
	}

	/** Built once, when the create view first needs it. */
	private ensureBoardPicker(): ComboBox | null {
		if (this.boardPicker) return this.boardPicker;
		const input = getElement<HTMLInputElement>('board-selector');
		const listbox = getElement('board-listbox');
		if (!input || !listbox) return null;

		this.boardPicker = new ComboBox({
			input,
			listbox,
			visualStatus: getElement('board-results'),
			liveStatus: getElement('board-results-live'),
			locale: i18nBinder.getCurrentLanguage(),
			describeResults: count => (count === 0
				? t('lobby.boardResultsNone', 'No results')
				: i18nBinder.tSync('lobby.boardResults', { count })),
			// Picking a shipped board stages it (replacing any custom upload) through the same
			// path the uploader uses.
			onSelect: item => {
				if (item) void this.trackPackageStage(this.selectShippedBoard(item.id));
			},
		});
		return this.boardPicker;
	}

	/** The chosen game, or undefined while nothing has been chosen yet. */
	private selectedBoardId(): string | undefined {
		return this.boardPicker?.value ?? undefined;
	}

	/**
	 * Choose a game in the picker and wait for the package it stages. Going through the picker
	 * rather than staging directly is what keeps the field, the list's selected mark and the
	 * staged package from ever disagreeing.
	 */
	private stageSelectedBoard(id: string): Promise<void> {
		this.boardPicker?.setValue(id);
		return this.pendingPackageStage;
	}

	private renderAllTokenSelectors(): void {
		const createContainer = document.querySelector('.token-list:not(#join-token-list)') as HTMLElement;
		if (createContainer) {
			renderTokenSelector(createContainer, t);
		}
	}
}
