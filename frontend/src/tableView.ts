// tableView.ts — the table, on the game page.
//
// A table is the group of people; a match is one game they play (see docs/tables.md). This is
// what the game page shows while no match is running: who is here, the code and link that bring
// someone else, the player's own way back in, the shared deck the table plays with, and — for
// the host — the way to start. It lives on the GAME page, not the lobby, for one reason above
// all: chat and voice are mounted there and must not be torn down between matches. A page
// navigation would drop the LiveKit connection and cut everyone off mid-sentence.
//
// It owns no state of its own. What it shows always comes from an authoritative table document.

import { isApproximateElo } from './chessRules.js';
import { createPlayerIdentity } from './lobby/playerListItem.js';
import { convertTokenToSnakeCase, getTokenName } from './lobby/tokens.js';
import {
	chooseContentLanguage, contentLanguageName, fillContentLanguageSelect,
} from './lobby/contentLanguage.js';
import { familyHasBots } from './familyTraits.js';
import { MentionList } from './mentionList.js';
import { isDraw, winningSide } from './endScreen.js';
import {
	applyHouseRuleValues, readHouseRuleValues, renderHouseRules, syncHouseRuleVisibility,
	watchHouseRuleVisibility, lockSeatingAtTable, bounceLockedChoice,
} from './houseRules.js';
import { RovingToolbar, type ToolbarItem } from './rovingToolbar.js';
import { RovingToolbarList } from './accessibleList.js';
import { reconcileChildren } from './domReconcile.js';
import { prefersTouchInteraction } from './browserCapabilities.js';
import type { GameInfo, GameState, PackageUploadResponse } from './models.js';

export interface TableViewDeps {
	t: (key: string, vars?: Record<string, unknown>) => string;
	/** True when the local player may start the next match and change the shared deck. */
	isHost: () => boolean;
	/** Ask the server to start the next match; rejects with a server error code. */
	start: () => Promise<void>;
	/** Host-only: change the deck the whole table plays with. */
	setContentLanguage?: (language: string) => Promise<void>;
	/** This table's package (rules, pieces), or null when the server cannot produce it. */
	loadRules?: () => Promise<PackageUploadResponse | null>;
	/** Host-only: keep these rule values for the next match. */
	saveRules?: (values: Record<string, boolean | number | string>) => Promise<void>;
	/** Host-only: seat a bot (an empty name lets the server pick one), or send one away. */
	addBot?: () => void;
	removeBot?: (playerId: string) => Promise<void>;
	/** Go back to the lobby, keeping this seat. */
	backToLobby?: () => void;
	/** Give this seat up for good (confirmed by the caller). */
	abandon?: () => void;
	/** Host only: end the table for everyone (confirmed by the caller). */
	deleteTable?: () => void;
	/** Host only: hand the sceptre to another human at this table. */
	makeHost?: (playerId: string) => Promise<void>;
	/** Open the full standings of a finished match (the same end screen it raised). */
	showStandings?: (match: GameState) => void;
	/** Speak a line through the game's own announcer (never a second live region). */
	announce: (text: string) => void;
	/**
	 * Turn a refused server call into the reason it refused, when it carries one. A table that
	 * cannot start because somebody has no team must say THAT, not "it could not be started".
	 */
	explainError?: (error: unknown) => string | null;
	/**
	 * Re-run the standard translation pass over freshly built markup. The rules panel is painted
	 * from the package DEFINITION, which lands before the package's WORDS do, so its labels have
	 * to be re-resolved once those arrive rather than staying frozen as the keys they were built
	 * with.
	 */
	translateDom?: (element: HTMLElement) => void;
	/** Copy text, reporting whether it reached the clipboard. */
	copy?: (text: string, buttonId: string) => Promise<boolean>;
	/** This player's re-entry code for THIS table, or null when they have none saved. */
	rejoinCode?: () => string | null;
	/**
	 * Ask somebody at this table to be friends, addressed by their SEAT. Absent when the local
	 * player is not signed in, which is when there would be nothing to ask with.
	 *
	 * It exists beside the list of who is online because that list is opt-in: somebody who keeps
	 * to themselves there would otherwise be unreachable by the very people they play with.
	 */
	askToBeFriends?: (playerId: string) => Promise<void>;
	/** This player's own seat, so the roster never offers to befriend them to themselves. */
	selfPlayerId?: () => string | null;
	/**
	 * Answer an invitation to ANOTHER table while sitting at this one. Accepting leaves this table
	 * and goes there; declining says no. Absent when the local player has no account.
	 */
	answerInvitation?: (gameId: string, accept: boolean) => Promise<void>;
	/** Ask somebody to this table by public name. Absent when the local player has no account. */
	invite?: (handle: string) => Promise<void>;
	/**
	 * Friends who could actually come: connected, and not already playing. Read when the table is
	 * shown, so nobody has to know a public name by heart to ask a friend.
	 */
	/**
	 * Who could be asked to this table right now: connected, visible to this player, and open to
	 * an invitation. The SERVER decides who qualifies — a client filtering a wider list would be a
	 * second copy of a privacy rule, free to drift from the one that actually refuses.
	 */
	invitablePlayers?: () => Promise<string[]>;
	/** Matching names, spoken when the list narrows. */
	inviteMatchCount?: (count: number) => string;
	/** Let somebody in who asked, or refuse them. */
	answerJoinRequest?: (handle: string, accept: boolean) => Promise<void>;
}

