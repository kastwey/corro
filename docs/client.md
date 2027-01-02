# The client (frontend)

The browser side. Its job is narrow on purpose: **turn input into commands, and turn the
server's replies into an interactive game surface and spoken announcements.** It holds no
authoritative rules — if the client and server ever disagree, the server is right.

Read [accessibility.md](accessibility.md) alongside this: the client's whole reason for
existing is to present the game to a screen reader, and that shapes every decision here.

## Shape of the codebase

- **Vanilla TypeScript, no bundler.** Native ES6 modules (`import './x.js'`), compiled by
  `tsc` and assembled by `frontend/build.js`, which also copies assets and the i18n/sound
  files into `dist/`. There is no React/Vue/framework: the DOM is built and updated by
  hand, which keeps the accessibility semantics under our direct control.
- **A page waits for nothing it can do without.** Its files are named by version and announced in
  advance (`frontend/versionAssets.js`, see [deployment.md](deployment.md)). At startup, independent
  requests go out together, and the voice library never holds the game back.
- **One responsibility per module** under `frontend/src/`. Client-side response handlers
  live in `frontend/src/commands/`; the lobby in `frontend/src/lobby/`.
- **The lobby is a coordinator and its parts.** `lobby/index.ts` builds the page, moves between
  its views and wires the parts together; each part owns one job and its own state, and is handed
  what it needs from the others as a small `deps` object rather than a reference to the lobby:
  `savedGames.ts` ("Your games": resume, reconnect, delete, leave), `createGameForm.ts` (the
  board picker, the staged package and every control that follows it), `joinFlow.ts` (the code
  box, invitation links, re-entry codes, the join form), `social.ts` (the account bar and
  settings, who is online, friends, messages, invitations, presence) and `boardUnlock.ts`
  (unlock codes). No part imports the coordinator or another part. Anything pure sits in a
  DOM-free module beside them (`tableSizes.ts`, `accountSeat.ts`, `unreadMessages.ts`) with its
  own unit test.
- **The game page is a coordinator and its parts too.** `app.ts` builds the board page: it owns
  the order in which things start, the handler of every authoritative state, the active-board
  facade, the board's menus and the key bindings, because each of those reaches into every
  feature. What can be read on its own is a part beside it, built once by `app.ts` with a small
  `deps` object and started (mounted, subscribed) from the place in that order where it always
  ran: `tableRoom.ts` (the table between matches: its view, teams, invitations, who hosts, and through
  `interruptedMatchNotice.ts` the dialog each seat closes once when a stored match could not be
  recovered),
  `tableExit.ts` (leaving or deleting the table), `boardModals.ts` (the dialogs the state asks
  for: auction, trade review, the choice after a roll, trivia), `propertyDialogs.ts` (the dialogs
  a property player opens: manage, trade builder, player and square details, buy), `turnCommands.ts`
  (roll, end turn and buy behind their guards), `boardAudio.ts` (unlocking and loading sound,
  mute, the cursor and token-hop cues), `boardConnection.ts` (connection state and the
  reconnection dialog) and `boardPanels.ts` (the regions Ctrl+F6 walks). State shared by several
  parts has one owner and the others are given an accessor. The pure pieces have their own unit
  tests (`propertySquareLabel.ts`, `boardShortcuts.ts`), and `boardParts.test.ts` refuses a part
  that imports `app.ts` or another part.
- **CSS is modular** under `frontend/css/` (plus `frontend/styles.css` for the property
  board). No preprocessor.

## The connection: how the client talks to the server

Two thin layers sit between the game and the wire:

- **`gameClient.ts` — the transport.** A wrapper over the SignalR hub connection. Every
  server method is one `invoke("MethodName", ...args)` call (e.g. `SheddingPlay`,
  `RollDice`, `DraftPick`). It also subscribes to server-pushed messages (state updates,
  announcements, card reveals). Think of it as the phone line.
- **`gameManager.ts` — the orchestration.** The game logic calls *this*, not the transport
  directly. It resolves "who am I", guards turn-bound actions (`runAsMe(..., {requireTurn:
  true})` speaks a refusal instead of sending a doomed command), and turns transport
  errors into spoken messages. It centralizes the boilerplate every command used to
  repeat.

