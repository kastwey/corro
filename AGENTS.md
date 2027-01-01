# AGENTS.md — Corro Online

This is the single authoritative instruction file for every coding agent working in this
repository. GitHub Copilot reads it directly; Claude Code imports it through `CLAUDE.md`.
Do not duplicate these rules in tool-specific instruction files. Update this file instead.

For **how the system is built** (architecture, client, accessibility, server, game
families, end-to-end flows), see the prose docs in [docs/](docs/README.md). This file is
the *rules*; those docs are the *map*.

Repeatable multi-step procedures — running and narrowing the test suites, proving that a
regression test actually fails without its fix — live as skills in
[.claude/skills/](.claude/skills/). They carry the *steps* and point back here for the rules, so
this file stays the single place a rule is written. Claude Code loads a skill only when it is
relevant, which keeps procedure out of every session's context; anyone else can read one as
ordinary markdown.

Before designing or implementing any new or changed gameplay feature, use [designing-game-features](.claude/skills/designing-game-features/SKILL.md).

## What this project is

Multiplayer, **accessibility-first** Corro for screen-reader users (JAWS,
NVDA). Vanilla TypeScript frontend (no bundler, native ES6 modules) + .NET 10
backend with real-time SignalR. The server is **authoritative**; the client only
displays state and drives visuals.

## Build, run & test

Frontend (from `frontend/`):

```bash
npm install
npm run build        # compile TS + copy assets to dist/ ("Build completed successfully!")
npm test             # all node:test suites (tsx)
node --import tsx --test test/<file>.test.ts   # a single suite
```

Backend (stop any running CorroServer first to release the build lock):

```bash
# PowerShell: Get-Process -Name CorroServer -ErrorAction SilentlyContinue | Stop-Process -Force
dotnet build server/CorroServer.csproj -p:SkipFrontendBuild=true --nologo
dotnet test server.tests/CorroServer.Tests.csproj --nologo
```

E2E (Playwright, real browsers + real server with scripted dice — see `e2e/README.md`):

```bash
cd e2e && npm test   # run from e2e/, NEVER from the repo root
```

`npm test` shards the suite across several servers, one per port, each running its slice
serially with its own scripted-dice queue — the determinism is unchanged, the wall clock is
not. `npm test 1` is the classic single-server run when a failure needs to be pinned down.

For the inner loop, `npm run test:affected` runs only the specs that could care about your
changes, chosen from a **measured** spec → module map. **Adding a spec or a frontend module
means re-running `npm run test:map`** (a slow full run, so do it once the change settles).
Skipping it never loses coverage — an unmapped spec or module falls open to the whole suite,
which `affected.mjs` enforces — but it does throw away the speed-up. Never hand-edit the map.

Always finish a change by running the frontend tests (incl. translation parity)
**and** `dotnet test`; run the E2E suite when the change touches a flow it covers
(lobby, trades, purchases, announcements).

### Remote sessions (Claude Code on the web)

A cloud session starts from a bare container: repository and Node, and none of the four gates
above except the frontend one. `.claude/hooks/session-start.sh` (registered in
`.claude/settings.json`) installs the rest before the session begins — PowerShell, the .NET SDK,
both `node_modules`, the Playwright browser — and compiles the server once so the first
`dotnet test` is a test run. It also points the clone at the shared pre-push hook below, which a
fresh container never inherits (`core.hooksPath` is per-clone config, so that gate was silently
absent in every remote session). It does nothing on a local machine (`$CLAUDE_CODE_REMOTE`), where
`tools/dev.ps1` owns that job, and nothing on a second run: about half a minute from empty, a few
seconds once the container image has it. **An agent in a remote session has no excuse for an
unrun gate** — if one of them will not start, say what failed rather than skipping it.

### Pre-push hook (blocks a red push)

A shared `pre-push` hook (`.githooks/pre-push`) refuses to push to ANY branch when the suites
are red: it always checks repository conventions, runs the frontend (build + `npm test`) and
backend (build + `dotnet test`) suites, and runs E2E only when `RUN_E2E=1` (it needs a built
server + installed Playwright browsers, so it stays opt-in). `tools/dev.ps1` installs it
idempotently on startup, and so does the remote session-start hook above; when using another
development path, enable it once per clone:

```bash
pwsh -File tools/install-hooks.ps1        # sets core.hooksPath=.githooks
RUN_E2E=1 git push                         # include E2E in this push
```

It's a local safety net, not the real gate — CI / branch protection is. Genuine emergency
bypass: `git push --no-verify`.

### Local persistent development

