# The server (backend)

.NET 10, C#. The server is **authoritative**: it holds the real state, runs the rules,
narrates the game, hides secrets, persists everything, and drives the bots. The client
only displays what the server sends.

## The command pipeline

Everything a player does is a **command**, handled the same way:

```
client → SignalR hub → CommandDispatcher → ICommandHandler → rulebook → announce + new state
```

1. **The SignalR hub** (`server/Hubs/GameHub.*.cs`, partial classes) exposes **one** in-game
   method, `ExecuteCommand(GameCommand)`. `GameCommand` is **polymorphic on the wire**: its
   `[JsonDerivedType]` list (in `server/Models/Commands.cs`) maps each discriminator —
   `"ROLL_DICE"`, `"SHEDDING_PLAY"` — to a concrete record, and that list is the **wire
   allowlist**. Commands only the server may raise (the timer-driven `END_AUCTION`,
   `EXPLODING_RESOLVE_WINDOW` and `FORBIDDEN_EXPIRE_TURN`, issued by `GameSessionRegistry`)
   are deliberately absent, so a client cannot forge one however it shapes the payload.
   `ExecuteCommand` does auth, the caller-identity check (`command.PlayerId` must be the
   authenticated player), game lookup, response routing and cleanup — once, for everything.
2. **`CommandDispatcher`** routes a command to its handler by type (no reflection), but
   first runs the **turn guard** (a turn-bound command from anyone but the current player is
   rejected `NOT_YOUR_TURN`) and then the **freeze guards** — while a trade, an auction or a
   Bus choice is pending, only the commands that resolve it (plus read-only queries) may
   mutate. All are pure static methods, unit-tested without a dispatcher.
3. **An `ICommandHandler<TCommand>`** (e.g. `SheddingPlayHandler`) is the thin flow layer:
   it validates the player, calls the rulebook, and **owns the spoken voice** for the
   outcome (see [accessibility.md](accessibility.md)). Handlers emit announcements and
   state changes; they don't contain the rules themselves. Most derive from
   `PlayerCommandHandler<TCommand>`, which resolves the acting player (or returns
   `PLAYER_NOT_FOUND`) so the handler is left with "delegate to the flow, shape the response".

At command completion, `GameService` flushes the ordered `GameEvents` batch before the Hub
sends `GameStateChanged`. A handler cannot push an ordinary state snapshot through
`IGamePresenter`; the only mid-command state path is `CheckpointTurnSegmentAsync`, which
itself flushes that segment's events first. This structural rule keeps every family on the
same narration-before-repaint contract.

## Rulebooks — the rules, pure

The actual game logic lives in **rulebooks** (`server/Services/Rules/`): `CorroRulebook`
(the property family, split into partials) and one per card/board family
(`RaceRulebook`, `TrackRulebook`, `JourneyRulebook`, `AssemblyRulebook`, `DraftRulebook`,
`SheddingRulebook`). They are **pure**: no I/O, no announcements, no transport, and
**randomness is injected** (an `IRandomSource`, so the E2E environment can script a
deterministic "identity shuffle"). This purity is why they're cheap to unit-test
exhaustively — most of `server.tests/` is rulebook tests.

