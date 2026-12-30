# Screen-reader suite (NVDA and VoiceOver through Guidepup)

This suite listens to a **real screen reader**. [Guidepup](https://github.com/guidepup/guidepup)
starts a portable NVDA, sends it keys and returns every phrase it speaks, through the same remote
protocol the NVDA Remote add-on uses; `@guidepup/playwright` wraps that as a Playwright fixture
(`nvdaTest`). Tests can open the [component gallery](../frontend/src/gallery/) one widget at a time
or drive the game itself. They assert the facts a player relies on being *spoken*: a menu is called a menu, a submenu
says so, a refused action is "unavailable" and its reason is read, a tab is "selected", a search
count is announced once the typing stops, a reading dialog is walked in browse mode.

None of that can be checked on the DOM. The e2e suite proves the markup is right and Axe-clean;
this one proves that Chromium's accessibility tree and NVDA's reading of it still turn that
markup into the right words. When an NVDA or browser update stops saying "sub menu", this is the
only layer that notices before a player does.

The [gameplay verification requirement](../AGENTS.md#non-negotiable-rules) applies to each new or changed gameplay feature. Use the gallery for isolated widgets and a real match when speech depends on the command pipeline, different players' state, or turn order.

## Where it runs

Only on a **Windows desktop session**: NVDA is a Windows screen reader and reads whatever window
has focus, so the browser is headed, there is one worker, and the files run serially
(`withGuidepup` in `playwright.config.ts` enforces all three). GitHub's `windows-latest` runners
are such a session: [`.github/workflows/screen-reader.yml`](../.github/workflows/screen-reader.yml)
runs the suite on relevant pull requests, nightly and on demand. The gameplay verification requirement applies even if the GitHub check is not required by branch protection. Verify the proposed revision on a clean Windows desktop or runner. The report attaches the spoken-phrase logs so a failed run can be investigated rather than repeatedly retried.

`affected.mjs` derives gallery dependencies from its import graph and linked stylesheets. For real matches it also watches the client, server and test packages: server rules can change what a player hears without changing a gallery widget. A change to the suite or its workflow also runs it, and an error in the decision means "run".

Locally, on a Windows machine with no other screen reader running:

```powershell
cd screen-reader
npm install
npx playwright install chromium
npm run setup        # once per machine: guidepup setup --ci, then the portable NVDA it drives
npm test             # starts the server in E2E mode on port 5699, runs every spec
npm test -- tests/autocomplete.spec.ts  # run only the autocomplete scenario
npm run report       # the HTML report, with the NVDA phrase logs attached
```

The server is the real one in its E2E environment (`dotnet run`, the same launch as `e2e/`), so
the .NET 10 SDK and Node 20+ are needed. `SR_PORT` moves the port; `SR_PREBUILT=1` skips the
server's own build when one already happened.

## Writing a scenario

- Group related scenarios in one spec per feature. Use the gallery for an isolated component or a
  real match when it is needed to exercise the behavior; do not duplicate the same assertion in both.
- Import `test` and `expect` from [the shared NVDA fixture](helpers/nvdaTest.ts). It starts real NVDA
  through Guidepup with `capture: true` and attaches the final speech log before stopping it.
  Guidepup's default keeps only the first phrase after a key, which can miss a delayed result count
  or dialog focus announcement. The log of `press` closes after a second of
  silence, so a line that comes later, or with no key at all, is not in it.
- For a line that comes by itself use `heardDuring(nvda, action)` (`helpers/speech.ts`): it returns
  everything NVDA says while the action runs and until a second of silence after it. End the action
  on something the page shows once the line is out, never on a fixed wait.
- Use `openStory()` from [the gallery helper](helpers/galleryStory.ts) to open the story, bring the
  browser window to the front, and hand control to NVDA. In any scenario, press keys **through
  `nvda.press`** so the screen reader owns the keyboard, exactly as a player's does.
- Read what was said with `heard(nvda)` (`helpers/speech.ts`): the whole phrase log since the last
  `nvda.clearSpokenPhraseLog()`, lower-cased and whitespace-normalised. Assert **facts**, with the
  loose patterns in `NVDA` (`NVDA.submenu`, `NVDA.unavailable`, `NVDA.selected`, `NVDA.position`…)
  and `toContain` for the component's own words. Never assert a whole sentence: the wording is
  NVDA's and changes between versions; the fact is ours. NVDA does not name the role of a plain
  menu entry ("Rename, 1 of 4"): the position count is what says it sits in a menu.
- Keep NVDA on its defaults and the page in English. The role words asserted are NVDA's English
  ones; the component's content comes from the gallery, which `?lang=es` can switch when a
  Spanish scenario is wanted.

## VoiceOver on a Mac

`voiceover/` holds the scenarios where VoiceOver behaves unlike NVDA, above all what it drops when the
focus moves. The `voiceover` job runs them on a macOS runner over WebKit, the engine of Safari; on a
Mac, `npm run setup:voiceover` once and then `npm run test:voiceover`.

- It is **not an iPhone**. Gestures, the rotor and the timing of iOS still need a person with one, and
  a phone's page is only imitated, with a coarse pointer.
- Import from [the VoiceOver fixture](helpers/voiceOverTest.ts). `press` puts the browser in front
  first: every VoiceOver command leaves VoiceOver as the active application, and it would get the key.
- `listen(action)` gives each phrase with the moment it began. It samples the last phrase, not the
  sound: a phrase followed at once by another was cut short, or was too quick to be sampled at all.
- `arriveAt` and `walkOn` read the page item by item, as a flick does.

## Keeping it honest

- Guidepup pins the NVDA it drives to its own version: bumping `@guidepup/guidepup` means a new
  NVDA, and the first nightly after it is the place to read the logs.
- A phrase that stops being spoken is a regression somewhere in the widget, Chromium or NVDA;
  find which before loosening a pattern. Loosening is the last resort, and only to NVDA's new
  wording for the *same* fact.
- Keep gallery stories small and exercise the real game directly when removing the match would
  also remove the behavior under test. Drive the relevant input through NVDA and keep the speech
  capture limitation in mind for outcomes that arrive after another player's action.