export class TableView {
	private deps: TableViewDeps | null = null;
	/** The invite controls are wired once; the table repaints often. */
	private inviteWired = false;
	/** Who can be asked, as the server last answered it. */
	private invitable: string[] = [];
	private invitePicker: MentionList | null = null;
	private root: HTMLElement | null = null;
	private gameSurface: HTMLElement | null = null;
	private surfaceIntro: HTMLElement | null = null;
	private heading: HTMLElement | null = null;
	private players: HTMLUListElement | null = null;
	/** The roster's keyboard model, built once the list element is known. */
	private playerNav: RovingToolbarList | null = null;
	private code: HTMLElement | null = null;
	private inviteUrl: HTMLElement | null = null;
	private rejoinMount: HTMLElement | null = null;
	private deckGroup: HTMLElement | null = null;
	private deckSelect: HTMLSelectElement | null = null;
	private deckSummary: HTMLElement | null = null;
	private waitingHint: HTMLElement | null = null;
	private copyCodeButton: HTMLButtonElement | null = null;
	private copyLinkButton: HTMLButtonElement | null = null;
	private addBotButton: HTMLButtonElement | null = null;
	/** The table's actions, described per render rather than toggled in the markup. */
	private readonly actions = new RovingToolbar();
	private lastMatchBox: HTMLElement | null = null;
	private lastMatchLine: HTMLElement | null = null;
	private standingsButton: HTMLButtonElement | null = null;
	private lastMatch: GameState | null = null;
	private intro: HTMLElement | null = null;
	/** How many matches this table has finished: the first game is not "another" one. */
	private matchesPlayed = 0;
	private rulesBox: HTMLDetailsElement | null = null;
	private rulesFields: HTMLElement | null = null;
	/** The package whose rules are on screen, so they are fetched and built once per table. */
	private rulesPackageToken: string | null = null;
	/** The staged board behind the rules panel, for what its seating rule may and may not do here. */
	private rulesPackage: PackageUploadResponse | null = null;
	/**
	 * Set while a bot the host just asked for is on its way. The table it comes back in may no
	 * longer offer the chair, so the next render decides where the keyboard goes: another bot if
	 * there is still room, otherwise the thing they were filling the table FOR.
	 */
	private claimFocusAfterSeatingBot = false;
	private starting = false;

	init(deps: TableViewDeps): void {
		this.deps = deps;
		this.root = document.getElementById('table-view');
		this.gameSurface = document.getElementById('game-layout');
		// The keyboard introduction ("focus will move to your hand") describes a game that is not
		// running while the table is up, so it travels with the board rather than staying behind
		// to tell people about a surface that is not there.
		this.surfaceIntro = document.getElementById('game-surface-intro');
		this.heading = document.getElementById('table-heading');
		this.intro = document.getElementById('table-intro');
		this.players = document.getElementById('table-players') as HTMLUListElement | null;
		this.code = document.getElementById('table-code');
		this.inviteUrl = document.getElementById('table-invite-url');
		this.rejoinMount = document.getElementById('table-rejoin-mount');
		this.deckGroup = document.getElementById('table-content-language-group');
		this.deckSelect = document.getElementById('table-content-language') as HTMLSelectElement | null;
		this.deckSummary = document.getElementById('table-content-language-current');
		this.waitingHint = document.getElementById('table-waiting-host');
		this.copyCodeButton = document.getElementById('table-copy-code') as HTMLButtonElement | null;
		this.copyLinkButton = document.getElementById('table-copy-link') as HTMLButtonElement | null;
		this.addBotButton = document.getElementById('table-add-bot') as HTMLButtonElement | null;

		const actionsHost = document.getElementById('table-actions');
		if (actionsHost) {
			this.actions.mount(actionsHost, {
				label: deps.t('table.actionsLabel'),
				className: 'table-view__actions',
				buttonClassName: 'secondary-button',
				classPrefix: 'table-actions',
				announce: text => deps.announce(text),
			});
		}
		this.rulesBox = document.getElementById('table-rules') as HTMLDetailsElement | null;
		this.rulesFields = document.getElementById('table-rules-fields');
		this.lastMatchBox = document.getElementById('table-last-match');
		this.lastMatchLine = document.getElementById('table-last-match-line');
		this.standingsButton = document.getElementById('table-standings') as HTMLButtonElement | null;

		this.addBotButton?.addEventListener('click', () => {
			// Seating a bot may be the act that FILLS the table, and then the chair the host just
			// used stops existing. Claim the next authoritative repaint so the keyboard lands
			// somewhere deliberate instead of falling to the top of the page.
			this.claimFocusAfterSeatingBot = true;
			this.deps?.addBot?.();
		});
		this.standingsButton?.addEventListener('click', () => {
			if (this.lastMatch) this.deps?.showStandings?.(this.lastMatch);
		});
		this.copyCodeButton?.addEventListener('click', () =>
			void this.copy(this.code?.textContent ?? '', 'table-copy-code'));
		this.copyLinkButton?.addEventListener('click', () =>
			void this.copy(this.inviteUrl?.textContent ?? '', 'table-copy-link'));
		this.deckSelect?.addEventListener('change', event => {
			void this.deps?.setContentLanguage?.((event.target as HTMLSelectElement).value);
		});
		// The panel is filled elsewhere (renderRules) but wired HERE, with the other fixed
		// elements: it is obtained once and never replaced, only refilled, so its listener belongs
		// where the ones that never change do. It delegates, so it reaches whatever was rendered
		// into it last.
		this.rulesFields?.addEventListener('change', event => {
			// A seating option the table's shape rules out is bounced back and explained, never
			// sent: the server would refuse it, and a refusal after the fact says less.
			const bounced = this.rulesFields ? bounceLockedChoice(this.rulesFields, event.target) : null;
			if (bounced !== null) {
				if (bounced) this.deps?.announce(bounced);
				return;
			}
			void this.saveRules();
		});
	}

