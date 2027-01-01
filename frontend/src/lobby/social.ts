/**
 * The people side of the lobby: the account bar and the settings screen behind it, who is
 * connected, friends, messages, the invitations waiting on this player, and what the lobby says
 * out loud when somebody comes or goes.
 */
import { GameInfo } from '../models.js';
import { gameClient } from '../gameClient.js';
import { i18nBinder } from '../i18nBinder.js';
import { accessibility } from '../accessibilitySettings.js';
import {
	initAccountBar, parseReturnOutcome, RETURN_OUTCOME_PARAMS,
	type AccountSession, type LinkReturn,
} from '../account.js';
import { renderAccountSettings } from '../accountSettings.js';
import {
	arrivalText, lobbyArrivalsSetting, setLobbyArrivalsSetting, shouldAnnounceArrival,
} from '../lobbyNotices.js';
import { OnlineList, parseOnlinePlayers } from '../onlinePlayers.js';
import { LobbyChat } from '../lobbyChat.js';
import { FriendRoster } from '../friendRoster.js';
import { Tabs } from '../tabs.js';
import {
	actionsForInvitation, asInviteResult, describeInvitation, parsePendingInvitations, resultText,
} from '../tableInvites.js';
import { FriendsList } from '../friendsList.js';
import { isOwnEcho, messagesButtonLabel, unreadAfterArrival } from './unreadMessages.js';
import { fetchFriends, type FriendEntry } from '../friends.js';
import { renderActivity } from '../siteMetrics.js';
import { showSecondAccountNotice } from '../secondAccountNotice.js';
import { showMergedNotice } from '../mergedNotice.js';
import { showView, getElement } from './ui.js';

/** What the people side needs from the rest of the lobby. */
export interface LobbySocialDeps {
	/** Say something through the lobby's spoken region. */
	announce(text: string): void;
	/** A shipped board's name in this player's language, or null when it cannot be named. */
	boardNameFor(boardId: string | null): string | null;
	/** Open the join form on a table this player has been let into. */
	joinTable(game: GameInfo): Promise<void>;
	/** Keep the unlocked boards with the account (see BoardUnlock). */
	carryUnlockCodes(session: AccountSession): Promise<void>;
	/** Back to the home view. */
	showHome(): void;
}

export class LobbySocial {
	/** Who is connected. Built when the view is first opened; members only. */
	private onlineList: OnlineList | null = null;
	private friendsList: FriendsList | null = null;
	private lobbyChat: LobbyChat | null = null;
	/** Messages that landed while this player was somewhere else in the lobby. */
	private unreadMessages = 0;
	/** This reader's own public name, so their own lines coming back are recognised as theirs. */
	private myHandle: string | null = null;
	private invitesRoster: FriendRoster | null = null;
	private friendsTabs: Tabs | null = null;
	private settingsTabs: Tabs | null = null;
	private noticesWired = false;
	private listeningForPeople = false;
	/** Public names the @ autocomplete offers, refreshed when the lobby is opened. */
	private chatCandidates: string[] = [];

	constructor(private readonly deps: LobbySocialDeps) {}

