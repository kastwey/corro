# Classic Chess

Chess is a game of two armies and no luck at all. Two players, White and Black, take turns to move one piece on a board of 64 squares. You win by trapping the enemy king: that is checkmate.

You do not need to know anything about chess to use this guide. If you already play, go straight to **The keyboard** or **On a phone or tablet**.

## On a phone or tablet

You can play the whole match without a keyboard. Tap a piece to pick it up and its legal destinations are marked; tap one of them to move there. Tap the piece again to put it back, or tap another of your pieces to pick that one up instead.

With VoiceOver or TalkBack, swipe to go through the squares and double-tap instead of tapping. Each square says whether the piece you are holding can go there, the piece on it and its name.

Press and hold a square to open its menu; with VoiceOver or TalkBack, double-tap and keep the second tap down. It says who attacks and defends the piece there, what it attacks, how far it gets, and it takes you to the piece you have just heard about and back. Where the browser allows it, VoiceOver offers the same choices in its actions rotor.

The buttons above the board type a move, offer a draw and resign. **More game actions** opens everything else: the menu of the last square you visited, **Hear the last move again**, the state of each side with the material and any check, the pieces of each side to go to any of them, the list of moves, the board overview, the lines changed by the last move and whose turn it is. If you missed something, **Last announcements** repeats it. The players panel says each player's colour, who is ahead and what they have captured.

Shaking the phone does nothing in chess: you always choose the move.

## The board and the squares

The board has eight columns, called files, and eight rows, called ranks. Files are named with the letters a to h, and ranks with the numbers 1 to 8. A square is named by its file and then its rank: e4 is on file e, rank 4.

White starts on ranks 1 and 2, and Black on ranks 7 and 8. Each side begins with sixteen pieces:

- one king and one queen;
- two rooks, two bishops and two knights;
- eight pawns.

The back rank reads, from file a to file h: rook, knight, bishop, queen, king, bishop, knight, rook. The pawns stand in front of them.

You always see the board from your own side. If you play Black, your pieces are at the bottom and file h is on your left. The names of the squares never change.

## Your turn

White moves first, and then the players alternate. On your turn you must move exactly one piece; you cannot pass. Whoever creates the table chooses their colour: White, Black, or at random. Whoever joins gets the other one, and hears which it is before joining. At random, the colours are drawn when the match starts. Between matches, the host can change who plays White in the table's rules.

To capture, move a piece onto a square occupied by an enemy piece, which leaves the board for good. Two of your own pieces can never share a square.

## How each piece moves

- **King**: one square in any direction. It can never move to a square where it could be captured.
- **Queen**: any number of squares in a straight line or diagonally. It is the most powerful piece.
- **Rook**: any number of squares along its file or its rank.
- **Bishop**: any number of squares diagonally, so it always stays on squares of the same colour.
- **Knight**: two squares in a straight line and then one to the side, like a letter L. It is the only piece that jumps over others.
- **Pawn**: one square forward, or two if it has not moved yet. It captures differently: one square diagonally forward. It never moves backwards.

Except for the knight, no piece can pass through another one.

A rough idea of what each piece is worth, to judge an exchange: pawn 1, knight 3, bishop 3, rook 5, queen 9. Corro adds up what each side has left and tells you who is ahead, but these points never decide the match: only checkmate does.

## Check and checkmate

Your king is in **check** when an enemy piece could capture it on the next move. You must get out of check at once, in one of three ways:

- move the king to a safe square;
- capture the piece that is giving check;
- put a piece in between.

If none of the three is possible, it is **checkmate** and the match is over. The king is never actually captured.

You cannot make a move that leaves your own king in check. Corro only offers you legal moves, so you can never make that mistake.

## Special moves

- **Castling**: the king moves two squares towards one of its rooks, and that rook lands on the other side of the king. To castle, just move the king those two squares. Neither piece may have moved before, there must be nothing between them, and the king may not be in check, cross an attacked square or land on one. Castling short is towards file h, and castling long is towards file a.
- **Promotion**: a pawn that reaches the far end of the board becomes a queen, a rook, a bishop or a knight. You choose which, and a queen is nearly always best.
- **En passant**: when an enemy pawn advances two squares and lands right beside one of your pawns, you may capture it as if it had advanced only one. You can only do it on the very next move.

## How the match ends

**You win** by giving checkmate, when your opponent leaves the match, which counts as resigning, or when they run out of time, if you play with a clock.

**It is a draw**, and nobody wins, in any of these cases. Corro applies all of them except the last by itself, so nobody has to claim anything:

- **Stalemate**: the player to move has no legal move but is not in check. Watch out for it when you are far ahead.
- **Repetition**: the same position has appeared three times, with the same player to move and the same moves available.
- **Fifty moves**: both players have made fifty moves in a row with no capture and no pawn move.
- **Not enough pieces**: neither side has enough pieces left to give checkmate, such as a king against a king.
- **Agreement**: one player offers a draw and the other accepts.

### Playing with a clock