	isVisible(): boolean {
		return !!this.root && !this.root.hidden;
	}

	/**
	 * Show the table and put the game surface away. `focus` moves the reading position to the
	 * heading — true when the player ARRIVES here (a match ended, the end dialog was dismissed),
	 * false when the table is merely the page's starting state and focus is placed elsewhere.
	 */
	show(options: { focus?: boolean } = {}): void {
		if (!this.root) return;
		this.root.hidden = false;
		if (this.gameSurface) this.gameSurface.hidden = true;
		if (this.surfaceIntro) this.surfaceIntro.hidden = true;
		this.render();
		if (options.focus) this.heading?.focus();
	}

	/** Put the table away: a match is running and the board is what matters. */
	hide(): void {
		if (!this.root) return;
		this.root.hidden = true;
		if (this.gameSurface) this.gameSurface.hidden = false;
		if (this.surfaceIntro) this.surfaceIntro.hidden = false;
	}

	/** Apply an authoritative table document: the roster, the ways in, and the shared deck. */
	setTable(table: GameInfo): void {
		this.matchesPlayed = table.matchesPlayed ?? 0;
		this.renderPlayers(table);
		this.renderJoinRequests(table);
		this.wireInvite(table);
		this.renderInvites(table);
		this.renderRejoinCode();
		this.renderContentLanguage(table);
		this.renderBotChair(table);
		this.renderLastMatch(table);
		void this.renderRules(table);
		this.render();
	}

	/**
	 * The board's own house rules, for the NEXT match — the host's to change while nothing is
	 * running. Built once per table (the package's rule catalogue does not change under it) and
	 * opened on the values the last match was played with, not on the board's defaults.
	 *
	 * Offered to the host alone. A guest reading a rule they cannot change, in a panel that
	 * repaints under them whenever the host moves something, is worse than the board's own guide.
	 */
	private async renderRules(table: GameInfo): Promise<void> {
		if (!this.rulesBox || !this.rulesFields || !this.deps) return;
		const token = table.packageToken ?? null;
		const offered = !!token && this.deps.isHost() && !!this.deps.loadRules && !!this.deps.saveRules;
		if (!offered) {
			this.rulesBox.hidden = true;
			return;
		}
		if (this.rulesPackageToken !== token) {
			this.rulesPackageToken = token;
			const pkg = await this.deps.loadRules!();
			const rules = pkg?.houseRules ?? [];
			if (rules.length === 0) {
				// A board that declares no rules has nothing to offer here.
				this.rulesBox.hidden = true;
				this.rulesFields.replaceChildren();
				this.rulesPackage = null;
				return;
			}
			this.rulesPackage = pkg;
			this.rulesFields.innerHTML = renderHouseRules(
				pkg!.ruleGroups ?? [], rules, key => this.deps!.t(key));
			watchHouseRuleVisibility(this.rulesFields);
			this.rulesBox.hidden = false;
		}
		// The labels carry their own keys, so the translation pass resolves them wherever the
		// package's words happen to be in flight — including on a table that painted this panel
		// before they arrived, which showed a rulebook written in identifiers.
		this.deps.translateDom?.(this.rulesFields);
		// Re-applied on every authoritative table, so a host who changed them in another tab — or
		// whose own change was refused — sees what the server actually holds.
		if (!this.rulesBox.hidden) {
			applyHouseRuleValues(this.rulesFields, table.ruleValues);
			// A table's shape — its size, and whether it was arranged in teams — was settled when it
			// was created, so a seating that would need a different one is locked here, with the
			// reason, rather than refused by the server after the click.
			if (this.rulesPackage) {
				lockSeatingAtTable(this.rulesFields, this.rulesPackage, (table.teamCount ?? 0) >= 2,
					this.deps.t('table.seatingFixed'));
			}
			// After restoring, because which conditional rules apply depends on the values just put back.
			syncHouseRuleVisibility(this.rulesFields);
		}
	}