	/**
	 * Renders the optional account control. Deliberately NOT awaited by init(): signing in is never
	 * a precondition for playing, so a slow or failing account endpoint must not delay the lobby
	 * becoming interactive.
	 */
	setupAccountBar(): void {
		const mount = document.getElementById('account-bar');
		if (!mount) return;

		// The server reports what became of a sign-in or a link through the URL, because a provider
		// round-trip is a full page navigation with no response left to carry it. Consume the
		// markers right away so a later reload cannot replay a stale outcome.
		// The address bar is also something anybody can write, so the outcome is read through one
		// parser that keeps only values from closed lists and never shows what it was given.
		const outcome = parseReturnOutcome(new URLSearchParams(window.location.search));
		const { signInFailed, link: linkReturn } = outcome;
		if (signInFailed || linkReturn || outcome.secondAccount || outcome.merged) {
			const url = new URL(window.location.href);
			for (const marker of RETURN_OUTCOME_PARAMS) {
				url.searchParams.delete(marker);
			}
			window.history.replaceState({}, '', url.toString());
		}
		// Two accounts turned out to be one person and have just been joined.
		if (outcome.merged) {
			showMergedNotice(outcome.merged.provider, outcome.merged.existingProviders, outcome.merged.tables);
		}
		// This login made a SECOND account rather than opening the one they already had. The most
		// surprising thing this feature does, so it is explained rather than left to be discovered
		// as "where did my tables go?". Both names travel in the URL: the one just used, and the
		// one(s) on the account they already had. Naming them is most of the value of saying
		// anything at all.
		if (outcome.secondAccount) {
			showSecondAccountNotice(outcome.secondAccount.newProvider, outcome.secondAccount.existingProviders);
		}

		// Come back to the lobby exactly where the player left it (a game link keeps working).
		const returnUrl = () => window.location.pathname + window.location.search;

		// Settings are a SCREEN now, not a dialog: a place you go to change several things and read
		// what happened, rather than a question with an answer.
		const openSettings = (linkOutcome: typeof linkReturn = null) => {
			void this.showSettingsView(linkOutcome);
		};

		void initAccountBar(mount, {
			returnUrl: returnUrl(),
			signInFailed,
			onManageAccount: () => openSettings(),
		}).then(session => {
			// The home's People block — who is connected, friends, messages — is members-only from
			// end to end: the room list turns anonymous callers away, and writing to somebody needs
			// an account on both ends. It is revealed or hidden as ONE block, because a button that
			// always answers "sign in first" is a dead end with extra steps, and a "People" heading
			// with nothing under it is worse than no heading at all.
			const people = getElement('home-people');
			if (people) people.hidden = !session.signedIn;
			if (session.signedIn) {
				this.startLobbyChat(session);
				this.listenForPeople();
				void this.refreshInvitations();
			}
			this.useAccountName(session.user?.handle ?? null);
			// One after the other: each may rewrite the whole account document.
			void accessibility.sync(fetch, this.deps.carryUnlockCodes(session).then(() => session));
			// Read once on arrival so somebody who has been asked hears it from the home page,
			// rather than having to open a list to discover there was anything to open it for.
			if (session.signedIn) {
				void fetchFriends(fetch).then(entries => this.labelFriendsButton(entries));
			}

			// A link that has just come back reopens the settings where the player started it, so
			// the outcome is reported in context instead of vanishing into a page reload.
			if (linkReturn && session.signedIn) {
				openSettings(linkReturn);
			}
		});
	}

	/**
	 * Who is connected. The list is fetched on arrival and never polls: people coming and going is
	 * a stream of changes nobody asked to be read, and this is a page you visit rather than a
	 * ticker. Anonymous callers are turned away by the server, so the way in is only offered to
	 * somebody signed in (see setupAccountBar).
	 */
	async showOnlineView(): Promise<void> {
		showView('view-online');
		window.history.pushState({ view: 'view-online' }, '');
		this.onlineList ??= new OnlineList({
			list: getElement('online-list')!,
			empty: getElement('online-empty'),
			error: getElement('online-error'),
			status: getElement('online-status'),
			standing: getElement('online-standing'),
			t: (key, vars) => i18nBinder.tSync(key, vars),
		});
		await this.onlineList.refresh();
	}

	/**
	 * Your friends, and the requests waiting for an answer. A separate page from the one above
	 * because a request has to be answerable whether or not the person who sent it is online.
	 *
	 * Refreshing it also refreshes the way IN to it, since answering a request is exactly what
	 * changes the count that button carries.
	 */
	async showFriendsView(): Promise<void> {
		showView('view-friends');
		window.history.pushState({ view: 'view-friends' }, '');
		this.friendsList ??= new FriendsList({
			list: getElement('friends-list')!,
			empty: getElement('friends-empty'),
			requestsList: getElement('friends-requests-list'),
			requestsEmpty: getElement('friends-requests-empty'),
			status: getElement('friends-status'),
			t: (key, vars) => i18nBinder.tSync(key, vars),
			// Writing to a friend opens the messages screen with their name already in the box —
			// rather than a second place to type that would have to learn all the same tricks.
			writeTo: handle => this.startWritingTo(handle),
			askToJoin: (gameId, handle) => this.askToJoinTable(gameId, handle),
			onRefreshed: entries => this.labelFriendsSurfaces(entries),
		});
		const tablist = getElement('friends-tabs');
		if (tablist) this.friendsTabs ??= new Tabs({ tablist });

		await this.friendsList.refresh();
	}