The host can choose a clock when creating the table, or at the table between two matches. There are five ready-made ones, from 3 to 30 minutes for each player, and **Another time** lets you choose the minutes and the seconds that each move adds. Without a clock, take all the time you need.

- The clocks start once each player has made a move, so you can get to know the board first.
- Only the clock of the player to move runs. Each move you make adds its seconds to yours.
- **If you run out of time, you lose.** There is one exception: when your opponent does not have enough pieces left to give checkmate, it is a draw.
- **T** says whose turn it is and how long each player has left. It is also in **More game actions**, as **Time left**, and both clocks are above the board.
- Corro warns you when you have 1 minute, 30 seconds and 10 seconds left. Your opponent does not hear it.
- The clock keeps running if you lose the connection.
- A bot has a clock too, and plays faster when its time is short.

## Offering a draw and resigning

To offer a draw, use **Offer a draw** in the available actions, which **Ctrl+Shift+A** takes you to. Your opponent can accept it or decline it there, and making a move without answering also declines it. If you both offer at the same moment, the draw is agreed. After an offer you must make a move before you can offer again.

To resign, press **Q** or the **Resign** button. Corro asks you to confirm first, and your opponent wins. You stay at the table, so you can play another match.

## Playing against a bot

If you have nobody to play with, create the table and add a bot to the free chair. Corro asks for a name and for its strength, measured in ELO points, the scale chess players use: the higher the number, the stronger the player. It goes from 400 to 3190 in steps of 10, and it starts at 1200. As a guide:

- **400 to 800**: for learning. It leaves pieces unprotected quite often.
- **1000 to 1400**: a casual player. It punishes simple mistakes.
- **1600 to 2000**: a solid club player.
- **2200 to 2600**: master level.
- **2800 and up**: beyond nearly every human.

From 1320 upwards, the strength is the one the chess engine itself is calibrated for. **Below 1320 it is only an approximation**: the engine does not go that low, so Corro makes it play worse on purpose. A bot with a low number may not play quite like a person with that rating.

The strength stays the same for the whole match. To change it, remove the bot at the table and add another one. If you win comfortably two or three times in a row, try 100 points more.

If you offer a draw, the bot always declines it during the first twenty moves. After that it accepts unless it believes it is winning. Moves cannot be taken back, against a bot or against a person.

## Playing with a screen reader

The board is a grid of 64 squares and one of them always has the focus. As you move, you hear what is on the square and then its name: "Black pawn, e5". If you prefer the name of the square first, choose it with the **Chess accessibility settings** button at the top of the game, or with **Accessibility settings** at the top of the lobby; if you are signed in, the choice goes with you to every device. Every move is announced in one sentence, with the piece and both squares, so you can follow the match without exploring the board.

To move a piece in the usual way:

- go to your piece with the arrow keys, or jump between the pieces that can move with **D**, and press **Enter** or **Space** to pick it up;
- go to the destination with the arrow keys, or jump from one legal destination to the next with **D**;
- press **Enter** or **Space** to put it down there. If you change your mind, **Escape** puts it back.

When you pick up a piece you hear where it can go. If you choose a square it cannot go to, Corro tells you why and you keep holding the piece.

### Typing a move

Press **G**, type the move and press **Enter**. There are two ways to write it.

**By its two squares** is the easiest, and it works for any move: e2e4 moves whatever is on e2 to e4. To castle, type the two squares of the king, such as e1g1.

**In chess notation**, write the letter of the piece and the square it goes to. The letters are K for the king, Q for the queen, R for a rook, B for a bishop and N for a knight, because the king already has the K. A pawn has no letter. For example:

- **e4**: a pawn goes to e4.
- **Nf3**: a knight goes to f3.
- **Bxc6**: a bishop captures on c6. The x marks the capture, and you can leave it out.
- **exd5**: the pawn on file e captures on d5.
- **O-O**: castle short. **O-O-O**: castle long. You can use the letter O or a zero.
- **e8Q**: a pawn reaches e8 and becomes a queen. By its two squares it would be e7e8Q.

If two pieces of the same kind can go to the same square, Corro asks you to say which one. After the letter, add the file or the rank it comes from: **Nbd2** is the knight on file b, and **R1e2** the rook on rank 1. You can also type the two squares.

In the list of moves, which opens with **H**, some moves also end in a sign: **+** is check and **#** is checkmate. A promotion is shown with an equals sign, such as e8=Q. You do not need to type any of the three.

You can type the piece letter in lower case, except when it is also the letter of a file: a small b is read as the pawn on file b first, so write a capital B for the bishop.

The letters depend on the language you use Corro in, so each player uses their own: somebody playing in Spanish writes Cf3 for the move you write as Nf3.

### Following the match

