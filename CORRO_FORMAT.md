# The `.corro` package format (v1)

> Specification of the content package the engine loads. A `.corro` file is a **zip**
> with the structure below. During development you can work with the uncompressed folder
> (see `server/Packages/galactic-empire/`, the reference board shipped with the server).

This is the advanced reference. First-time authors should use the
[beginner guide](docs/package-authoring.md) ([Spanish](docs/package-authoring.es.md)), which starts
from a valid generated package and explains the workflow without assuming programming knowledge.

```
myboard.corro (zip)
├── manifest.json     # identity, currency, terminology, groups, decks, rules, tokens
├── board.json        # the squares (array), referencing groups and decks by id
├── cards.json        # each deck's cards (generic effects + text keys)
├── i18n/
│   ├── es.json       # every translatable text, resolved by key
│   └── en.json
├── assets/           # package-owned visual and audio media
│   ├── cards/        # optional card illustrations: <card-id>.svg OR <card-id>.png
│   ├── tokens/
│   │   └── <id>.svg  # one SVG per player token (required)
│   └── sounds/       # game earcons (engine ships only platform cues)
│       ├── pack.json
│       └── *.ogg
├── CREDITS.md        # art and sound attributions/licences
└── help.<lang>.md    # optional: the board's own rules/how-to-play (F1 / Help button)
```

Use the [Corro Package SDK](tools/Corro.PackageCli/README.md) while authoring: `validate` runs
the engine's real structural, family and content checks; `inspect` summarizes a folder or archive
without exposing an unlock code; `pack` creates and round-trips a reproducible `.corro` file; and
`new` creates a valid neutral starter for any supported family. Generated projects carry local JSON
schemas for completion, but the engine-backed `validate` command remains authoritative.

**i18n convention**: everything translatable is a **key** resolved against the package's
own `i18n/{lang}.json` (`nameKey`, `colorName`, `textKey`, `terminology.*`,
`building.*Key`, `currency.nameKey`…). The **only exception** is `name` (the board's
display name), which is **inline** because the lobby shows it in the board selector
**before** the package i18n is merged. Untranslatable symbols and codes
(`currency.symbol`/`code`, `group.color`) are also inline.

## Package limits

A package is uploaded content, so every size and count it declares is bounded. The engine checks
these when it loads a package (`corro-package validate` runs the same loader) and rejects the
package by naming the offending file or field; the SDK's JSON schemas state the same numbers. The
limits sit well above every shipped package and are format rules, not server settings.

