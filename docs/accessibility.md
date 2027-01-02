# Accessibility — the heart of the project

This is not a chapter about a feature. **Accessibility is part of the product's
foundation.** Corro is a multiplayer game engine for spatial games, card games and other
turn-based interaction forms. Blind and sighted players share the same session, so every
architectural choice must keep the spoken/structural and visual channels equally complete.
Read this even if you only touch the server: it constrains what you may do everywhere.

## The one rule everything else follows: the server owns the voice

Game events are narrated by the **server**, from the rules, not invented by the client.

- A rule/handler calls `context.Announce(key, vars)` with a `game.*` translation key and
  variables. When `vars` carries `["actorId"]`, the announcer sends the third-person base
  key to everyone and a first-person `<key>_self` variant to the actor (and, for targeted
  events, a `<key>_victim` second-person variant to the target). So the same event is
  heard as "You play the reactor", "Ana plays the reactor", "Ana attacks you" — each in
  the listener's own language.
- The client only **renders** those keys into speech and visuals. It may announce local UI
  mechanics (a menu opened, a refusal), but it must **never duplicate the server's voice**
  for a game outcome.

Why: if each browser narrated independently, the narrations would drift, repeat or
contradict. One authoritative voice keeps every player hearing the same, correct line.

## How a line reaches the ear

