using System.Globalization;
using System.Text;

namespace CorroServer.Services.Rules;

/// <summary>
/// One move in coordinates: squares are 0..63 with a1 = 0, b1 = 1 … h8 = 63, and
/// <see cref="Promotion"/> is the lowercase letter of the chosen piece (q, r, b, n) or null.
/// Its text form is the UCI notation ("e2e4", "e7e8q"), which is also what travels on the wire.
/// </summary>
public readonly record struct ChessMove(int From, int To, char? Promotion = null)
{
	public string ToUci()
		=> ChessPosition.SquareName(From) + ChessPosition.SquareName(To) + Promotion;

	/// <summary>Parses UCI notation strictly; anything malformed answers null, never throws.</summary>
	public static ChessMove? Parse(string? uci)
	{
		if (uci is not { Length: 4 or 5 }
			|| ChessPosition.SquareIndex(uci[..2]) is not { } from
			|| ChessPosition.SquareIndex(uci[2..4]) is not { } to)
		{
			return null;
		}

		if (uci.Length == 4)
		{
			return new ChessMove(from, to);
		}

		return uci[4] is 'q' or 'r' or 'b' or 'n' ? new ChessMove(from, to, uci[4]) : null;
	}
}

/// <summary>
/// An immutable chess position plus the movement rules over it. Pure and self-contained: it
/// knows nothing of players, turns of a table or announcements, so the whole movement half of
/// the game is provable with the standard perft counts.
///
/// Pieces use the FEN letters: uppercase for White, lowercase for Black, '\0' for empty.
/// The en-passant square is kept ONLY when a legal en-passant capture really exists. That is
/// what the repetition rule compares, so two positions are equal exactly when their
/// <see cref="RepetitionKey"/> is equal.
/// </summary>
public sealed class ChessPosition
{
	public const string InitialFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

	private static readonly (int File, int Rank)[] Diagonals = { (1, 1), (1, -1), (-1, 1), (-1, -1) };
	private static readonly (int File, int Rank)[] Straights = { (1, 0), (-1, 0), (0, 1), (0, -1) };
	private static readonly (int File, int Rank)[] AllDirections = Diagonals.Concat(Straights).ToArray();
	private static readonly (int File, int Rank)[] KnightJumps =
	{
		(1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2),
	};
	private static readonly char[] PromotionPieces = { 'q', 'r', 'b', 'n' };

	private readonly char[] _board;
	private List<ChessMove>? _legalMoves;

	public bool WhiteToMove { get; }

	/// <summary>Remaining castling rights in FEN order ("KQkq"), empty when none are left.</summary>
	public string Castling { get; }

	/// <summary>The square a pawn may capture onto en passant, only when such a capture is legal.</summary>
	public int? EnPassant { get; }

	/// <summary>Half-moves since the last capture or pawn move (the fifty-move rule).</summary>
	public int HalfmoveClock { get; }

	public int FullmoveNumber { get; }

	private ChessPosition(char[] board, bool whiteToMove, string castling, int? enPassant,
		int halfmoveClock, int fullmoveNumber)
	{
		_board = board;
		WhiteToMove = whiteToMove;
		Castling = castling;
		HalfmoveClock = halfmoveClock;
		FullmoveNumber = fullmoveNumber;
		EnPassant = enPassant is { } square && HasLegalEnPassant(square) ? square : null;
	}

	/// <summary>The piece letter standing on a square, or '\0'.</summary>
	public char this[int square] => _board[square];

	public static int FileOf(int square) => square & 7;

	public static int RankOf(int square) => square >> 3;

	public static string SquareName(int square)
		=> $"{(char)('a' + FileOf(square))}{(char)('1' + RankOf(square))}";

	public static int? SquareIndex(string? name)
		=> name is { Length: 2 } && name[0] is >= 'a' and <= 'h' && name[1] is >= '1' and <= '8'
			? ((name[1] - '1') * 8) + (name[0] - 'a')
			: null;

	// ── FEN ──────────────────────────────────────────────────────────────────