	private async saveRules(): Promise<void> {
		if (!this.rulesFields || !this.deps?.saveRules) return;
		try {
			await this.deps.saveRules(readHouseRuleValues(this.rulesFields));
			this.deps.announce(this.deps.t('table.rulesSaved'));
		} catch (error) {
			this.deps.announce(this.deps.explainError?.(error) ?? this.deps.t('table.rulesFailed'));
		}
	}

	/**
	 * What the table remembers of the game it just played. The end screen is raised once, live,
	 * for whoever was there when it finished; this is how everyone else finds out — someone who
	 * reconnected a minute later, or who dismissed it and wants to look again. Without it, a
	 * dropped connection at the wrong moment meant never learning who won.
	 */
	private renderLastMatch(table: GameInfo): void {
		if (!this.lastMatchBox || !this.lastMatchLine || !this.deps) return;
		const match = table.lastMatch ?? null;
		this.lastMatch = match;
		this.lastMatchBox.hidden = !match;
		if (this.standingsButton) this.standingsButton.hidden = !match || !this.deps.showStandings;
		if (!match) {
			this.lastMatchLine.textContent = '';
			return;
		}
		const side = winningSide(match);
		const winner = side.teamName ?? match.winnerName ?? '';
		this.lastMatchLine.textContent = winner
			? this.deps.t('table.lastMatchWinner').replace('{{winner}}', winner)
			: this.deps.t(isDraw(match) ? 'table.lastMatchDraw' : 'table.lastMatchNoWinner');
	}

	/**
	 * Who is here, as the SAME widget the match itself uses for its roster: one tab stop for the
	 * whole list, Up/Down between people, Right into a person's actions, Shift+F10 for the menu.
	 *
	 * The host's buttons used to be plain tab stops on the row, so walking past a table of eight
	 * people meant sixteen presses on the way to anything else. Each row is now a single focus
	 * stop whose label reads the whole row in one sentence, and its actions live behind the arrow
	 * key — exactly the bargain the players panel already makes in game.
	 */
	/**
	 * Tables asking for YOU, shown while you are sitting at another one.
	 *
	 * Its own region rather than a line in the roster: these are not people at this table, and a
	 * row that looked like one would read as somebody who had sat down. Hidden entirely when
	 * nothing is waiting, so it never costs a stop for an empty heading.
	 */
	showMyInvitations(invitations: readonly { gameId: string; from: string }[]): void {
		const list = this.root?.querySelector<HTMLElement>('#table-my-invites');
		const section = this.root?.querySelector<HTMLElement>('#table-my-invites-section');
		if (!list || !section || !this.deps) return;

		section.hidden = invitations.length === 0 || !this.deps.answerInvitation;
		const t = this.deps.t;
		this.syncRows(list, invitations.map(invitation => {
			const item = document.createElement('li');
			item.dataset.rowKey = invitation.gameId;
			item.className = 'player-item';
			item.tabIndex = -1;
			const line = t('lobby.invites.invited').replace('{{from}}', invitation.from);
			item.setAttribute('aria-label', line);
			const text = document.createElement('span');
			text.textContent = line;
			const actions = document.createElement('div');
			actions.className = 'player-item__actions';
			actions.appendChild(this.rowAction(
				'player-item__accept-invite',
				t('lobby.invites.accept'),
				t('lobby.invites.accept'),
				() => void this.deps?.answerInvitation?.(invitation.gameId, true)));
			actions.appendChild(this.rowAction(
				'player-item__decline-invite',
				t('lobby.invites.decline'),
				t('lobby.invites.decline'),
				() => void this.deps?.answerInvitation?.(invitation.gameId, false)));
			item.append(text, actions);
			return item;
		}));
	}

	/**
	 * Asking somebody by public name. Offered only when this player could actually invite — signed
	 * in, at a table with room — because a control that always answers "no" is a dead end with
	 * extra steps.
	 */
	private wireInvite(table: GameInfo): void {
		const section = this.root?.querySelector<HTMLElement>('#table-invite-someone');
		const input = this.root?.querySelector<HTMLInputElement>('#table-invite-handle');
		const send = this.root?.querySelector<HTMLButtonElement>('#table-invite-send');
		if (!section || !input || !send || !this.deps) return;

		const room = table.status === 'waiting_for_players'
			&& table.players.length < table.maxPlayers;
		section.hidden = !this.deps.invite || !room;
		if (section.hidden || this.inviteWired) return;

		this.inviteWired = true;
		const submit = () => {
			const handle = input.value.trim();
			if (handle.length === 0) return;
			input.value = '';
			void this.deps?.invite?.(handle);
		};
		send.addEventListener('click', submit);
		input.addEventListener('keydown', (event: KeyboardEvent) => {
			if (event.key !== 'Enter') return;
			event.preventDefault();
			submit();
		});

		this.wireInvitePicker(input);
	}