The split is deliberate: the **rulebook** decides *what happens*; the **handler** decides
*what is said and sent*. A rulebook returns a result record ("this attack destroyed the
piece; the winning line is X"); the handler turns that into announcements.

## The game-family registry

Genres are **families** (full treatment in [game-families.md](game-families.md)). The
registry is the one place they're enumerated:

- **`IGameFamily`** — the contract each family implements: load its package definition,
  validate it, create the initial game, build its runtime, process a dice roll (or refuse
  it), whether it has hidden information, how to project state per player, and how to fold
  a seat when a player leaves.
- **`GameFamilies.All`** — the list. The package loader, the content validator, game
  start/restore and the dice dispatch all ask the registry, so **adding a family is
  writing one class and registering it**, not editing those call sites.

  ## Package assets

  `CorroPackageLoader` resolves asset conventions before family validation. Required
  `assets/tokens/<id>.svg` and optional `assets/cards/<card-id>.svg` are parsed as XML with external entities
  and DTDs disabled and rebuilt by `SvgArtSanitizer` into a closed drawing subset (eight shape
  elements, hexadecimal or `currentColor` paint, numeric transforms); anything outside it rejects
  the package by name. Card art additionally requires a 64×64 viewBox, a matching card id and
  per-file/package size limits; a token's square viewBox is rescaled onto 24×24. Invalid or
  orphaned files reject the package; a genuinely absent card file remains `Svg = null` and selects
  the client fallback.

  The resolved drawing rides in the relevant token/card definition, so folder packages,
  uploaded archives, persisted games and restored games follow one path. `PackageSummary` exposes
  `cardIllustrations` through `corro-package inspect`. Sounds differ because binary audio is served
  through the sound-pack provider instead of being embedded in game state.

## Hidden information

The single most important server responsibility for a card game. The full `GameState` is
authoritative and holds *everyone's* hands and the pile order — but a client must never
receive a rival's secrets. So:

- A family that hides information sets `HasHiddenInformation` and implements
  **`ProjectFor(state, playerId)`**: it returns the view *that player* may see — their own
  hand stays; every rival's hand collapses to a count; the draw pile becomes a count; a
  pending secret pick is stripped. A `null` playerId yields the **public** view (for an
  unauthenticated connection or a lobby payload).
- **`GameStateFanout`** plans a **per-connection** send: each player's socket gets *their*
  projection. There is exactly one state-send path, so no code can accidentally broadcast
  the full state.
- **Persistence always stores the full state**; projection is a wire-only concern.

Because this is the highest-stakes code (a bug leaks secrets), each family's projection is
written and tested on its own — see [game-families.md](game-families.md) for why they are
*not* merged into one generic projector.

## Match content — told once, not with every move

Most of a `GameState` never changes while a match runs: the board, the card catalogue with
its art, the rules in effect, the package's names and tokens. That is the match's
**content** (`MatchContent`, `server/Models/MatchContent.cs`), and it used to be resent
with every state — over 100 KB per move on the largest deck. The server still holds one
complete `GameState` in memory, so no rulebook, family or bot knows about the split; it
exists only where a state is serialised.

- **`MatchContentSplit.ForWire()`** is the last step before a state leaves the server, after
  `ProjectFor`: it takes every content member out and, for a board with squares, adds
  `squareStates` — only the squares something has happened to (owner, buildings, mortgage),
  by position. The three places that send a state (`GameSessionRegistry.SendStateToClientsAsync`,
  `GameStateFanout`, the rejoin in `JoinGameWithAuth`) all go through it. A bot's view is the
  projection alone and keeps everything.
- Every state carries **`contentId`**, minted when the match starts
  (`GameService.InitializeFromDefinitionAsync`). It is a fresh id, never a hash: a rematch
  differs in language, house rules and shuffles, and must never be read with the last
  match's content. A saved state without one is not restored (`GAME_RESTORE_FAILED`).
- The content reaches a seat in two ways. **Pushed**: `MatchContent` to the game group when
  the match starts, immediately before its first `GameStateChanged`. **Pulled**: the hub
  method `GetMatchContent()`, which a client calls when a state names content it does not
  hold — a page loaded mid-match, a seat claimed on another device, a missed start. It takes
  no game id, answers only a connection that proved a seat, and answers `null` when no match
  is running. Nothing is pushed on a rejoin, so a reconnect with the content already held
  costs no content bytes.
- Content is the same for every seat and is never projected. The four members that are
  content but secret (`PackageCards`, `TriviaDeck`, `ForbiddenDeck`, `CategoryDeck`) are
  not part of `MatchContent`; each family's `ProjectFor` removes its own.
- `MatchContentTests` classifies every `GameState` member by reflection, so a new one cannot
  be resent on every move, or left out, by accident; it also serialises every package on
  disk and plays real matches with bots to prove the content never changes mid-match.

## Leaving a game

Leaving the game runs the shared bankruptcy/retirement flow, which speaks a
**per-family** line (only the property family forfeits an estate; everyone else "retires")
and then calls the family's **`OnPlayerRetiredAsync`** *before* the turn passes, so the
family can fold the seat: move the leaver's cards somewhere sensible (so the game doesn't
stall on a ghost that never acts), clear any window waiting on them, and — for the
simultaneous or direction-aware families — hand the turn to the correct next player.

Three rules of that flow hold for every family:

- **No freeze refuses it.** The hub removes the seat whatever the dispatcher answers, so an open
  trade, auction or choice lets it through, and what waited for the leaver is dropped.
- **Only somebody still playing takes a place.** A player already knocked out, or already home,
  keeps the place they had, and the turn does not move.
- **"In play" means `Active` and not gone**, so the last one standing wins even when the rivals
  were knocked out rather than left.

## Persistence

- A game's `GameState` is written to **Cosmos DB** as JSON via
  `SystemTextJsonCosmosSerializer` (camelCase, ignore-nulls). Writes go through
  **`GameStatePersister`**, a background, coalescing writer that took persistence off the
  awaited command path (latest-wins, never overlapping).
- **Restore** adopts the saved snapshot verbatim (positions, money, hands, piles, current
  turn) — it does not replay or reset. A package game re-attaches its rules on restore.
- Uploaded packages persist to **Blob**; shipped packages re-stage from disk by id.
- Game-over, host deletion and retention all use `GameSessionRegistry.DeleteGameAsync`:
  it stops live work, drains the coalescing persister, deletes Cosmos, then deletes the
  uploaded blob only if no other game still references it. Deleting Cosmos first avoids a
  restorable document pointing at a package that has already disappeared.
