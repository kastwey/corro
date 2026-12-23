using CorroServer.Models;
using CorroServer.Services.Chess;
using CorroServer.Services.Rules;

namespace CorroServer.Services.Bots;

/// <summary>
/// The chess bot. <see cref="DecideAsync"/> asks the engine for a move at the seat's strength;
/// <see cref="Decide"/> is a small pure player that only looks at material and mate, used when the
/// engine fails in the middle of a match so the person across the board is never left waiting.
/// </summary>
public sealed class ChessBotPolicy : IBotPolicy
{
	/// <summary>Full moves a match must have lasted before the bot considers a draw.</summary>
	private const int MovesBeforeDraw = 20;

	private const int Mate = 1000;

	private readonly IChessEngine? _engine;
	private readonly ILogger<ChessBotPolicy>? _logger;

	public ChessBotPolicy(IChessEngine? engine = null, ILogger<ChessBotPolicy>? logger = null)
	{
		_engine = engine;
		_logger = logger;
	}

	public string GameType => "chess";

	public bool ThinksDuringPause => true;

	public BotStrengthRange Strength => ChessStrength.Range;

	public async Task<bool> IsReadyAsync(CancellationToken ct) => _engine != null && await _engine.IsReadyAsync(ct);

	public GameCommand? Decide(GameState view, string botId)
	{
		if (Playing(view) is not { } chess)
		{
			return null;
		}

		if (OfferIsPending(chess, botId))
		{
			var position = ChessRulebook.Position(chess);
			return Answer(botId, position.FullmoveNumber > MovesBeforeDraw
				&& Material(position, chess.WhitePlayerId == botId) <= 0);
		}

		return ChessRulebook.PlayerToMove(chess) == botId
			? MoveCommand(botId, GreedyMove(ChessRulebook.Position(chess)).ToUci(), chess.Moves.Count)
			: null;
	}

	public async Task<GameCommand?> DecideAsync(GameState view, string botId, CancellationToken ct)
	{
		// The offer is judged first: moving would refuse it without having looked at it.
		if (_engine is null || Playing(view) is not { } chess)
		{
			return Decide(view, botId);
		}

		var offered = OfferIsPending(chess, botId);
		if (offered && ChessRulebook.Position(chess).FullmoveNumber <= MovesBeforeDraw)
		{
			return Answer(botId, accept: false);
		}

		var myMove = ChessRulebook.PlayerToMove(chess) == botId;
		if (!offered && !myMove)
		{
			return null;
		}

		// The view is the live state (chess hides nothing), so everything the answer is checked
		// against is taken from it now.
		var played = chess.Moves;
		var legal = chess.LegalMoves;
		var elo = view.Players.FirstOrDefault(player => player.Id == botId)?.BotElo ?? Strength.Default;
		ChessEngineResult result;
		try
		{
			result = await _engine.SearchAsync(
				new ChessEngineRequest(chess.StartFen, played.Select(move => move.Uci).ToList(), elo), ct);
		}
		catch (ChessEngineException ex)
		{
			_logger?.LogWarning(ex, "The chess engine is not answering; bot {BotId} plays without it", botId);
			return Decide(view, botId);
		}

		if (offered)
		{
			// The engine speaks for whoever is to move, and an offer can arrive on either turn.
			return Answer(botId, accept: result.Score is { } score && (myMove ? score : -score) <= 0);
		}

		if (legal.Any(option => option.Uci == result.BestMove))
		{
			return MoveCommand(botId, result.BestMove, played.Count);
		}

		_logger?.LogWarning("The chess engine answered an illegal move ({Move}); bot {BotId} plays without it",
			result.BestMove, botId);
		return Decide(view, botId);
	}

	/// <summary>A move is stale once anything else was played, and also when the rival offered a
	/// draw while the bot was thinking: that offer deserves its own answer.</summary>
	public bool StillApplies(GameCommand command, GameState view, string botId)
		=> Playing(view) is { } chess && command switch
		{
			ChessMoveCommand move => move.Ply == chess.Moves.Count && !OfferIsPending(chess, botId),
			ChessAnswerDrawCommand => OfferIsPending(chess, botId),
			_ => true,
		};

	private static ChessState? Playing(GameState view)
		=> view is { IsGameOver: false, Chess: { Outcome: null } chess } ? chess : null;

	private static bool OfferIsPending(ChessState chess, string botId)
		=> chess.DrawOfferedBy is { } offerer && offerer != botId;

	private static ChessAnswerDrawCommand Answer(string botId, bool accept) => new() { PlayerId = botId, Accept = accept };

	private static ChessMoveCommand MoveCommand(string botId, string uci, int ply)
		=> new() { PlayerId = botId, Move = uci, Ply = ply };

	// ── The fallback player ──────────────────────────────────────────────────

	/// <summary>Mates if it can; otherwise wins the most material, counting the best recapture.</summary>
	private static ChessMove GreedyMove(ChessPosition position)
		=> position.LegalMoves.MaxBy(move =>
		{
			var after = position.Play(move);
			if (after.IsCheckmate)
			{
				return Mate;
			}

			// Stalemate throws away whatever lead there was, and is welcome when there was none.
			return after.LegalMoves.Count == 0
				? -Material(position, position.WhiteToMove)
				: Gain(position, move) - after.LegalMoves.Max(reply => Gain(after, reply));
		});

	private static int Gain(ChessPosition position, ChessMove move)
		=> (position.CapturedSquare(move) is { } square ? Value(position[square]) : 0)
			+ (move.Promotion is { } promotion ? Value(promotion) - Value('p') : 0);

	/// <summary>This side's material minus the other's.</summary>
	private static int Material(ChessPosition position, bool white)
		=> Enumerable.Range(0, 64).Select(square => position[square]).Where(piece => piece != '\0')
			.Sum(piece => char.IsUpper(piece) == white ? Value(piece) : -Value(piece));

	private static int Value(char piece) => char.ToLowerInvariant(piece) switch
	{
		'p' => 1,
		'n' or 'b' => 3,
		'r' => 5,
		'q' => 9,
		_ => 0,
	};
}