| What | Limit |
| --- | --- |
| Archive (`.corro`) | 10 MiB compressed, 2 048 entries, 25 MiB per entry, 50 MiB expanded |
| `manifest.json`, `board.json`, `cards.json`, `questions.<lang>.json`, `words.<lang>.json`, `categories.<lang>.json` | 1 MiB each |
| `i18n/<lang>.json` | 256 KiB and 5 000 translation entries each |
| `help.<lang>.md` | 256 KiB each |
| Any of the JSON files above | nesting ≤ 32 levels; ≤ 2 000 items per array and properties per object; ≤ 16 KiB per string or property name; every number within ±10 000 000 |
| `assets/sounds/pack.json` | 1 MiB (a larger one is ignored: the package plays the engine's sounds only); each sound it declares must be a plain file name inside `assets/sounds/` |
| SVG source file (`assets/tokens/*.svg`, `assets/cards/*.svg`) | 256 KiB; ≤ 48 KiB per attribute value (see [SVG art subset](#svg-art-subset-tokens-and-cards) for the limits on the rebuilt drawing) |
| `locales` | ≤ 16 tags, each ≤ 35 characters and matching `^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$` (`en`, `es`, `pt-BR`) — a tag names the package's per-locale files, so nothing else is accepted |
| `players.max` | ≤ 16 (the engine's table limit) |
| `tokens`, `groups`, `houseRules`, `botNames` | ≤ 64 entries each |
| `decks`, `ruleGroups`, options of one `choice` house rule | ≤ 16 entries each |
| `terminology` | ≤ 32 entries |
| `building.levels` | ≤ 10 |
| Cards (`cards.json`) | ≤ 500 card definitions; `count` ≤ 200 copies per card; ≤ 1 000 cards in the built deck (the sum of every `count`) |
| Hand sizes (`handSize`, `handSizeBase`, `maxDiscard`, `lastCardPenalty`, `defusesPerPlayer`, `seeFutureCount`, `attackDraws`) | ≤ 100 |
| `draftRules.rounds`, `sheddingRules.rounds` | ≤ 1 000 |
| Property board | 40 squares |
| Track board | `trackLength` ≤ 400 (and as many `effects`) |
| Race board | `circuitLength` ≤ 240, `corridorLength` ≤ 40, `piecesPerPlayer` ≤ 8, ≤ 16 `seats` |
| Trivia board | `spokeLength` ≤ 20, ≤ 120 `ring` slots |
| `group.color`, race `seat.color` | `#rgb`, `#rrggbb`, or one of the engine's named group colours (a bare lower-case word such as `brown`) |
| Card `color` (shedding, assembly) | an id of letters, digits, `-` or `_`, ≤ 32 characters |
| Card `artColor` | `#RRGGBB` |

A file name inside a package is never taken from package content as a path: a locale, a card or
token id and a sound file name must each be a plain name that resolves inside the package folder.

## In-game guide

Every declared locale should ship a `help.<lang>.md`. The safe client renderer supports
headings, paragraphs, lists, emphasis, code, HTTP(S) links and same-document fragment links.
It assigns deterministic ids to headings and automatically inserts a linked table of contents
from the guide's `##` sections, so package authors must not maintain a duplicate contents list.

The guide should explain the four help layers when they apply: **F1** for the package guide,
**Ctrl+F1** for the live shortcut list, **Ctrl+Shift+F1** for the effective rules and
**Shift+F1** for focused-card help. (**Alt+F1**, which explains each key as it is pressed, is on that
list in every game.) It must also include a localized `## Playing with a screen
reader` section (or equivalent) describing the package family's real focus surface, navigation,
status queries, the **Ctrl+F6** panel cycle and direct chat access.

## Game families

The format is designed to carry **more than one kind of game**. Every package
declares which family it targets with the **required** `gameType` manifest field; each
family brings its own rulebook, board topology and family-specific manifest sections,
while the rest of the package (identity, locales, i18n convention, tokens, sounds, help)
is common to all families.

- `"gameType": "property"` — roll-and-move property trading. `terminology`, `groups`,
  `decks`, `building`, `rules`, `board.json` square types and `cards.json` effects are
  all `property`-family sections, specified in the sections below.
- `"gameType": "race"` — cross-and-circle race games: several pieces per player, a shared
  circuit with captures and barriers, private final corridors. Its `board.json` is a
  circuit definition and its rules live in the manifest's `raceRules` — see
  [The race family](#the-race-family) at the end of this document.
- `"gameType": "track"` — ladder-and-slide track games: one piece per player on a
  single 1..N path with declarative square effects (teleports). Its `board.json` is a
  track definition and its rules live in the manifest's `trackRules` — see
  [The track family](#the-track-family) at the end of this document.
- `"gameType": "journey"` — distance-card racing: draw-then-play turns, distance
  cards toward a kilometre goal, attacks/remedies/immunities, the coup fourré, optional
  shared-seat teams. **No `board.json`** — `cards.json` is the deck and the rules live in
  the manifest's `journeyRules` — see [The journey family](#the-journey-family).
- `"gameType": "assembly"` — rack building: collect one functional piece per
  colour while rivals damage them; remedies shield and lock. **No `board.json`** —
  `cards.json` is the deck and the rules live in the manifest's `assemblyRules` — see
  [The assembly family](#the-assembly-family).
- `"gameType": "draft"` — simultaneous pick-and-pass drafting: every trick
  ALL players secretly pick one card, the picks reveal together and the hands rotate left;
  rounds are scored from each player's public table. **No `board.json`** — `cards.json` is
  the deck and the rules live in the manifest's `draftRules` — see
  [The draft family](#the-draft-family).
- `"gameType": "shedding"` — match-and-discard card shedding: play one card matching the top of
  the discards by colour, number or action type — or draw one and maybe play it; first
  empty hand wins the round and collects the rivals' points. **No `board.json`** —
  `cards.json` is the deck and the rules live in the manifest's `sheddingRules` — see
  [The shedding family](#the-shedding-family).
- `"gameType": "exploding"` — elimination press-your-luck against a shared,
  ordered draw pile with bombs planted in it; play action cards, then draw to end your turn,
  and defuse the bomb or be knocked out. Last player standing wins. `cards.json` is the deck
  and the rules live in the manifest's `explodingRules` — see
  [The exploding family](#the-exploding-family).
- `"gameType": "trivia"` — category trivia on a hub-and-spoke **wheel**: roll
  and move, answer a question of the square's category, earn a wedge at each of the six
  category headquarters, then return to the centre for a final question to win. Answers are
  ruled by a human judge (rotating, or a fixed judge the host picks at game start) or
  auto-adjudicated (multiple choice / written). Its `board.json` is a wheel definition, the
  question deck ships as per-locale `questions.<lang>.json`, and the rules live in the
  manifest's `triviaRules` — see [The trivia family](#the-trivia-family). This family has
  **no bots**.
- `"gameType": "forbidden"` — spoken clue play: a rotating clue-giver describes a private
  target without saying its forbidden words, a second player guesses aloud and a third monitors
  violations — in two teams, or everyone for themselves when the table is odd or small. **No
  `board.json` or `cards.json`** — real content ships in
  `words.<lang>.json`; the host explicitly selects one shared word language in the lobby, and rules live in
  `forbiddenRules` — see [The forbidden-word family](#the-forbidden-word-family). This family has
  **no bots**; voice chat is optional because players may share a physical room.
- `"gameType": "categories"` — simultaneous written play: one letter, a list of categories and
  an authoritative clock, with a rotating judge who does not write ruling on the answers
  afterwards. No board, no hand and no turn order; a package supplies `categories.<lang>.json`
  and `categoriesRules` — see [The categories family](#the-categories-family). This family has
  **no bots**, and answers are hidden information until the review opens.
- `"gameType": "chess"` — standard chess: two players, an 8×8 board, full information and no
  luck. The board, the pieces and the laws are fixed, so there is **no `board.json` and no
  `cards.json`**; a package supplies its identity, sounds and guide, plus who plays White
  in `chessRules` — see [The chess family](#the-chess-family). Its bots play at the ELO strength
  the host chooses.

A package declaring a family the engine version doesn't implement is **rejected at
upload with a clear message** listing the supported families — it is never loaded into
the wrong rules.

---

## manifest.json

```jsonc
{
  "format": "corro/v1",
  "gameType": "property",           // REQUIRED: the game family (see "Game families")
  "engineVersion": "^1.0",          // engine compatibility (semver)
  "id": "galactic-empire",
  "name": { "en": "Galactic Empire", "es": "Imperio Galáctico" },  // INLINE (lobby selector)
  "author": "Corro",
  "version": "0.1.0",
  "locales": ["en", "es"],

  "currency": { "symbol": "₡", "code": "CR", "nameKey": "currency.name" }, // symbol/code inline; name by key
  "centerBrand": "CORRO",          // the diagonal "logo" text at the board centre

  // The board's own names for special squares -> i18n keys.
  "terminology": {
    "start":       "terminology.start",
    "holding":        "terminology.holding",
    "freeparking": "terminology.freeparking",
    "sendtoholding":    "terminology.sendtoholding"
  },

  // Groups: color (inline, visual aid) + colorName (i18n key) + optional board shortcut key.
  "groups": [
    { "id": "g1", "color": "#8a5a2b", "colorName": "groups.g1", "key": "b" },
    { "id": "transit", "color": "#cfd2d6", "colorName": "groups.transit", "icon": "transit" },
    { "id": "utility", "color": "#b9a04a", "colorName": "groups.utility", "icon": "utility" }
  ],

  // Decks: name by i18n key. An unnamed card square inherits its deck's name.
  "decks": [
    { "id": "fortune",     "nameKey": "decks.fortune",     "icon": "question" },
    { "id": "blackmarket", "nameKey": "decks.blackmarket", "icon": "chest" }
  ],

  // Supported player counts (max is also capped by the number of tokens).
  "players": { "min": 2, "max": 4 },

  // Buildings: how many small ones make the big one + level names (by i18n key).
  "building": {
    "levels": 5,
    "smallKey": "building.small",
    "smallPluralKey": "building.smallPlural",
    "bigKey": "building.big"
  },

  // Rule configuration (parameters + per-square-type RENT STRATEGIES).
  "rules": {
    "startingMoney": 1500,
    "passStartBonus": 200,
    "rentStrategies": {
      "property": "buildingTable",   // rent = rent[buildingCount]; x2 for a complete unbuilt group
      "transit":  "ownedCountScale", // rent scales with how many of the group you own
      "utility":  "diceMultiplier"   // rent = dice × multiplier (by how many you own)
    },
    "transitRent": [25, 50, 100, 200],
    "utilityMultiplier": { "single": 4, "all": 10 },
    "holding": { "releaseCost": 50, "maxTurns": 3, "walk": false },
    // holding.walk: how the token reaches holding (third double / "sendtoholding" square / card).
    //   false (default) = teleport: the token appears in holding and the announcement is
    //     immediate ("you go straight to holding", no sliding across the board).
    //   true = walking: the token animates the trip and the announcement paces to the hop.
    "mortgageInterestRate": 10,
    "buildingShortage": true,        // the bank stocks a limited number of buildings
    "evenBuildRule": true,           // must build evenly across a colour group
    "auctionOnDecline": true,        // declining a purchase puts the square under the hammer
    "freeParkingJackpot": false      // taxes/fines feed the free-parking pot
  },

  // Optional: rules the HOST can tweak in the lobby before starting. Each declared rule renders
  // as a checkbox, a number field or (type "choice") a radio group; "default" pre-fills it.
  // Grouping is cosmetic. Every nameKey — the rule's and each option's — must resolve, and a
  // choice may only offer values the engine's code accepts. Validation enforces both.
  "ruleGroups": [ { "id": "building", "nameKey": "rules.group.building" } ],
  "houseRules": [
    { "id": "startingMoney",  "nameKey": "rules.startingMoney",  "default": 1500, "type": "number" },
    // A rule may belong to ONE branch of a choice rule. The lobby then offers it only while that
    // branch is selected — a number that decides nothing is one more control to walk past, and
    // the host who chose the other branch never needs it. The value is hidden, never emptied or
    // disabled, so switching back offers the figure they typed. Validation rejects a condition
    // naming a rule this package does not declare, or an option that rule does not offer.
    { "id": "sheddingRounds", "nameKey": "rules.sheddingRounds", "default": 15, "type": "number",
      "showWhen": { "rule": "sheddingEndMode", "is": "rounds" } }
  ],

  // Player tokens (REQUIRED — the engine has no built-in set; only a chess package has none).
  // See assets/tokens/ below.
  "tokens": [
    { "id": "ufo",    "nameKey": "tokens.ufo" },
    { "id": "rocket", "nameKey": "tokens.rocket" }
  ]
}
```

### Stable package-owned identifiers

Use English for machine identifiers and asset basenames, regardless of the package's display
languages. Treat the manifest id and every token, card, seat, colour and question id as stable once
players may have saved games. `corro/v1` resolves only exact current identifiers; renaming one can
make an existing saved game impossible to restore.

**House-rule catalog** (the ids the engine understands; anything else is rejected):
`startingMoney`, `passStartBonus`, `doubleOnExactStart`, `bonusDie`, `finesToCenterPot`,
`limitedBuildings`, `buildEvenly`, `noBuildBeforeFirstLap`, `holdingReleaseCost`, `maxHoldingTurns`,
`collectRentWhileHeld`, `auctionOnDecline`, `auctionTimeoutSeconds`,
`mortgageInterestRate`.

And the package's `i18n/{lang}.json` defines those keys, e.g. `es.json`:

```jsonc
{
  "currency": { "name": "créditos" },
  "terminology": { "start": "Plataforma de Lanzamiento", "holding": "Agujero Negro",
           "freeparking": "Cinturón de Asteroides", "sendtoholding": "Rayo Tractor" },
  "building": { "small": "colonia", "smallPlural": "colonias", "big": "metrópolis" },
  "groups": { "g1": "Sistema Cuñao", "transit": "Saltos Hiperespaciales", "utility": "Suministros" },
  "decks": { "fortune": "Anomalía Cuántica", "blackmarket": "Mercado Negro" },
  "squares": { "1": "Planeta Cuñao", "3": "Luna Resacosa" },
  "tokens": { "ufo": "Platillo volante", "rocket": "Cohete" },
  "cards": { "f1": "Vientos solares favorables: avanza a la Plataforma de Lanzamiento y cobra." }
}
```

Partial translations are allowed: a key present in some locales falls back to any locale
that has it at runtime. A key referenced anywhere but defined in **no** locale fails
validation.

### Naming a thing inside a sentence (`<key>_indefinite`)

An engine sentence cannot carry the article itself: in a gendered language "un" fits *7 rojo*
and betrays *Reversa roja*, and a deck the engine has never seen decides which one it ships. So
the sentence asks the package for the name **as it sounds after the verb** —
`$t(<nameKey>, {"context": "indefinite"})` — and the package defines that form next to the
plain name:

```jsonc
"cards": {
  "red_7": "7 rojo",              "red_7_indefinite": "un 7 rojo",
  "blue_reverse": "Reversa azul", "blue_reverse_indefinite": "una Reversa azul"
}
```

The form is OPTIONAL and falls back to the plain name, so a deck that omits it is announced
exactly as before — which is what the English locales do today, where the engine sentences ask
for no article.

## Hidden packages (self-hosting)

Two OPTIONAL manifest fields let a self-hosted server keep some boards private. Both live entirely in
the package — the engine only reads and relays them; it never knows what a board *is* or what a notice
*says*.

```jsonc
{
  // ...alongside the other identity fields...
  "unlockCode": "example-code",   // OPTIONAL: hide this board behind a code
  "warning": "notice.blindsOnly"    // OPTIONAL: an i18n key shown when a host creates a game with it
}
```

- **`unlockCode`** — when present, the board is **hidden**: it isn't listed or stageable for a *new*
  game until a player enters the matching code (**Ctrl+Shift+Alt+C** in the lobby). One code reveals
  every hidden board that shares it; a player's codes are remembered in their browser and replayed, so
  each is typed only once. **Joining or resuming** a game that already uses the board needs no code —
  only *creating* one does. This is a soft gate, not access control: anyone you give the code to (or who
  joins a game already using the board) gets it. The code lives only in `manifest.json`, which is never
  served to clients, so it never leaves the server.

  Run your own Corro server and have boards you only want to play with friends or family you choose?
  Hide them, so not everyone who reaches the server can see them. (Built a game to poke fun at your
  mother-in-law? Her wandering onto your server and finding it is probably not the plan.)

- **`warning`** — an i18n key (in *this package's own* translations) shown to the host as a notice they
  must confirm each time they create a game with the board. The engine carries the key verbatim and
  renders whatever the package says; it does not interpret the text. Define it like any other key, e.g.
  `"notice": { "blindsOnly": "This board is for playing with blind people…" }`.

## board.json

Array of squares in walking order (0..N-1). Each declares its `type`; properties
reference a `group`, card squares a `deck`. Names are **keys** (`nameKey`), like every
other text.

```jsonc
[
  { "id": 0,  "type": "start" },
  { "id": 1,  "type": "property", "group": "g1", "nameKey": "squares.1",
              "price": 60, "buildCost": 50, "rent": [2, 10, 30, 90, 160, 250] },
  { "id": 2,  "type": "deck", "deck": "blackmarket" },
  { "id": 4,  "type": "tax", "nameKey": "squares.4", "amount": 200 },
  { "id": 5,  "type": "transit", "group": "transit", "nameKey": "squares.5", "price": 200 },
  { "id": 12, "type": "utility", "group": "utility", "nameKey": "squares.12", "price": 150 },
  { "id": 10, "type": "holding" },
  { "id": 20, "type": "freeparking" },
  { "id": 30, "type": "sendtoholding" }
]
```

Square types: `start`, `property`, `transit`, `utility`, `deck`, `tax`, `holding`,
`freeparking`, `sendtoholding`.

**Naming rules** (enforced by the package validator):

- `property` / `transit` / `utility` / `tax` squares **must** carry a `nameKey` — they
  have no fallback, so a missing name would leave them blank everywhere.
- Corner squares (`start`, `holding`, `freeparking`, `sendtoholding`) are named by
  `manifest.terminology` — don't repeat the name per square.
- `deck` squares without a `nameKey` inherit their **deck's** name.

## cards.json

Cards per deck. The **effect** is generic (the engine understands it); the **text** is
content, by key (`i18n/{lang}.json` under `cards.<id>`).

```jsonc
[
  { "id": "f1", "deck": "fortune",     "textKey": "cards.f1", "effect": { "type": "moveTo", "target": 0, "collectPass": true } },
  { "id": "f2", "deck": "fortune",     "textKey": "cards.f2", "effect": { "type": "moveTo", "target": "nearest:transit", "rentMultiplier": 2 } },
  { "id": "f3", "deck": "fortune",     "textKey": "cards.f3", "effect": { "type": "money", "amount": -50 } },
  { "id": "b1", "deck": "blackmarket", "textKey": "cards.b1", "effect": { "type": "money", "amount": 100 } },
  { "id": "b2", "deck": "blackmarket", "textKey": "cards.b2", "effect": { "type": "sendToHolding" } }
]
```

### Optional card illustrations (`assets/cards/<id>.svg` or `<id>.png`)

Any card declared in `cards.json`, in any card-bearing family, may ship a visual
illustration at `assets/cards/<card-id>.svg` **or** `assets/cards/<card-id>.png` (never both for
the same id). Illustration files are **content**, so they live in
the package — never in an engine renderer keyed by a shipped card/package/token id. When the
file exists, its geometry replaces the engine's neutral drawing everywhere that card appears
(hand, public discard/table/module or property-card reveal). When it is absent, the engine
draws a neutral face from generic mechanics such as type/value; text and accessibility never
depend on the picture.

The art canvas is `viewBox="0 0 64 64"`. The drawing may use colour, strokes and groups within
the **package art subset** described under [SVG art subset](#svg-art-subset-tokens-and-cards):
the loader rewrites the file into that subset and rejects anything outside it. A part with no
`fill` of its own takes the card's accent (`artColor`, or the card type's accessible palette), so
a monochrome silhouette still works unchanged. A file whose basename does not match a card id,
a drawing with nothing to draw, or art over the per-card/package limits makes the package
invalid instead of silently falling back.

```xml
<!-- assets/cards/my-card.svg -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <circle cx="32" cy="32" r="26" fill="#f4d35e" stroke="#7a5c00" stroke-width="3"/>
  <path d="M20 20h24v24H20z" fill="currentColor"/>
</svg>
```

PNG art is for richer raster illustration. It must be exactly **256×256 pixels**, non-interlaced,
8-bit RGB or RGBA, at most **512 KiB per card**, with at most **8 MiB of PNG art per package**.
The loader validates the PNG signature, chunk order and CRCs, fully inflates the image payload,
and rejects APNG animation, palettes, text/EXIF/ICC payloads, unknown chunks and trailing bytes.
Only bounded `sRGB`, `gAMA`, `cHRM` and `pHYs` metadata is accepted. PNG bytes are served from
the staged package endpoint and are never copied into game state or persisted documents.

Do not put `svg`, `png` or a file path in `cards.json`: the convention is automatic and keeps rules
data separate from visual assets. Card names/rules remain localized text and the authoritative
accessible channel; illustrations are always decorative (`aria-hidden`).

A card may optionally declare `"artColor": "#2F7185"`. This package-owned `#RRGGBB` accent
colours the card frame and SVG silhouette, allowing colour decks and themed systems without
hardcoded engine palettes. It is visual reinforcement only: the localized card/colour name must
still convey the same identity, and packages must not rely on colour alone.

**Effect catalog** (engine-level; extensible):

- `moveTo` `{ target, collectPass?, rentMultiplier?, utilityTimesDice? }` — go to a square.
  `target` is a square id (`0`) or a nearest-of-type form (`"nearest:transit"`).
  `rentMultiplier` multiplies the rent due on arrival (the classic "pay double" card);
  `utilityTimesDice` charges 10× a fresh dice throw when landing on a utility.
- `moveBy` `{ steps }` — move forward/backward N squares.
- `money` `{ amount }` — collect from / pay the bank (+/-).
- `collectFromEach` / `payEach` `{ amount }` — with every player.
- `payPerBuilding` `{ perSmallBuilding, perBigBuilding }` — repairs.
- `sendToHolding` — to holding without collecting the start bonus.
- `grantReleasePass` — a keepable release-pass card.

---

## assets/tokens/ (player pieces — required, except in chess)

Every board **must** ship its own tokens (the engine has no built-in set). The one exception is
the [chess family](#the-chess-family), whose players are told apart by their colour: a chess package
declares **none**. The manifest
declares only `id` + `nameKey`; the **drawing** lives in `assets/tokens/<id>.svg`:

```xml
<!-- assets/tokens/ufo.svg -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <path d="M3 14 h18 a9 5 0 0 0 -18 0 z"/>
  <circle cx="12" cy="9" r="4" fill="#9be7ff"/>
</svg>
```

The canvas is 24×24 (another square `viewBox` is rescaled onto it). The drawing goes through
the same [SVG art subset](#svg-art-subset-tokens-and-cards) as card art. On the board a token
sits on a chip of its **player's colour** with white ink, and in panels it inherits the text
colour, so keep the main silhouette **unfilled** (it takes `currentColor`) and use fixed colours
only for small accents: a fixed-colour body can vanish on a chip of the same colour. `nameKey`
resolves against the i18n (package or app). A `.corro` **without tokens** — or a token missing
its `assets/tokens/<id>.svg` — **is invalid**.

---

## SVG art subset (tokens and cards)

Package art is uploaded content that the client inlines into the page, so the loader does not
serve the file: it parses it as XML (DTDs and external resolution disabled), keeps only the
closed subset below, **rebuilds** the markup from the validated values and stores that. The
client validates the same subset again before rendering. Anything outside it is not stripped
quietly: the package is rejected with a message naming the element or attribute, so an author
learns why a feature of their file would not show instead of shipping a silently broken picture.

| Kept | What is accepted |
| --- | --- |
| Elements | `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon` |
| Geometry | `d` (path commands and numbers only), `x y width height rx ry`, `cx cy r`, `rx ry`, `x1 y1 x2 y2`, `points` — unitless numbers (a trailing `px` is accepted) |
| Paint | `fill` and `stroke` as `#rgb`, `#rrggbb`, `none` or `currentColor` (no named colours, gradients or `url()`); `fill-rule`, `fill-opacity`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit`, `stroke-opacity`, `stroke-dasharray`, `stroke-dashoffset`, `opacity` |
| Transforms | `transform` built only from `translate`, `scale`, `rotate`, `skewX`, `skewY` and `matrix` with numeric arguments |
| `style` | parsed for the paint properties above; everything else in it is dropped |

Dropped silently: `title`, `desc`, `metadata`, elements and attributes in editor namespaces
(`inkscape:`, `sodipodi:`…), `id`, `class` and other attributes the subset does not name.

Rejected: any other element (`script`, `style`, `text`, `image`, `use`, `defs`, gradients,
`filter`, `clipPath`, `mask`, `foreignObject`, `a`, animation…), `href`, event attributes
(`on*`), `clip-path`, `mask`, `filter`, `marker-*`, and any `url(` reference. Groups nest at most
12 deep, a drawing has at most 4 000 elements, a token stays under 16 KiB of rebuilt markup, a
card under 48 KiB and all of a package's card art under 768 KiB (it travels in game state).

A monochrome drawing needs no attributes at all: a part without `fill` inherits `currentColor`
from the engine (the player colour on a token, the accent on a card).

---

## assets/sounds/ (optional)

A package ships its game earcons in its own `assets/sounds/` folder with a `pack.json`. The engine's
own pack holds **only platform cues** (chat, invalid-action) that every package inherits; it
ships **no game sounds**, so a package must declare its own `dice.roll`, `money.pay`, card
cues, etc. The pack still **overlays** the engine platform pack event-by-event (the package's
sounds win; platform cues are the backstop). The engine registers the package's pack when the
game starts and serves it; the client requests the manifest **by package token**.

Shared, cross-family earcons (`dice-roll`, `draw`, `shuffle`, `turn-you`, `game-over`,
`bankruptcy`, `piece-captured`) have a canonical source in the repo's `sound-commons/` folder:
copy the ones you need into `assets/sounds/` and map them; ship themed files for the rest. Attribute
every file in a `CREDITS.md` (generics may point at `sound-commons/ATTRIBUTIONS.md`).

```jsonc
// assets/sounds/pack.json
{
  "packId": "galactic-empire",
  "events": {
    "holding.enter": "black-hole.ogg",
    "dice.roll": "dice.ogg",
    "money.pay": ["pay-1.ogg", "pay-2.ogg"]   // a list -> the client picks one at random
  },
  // Optional: map the package's OWN announcement keys (a card's themed playedKey line)
  // to an event, so the theme's plays carry their earcon. Consulted before the engine's
  // built-in announcement→event table; base keys cover their _self/_victim variants.
  "announcements": {
    "cards.overload_played": "assembly.attack"
  }
}
```

Each event maps to **one file or a list** (picked at random per playback). Event names
are **abstract** (they name no square and no brand): the server decides which event each
game occurrence fires and the client plays the active pack's sound. **A missing event is
simply silent** — declare only what you ship.

**Event vocabulary** (fixed in the engine; what the client knows how to fire):

| Event | When it plays |
| --- | --- |
| `dice.roll` | rolling the dice (property/race/track) |
| `property.buy` | buying a property |
| `property.build` | building a small building |
| `property.built` | landing on a built property |
| `property.sell` | selling a building |
| `group.complete` | completing a whole group |
| `money.pay` | paying money |
| `money.receive` | receiving money |
| `money.salary` | collecting when passing start |
| `tax.pay` | paying a tax |
| `rest.zone` | rest square (collecting the pot) |
| `transit` | transit square |
| `holding.enter` | being detained |
| `holding.leave` | leaving detention |
| `auction.start` | an auction starting |
| `turn.you` | your turn starts |
| `game.over` | game over |
| `bankruptcy` | bankruptcy |
| `error` | disallowed action |
| `piece.captured` | race: YOUR piece was captured (victim-side cue); chess: any piece is captured |
| `token.hop` | board families: a piece lands on a square; chess: a move without a capture. Without a file the engine plays its own soft step |
| `card.draw` | card families: drawing / the automatic refill |
| `card.discard` | card families: discarding |
| `cards.shuffle` | journey: a fresh hand is dealt |
| `journey.distance.<km>` | journey: a distance card of that exact value (one slot per value: `journey.distance.25`, `.50`, `.75`, `.100`, `.200`…) |
| `journey.rolling` | journey: the seat starts rolling (green light) |
| `journey.immunity` | journey: an immunity is played |
| `journey.coup` | journey: a coup fourré |
| `assembly.piece.<color>` | assembly: a piece of that engine colour is installed (`assembly.piece.red`, `.green`, `.blue`, `.yellow`, `.wild`) |
| `assembly.attack` | assembly: an attack lands |
| `assembly.remedy` | assembly: a remedy is played |
| `assembly.special` | assembly: a special is played |
| `draft.pick` | draft: your secret pick (or re-pick) is confirmed |
| `draft.reveal` | draft: the whole table revealed |
| `draft.pass` | draft: the hands rotate |
| `draft.score` | draft: a round is scored |
| `hand.mode.single` | the hand panel returns to single-card mode |
| `hand.mode.multi` | the hand panel enters multi-select (the player's choice) |
| `hand.mode.multi_forced` | the rules FORCED multi-select (a mandatory multi-card pick) |
| `shedding.play` | shedding: a card lands on the discards |
| `shedding.wild` | shedding: a wild names the colour in force |
| `shedding.reverse` | shedding: the direction flips |
| `shedding.skip` | shedding: a player loses their turn |
| `shedding.penalty` | shedding: a penalty draw (2 or 4) |
| `shedding.round` | shedding: a round is won and scored |
| `exploding.played` | exploding: rising warning when any action opens the Nope window |
| `exploding.cat` | exploding: optional package-themed cat/pair cue, played alongside the rising warning |
| `exploding.nope` | exploding: a Nope is played |
| `exploding.fizzle` | exploding: a Noped action is cancelled |
| `exploding.skip` | exploding: a turn ends without drawing |
| `exploding.shuffle` | exploding: the draw pile is shuffled |
| `exploding.future` | exploding: See the Future peeks the top cards |
| `exploding.defuse` | exploding: a drawn bomb is defused |
| `exploding.boom` | exploding: a player explodes and is knocked out |
| `exploding.steal` | exploding: a cat-pair steal resolves successfully |
| `trivia.move` | trivia: a piece lands on a square |
| `trivia.roll_again` | trivia: landing on a Roll Again square |
| `trivia.question` | trivia: a question is posed |
| `trivia.answer_submitted` | trivia: the active player submits their written answer |
| `trivia.reveal` | trivia: the correct answer is revealed |
| `trivia.judge_prompt` | trivia: the judge is asked to rule (targeted) |
| `trivia.correct` | trivia: an answer is judged correct |
| `trivia.wrong` | trivia: an answer is judged wrong |
| `trivia.wedge` | trivia: a wedge is earned |
| `trivia.wedges_complete` | trivia: all six wedges are collected |
| `trivia.final` | trivia: the final question begins |
| `trivia.win` | trivia: the final question is answered and the game is won |
| `forbidden.start` | forbidden: the clue-giver starts the authoritative turn clock |
| `forbidden.tick` | forbidden: optional audible clock loop while the timed turn is active (client-local lifecycle, never narration) |
| `forbidden.correct` | forbidden: the team marks a target correct and receives the next card |
| `forbidden.pass` | forbidden: the clue-giver uses a pass and receives the next card |
| `forbidden.violation` | forbidden: the opposing monitor reports a forbidden word |
| `forbidden.warning` | forbidden: ten seconds remain (client-local, never a spoken countdown) |
| `categories.start` | categories: the judge starts the authoritative writing clock |
| `categories.tick` | categories: optional audible clock loop while the round is being written (client-local lifecycle, never narration) |
| `categories.warning` | categories: ten seconds remain (client-local, never a spoken countdown) |
| `categories.finished` | categories: a writer declares their sheet finished |
| `categories.time_up` | categories: the writing clock expires, or the last writer finishes |
| `categories.ruled` | categories: the judge confirms one category |
| `forbidden.time_up` | forbidden: the authoritative turn clock expires |
| `chess.check` | chess: a king is in check |

---

## Engine announcements (overridable)

The engine **narrates** every event with an i18n key in the `game.*` namespace (the
server's authoritative voice: delivered as screen-reader text **and** a visual toast,
firing the matching earcon from the sound table). A package can **override any** of these
texts by including them in its `i18n/{lang}.json` under a `game` object; the loader
merges them over the engine's (deep-merge with override). No need to declare the ones you
don't change: the default applies.

`game` is the only engine namespace a package may redefine. Keys under the engine's other roots
(`lobby`, `account`, `table`, `serverErrors`, `common`, `accessibility` and the rest of the
application's own interface) are dropped from a package's bundle when it is loaded: a board
restyles the game it is, not the site it is played on. Every text is shown as text — markup in
a translation is displayed literally, never interpreted.

Example — rewriting "three doubles → holding":

```jsonc
{
  "game": {
    "holding_speeding": "{{player}} breaks the speed of light and falls into {{holding}}!",
    "holding_speeding_self": "You break the speed of light! You fall into {{holding}}."
  }
}
```

**Conventions**

- **First person (`_self`)**: keys marked ✔ have a `<key>_self` variant shown to the
  acting player (everyone else sees the third-person base). Override **both**. Targeted
  lines (attacks, steals) may also have a `<key>_victim` second-person variant.
- **`{{…}}` variables**: keep them. `{{amount, money}}` formats with the board's
  currency; terms like `{{holding}}` or `{{start}}` come from your `terminology`,
  so you rarely need to touch them. A `$t({{card}})`-style variable carries an i18n KEY
  (a card name) resolved in the listener's own language — keep the `$t(…)` wrapper.
- The list is generated from the engine and may grow between versions.
- **Card families**: each brings its own namespace (`game.journey_*`,
  `game.assembly_*`, `game.draft_*`), listed in its family section below. The engine's
  defaults use **theme-neutral words** (piece, card, table…); a package themes the game
  by overriding them — that is the intended convention, not a workaround.
- **The final table's measure** is a `game.*` key like any other, so a board that calls its
  points credits overrides `game.end_measure_points` and the end screen follows. Which key your
  family uses is its own (`game.end_measure_points`, `_square`, `_wedges`, `_pieces_home`,
  `_parts`); a package cannot change the measure, only what it is called.

| Key (`game.…`) | Default (EN) | Variables | `_self` |
|---|---|---|:--:|
| `game.auction_no_bids` | No one bid on {{property}}. It remains unowned. | `{{property}}` | — |
| `game.auction_pass` | {{player}} passes on the auction | `{{player}}` | — |
| `game.auction_started` | Auction started for {{property}}! {{player}} declined to buy. | `{{property}}`, `{{player}}` | — |
| `game.auction_won` | 🎉 {{player}} wins {{property}} for {{amount, money}}! | `{{player}}`, `{{property}}`, `{{amount}}` | ✔ |
| `game.bid_placed` | {{player}} bids {{amount, money}} for {{property}} | `{{player}}`, `{{amount}}`, `{{property}}` | — |
| `game.building_built` | {{player}} built a {{building}} on {{property}} | `{{player}}`, `{{building}}`, `{{property}}` | ✔ |
| `game.buildings_sold` | {{player}} sold {{count}} {{buildings}} on {{property}} for {{amount, money}} | `{{player}}`, `{{count}}`, `{{buildings}}`, `{{property}}`, `{{amount}}` | ✔ |
| `game.cannot_afford_property` | {{player}} cannot afford {{property}} (costs {{price}} {{currencyName}}) | `{{player}}`, `{{property}}`, `{{price}}`, `{{currencyName}}` | ✔ |
| `game.card_drawn` | {{player}} draws a card | `{{player}}` | ✔ |
| `game.card_utility_rent_roll` | {{player}} throws the dice for the utility: {{die1}} + {{die2}} = {{total}}, so the rent is 10 times that. | `{{player}}`, `{{die1}}`, `{{die2}}`, `{{total}}` | ✔ |
| `game.collected_from_all` | {{player}} collected {{amount}} {{currencyName}} from every player | `{{player}}`, `{{amount}}`, `{{currencyName}}` | ✔ |
| `game.debt_cleared` | {{player}} has cleared all debt and can roll again | `{{player}}` | ✔ |
| `game.debt_created` | {{player}} owes {{amount, money}} to {{creditor}} | `{{player}}`, `{{amount}}`, `{{creditor}}` | ✔ |
| `game.debt_resolved` | {{player}} paid {{amount, money}} to {{creditor}} | `{{player}}`, `{{amount}}`, `{{creditor}}` | ✔ |
| `game.debts_remaining` | {{count}} debts remaining | `{{count}}` | ✔ |
| `game.dice_rolled` | {{player}} rolled {{die1}} + {{die2}} = {{total}} | `{{player}}`, `{{die1}}`, `{{die2}}`, `{{total}}` | ✔ |
| `game.dice_rolled_doubles` | {{player}} rolled {{die1}} + {{die2}} = {{total}}. Doubles! | `{{player}}`, `{{die1}}`, `{{die2}}`, `{{total}}` | ✔ |
| `game.doubles_roll_again` | {{player}} rolled doubles, roll again! | `{{player}}` | ✔ |
| `game.escaped_holding_doubles` | {{player}} rolled doubles and escapes {{holding}}! | `{{player}}`, `{{holding}}` | ✔ |
| `game.free_parking_collect` | {{player}} collects {{amount}} {{currencyName}} from {{freeparking}}! | `{{player}}`, `{{amount}}`, `{{currencyName}}`, `{{freeparking}}` | ✔ |
| `game.free_parking_empty` | {{player}} lands on {{freeparking}} but the pot is empty | `{{player}}`, `{{freeparking}}` | ✔ |
| `game.game_ended` | Game over! | — | — |
| `game.game_over` | Game Over! {{winner}} wins! | `{{winner}}` | ✔ |
| `game.game_started` | Game started with {{count}} players! | `{{count}}` | — |
| `game.send_to_holding` | {{player}} goes directly to {{holding}} | `{{player}}`, `{{holding}}` | ✔ |
| `game.group_completed` | {{player}} now owns the entire $t({{colorKey}}) group! | `{{player}}`, `{{colorKey}}` | ✔ |
| `game.release_passes_multiple` | {{player}} has {{count}} release passes | `{{player}}`, `{{count}}` | — |
| `game.release_passes_none` | {{player}} has no release passes | `{{player}}` | — |
| `game.release_passes_one` | {{player}} has 1 release pass | `{{player}}` | — |
| `game.holding_speeding` | {{player}} is caught speeding and goes straight to {{holding}}! | `{{player}}`, `{{holding}}` | ✔ |
| `game.holding_still_in` | {{player}} is still in {{holding}}. {{turns}} turns remaining | `{{player}}`, `{{holding}}`, `{{turns}}` | ✔ |
| `game.landed_on_big_building` | {{player}} lands on {{property}}. A whole {{bigBuilding}}, no less! This is going to hurt. | `{{player}}`, `{{property}}`, `{{bigBuilding}}` | ✔ |
| `game.landed_on_building` | {{player}} lands on {{property}}. Ouch! There's a {{building}} here, and it wants its rent. | `{{player}}`, `{{property}}`, `{{building}}` | ✔ |
| `game.landed_on_buildings` | {{player}} lands on {{property}}. Ouch! {{count}} {{buildings}} stand here, and they all want their rent. | `{{player}}`, `{{property}}`, `{{count}}`, `{{buildings}}` | ✔ |
| `game.landed_on_card` | {{player}} landed on a card square | `{{player}}` | ✔ |
| `game.landed_on_go` | {{player}} landed exactly on {{start}} and collects double: {{amount}} {{currencyName}} | `{{player}}`, `{{start}}`, `{{amount}}`, `{{currencyName}}` | ✔ |
| `game.landed_on_property` | {{player}} landed on {{square}} | `{{player}}`, `{{square}}` | ✔ |
| `game.landed_on_property_colored` | {{player}} landed on {{square}} ($t({{colorKey}})) | `{{player}}`, `{{square}}`, `{{colorKey}}` | ✔ |
| `game.mortgage_inherited_fee` | {{player}} is charged {{amount, money}} interest for inheriting mortgaged properties | `{{player}}`, `{{amount}}` | ✔ |
| `game.mortgage_transfer_fee` | {{player}} pays {{amount, money}} interest to the bank for the mortgaged {{property}} | `{{player}}`, `{{amount}}`, `{{property}}` | ✔ |
| `game.no_current_player` | No active player | — | — |
| `game.paid_all_players` | {{player}} paid {{amount}} {{currencyName}} to every player | `{{player}}`, `{{amount}}`, `{{currencyName}}` | ✔ |
| `game.paid_holding_release_cost` | {{player}} pays {{amount}} {{currencyName}} and leaves {{holding}} | `{{player}}`, `{{amount}}`, `{{currencyName}}`, `{{holding}}` | ✔ |
| `game.paid_repairs` | {{player}} paid {{amount}} {{currencyName}} for repairs ({{smallBuildings}} {{buildings}}, {{bigBuildings}} {{bigBuilding}}) | `{{player}}`, `{{amount}}`, `{{currencyName}}`, `{{smallBuildings}}`, `{{buildings}}`, `{{bigBuildings}}`, `{{bigBuilding}}` | ✔ |
| `game.passed_through_go` | {{player}} passed {{start}} and collects {{amount}} {{currencyName}} | `{{player}}`, `{{start}}`, `{{amount}}`, `{{currencyName}}` | ✔ |
| `game.player_bankrupt` | {{player}} has declared bankruptcy! | `{{player}}` | ✔ |
| `game.player_disconnected` | {{player}} has disconnected from the game | `{{player}}` | ✔ |
| `game.player_money` | {{player}} has {{amount}} {{currencyName}} | `{{player}}`, `{{amount}}`, `{{currencyName}}` | — |
| `game.player_reconnected` | {{player}} has reconnected | `{{player}}` | ✔ |
| `game.property_already_owned` | {{player}} already owns {{square}} | `{{player}}`, `{{square}}` | ✔ |
| `game.property_available` | {{player}} can buy {{property}} for {{price}} {{currencyName}} | `{{player}}`, `{{property}}`, `{{price}}`, `{{currencyName}}` | ✔ |
| `game.property_declined` | {{player}} decided not to buy {{property}} | `{{player}}`, `{{property}}` | ✔ |
| `game.property_mortgaged` | {{player}} mortgaged {{property}} for {{amount, money}} | `{{player}}`, `{{property}}`, `{{amount}}` | ✔ |
| `game.property_purchased` | {{player}} bought {{property}} for {{price}} {{currencyName}} | `{{player}}`, `{{property}}`, `{{price}}`, `{{currencyName}}` | ✔ |
| `game.property_unmortgaged` | {{player}} unmortgaged {{property}} for {{amount, money}} | `{{player}}`, `{{property}}`, `{{amount}}` | ✔ |
| `game.rent_not_due_mortgaged` | {{player}} lands on {{square}}, owned by {{landlord}}. No rent is due because it is mortgaged. | `{{player}}`, `{{square}}`, `{{landlord}}` | ✔ |
| `game.rent_paid` | {{player}} paid {{amount}} {{currencyName}} rent to {{landlord}} | `{{player}}`, `{{amount}}`, `{{currencyName}}`, `{{landlord}}` | ✔ |
| `game.sent_to_holding_by_card` | {{player}} is sent to {{holding}} by a card | `{{player}}`, `{{holding}}` | ✔ |
| `game.tax_debt_created` | {{player}} landed on {{square}} and owes {{amount}} {{currencyName}} in taxes | `{{player}}`, `{{square}}`, `{{amount}}`, `{{currencyName}}` | ✔ |
| `game.tax_paid` | {{player}} landed on {{square}} and paid {{amount}} {{currencyName}} in taxes | `{{player}}`, `{{square}}`, `{{amount}}`, `{{currencyName}}` | ✔ |
| `game.trade_cancelled` | {{initiator}} cancels the trade with {{target}}. | `{{initiator}}`, `{{target}}` | ✔ |
| `game.trade_completed` | {{target}} accepts the trade with {{initiator}}. {{initiator}} gives {{offered}}…; {{target}} gives {{requested}}…. | `{{target}}`, `{{initiator}}`, `{{offered}}`, `{{offeredCards}}`, `{{requested}}`, `{{requestedCards}}` | ✔ |
| `game.trade_declined` | {{target}} declines the trade from {{initiator}}. | `{{target}}`, `{{initiator}}` | ✔ |
| `game.trade_proposed` | {{initiator}} offers {{target}} a trade. | `{{initiator}}`, `{{target}}` | ✔ |
| `game.turn_of` | {{player}}'s turn | `{{player}}` | ✔ |
| `game.visiting_holding` | {{player}} is just visiting {{holding}} | `{{player}}`, `{{holding}}` | ✔ |

---

## The race family

A `"gameType": "race"` package reuses the common envelope (identity, `locales`,
`i18n/{lang}.json` by key, `assets/tokens/` — required, `assets/sounds/` and `help.<lang>.md` —
optional) but replaces the property-family sections: **no** `groups`, `decks`,
`cards.json`, `building`, `terminology`, `currency` or `rules`. `cards.json` may be
omitted entirely.

### board.json (race)

An object describing the shared circuit and each seat:

```jsonc
{
  "circuitLength": 68,        // squares in the shared ring (walk order 1..N, wrapping)
  "corridorLength": 7,        // private squares each seat crosses before its goal
  "piecesPerPlayer": 4,
  "safeSquares": [5, 12, 17, 22, 29, 34, 39, 46, 51, 56, 63, 68],
  "seats": [
    // One seat per playable colour. startSquare: where pieces land when leaving home
    // (MUST be listed in safeSquares). corridorEntry: the circuit square from which the
    // seat turns off — a piece ON it enters corridor square 1 with its next step.
    { "id": "red", "color": "#e0402f", "nameKey": "seats.red", "startSquare": 5,  "corridorEntry": 68 },
    { "id": "blue", "color": "#2f6fe0", "nameKey": "seats.blue", "startSquare": 22, "corridorEntry": 17 }
  ]
}
```

Validation: at least 2 seats with unique ids and distinct start squares; every
start/corridorEntry/safe square inside `1..circuitLength`; `players.max` may not exceed
the number of seats (nor the number of tokens).

### manifest raceRules

Classic parcheesi defaults; every field optional:

```jsonc
"raceRules": {
  "exitOn": 5,                        // die value that exits home (mandatory when legal)
  "extraRollOn": 6,                   // die value that grants another roll
  "threeSixesPenalty": true,          // third consecutive 6: last moved piece goes home
  "captureBonus": 20,                 // bonus steps after capturing
  "goalBonus": 10,                    // bonus steps after reaching the goal
  "sixWorthSevenWhenNoneHome": true,  // a 6 moves 7 once no piece is at home
  "barriers": true                    // same-seat pairs block passage; a 6 must open yours
}
```

### Race rules the engine implements

- **Exit**: rolling `exitOn` with pieces at home MUST exit (the only legal move). The
  exit **captures** an opponent camped on your start — the one exception to safe squares.
- **Captures**: landing on a lone rival off a safe square sends it home and awards
  `captureBonus` steps (played with any piece; bonuses chain; an unplayable bonus is lost
  and announced). Reaching the goal awards `goalBonus` likewise. Bonuses never exit home.
- **Occupancy**: a square holds at most two pieces; different seats share only on safe
  squares. Two same-seat pieces form a **barrier** nobody passes (owner included); rolling
  `extraRollOn` with a barrier obliges opening it when such a move is legal.
- **Corridor/goal**: pieces turn into their own corridor (forced) and need an **exact
  count** to land on the goal. The first player with every piece at the goal wins.
- The race family plays with **one die**, announced and explored with the same
  accessibility pipeline as the property family (the board arrows walk the circuit and
  zones topologically).

---

## The track family

A `"gameType": "track"` package is the smallest family: one piece per player, a single
shared track, **no player decisions** (roll-and-resolve). It reuses the common envelope
(identity, `locales`, `i18n/{lang}.json`, `assets/tokens/` — required, `assets/sounds/` and
`help.<lang>.md` — optional) and, like the race family, carries **none** of the
property-family sections. Because there are no seats, players are identified by their
chosen token and an engine-assigned colour.

### board.json (track)

```jsonc
{
  "trackLength": 100,   // squares on the path, walked 1..N; N is the goal
  "gridWidth": 10,      // squares per visual row (serpentine fold, starting bottom-left)
  "effects": [
    // Landing on `from` teleports the piece to `to`. `kind` is THEME data (it names the
    // connector drawn on the board and the i18n key `effects.<kind>` spoken while
    // exploring); the engine itself only follows the jump. Effects may chain: a ladder
    // may drop you on a snake's mouth (authoring cycles are cut, each edge fires once).
    { "from": 4,  "to": 14, "kind": "ladder" },
    { "from": 17, "to": 7,  "kind": "snake" }
  ]
}
```

Validation: `trackLength` ≥ 10; `gridWidth` in `2..trackLength`; every effect inside
`1..trackLength` with `from ≠ to`, at most one effect per square, none on the final
square, and a non-empty `kind`.

### manifest trackRules

```jsonc
"trackRules": {
  "exactFinish": "bounce",  // overshooting the goal: "bounce" back the excess (default)
                            // or "stay" (the move is lost, the piece does not move)
  "rollAgainOnMax": true    // rolling the die's maximum grants another roll
}
```

### Track rules the engine implements

- Pieces start **off the board** (square 0, the start tray) and enter with the first roll.
- Landing on an effect square teleports the piece and voices the jump **by direction**
  with `game.track_effect_up` / `game.track_effect_down` — a package themes those keys in
  its own i18n ("you find a ladder…", "a snake swallows you…") without touching the engine.
- The goal needs an **exact count**; `exactFinish` decides what an overshoot does. The
  first player to reach it wins; the game continues for the remaining places and closes
  when a single player is left, exactly like the race family.
- The track family plays with **one die**. The board arrows walk the serpentine path
  (←/→ = ±1 square, ↑/↓ = ±`gridWidth`), typed digits jump to a square (1-based), and
  every square announces its number, its effect (kind + destination) and its occupants.

---

## The journey family

A `"gameType": "journey"` package has **no `board.json` at all**:
`cards.json` **is** the game content — a flat list of card definitions with copy counts.
It reuses the common envelope (identity, `locales`, `i18n/{lang}.json`, `assets/tokens/` —
required, `assets/sounds/` and `help.<lang>.md` — optional) and carries none of the
property-family sections. Hands are **hidden information**: the server projects every
state per player before it leaves.

### cards.json (journey)

```jsonc
[
  { "id": "distance-25",      "type": "distance", "value": 25,  "count": 10, "nameKey": "cards.distance_25" },
  { "id": "distance-200",     "type": "distance", "value": 200, "count": 4,  "nameKey": "cards.distance_200",
                      "maxPlaysPerHand": 2, "premium": true },
  { "id": "stop",     "type": "attack",   "kind": "stop", "hazardClass": "stopper", "count": 5,
                      "nameKey": "cards.stop", "playedKey": "cards.stop_played" },
  { "id": "limit50",  "type": "attack",   "kind": "speedLimit", "hazardClass": "limiter", "count": 4,
                      "nameKey": "cards.limit50" },
  { "id": "go",       "type": "remedy",   "kind": "stop", "count": 14, "nameKey": "cards.go" },
  { "id": "priority", "type": "immunity", "shieldsKinds": ["stop", "speedLimit"], "count": 1,
                      "nameKey": "cards.priority" }
]
```

Card types (the engine implements the mechanics; a package cannot invent them):

- `distance` `{ value, maxPlaysPerHand?, premium? }` — advance `value` km toward the goal
  (exact finish; illegal under a `stopper`, capped under a `limiter`). `premium` cards
  count against the safe-trip bonus.
- `attack` `{ kind, hazardClass }` — inflict the package-defined hazard `kind` on a rival.
  `hazardClass` is `"stopper"` (blocks all distance play) or `"limiter"` (caps distance
  values at `journeyRules.limitCap`).
- `remedy` `{ kind }` — cure that hazard on yourself.
- `immunity` `{ shieldsKinds }` — permanent shield against those kinds; cures them on
  play, blocks them for the rest of the hand, and enables the **coup fourré**: attacked
  while holding it in HAND, the victim may play it before the next draw, even out of turn,
  for a bonus and the turn. Nothing tells them that they can.
- `playedKey` (any type, optional) — a themed play line replacing the engine's generic
  sentence + card name. Vars: `{{player}}`, `{{token}}`, `{{target}}` on attacks,
  `{{km}}`/`{{total}}` on distances. Follow the `_self`/`_victim` convention.

### manifest journeyRules

Classic defaults; every field optional:

```jsonc
"journeyRules": {
  "goalKm": 1000,          // kilometres that complete a hand (exact — no overshooting)
  "targetScore": 5000,     // hands repeat until someone crosses this; 0 = a single hand
  "handSize": 6,           // draw back up to this at the start of your turn
  "stackHazards": false,   // allow stacking DIFFERENT stoppers on an already-stopped victim
  "limitCap": 50,          // max distance value playable under a limiter
  "initialHazard": "stop", // every seat starts the hand under this hazard ("" = start free)
  "extraTurnOnImmunity": false, // an immunity played in your own turn starts another turn of yours
  "coupWindowMillis": 6000, // how long the turn waits after an attack when somebody else draws next
  // Scoring (official table; 0 disables a bonus):
  "pointsPerKm": 1, "immunityPoints": 100, "allImmunitiesBonus": 300,
  "coupFourreBonus": 300, "tripCompleteBonus": 400, "safeTripBonus": 300,
  "deckExhaustedBonus": 300, "capotBonus": 500
}
```

The lobby may seat **teams** (shared seats: members alternate turns over one common
kilometre count and hand-scoring seat).

### Overridable voice (`game.journey_*`)

Play lines: `journey_drew`, `journey_played_distance`, `journey_attacked`,
`journey_played_remedy`, `journey_played_immunity`, `journey_discarded`, `journey_coup`,
`journey_now_rolling`, `journey_no_cards_skip`, `journey_extra_turn` (each with `_self`
where it applies), and `journey_coup_refill`, `journey_coup_refill_last` for the card that
replaces the immunity. Hand flow: `journey_hand_won`, `journey_hand_exhausted`,
`journey_hand_score`, `journey_new_hand`, `journey_round`. Refusals:
`journey_stopped`, `journey_over_limit`, `journey_overshoot`, `journey_card_limit`,
`journey_needs_target`, `journey_target_immune`, `journey_target_already`,
`journey_target_stopped`, `journey_nothing_to_cure`, `journey_deck_empty`,
`journey_no_coup`, `journey_no_attackable`, `journey_not_your_turn`,
`journey_already_drew`, `journey_unknown_card`,
`journey_card_not_in_hand`. Status/surfaces: `journey_status_*`, shared `team_name`,
`journey_deck_*`, `journey_pile_*`, `journey_discard_top`, `journey_turn_held`,
`journey_pick_victim`. Per-card help: `journey_help_*` — or write your own with a
`<nameKey>_help` key next to the card's name.

---

## The assembly family

A `"gameType": "assembly"` package also ships **only a deck**: collect one
FUNCTIONAL piece per colour while rivals damage them. Hands, the draw pile **and the
discard pile** (face-down in this genre, reshuffled when the pile dries) are hidden
information. The turn is: play ONE card or discard 1..`maxDiscard` face-down, then the
hand refills automatically. If an effect leaves a player with no cards when their turn
arrives, that turn is a forced pass: the server refills the hand and advances again without
waiting for a client command.

### cards.json (assembly)

```jsonc
[
  { "id": "reactor",  "type": "piece",  "color": "red",  "count": 5, "nameKey": "cards.reactor" },
  { "id": "omni",     "type": "piece",  "color": "wild", "count": 1, "nameKey": "cards.omni" },
  { "id": "oxygen-leak",     "type": "attack", "color": "green", "count": 4, "nameKey": "cards.oxygen_leak",
                      "playedKey": "cards.oxygen_leak_played" },
  { "id": "sealant", "type": "remedy", "color": "green", "count": 4, "nameKey": "cards.sealant" },
  { "id": "exchange-crane",     "type": "special", "specialKind": "swapPiece", "count": 3, "nameKey": "cards.exchange_crane" }
]
```

- `piece` `{ color }` — install in your rack, one per colour. `"wild"` is the joker: it
  fills any missing colour and is hit by attacks of any colour.
- `attack` `{ color }` — on a colour-matching rival slot: healthy → damaged (doesn't
  count for the win); a second hit **destroys** the piece; on a shielded slot it burns
  the shield. Locked slots are untouchable. `"wild"` hits anything.
- `remedy` `{ color }` — on your own slot: damaged → cured; healthy → shielded; a second
  shield **locks** it forever. `"wild"` fixes anything.
- `special` `{ specialKind }` — one of the engine's five effects: `swapPiece` (one of
  mine ↔ one of a rival's, states carried, locked excluded), `stealPiece` (take a
  non-locked rival piece into my free colour), `plague` (my damages jump to rivals'
  CLEAN matching slots, deterministic), `scrapHands` (every rival discards their hand),
  `fullSwap` (whole racks swap, locked included).
- `playedKey` — themed play line as in the journey family (`_self`/`_victim` variants).

### manifest assemblyRules

```jsonc
"assemblyRules": {
  "handSize": 3,     // refilled up to this at the end of every turn
  "slotsToWin": 4,   // distinct FUNCTIONAL colours that complete the rack (wild fills one)
  "maxDiscard": 3    // max cards discardable in one turn (the alternative to playing)
}
```

Validation: unique card ids, known types/specialKinds, attacks/remedies answering piece
colours that exist, at least `slotsToWin` piece colours, a deck big enough for
`players.max` hands.

### Overridable voice (`game.assembly_*`)

Play lines: `assembly_played_piece`, `assembly_attacked` (+`_victim`),
`assembly_played_remedy`, `assembly_played_special`, `assembly_discarded`,
`assembly_passed`, `assembly_refilled` (+ `_self`, `_self_2`, `_self_3`, `_self_many`).
Outcomes: `assembly_hit_afflicted|destroyed|shieldBurned` (+`_victim`),
`assembly_remedy_cured|shielded|locked`, `assembly_stolen`/`assembly_swapped`
(+`_self`/`_victim`). Refusals: `assembly_color_taken(_theirs)`, `assembly_needs_target`,
`assembly_no_such_slot`, `assembly_slot_locked`, `assembly_color_mismatch`,
`assembly_already_locked`, `assembly_nothing_to_spread|fix|swap|steal`,
`assembly_no_hands_to_scrap`, `assembly_must_act`, `assembly_discard_too_many`,
`assembly_card_not_in_hand`, `assembly_unknown_card`, `assembly_no_attackable`,
`assembly_not_your_turn`. Pickers/status: `assembly_pick_*`, `assembly_sort_piece` and
`assembly_sorted_piece`, `assembly_rules_slots`, `assembly_pile_*`,
`assembly_status_*`, `assembly_state_ok|afflicted|shielded|locked` (the vocabulary that
most defines the theme — Galactic Workshop says averiado/blindado/certificado, a medical
theme says infectado/vacunado/inmunizado). Per-card help: `assembly_help_*` or
`<nameKey>_help`.

---

## The draft family

A `"gameType": "draft"` package ships **only a deck** and is the
engine's **simultaneous** family: there is no turn. Every trick, ALL players secretly
pick one card from their hand (re-pickable until the last one commits); the picks reveal
together onto each player's public table and the shrunken hands rotate **to the left**.
When the hands run out the round is scored; after `rounds` rounds the dessert race
settles the game. Hands, pending picks and the draw pile are hidden; tables, desserts
and scores are public.

### cards.json (draft)

```jsonc
[
  { "id": "prawn-skewer",       "type": "points",     "value": 3, "count": 4,  "nameKey": "cards.prawn_skewer" },
  { "id": "spicy-sauce", "type": "multiplier", "factor": 3, "count": 6, "nameKey": "cards.spicy_sauce" },
  { "id": "croquette",    "type": "set",        "setSize": 2, "setPoints": 5, "count": 14, "nameKey": "cards.croquette" },
  { "id": "olives",   "type": "scale",      "scale": [1, 3, 6, 10, 15], "count": 14, "nameKey": "cards.olives" },
  { "id": "portion-3",    "type": "majority",   "icons": 3, "count": 8,  "nameKey": "cards.portion_3" },
  { "id": "caramel-custard",        "type": "dessert",    "count": 12, "nameKey": "cards.caramel_custard" },
  { "id": "serving-tongs",      "type": "extra",      "count": 4,  "nameKey": "cards.serving_tongs" }
]
```

- `points` `{ value }` — worth `value` at round end; landing with an unused `multiplier`
  on your table, it lands ON it and multiplies.
- `multiplier` `{ factor }` — waits on your table and boosts the NEXT points card you
  play ×`factor`. Worth nothing alone.
- `set` `{ setSize, setPoints }` — every complete group of `setSize` copies scores
  `setPoints`; loose copies score nothing.
- `scale` `{ scale: [s1, s2, …] }` — k copies score the k-th step (capped at the last).
- `majority` `{ icons }` — feeds the round's single majority race: most icons split
  `majorityFirst`, the runners-up split `majoritySecond` (a tie up top eats it).
- `dessert` — kept across rounds; at game end most desserts split `dessertBonus`,
  fewest split `dessertPenalty` as a loss (waived in two-player games).
- `extra` — waits on your table; **spend it to pick TWO cards in one trick** (the client
  offers this through the hand's multi-select mode). The FIRST card resolves first — a
  multiplier picked ahead of a points card boosts it in that very trick — and the extra
  then **rejoins the hand you pass**: your neighbour inherits it. Worth no points.

### manifest draftRules

```jsonc
"draftRules": {
  "rounds": 3,
  "handSizeBase": 12,   // opening hand = handSizeBase - playerCount (2:10 … 5:7)
  "majorityFirst": 6, "majoritySecond": 3,
  "dessertBonus": 6, "dessertPenalty": 6
}
```

Validation: unique ids, known types with coherent scoring attributes, hands of at least
2 at every table size, and a deck with `rounds × players × handSize(players)` cards for
**every** supported player count (rounds deal from one shrinking pile; revealed cards
never return).

### Overridable voice (`game.draft_*`)

The pick (identity private, "who picked" public): `draft_picked` (+`_self`,
`_two_self`), `draft_repicked_self` (+`_two_self`), `draft_all_picked`. The reveal:
`draft_revealed` (+`_self`), `draft_revealed_boosted` (+`_self`),
`draft_extra_returned` (+`_self`), `draft_hands_passed`. Rounds:
`draft_round_started`, `draft_round_scored` (+`_self`), `draft_dessert_bonus|penalty`
(+`_self`), `draft_final_score` (+`_self`). Refusals: `draft_not_in_hand`,
`draft_not_seated`, `draft_unknown_card`, `draft_same_card`, `draft_needs_extra`,
`draft_too_many_picks`, `draft_game_over`. Surfaces/status: `draft_pile_*`,
`draft_card_picked`, `draft_table_boosted`, `draft_table_copies`, `draft_status_*`.
Per-card help: `draft_help_*` or `<nameKey>_help`. (The hand panel's multi-select voice
lives in the shared `game.hand_multi_*` keys, overridable the same way.)

---

## The shedding family

A `"gameType": "shedding"` package ships **only a deck**. Turn-based: play
one card matching the top of the discards — by **colour**, by **number value** or by
**action type** — or **draw one** and, if it fits, choose to play it or keep it (the
game pauses on the drawer's decision). First empty hand wins the **round**; the points left
in the other hands then go wherever `scoring` sends them — to the winner under the classic
`collect` count, or against each holder under `penalty`. Rounds repeat until someone reaches
`targetScore`, which **wins** the match under `collect` and **loses** it under `penalty`
(there the lowest score wins), each round dealt from a fresh full deck with the previous
winner leading. Hands, the draw pile, the discards **below the top card** and the drawer's
pause are hidden information.

This family deliberately has **no one-card-left shout**: hand counts are on-demand
information (the S / Shift+S status keys), so noticing who runs short stays part of the
game for every player, sighted or not — never a reflex race.

### cards.json (shedding)

```jsonc
[
  { "id": "red-5",       "type": "number",       "color": "red", "value": 5, "count": 2, "nameKey": "cards.red_5" },
  { "id": "red-skip",   "type": "skip",         "color": "red", "count": 2, "nameKey": "cards.red_skip" },
  { "id": "green-reverse","type": "reverse",      "color": "green", "count": 2, "nameKey": "cards.green_reverse" },
  { "id": "blue-draw-two",   "type": "drawTwo",      "color": "blue", "count": 2, "nameKey": "cards.blue_draw_two" },
  { "id": "wild",      "type": "wild",         "count": 4, "nameKey": "cards.wild" },
  { "id": "wild-draw-four","type": "wildDrawFour", "count": 4, "nameKey": "cards.wild_draw_four" }
]
```

- `number` `{ color, value }` — matches by colour or on an equal value; scores `value`.
- `skip` `{ color }` — the next player loses their turn.
- `reverse` `{ color }` — the direction flips (with two players it acts as a skip).
- `drawTwo` `{ color }` — the next player draws 2 and loses their turn.
- `wild` — always playable; the player names the colour in force.
- `wildDrawFour` — wild + the next player draws 4 and loses their turn. Legal only while
  the player holds **no card of the colour in force** — the server enforces it, so there
  is no bluffing and no challenge window.
- Action cards also match each other by TYPE (a skip on a skip, across colours).
- `points` (optional, any type) — what the card is worth when the round ends with it still in
  hand (to the round winner under `collect` scoring, against its own holder under `penalty`);
  the default is the classic table: numbers their value, coloured actions 20, wilds 50.
- Colours are package-defined ids; **every colour needs a spoken name** under the
  package's `colors.<id>` i18n key (the wilds name it out loud; validated).
- The round opener flips from the pile until a NUMBER shows (flipped actions slide under
  the pile), so every deck needs at least one number card and two colours.
- A play is announced around the card's name ("Ana juega **un** 7 rojo"), so a deck whose
  names need an article ships it per card — see
  [Naming a thing inside a sentence](#naming-a-thing-inside-a-sentence-key_indefinite).

### manifest sheddingRules

```jsonc
"sheddingRules": {
  "handSize": 7,
  "targetScore": 500,             // 0 = a single round
  "drawnCardPlayable": true,      // the classic "draw one, play it if it fits" pause
  "wildDrawRequiresNoMatch": true,// the honest wild-draw gate (false = always legal)
  "scoring": "collect",           // "collect" = the winner banks the rivals' leftovers and the
                                  // highest score wins; "penalty" = each player banks their own
                                  // and reaching targetScore LOSES, so the lowest score wins
  "allowDoubles": false,          // play several identical number cards in one turn
  "stacking": "none",             // "none" | "sameType" | "cross" — answering a draw card
  "lastCardCall": false,          // declare your last card or be caught
  "lastCardPenalty": 2,           // cards drawn when caught without declaring
  "endMode": "score",             // what ENDS the match: "score" = rounds repeat until someone
                                  // crosses targetScore (the classic); "rounds" = exactly
                                  // `rounds` rounds are played and the best score then wins,
                                  // best being highest under "collect" and lowest under "penalty"
  "rounds": 15                    // rounds played when endMode is "rounds" (at least 1)
}
```

The same fields are the shedding **house-rule codes** a package may expose to the host in
`houseRules[]`, named in camelCase with the family prefix: `sheddingScoring` and
`sheddingStacking` and `sheddingEndMode` (all `"type": "choice"`), `sheddingAllowDoubles` and
`sheddingLastCardCall` (toggles), and `sheddingLastCardPenalty`, `sheddingTargetScore` and
`sheddingRounds` (numbers). A choice rule must declare option ids the
engine accepts and default to one of them — validation rejects the package otherwise, because a
value the engine does not know would be offered, chosen and then silently dropped.

Validation: unique ids, known types, wilds colourless and everything else coloured and
named, at least two colours and one number card, non-negative values/points, a `scoring`,
`stacking` and `endMode` the engine knows, `rounds` of at least 1, and a deck of at least
`players.max × handSize + 1` cards (draws recirculate the buried discards).

### Overridable voice (`game.shedding_*`)

Plays and effects: `shedding_played`, `shedding_color_chosen`, `shedding_reversed`,
`shedding_skipped`, `shedding_drew_penalty` (each with `_self`),
`shedding_penalty_cards` (+`_2`, `_3`, `_4` — the victim's private identities). The draw
flow: `shedding_drew`, `shedding_drew_playable`, `shedding_drew_unplayable`,
`shedding_kept` (+`_self`), `shedding_deck_empty` (+`_self`). Rounds:
`shedding_round_started`, `shedding_round_won` (+`_self`) under `collect` scoring, and under
`penalty` its pair `shedding_round_cleared` (+`_self`, the winner banking nothing) plus one
`shedding_round_banked` (+`_self`) per rival, closing on `shedding_match_lost` (+`_self`).
Refusals:
`shedding_not_playable`, `shedding_wild_needs_no_match`, `shedding_only_drawn`,
`shedding_must_stack` (`shedding_must_stack_count` with the amount), `shedding_bad_color`,
`shedding_pending_decision`, `shedding_nothing_pending`,
`shedding_card_not_in_hand`, `shedding_unknown_card`, `shedding_not_seated`,
`shedding_not_your_turn`, `shedding_game_over`. Surfaces/status:
`shedding_card_drawn`, `shedding_pick_color`, `shedding_status_*`, `shedding_piles_penalty`,
`shedding_draw_penalty`. A line that names keys (`shedding_drew_playable`, `shedding_only_drawn`,
`shedding_pending_decision`) also has a `_touch` wording for phones: override both. Per-card help:
`shedding_help_*` or `<nameKey>_help`.

---

## The exploding family

A `"gameType": "exploding"` package ships **only a deck**. Turn-based
press-your-luck against a shared, **ordered** draw pile: on your turn you may play any number of
action cards and then you **must draw one** to end the turn. Draw a **bomb** you cannot **Defuse**
and you are knocked out — the last player standing wins. The engine plants **one fewer bomb than
there are players**, so everyone eventually explodes but one. Hands and the whole draw-pile ORDER
are hidden; what a peek (See the Future) or a Defuse tuck reveals is a **one-shot private
announcement**, never stored — so a rival never learns the order.

Playing an action does not resolve at once: it opens a real-time **Nope window**
(`nopeWindowMillis`, default 1s; each Nope restarts it) during which anyone holding a **Nope** may
cancel it. An **even** number of Nopes (including zero) leaves the action standing, an **odd**
number cancels it.

### cards.json (exploding)

```jsonc
[
  { "id": "firedamp",        "type": "bomb",      "count": 4, "nameKey": "cards.firedamp" },
  { "id": "cut-fuse", "type": "defuse",    "count": 6, "nameKey": "cards.cut_fuse" },
  { "id": "leave-shaft",   "type": "skip",      "count": 4, "nameKey": "cards.leave_shaft" },
  { "id": "cave-in",     "type": "attack",    "count": 4, "nameKey": "cards.cave_in" },
  { "id": "canary",      "type": "seeFuture", "count": 5, "nameKey": "cards.canary" },
  { "id": "gallery-reshuffle",     "type": "shuffle",   "count": 4, "nameKey": "cards.gallery_reshuffle" },
  { "id": "borrowed-pickaxe","type": "favor",     "count": 4, "nameKey": "cards.borrowed_pickaxe" },
  { "id": "no-way",    "type": "nope",      "count": 5, "nameKey": "cards.no_way" },
  { "id": "mine-rat",         "type": "cat",       "count": 4, "nameKey": "cards.mine_rat" }
]
```

- `bomb` — the danger. **Never** dealt into an opening hand; the engine plants (players − 1) into
  the draw pile. Drawing it knocks you out unless you hold a Defuse.
- `defuse` — cancels a bomb you just drew and lets you tuck it back into the draw pile at a secret
  **depth** of your choice (0 = the top, drawn next). `defusesPerPlayer` are dealt to each hand.
- `skip` — end your turn without drawing.
- `attack` — end your turn without drawing; the next player owes `attackDraws` extra draws.
- `seeFuture` — privately look at the top `seeFutureCount` cards of the draw pile.
- `shuffle` — shuffle the draw pile (erasing any known order).
- `favor` — a chosen player gives you a card. *(Catalog type recognised; play not yet wired.)*
- `nope` — the only **out-of-turn** card: cancels a pending action; a Nope can itself be Noped.
- `cat` — no power alone; two of the **same** cat card are a pair to steal a random card.
  *(Catalog type recognised; play not yet wired.)*
- A card is `{ id, type, count, nameKey, artColor? }` — `artColor` is visual decoration,
  not a rules colour/value axis.

### manifest explodingRules

```jsonc
"explodingRules": {
  "handSize": 7,           // non-bomb, non-defuse cards dealt to each player
  "defusesPerPlayer": 1,   // guaranteed defuses in every opening hand
  "seeFutureCount": 3,     // cards See the Future reveals
  "attackDraws": 2,        // draws an Attack forces on its victim
  "nopeWindowMillis": 1000 // the real-time suspense window before an action resolves
}
```

Validation: unique ids, known types, non-blank names, positive counts, no host house rules yet,
`players.min ≥ 2`, and enough of each ROLE for the largest table — at least (players.max − 1)
bombs, players.max × defusesPerPlayer defuses, and players.max × handSize non-bomb/non-defuse
cards for the opening hands.

### Overridable voice (`game.exploding_*`)

Plays and effects: `exploding_played`, `exploding_played_cat_pair`, `exploding_noped`, `exploding_action_cancelled`,
`exploding_skipped`, `exploding_attacked` (+`_victim`), `exploding_shuffled`, `exploding_drew_bomb_defused`,
`exploding_exploded`, `exploding_again` (each with `_self`). Private lines: `exploding_drew_self`,
`exploding_tucked_self`, `exploding_tucked_top_self`, `exploding_tucked_second_self`, `exploding_future` (+`_2`, `_3`, `_empty`), `exploding_saw_future`,
`exploding_drew`. Opening: `exploding_game_started`. Refusals: `exploding_window_open`,
`exploding_resolve_bomb_first`, `exploding_not_seated`, `exploding_card_not_in_hand`,
`exploding_unknown_card`, `exploding_not_playable`, `exploding_nothing_to_nope`,
`exploding_not_a_nope`, `exploding_no_bomb_pending`. Surfaces/status: `exploding_status_*`,
`exploding_pick_target`, `exploding_pick_target_pair`, `exploding_pick_depth`,
`exploding_depth_*`. Per-card help:
`exploding_help_*` or `<nameKey>_help`. What the table waits for (T): `exploding_favor_waiting`
(+`_self`/`_victim`), `exploding_turn_draws` (+`_self`).

---

## The trivia family

A `"gameType": "trivia"` package is a category quiz on a hub-and-spoke **wheel**.
It reuses the common envelope (identity, `locales`, `i18n/{lang}.json`, `assets/tokens/` — required,
`assets/sounds/` and `help.<lang>.md` — optional) and carries **none** of the property-family
sections. Players are identified by their token and an engine-assigned colour. The family
**supports no bots** (a bot holding the answer card is meaningless), so `players.min` must be
at least 2.

### board.json (trivia)

The board declares the wheel PARAMETERS; the engine builds the node graph from them. Node ids:
`"C"` = centre; `"S{i}.{j}"` = interior square j (`1..spokeLength`, from the centre out) of
spoke i (`0..5`); `"R{k}"` = ring slot k.

```jsonc
{
  "spokeLength": 3,        // interior squares on each spoke, between the centre and its wedge
  "ring": [
    // The outer ring in loop order. Exactly SIX slots must be wedges (category headquarters),
    // one per category (0..5). `category` (0..5) is the question colour a landing asks;
    // `wedge` marks a headquarters (a correct answer there earns that wedge); `rollAgain`
    // marks a free extra roll. Spoke i joins the centre to the i-th wedge slot in ring order.
    { "category": 0, "wedge": true },
    { "category": 1 },
    { "category": 2, "rollAgain": true },
    { "category": 1, "wedge": true }
    // …six wedge slots total, one per category 0..5…
  ]
}
```

Validation: `spokeLength` ≥ 1; the ring has ≥ 6 slots and **exactly six wedges covering
categories 0..5 once each**; every slot category in `0..5`; `answerMode` ∈
{`judge`,`choice`,`typed`}; `judgeMode` ∈ {`rotating`,`fixed`}; and **each shipped locale's
question deck covers every category** (choice mode additionally needs ≥ 2 choices per question).

### questions.&lt;lang&gt;.json (the deck)

The question deck is real content **per locale** (not a translation): one file per language,
resolved once at game start. Each question:

```jsonc
{
  "id": "geo-france",
  "category": 0,               // 0..5, must match a board colour
  "prompt": "What is the capital of France?",
  "answer": "Paris",           // the canonical answer, shown at the reveal
  "accept": ["paris"],         // extra accepted spellings for "typed" mode (normalised)
  "choices": ["Paris", "London", "Madrid", "Rome"],  // "choice" mode; [0] is the correct one
  "difficulty": 1
}
```

Order matters for E2E: the identity shuffle keeps the file order, so the opening questions are
known (reordering breaks `e2e/tests/trivia.spec.ts`).

### manifest triviaRules

```jsonc
"triviaRules": {
  "answerMode": "judge",     // "judge" (written + a human judge, default) | "choice" | "typed"
  "judgeMode": "rotating",   // "rotating" (the next player, default) | "fixed" (host picks at start)
  "exactFinish": true,       // the centre needs an exact count to win
  "centerWild": true,        // landing on the centre without all wedges asks a wild question
  "answerSeconds": 0         // answer-timer earcon countdown; 0 = off
}
```

### Trivia rules the engine implements

- Everyone starts at the **centre**. A roll gives a DISTANCE; the player chooses the landing
  square from the legal options (only the landing matters — the route is irrelevant, and a
  move never immediately backtracks). The centre doubles as a shortcut between spokes.
- Landing asks a question of the square's category. A **correct** answer earns the wedge when
  the square is a headquarters, and grants **another roll**; a **wrong** answer passes the turn.
- **Adjudication:** in `judge` mode the active player writes an answer, the server reads it to
  the table, and the judge — who alone hears the correct answer until the reveal — rules
  yes/no. `choice`/`typed` auto-adjudicate. In `judge`+`fixed` mode the first turn waits on a
  **start-time modal** where the host picks the judge from the human players.
- **Winning:** collect all six wedges, return to the centre and answer a final question.
- The board arrows follow the RADIAL invariant — ↑ toward the centre, ↓ toward the ring, ←/→
  turn — plus `E` (centre) and the colour letters `B/P/Y/R/G/O` (jump to a headquarters).

### Overridable voice (`game.trivia_*`)

The engine speaks neutral lines; a package themes them in its own i18n. In particular the six
category names `game.trivia_cat_a`…`game.trivia_cat_f` (indices 0..5) SHOULD be overridden
with the real category names — they are resolved via `$t` inside the lines below. Overridable
keys (each with its `_self` variant where the actor differs): `trivia_rolled`, `trivia_moved`,
`trivia_moved_wedge`, `trivia_moved_center`, `trivia_roll_again`, `trivia_question`,
`trivia_final`, `trivia_answered`, `trivia_reveal`, `trivia_correct`, `trivia_wrong`,
`trivia_wedge`, `trivia_wedges_complete`, `trivia_won`, plus `trivia_cat_a`…`trivia_cat_f`.

---

## The forbidden-word family

A `"gameType": "forbidden"` package is a spoken game with a distinct role/state model: every
timed turn has a clue-giver, a guesser and a monitor. In the classic seating two equal teams
alternate turns and the monitor comes from the rival team; with **everyone for themselves** the
three roles rotate through the whole table, which is how three players — or any odd table — can
play. The clue-giver and the monitor receive one private card, while the guesser and every
spectator receive no target data. It reuses the common package envelope (identity, locales, tokens,
sounds and guides) and has **no spatial board, hand, `board.json` or `cards.json`**.

Voice chat is deliberately optional. Remote players may opt into Corro's platform voice room; people
playing together in person can leave it off. Corro never records or transcribes speech. The humans
adjudicate the conversation through role-authorized actions.

### words.&lt;lang&gt;.json

Each declared locale ships its own real word deck. As with trivia questions, these are content decks,
not UI translations. The create form defaults the shared word language to the host's interface locale,
but the host can choose another available deck and change it while the game is still waiting. One deck
is then used for the whole match; each player's buttons, help and announcements still use that player's
own interface language.

```jsonc
[
  {
    "id": "lighthouse",                       // stable, language-neutral id
    "target": "lighthouse",                  // word or short phrase to guess
    "forbidden": ["light", "coast", "tower", "sea", "ship"]
  }
]
```

Every locale needs at least eight cards. Within one locale, ids and normalized targets are unique;
each card has 3–8 nonblank, unique forbidden words, none equal to the target. The engine does not
match these words against speech: the opposing monitor reports a violation.

### manifest forbiddenRules

```jsonc
"forbiddenRules": {
  "turnSeconds": 60,       // 5..300, authoritative server clock
  "passesPerTurn": 3,     // 0..10
  "correctPoints": 1,     // 1..10
  "violationPenalty": 1,  // 0..10; scores may fall below zero
  "cycles": 5,            // complete clue-giver rotations before scoring (at least 1)
  "endMode": "rounds",    // what ENDS the match: "rounds" = play `cycles` rotations and the
                          // higher score wins (ties adding a whole rotation); "score" = the
                          // first team to `targetScore` wins, once both have had the same
                          // number of turns — never mid-turn, never one team ahead
  "targetScore": 30,      // points that win when endMode is "score" (at least 1)
  "mode": "teams"         // the seating: "teams" = two equal teams (the classic); "solo" =
                          // everyone for themselves, the three roles rotating through the table
}
```

The house-rule codes this family exposes to the host are `forbiddenMode` (`"type": "choice"`,
values `teams` / `solo`), `forbiddenEndMode` (`"type": "choice"`, values `rounds` / `score`) and
the numbers `forbiddenCycles`, `forbiddenTargetScore` and `forbiddenTurnSeconds`.

Packages declare a player range from 3 up to the engine's table limit of 16 and enough tokens for
`players.max`. The range need not be even. A package that offers `forbiddenMode` has every size in
its range offered by the lobby, and the player count decides the seating: a count that cannot
split into two teams of at least two (three, or any odd table) locks the choice onto everyone for
themselves, with the reason on the locked option; an even count of four or more leaves the choice
to the host. In team play the lobby forces exactly two equal, full teams before starting; everyone
for themselves has no teams to arrange, so the table starts like any other board's. A package that
does not offer `forbiddenMode` is only ever seated in teams, so the lobby offers only its even sizes
of four and up, whatever its minimum says. Bots are not supported in this family.

### Forbidden-word rules the engine implements

- In team play, teams alternate turns. Within the active team, the clue-giver rotates in team
  order and the next teammate is the guesser; the opposing monitor rotates in the rival team's
  order.
- Everyone for themselves: the active player gives the clues, the next seat guesses and the one
  after monitors. Over a complete rotation every player holds every role once. The guesser's
  distance along the table grows by one seat with each rotation (two seats along in the second,
  three in the third, round the table and back to one), and the monitor sits one seat beyond
  that, so the same two players are not paired rotation after rotation. A correct guess
  scores for the clue-giver **and** the guesser; a violation costs the clue-giver alone. Every
  rule below reads "side" for "team": the match is decided and ranked by individual score.
- Only the clue-giver may start the clock. They coordinate readiness through voice chat or in person;
  the engine does not require separate confirmations from the guesser or monitor.
- During the timed phase, only the clue-giver may mark **Correct** or **Pass**; only the monitor may
  report that the clue-giver said the target or a listed **Forbidden word**. Both are the same
  violation action. Every action carries the current card sequence, so simultaneous or repeated
  activation cannot accidentally resolve a newly dealt card.
- Correct adds `correctPoints`, pass changes no score and consumes one of `passesPerTurn`, and a
  violation subtracts `violationPenalty`. Each accepted action deals the next private card without
  restarting the clock.
- The server owns the deadline. At zero it closes the turn, announces the turn result and prepares
  the opposing team. A late player action resolves as timeout, never as a post-deadline score.
- After `cycles` complete rotations, the higher team score wins. A tie adds another **complete**
  rotation for both teams, preserving equal opportunity.
- If a player permanently leaves, their team forfeits because the equal-role rotation can no longer
  continue truthfully; everyone for themselves, the match ends where it stands, the best remaining
  score wins and the one who left finishes last. A temporary disconnection does not retire the seat.

### Hidden information and accessible card surface

Persistence stores the selected word language, the full matching deck and the current card. Every client state is projected:
`target`, `forbiddenWords` and `cardId` reach the clue-giver and monitor **only while the turn is
active**; every other player, the public view, and those same two roles before the clock starts or
after it stops, receive null/empty fields, and nobody receives the remaining deck. Role alone is not
authorisation: a card dealt during the preparing phase would give the clue-giver unlimited time to
plan and the monitor a free reading of the forbidden list.

The client renders the authorized card as one flowing sentence in a protected multiline text box. It
uses `aria-readonly="true"` without native `readonly`: cursor movement, screen-reader reading commands,
selection and copying remain available, while keyboard, `beforeinput`, paste, cut, drop and composition
mutations are blocked. Game shortcuts still work while that box owns focus; plain Enter starts the
clock only when the local player is the clue-giver in the preparing phase, and V reports the target
or a listed word only when the local player is the active monitor. R announces the latest
server-fed remaining time to any player. The countdown is not an ARIA live stream; speech during
play remains audible until someone explicitly asks for the time.

### Overridable voice (`game.forbidden_*`)

Turn preparation and start: `forbidden_turn_preparing`, `forbidden_turn_started` (with `_self`
variants where the listener is the actor). Card outcomes:
`forbidden_correct`, `forbidden_passed`, `forbidden_violation` (with `_self`). Turn/match outcomes:
`forbidden_time_up`, `forbidden_tie_breaker`, `forbidden_team_won`, `forbidden_forfeit`.
Everyone for themselves speaks in names rather than team colours through the `_solo` counterparts
of the same lines: `forbidden_turn_preparing_solo`, `forbidden_turn_started_solo`,
`forbidden_correct_solo` (which also carries `guesserScore`), `forbidden_violation_solo`,
`forbidden_time_up_solo`, `forbidden_tie_breaker_solo`, `forbidden_won_solo` and
`forbidden_forfeit_solo`. Surfaces, roles, status, timer and active-rule text use `forbidden_*`;
shared team names use `team_name` and the engine colour words.

---

## The categories family

A `"gameType": "categories"` package is a simultaneous WRITTEN game with no turn order at all:
one round deals a letter and a list of categories, everybody writes at the same time against an
authoritative clock, and one rotating **judge** — who does not write that round — rules on the
answers afterwards. It reuses the common package envelope (identity, locales, tokens, sounds and
guides) and has **no spatial board, hand, `board.json` or `cards.json`**.

The engine never decides whether an answer is good. It offers the judge two mechanical
observations — whether an answer starts with the round's letter, and which answers coincide — and
the human rules. Blank answers are the one exception: nobody needs a judge to rule on nothing.

### categories.&lt;lang&gt;.json

Each declared locale ships its own real deck: the prompts everyone writes to, and the letters that
can be drawn. Both are language-split CONTENT, not UI translations — the alphabet itself differs by
language. The create form defaults the shared content language to the host's interface locale, but
the host can choose another available deck and change it while the game is still waiting. One deck
is then used for the whole match; each player's buttons, help and announcements still use that
player's own interface language.

```jsonc
{
  "letters": ["A", "B", "C", "D", "E"],       // the letters this language can fairly ask for
  "categories": [
    { "id": "animal", "name": "An animal" }, // stable id, and the prompt the table reads
    { "id": "city", "name": "A city" }
  ]
}
```

Every locale needs at least five letters and at least twice `categoriesPerRound` categories, so a
match does not immediately repeat itself. Within one locale, category ids and normalized names are
unique, and every letter entry is a distinct, nonblank run of letters — a package may declare a
digraph (Spanish `"CH"`, `"LL"`) as one letter and the engine treats it as one.

### manifest categoriesRules

```jsonc
"categoriesRules": {
  "roundSeconds": 120,       // 30..300, authoritative server clock
  "categoriesPerRound": 6,   // 3..12
  "pointsPerAnswer": 1,      // 1..10
  "cycles": 1,               // complete judge rotations before scoring (at least 1)
  "endMode": "rounds",       // "rounds" | "score"
  "targetScore": 30          // points that win when endMode is "score" (at least 1)
}
```

The house-rule codes this family exposes to the host are `categoriesEndMode` (`"type": "choice"`,
values `rounds` / `score`) and the numbers `categoriesPerRound`, `categoriesRoundSeconds`,
`categoriesCycles` and `categoriesTargetScore`.
The bounds above are the engine's, and they are checked against the values the HOST settled on as
well as the manifest's: the lobby form's `min`/`max`/`step` are a courtesy to the person typing.

Packages declare a player range from 3 through 8 and enough tokens for `players.max`. Three is the
floor because a single writer's answer could never coincide with anybody's, which removes half the
game. Bots are not supported in this family.

### Categories rules the engine implements

- The judge rotates in seat order, one round each, and never writes in the round they judge.
- Only the judge starts the clock; they wait for the table to have read the letter and the
  categories. Nobody can write before it runs.
- While it runs, each writer keeps ONE answer per category. The client sends the whole sheet, so
  the command is idempotent and a lost message costs nothing. An answer arriving after the deadline
  does not count: the crossing closes the round instead.
- A writer may finish early. When every writer has, the round moves to review without waiting the
  clock out.
- At review the engine marks each answer with its two hints and rejects the blanks, then the judge
  rules one category at a time. Every written answer needs a verdict — `accepted`, `rejected` or
  `duplicate` — and a ruling that leaves one out is refused rather than silently costing a point.
- Each accepted answer scores `pointsPerAnswer`; rejected and duplicate answers score nothing.
- The match is decided only at the end of a complete judge rotation, whichever ending is in force:
  after `cycles` rotations under `"rounds"`, or on the first rotation whose leader has reached
  `targetScore` under `"score"`. Mid-rotation one player has always written more rounds than
  another — the judge does not write — so calling it there would reward turns, not answers. A tie
  adds another **complete** rotation, so every player still judges the same number of times.
- If the judge permanently leaves mid-round, the round restarts under the next judge: the answers
  were written for a table that no longer exists. If a writer leaves, their answers leave with them.
  Below three players the match ends and the leader takes it. A temporary disconnection retires
  nobody.

### Hidden information and accessible written surface

Persistence stores the selected content language, the full shuffled deck and every answer. Every
client state is projected: while the round is being written, an answer reaches its own writer and
nobody else — not a rival, not the judge, not the public view — and no one receives the undealt
deck. Once the review opens the answers become the shared subject of the table and everyone sees
them all, which is exactly when they are read out and ruled on.

The client renders the writer's sheet as one labelled text box per category. Enter walks to the next
category and, from the last one, FOCUSES the finish button rather than pressing it. Answers save as
they are typed (debounced, and immediately in the closing seconds), so nothing is submitted by hand
and a clock that runs out costs at most a word. The surface's letter shortcuts never fire from a
field somebody could be typing in.

The review is a roving list: each answer is a single focus stop whose label reads as one sentence —
who wrote it, what they wrote, and the two hints in words — and the judge's rows carry the three
verdicts as a toolbar (Right enters, Left leaves). The verdict in force is announced as pressed
state, never by colour alone. Each category opens pre-filled with the hints, so agreeing with all of
them is one confirmation. R announces the latest server-fed remaining time to any player; the
countdown is not an ARIA live stream.

### Overridable voice (`game.categories_*`)

Round preparation and start: `categories_round_preparing`, `categories_round_started` (with `_self`
variants where the listener is the actor). Writing: `categories_writer_finished` (`_self`),
`categories_all_finished`, `categories_time_up`. Review: `categories_review_prompt` (`_self`),
`categories_prompt_ruled`, and the private per-writer lines `categories_answer_accepted`,
`categories_answer_duplicate` and `categories_answer_rejected`. Round and match outcomes:
`categories_round_scored` (`_self`), `categories_tie_breaker`, `categories_final_score` (`_self`),
`categories_judge_left`, `categories_abandoned`. Surfaces, roles, status, verdicts, timer and
active-rule text use `categories_*`.

---

## The chess family

A `"gameType": "chess"` package is a match of standard chess between two players, or between one
player and a bot. The moves are the laws of chess and are **not configurable**, so there is no
`board.json`, no `cards.json` and no content file of any other kind. What a package owns is
everything around the board: its names, bot names, sounds, F1 guides, and any engine
line it wants to say differently.

The board pieces are drawn by the engine and named by the engine's own translations. So is what
stands for a player: nobody chooses a token, and each name carries a white king, a black king, or one
of both colours while they are still to be drawn. A chess package that declares `tokens` is
rejected.

### manifest chessRules

```jsonc
"chessRules": {
  "white": "random",      // "random" | "host" | "guest": who plays White, and so moves first
  "clock": "none",        // "none" | "3+2" | "5+3" | "10+5" | "15+10" | "30+20" | "custom"
  "clockMinutes": 10,     // custom: minutes for each player, 1..180
  "clockIncrement": 5     // custom: seconds each player gains after every move, 0..60
}
```

`guest` is the host's opponent. In a clock such as `5+3`, the first number is the minutes each player
has and the second the seconds added after each move. The section and each of its fields are optional,
with the defaults above.

The family exposes four house-rule codes to the host. `chessWhite` is a choice between those same
three values:

```jsonc
"houseRules": [
  {
    "id": "chessWhite", "type": "choice", "default": "random", "editableByHost": true,
    "nameKey": "rules.chessWhite",
    "options": [
      { "id": "random", "nameKey": "rules.chessWhiteRandom" },
      { "id": "host",   "nameKey": "rules.chessWhiteHost" },
      { "id": "guest",  "nameKey": "rules.chessWhiteGuest" }
    ]
  }
]
```

When the package offers this rule, the create form asks it as the host's own colour (White, Black or
at random) and does not repeat it among the rules. Whoever joins is told the colour that is left. The
rule keeps its own wording at the table, where the host may change it between matches. When the
package does not offer it, `chessRules.white` decides and nothing is asked.

`chessClock` is a choice with the values of `clock`; offer as many of them as you like.
`chessClockMinutes` and `chessClockIncrement` are numbers that only count with the `custom` option, so
declare them with `"showWhen": { "rule": "chessClock", "is": "custom" }`.

`players.min` and `players.max` must both be 2. The validator rejects
any other player range, an unknown rule code, an unknown `white` or `clock` value and numbers out of
range.

### Chess rules the engine implements

- Every legal move, including castling, en passant and promotion to a queen, rook, bishop or
  knight. The server decides legality and publishes the legal moves; a move chosen over an older
  position is refused rather than reinterpreted on the current one.
- Checkmate wins. Stalemate, insufficient material, the third appearance of a position and fifty
  moves each with no capture and no pawn move end the match as a draw **by themselves**: nobody has
  to claim them.
- Either player may offer a draw. The rival accepts it, declines it, or declines it by moving; two
  offers that cross agree the draw. The same player cannot offer again until they have made
  another move.
- Leaving the match is resigning it: the shared retirement flow gives the opponent the win.
- With a clock, each side's time runs only during its own turn, and starts once **both** sides have
  made a move. Whoever runs out of time loses, unless no sequence of legal moves could let the
  opponent give mate, judged by the pieces each side has left: then it is a draw. A move that reaches
  the server after the deadline is too late. The clock keeps running while a player is disconnected, but
  not while the server itself is down.

### Bots and their strength

The host chooses each bot's strength when adding it to the table: an ELO rating from 400 to 3190 in
steps of 10, 1200 by default. It belongs to the bot's seat and not to the package, so there is
nothing to declare for it. From 1320 upwards it is the calibrated range of the chess engine that
plays; **below 1320 the strength is an approximation**, and a guide that mentions the numbers
should say so. `botNames` works as in every other family.

### Overridable voice (`game.chess_*`)

Moves: `chess_moved`, `chess_captured`, `chess_captured_en_passant`, `chess_promoted`,
`chess_captured_and_promoted`, `chess_castled_short`, `chess_castled_long` and `chess_check`. Draw
offers and resignation: `chess_draw_offered`, `chess_draw_declined`, `chess_resigned`. Each of these
has a `_self` variant for the listener who acts (or, for `chess_check`, is in check). Endings:
`chess_checkmate`, `chess_draw_stalemate`, `chess_draw_repetition`, `chess_draw_fifty_moves`,
`chess_draw_insufficient_material`, `chess_draw_agreement`, `chess_draw_timeout` and `chess_timeout`,
which also has a `_self`. `chess_clock_started` says that the clocks are running.

The move lines receive `{{player}}`, `{{from}}` and `{{to}}`, and nest the piece as
`$t({{piece}})`, `$t({{captured}})` and `$t({{promotion}})`: the piece arrives as a translation key
because its article and gender belong to each language. Renaming the pieces therefore means
overriding `chess_the_pawn`, `chess_the_knight`, `chess_the_bishop`, `chess_the_rook`,
`chess_the_queen` and `chess_the_king`, and the indefinite `chess_a_knight`, `chess_a_bishop`,
`chess_a_rook` and `chess_a_queen` that a promoted pawn becomes.

---

## Design notes

- **No brands in the engine**: the engine knows no game-specific terms; everything comes
  from the package (names, terminology, currency, buildings, sounds, announcements).
- **Channel parity**: every name/text feeds both the visual layer and the screen reader;
  `group.color` is a visual aid only (the accessible identity is the group's name + its
  keyboard shortcut).
- **Validation**: uploaded packages run through the package validator (a supported
  `gameType`, tokens present and drawable (absent in chess), every referenced i18n key resolvable
  somewhere, ownable/tax squares named, deck references valid…). Invalid packages are
  rejected with actionable messages.