Use `tools/dev.ps1` for the complete host development stack: hook setup, healthy Cosmos/Azurite
reuse, secrets, frontend build/watch and the server. See the README's quick start and local setup
sections for commands and connection details. The startup helper deliberately probes the host
endpoints and reuses healthy emulators owned by other Compose projects; never replace that with an
unconditional `docker compose up`, which reintroduces port collisions. Emulator-backed integration
tests skip when their emulator is unavailable, except where `CORRO_REQUIRE_EMULATORS=1` makes that
a failure: CI starts both with `tools/start-emulators.ps1` and sets it.

## Non-negotiable rules

**English-only repository (mandatory).** English is the sole working language for every
canonical repository artifact: paths and filenames, identifiers, source code, comments,
documentation, test names, scripts, console/log/error messages, configuration and schema text,
agent instructions, and commit/PR text. Non-English text is allowed only when it is localized
content: locale resources, translated documentation/help, localized package fields, or fixtures
and assertions that explicitly test localization. Keep the surrounding test descriptions and
comments in English. Never add non-English fallback or source text outside those boundaries.

**Testing discipline (mandatory).** Every change ships with the highest possible
test coverage; every bug fix gets a regression test. Prefer extracting pure,
unit-testable functions over leaving logic in timers/DOM/Hub methods. If
something genuinely can't be covered, say so explicitly.

**Accessibility.**

- Dialogs are ALWAYS native `<dialog>` (never `<div role="dialog">`). Keep the native
  root's implicit role — `role="application"` is invalid there. A keyboard-intensive
  dialog may put it on a named INNER surface; reading dialogs contain none. Restore focus
  to the opener on close.
- Never use the `disabled` attribute. Keep controls focusable, use
  `aria-disabled="true"` + `aria-describedby` explaining why, and surface the
  reason instead of acting.
- **Server owns the spoken voice.** Game events are announced from server
  rules/handlers via `context.Announce(key, vars)` with `["actorId"]`. Add BOTH
  a base key (3rd person) and a `<key>_self` (1st person) in `en.json` AND
  `es.json`. Client command handlers only drive visuals (`context.emit`) and may
  announce local UI — never duplicate the server voice.
- **The DOM order IS the visual order. No exceptions.** A flick on a phone, a screen reader and Tab
  walk the DOM; eyes walk the screen; both must meet the same things in the same sequence. Whatever
  is added to the page goes in the DOM where it is seen: a menu right after what opened it
  (`placeMenu()` in `popupMenu.ts`, the only way to put one in the page), a message beside what it
  is about, never "at the end, positioned later". Never reorder with CSS (`order`, `*-reverse`,
  `direction`, a positive `tabindex`): `visualOrder.test.ts` refuses it. Along a board's path the
  path is the visual order. Assert the neighbours of anything new in the DOM, not only its looks.
- **The menu of a thing IS its actions rotor. No exceptions.** Whatever the menu of a card, a square
  or a row offers is in its actions rotor (`aria-actions`), and the other way round, in the same
  order; only "Close menu" is left out, since a rotor has nothing to close. Build both from one list
  (`RovingToolbarList`, `BoardActionMenus`), never add an entry to one of them by hand, and compare
  the two in a test. An entry that a key does as well says that key (`shortcut`), and the key works
  with the menu open; on a touch screen no key is shown.
- Keep the landmark tree flat (no nested regions). Every page has one top-level `main`,
  all visible content belongs to a landmark, heading levels do not skip, and dialog title
  bars use a plain `div` rather than a nested `header`. Popup menus are hosted inside the
  active `dialog`/`main`/region, never as visible orphan content under `body`.
- A scrollable region needs keyboard access: if no focusable descendant can scroll it,
  give the region `tabindex="0"` and accessible context (see help `documentMode`). Do not
  invent scroll bindings: native Arrow/Page Up/Page Down/Home/End/Space stay with the
  focused modal region while game shortcuts are suppressed.
- **Contrast without destroying the design:** use semantic light/dark theme tokens for UI
  chrome. Preserve package/player/suit colours and derive readable black/white ink with
  `contrastingTextColor()`; never hardcode white over arbitrary dynamic colours. Do not use
  opacity alone to dim meaningful text/controls — add explicit readable foreground and
  shape/border/background cues. Visually review both themes as well as passing Axe.
- Background-tab safe: don't drive accessibility-critical work off
  `requestAnimationFrame`.
- Visual-only layers for sighted players (`boardToast`, `cardReveal`,
  `cardFlight`) are `aria-hidden`, never touch the live region, never steal
  focus, never gate the turn.
- **Every composed line must read as ONE flowing sentence.** A screen reader
  hears a label/row/announcement as a single line: connect its facts with words
  and punctuation ("Current bid: 120 credits, by Berto.", "Deck: 58. Discards: 1."), never with
  visual separators (`·`, `|`, bare juxtaposition) — those don't speak. Join
  lists with a spoken connector (`joinList` in `tradeDialog.ts` wraps
  `Intl.ListFormat`); word money as cash where it could be misheard as a price.