So a play travels: **game surface → `gameManager.xxx()` → `gameClient.xxx()` → SignalR**.

## Sending events (commands out)

The player acts through the keyboard. The active surface resolves the
keypress to an intent and calls the matching `gameManager` method, which invokes the hub.
Commands are small and explicit — `SheddingPlay(playerId, instanceId, chosenColor)` — and
the **server re-validates everything**; the client's local checks exist only to refuse
fast and speak a helpful reason, never to be trusted.

## Receiving info (state in)

The server pushes two kinds of message:

1. **State updates** — the `GameState`, **projected for you**: your own hand is
   present, every rival's hand is a count, the draw pile is a count. (See
   [server.md](server.md#hidden-information) for how the projection is computed.) The
   client stores this as the current state and repaints.
2. **Match content** — everything in a `GameState` that does not change while the match is
   played: boards, deck catalogues, the rules in effect, the package's tokens, groups and
   wording, and the static part of every square. It is sent **once per match**
   (`MatchContent`), not with every state.
3. **Announcements** — the spoken voice of what just happened (see below).

A state therefore travels **without** its content: it names it (`contentId`) and lists only
the squares something has happened to (`squareStates`, by position). `matchContent.ts` puts
the two back together, and it does so inside `TurnSequencer`, before a state's announcements
are delivered, so nothing downstream ever sees the short form: boards, rules and dialogs read
a complete `GameState`, as they always have. Content the client already holds composes in the
same task. A state naming content it does not hold — a page opened mid-match, a start message
missed — is held, with its announcements and everything behind it, while `gameManager.ts`
asks the server for it (`GetMatchContent`); a transport reconnect during the same match finds
the content still cached and asks for nothing. A state whose content cannot be had (the match
is over, a rematch has begun, the connection went) is dropped with its announcements: the
table message, the new match's own state or the re-join says where the player is.

The client is essentially a function of the latest state: on each update it re-renders the
active surface from scratch (reconciling the DOM to preserve focus), rather than trying to
apply incremental diffs. Simpler, and it keeps the accessible tree correct.

## The voice (announcements)

This is the most important client subsystem and has its own doc —
[accessibility.md](accessibility.md) — but in brief:

- The **server** decides *what* is said (a `game.*` translation key + variables, e.g.
  `game.shedding_played` with the card). The **client** decides *how* it reaches the ear:
  it renders the key with i18next (in the player's language) into an **ARIA live region**
  a screen reader reads aloud, and also into a visual toast for sighted players.
- Announcements are **coalesced into batches** per server action and paced so they don't
  step on each other or on a piece animation still moving. Your *own* actions are flushed
  **assertively** (interrupting), because a screen reader has usually just read the card
  you focused and the polite queue would arrive too late.
- `TurnSequencer` preserves the server's events-before-state contract all the way to the
  accessibility tree. Ordinary batches reach their live region before the paired state.
  For a local hand whose physical card ids change, `cardHandState.ts` arms
  `handUpdatePacing.ts`: authoritative state applies, while `handPanel.ts` alone waits a
  short fixed lead before reconciling its rows. The reader starts the action sentence first
  and naturally appends the later list position, without moving focus out of the hand.
  On a touch screen and on a Mac the hand goes first and the sentence follows, because VoiceOver cuts it short
  to read the card that takes the focus.
- `soundEvents.ts` maps announcement keys to **earcons** (short sounds): dice, card draw,
  a piece hop, a family-specific cue. The package ships the actual `.ogg` files; a missing
  file is simply silent.

## The visual layer

Sighted players get a visual surface in parallel with the spoken/structural one. It is
never the source of authoritative rules and never interferes with the screen reader:

- Visual-only effects (`boardToast`, `cardReveal`, `cardFlight`, `visualNarrative`, the card
  families' rack / table / hand echoes) are **`aria-hidden`**. They never touch the live region, never
  steal focus, never gate the turn.
- `visualNarrative.ts` is the single persistent “latest action” surface for every family. Spatial
  boards host it above the board, card families beside their visual table, and Property reuses its
  printed centre. It consumes reserved, package-neutral `visual*` variables attached to selected
  server announcements and can illustrate a draw, transfer, rack impact, shuffle or private peek;
  existing token animators keep ownership of movement. Property's older curated gain/loss policy
  feeds this same surface, while `boardToast` remains only for transient errors/refusals. Public
  audiences receive only backs/counts; card ids are attached only to the same private audience that
  already hears the identity. The client never infers mechanics from localized prose or package ids.
- The card families in particular have **no spatial board**: the interactive surface is
  the **hand** (an accessible list — `handPanel.ts`), and the "table" (racks, tables,
  discards, direction) is an aria-hidden echo of information already spoken by the status
  line and the announcements.
- `cardArt.ts` renders the optional `assets/cards/<id>.svg` drawing from the package after
  `svgArt.ts` has validated it again against the format's SVG art subset (the server already
  rebuilt it; the client accepts only that canonical form). If it is absent or rejected, it chooses
  a neutral icon from generic type/value data. The renderer never reads
  a package/card/token id to choose a picture, and all art remains `aria-hidden`; the localized
  row label and card help are authoritative.

## Families on the client

A "family" is a game genre (see [game-families.md](game-families.md)). The client keeps
per-family code small and behind a registry:

- **`familyTraits.ts`** — pure data per family (does it roll dice? does it have a toolbar?
  can it trade?). No DOM.
- **`gameFamilies.ts`** — the registry: for each family, how to build its board, what its
  "identity" line says (the status the players panel and the S/C keys speak), and the
  lazy view factory. Card families are built by a shared helper, `makeCardFamily(...)`, so
  they don't each re-wire the same scaffolding.
- **`handPanel.ts`** — the accessible hand, shared by every card family (a roving list,
  containing held cards only, with sort/filter, "what can I play" and an optional
  multi-select mode). This is the single most reused client component.
- **`cardBoardShell.ts`** — the bits every card board repeats: resetting the `#board`
  element from the property grid to a card surface, wiring S / Shift+S for player status,
  and wiring D for the shared pile readout. Extracted once so the convention is fix-once.
- **`*Board.ts`** (`journeyBoard`, `assemblyBoard`, `draftBoard`, `sheddingBoard`,
  `raceBoard`, `trackBoard`, `chessBoard`) — each family's own surface.

Chess is the one family played ON the squares, without dice and without a hand, and its client
is split accordingly:

- **`chessRules.ts`** is pure: squares, the reading of a FEN, attackers, what a typed move means
  and every phrase built from a piece. It never decides what is legal. The server sends the legal
  moves of the side to move, and the client only asks which of them join two squares; its own
  knowledge of how a piece moves serves the *reason* of a refusal and the answers to a question the
  player asks (X, Shift+X, A: attackers, defenders, pins, reach). It also puts the whole position into words
  (`rankSentence`, `fileSentence`, `boardOverview`). It never volunteers a danger.
- **`chessBoard.ts`** draws 64 real buttons and owns the board's keys. My own move is drawn at once,
  before the server answers: it was chosen among the legal moves the server had sent. The answer
  confirms it or puts the piece back, and the sentence is still the server's alone. A move is sent with the
  number of moves already played, so an answer to a position that has gone is refused by the
  server instead of being played in the next one.
- **`takeNextKey`** (`commandPrefix.ts`) is the wait behind its O key, and behind Ctrl+Shift+Space in
  a text box: one keystroke, taken before any other handler sees it, given up when the focus leaves.
- **`chessClock.ts`** counts the time from the moment a state arrives, never from the date of this
  computer, and repaints on the server's tick. It answers T and warns a player about their own last
  minute; the figures themselves are never spoken.
- **`chessPieceArt.ts`** holds one silhouette per piece; `css/chess-board.css` gives it a side.
  It also draws the king beside each player's name, which `tokenIcons.ts` serves as the engine's own
  token for a side.

The actions that are not about a square (typing a move, the list of moves, draw offers, resigning) are
ordinary entries in `actions/availableActions.ts`; those marked `menuOnly` appear only in the **More
game actions** menu. The questions about a square come from `ChessBoard.squareMenuItems`, and
`boardActionMenus.ts` puts them in its context menu and rotor, as it does on the property board.
The other families add their part through two optional methods of `FamilyView`: `gameMenuItems()` for the
game's menu and `squareMenu(cell)` for the menu of a square, where the board has squares.
Resigning is the shared "leave the match" flow with wording of its own (`leaveConfirmation` in
`gameFamilies.ts`).

## i18n

Everything spoken or shown is a **translation key**, resolved by i18next against
`frontend/i18n/locales/{en,es}.json`. A package ships its own translations, which are
**deep-merged over** the app's (the package wins), so a themed game overrides the engine's
neutral words ("piece" → "module") without touching code. Both locales must always define
every key — the translation-parity tests enforce it.

That power is fenced on both sides, because a package is an upload:

- **Where a package may speak.** Its bundle is merged over the `game` vocabulary and its own
  namespaces (`cards`, `squares`, `tokens`…), never over the app's other namespaces — the
  lobby, the account and table pages, the privacy text, server errors, branding.
  `sanitizePackageTranslations` (`i18nBinder.ts`) drops those at the root
  (`ENGINE_ONLY_NAMESPACES`), so a package cannot reword "Leave the table" for everybody.
- **Every translation is untrusted text.** i18next does not escape (`escapeValue: false`), and a
  `game.*` string may be a package's. Write it with `textContent`; where markup is genuinely
  built as a string, wrap every interpolated value in the shared `escapeHtml()`
  (`escapeHtml.ts`, the only escaper). A dialog takes `message` (plain text) or
  `contentElement`; `contentHtml` is the one option that is parsed as markup, and its caller
  escapes. A colour that arrives as data goes through `safeCssColor()` (`safeColor.ts`) before
  it reaches any `style` — escaping stops markup, not `url(...)`.
  `frontend/test/htmlSinks.test.ts` follows every value into `innerHTML`, `contentHtml` and
  `style` with the type checker and fails on one that is neither a literal, a number, escaped,
  nor from its short list of reviewed producers.
- **No inline script.** The pages run under a Content-Security-Policy with `script-src 'self'`,
  so a script that must run before the first paint (the board's language, the default page's
  language redirect) is a classic script file named from `<head>`, never an inline block.

The **lobby** is not translated in the browser at all: `localizePages.js` emits one
pre-translated copy per language at build time, the default at `/` and every other at
`/<locale>/`. A language is therefore a URL, and the selector navigates to it rather than
swapping the strings in place — so the address, `<html lang>` and the text on screen can
never disagree, and a player's language is a link they can share. The saved choice is
written before the jump, because the root page redirects by cookie. The **board** keeps a
single URL (a private session, indexed by nobody) and translates at runtime, resolving its
language before the first paint so a screen reader never starts in the wrong voice.

The game page hosts two surfaces that take turns: the **board** and the **table**
(`tableView.ts`, see [tables.md](tables.md)). The table is what it shows while no match is
running — the roster, the invite code, and the host's way to start the next game. They swap
inside one document on purpose: the chat and voice panels are mounted here, and a navigation
between matches would tear down the LiveKit connection and cut the conversation in half.

## Testing the client

`frontend/test/` runs `node:test` with jsdom: game surfaces, the hand panel, the status
lines and the announcement pipeline are all exercised without a browser. The real-browser
coverage lives in `e2e/` (see [flows.md](flows.md)).

The reusable widgets — the popup menu, tabs, combobox, roving toolbar, the roster list with its
context menu, the checkbox list, the dialog manager, the chess board — also have a **component gallery**
(`src/gallery.html`, `src/gallery/`): one page that mounts one widget from plain data, which
`e2e/tests/gallery.spec.ts` audits state by state and `screen-reader/` listens to with a real NVDA.
See [accessibility.md](accessibility.md#hearing-it-the-component-gallery-and-the-screen-reader-suite).

`accessibilitySettings.ts` keeps how this player wants the game read, in the browser and on their
account, and tells what is on screen when it changes. A board asks it through a dependency
(`squareFirst`), so the board itself knows nothing about accounts or storage.

## Local session recovery

Corro requires no account. The browser stores the games this player may resume under the
same-origin `localStorage` key `corro_games`. Each entry contains the game id, player id,
private re-entry credential, display name, piece and host flag. Entries expire after seven
days.

`GameSessionStore` in `sessionUtils.ts` owns this data. The lobby uses it to render “Your
games” and removes entries the server no longer knows; the in-game page uses it to
re-authenticate after refresh or reconnect. The credential is sent explicitly over
SignalR and is never placed in a cookie or URL.