- The shared game announcer prefers **`ariaNotify()`** when the browser exposes it. It checks the feature directly rather than inferring it from the browser version. If the method is missing, a known permissions policy blocks it, the active modal cannot be the notification source, or a call throws, the same text goes to the existing **ARIA live region** instead. ChromeOS also uses the live region: [MDN documents](https://developer.mozilla.org/en-US/docs/Web/API/Document/ariaNotify#browser_compatibility) that the method is exposed there without spoken output. Each announcement uses only one channel. JavaScript cannot confirm whether the screen reader spoke a native notification. Chat and lobby regions are unchanged.
- Announcements are **coalesced into a batch** per server action and released together, so
  a multi-step outcome reads as one sequence, not a stutter.
- **Announcements commit before state repaints.** The server sends each action's event
  batch before its authoritative snapshot. When that state changes the local hand, the
  client delivers the complete sentence and delays only the hand's DOM
  reconciliation for a short lead. Focus remains on the real card; when the list eventually
  changes, JAWS/NVDA append its new position after the already-started game sentence.
  **On a touch screen and on a Mac it is the other way round, for every state.** VoiceOver does not append: when
  the focus moves, it drops the sentence and reads where the focus lands. So the state is applied first and
  the announcer then looks at the focus itself (`holdForFocus` in `announcer.ts`). If the state moved it, because
  the played card or the used button went away, a board placed it elsewhere or a dialog opened, the sentence
  follows 500 ms later (`AFTER_FOCUS_MOVE_DELAY_MS`), the last thing said. If not, the answer to my own move
  waits the 100 ms of any other answer, and a rival's move waits for nothing. No family has to say that it moves
  the focus. VoiceOver on a Mac confirms the order (`screen-reader/voiceover/`); the length has not been
  measured on a real iPhone yet.
- **The end of a match follows the same order.** The end screen takes the focus and the last lines come after it. The
  table behind it replaces the board only when the last move has been seen and told.
- **A refusal gives its reason.** When the server's message is a `game.*` key this client knows, that text is said and
  shown instead of the general one of the error code.
- The batch is **paced against animation**: if a piece is still sliding across the board,
  the announcements wait at a "gate" until it settles, so "Ana moves to Mayfair" doesn't
  arrive before the token gets there.
- Your **own** actions flush at **high priority** (`ariaNotify` high or an assertive live region), because a
  screen reader has usually just read the card you focused; a polite line would queue
  behind it and arrive too late to feel responsive.

- A line that answers something the player just did, a refusal included, carries **`afterInteraction: true`**. On
  a touch screen the announcer then waits 100 ms (`AFTER_INTERACTION_DELAY_MS`) before saying it;
  callers never time it themselves. What arrives by itself does not carry it. VoiceOver on iOS says a
  button again right after it is activated, even when the focus stays there, and a line that arrives
  at that moment is lost. The delay was found on a real iPhone; no browser test can hear it.

- **Between rounds there is a screen of its own.** A round that ends without ending the match opens a
  reading dialog (`roundBreak.ts`) with its results: the focus starts on the title and the table behind
  is neither seen nor reachable. The next round is dealt but not announced, the server refuses every
  move in it and the bots stay still (`RoundBreaks.cs`). It starts when every person presses Ready, or
  after thirty seconds at most; the family's `OpenRoundAsync` then says the opening lines and the focus
  goes to the game. The countdown is text to consult, outside any live region: it is spoken once, at
  five seconds. A new family with rounds calls `RoundBreaks.BeginAsync` instead of announcing them itself.

- **A card that arrives or changes place on a touch screen is attached twice.** VoiceOver on iOS can skip an item added
  to the list its cursor is in ([WebKit 222613](https://bugs.webkit.org/show_bug.cgi?id=222613), fixed
  for a later iOS). `handPanel.ts` detaches the card and puts it back 700 ms later. For
  the same reason `reconcileChildren` moves as few elements as it can: playing the first card used to
  put all the others in the page again, and VoiceOver skipped some or said a wrong position. Not
  confirmed on an iPhone yet: remove the second attachment if it does not help, or once that iOS is the oldest one supported.

- **Nothing else may speak when the state repaints.** VoiceOver on iOS reads a change of `aria-current`
  aloud wherever its cursor is, and it silenced the opponent's move when the players panel marked the
  new turn. The row label says "Current turn" instead, and is read only when somebody visits it.

### A live region is a mouth, not a transcript

**Every live region wipes itself once it has been spoken.** This is not tidiness. These regions
are visually hidden but perfectly readable with the virtual cursor, so whatever is left in one
becomes part of the page: text sitting in the middle of what a reader browses, to be stumbled
into and read again long after it was heard. A region that *accumulates* is worse still — it
grows a transcript inside the document.

There are three (`announcer.ts`'s polite and assertive regions, the chat's spoken log, the
lobby's `#lobby-live`), and every one of them now clears. The chat's and the lobby's did not,
and both had quietly become transcripts.

**And a live region carries no accessible name.** An announcement speaks the text that arrived,
never the container's label, so a name buys nothing — while a *named* empty container is a stop
in the browse buffer. The chat log had one, and it read out as "Chat, grouping" in the middle of
the table (live report).

## The composed-line doctrine

A screen reader hears a label or announcement as **one flowing line**. So every composed
line must read as **one sentence**, with its facts joined by *words and punctuation*, not
by visual separators:

- Good: `"120₡, from Ana"`, `"Deck: 58. Discards: 1."`
- Bad: `"120₡ · Ana"`, `"Deck 58 | Discards 1"` — the `·` and `|` don't speak; the reader
  hears "120 Ana" and "Deck 58 Discards 1" as a jumble.

Join lists with a spoken connector (there's a `joinList` helper wrapping `Intl.ListFormat`)
and word money as cash where it could be misheard as a price. When a card name must travel
inside a line in the listener's language, it rides as an i18n key and is resolved with
`$t(...)` in the template, so every ear hears it translated.

## Dialogs, focus and controls

- **Loading never moves the focus.** The home page is usable seconds before its games and tables
  arrive, so what arrives fills its place and leaves the focus, and any view the player has opened,
  alone (`lobby-startup.spec.ts`). An invitation link opens the join page at once and says it is
  opening; the focus moves to the form when the server answers, unless the player has gone elsewhere
  or is in a menu.
- **Dialogs are always native `<dialog>`** (never `<div role="dialog">`). Native dialogs
  bring correct focus trapping and screen-reader semantics for free. On close, focus
  returns to whatever opened it.
- **Never use the `disabled` attribute.** A disabled control vanishes from the screen
  reader's tab order, so the player can't even discover *why* they can't act. Instead keep
  the control focusable, set `aria-disabled="true"` + `aria-describedby` explaining the
  reason, and **speak the reason** when they try. Refusals are information, not silence.
- **Keep the landmark tree flat** (no nested regions), and don't drive
  accessibility-critical work off `requestAnimationFrame` (it pauses in a background tab —
  the game must not stall because the player alt-tabbed).

### Lobby game picker

On desktop, the editable combobox follows the [W3C list autocomplete pattern](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/#listbox_popup_keyboard_interaction): Down Arrow shows the games, the field keeps DOM focus, and `aria-activedescendant` follows the active suggestion. Typing filters without changing the confirmed game. Enter confirms; Escape or leaving with Tab closes the list and restores the confirmed name. The result count is announced after a pause in typing, never after leaving the picker.

When NVDA enters focus mode automatically, it can use Escape to return to browse mode instead of sending the key to the page. Tab or Shift+Tab still cancels when you leave the field. To cancel without moving focus, press NVDA+F2, then Escape to pass that key through to the page.

On a touch device, the search field is followed directly by a list of buttons for the matching games. Swipe to the buttons with a touch screen reader or reach them with Tab. Activating one fills the field with the game's name and closes the list. Tap the field again or edit the search to show suggestions again.

Use `prefersTouchInteraction()` from [the browser capabilities helper](../frontend/src/browserCapabilities.ts) to choose touch-first guidance. It checks the primary pointer, not the screen width or browser name. Touch hints point to available controls without requiring keyboard shortcuts; the keyboard shortcuts themselves remain available and documented.

### Boards on a phone: menus and touch

The match page has real headings for **Available actions**, **Board** (or **Your hand**), **Players** and **Connection**. Use heading navigation, including VoiceOver's Headings rotor, to skip between them. The added headings are visually hidden and do not change focus or Tab order. When no action controls are shown, their heading is hidden too.

On a property board, Shift+F10, the Menu key, a secondary click or a stationary touch
open the square's context menu. VoiceOver's long-press gesture can reach the same menu
where Safari delivers it to the page. With a coarse primary pointer, squares are regular buttons with a shared description that explains the double-tap-and-hold gesture. The separate **More game actions** button still exposes its expanded state because opening its menu is the primary action. On browsers that expose `aria-actions`, the square
also references the actual menu items so the rotor can activate them without opening the
menu. WebKit exposes this API behind its experimental **aria-actions** feature flag. The toolbar
and the separate **More game actions** button still work without rotor
support. **Shake to take the default action** is an optional toggle in the **Settings** menu, in the lobby and in a match, on touch devices. A shake rolls if a roll is available (including a doubles re-roll); otherwise it ends the turn if allowed. The same purchase-forfeit confirmation applies as with the toolbar. In a secure context, a browser's existing motion grant can enable the gesture without a new prompt. Corro saves an explicit choice on that site, including turning the gesture off. The keyboard and buttons remain available.

With a coarse primary pointer, each property-square button's accessible name ends with its position around the board, such as “Top-left corner” or “Upper section of the left edge.” The four corners and three sections per edge use the same coordinates as the drawn board. This does not change the swipe order, the visible board, the desktop labels or the live narration.

After your token lands, the exploration cursor follows it silently. Keyboard and screen-reader focus does not jump to the square and interrupt the roll's narration. Choose **More game actions → Move focus to my square** when you want to move focus to your token's square and use its actions.

On a phone the names of the squares follow the state even under the focus, because it stays on my square after a
purchase. With a keyboard the square that has the focus keeps its name until it loses it, so that JAWS does not read it again.

The card that is drawn covers no control that is seen: only the card itself takes the touch that puts it away.

An auction dialog closes with the state of the game, never on its own, because a pass can be refused. While my bid is
the highest, **Pass** is unavailable and says why. A bid that is out of range says between what amounts it may be. Where
the description of a dialog is not read, the time, the minimum and my money are said when it opens.

### Every other game on a phone

The rest of the games follow the same pattern, from the same parts:

- **More game actions** is there in every running match, on every device and out of turn as well. It holds
  the actions of the toolbar, whose turn it is, and whatever that family's keys can do or answer: the draw,
  the status of each player, the piles, the clock, the letter. `gameMenuItems()` in each board builds that
  part, and each question is declared once beside its key (`boardQueries.ts`), so the menu and the key
  always say the same line. The entry says that key too (`shortcut`), except on a touch screen, and the key
  works with the menu open. A bare Enter or Space there chooses the entry under the focus.
  An entry of the rotor that has parts (the pieces, the last announcements) opens the menu of that part.
  In every game it also has **Last announcements** (the last ten, newest first; choosing one says it again)
  and, while a floating question is open, **Go back to** it. While the game waits for a choice, an answer
  or a verdict (`pendingChoice`), nothing offers to roll or end the turn.
- **`#board` is not a place to stand on.** On a touch screen the container is a plain group, not an
  application (`surfaceRole()`, which the rosters, the chat and the voice room use too), and any focus that
  reaches it goes on to a square: mine, or the one last visited in chess. With a keyboard it says the square under the
  cursor of the game being played. Either way, what gives the focus back while a result is on its way does
  it through `quietly()` or `returnToBoard()` in `app.ts`, so that nothing is said over the result.
- **The squares of the race, track and trivia boards** (`boardSquares.ts`) are named buttons on a touch
  screen: which square it is, who stands on it, and whether the roll can take you there. Tapping a square
  the roll reaches moves there; any other tap, or a long press, opens the menu of that square. With a
  keyboard they stay silent cells under one cursor, and the menu key opens the menu of the square under it.
  A piece that is still walking is said where it is painted, and the square with the focus keeps its name
  until the piece arrives, so that the screen reader does not read a new name over the roll.
- **A choice after a roll opens when its story has been told** (`openWhenTold()` in `boardModals.ts`): the piece has
  arrived, its landing is announced, and the choice is still the one the state asks for. The squares it marks
  and its dialog always go away together. Where speech yields to focus, the dialog also says why it opened
  (the roll, the bonus, what the question is worth), because opening it may have cut that line; JAWS and NVDA
  do not get it twice. When the last button of the toolbar goes away with the focus on it, as after a roll,
  the focus goes to **More game actions** on those same devices.
- **Boards take the shape of the screen.** The race circuit folds into as many columns as fit, the track
  fills the width, and the trivia squares grow until they would touch. A square is never under the 24px
  of WCAG 2.5.8, and everything that is not a square is at least 44px. `css/touch.css` holds what they share.
- **Hands of cards** show one card per line, and each card is one button named after it. VoiceOver on iOS
  does not read the name of a list item that has buttons inside, only the buttons, so the ones painted
  beside the card are hidden from the screen reader. Activating the card plays it; if it cannot be played,
  the game says why and offers to discard it where that is allowed. A long press opens all its options, in
  a menu that ends with **More game actions** (the turn, the scores, the piles) and **Close menu**, because
  a phone has no Escape key. Where the browser has an actions rotor, it offers the same as the menu, except
  **Close menu**: both come from one list (`RovingToolbarList`). WebKit forgets the actions of an element
  that leaves the page, even if it comes back at once, so `linkActions()` writes them again after any move. The orders and displays of the hand, one Tab stop on a keyboard, are one
  button too, **Sort and show cards**: its menu says what is chosen in each group.
- **The answers a judge rules on** in the categories game are one button each as well. Activating one, or a long press,
  opens its three verdicts, and the name of the answer says the one in force. The ones painted beside it are for the
  eye and the finger. When the judge moves to the next category, whoever was reading the answers stays on those of
  the same player.
- **A choice about a card** (a target, a colour) is asked with `popupMenu.ask()`: beside the row of that card,
  never beside whatever has the focus, because Safari does not focus a button that is tapped. On touch it ends
  with **Close menu**, which cancels as Escape does, and every submenu has **Back** too. A question the game waits
  for is `mustAnswer`: a touch outside or the start of a scroll leaves it open, and leaving it on purpose answers
  nothing. Its board must offer a way to ask again, as the draw button does for the bomb of the exploding games.
- **The draw button says what it does now.** Where drawing means something else for a moment (keep the card just
  drawn and pass, take a stacked penalty), `drawLabel()` renames the button and its entry in the menu, and a shake
  does nothing meanwhile. Where activating a card gives it away instead of playing it, `playLabel()` renames its action.
- **T says what the table waits for.** A family answers with `announceTurn()` when that is more than a turn: a
  card somebody was asked for, or the draws an attack left.
- **No line names a key on a phone.** A line that tells which key to press has a second wording, `<key>_touch`,
  which `touchWording()` takes on a touch screen for whatever the server announces or refuses.
- **A wait must not say what a hand holds.** After an attack in the journey games the turn waits a few seconds, so
  that a screen reader can finish the sentence and the player can find the card. It waits the same with the immunity
  in hand or without it, and no line, label or question tells the victim that they could answer.
- **Shake to take the default action** also rolls the die in the race and track games, and draws a card in the
  hands that have a **Draw a card** button. A shake when there is nothing to draw does nothing and says
  nothing. It never answers a pending choice, nor gives a turn away: with a drawn card to decide on, it does
  nothing. A game with an action of its own for it (the word game) says so with `shake()` on its board and
  never listens to the motion itself, so the setting and the open dialogs count there too. It is one setting
  for every game: on in one, on in all.
- **Sound after the background.** iOS resumes audio only from a gesture, and may hand back a context that
  says it is running and is silent. The first touch after coming back opens a new one (`audioRepair()`).
- **What a dialog says, it says once.** VoiceOver ignores the description of a dialog on a Mac (WebKit bug
  282773) and repeats it before each button on iOS. So on a Mac and on a touch screen a question opens
  with the focus on its message and no description, and the answers are the next stops; a dialog with a
  field still opens on the field. Nor are the answers an application there, which VoiceOver reads as one more
  stop. Elsewhere it opens on the answer, and NVDA and JAWS read the description
  on entry. `dialogDescription.ts` is the one place that decides, also for the dialogs whose whole surface is
  worked with the arrows (`operateSurface()`). A dialog opens at once on the control it means to, with `autofocus`.

### Chess board: a grid two ways (`chessBoard.ts`)

On a keyboard the focus stays on the board and a cursor walks the squares, following the picture:
each player has their own pieces at the bottom, and Up always means away from them. On a touch
screen every square is a button in reading order whose name says the same sentence, so a swipe
explores and a double tap acts. Both reach one two-step action: pick a piece up, put it on a square.

- A square is said with what matters first, so it can be cut short: whether the piece in hand may go
  there, what is on it, and its name ("Legal capture, black pawn, e5"). A player who would rather
  hear the square first says so in the accessibility settings. Whether it is light or dark is left to
  a key of its own.
- **More game actions** also says the last move again and the state of each side (check, material, a waiting
  draw), and whose turn it is, in the words of L, S, Shift+S and T.
- A move chosen while the last one is still on its way to the server is refused in words, never in silence.
- Picking up a piece says where it can go. D and Shift+D walk those squares, so no player has to
  search 64 of them for the few that matter.
- Walking square by square gives facts, not a picture. R, Shift+R and the numbers say a whole rank or
  file with its empty squares together, and V opens an overview by areas (kings, pawns, centre, open
  files, every rank) as a document to read at one's own pace. Both follow the board as that player
  has it, neither moves the cursor, and neither gives an opinion on the position.
- What is heard can be walked to. E goes to the piece the last answer or move named, or lists them in a
  menu in the order they were heard, and Shift+E goes back to where that visit began. A says how far a
  piece gets, line by line, and Shift+L which lines the last move opened or closed.
- O and then the letter of a piece goes to it, with Shift for the opponent's, one after another when
  there are several. A two-key command spends one letter instead of twelve and reuses the letters of
  a typed move. The wait is announced in words and with the tones of the typing command prefix, has
  no time limit, and ends with whatever key comes next, which never does anything else.
  **More game actions** lists the same pieces.
- The questions about a square live in its menu: Shift+F10, the Menu key or a right click, a long press
  on a touch screen, and the actions rotor where the browser has one. **More game actions** holds the
  same menu for the last square visited, so nothing depends on a gesture, and the toolbar stays short.
- Every refused choice says its own reason: an empty square, the opponent's piece, a piece that
  cannot answer the check, a move that would expose the king.
- Moves are the server's to tell. The board repaints in silence, leaves the cursor and the focus
  where they were, and stays quiet when a dialog hands the focus back after a move.
- G takes a typed move, in squares or in notation with the letters of the language in use, and
  keeps its dialog open with the reason when it cannot be played.
- The last move, the piece in hand, its destinations, a capture and a check differ in shape as
  well as in colour, in both themes.

### Accessibility settings (`accessibilitySettings.ts`, `accessibilityDialog.ts`)

How the game is read is the listener's to choose, and each setting belongs to one kind of game. At a
table, waiting or in a match, the settings menu of the header offers those of the game being played,
if it has any. That of the lobby offers those of every game, each under a heading with its
name. A saved choice applies at once, in the middle of a match too, and to every match of
that kind of game. It changes only what this player hears.

A game's questions are one entry in `GAMES` (`accessibilityDialog.ts`).

- Moving through the answers commits nothing. Save or Enter does, and the outcome is spoken: saved to
  the account, saved in this browser, or applied here because the account could not be reached.
- The browser always keeps a copy. The account's answer wins over it, and an account that was never
  asked takes on the browser's, unless that copy came from another account.
- A setting is worth adding when players honestly disagree about what to hear. When one order is
  simply better, change the order.

### Keyboard help (`keyboardHelp.ts`)

Alt+F1 turns every key into its own explanation: it says its name and what it does in the game being
played, and does nothing. Escape or Alt+F1 leaves, and the focus returns to where it was.

- The explanations come from `describeShortcuts()`, which also draws the Ctrl+F1 table. A shortcut
  added to the keymap or to a family's `helpShortcuts()` is explained without further work. One that
  waits for a second key says what that key would do through `next`.
- The focus moves to a strip with `role="application"`, because a screen reader in browse mode would
  otherwise keep the letters for itself. Focusing it is what says that the help is on.
- It ends when something in the page takes the focus, such as a dialog that needs an answer, since the
  keys must work there. Going to another window and back does not end it.
- A shortcut that acts only in part of the page is explained everywhere, as the table does.

### The bar at the top of a table (`headerToolbar.ts`)

The header of every table is one toolbar: the chat, the voice chat and its microphone while there is
one, a **help** menu and a **settings** menu. It is a single Tab stop, and the last area of the
Ctrl+F6 cycle, so Ctrl+Shift+F6 goes to it straight from the board.

- Something new for the whole page belongs in one of the two menus, not in another button. A button
  is for what cannot wait, like silencing the microphone.
- Like every menu (`placeMenu()`), it is in the page right after what opened it, where it is seen: a flick
  on a phone goes from the button to the first item, and back to the button to close it.
- A menu is asked for its items each time it opens, and offers only what is true then: no keyboard
  help on a phone, no rules of a match before it starts.
- An item with a key of its own says it (`shortcut`), so the menu teaches the way that skips it.
  That key works with the menu open too.
- A phone's browser keeps the page silent until it is touched. While that lasts, and only then, the
  bar has a button to turn the sound on (`soundUnlockButton.ts`).
- A button that goes away while it has the focus leaves it on its neighbour, never on the page.
- The lobby has the settings menu on its own, beside the language, with the same items
  (`settingsMenu.ts`). Its accessibility settings are those of every game.

### Groups of actions are toolbars (`rovingToolbar.ts`)

A `role="toolbar"` is **one tab stop** with ArrowLeft/Right + Home/End inside it. The reason
that is not a trap is that a screen reader announces "toolbar" on the way in, which is exactly
what tells the reader the arrows mean something here — so the bargain only holds if the arrows
really work, and the buttons stay reachable in browse mode either way. (It does *not* force
NVDA into focus mode; that is `role="application"`, which only the board wears.)

The keyboard model lives in `rovingToolbar.ts` and is shared: the in-game action bar
(`actions/actionBar.ts`) and the table's actions are the same machine with different contents.

Two rules come with it:

- **Buttons are described, not toggled.** A toolbar renders from a descriptor list computed for
  whoever is reading it — only the host starts a match or ends a table. An action that is not on
  offer is *absent*, not hidden: a button that is always in the document leaves a wrapper to be
  kept in sync by hand, and anything counting the toolbar counts what is not there.
- **Never the `disabled` attribute.** An action that is refusable-but-present carries
  `aria-disabled` plus a described-by reason that is *spoken* on activation. "You are not the
  host" is not a refusal, though — it is a different set of choices, so those buttons are simply
  absent and a plain line says what the guest is waiting for.

## The accessible hand (`handPanel.ts`)

Card games have no spatial board; the **hand is the surface**, and it is a carefully built
accessible list:

- A **roving list**: arrow keys move between cards, each card is one focus stop that reads
  its name; the currently-focused card is the only tab stop. The list contains only cards
  the player holds — shared deck/discard counts never appear as a trailing fake card.
- Per-card actions (play, discard, help) reachable via a toolbar / `Shift+F10` menu, which says the key
  of each and also leads to **More game actions**, from where Escape returns to the same card; and
  list-level tools (sort by value/type, "only what I can play") painted once.
- Enter plays, Space draws (when the family draws), Delete discards behind a **modal
  yes/no** because it is irreversible. Refusals are spoken with the reason.
  Where one discard may take several cards (assembly), the question holds the rest of the hand as
  checkboxes before its answers: no mode to enter, and one card stays Delete and Enter.
- **D reads the shared piles on demand** in every card family. The exact sentence follows
  the genre (deck only, deck + discards, or deck + discard top) and focus stays in the hand.
- An optional **multi-select mode** (Ctrl+Space) for families that need to send several
  cards at once (draft's "chopsticks"): Space marks, Enter sends,
  and a rules-forced multi-pick switches it on automatically with its own earcon.
- If a server action adds/removes a local card, the authoritative state and other surfaces
  update normally, but the accessible hand waits briefly after the live-region write. No
  artificial focus stop is introduced; normal list focus and arrow navigation are preserved.

## Parallel presentation channels

The visual and spoken/structural channels carry the same game information, but neither
implements the rules. Visual-only effects must not interfere with assistive technology:

- Visual-only layers (`boardToast`, `cardReveal`, `cardFlight`, `visualNarrative`, the racks/tables/hands
  echoes) are **`aria-hidden`**, never touch the live region, never steal focus, never
  gate the turn.
- A transient animation is never the sighted player's only account. Actions that are otherwise easy
  to miss in any family retain the server-authored sentence in one non-interactive “latest action”
  surface; motion illustrates origin and destination, while reduced-motion mode presents the same
  result and target emphasis immediately. Because the account persists until the next action, it
  needs no timeout-dependent reading or dismiss control.
- The accessible identity of a thing is its **name + keyboard affordance**, not its
  colour. Colour is decoration; the spoken name and the shortcut carry the meaning.
- Optional package card illustrations (`assets/cards/<id>.svg`) and neutral fallback drawings are
  **always decorative**. They may help a sighted player recognize a card, but never replace its
  localized row label, rules/help text or server announcement. A missing picture therefore loses
  no semantic information.

## Sound (earcons)

Short non-speech cues layer *under* the voice: dice, buying, a card draw, a piece hop, a
family-specific cue (a card revealed, a wild's colour chosen). They give fast, ambient
feedback without words. `soundEvents.ts` maps announcement keys to event names; the
**package** ships the `.ogg` files and a missing file just stays silent. Sounds never
replace the spoken line — they accompany it.

The engine's own pack (`server/Assets/Sounds`) holds only **platform** cues (chat,
invalid-action) that every package inherits; all **game** earcons live in the package.
Cross-family generics (dice, draw, shuffle, your-turn, game-over, piece-captured) have a
canonical source in `sound-commons/`, copied into each package that needs them. The
travelling-token hop is a client animation sound (`finger.ogg`) a package may override with a
`token.hop` event.

## Live human voice

Optional LiveKit voice is a parallel social channel, not a game-announcement channel. It
does not weaken the server-owned voice rule: game events still originate in the rulebook;
client-side voice presence may announce only local transport/UI facts such as joining,
leaving, microphone state and relay errors.

The existing player cards show who is in voice, who is muted and who is actively speaking,
even while voice settings are closed. Screen readers receive speaker names only through the
Ctrl+Alt+A on-demand query, never as automatic chatter over the conversation. Every player
opts in, joins with the microphone on, can mute themselves and can set each remote volume.
Host mute is announced and reversible. There is deliberately no automatic ducking;
screen-reader and operating-system audio preferences remain under user control.

The detailed roster and controls live in an in-page disclosure with a persistent microphone
button while connected. Join/leave have dedicated engine earcons, and permission failures
remain visible and spoken. See [voice-chat.md](voice-chat.md) for the complete transport and
threat model.

Voice-device settings reuse the established ARIA menu pattern: one level of sibling
Microphone and Voice output submenus, with mutually exclusive choices exposed as
`menuitemradio`. The selected microphone can be set before joining, so entering unmuted never
briefly publishes an unintended input. Unsupported output selection remains focusable and
explains that the operating-system default is used instead of silently presenting a dead list.

## i18n parity

Every user-facing string exists in **both** `en.json` and `es.json` (base **and** `_self`
where applicable). Automated parity/usage tests fail the build if a key is used but not
translated, or a server `actorId` announcement lacks its `_self` twin — so the voice can
never regress into reading a raw key aloud.

## Hearing it: the component gallery and the screen-reader suite

Everything above is checked on the DOM: the unit tests read attributes, the E2E suite reads the
live region and runs Axe on every settled state. What none of that can check is the last metre —
whether Chromium's accessibility tree and the screen reader still turn `aria-haspopup="menu"` into
the word "sub menu", or `aria-disabled` into "unavailable" followed by the reason. That metre
breaks without a line of this repository changing (a browser update, an NVDA update), and it is
where a blind player lives.

So the reusable widgets have a **gallery** (`frontend/src/gallery.html`, `frontend/src/gallery/`):
one page that mounts ONE widget from invented data — the popup menu with its submenu and a refused
entry, the tab strip, the combobox, the toolbar, the roster list with its Shift+F10 menu, the
checkbox list, the two voices of the dialog manager, the card hand, the text chat with its mention
list, and the trade on both sides of an offer. Each story calls the real component, so it is
the lobby's and the board's code with nothing but a match removed, and the page is served by the
same server (never published: `CorroServer.csproj` drops it). Three things use it:

- `e2e/tests/gallery.spec.ts` walks every story with the keyboard and flushes Axe at every state,
  so a shared widget is audited alone, in both themes, on every pull request.
- `screen-reader/` drives a **real NVDA** over the same pages (Guidepup, which installs a portable
  NVDA and reads its speech over the NVDA Remote protocol) and asserts the facts a player relies
  on being *spoken*: menu, sub menu, unavailable plus the reason, selected, the search count once
  the typing stops, a reading dialog walked in browse mode. Facts, with loose patterns — never the
  sentence, which is NVDA's. The suite runs on Windows on relevant pull requests and nightly, and
  drives a real match when the gallery cannot exercise the behavior. See [the screen-reader suite](../screen-reader/README.md)
  for running it and reading its spoken-phrase reports.
- A person reviewing a widget change opens `/gallery.html?story=<id>` and tries it, in both
  themes, with their own screen reader.

See [AGENTS.md](../AGENTS.md#non-negotiable-rules) for the required E2E and real NVDA coverage.
