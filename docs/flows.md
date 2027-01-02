# End-to-end flows

Concrete walkthroughs — follow one event from a keypress to the screen reader. These tie
together [client.md](client.md), [server.md](server.md) and
[accessibility.md](accessibility.md). Module names are signposts, not exhaustive.

## 1. Playing a card (shedding)

You are in a match-and-discard game, focused on a card in your hand, and you press **Enter**.

**Client — resolve the intent**
1. `handPanel` sees Enter on the focused card and calls the family's `onPlay`.
2. `sheddingBoard.playCard(card)` checks it's your turn locally (a fast, spoken refusal if
   not — the server would reject it anyway) and, for a wild, opens the colour picker.
3. It calls `gameManager.sheddingPlay(instanceId, chosenColor)`, which via `send` resolves
   your player id, guards the turn and stamps the id onto the command
   `{ $type: 'SHEDDING_PLAY', instanceId, chosenColor, … }`. That goes to
   `gameClient.executeCommand(...)` — the single `invoke("ExecuteCommand", …)` every action
   in the game shares.

**Server — decide and narrate**
4. `GameHub.ExecuteCommand` receives it: System.Text.Json materializes the `"SHEDDING_PLAY"`
   discriminator into a `SheddingPlayCommand` (only types on `GameCommand`'s derived-type
   allowlist can be built at all), the caller-identity check confirms the command names *you*,
   and it goes to the game service.
5. `CommandDispatcher` runs the **turn guard** (are you the current player?) and the trade
   guard, then routes to `SheddingPlayHandler`.
6. The handler calls the **pure** `SheddingRulebook.Play(...)`, which mutates the
   authoritative state (card to the discards, colour in force, skip/reverse/draw effects,
   round-won?) and returns a result record. **No I/O, no voice** — that's the handler's
   job.
7. The handler **announces**: `context.Announce("game.shedding_played", { card, actorId })`
   — because `actorId` is present, the announcer sends `game.shedding_played_self` to *you*
   and `game.shedding_played` to everyone else. A penalty's drawn cards go **ToPlayer** to
   the victim only (their identity is secret). Then it advances the turn (direction-aware)
   and announces `game.turn_of`.