	/**
	 * Writing to people. A screen of its own, like the two above: a log, a box and a list of names
	 * are a place you go to, not something to read past on the way to your tables.
	 *
	 * Opening it IS reading what arrived, so the count it carried goes back to nothing. Focus lands
	 * on the heading (showView), not in the box: somebody who came to READ should not have to leave
	 * a text field first.
	 */
	showMessagesView(): void {
		showView('view-messages');
		window.history.pushState({ view: 'view-messages' }, '');
		this.unreadMessages = 0;
		this.labelMessagesButton();
	}

	/**
	 * The friends button says how many requests are waiting. A count that only existed as a badge
	 * would be invisible to the people this whole surface is for, so it is in the button's name.
	 */
	/**
	 * Everywhere the number of waiting requests is written: the way in, and the tab that holds them.
	 * Both are NAMES rather than badges, so somebody who cannot glance at a corner of the screen
	 * still hears that something wants an answer.
	 */
	private labelFriendsSurfaces(entries: readonly FriendEntry[]): void {
		this.labelFriendsButton(entries);
		const waiting = FriendsList.waiting(entries);
		this.friendsTabs?.setLabel('friends-tab-requests', waiting > 0
			? i18nBinder.tSync('lobby.friends.tabRequestsWaiting', { count: waiting })
			: i18nBinder.tSync('lobby.friends.tabRequests'));
	}

	private labelFriendsButton(entries: readonly FriendEntry[]): void {
		const button = getElement('go-friends-btn');
		if (!button) return;
		const waiting = FriendsList.waiting(entries);
		button.textContent = waiting > 0
			? i18nBinder.tSync('lobby.home.friendsButtonWaiting', { count: waiting })
			: i18nBinder.tSync('lobby.home.friendsButton');
	}

	/**
	 * Somebody with a username has already told us their name, so the create and join forms stop
	 * asking for it — the server seats them under it whatever is sent. Somebody signed in who has
	 * not chosen one yet is asked like anybody else: signing in never makes sitting down harder. The field is filled and hidden rather than removed, so every read, validation and
	 * submit path stays exactly as it was — and `required` comes off with it, or the browser would
	 * refuse to submit a form containing a required field nobody can reach.
	 *
	 * A line takes its place saying which name will be used. Silently deciding how the rest of the
	 * table will see somebody is worse than asking them.
	 */
	private useAccountName(name: string | null): void {
		const known = !!name && name.trim().length > 0;
		for (const [groupId, inputId, noticeId] of [
			['host-name-group', 'host-name', 'host-name-known'],
			['player-name-group', 'player-name-step2', 'player-name-known'],
		] as const) {
			const group = getElement(groupId);
			const input = getElement<HTMLInputElement>(inputId);
			const notice = getElement(noticeId);
			if (!group || !input || !notice) continue;

			const seatName = known ? name!.trim() : '';

			group.hidden = known;
			input.required = !known;
			if (known) input.value = seatName;
			notice.hidden = !known;
			notice.textContent = known
				? i18nBinder.tSync('lobby.playingAs', { name: seatName })
				: '';
		}
	}

	/**
	 * The lobby's message panel. Its candidates for the @ autocomplete are the people this reader
	 * may actually write to: whoever is visible in the room, plus their friends — a friend who
	 * hides from the room is still somebody they can reach.
	 */
	private startLobbyChat(session: AccountSession): void {
		const log = getElement('lobby-chat-log');
		const input = getElement<HTMLTextAreaElement>('lobby-chat-input');
		const send = getElement<HTMLButtonElement>('lobby-chat-send');
		const suggestions = getElement('lobby-chat-suggestions');
		if (!log || !input || !send || !suggestions || this.lobbyChat) return;

		// Kept here as well as inside the panel, because telling this reader's OWN lines from
		// somebody else's is what decides whether an arriving message is news at all.
		this.myHandle = session.user?.handle ?? null;

		this.lobbyChat = new LobbyChat({
			log, input, send, suggestions,
			status: getElement('lobby-chat-status'),
			t: (key, vars) => i18nBinder.tSync(key, vars),
			me: () => session.user?.handle ?? null,
			candidates: () => this.chatCandidates,
			deliver: (handles, text) => gameClient.sendDirectMessage(handles, text),
		});

		gameClient.on('directMessage', (data: unknown) => this.receiveDirectMessage(data));
		void this.refreshChatCandidates();
	}