	/// <summary>Reads a FEN. Throws <see cref="FormatException"/> naming the first problem.</summary>
	public static ChessPosition FromFen(string fen)
	{
		var fields = (fen ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries);
		if (fields.Length != 6)
		{
			throw new FormatException("a FEN needs exactly six fields.");
		}

		var board = ReadBoard(fields[0]);
		if (board.Count(p => p == 'K') != 1 || board.Count(p => p == 'k') != 1)
		{
			throw new FormatException("each side needs exactly one king.");
		}

		if (board.Where((p, square) => (p is 'P' or 'p') && (RankOf(square) is 0 or 7)).Any())
		{
			throw new FormatException("a pawn cannot stand on the first or last rank.");
		}

		if (fields[1] is not ("w" or "b"))
		{
			throw new FormatException("the side to move must be 'w' or 'b'.");
		}

		if (fields[2] != "-" && (fields[2].Any(c => !"KQkq".Contains(c)) || fields[2].Distinct().Count() != fields[2].Length))
		{
			throw new FormatException("castling rights must be '-' or a subset of 'KQkq'.");
		}

		var whiteToMove = fields[1] == "w";
		int? enPassant = null;
		if (fields[3] != "-")
		{
			enPassant = SquareIndex(fields[3]);
			if (enPassant is not { } target || RankOf(target) != (whiteToMove ? 5 : 2))
			{
				throw new FormatException("the en-passant square is not possible for the side to move.");
			}
		}

		if (!int.TryParse(fields[4], NumberStyles.None, CultureInfo.InvariantCulture, out var halfmoves)
			|| !int.TryParse(fields[5], NumberStyles.None, CultureInfo.InvariantCulture, out var fullmoves)
			|| fullmoves < 1)
		{
			throw new FormatException("the move counters must be whole numbers.");
		}

		// A right whose king or rook is not at home is meaningless; dropping it keeps the
		// castling generator free of impossible cases.
		var castling = new string("KQkq".Where(c => fields[2].Contains(c) && CanStillCastle(board, c)).ToArray());
		var position = new ChessPosition(board, whiteToMove, castling, enPassant, halfmoves, fullmoves);
		if (position.IsAttacked(position.KingSquare(!whiteToMove), whiteToMove))
		{
			throw new FormatException("the side that is not to move cannot be in check.");
		}

		return position;
	}

	private static char[] ReadBoard(string placement)
	{
		var ranks = placement.Split('/');
		if (ranks.Length != 8)
		{
			throw new FormatException("the board needs eight ranks.");
		}

		var board = new char[64];
		for (var row = 0; row < 8; row++)
		{
			var file = 0;
			foreach (var c in ranks[row])
			{
				if (c is >= '1' and <= '8')
				{
					file += c - '0';
				}
				else if ("PNBRQKpnbrqk".Contains(c) && file < 8)
				{
					board[((7 - row) * 8) + file++] = c;
				}
				else
				{
					throw new FormatException($"unexpected '{c}' in the board.");
				}
			}

			if (file != 8)
			{
				throw new FormatException($"rank {8 - row} does not add up to eight squares.");
			}
		}

		return board;
	}

	private static bool CanStillCastle(char[] board, char right) => right switch
	{
		'K' => board[4] == 'K' && board[7] == 'R',
		'Q' => board[4] == 'K' && board[0] == 'R',
		'k' => board[60] == 'k' && board[63] == 'r',
		_ => board[60] == 'k' && board[56] == 'r',
	};

	public string ToFen() => $"{RepetitionKey} {HalfmoveClock} {FullmoveNumber}";

	/// <summary>The first four FEN fields: what "the same position" means for repetition.</summary>
	public string RepetitionKey
	{
		get
		{
			var text = new StringBuilder(80);
			for (var rank = 7; rank >= 0; rank--)
			{
				var empty = 0;
				for (var file = 0; file < 8; file++)
				{
					var piece = _board[(rank * 8) + file];
					if (piece == '\0')
					{
						empty++;
						continue;
					}

					if (empty > 0)
					{
						text.Append(empty);
						empty = 0;
					}

					text.Append(piece);
				}

				if (empty > 0)
				{
					text.Append(empty);
				}

				if (rank > 0)
				{
					text.Append('/');
				}
			}

			text.Append(WhiteToMove ? " w " : " b ");
			text.Append(Castling.Length > 0 ? Castling : "-");
			text.Append(' ').Append(EnPassant is { } square ? SquareName(square) : "-");
			return text.ToString();
		}
	}

	// ── Attacks and check ────────────────────────────────────────────────────

	public bool InCheck => IsAttacked(KingSquare(WhiteToMove), !WhiteToMove);

	public int KingSquare(bool white) => Array.IndexOf(_board, white ? 'K' : 'k');

	private bool IsAttacked(int square, bool byWhite) => IsAttacked(_board, square, byWhite);