**Automatic Axe gate (mandatory for every browser UI state).**

- Every E2E spec imports `test`/`expect` from `e2e/helpers/test.ts`, never directly from
  `@playwright/test`; create contexts through `newPlayerPage()` so Axe loads before the app.
- The mutation monitor retains violations from settled transient states, but it can inspect
  only states a scenario REACHES. Add E2E transitions for every new/changed view, theme,
  validation error, dialog/menu, loading/success/failure and disabled/unplayable state.
  `lobby-accessibility.spec.ts` is the lobby matrix.
- **A hover-only affordance is unreachable on a phone, and no Axe rule says so.** Anything
  revealed by `:hover` needs a `@media (hover: none)` layout that stands on its own, reached
  by a `newPlayerPage(browser, locale, { touch: true, viewport })` context — a narrow viewport
  is NOT that state, since Chromium keeps matching `hover: hover` and the affordance stays
  "visible" to the test. Assert the geometry by hand (on screen, ≥24px per WCAG 2.5.8, inside
  its own row): `target-size` ships DISABLED in axe-core, and no rule at all catches a control
  positioned off-screen or on top of its neighbour. `journey-touch.spec.ts` is the pattern.
- For a state dismissed faster than the quiet period, assert it, call
  `flushAxeAudit(page)`, then close it. Final-state-only scans are forbidden. The same
  applies before closing a PAGE or context mid-scenario: a page that disappears unflushed
  may never have been audited at all, and a busy board on a loaded runner never is.
- Never suppress Axe rules, exclude selectors, filter impacts or clear genuine violations.
  Fix the product. Preserve visual quality; WCAG is the floor, not the design goal.
- The recurring rule families are `color-contrast`, `aria-allowed-role`, `heading-order`,
  `landmark-one-main`, `landmark-banner-is-top-level`, `region`, and
  `scrollable-region-focusable`; treat each recurrence as a product bug.
- Test global shortcuts from the real view and focused control where users invoke them.
  Run `cd e2e && npm test` for every UI/accessibility change; CI runs it on every PR.

**Real NVDA gate (mandatory for every gameplay feature).** Add or extend a Guidepup test for each new or changed gameplay feature and verify that the relevant NVDA tests pass on the proposed change before calling it complete or ready to merge. Use the real game flow when a gallery story cannot exercise the behavior. Axe, DOM assertions and a green nightly run on a different revision do not satisfy this gate. If no suitable Windows desktop session is available, mark NVDA verification as blocked and the feature as not ready. Follow the [screen-reader suite procedure](screen-reader/README.md).

**i18n.** Translate every user-facing string in BOTH `en.json` and `es.json`
(base + `_self` where applicable). The translation parity/usage tests enforce
this.

**No dead code.** When a change orphans code (functions, handlers, keys, CSS),
delete it in the same change. Grep for now-unused symbols before finishing.

**Package boundary.** The engine owns generic mechanics and neutral fallbacks; packages own all
themed identity and assets. Never branch shared client/server code on a shipped package, card or
token id/title. Optional card art lives in `assets/cards/<id>.svg` (64×64 path geometry), token art in
`assets/tokens/<id>.svg`; package art overrides the neutral fallback. For package-facing changes, inspect
the loader/format first, update every relevant family/model/schema/SDK/doc surface, grep for leaked
content ids, and add a boundary regression.

**Hidden packages ship too (mandatory).** Some packages under `server/Packages/` are not in this
repository: they live in the private `kastwey/corro-hidden-packages` and reach a working tree as
links (`git check-ignore server/Packages/<id>` tells you which; `tools/dev.ps1` and the remote
session-start hook create them from a clone next to this one, or the path in
`CORRO_HIDDEN_PACKAGES`). They are not drafts: they are published as hidden packages on the
maintainer's server, so they must work as well as the committed ones. Every rule, house rule, key
or engine improvement that lands in a shipped package MUST land in every hidden package of the
same family too: manifest, both locales and both help files. Then prove it, don't assume it —
`dotnet test` runs `KeyIntegrityTests` over every package present on disk, and
`dotnet tools/Corro.PackageCli/bin/Debug/net10.0/corro-package.dll validate server/Packages/<id>`
checks one.

**Branch to branch.** A hidden-package change is committed and pushed FROM the private clone, on a
branch **named exactly like the engine branch** it belongs to. CI tests a pull request with the
private branch of the same name when one exists, and with the private `main` otherwise, so an
engine change and the package change it needs are proven together before either merges. Only the
ENGINE side triggers anything: a push to a private branch runs nothing, and the engine's CI looks
the branch up when IT runs — so push the private branch first, and if the engine branch was already
pushed, push it again or close and reopen its PR to get a run that sees the package change. A
change that does not need a package change needs no private branch at all: the PR is tested with
the private `main`. Merge the package branch right after the engine one, never later: production
ships the private `main`, and an engine merged without its package half is exactly the drift this
setup exists to prevent. Say in your summary which hidden packages you touched and which private
branch carries them, since the engine diff cannot show them.