	/**
	 * A message that arrived: added to the log, never spoken over anything and never opening
	 * anything. Since the log lives on its own screen now, an arrival elsewhere in the lobby says
	 * WHO wrote — once, quietly, and without the message itself — and the count waits in the name
	 * of the home button. Silence plus an off-screen log would mean somebody listening never
	 * learns there was anything to go and read.
	 */
	private receiveDirectMessage(data: unknown): void {
		const message = data as { from?: unknown; to?: unknown; text?: unknown } | null;
		if (typeof message?.from !== 'string' || typeof message.text !== 'string') return;
		// The server sends a copy to the sender's OTHER tabs, so the conversation reads the same
		// everywhere (GameHub.DirectMessages). That copy is this reader's own line coming back: it
		// belongs in the log written as theirs, and it is not news. Announcing it would tell
		// somebody they have written to themselves, and counting it would leave an unread mark on
		// a message they wrote.
		const mine = isOwnEcho(message.from, this.myHandle);
		this.lobbyChat?.receive({
			from: message.from,
			to: Array.isArray(message.to)
				? message.to.filter((h: unknown): h is string => typeof h === 'string')
				: [],
			text: message.text,
			mine,
		});
		if (mine) return;
		const viewing = this.viewingMessages();
		this.unreadMessages = unreadAfterArrival(this.unreadMessages, viewing);
		this.labelMessagesButton();
		if (!viewing) {
			this.deps.announce(i18nBinder.tSync('lobby.chat.arrived', { from: message.from }));
		}
	}

	/** Whether the messages screen is the one on show. */
	private viewingMessages(): boolean {
		return getElement('view-messages')?.hidden === false;
	}

	/** The way in says what is waiting behind it, by name rather than by badge. */
	private labelMessagesButton(): void {
		const button = getElement('go-messages-btn');
		if (!button) return;
		button.textContent = messagesButtonLabel(
			this.unreadMessages, (key, vars) => i18nBinder.tSync(key, vars));
	}

	/** Who the @ autocomplete offers: the room this reader can see, plus their friends. */
	private async refreshChatCandidates(): Promise<void> {
		const [room, friends] = await Promise.all([
			fetch('/api/presence/online')
				.then(r => r.ok ? r.json() : null)
				.catch(() => null),
			fetchFriends(fetch),
		]);
		const names = new Set<string>();
		for (const player of parseOnlinePlayers(room)) names.add(player.handle);
		for (const friend of friends) names.add(friend.handle);
		this.chatCandidates = [...names].sort((a, b) => a.localeCompare(b));
	}

	/**
	 * Tables waiting on this player. Read once on arrival, and refreshed when one lands while they
	 * are here — never polled, for the same reason the online list is not: a page you visit, not a
	 * ticker. Saying that one HAS landed is the caller's job (listenForPeople), because it has to be
	 * said from wherever the reader is standing rather than into this block.
	 */
	private async refreshInvitations(): Promise<void> {
		const list = getElement('lobby-invites-list');
		const section = getElement('lobby-invites');
		if (!list || !section) return;

		const pending = parsePendingInvitations(await gameClient.getMyTableInvitations());
		// An empty region would still be a heading and a tab stop for nothing.
		section.hidden = pending.length === 0;

		this.invitesRoster ??= new FriendRoster({
			list,
			empty: null,
			menuLabel: () => i18nBinder.tSync('lobby.invites.menuLabel'),
			rowClass: 'lobby-invite',
			buttonClass: 'lobby-invite__btn',
		});

		const t = (key: string, vars?: Record<string, unknown>) => i18nBinder.tSync(key, vars);
		this.invitesRoster.render(pending.map(invitation => ({
			key: invitation.gameId,
			line: describeInvitation(invitation, id => this.deps.boardNameFor(id), t),
			actionsLabel: t('lobby.invites.actionsFor'),
			actions: actionsForInvitation(invitation).map(action => ({
				key: action,
				label: t(`lobby.invites.${action}`),
				onClick: () => void this.answerInvitation(invitation.gameId, action === 'accept'),
			})),
		})));
	}