	private static bool IsAttacked(char[] board, int square, bool byWhite)
	{
		char Own(char piece) => byWhite ? char.ToUpperInvariant(piece) : piece;

		// A white pawn attacks upwards, so the attacker stands one rank BELOW the square.
		var pawnRank = byWhite ? -1 : 1;
		if (Holds(board, square, -1, pawnRank, Own('p')) || Holds(board, square, 1, pawnRank, Own('p')))
		{
			return true;
		}

		if (KnightJumps.Any(j => Holds(board, square, j.File, j.Rank, Own('n')))
			|| AllDirections.Any(d => Holds(board, square, d.File, d.Rank, Own('k'))))
		{
			return true;
		}

		return SliderHits(board, square, Diagonals, Own('b'), Own('q'))
			|| SliderHits(board, square, Straights, Own('r'), Own('q'));
	}

	private static bool SliderHits(char[] board, int square, (int File, int Rank)[] directions, char slider, char queen)
	{
		foreach (var (file, rank) in directions)
		{
			for (var at = Step(square, file, rank); at is { } target; at = Step(target, file, rank))
			{
				var piece = board[target];
				if (piece == '\0')
				{
					continue;
				}

				if (piece == slider || piece == queen)
				{
					return true;
				}

				break;
			}
		}

		return false;
	}

	private static bool Holds(char[] board, int square, int file, int rank, char piece)
		=> Step(square, file, rank) is { } target && board[target] == piece;

	private static int? Step(int square, int file, int rank)
	{
		var toFile = FileOf(square) + file;
		var toRank = RankOf(square) + rank;
		return toFile is >= 0 and < 8 && toRank is >= 0 and < 8 ? (toRank * 8) + toFile : null;
	}

	// ── Moves ────────────────────────────────────────────────────────────────

	/// <summary>Every legal move, in a stable order (by origin square, then generation order).</summary>
	public IReadOnlyList<ChessMove> LegalMoves
		=> _legalMoves ??= PseudoLegalMoves().Where(LeavesKingSafe).ToList();

	public bool IsLegal(ChessMove move) => LegalMoves.Contains(move);

	private bool LeavesKingSafe(ChessMove move)
	{
		var after = BoardAfter(move);
		return !IsAttacked(after, Array.IndexOf(after, WhiteToMove ? 'K' : 'k'), !WhiteToMove);
	}

	private bool HasLegalEnPassant(int target)
	{
		var pawn = WhiteToMove ? 'P' : 'p';
		var behind = WhiteToMove ? -1 : 1;
		// The captured pawn must really be there: a FEN can name any square it likes.
		if (_board[target] != '\0' || !Holds(_board, target, 0, behind, WhiteToMove ? 'p' : 'P'))
		{
			return false;
		}

		return new[] { -1, 1 }.Any(side => Holds(_board, target, side, behind, pawn)
			&& LeavesKingSafeEnPassant(Step(target, side, behind)!.Value, target));
	}

	private bool LeavesKingSafeEnPassant(int from, int target)
	{
		var after = (char[])_board.Clone();
		after[target] = after[from];
		after[from] = '\0';
		after[target + (WhiteToMove ? -8 : 8)] = '\0';
		return !IsAttacked(after, Array.IndexOf(after, WhiteToMove ? 'K' : 'k'), !WhiteToMove);
	}

	private IEnumerable<ChessMove> PseudoLegalMoves()
	{
		for (var from = 0; from < 64; from++)
		{
			var piece = _board[from];
			if (piece == '\0' || IsWhite(piece) != WhiteToMove)
			{
				continue;
			}

			var moves = char.ToLowerInvariant(piece) switch
			{
				'p' => PawnMoves(from),
				'n' => Steps(from, KnightJumps),
				'b' => Slides(from, Diagonals),
				'r' => Slides(from, Straights),
				'q' => Slides(from, AllDirections),
				_ => Steps(from, AllDirections).Concat(CastlingMoves(from)),
			};
			foreach (var move in moves)
			{
				yield return move;
			}
		}
	}

	private IEnumerable<ChessMove> PawnMoves(int from)
	{
		var forward = WhiteToMove ? 1 : -1;
		// A pawn never stands on the last rank, so the square ahead always exists.
		var ahead = Step(from, 0, forward)!.Value;
		if (_board[ahead] == '\0')
		{
			foreach (var move in WithPromotions(from, ahead))
			{
				yield return move;
			}

			if (RankOf(from) == (WhiteToMove ? 1 : 6) && _board[ahead + (8 * forward)] == '\0')
			{
				yield return new ChessMove(from, ahead + (8 * forward));
			}
		}

		foreach (var side in new[] { -1, 1 })
		{
			if (Step(from, side, forward) is { } target && (IsEnemy(target) || target == EnPassant))
			{
				foreach (var move in WithPromotions(from, target))
				{
					yield return move;
				}
			}
		}
	}