- **L** repeats the last move, and says whether there is a check.
- **S** reads your side: colour, material, whose turn it is, check and any draw offer. **Shift+S** reads your opponent's side.
- **P** lists all your pieces with their squares, and **Shift+P** lists your opponent's.
- **X** tells you whether a piece is in danger: who attacks it, who defends it and whether it is pinned, which means that moving it away would leave its king in check. On an empty square, it says which pieces of either side attack it.
- **X** with a piece in hand, on a legal destination, tells you who could capture it and who would defend it if you put it down there.
- **Shift+X** asks the opposite: what the piece on the square attacks and defends. With a piece in hand, what it would attack from that destination.
- **A** says how far the piece on the square gets: for a queen, a rook or a bishop, one direction at a time, with the piece each line runs into (“Up, as far as a8, where there is a white rook”); for the others, what they can capture and the squares they can go to. It leaves checks aside, but says when the piece is pinned.
- **Shift+L** says which lines the last move opened or closed for the queens, rooks and bishops that did not move, yours first: “White bishop on b2 now gets as far as g7, where there is a black pawn”.
- **E** takes you to the piece you have just heard about, in any of these answers or in a move. When there were several, a menu lists them in the order you heard them. **Shift+E** goes back to where you were before you started. A piece in your hand stays there.
- **O** takes you to a particular piece. You hear two tones and “Which piece?”; then press its letter: K for the king, Q for the queen, R for a rook, B for a bishop, N for a knight or P for a pawn. With **Shift** and the letter you go to your opponent's pieces: O and then Shift+Q is their queen. When there are several of a kind, you hear which one it is (“White rook, a1, 1 of 2”), and you press the two keys again for the next. There is no hurry: it waits until you press something, and **Escape** cancels it. **Shift+E** takes you back from there too.
- **H** opens the moves of the match as a table, with each move in notation and in words.

### Building a picture of the board

- **V** opens an overview you can read at your own pace, area by area: each king and the pieces next to it, the pawns, the four centre squares, the open files (those without pawns) and, at the end, the eight ranks one by one. It shows the position at the moment you open it.
- **R** reads the whole rank of the square you are on, and **Shift+R** its file. Empty squares are said together: "Rank 4: empty a4 to c4, white pawn d4, empty e4 to h4".
- **The numbers 1 to 8** above the letters read that rank from anywhere, and with **Shift** they read the files, from 1 for file a to 8 for file h. The number pad is left to your screen reader.

None of these keys moves you from your square. Ranks are read from left to right as you have the board in front of you, and files from your side to your opponent's.

### Following lines and diagonals

The keys **U**, **I**, **J** and **K** form a square on the keyboard, and each one moves you towards its corner: U up and to the left, I up and to the right, J down and to the left, and K down and to the right.

Add **Shift** to one of them, or to an arrow key, to run along the line to the next piece, as if you were sliding a finger. You hear how many empty squares are in between: "3 empty squares, then black bishop, g7". If there is no piece, you reach the edge.

### Moving around the game

- **Escape** from any other panel returns to the board.
- **Ctrl+F6** and **Ctrl+Shift+F6** move between the areas of the game.
- **Ctrl+Shift+R** opens the chat and puts you in the message box.

## The keyboard

- **Arrow keys**: move one square.
- **U**, **I**, **J** and **K**: move one square diagonally.
- **Shift** with an arrow key or with U, I, J or K: go to the next piece in that direction, or to the edge.
- **Home** and **End**: first and last square of the row.
- **Enter** or **Space**: pick up the piece on this square, or play the piece you are holding here.
- **Escape**: put the piece back.
- **D** and **Shift+D**: next and previous legal destination of the piece you are holding. With no piece in hand, next and previous piece that can move.
- **G**: type a move.
- **P** and **Shift+P**: list your pieces, and your opponent's.
- **N** and **Shift+N**: go to the next and the previous square with a piece on it.
- **M**: go to your king.
- **X**: who attacks and defends the piece on this square, or the one in your hand if you put it down here.
- **Shift+X**: what the piece on this square attacks and defends.
- **A**: how far the piece on this square gets.
- **E**: go to the piece you have just heard about, or choose it when there are several. **Shift+E**: go back.
- **O** and then the letter of a piece: go to that piece. With **Shift** and the letter, to your opponent's.
- **Shift+F10** or the menu key: the menu of this square.
- **R** and **Shift+R**: the whole rank and the whole file of this square.
- **1** to **8**: that rank. With **Shift**, that file, from a to h.
- **V**: the board overview.
- **B**: whether this square is light or dark.
- **S** and **Shift+S**: the state of your side, and of your opponent's side.
- **L**: the last move. **Shift+L**: the lines it opened or closed.
- **H**: the list of moves.
- **C**: which colour you are playing.
- **T**: whose turn it is and, with a clock, the time each player has left.
- **Q**: resign the match, after asking you to confirm.
- **Alt+F1** turns on keyboard help: each key you press says what it does, without doing it, until you press **Escape**.
- **F1** opens this guide, **Ctrl+F1** lists every shortcut and **Ctrl+Shift+F1** reads the rules of this match.

## Advice for your first matches

- Start by moving the pawns on files d and e, which gives your other pieces room.
- Bring out knights and bishops early, and castle soon to keep your king safe.
- Before each move, ask yourself what your opponent's last move threatens.
- If you lose track of the position, open the overview with **V** or from **More game actions**, or read the ranks with the numbers from 8 to 1.
- Before you put a piece down on a square, press **X** there, or open the menu of the square, to find out who could capture it.