	/**
	 * The people who could come, as ONE listbox that is both the browse list and the autocomplete.
	 *
	 * Knowing the name and knowing only that somebody is about are the same task from the keyboard,
	 * so they are the same control: the list opens showing everyone available, and typing narrows
	 * it instead of replacing it. Down walks in from the field, Enter invites, Left/Right hand the
	 * text back to be read a character at a time — the interaction the chat's name list already
	 * taught, because a third hand-rolled option list is a third chance to get it wrong.
	 */
	private wireInvitePicker(input: HTMLInputElement): void {
		const block = this.root?.querySelector<HTMLElement>('#table-invite-people-block');
		const list = this.root?.querySelector<HTMLElement>('#table-invite-people');
		if (!block || !list || !this.deps?.invitablePlayers || !this.deps.invite) return;

		this.invitePicker = new MentionList({
			list,
			input,
			announce: text => this.sayInviteStatus(text),
			countText: count => this.deps?.inviteMatchCount?.(count) ?? '',
			// Choosing IS inviting. This is a picker of people, not a speller of names: making
			// somebody confirm a name they just picked off a list is a step that answers nothing.
			onChoose: handle => {
				input.value = '';
				// The list closes with the name that had the focus in it.
				input.focus();
				// Ask, THEN ask again who is left: the server drops somebody already invited, and a
				// list still offering them would invite the same person twice on the next Enter.
				void (async () => {
					await this.deps?.invite?.(handle);
					await this.loadInvitablePlayers();
				})();
			},
			onTyped: () => this.refreshInvitePicker(),
		});

		input.addEventListener('input', () => this.refreshInvitePicker());
		// People arrive and leave while the table sits open. Asking again when somebody actually
		// reaches for the field costs one call at the moment it matters, and beats a picker quietly
		// offering whoever was around when the view was built.
		input.addEventListener('focus', () => void this.loadInvitablePlayers());
		input.addEventListener('keydown', (event: KeyboardEvent) => {
			if (event.key !== 'ArrowDown') return;
			event.preventDefault();
			// Down always means "into the list", including after an Escape closed it — otherwise
			// dismissing it once would take the browse list away for good.
			if (!this.invitePicker?.isOpen) this.refreshInvitePicker();
			this.invitePicker?.focusFirst();
		});

		void this.loadInvitablePlayers();
	}

	/** Fetches who can be asked, then shows them without taking the keyboard. */
	private async loadInvitablePlayers(): Promise<void> {
		const block = this.root?.querySelector<HTMLElement>('#table-invite-people-block');
		this.invitable = (await this.deps?.invitablePlayers?.()) ?? [];
		// An empty list with a heading is a stop that answers nothing, so the whole block goes.
		if (block) block.hidden = this.invitable.length === 0;
		this.refreshInvitePicker({ announce: false });
	}

	/**
	 * Show the candidates matching what has been typed so far. Silent on the first paint: a list
	 * that appears with the view has not been ASKED for, and announcing it would talk over whatever
	 * brought the player here.
	 */
	private refreshInvitePicker(options: { announce?: boolean } = {}): void {
		const input = this.root?.querySelector<HTMLInputElement>('#table-invite-handle');
		if (!input || !this.invitePicker) return;
		const typed = input.value.trim().toLowerCase();
		const matches = typed.length === 0
			? this.invitable
			: this.invitable.filter(handle => handle.toLowerCase().startsWith(typed));
		this.invitePicker.show(matches, { takeFocus: false, silent: options.announce === false });
	}

	private sayInviteStatus(text: string): void {
		const status = this.root?.querySelector<HTMLElement>('#table-invite-status');
		if (status) status.textContent = text;
	}