	private static IEnumerable<ChessMove> WithPromotions(int from, int to)
		=> RankOf(to) is 0 or 7
			? PromotionPieces.Select(piece => new ChessMove(from, to, piece))
			: new[] { new ChessMove(from, to) };

	private IEnumerable<ChessMove> Steps(int from, (int File, int Rank)[] offsets)
	{
		foreach (var (file, rank) in offsets)
		{
			if (Step(from, file, rank) is { } target && (_board[target] == '\0' || IsEnemy(target)))
			{
				yield return new ChessMove(from, target);
			}
		}
	}

	private IEnumerable<ChessMove> Slides(int from, (int File, int Rank)[] directions)
	{
		foreach (var (file, rank) in directions)
		{
			for (var at = Step(from, file, rank); at is { } target; at = Step(target, file, rank))
			{
				if (_board[target] == '\0')
				{
					yield return new ChessMove(from, target);
					continue;
				}

				if (IsEnemy(target))
				{
					yield return new ChessMove(from, target);
				}

				break;
			}
		}
	}

	/// <summary>Castling is written as the king's two-square move. The king may not start in
	/// check nor cross an attacked square; the landing square is covered by the legality filter.</summary>
	private IEnumerable<ChessMove> CastlingMoves(int king)
	{
		if (Castling.Length == 0 || InCheck)
		{
			yield break;
		}

		if (Castling.Contains(WhiteToMove ? 'K' : 'k')
			&& _board[king + 1] == '\0' && _board[king + 2] == '\0'
			&& !IsAttacked(king + 1, !WhiteToMove))
		{
			yield return new ChessMove(king, king + 2);
		}

		if (Castling.Contains(WhiteToMove ? 'Q' : 'q')
			&& _board[king - 1] == '\0' && _board[king - 2] == '\0' && _board[king - 3] == '\0'
			&& !IsAttacked(king - 1, !WhiteToMove))
		{
			yield return new ChessMove(king, king - 2);
		}
	}

	public bool IsCastling(ChessMove move)
		=> _board[move.From] is 'K' or 'k' && Math.Abs(move.To - move.From) == 2;

	public bool IsEnPassant(ChessMove move)
		=> move.To == EnPassant && _board[move.From] is 'P' or 'p' && FileOf(move.From) != FileOf(move.To)
			&& _board[move.To] == '\0';

	/// <summary>The square whose piece this move captures (behind the target en passant), or null.</summary>
	public int? CapturedSquare(ChessMove move)
		=> IsEnPassant(move) ? move.To + (WhiteToMove ? -8 : 8)
			: _board[move.To] != '\0' ? move.To
			: null;

	private char[] BoardAfter(ChessMove move)
	{
		var after = (char[])_board.Clone();
		if (CapturedSquare(move) is { } captured)
		{
			after[captured] = '\0';
		}

		var piece = after[move.From];
		after[move.From] = '\0';
		after[move.To] = move.Promotion is { } promotion
			? WhiteToMove ? char.ToUpperInvariant(promotion) : promotion
			: piece;

		if (IsCastling(move))
		{
			var kingSide = move.To > move.From;
			var rookFrom = kingSide ? move.From + 3 : move.From - 4;
			after[kingSide ? move.From + 1 : move.From - 1] = after[rookFrom];
			after[rookFrom] = '\0';
		}

		return after;
	}

	/// <summary>The position after a LEGAL move; an illegal one throws.</summary>
	public ChessPosition Play(ChessMove move)
	{
		if (!IsLegal(move))
		{
			throw new InvalidOperationException($"illegal move {move.ToUci()}.");
		}

		var pawnMove = _board[move.From] is 'P' or 'p';
		var resetsClock = pawnMove || CapturedSquare(move) != null;
		var after = BoardAfter(move);
		// Rights only ever shrink, so a rook that comes back home does not regain them: the
		// moves that touch a king or rook square strike the right out for good.
		var castling = new string(Castling.Where(right => !Touches(move, right)).ToArray());
		int? enPassant = pawnMove && Math.Abs(move.To - move.From) == 16 ? (move.From + move.To) / 2 : null;
		return new ChessPosition(after, !WhiteToMove, castling, enPassant,
			resetsClock ? 0 : HalfmoveClock + 1,
			WhiteToMove ? FullmoveNumber : FullmoveNumber + 1);
	}