	/**
	 * Answer an invitation. Accepting walks the ORDINARY join with the code the server hands back,
	 * rather than growing a second way into a table that would have to be kept in step with it.
	 */
	private async answerInvitation(gameId: string, accept: boolean): Promise<void> {
		const { outcome, inviteCode } = await gameClient.answerTableInvitation(gameId, accept);
		const result = asInviteResult(outcome);
		this.sayInvite(resultText(result, (key, vars) => i18nBinder.tSync(key, vars)));

		if (result === 'joining' && inviteCode) {
			await this.enterTableByCode(inviteCode);
			return;
		}
		await this.refreshInvitations();
	}

	/** Take somebody to a table they have been let into, through the join they already know. */
	private async enterTableByCode(inviteCode: string): Promise<void> {
		try {
			const resolved = await gameClient.resolveJoinCode(inviteCode);
			if (resolved.game) {
				await this.deps.joinTable(resolved.game);
			}
		} catch (error) {
			console.error('Error entering the table we were invited to:', error);
			this.sayInvite(i18nBinder.tSync('lobby.invites.gone'));
		}
	}

	private sayInvite(text: string): void {
		const status = getElement('lobby-invites-status');
		if (status) status.textContent = text;
	}

	/**
	 * Put somebody's name in the message box and hand the keyboard to it. Chosen from the friends
	 * list, so it goes STRAIGHT to the messages screen: the person asked to write, and landing them
	 * on the home page to find the way in themselves would be an answer with a step missing.
	 */
	private startWritingTo(handle: string): void {
		const input = getElement<HTMLTextAreaElement>('lobby-chat-input');
		if (!input) return;
		this.showMessagesView();
		const prefix = `@${handle} `;
		if (!input.value.startsWith(prefix)) input.value = prefix + input.value;
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
	}

	/** Knock on a friend's table. If they say yes, the accept path takes this player there. */
	private async askToJoinTable(gameId: string, handle: string): Promise<void> {
		const { outcome } = await gameClient.requestToJoinTable(gameId);
		const status = getElement('friends-status');
		if (!status) return;
		status.textContent = i18nBinder.tSync(
			outcome === 'ASKED' ? 'lobby.friends.joinAsked' : 'lobby.friends.joinFailed',
			{ handle });
	}

	/**
	 * Everything about this player, in one place with tabs. The profile tab is the account settings
	 * that used to be a dialog; the notices tab is what the lobby is allowed to say out loud.
	 */
	private async showSettingsView(linkReturn: LinkReturn | null = null): Promise<void> {
		showView('view-settings');
		window.history.pushState({ view: 'view-settings' }, '');

		const tablist = getElement('settings-tabs');
		if (tablist) this.settingsTabs ??= new Tabs({ tablist });
		// Opening the settings always lands on the profile, whatever tab was last looked at. A
		// screen that reopens where you left it is right for a place you live in; this is one you
		// visit to change a thing, and "my account" is what "settings" means to somebody arriving.
		this.settingsTabs?.select('settings-tab-profile', { silent: true });
		this.wireLobbyNotices();

		const profile = getElement('settings-panel-profile');
		if (!profile) return;
		await renderAccountSettings(profile, {
			returnUrl: window.location.pathname + window.location.search,
			linkReturn,
			// Rebuild the bar so a rename or a removed provider shows immediately.
			onChanged: () => this.setupAccountBar(),
			onSignedOut: () => { this.setupAccountBar(); this.deps.showHome(); },
		});
	}

