# Tables

A **table** is the group of people, and it outlives the games they play. A **match** is one
game, and it is disposable. Until now Corro had only the second: the last roll of a game
deleted everything the group had built — the chat, the seats, the invite code, the voice
room — and playing again meant starting from an empty form.

This document is the design being implemented, its reasoning, and what is deliberately left
for later. It is meant to be argued with.

## The decision that orders everything

**The id that already exists IS the table.** What had to become disposable is the match.

Everything durable already hangs off `gameId`: the invite code, each player's re-entry code,
the SignalR group, the LiveKit room name, the chat history, the `corro_games` entry in every
browser, the retention sweep and the Cosmos partition. Reading that id as the table's makes
almost all of it correct by construction:

- a `?gameId=` someone bookmarked still resolves — now to the table;
- **the voice room keeps its name across matches**, so a conversation is not cut in half by a
  game ending;
- the chat is already stored *outside* `GameState` (so state broadcasts don't re-send it),
  which means it was already table-scoped and nobody had noticed;
- re-entry codes now recover *your seat at the table*, which is strictly better and needed no
  change at all.

The alternative — minting a new table id and leaving `gameId` to the match — would have meant
re-pointing every one of those, migrating saved sessions, and breaking links people had
already shared. Same concept, all of the cost.

## What a match end does now

`CleanupIfGameOverAsync` used to delete the document. It now **retires the match**:

1. the clocks stop and the in-memory game service is dropped and ended;
2. the persister is flushed and removed, so a late snapshot cannot put the finished match
   back as if it were still running;
3. the final snapshot **moves** from `gameState` to `lastMatch` — the result outlives the game
   that produced it, at roughly no cost in document size, and it is the same shape the end
   screen is already built from. Like the running match it is stored without what it was
   played with, and that stored content is then removed: nothing reads it once the match is
   over ([server.md](server.md#persistence));
4. the status returns to `WaitingForPlayers` — the state the rest of the system already reads
   as "at the table" (an authenticated rejoin gets the lobby state, the saved-games list
   resumes to the waiting room rather than to a board);
5. `MatchEnded` is broadcast, because whoever was not looking at the board should not have to
   infer it from state that stops arriving.

The package is **not** released and the voice room is **not** deleted: the board a table just
played is the one it is most likely to play again, and the conversation belongs to the table.

Deletion is now what happens to a **table**: the host's own action, or the retention sweep
(unchanged — it keys on `lastUpdated`, which a retirement bumps).

## A match that was lost

A table whose document says a match is running, on a server that holds none, gets its match
back from storage when the first seat returns ([server.md](server.md#persistence)). When what
is stored cannot be played on again (no state, no content, content of another match, the two
not fitting together), that match is over, and it is treated as such rather than leaving the
table unusable for ever:

1. `GameSessionRegistry.AbandonStoredMatchAsync` puts the table back to rest through the same
   path a finished match takes (`PutAwayMatchAsync`): the status returns to
   `WaitingForPlayers`, `gameState` is cleared, the content item is removed, everyone connected
   moves to the waiting-room group and `MatchEnded` is broadcast.
2. What differs from a finished match: there is no result, so `lastMatch` is cleared;
   `matchesPlayed` is not counted up; the deck memory is left as it was. Seats (bots
   included), host, chat, invite code, package, house rules and voice room all stay.
3. The document gets `interruptedMatch: { id, atUtc, pendingFor }`. `pendingFor` is the seat
   ids of the HUMAN players at that moment: who still owes closing the notice, rather than who
   has closed it, so a seat taken afterwards and a bot are never asked. A table of bots alone
   gets no marker.

The marker travels on every sanitized table document (`LobbyState`, `MatchEnded`,
`LobbyUpdated`, `GameStarted`); seat ids are public at a table, so it is sent as stored. The
client shows a native dialog to a seat listed in `pendingFor`, and on closing it calls the hub
method `AcknowledgeInterruptedMatch(noticeId)`, which removes the caller's seat from the list
and drops the marker with the last one. The acknowledgement is stored, so a second device, a
private window or a visit the next day does not show it again; it names the notice, so it
cannot close a later one; it broadcasts nothing. Starting the next match clears the marker for
whoever never looked.

On the page the notice is never dropped and never answered for the player. The modal is shared,
so a notice that arrives while another dialog is open waits for it to close, and one that the
reconnection dialog replaced (a server restart is exactly when both happen) is shown again when
that closes; only the player closing it sends the acknowledgement. The notice belongs to the
table: when a match takes the page, whether the seat saw the host start it or came back to find it
running, the notice goes without an acknowledgement, open or still waiting, since the server
cleared the marker when the match started. A page that was in the lost match when it ended first
closes the dialogs that match had open (an auction, a choice of piece, a question), which no
further state will close, and then shows the notice.

It happens once however many seats arrive together: the write is guarded, under the document
gate, by the table still being `Active`, with no live match, on the state that failed. Any
other arrival finds the table at rest, or finds the match somebody else restored or started,
and joins that. It is also lazy: nothing sweeps for such tables, so one nobody has opened is
still listed as in progress. A store that fails to answer ends nothing (`GAME_AUTH_ERROR`).

## Getting there

Creating or joining goes straight to the table's page. The lobby keeps what is genuinely
lobby: the list of your tables, the create form, and the join form — where the piece and the
seat are picked, because they are part of asking to sit down. Resuming a table with no match
running lands there too, through the same door.

## Where people live

Today the waiting room is a view of the lobby page and the game is `board.html`. The table
belongs on the **game page**, not the lobby: the table view and the match surface swap inside
one document, and the chat and voice panels are mounted once and never learn that a match
started or ended.

This is not a preference. Navigating between pages tears down the WebRTC connection, so every
match start and end would cut the audio and make everyone rejoin — which would destroy the
best part of the idea. The game page also already owns what a table needs (the announcer, the
panels, the keymap, the panel navigator, session recovery); the lobby owns forms, which stay
where they are: create a table, join by code, and the list of your tables.

## What the table remembers

A retired match leaves its final snapshot in `lastMatch`, so the table can say who won and
offer the full standings on demand. The end screen is raised once, live, for whoever was there
when it finished; this is how everyone else finds out — someone who reconnected a minute later,
or who dismissed it and wants another look. Without it, a dropped connection at the wrong moment
meant never learning how the game ended.

It also remembers **which cards it has already been dealt**, in `dealtCards`, keyed by game type
and content language. A match used to shuffle the whole deck as if it were the table's first, so a
group playing several in a row met words it had just had — with 556 cards and twenty spent in a
short match of Forbidden Words, about even odds of a repeat between two consecutive matches. The
next match now deals the unseen ones first.

What it holds is **one trip through the deck, not the table's whole history**. The match that
completes the trip does not leave the memory full: it starts it again from its own cards, the way
you reshuffle a discard pile and leave the last trick out of it. A memory that only ever grew would
cover the deck after some twenty-eight matches and stay that way, and every match after that would
reshuffle everything again — the original repetition, back for good, on the tables that play most.

The memory belongs here for the same reason the chat does: it is about the group, not about one
game. It never reaches a client — no client reads it, it grows with every match, and this document
is broadcast on every lobby update — and a family that answers no `CardsDealt` never creates it.

A bot keeps its **strength** the way it keeps its name: on a family whose bots have one, the ELO the
host chose is part of the seat, shown in the roster and carried into every match played there. To
change it, send the bot away and seat another; the form starts from the last strength chosen on
that page.

## The end-of-match dialog

It is already a dialog — winner, standings, `documentMode`, focus at the title. Two things
change:

- closing it returns to the **table**, not to the home page;
- it must be **interruptible**: if the host starts another match while it is open, it closes
  and everyone enters the new game.

The honest way to get the second is to make it a *reconciled* modal driven by state (the
table is at rest and there is a `lastMatch` this player has not dismissed) rather than a
fire-and-forget `show()`. The modal reconciler already exists and is already the source of
truth after a reconnection, so this reuses the mechanism that closes an auction modal when
the auction resolves — and fixes, for free, the case of reconnecting just as a game ended.

A dialog that closes itself must not do it silently: one announced line, and focus lands on
the new match surface exactly as it does today when a game starts.

## Phases

1. ~~**Server, first** — retire instead of delete.~~ **Done.**
2. ~~**Client** — the end dialog returns to the table; the table view lives on the game page
   with chat and voice mounted once; "start another" lives there.~~ **Done.** The table shows
   who is here, the invite code, and the host's way to start the next match, and the page
   swaps between it and the board without ever navigating.
3. ~~**The setup controls move in.**~~ **Done.** Creating or joining lands people at the table,
   which carries the invite code and link, each player's own re-entry code, the shared deck
   (the host's to change, everyone else's to read), the bot chair, the team arrangement and the
   way out. Tokens and seats never lived in the waiting room — they are picked in the
   create/join forms, which is part of asking to sit down, and stayed there. `view-waiting` is
   gone; the lobby is your tables, the create form and the join form.
4. ~~**Rules at the table, then the rename.**~~ **Done.** The host edits the board's declared
   house rules from the table, for the next match: stored raw on the document, applied over the
   package defaults at start through the catalogue that already did it. The lobby's vocabulary
   followed — it speaks of tables now, while a *match* is still a match, which is what it is.

   The BOARD itself is deliberately not changeable between matches. Every player's piece and
   seat belong to the package, so swapping it would invalidate them; a group that wants a
   different game creates a table for it. Worth revisiting once seats can be re-picked at the
   table.

## The rules of the next match

The board's declared house rules are the host's to change while nothing is running, from the
table. They are stored raw (`ruleValues`) and applied over the package's defaults when a match
starts, through the same catalogue that already did it — validating them a second time on the
way in would only be a second place to get the rules wrong. Mid-match they are locked: changing
them under a live game would mean two rulebooks in one match.

The panel opens on what the LAST match was played with rather than on the board's defaults, so
changing one thing does not silently reset the rest. It is offered to the host alone: a guest
reading a rule they cannot change, in a panel that repaints whenever the host moves something,
is worse served than by the board's own guide.

Every label in it carries its own `data-i18n` key. The panel is built from the package's rule
CATALOGUE, which arrives before the package's WORDS do, and it is built once per table — so
rendering the labels as plain text froze them as the keys they were rendered with, and the table
showed a rulebook written in identifiers. Carrying the key means the ordinary translation pass
re-resolves them where they stand, which also fixes a language change (it repaints `data-i18n`
markup and used to leave this panel in the old language).

## Leaving, and who holds the sceptre

Three goodbyes, named as three different things because they are:

- **Back to the lobby** keeps the seat. So does disconnecting — that is how a player comes back.
- **Leave the match** retires you from the game in progress, through the same command a player
  who forfeits by hand sends, and leaves you AT the table for the next one.
- **Leave the table** gives the seat up for good: it forfeits a running match on the way out, the
  re-entry code stops resolving with the seat, and the host's sceptre passes on.

They are one ARIA toolbar, built from what THIS reader may actually do (see
`docs/accessibility.md`) — the host's start and delete are absent for a guest rather than sitting
there disabled.

The sceptre goes to the next HUMAN in arrival order — the roster IS arrival order, so no
timestamp is needed. A bot never inherits it; a player who is merely disconnected still holds
their seat and keeps their place in that queue, since being away for a minute should not cost
someone the table. The host can also hand it over on purpose, which is the same succession done
deliberately.

When the last person leaves, the table is deleted rather than left for the retention sweep — and
a table holding only bots counts as empty, because nobody could ever start a game at it again.
The host may also delete a table outright, with a match running or not; that one always asks
first.

All of this is a read-modify-write on one document, so it goes through
`GameSessionRegistry.MutateDocumentAsync`, which serializes changes per game. Two people leaving
at the same instant is not hypothetical: without the lock each reads a table that still seats the
other and the second write puts the first one's seat back. The tests for that hold a repository
that yields around every read and write, so they actually interleave — they fail with the lock
removed, which is the only thing that makes them worth having.

## Open questions, deliberately not answered yet

- **A table has no hurry.** The waiting room is a "we're about to start" screen; a table is a
  place you can sit in for ten minutes while nothing happens. That raises the bar for it: who
  is here, who is talking, the chat within reach. More design than code, but it decides
  whether the concept feels like anything.
- **Who is in charge when the host never comes back.** It did not matter while a game died
  with its host. A table that lasts weeks with an absent host is a dead table: nobody can
  start anything. Host succession — or letting anyone start after the host has been away long
  enough — is a real question, just not a v1 one.
