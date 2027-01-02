# E2E (Playwright)

Real games, end to end: two browsers (one context per player), the real server with
SignalR, and the `galactic-empire` board in Spanish. The suite verifies
**package ↔ screen coherence**: texts are asserted against the package's own i18n
(`server/Packages/…/i18n/*.json`), never hardcoded.

## How determinism works

Playwright's `webServer` launches the server with `ASPNETCORE_ENVIRONMENT=E2E`
(see `server/Extensions/E2EExtensions.cs`):

- **Scripted dice**: each test enqueues its rolls with `scriptDice(die1, die2)`
  (`POST /e2e/random`). An unscripted roll **fails loudly** — it never falls back to
  real randomness.
- **Unshuffled decks** (`cards.json` order) and **join-order turns** (the host moves
  first).
- **In-memory persistence** (never Cosmos) and `reducedMotion` (tokens snap, no races
  against animations).
- **Round clocks can be aged**: `expireRoundClock(gameId)` (`POST
  /e2e/games/{id}/round-clock/expire`) moves a running turn's clock past its deadline and
  then drives the server's OWN timeout path — command, broadcast and match retirement. The
  rules are not bypassed (the server still refuses to end a turn with time left); a
  scenario that needs a FINISHED timed match simply stops waiting a real minute per turn.
- **A match can be lost**: `strandMatch(gameId)` (`POST /e2e/games/{id}/match/strand`) leaves
  a table at rest saying a match is running with nothing stored to play it on, which otherwise
  takes a server stopped mid-match. Only the stuck table is made up: finding it, ending the
  match and telling every seat are the server's own path, from the first seat that opens it.

Hence `workers: 1`: the dice queue lives in the server process and is shared by every game
in it, so two tests rolling at once would eat each other's script.