	/**
	 * Whether the lobby says who arrives. Kept in the browser rather than on the account: it is a
	 * preference about THIS device's speech, and somebody using a screen reader here and not there
	 * would otherwise have to choose once for both.
	 */
	private wireLobbyNotices(): void {
		if (this.noticesWired) return;
		this.noticesWired = true;
		for (const choice of ['nobody', 'friends', 'everyone'] as const) {
			const input = getElement<HTMLInputElement>(`settings-arrivals-${choice}`);
			if (!input) continue;
			input.checked = lobbyArrivalsSetting() === choice;
			input.addEventListener('change', () => {
				if (!input.checked) return;
				setLobbyArrivalsSetting(choice);
				const status = getElement('settings-notices-status');
				if (status) {
					status.textContent = i18nBinder.tSync(
						`lobby.settings.arrivalsSaved${choice[0].toUpperCase()}${choice.slice(1)}`);
				}
			});
		}
	}

	/**
	 * Subscribe to the things that arrive unasked: invitations, doors opening, people coming and
	 * going. ONCE — this used to live inside setupAccountBar, which runs again on every change to
	 * the account, so the handlers piled up and each event was answered as many times as the bar
	 * had been rebuilt. The visible symptom was a page that never stopped repainting.
	 */
	private listenForPeople(): void {
		if (this.listeningForPeople) return;
		this.listeningForPeople = true;

		// Something landing while they are here is worth saying once — unlike the room changing
		// around them, an invitation is addressed to them personally.
		//
		// Said through the lobby's OWN live region rather than the status line under the
		// invitations: that line lives on the home page, and home is hidden while the reader is on
		// any other screen — the messages one most of all, now that it is somewhere people sit. A
		// live region inside a hidden view is not a quiet announcement, it is no announcement, and
		// a seat expires while a message does not. The list itself is what says it on screen; the
		// status line stays for the outcome of the reader's own answer.
		gameClient.on('tableInvitation', () => {
			this.deps.announce(i18nBinder.tSync('lobby.invites.arrived'));
			void this.refreshInvitations();
		});
		gameClient.on('joinRequestAccepted', (data: unknown) => {
			const code = (data as { inviteCode?: unknown } | null)?.inviteCode;
			if (typeof code === 'string' && code.length > 0) void this.enterTableByCode(code);
		});
		gameClient.on('connected', () => void this.refreshInvitations());
		// Somebody arriving or leaving, and the head count that goes with it. Both are corrected in
		// place; whether the ARRIVAL is said out loud is this device's own choice (see
		// lobbyNotices), because it is a preference about speech here.
		gameClient.on('presenceChanged', (data: unknown) => this.onPresenceChanged(data));
		gameClient.on('presenceCount', (data: unknown) => this.onPresenceCount(data));
	}

	/** Somebody arrived or left. Said once, quietly, and only if this device asked to hear it. */
	private onPresenceChanged(data: unknown): void {
		const event = data as { handle?: unknown; isFriend?: unknown; arriving?: unknown } | null;
		if (typeof event?.handle !== 'string' || event.handle.length === 0) return;

		const isFriend = event.isFriend === true;
		if (!shouldAnnounceArrival(lobbyArrivalsSetting(), isFriend)) return;

		this.deps.announce(arrivalText(
			event.handle, isFriend, event.arriving !== false,
			(key, vars) => i18nBinder.tSync(key, vars)));

		// The room list, if they happen to be looking at it, is simply re-read: it is a page, and
		// a row appearing under somebody's fingers would be worse than a stale one.
		if (getElement('view-online')?.hidden === false) void this.onlineList?.refresh();
	}

	/** The head count changed. Corrected in place; nobody is interrupted to hear a number. */
	private onPresenceCount(data: unknown): void {
		const count = data as { players?: unknown; tables?: unknown } | null;
		const players = Number(count?.players);
		const tables = Number(count?.tables);
		if (!Number.isFinite(players) || !Number.isFinite(tables)) return;
		renderActivity(
			getElement('site-activity'),
			// Only ever a correction: a deployment that publishes nothing has no element to write
			// to, so renderActivity leaves it alone.
			{ activeTables: tables, connectedPlayers: players },
			(key, vars) => i18nBinder.tSync(key, vars));
	}
}