**Server — send state, hiding secrets**
8. The service flushes the personalized announcement batch, then the Hub raises "state
   changed". `GameStateFanout` computes, **per connection**, that player's `ProjectFor`
   view (your hand stays; rivals' hands and the pile become counts), takes the match content
   out of it (`ForWire()` — the deck catalogue and rules were sent once, see
   [server.md](server.md#match-content--told-once-not-with-every-move)) and sends each
   socket its own view.

**Client — render and speak**
9. The state arrives without the match's content, which was sent once at the start; the
   client completes it first (see [client.md](client.md#receiving-info-state-in)). Then the
   announcement batch is rendered by i18next into the player's language and sent to a
   visual toast and **ARIA live region**, while `soundEvents` fires the matching earcon. If
   the paired state changes the local hand, that live write also arms a brief hand-update
   lead.
10. The client stores the paired state and repaints the active surface (the hand list + the
    aria-hidden table echo). Only the hand rows wait for the lead; focus stays on the actual
    card throughout. Its later replacement/position speech therefore follows the action
    sentence instead of preceding it.

The whole loop is server-authoritative: your browser never decided anything, it asked and
displayed. The E2E test `e2e/tests/shedding.spec.ts` drives exactly this with two real
browsers and asserts on what the aria-live regions said.

## 2. The draw-and-decide pause (a mid-turn server pause)

Some turns pause on a choice. In shedding, drawing a playable card:

1. You press **Space** → `gameManager.sheddingDraw` → `SheddingDraw` command.
2. The rulebook draws a card. If it's playable and the rules allow it, the server records a
   **`PendingDrawnPlay`** (private — projected away from rivals), whispers the drawn card's
   identity **ToPlayer**, and returns `TurnEnded: false` — the game now waits on you.
3. Your client shows the drawn card announcing itself ("just drawn"); Enter plays it, Space
   keeps it (`SheddingKeep`) and passes the turn.

The same shape powers race's "which piece moves?" choice. A pause is just state (`Pending…`)
the client re-opens, so a reconnect resumes it.

Journey's **coup fourré** is the opposite: nobody is asked. Every attack that an unseen immunity
could answer leaves an `OpenAttack` in the state, with public facts only, until the next draw.
`JourneyCoup` is not turn-bound, and the handler checks that the attack is still open and hit the
player's seat. When the next to draw is not the only one who could answer, the turn is held for
`coupWindowMillis` first. That is a family `ReactionWindow`, timed by the same service as the
Nope of the exploding games, and equal whether or not anybody holds the immunity.

## 3. A simultaneous draft turn

Draft has **no turn** — `CurrentTurn` stays null all game:

1. Every player secretly picks a card (`DraftPick`, not turn-bound). The server marks the
   seat "has picked" (public) but keeps *what* they picked secret (projected away).
2. When the **last** seat commits, the server itself runs the reveal: every pick lands at
   once, the hands rotate one seat left, and (when hands run out) the round is scored — all
   narrated in order.

So "the server resolves when everyone has acted" replaces "the server waits for the current
player". The bot needs no turn either: it acts whenever it holds cards and hasn't picked.

## 4. A bot's turn

Bots are outside the engine:

1. `BotDriver` observes the state-changed event. When a bot owns the next decision, it
   takes the bot's **projected** view (no peeking) and asks the `IBotPolicy` for a command.
2. It runs that command through **`IGameService.ExecuteCommandAsync`** — the *same*
   pipeline a human's command takes (same guards, same announcements, same persistence) —
   then broadcasts the new state.
3. One action per pass; the resulting state change schedules the next. A pass that throws or
   whose command is rejected is logged and tried twice more, then left until something else
   happens, so there are no hot loops.
4. A bot that needs time (chess asks an external engine) thinks **during** the pause that every
   bot makes before acting. Nothing starts a second search meanwhile, and a decision that no
   longer fits the position is dropped and taken again.

`e2e/tests/*-bot.spec.ts` proves a human-vs-bot game end to end.

## 5. Starting a game (lobby → board)

1. In the lobby, the host picks a package; the server stages it and validates it (a
   supported family, tokens present and drawable (absent in chess), every referenced i18n key resolvable,
   the deck/board well-formed).
2. On start, the game's **family** builds the initial state (`CreateGame`): deal hands or
   place pieces, set the first turn, and optionally announce an opening line
   (`PostStartAsync`). The service adopts that state and broadcasts it (projected).
3. Every client navigates to the board and builds its family view lazily on the first
   state it receives.
4. That navigation is a **handover**, and each page says so (`DeclareHandoff`) before
   leaving. Without the warning, the waiting room's dying connection and the board's new
   one read as a drop plus a reconnection, so the table heard a player leave and that
   player heard "you have reconnected" seconds into a game nobody had left. The warning
   covers exactly one connection's death; a genuine drop, which announces nothing, still
   marks the player away.

## 6. Ending a game (the table stays)

1. The rulebook sets `GameState.IsGameOver`; the final state is broadcast and the client
   shows the end screen from it.
2. The match is then **retired, not deleted** (see [tables.md](tables.md)): clocks stopped,
   service dropped, the final snapshot moved from `gameState` to `lastMatch`, the match's
   stored content removed, the status back to waiting, and `MatchEnded` broadcast to everyone
   in the game.
3. The package and the voice room survive, because both belong to the table rather than to
   the match that just ended. Deleting a table — the host's action or the retention sweep —
   is what still releases them.
4. Closing the end screen hands the page to the **table view**: same document, so the chat
   and voice panels are never remounted and a conversation carries straight on. The host
   starts the next match from there; everyone's page swaps back to the board, with no
   navigation anywhere in the round trip.

## 7. Reconnect / server restart

A connection that drops is retried at once and then every two seconds, for as long as the page is
open (`reconnectPolicy` in `gameClient.ts`), and each success re-joins the table by itself: the
fresh state names the content the page still holds, so no content is sent again. A
connection that dies without closing is noticed after 15 seconds of silence; the server pings every
5. An action caught in between is never sent again on its own: the player is told it may not have
arrived.

After a server restart:

1. What the match is played with is stored once, when it starts, as its own item beside
   the table. The match's state is then persisted to Cosmos as you play, without that
   content (via the background `GameStatePersister`).
2. After a restart, the first seat to return brings the match back: the stored state and
   the stored content that names the same `contentId` are put back together and
   `RestoreGameAsync` **adopts the result verbatim** — no reset, no replay — and re-attaches
   the package's rules. Play resumes exactly where it was, including any pending pause. If
   the match cannot be put back together (its content is missing or belongs to another
   match, for instance), nothing is made up in its place: the match is ended, the table
   returns to rest with everyone still seated, and each human seat is shown once a dialog
   saying so, which they close ([tables.md](tables.md#a-match-that-was-lost)).
3. A player rejoins with a re-entry code and receives *their* projection of the restored
   state, without the match content: a client that does not hold the content the state
   names asks for it with `GetMatchContent()`. `CardFamilyPersistenceTests` guards that a
   card game's hidden-info state survives this round-trip unchanged, and
   `MatchContentPersistenceTests` restarts a real match of every family from the store.
