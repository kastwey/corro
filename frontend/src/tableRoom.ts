/**
 * The table this page belongs to (docs/tables.md), as the page lives it: the view shown whenever
 * no match is running, the team arrangement, the invitations that reach a seated player, and
 * everything the server says about the table. Owns who hosts it right now, its latest roster
 * and what its package says about its bots.
 */
import type { AnnounceFn } from './announcer.js';
import type { AnnouncementGate } from './announcementGate.js';
import { randomBotName } from './botNames.js';
import { diceControl } from './diceControl.js';
import { dialogManager } from './dialogManager.js';
import { resetEndScreen, showEndScreen } from './endScreen.js';
import { teamDisplayName } from './enginePalette.js';
import { familyBotsHaveStrength } from './familyTraits.js';
import { requestFriendAtTable } from './friends.js';
import { gameClient } from './gameClient.js';
import type { AnnouncementEvent } from './gameClient.js';
import { gameManager } from './gameManager.js';
import { i18nBinder, tSync } from './i18nBinder.js';
import { createInterruptedMatchNotice } from './interruptedMatchNotice.js';
import { promptForBotName } from './lobby/botNameForm.js';
import { TableBotSetup } from './lobby/botSetup.js';
import { contentLanguageName } from './lobby/contentLanguage.js';
import { copyToClipboard, parseHubErrorCode, translateServerError } from './lobby/ui.js';
import type { GameInfo } from './models.js';
import { GameSessionStore } from './sessionUtils.js';
import {
	asInviteResult, asSendInviteResult, parsePendingInvitations,
	resultText as inviteResultText, sendResultText,
} from './tableInvites.js';
import { tableView } from './tableView.js';
import { teamPanel } from './teamPanel.js';
import { setPackageTokens } from './tokenIcons.js';
import { voicePanel } from './voicePanel.js';

// Helper to create AnnouncementEvent
const createAnnouncement = (key: string, vars: Record<string, any> = {}): AnnouncementEvent =>
	({ key, vars });

/** What the table needs from the game page. */
export interface TableRoomDeps {
	gameId: string;
	/** This browser's seat at the table. */
	session: { playerId: string; playerSecretId: string; isHost?: boolean };
	/** Whether this is a touch screen, as the page decided when it started. */
	touch: boolean;
	/** The page's announcer. */
	announce: AnnounceFn;
	/** The confirmed ways out of the table. */
	tableExit: {
		confirmLeaveTable: (tableId: string) => void;
		confirmDeleteTable: (tableId: string, session: { playerId: string; playerSecretId: string }) => void;
	};
	/** Whether the package's words and guide were already asked for (the page owns that). */
	packageClaimed: () => boolean;
	claimPackage: () => void;
	loadPackageAssets: (packageToken: string) => Promise<void>;
	/** Tells the page which game this table plays, before its match starts too. */
	setTableGame: (gameType: string | undefined) => void;
	/** Whether the next authoritative state should claim the keyboard for the game surface. */
	setFocusGameOnNextState: (focus: boolean) => void;
	/** What paces an action's consequences to its token; absent until the page has built it. */
	gate: () => AnnouncementGate | undefined;
	/** Closes the dialogs a match's own state had open: there is no state left to close them. */
	closeMatchDialogs: () => void;
}

export interface TableRoom {
	/** Whether this player is the host right now. */
	amHost: () => boolean;
	/** Mounts the table view and the team panel. Called once, where the page builds its controls. */
	init: () => void;
	/** Subscribes to the table's events. Called once, where the page wires its server updates. */
	subscribe: () => void;
}