	/**
	 * People asking to be let in. Shown to the whole table rather than only the host: anybody
	 * already seated can answer, and a request that only the host can see waits for the one person
	 * who may have stepped away.
	 *
	 * Its own list, not part of the roster: these are not players, and a row that looked like one
	 * would be read as somebody who had already sat down.
	 */
	private renderJoinRequests(table: GameInfo): void {
		const list = this.root?.querySelector<HTMLElement>('#table-join-requests');
		const section = this.root?.querySelector<HTMLElement>('#table-join-requests-section');
		if (!list || !section || !this.deps) return;

		const asking = table.joinRequests ?? [];
		// An empty region is a heading and a tab stop for nothing.
		section.hidden = asking.length === 0 || !this.deps.answerJoinRequest;
		this.syncRows(list, asking.map(request => {
			const t = this.deps!.t;
			const item = document.createElement('li');
			item.dataset.rowKey = request.handle;
			item.className = 'player-item';
			item.tabIndex = -1;
			const line = t('table.joinRequestFrom').replace('{{handle}}', request.handle);
			item.setAttribute('aria-label', line);
			const text = document.createElement('span');
			text.textContent = line;
			const actions = document.createElement('div');
			actions.className = 'player-item__actions';
			actions.appendChild(this.rowAction(
				'player-item__admit',
				t('table.joinRequestAcceptShort'),
				t('table.joinRequestAccept').replace('{{handle}}', request.handle),
				() => void this.deps?.answerJoinRequest?.(request.handle, true)));
			actions.appendChild(this.rowAction(
				'player-item__refuse',
				t('table.joinRequestDeclineShort'),
				t('table.joinRequestDecline').replace('{{handle}}', request.handle),
				() => void this.deps?.answerJoinRequest?.(request.handle, false)));
			item.append(text, actions);
			return item;
		}));
	}

	private renderPlayers(table: GameInfo): void {
		if (!this.players || !this.deps) return;
		const t = this.deps.t;
		const host = this.deps.isHost();
		const rows: HTMLElement[] = [];
		for (const player of table.players ?? []) {
			const tokenKey = convertTokenToSnakeCase(player.token as unknown as string);
			// getTokenName resolves a PACKAGE key and falls back to a readable name; the fallback
			// has to be honoured or an unresolved key is printed as itself, which is what a table
			// showed before its package's words had arrived.
			const tokenName = getTokenName(tokenKey, (key, fallback) => {
				const translated = t(key);
				return translated === key ? fallback ?? key : translated;
			});
			const hostText = player.isHost ? ` ${t('lobby.playerHost')}` : '';
			const botText = !player.isBot ? ''
				: player.botElo == null ? ` ${t('lobby.playerBot')}`
				: ` ${t(isApproximateElo(player.botElo) ? 'lobby.playerBotEloApproximate' : 'lobby.playerBotElo', { elo: player.botElo })}`;
			// The public name of whoever holds this seat, shown to everybody at the table. It is a
			// name chosen to be public, and the people they dealt into a game are not the strangers
			// their presence setting is about. The account display name is still never shown.
			const handleText = player.handle
				? ` ${t('table.playerHandle', { handle: player.handle })}`
				: '';

			const item = document.createElement('li');
			item.className = 'player-item';
			item.dataset.playerId = player.id;
			item.dataset.rowKey = player.id;
			item.tabIndex = -1;
			// The row speaks as ONE line, so the label is written as one rather than left to be
			// assembled out of the visible parts a screen reader would otherwise glue together.
			item.setAttribute('aria-label',
				[player.name, handleText.trim(), tokenName, hostText.trim(), botText.trim()]
					.filter(Boolean).join(', ') + '.');
			// Same identity the waiting room builds, commas and all: the parts are laid out with a
			// CSS gap, and without a real separator a screen reader reads them glued together.
			item.appendChild(createPlayerIdentity({
				tokenKey,
				playerName: player.name + handleText,
				tokenName,
				statusText: '',
				hostText,
				botText,
			}));

			const actions = document.createElement('div');
			actions.className = 'player-item__actions';
			// A bot is the host's to send away again; a person is not.
			if (host && player.isBot && this.deps.removeBot) {
				actions.appendChild(this.rowAction(
					'player-item__remove-bot',
					t('lobby.removeBot'),
					t('lobby.removeBotOf').replace('{{name}}', player.name),
					() => void this.deps?.removeBot?.(player.id)));
			}
			// The sceptre can be handed over on purpose, not only by leaving — and only to another
			// person: a bot cannot host a table.
			if (host && !player.isBot && !player.isHost && this.deps.makeHost) {
				actions.appendChild(this.rowAction(
					'player-item__make-host',
					t('table.makeHost'),
					t('table.makeHostOf').replace('{{name}}', player.name),
					() => void this.deps?.makeHost?.(player.id)));
			}
			// Anybody signed in, other than yourself. A bot has no account, so the check that a seat
			// holds one covers it — but it is named here too, because "ask the robot to be friends"
			// is the kind of thing that should be impossible for a stated reason.
			if (this.deps.askToBeFriends && !player.isBot && player.hasAccount
				&& player.id !== this.deps.selfPlayerId?.()) {
				actions.appendChild(this.rowAction(
					'player-item__befriend',
					t('table.askToBeFriends'),
					t('table.askToBeFriendsOf').replace('{{name}}', player.name),
					() => void this.deps?.askToBeFriends?.(player.id)));
			}
			if (actions.childElementCount > 0) item.appendChild(actions);
			rows.push(item);
		}
		this.syncRows(this.players, rows);
		this.ensurePlayerNav();
		this.playerNav?.refreshRovingTabindex();
	}