**A session without them must say so.** "Present on disk" is the whole strength of those gates
and their whole weakness: without the private clone the hidden packages are absent and every
check above passes without having looked at a single one. That is not compliance with this rule,
it is the rule going unenforced — so when they are missing (a remote session without
`HIDDEN_PACKAGES_TOKEN`, a clone without access), say plainly that the hidden-package half of the
change could not be made or verified, rather than reporting green. Production is guarded
independently: `deploy-production` validates every package between restoring the hidden packages
and publishing, and refuses to ship a board the current engine rejects
(`tools/tests/deployment-gate.tests.ps1` pins that order; [docs/deployment.md](docs/deployment.md)
has the whole round trip).

**Style.** No inline styles in HTML. No `console.log` in production (use
`console.debug`). Handlers emit events, not direct DOM manipulation.

## Where things live

- Frontend modules: `frontend/src/` (one responsibility each). Client response
  handlers: `frontend/src/commands/`. Lobby: `frontend/src/lobby/`.
- Keyboard shortcuts: `server/Config/keymap.json` (+ `keys.ts`); document new ones in
  the F1 help (`helpDialog.ts`) with a `help_cmd_*` key in both locales. Never add ad-hoc
  board globals: shared bindings belong to the engine keymap, package group letters are
  collision-checked through `EngineKeymap.ReservedLetters`, and family-only bindings stay
  beside `activeShortcuts()`/`helpShortcuts()`. Page-only lobby chords stay in the lobby
  module and must never leak into `app.ts`/`keys.ts`; search all three scopes and add a
  collision/routing regression before introducing any key.
- CSS is modular under `frontend/css/` (plus `frontend/styles.css` for the
  board). No CSS preprocessor.
- Translations: `frontend/i18n/locales/{en,es}.json`.
- Package art: `assets/tokens/<id>.svg` (24×24) and `assets/cards/<id>.svg` (64×64) are the
  canonical files, but the shipped ones are **generated** from scenes with `tools/package-art/`
  (hidden packages keep their scenes in the private repository's `art/`). Tune the scene and
  regenerate; never hand-edit a generated SVG. The engine keeps only the SVG art subset in
  `CORRO_FORMAT.md` and rejects the rest by name, so `npm test` there checks every public scene.
- Backend: `server/` — `Hubs/` (SignalR), `Services/Commands/` (CQRS-like
  handlers), `Services/Rules/` (`CorroRulebook` partials + `Rules/Cards/`), and
  `Packages/` (shipped package sources; cards target square INDICES so decks are
  portable across boards).
- Accounts (optional external sign-in): `server/Services/Accounts/` + `server/Controllers/AuthController.cs`
  + client `account.ts` / `accountSettings.ts`. Read [docs/accounts.md](docs/accounts.md) before
  touching them. Three rules outrank convenience there: an account is matched ONLY on
  (issuer, subject), never on the email address; because the session cookie is `SameSite=Lax`, an
  endpoint that changes account state must never be a GET; and the LAST remaining sign-in method can
  never be removed, or the account becomes unreachable forever. Signing in is never a precondition
  for creating, joining or playing a game.
- Tests: `frontend/test/` (node:test/jsdom) and `server.tests/` (xUnit).
- Component gallery: `frontend/src/gallery.html` + `frontend/src/gallery/` mounts ONE reusable
  widget from plain data (`?story=<id>`; the catalogue is `gallery/catalogue.ts`). Every reusable
  widget gets a story there and its keyboard states in `e2e/tests/gallery.spec.ts` (Axe on each).
  For a widget outside gameplay, add an NVDA scenario when its spoken behavior matters. The
  gallery is built with the client but dropped from the publish artifact (`CorroServer.csproj`);
  see [screen-reader/README.md](screen-reader/README.md).
- Game families (genres): registered in `server/.../Families/GameFamilies.cs` +
  client `gameFamilies.ts`/`familyTraits.ts`. Read `docs/game-families.md` and the
  relevant section of `CORRO_FORMAT.md` first: a family is a distinct *interaction
  form*; most new games EXTEND an existing family's effect catalog + house rules instead
  (a match-and-discard variant → `shedding`, a distance-card variant → `journey`). Card families
  share `handPanel.ts`, `cardBoardShell.ts` and `makeCardFamily` — reuse, don't
  re-duplicate.

## Git

- Don't amend commits already pushed to a remote branch with an open PR; add a
  new commit instead. Only amend if it hasn't been pushed.
- Commit only when explicitly asked.