That is a property of ONE server, not of the suite — which is why `npm test` runs several
servers instead (see [Running](#running)). Each shard gets its own port, its own dice queue
and its own in-memory persistence, and stays exactly as serial and as deterministic inside
itself as a single-server run.

## Automatic Axe accessibility audit

Every player page loads Axe Core before the application. A browser-side monitor
observes DOM, ARIA, text and interaction changes and runs Axe after each settled UI
update. Synchronous mutation batches are coalesced; if the tree changes while Axe is
reading it, that unstable result is discarded and the settled state is scanned next.
Violations are retained even when the offending dialog or panel later disappears.

The shared fixture in `helpers/test.ts` flushes every live page after each scenario and
fails the test on any violation. Its JSON attachment records the page, transient UI
state, selector, offending HTML, impact and Axe help URL. All specs MUST import
`test` and `expect` from `../helpers/test`, never directly from `@playwright/test`.
`axe-monitor.spec.ts` proves that a short-lived barrier is not lost before teardown.

## Running

```bash
cd e2e
npm install                      # first time
npx playwright install chromium  # first time
npm test                         # sharded: several servers at once (the default)
npm test 1                       # one server, one worker — the classic serial run
npm test 6                       # more shards, if the machine can take it
npm run test:serial              # same as `npm test 1`, without the runner
npm run test:headed              # with a visible browser
npm run report                   # HTML report of the last run
```

Always run from `e2e/` (from the repo root, Playwright would pick up the frontend's
unit tests). The command rebuilds the frontend into wwwroot before starting, so it
always exercises the current code.

`npm test` goes through `run-sharded.mjs`: it builds **once**, then starts one server per
shard on its own port and gives each a slice of the spec files. Anything after the shard
count is passed to every shard (`npm test 4 --grep trade`); naming files yourself
(`npm test 4 tests/race.spec.ts`) hands the split back to Playwright.

Each run records how long every file took (`.durations/`, gitignored) and the next one packs
the slices by TIME rather than by file count — the wall clock is the slowest shard, and these
files are nowhere near equal.

**How many shards.** The default leaves a core per shard spare, because this workload is
CPU-bound: measured on a 16-core machine, the suite went 6.3 min serial → 3.6 at four shards
→ 2.6 at four shards once balanced. Six was slightly faster still and is NOT the default: at
that level the machine saturates and tests start losing races they win every time on their
own. A flaky accessibility gate is worth less than a slow one. Deadlines widen automatically
with the shard count for the same reason (`playwright.config.ts`).

The cost is Chromium, not the servers: profiled during a run, the .NET servers used 2.6% of
the machine and the browsers 18%+ (undercounted — a renderer process per context, created and
destroyed per test). Roughly a quarter of the time is the Axe audit itself, and it is not
waste: instrumenting it showed 0–2 of every 2–37 scans per page repeat a DOM state. It is
doing exactly the work the accessibility gate asks for.

A shard is also the natural unit for CI: N parallel jobs, each `npm test 1 --shard=i/N`.

## Visual-review screenshots

The `*-screenshot.spec.ts` scenarios capture named full-page images with
`helpers/screenshot.ts`. Each image is an attachment in Playwright's managed
`test-results/` output and is available through `npm run report`. Tests must not write
screenshots directly into the `e2e/` root: managed artifacts are refreshed by
Playwright, while root-level files accumulate stale visual states.

## Scenarios

| Spec | Covers |
|---|---|
| `trade.spec.ts` | Full trade between two browsers: group names (not hex), per-property prices in board currency (never euros), Enter accepts from any line, the swap propagates to both boards. |
| `manageProperties.spec.ts` | Rows read group names and the price in the board's currency word; Shift+F10 opens the context menu INSIDE the modal and mortgages from it. |
| `auction.spec.ts` | Declining opens the auction on every screen; a lone bidder wins the moment the last rival passes (no timer wait); the win is announced in board currency and ownership propagates. |
| `smoke-en.spec.ts` | The same purchase circuit in English: the package's and the app's EN texts. |
| `connection.spec.ts` | Mid-game disconnect: announcement + tag in the players list and turn indicator, the `t` key voices the absence, and the rejoin is announced (first-person for the returning player). |
| `match-content.spec.ts` | What a match is played with is told once: read on the SignalR connection itself, `MatchContent` arrives once at start and before the first state, every `GameStateChanged` names it (`contentId`) and carries none of it, and the squares travel as the ones something has happened to. A transport drop neither resends nor asks for it; a reload mid-match asks once and redraws the same board (owned and mortgaged squares, tokens, currency wording, the rules in effect) or the same hand (card names and art); a rematch after the host changes a rule is told new content and reads its rules from it. |
| `match-lost.spec.ts` | A stored match that cannot be restored: the lobby row reads in progress until a seat opens the table, then the match is over and the table at rest; the host on arrival and a guest who never left each get one native dialog (host and guest wording, Spanish and English, both themes, a phone with its button on screen and hittable) that keeps the help shortcuts out, closes by button or Escape and leaves focus on the table heading or where the player was; the answer to the server is sent once, a reload or another device of a seat that closed it shows nothing, another device of a seat that did not shows it, and the host starts the next match. |
| `axe-monitor.spec.ts` | Mutation-driven Axe auditing retains a barrier from a transient UI state after that element disappears. |
| `lobby-accessibility.spec.ts` | Lobby-only Axe states: both themes, runtime language switch, create/join validation, invalid and successful `.corro` uploads, upload removal, unlock prompt/feedback, saved-game actions, and the complete hidden-package lifecycle (reveal → persist → delayed stage → create → code-free guest → browser board). |
| `shedding-match-end.spec.ts` | A shedding match that actually ENDS: a whole Four Colours round played out card by card (the deal predicted from `cards.json`, playability read off the hand the server sends), plus the regression for a rounds ending that also announced a loss on the target it was not being played to. |
| `chess.spec.ts` | Two people at the chess board, one in Spanish and one in English: the colour chosen by the host, told to whoever joins and changed at the table; the board introduced and explored, picking up, putting back and playing by keyboard, the reason for every refusal, whole ranks and files read from any square, the board overview, how far a piece gets, going to the pieces mentioned and back, to a piece by its letter, the lines a move opened, typed moves, capture, check, checkmate and stalemate with their end screens, the draw offer declined, repeated and accepted, resigning, castling, a promotion that is backed out of, a reconnection mid-match and a second match at the same table. |
| `chess-bot.spec.ts` | A chess bot with scripted engine replies: the strength chosen in the lobby is the one the engine is asked for, the bot answers a move, opens when it has White, declines an early draw offer and accepts a level late one, and plays the next match at once. |
| `chess-clock.spec.ts` | Chess against the clock: the time control chosen in the lobby, with its two numbers only for a custom one; the clocks waiting for both first moves, T and the menu telling the time, the flag ending the match, a draw when the opponent has a bare king, the low-time warning heard by one player alone, a reload that gives no time back, and the clocks on a phone. |
| `keyboard-help.spec.ts` | Alt+F1: every key says what it does and does nothing, on the chess board, from the chat and over a hand of cards; what it says is on screen in both themes, and it ends with Escape or when a dialog takes the focus. |
| `header-toolbar.spec.ts` | The bar at the top of every table: one Tab stop reached with Ctrl+Shift+F6 from the board, the help and settings menus with what each opens, says and gives back, in both themes; and on a phone, with the button that turns the sound on. |
| `accessibility-settings.spec.ts` | How each game is read, chosen in the lobby under the game's name and in the middle of a match, where a game with nothing to choose offers nothing: kept in the browser without an account, carried by the account to another device, refused by the account and said so, and the dialog on a phone. |
| `chess-touch.spec.ts` | Chess on a phone: the colour chosen and told, size, separation and reach of every square and control, tap to pick up and play, a typed move and the draw answer from the action bar, the move list, the overview and the way to a piece from the game's menu, the menu of a square by long press and its rotor actions, promotion, and dialogs that fit in portrait and scroll in landscape. |
| `board-touch.spec.ts` | The race, track and trivia boards on a phone, from both seats: no sideways scroll, size and separation of every square, its name, its menu by tap and by long press with the focus returning to it, the turn played from **More game actions**, my pieces and my square, a trivia landing chosen with a tap, the shake and the rotor actions, in both themes. |
| `hand-touch.spec.ts` | The games with no board on a phone: one card per line with 44px buttons, the menu of a card by long press, the draw and every status question from **More game actions**, a refused draw with its reason, and the rounds of the word games, in both themes. |
| `voice.spec.ts` | Optional voice lifecycle with two players: deployment-gated lobby choice, host enable/disable, opt-in unmuted join, presence, active-speaker query, local volume, reversible host mute and every settled Axe state. |
| `gallery.spec.ts` | The component gallery (`/gallery.html?story=<id>`): every reusable widget alone — popup menu with submenu and refused entry, tabs, combobox with its late-spoken count, toolbar, roster list with Shift+F10 menu, checkbox list, the two dialog voices, the card hand (play, refused card, help, menu, draw, discard), the text chat with its mention list and an arriving message, the trade builder with its spoken validation and the review — walked with the keyboard, Axe at every state, both themes. The `screen-reader/` suite hears the same pages with NVDA. |

## Writing a scenario

All the plumbing lives in `helpers/game.ts`:

- `newPlayerPage(browser, locale?, { reducedMotion? })` — isolated per-player context,
  aria-live capture and automatic Axe monitoring.
- `createGame(page, name, board, { houseRules? })` / `joinGame` / `startGame` — the lobby
  flow through the real UI; `houseRules` flips the package's declared toggle rules.
- `scriptChessReplies(moves, score?)` / `lastChessRequest()` / `setChessPosition(gameId, fen)` —
  the chess engine's queue, what it was asked, and a running match put in any position. Queue the
  replies BEFORE the bot gets the turn: it never invents a move.
- `setChessClock(gameId, whiteMs, blackMs)` — leaves a running timed match with a clock short of
  time, so a spec reaches the warning or the flag without waiting for it.
- `spoken(lang, key, vars)` + `expectSpoken(page, line)` — a `game.*` sentence from the locale file
  with its blanks filled, and the wait for it. `forgetAnnouncements(page)` makes the next wait
  accept only something new.
- `roll(page, d1, d2)` / `buyPendingProperty(page)` / `actionButton(page, id)`.
- `expectAnnouncement(page, /regex/)` — asserts what a screen reader WOULD hear.
- `packageI18n` / `packageManifest` / `packageCards` / `appI18n` — the source of truth for
  texts, rules and decks. The package helpers read the shipped packages first and the E2E
  fixtures below second, so a fixture is addressed by id exactly like a shipped board.

Everything under `fixtures/packages/` is injected as an additional package root **only**
when the server runs in E2E mode, deliberately absent from `server/Packages/` and from
production publish artifacts:

- `hidden/` — code `e2e-hidden`; use it to test the unlock gate instead of relying on
  hidden packages.
- `one-play-match/` — a shedding deck of five cards dealing ONE each, played as a single
  penalty round with the target score at 1. It exists because that combination cannot be
  reached through a shipped package (the lobby hides the target field under a rounds
  ending), and it turns a whole match into one key press.
- `coup-at-once/` — a journey deck where everybody rolls from the start, the first player holds
  the immunity against the one attack, and the second holds that attack. The shipped deck needs
  some thirty turns to reach a coup fourré, or an attack with two rivals to choose from.

A fixture is a real package and the server validates it on load, but `dotnet test` never
sees it — `KeyIntegrityTests` walks `server/Packages` only. Check one by hand with
`dotnet tools/Corro.PackageCli/bin/Debug/net10.0/corro-package.dll validate e2e/fixtures/packages/<id>`.

Known gotchas:

- The aria-label of the square the exploration cursor RESTS ON is deliberately never
  rewritten (so JAWS doesn't re-read it). Assert ownership on the OTHER player's page —
  which also proves cross-client propagation.
- The lobby's token radios are invisible by design and the long create form defeats
  Playwright's scroll-into-view: lobby controls are driven with `dispatchEvent('click')`
  / `evaluate`, not positional clicks.
- The announcer CLEARS the live region ~300 ms after writing. The collector reads the
  MutationRecords (added nodes keep their text after removal), never the current
  `textContent` — reading it in the callback can arrive late and miss the line.

## Running only what a change could break

`npm test` runs everything, and so do the pre-push hook and CI. That is the gate and it stays the
gate. For the inner loop there is a narrower run:

```bash
npm run test:map          # once: measure which modules each spec exercises (a slow full run)
npm run test:affected     # then: run only the specs that could care about your changes
npm run test:affected HEAD~3   # against another base (default: origin/main)
```

The map is **measured, not written**. A hand-kept list of file → spec answers this question wrongly
the first time somebody adds a module and forgets to update it, and it does so in silence. So
`test:map` records it from a real run using V8 coverage (`helpers/coverage.ts`), keyed on whether a
module's functions actually RAN — not on whether it loaded, which would be useless here, since the
lobby statically imports nearly everything.

Every rule fails **open**: a changed file the map cannot account for — a brand-new module, anything
under `server/`, the harness itself — means "run the whole suite", and it says so. The day this
narrows too far is the day an accessibility regression ships, so it is never allowed to be the
thing that decides a change is safe.

What it actually buys, measured on this suite (the full run is 160s):

| changed | specs selected | time |
| --- | --- | --- |
| `frontend/src/forbiddenBoard.ts` | 1 of 39 | ~13s |
| `frontend/src/raceBoard.ts` | 3 of 39 | |
| `frontend/src/privacyPage.ts` | 1 of 39 | |
| `frontend/src/comboBox.ts` | 10 of 39 | ~61s |
| `frontend/src/announcer.ts` | 35 of 39 | |
| `server/**`, a new module, the harness | all | 160s |

### The one judgement call

Everything above is measured except one rule, and it is the only one that can make the selection
WRONG rather than merely slow.

The map is honest that 38 of 39 specs exercise the lobby: every scenario creates its game through
it. But a game spec does not TEST the lobby — it passes through it to reach a board. What it
genuinely depends on is the handoff: that the game comes out configured the way it asked for. So a
change to the pre-game surface ALONE selects the specs whose subject that surface is, plus one spec
per way a game can be set up from it — seats, teams, content deck, house rules, a bot's strength,
and a plain create-and-join. That was the 10 above when it was measured, before the two specs about
a bot's strength joined the lists.

Those representatives are not decoration. When the game picker became a combobox, the spec it broke
was `race.spec` — "a taken colour says who holds it" — and not one lobby spec: staging repainted the
seat list and wiped the seat the test had chosen. `race` is in the list because it is the only spec
that picks a seat at all.

The stricter version — lobby specs only — is 44s, and buys those 17 seconds with exactly that hole.
The lists live at the top of `affected.mjs` so the trade can be argued with.

Note what the rule keys on: which MODULE changed, not how many specs it drags in. `announcer.ts`
also selects 35, and narrowing it would be wrong — it is the voice of the game, not of the lobby.

### Keeping the map honest

Rot is safe by construction, in all three directions a map can rot:

- **A new module.** The map has never seen the file, so no rule accounts for it and the run falls
  open to everything.
- **A new spec.** `affected.mjs` checks that every spec file on disk appears in the map, and runs
  the whole suite when one does not — a spec the map has never measured has no recorded reason to
  be selected, and would otherwise sit there silently never running.
- **A lobby module nobody adds to the narrowing list.** It keeps the measured selection, which is
  the whole suite.

So forgetting costs time, never coverage. Still, don't rely on it: **re-run `npm run test:map`
whenever you add a spec or a frontend module**, or the inner loop quietly degrades to the full run
it was meant to avoid. The map is a build artefact of the suite, not a source file — regenerate it
rather than editing it.