export function createTableRoom(deps: TableRoomDeps): TableRoom {
	const { gameId, touch, tableExit, announce, loadPackageAssets } = deps;
	const playerSession = deps.session;

	/**
	 * Whether I am the host RIGHT NOW. The saved session only records who created the table, and
	 * the sceptre moves: a host who leaves passes it on, and a host can hand it over on purpose.
	 * Read from the authoritative table whenever one arrives, so the controls that belong to the
	 * host follow the table rather than a stale note this browser wrote when it first sat down.
	 */
	let hostId: string | null = playerSession.isHost ? playerSession.playerId : null;
	const amHost = (): boolean => hostId === playerSession.playerId;

	/**
	 * What this table's package says about its bots: the board's own names for them, and the
	 * strengths they can play at. Filled when the package arrives.
	 */
	const tableBots = new TableBotSetup(() => gameClient.getTablePackage());

	/**
	 * Tables asking for this player while they sit at another one. Read when the page starts and
	 * whenever one lands, never polled — an invitation is addressed to them personally, so it is
	 * worth saying once, and the room changing around them is not.
	 */
	const refreshMyInvitations = async (): Promise<void> => {
		const pending = parsePendingInvitations(await gameClient.getMyTableInvitations())
			// Not the table they are already sitting at, and not doors they knocked on: there is
			// nothing to answer about either.
			.filter(invitation => invitation.gameId !== gameId && !invitation.asked);
		tableView.showMyInvitations(
			pending.map(invitation => ({ gameId: invitation.gameId, from: invitation.invitedBy })));
	};

	// ── The table, between matches ────────────────────────────────────────────
	/**
	 * Fetch the board's words and guide while the table is still waiting. A match no longer begins
	 * with a page load, so a game's first announcements can now be spoken before its package would
	 * have arrived — the bank reporting its stock in the engine's generic nouns instead of the
	 * board's, or F1 opening an empty guide. The table knows which package it is about to play, so
	 * the game's voice is ready before the game is.
	 */
	const preloadTablePackage = (packageToken: string | null | undefined): void => {
		if (!packageToken) return;
		if (deps.packageClaimed()) {
			// A page that began inside a match took the board's words from the game state and never
			// asked for its package, but the table is about to need what it says about its bots.
			if (!tableBots.ready) {
				void tableBots.load().catch(error => console.error('Could not load the bot options:', error));
			}
			return;
		}
		deps.claimPackage();
		// The package FIRST, and through the hub: it carries the board's pieces (which only the
		// package knows, and which a table cannot read off a game state it does not have), and
		// asking re-stages the package when the process no longer holds it. Its translations and
		// guide are served by token, so they can only be fetched once that has happened — after a
		// server restart the table otherwise named every piece by its raw id.
		void tableBots.load()
			.then(pkg => {
				if (pkg?.tokens) setPackageTokens(pkg.tokens);
				return loadPackageAssets(packageToken);
			})
			.then(() => {
				void i18nBinder.applyI18n();
				// applyI18n only reaches `data-i18n` markup, and the roster is built imperatively:
				// rebuild it now that the package's own words exist.
				if (currentTable) applyTable(currentTable);
			})
			.catch(error => console.error('Could not load the table package:', error));
	};

	// Arriving at a table with no match running: the server answers an authenticated join with
	// the roster instead of a state. Focus is NOT moved — this is where the page starts, and the
	// startup flow already decides what to read first.
	/** One authoritative table document, applied to everything the table is made of. */
	let currentTable: GameInfo | null = null;
	const applyTable = (table: GameInfo): void => {
		currentTable = table;
		// Who holds the sceptre is the table's to say, not this browser's.
		hostId = table.hostId ?? hostId;
		tableView.setTable(table);
		teamPanel.render(table);
		// Voice belongs to the TABLE, so its switch is read from the table document. The game
		// state that used to carry it simply does not exist between matches, which left the panel
		// believing the room was closed at the very moment a group most wants to talk.
		voicePanel.setGameEnabled(!!table.voiceChatEnabled);
		// Its settings can be looked at before there is a match.
		deps.setTableGame(table.gameType ?? undefined);
	};

	/** The table of a match that just ended, while its last move is still being told. */
	let endedTable: GameInfo | null = null;

	/**
	 * The notice that a stored match could not be recovered. It rides the table document, so it is
	 * looked for wherever one is shown; the server remembers which seats have still to close it.
	 * It belongs to the table: when the table leaves the page (`leaving`, below) it goes too,
	 * closed or not.
	 */
	const matchLostNotice = createInterruptedMatchNotice({
		dialogManager,
		t: key => tSync(key),
		acknowledge: id => gameClient.acknowledgeInterruptedMatch(id),
		myPlayerId: () => playerSession.playerId,
		amHost,
	});

	/** Hand the page to the table: its own controls in, the match's out. */
	const enterTableView = (table: GameInfo, options: { focus?: boolean } = {}): void => {
		// A match that was lost while this page was in it sent no last state, and only a state
		// closes the dialogs a state opened (an auction, a choice of piece, a question). They are
		// about a match that no longer exists, and they would keep the notice waiting for ever. A
		// match that ENDED is different: its last state has already settled them, and what is
		// open now is its end screen.
		if (!gameManager.getCurrentGameState()?.isGameOver) deps.closeMatchDialogs();
		applyTable(table);
		// The dice button lives in the page HEADER, outside the board's layout, so hiding the
		// board never hid it: at a table it sat there answering "it is not your turn" — at a
		// table where nobody has a turn at all. Every game state sets its visibility again.
		diceControl.setVisible(false);
		tableView.show(options);
		preloadTablePackage(table.packageToken);
		matchLostNotice.reconcile(table);
	};

	function init(): void {
	// The table this page belongs to (docs/tables.md). It is shown whenever no match is running —
	// between two games, or on arriving at a table that has not started one — and the board takes
	// the page back when one starts. Deliberately NOT a separate page: chat and voice are mounted
	// here, and a navigation would drop the LiveKit connection and cut the conversation in half.
	tableView.init({
		t: (key, vars) => tSync(key, vars as Record<string, any> | undefined),
		isHost: () => amHost(),
		start: () => gameClient.startGame({ gameId, hostId: playerSession.playerId }),
		// However the match took the page: the host's start seen live, or the first state of a
		// match that started while this seat was away, which is all a returning seat is sent.
		leaving: () => matchLostNotice.dismiss(),
		setContentLanguage: language => gameClient.setContentLanguage({
			gameId, hostId: playerSession.playerId, language,
		}),
		loadRules: () => gameClient.getTablePackage(),
		translateDom: element => void i18nBinder.applyI18n(element),
		saveRules: ruleValues => gameClient.setTableRules({
			gameId, hostId: playerSession.playerId, ruleValues,
		}),
		addBot: () => void tableBots.open({
			needsStrength: familyBotsHaveStrength(currentTable?.gameType),
			stillOffered: () => {
				const chair = document.getElementById('table-add-bot');
				return !!chair && !chair.closest('[hidden]') && !document.querySelector('dialog[open]');
			},
			onSlow: () => announce(createAnnouncement('lobby.botOptionsLoading', {}), { instant: true }),
			onFailed: () => announce(createAnnouncement('lobby.botOptionsFailed', {}), { instant: true }),
			show: strength => promptForBotName({
				t: (key, vars) => tSync(key, vars),
				// This board's own names when it declares any; the engine's theme-less list otherwise.
				rollName: current => randomBotName(key => tSync(key), current, tableBots.nameKeys),
				strength,
				initialStrength: tableBots.initialStrength,
				returnFocusTo: 'table-add-bot',
				show: options => dialogManager.show(options),
				close: () => dialogManager.close(),
				onSubmit: (name, elo) => {
					tableBots.rememberStrength(elo);
					void gameClient.addBot({ gameId, hostId: playerSession.playerId, name, elo });
				},
			}),
		}),
		removeBot: botId => gameClient.removeBot({
			gameId, hostId: playerSession.playerId, playerId: botId,
		}),
		backToLobby: () => { window.location.href = '/'; },
		abandon: () => tableExit.confirmLeaveTable(gameId),
		deleteTable: () => tableExit.confirmDeleteTable(gameId, playerSession),
		makeHost: id => gameClient.transferHost(id),
		// The same end screen the match raised, on demand. The once-guard is cleared first: it
		// exists to stop repeated state pushes re-opening a dismissed screen, not to stop a
		// player from asking to see the result again.
		showStandings: match => {
			resetEndScreen();
			showEndScreen(match, playerSession.playerId, {
				onDismissed: () => tableView.show({ focus: true }),
			});
		},
		announce: text => announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
		// A refused hub call carries its reason as a code; the table speaks the reason.
		explainError: error => {
			const code = parseHubErrorCode(error);
			return code ? translateServerError(code) : null;
		},
		copy: (text, buttonId) => copyToClipboard(text, buttonId),
		// Read at render time, not captured: the code is minted on the first authenticated join,
		// so the session may gain one after this page started.
		rejoinCode: () => GameSessionStore.getGame(gameId)?.rejoinCode ?? null,
		// Asking somebody at this table, by seat. The list of who is online is opt-in, so without
		// this a player who keeps to themselves there could never be asked by the people they
		// actually play with. The outcome is spoken through the game's own announcer rather than a
		// second live region.
		selfPlayerId: () => playerSession.playerId,
		// Friends who are connected and not already playing. The friends list says which of them
		// is at a joinable table; anybody NOT deep in a game is somebody who could come here.
		// Who is connected, visible to this player and open to an invitation — the server's answer,
		// not a filter applied here. It used to be "my accepted friends", which listed people who
		// were asleep and hid people who would gladly have come.
		invitablePlayers: () => gameClient.getInvitablePlayers(gameId),
		inviteMatchCount: count => tSync(touch ? 'table.inviteMatchesTouch' : 'table.inviteMatches', { count }),
		// An invitation to another table, answered from this one. Accepting LEAVES this table: the
		// lobby takes it from there with the code the server hands back, so there is one way into a
		// table rather than a second that would have to be kept in step with it.
		answerInvitation: async (inviteGameId: string, accept: boolean) => {
			const { outcome, inviteCode } = await gameClient.answerTableInvitation(inviteGameId, accept);
			const result = asInviteResult(outcome);
			announce(createAnnouncement('_raw', { text: inviteResultText(result, tSync) }),
				{ instant: true, afterInteraction: true });
			if (result === 'joining' && inviteCode) {
				// Leaving is a navigation, not a command: the lobby is where joining lives.
				// The lobby's own invite-link parameter, so this walks the join everybody else
				// walks rather than a second way in.
				window.location.href = `/?code=${encodeURIComponent(inviteCode)}`;
				return;
			}
			await refreshMyInvitations();
		},
		// Asking somebody to this table by public name, and answering whoever asks to be let in.
		// Both spoken through the game's own announcer rather than a second live region.
		invite: async (handle: string) => {
			const { outcome } = await gameClient.inviteToTable(gameId, handle);
			announce(createAnnouncement('_raw', {
				text: sendResultText(asSendInviteResult(outcome), handle, tSync),
			}), { instant: true, afterInteraction: true });
		},
		answerJoinRequest: async (handle: string, accept: boolean) => {
			const { outcome } = await gameClient.answerJoinRequest(gameId, handle, accept);
			announce(createAnnouncement('_raw', {
				text: tSync(outcome === 'ADMITTED'
					? 'table.joinRequestAdmitted'
					: outcome === 'DECLINED' ? 'table.joinRequestRefused' : 'table.inviteRefused',
					{ handle }),
			}), { instant: true, afterInteraction: true });
		},
		askToBeFriends: async (playerId: string) => {
			const result = await requestFriendAtTable(fetch, gameId, playerId);
			// tSync, not the local t: that one prefixes `game.` for the board's own strings, and
			// these belong to the table.
			announce(
				createAnnouncement('_raw', { text: tSync(`table.befriend_${result}`) }),
				{ instant: true, afterInteraction: true });
		},
	});

	// Team boards arrange themselves at the table too — the host places everyone before there is
	// a game to play. Its own module because the keyboard contract (roving members, per-person
	// action toolbars, focus put back where the player left it after every authoritative repaint)
	// is the hard part, not the markup.
	teamPanel.init(document.getElementById('table-team-panel'), {
		t: key => tSync(key),
		isHost: () => amHost(),
		teamName: index => teamDisplayName(index, (key, vars) => tSync(key, vars)),
		assign: (playerId, teamIndex) => gameClient.assignTeam({
			gameId, hostId: playerSession.playerId, playerId, teamIndex,
		}),
		fillAtRandom: () => gameClient.fillTeamsAtRandom({ gameId, hostId: playerSession.playerId }),
		announce: text => announce(createAnnouncement('_raw', { text }), { instant: true }),
		error: text => announce(createAnnouncement('_raw', { text }), { instant: true, afterInteraction: true }),
	});
	}

	function subscribe(): void {
	gameClient.on('lobbyState', table => {
		// This is the page's answer to "what is here?", so the table takes the keyboard — but only
		// if nothing else holds it. On a reconnection mid-conversation the player is somewhere on
		// purpose (the chat box, the voice roster) and must not be yanked out of it.
		const nobodyHasFocus = !document.activeElement || document.activeElement === document.body;
		enterTableView(table, { focus: nobodyHasFocus });
		// The board is not what this page is showing, so nothing may claim it later either.
		deps.setFocusGameOnNextState(false);
	});
	// Someone arrived or left, the host changed the shared deck or moved somebody between teams.
	gameClient.on('lobbyUpdated', table => {
		if (endedTable) endedTable = table;
		if (!tableView.isVisible()) return;
		applyTable(table);
		matchLostNotice.reconcile(table);
	});
	// Somebody asking this player to THEIR table while this one is open. Said once, and added to
	// the region only they can see; it never takes the keyboard out of their hands mid-turn.
	gameClient.on('tableInvitation', () => {
		announce(createAnnouncement('_raw', { text: tSync('lobby.invites.arrived') }),
			{ instant: true });
		void refreshMyInvitations();
	});
	gameClient.on('joinRequestAccepted', (data: unknown) => {
		const code = (data as { inviteCode?: unknown } | null)?.inviteCode;
		if (typeof code === 'string' && code.length > 0) {
			window.location.href = `/?code=${encodeURIComponent(code)}`;
		}
	});
	// Read once the hub is up: the page and the connection settle in no particular order.
	gameClient.on('connected', () => void refreshMyInvitations());
	void refreshMyInvitations();
	// Somebody gave up their seat. The roster repaint is silent, so the table is told — including
	// who is holding the sceptre now, which is the part that changes what people can do.
	gameClient.on('playerLeftTable', data => {
		announce(createAnnouncement('_raw', {
			text: tSync('table.playerLeft').replace('{{name}}', data.playerName),
		}), { instant: true });
		if (data.newHostId) {
			hostId = data.newHostId;
			announce(createAnnouncement('_raw', {
				text: tSync('table.hostChanged').replace('{{name}}', data.newHostName ?? ''),
			}), { instant: true });
			if (currentTable) applyTable(currentTable);
		}
	});
	gameClient.on('hostChanged', data => {
		hostId = data.hostId;
		announce(createAnnouncement('_raw', {
			text: tSync('table.hostChanged').replace('{{name}}', data.hostName ?? ''),
		}), { instant: true });
		if (currentTable) applyTable(currentTable);
	});
	// A team move is silent in the repaint that carries it, so the table is told out loud.
	gameClient.on('teamAssigned', data => teamPanel.announceAssigned(data));
	gameClient.on('teamsFilled', () => teamPanel.announceFilled(currentTable));
	// The shared deck belongs to the whole table, so a change is spoken to everyone — not only
	// seen by whoever happens to be looking at the picker.
	gameClient.on('contentLanguageChanged', data => announce(createAnnouncement('_raw', {
		text: tSync('lobby.contentLanguageChanged')
			.replace('{{language}}', contentLanguageName(data.language, key => tSync(key))),
	}), { instant: true }));
	// The match is over and its table is back at rest. The table is revealed BEHIND the end screen,
	// so dismissing the dialog lands on it rather than on an empty board. It waits, as the end screen
	// does, for the last move to be seen and told; the server sends this right after the final state.
	gameClient.on('matchEnded', table => {
		endedTable = table;
		const revealTable = (): void => {
			if (endedTable) enterTableView(endedTable);
			endedTable = null;
		};
		void gameManager.whenCaughtUp().then(() => {
			const gate = deps.gate();
			if (gate) gate.deferVisual(revealTable);
			else revealTable();
		});
	});
	// The host started the next one: the board takes the page back, and the end screen of the
	// PREVIOUS match is forgotten so this one can raise its own.
	gameClient.on('gameStarted', () => {
		endedTable = null;
		resetEndScreen();
		// The table takes its own notice with it: a modal left open would keep the page inert,
		// and the first state could not put focus in the game.
		tableView.hide();
		// Focus must ENTER the game, exactly as it does on a fresh page load. It is claimed on the
		// first state rather than here: the family's home surface (a card family's hand) is built
		// from that state, and focusing the board container before it exists would leave a keyboard
		// player parked outside their own hand.
		deps.setFocusGameOnNextState(true);
	});
	}

	return { amHost, init, subscribe };
}