	/** Repaint a list of people without taking away the row or the button that is being read: the
	 *  table repaints whenever anybody comes or goes. */
	private syncRows(list: HTMLElement, rows: HTMLElement[]): void {
		const focusedRow = Array.from(list.children).findIndex(row => row.contains(document.activeElement));
		const row = reconcileChildren(list, {
			items: rows,
			key: item => item.dataset.rowKey!,
			keyOf: el => (el as HTMLElement).dataset.rowKey,
			create: item => item,
			update: (el, item) => this.updateRow(el, item),
		})[Math.min(focusedRow, rows.length - 1)];
		if (focusedRow < 0 || list.contains(document.activeElement)) return;
		// iOS reads the buttons of a row, not the row.
		const button = prefersTouchInteraction(document) ? row?.querySelector<HTMLElement>('button') : null;
		(button ?? row ?? this.heading)?.focus();
	}

	private updateRow(row: HTMLElement, fresh: HTMLElement): void {
		row.setAttribute('aria-label', fresh.getAttribute('aria-label')!);
		if (!row.firstElementChild!.isEqualNode(fresh.firstElementChild)) {
			row.firstElementChild!.replaceWith(fresh.firstElementChild!);
		}
		let actions = row.querySelector<HTMLElement>('.player-item__actions');
		const wanted = Array.from(fresh.querySelectorAll<HTMLElement>('.player-item__actions > button'));
		if (!actions) {
			if (wanted.length === 0) return;
			actions = document.createElement('div');
			actions.className = 'player-item__actions';
			row.firstElementChild!.after(actions);
		}
		reconcileChildren(actions, {
			items: wanted,
			key: button => button.className,
			keyOf: button => button.className,
			create: button => button,
			update: (button, latest) => {
				if (button.textContent !== latest.textContent) button.textContent = latest.textContent;
				button.setAttribute('aria-label', latest.getAttribute('aria-label')!);
			},
			rescueFocus: () => row,
		});
		if (wanted.length === 0) actions.remove();
	}

	private rowAction(
		className: string,
		label: string,
		accessibleName: string,
		onActivate: () => void,
	): HTMLButtonElement {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = `secondary-button ${className}`;
		button.tabIndex = -1; // the row is the tab stop; Right arrow comes in here
		button.textContent = label;
		button.setAttribute('aria-label', accessibleName);
		button.addEventListener('click', onActivate);
		return button;
	}

	private ensurePlayerNav(): void {
		if (this.playerNav || !this.players) return;
		this.playerNav = new RovingToolbarList({
			list: this.players,
			itemSelector: '.player-item',
			toolbarButtonSelector: '.player-item__actions button',
			menuLabel: () => this.deps?.t('table.playerMenuLabel') ?? '',
			menuClass: 'player-context-menu',
			menuItemClass: 'player-context-menu-item',
		});
	}

	/**
	 * The empty chair, offered only where it means something: to the host, on a family that has a
	 * bot brain, while the table is not already full.
	 */
	private renderBotChair(table: GameInfo): void {
		if (!this.addBotButton || !this.deps) return;
		const offered = this.deps.isHost()
			&& !!this.deps.addBot
			&& familyHasBots(table.gameType ?? undefined)
			&& (table.players?.length ?? 0) < (table.maxPlayers ?? 0);
		this.addBotButton.hidden = !offered;

		if (!this.claimFocusAfterSeatingBot) return;
		this.claimFocusAfterSeatingBot = false;
		// Another chair if the table still has room — seating bots is usually done in a run — and
		// otherwise the match itself, which is what a full table is for. Never nothing: a control
		// that vanishes under the keyboard drops the reader on <body>, which reads as the page
		// having jumped to the top (reported live).
		if (offered) this.addBotButton.focus();
		else (document.getElementById('table-start-btn') ?? this.heading)?.focus();
	}

	private renderInvites(table: GameInfo): void {
		const code = table.inviteCode ?? '';
		if (this.code) this.code.textContent = code;
		if (this.inviteUrl) this.inviteUrl.textContent = code ? `${window.location.origin}?code=${code}` : '';
		if (this.copyCodeButton) this.copyCodeButton.hidden = !code;
		if (this.copyLinkButton) this.copyLinkButton.hidden = !code;
	}

	/**
	 * The player's own RE-ENTRY code: the one thing worth noting down, since typed back into the
	 * lobby's code box it recovers this seat from any browser — the saved session may not survive.
	 */
	private renderRejoinCode(): void {
		if (!this.rejoinMount || !this.deps) return;
		const code = this.deps.rejoinCode?.() ?? null;
		this.rejoinMount.replaceChildren();
		if (!code) return;
		const t = this.deps.t;

		const box = document.createElement('div');
		box.className = 'invite-code rejoin-code';
		const title = document.createElement('h3');
		title.textContent = t('lobby.rejoin.codeTitle');
		const value = document.createElement('div');
		value.className = 'invite-code__value';
		value.textContent = code;
		const copyButton = document.createElement('button');
		copyButton.type = 'button';
		copyButton.className = 'secondary-button';
		copyButton.id = 'table-copy-rejoin';
		copyButton.textContent = t('lobby.rejoin.copy');
		copyButton.addEventListener('click', () => void this.copy(code, copyButton.id));
		const hint = document.createElement('p');
		hint.className = 'form-hint';
		hint.textContent = t('lobby.rejoin.hint');
		box.append(title, value, copyButton, hint);
		this.rejoinMount.appendChild(box);
	}