	private static bool Touches(ChessMove move, char right)
	{
		var (king, rook) = right switch
		{
			'K' => (4, 7),
			'Q' => (4, 0),
			'k' => (60, 63),
			_ => (60, 56),
		};
		return move.From == king || move.From == rook || move.To == rook;
	}

	public static bool IsWhite(char piece) => piece is >= 'A' and <= 'Z';

	private bool IsEnemy(int square) => _board[square] != '\0' && IsWhite(_board[square]) != WhiteToMove;

	// ── Endings the position alone decides ───────────────────────────────────

	public bool IsCheckmate => InCheck && LegalMoves.Count == 0;

	public bool IsStalemate => !InCheck && LegalMoves.Count == 0;

	/// <summary>No sequence of legal moves can mate: bare kings, one minor piece, or only
	/// bishops that all stand on the same colour. Two knights are NOT included — a mate exists.</summary>
	public bool IsInsufficientMaterial
	{
		get
		{
			var others = Enumerable.Range(0, 64).Where(s => _board[s] is not ('\0' or 'K' or 'k')).ToList();
			if (others.Count == 0)
			{
				return true;
			}

			if (others.Count == 1)
			{
				return _board[others[0]] is 'B' or 'b' or 'N' or 'n';
			}

			return others.All(s => _board[s] is 'B' or 'b')
				&& others.Select(s => (FileOf(s) + RankOf(s)) & 1).Distinct().Count() == 1;
		}
	}

	/// <summary>Whether this side could still mate by SOME sequence of legal moves, however poorly the
	/// other defends: what decides if running out of time loses or draws. The other side's own pieces
	/// count, because they can smother their king.</summary>
	public bool CouldMate(bool white)
	{
		var others = Enumerable.Range(0, 64).Where(s => _board[s] is not ('\0' or 'K' or 'k')).ToList();
		var own = others.Where(s => IsWhite(_board[s]) == white).Select(s => char.ToLowerInvariant(_board[s])).ToList();
		if (own.Count == 0)
		{
			return false;
		}

		if (own.Any(piece => piece is 'p' or 'r' or 'q'))
		{
			return true;
		}

		if (own.Contains('n'))
		{
			return own.Count > 1
				|| others.Any(s => IsWhite(_board[s]) != white && char.ToLowerInvariant(_board[s]) != 'q');
		}

		// Only bishops: they need another on the other colour, or a pawn or knight in the way.
		return others.Any(s => char.ToLowerInvariant(_board[s]) is 'p' or 'n')
			|| others.Where(s => char.ToLowerInvariant(_board[s]) == 'b')
				.Select(s => (FileOf(s) + RankOf(s)) & 1).Distinct().Count() > 1;
	}

	// ── Notation ─────────────────────────────────────────────────────────────

	/// <summary>Standard algebraic notation with English piece letters ("Nbd7", "exd6", "O-O+", "e8=Q#").</summary>
	public string ToSan(ChessMove move)
	{
		var after = Play(move);
		var suffix = after.IsCheckmate ? "#" : after.InCheck ? "+" : "";
		if (IsCastling(move))
		{
			return (move.To > move.From ? "O-O" : "O-O-O") + suffix;
		}

		var piece = char.ToUpperInvariant(_board[move.From]);
		var capture = CapturedSquare(move) != null ? "x" : "";
		var target = SquareName(move.To);
		if (piece == 'P')
		{
			var origin = capture.Length > 0 ? SquareName(move.From)[..1] : "";
			var promotion = move.Promotion is { } chosen ? $"={char.ToUpperInvariant(chosen)}" : "";
			return origin + capture + target + promotion + suffix;
		}

		return piece + Disambiguation(move) + capture + target + suffix;
	}

	/// <summary>The least that tells this piece apart from others of its kind reaching the same
	/// square: the file if it is enough, else the rank, else both.</summary>
	private string Disambiguation(ChessMove move)
	{
		var rivals = LegalMoves
			.Where(m => m.To == move.To && m.From != move.From && _board[m.From] == _board[move.From])
			.Select(m => m.From)
			.ToList();
		var name = SquareName(move.From);
		if (rivals.Count == 0)
		{
			return "";
		}

		if (rivals.All(from => FileOf(from) != FileOf(move.From)))
		{
			return name[..1];
		}

		return rivals.All(from => RankOf(from) != RankOf(move.From)) ? name[1..] : name;
	}
}