- `GameRetentionWorker` catches up at process startup and runs daily at 03:00 UTC. A game
  is eligible after 30 complete days without a persisted update, not merely 30 days after
  creation; any game still active in this process is skipped. The same pass removes uploaded
  blobs that have themselves been unreferenced for 30 days, including abandoned uploads and
  retries after transient Blob Storage failures.
- `GameDocument.Sanitized()` is the copy that rides in a lobby payload. It carries no
  running match at all (a seat is sent that as `GameStateChanged`, projected for it), and
  the last match as its public view without the match content — the same "never leak
  secrets" discipline as the live wire.
- **A lookup that crosses partitions never reads a whole document.** Each game is its own
  partition, so finding a table by invite code, by re-entry code, by the account seated at it
  or by who it invited is a cross-partition query, and a game document carries the running
  match, the previous one, the chat and the deck memory. Those four lookups
  (`GetByInviteCodeAsync`, `GetByRejoinCodeAsync`, `GetGamesForUserAsync`,
  `GetTablesInvitingUserAsync`) answer with a **`TableSummary`**: the fields a lobby row or a
  join preview reads, selected in Cosmos by the one
  `CosmosGameRepository.TableSummaryProjection`. It has no member for the match, the chat or
  a seat's credentials, so a caller cannot come to depend on them; the re-entry lookup names
  the seat the code opens by its id instead of returning the code. Of the match a summary
  keeps only each player's id and token, which is all a family needs to name a seat
  (`ITableSeating`, answered by a document and by its summary alike).
- **Whoever goes on to change the table loads it by id.** Claiming a seat with a re-entry
  code and moving an account's seats to another account find the table through a summary and
  then read the stored document from its own partition, since they write it back. The
  retention scan asks only for ids (`GetGameIdsLastUpdatedBeforeAsync`) for the same reason:
  it re-reads each candidate before deleting it.
- `InMemoryGameRepository` answers those lookups with `TableSummary.Of(document)`, and the
  emulator tests compare what Cosmos projects against exactly that, so a field added to the
  summary and forgotten in the projection fails `CosmosGameRepositoryIntegrationTests`.

## Bots

Bots live **outside the engine** (`server/Services/Bots/`). `BotDriver` watches a live
game and, when a bot owns the next decision, runs its policy's command through the **exact
same pipeline** a human's command takes. An `IBotPolicy` is a **pure decision function**
over the bot's *projected* view — so a bot can't peek at hidden information any more than a
human can, and it automatically honours whatever rules the package configured. The engine
never knows bots exist.

A policy may also need an outside program and real time, as chess does. It then implements
`DecideAsync` and keeps the pure `Decide` as its fallback. The driver guarantees the rest:
**one decision in flight per game** (an event that arrives meanwhile only causes one more look
afterwards), thinking time counted as part of the bot's pause, a decision dropped when the
position moved on (`StillApplies`) and taken again within the same pause, the search cancelled
when the match ends, and two retries after a failure before waiting for the next event.

`IBotPolicy.Strength` is the ELO range a family's bots can be given. It travels to the lobby as
`PackageUploadResponse.botStrength`; `AddBot` checks the host's choice against it and stores it in
the seat (`LobbyPlayer.BotElo`, then `Player.BotElo`). `IsReadyAsync` lets a policy refuse to be
seated when this server lacks what it needs (`BOT_ENGINE_UNAVAILABLE`).

### The chess engine

`server/Services/Chess/` runs [Stockfish](https://stockfishchess.org/) as a **separate process**
over UCI. One process serves every table: it starts with the first question, answers one at a
time, runs below normal priority and stops after ten idle minutes. A crash or a hang costs one
restart; if that fails too, `ChessBotPolicy` plays a simple move of its own, so a match never
stalls. From 1320 ELO up the strength is Stockfish's own (`UCI_Elo`); below that `ChessStrength`
approximates one by drawing among the scored legal moves, and its comment explains how that was
measured and how uncertain it is.

The binary is looked for in the configured path, in `Engines/stockfish/` beside the application,
in `.stockfish/` at the repository root (development only) and in the `PATH`. The `ChessEngine`
configuration section holds `Path`, `MoveTimeMs` (700), `SearchTimeoutMs`, `StartTimeoutMs` and
`IdleMinutes` (negative never stops it). The E2E environment replaces the engine with `ScriptedChessEngine`: queue its
replies with `POST /e2e/chess/moves`, read the last question from `GET /e2e/chess/last-request`,
set up a position with `POST /e2e/games/{id}/chess/position` and leave a timed match short of time
with `POST /e2e/games/{id}/chess/clock`.

## Testing the server

`server.tests/` (xUnit): rulebooks (the bulk), family registry contracts, turn flows
(asserting the announced voice via a fake announcer), bots, package loading/validation,
persistence round-trips, and restore. Integration tests against the Cosmos/Blob emulators
skip when the emulators are down, and the real-engine chess tests when Stockfish is missing. CI
installs all of them and sets `CORRO_REQUIRE_EMULATORS=1` and `CORRO_REQUIRE_STOCKFISH=1`, which
turn their absence into a failure.