	/** The host gets a real select; everyone else one read-only sentence. */
	private renderContentLanguage(table: GameInfo): void {
		if (!this.deps) return;
		const t = this.deps.t;
		const languages = table.contentLanguages ?? [];
		const selected = chooseContentLanguage(languages, table.language);
		const offered = languages.length > 0 && !!selected;
		const host = offered && this.deps.isHost() && !!this.deps.setContentLanguage;

		if (this.deckGroup) this.deckGroup.hidden = !host;
		if (this.deckSelect && host) {
			// Rebuilding under the player's fingers would lose the focus they are using to choose.
			const focused = document.activeElement === this.deckSelect;
			fillContentLanguageSelect(this.deckSelect, languages, selected, key => t(key));
			if (focused) this.deckSelect.focus();
		}

		if (this.deckSummary) {
			const showSummary = offered && !host;
			this.deckSummary.hidden = !showSummary;
			this.deckSummary.textContent = showSummary
				? t('lobby.contentLanguageCurrent').replace('{{language}}', contentLanguageName(selected, key => t(key)))
				: '';
		}
	}

	private render(): void {
		if (!this.deps) return;
		const t = this.deps.t;
		const host = this.deps.isHost();

		// Written for whoever is reading it. The host is not waiting for the host, and telling
		// them to wait for themselves is the kind of copy that makes a product feel unfinished.
		// The key is swapped along with the text so a language change re-translates the RIGHT one.
		if (this.intro) {
			const key = host ? 'table.introHost' : 'table.introGuest';
			this.intro.setAttribute('data-i18n', key);
			this.intro.textContent = t(key);
		}

		if (this.waitingHint) this.waitingHint.hidden = host;
		this.actions.setLabel(t('table.actionsLabel'));
		this.actions.render(this.actionItems(host));
	}

	/**
	 * What THIS reader may do at the table, right now. Described rather than toggled: only the
	 * host starts a match or ends the table, and an action that is not on offer is simply not in
	 * the list — no button left in the document to be kept hidden, and nothing for a screen
	 * reader to count that is not really there.
	 *
	 * The host's controls are ABSENT for a guest rather than disabled. The never-`disabled` rule
	 * is about refusals a player could plausibly reach and deserves an explanation for; "you are
	 * not the host" is not a refusal, it is a different set of choices. What a guest gets instead
	 * is the line above, telling them plainly what they are waiting for.
	 */
	private actionItems(host: boolean): ToolbarItem[] {
		const t = (key: string) => this.deps!.t(key);
		const items: ToolbarItem[] = [];

		if (host) {
			items.push({
				id: 'start',
				elementId: 'table-start-btn',
				// A table that has never played is not starting "another" game.
				label: t(this.matchesPlayed > 0 ? 'table.startAnother' : 'table.start'),
				className: 'primary-button',
				busy: this.starting,
				onActivate: () => void this.startMatch(),
			});
		}
		// Three different goodbyes, named as three different things: the lobby keeps your seat,
		// leaving gives it up for good, and deleting ends the table for everyone.
		if (this.deps!.backToLobby) {
			items.push({
				id: 'back', elementId: 'table-back', label: t('table.backToLobby'),
				onActivate: () => this.deps!.backToLobby!(),
			});
		}
		if (this.deps!.abandon) {
			items.push({
				id: 'abandon', elementId: 'table-abandon', label: t('table.abandon'),
				onActivate: () => this.deps!.abandon!(),
			});
		}
		if (host && this.deps!.deleteTable) {
			items.push({
				id: 'delete', elementId: 'table-delete', label: t('table.delete'),
				onActivate: () => this.deps!.deleteTable!(),
			});
		}
		return items;
	}

	private async startMatch(): Promise<void> {
		if (!this.deps || this.starting) return;
		this.starting = true;
		this.render();
		try {
			await this.deps.start();
		} catch (error) {
			// The next match is the whole point of the button; failing silently would leave the
			// host pressing it again with no idea why nothing happens — and the server's own
			// reason ("somebody still has no team") is far more useful than a generic refusal.
			this.deps.announce(this.deps.explainError?.(error) ?? this.deps.t('table.start_failed'));
		} finally {
			this.starting = false;
			this.render();
		}
	}

	private async copy(text: string, buttonId: string): Promise<void> {
		if (!this.deps?.copy || !text) return;
		const copied = await this.deps.copy(text, buttonId);
		this.deps.announce(this.deps.t(copied ? 'table.copied' : 'table.copy_failed'));
	}
}

export const tableView = new TableView();
