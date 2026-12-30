using CorroServer.Models;
using CorroServer.Services.Rules;

namespace CorroServer.Services.Commands;

/// <summary>
/// Turn flow of the chess family, on top of the pure <see cref="ChessRulebook"/>. The SERVER
/// owns the voice: a move is one sentence naming the piece and both squares, followed by check
/// and by the turn, so nobody needs to see the board to follow the game.
/// </summary>
internal static class ChessTurnFlow
{
	/// <summary>The chess state of a running match, or the refusal to answer with.</summary>
	public static ErrorResponse? RequirePlaying(GameContext context, out ChessState chess)
	{
		chess = context.GameState.Chess!;
		return context.GameState is { Chess.Outcome: null, IsGameOver: false }
			? null
			: new ErrorResponse { Message = "There is no chess match in play", Code = "CHESS_NOT_PLAYING" };
	}

	public static async Task AnnounceMoveAsync(Player player, ChessMoveRecord move, GameContext context)
	{
		var key = move switch
		{
			{ Castling: "short" } => "game.chess_castled_short",
			{ Castling: not null } => "game.chess_castled_long",
			{ EnPassant: true } => "game.chess_captured_en_passant",
			{ Promotion: not null, Captured: not null } => "game.chess_captured_and_promoted",
			{ Promotion: not null } => "game.chess_promoted",
			{ Captured: not null } => "game.chess_captured",
			_ => "game.chess_moved",
		};
		var vars = new Dictionary<string, object>
		{
			["player"] = player.Name,
			["actorId"] = player.Id,
			["piece"] = PieceKey(move.Piece),
			["from"] = move.Uci[..2],
			["to"] = move.Uci[2..4],
		};
		if (move.Captured is { } captured)
		{
			vars["captured"] = PieceKey(captured);
		}

		if (move.Promotion is { } promotion)
		{
			vars["promotion"] = PromotedPieceKey(promotion);
		}

		await context.Announce(key, vars);
	}

	/// <summary>The translation key of a piece WITH its article ("the knight"), nested by the
	/// sentences above, because its gender is the locale's business.</summary>
	private static string PieceKey(string letter) => letter switch
	{
		"p" => "game.chess_the_pawn",
		"n" => "game.chess_the_knight",
		"b" => "game.chess_the_bishop",
		"r" => "game.chess_the_rook",
		"q" => "game.chess_the_queen",
		_ => "game.chess_the_king",
	};

	/// <summary>The same piece with an INDEFINITE article ("a queen"): what a pawn becomes.</summary>
	private static string PromotedPieceKey(string letter) => letter switch
	{
		"n" => "game.chess_a_knight",
		"b" => "game.chess_a_bishop",
		"r" => "game.chess_a_rook",
		_ => "game.chess_a_queen",
	};

	/// <summary>Closes the match when the position (or the players) decided it.</summary>
	public static async Task FinishAsync(string outcome, GameContext context)
	{
		var state = context.GameState;
		var chess = state.Chess!;
		var toMove = context.Helper.GetPlayer(ChessRulebook.PlayerToMove(chess))!;
		ChessClock.Stop(chess, DateTime.UtcNow);
		ChessRulebook.Finish(chess, outcome);
		state.IsGameOver = true;
		state.CurrentTurn = null;

		if (outcome is ChessOutcome.Checkmate or ChessOutcome.Timeout)
		{
			var winner = context.Helper.GetPlayer(ChessRulebook.OpponentOf(chess, toMove.Id))!;
			(winner.FinishPlace, toMove.FinishPlace) = (1, 2);
			winner.Status = toMove.Status = PlayerStatus.Finished;
			state.WinnerId = winner.Id;
			state.WinnerName = winner.Name;
			if (outcome == ChessOutcome.Checkmate)
			{
				await context.Announce("game.chess_checkmate", null);
			}
			else
			{
				await context.Announce("game.chess_timeout", new() { ["player"] = toMove.Name, ["actorId"] = toMove.Id });
			}

			await context.Announce("game.game_over", new() { ["winner"] = winner.Name, ["actorId"] = winner.Id });
			return;
		}

		// A draw has no winner to name: both players share the first place.
		foreach (var player in state.Players)
		{
			player.FinishPlace = 1;
			player.Status = PlayerStatus.Finished;
		}

		await context.Announce(outcome switch
		{
			ChessOutcome.Stalemate => "game.chess_draw_stalemate",
			ChessOutcome.Repetition => "game.chess_draw_repetition",
			ChessOutcome.FiftyMoves => "game.chess_draw_fifty_moves",
			ChessOutcome.InsufficientMaterial => "game.chess_draw_insufficient_material",
			ChessOutcome.TimeoutDraw => "game.chess_draw_timeout",
			_ => "game.chess_draw_agreement",
		}, new() { ["player"] = toMove.Name });
	}

	/// <summary>Ends the match if the player on turn has no time left, whoever asked for something and
	/// whatever it was: a move sent after the flag fell is too late. Null while there is time.</summary>
	public static async Task<ServerResponse?> TimeOutAsync(GameContext context)
	{
		var chess = context.GameState.Chess!;
		if (!ChessClock.FlagFell(chess, DateTime.UtcNow))
		{
			return null;
		}

		var position = ChessRulebook.Position(chess);
		await FinishAsync(position.CouldMate(!position.WhiteToMove) ? ChessOutcome.Timeout : ChessOutcome.TimeoutDraw, context);
		return new ChessActionResponse { Action = "timeout", GameEnded = true };
	}

	public static Task AnnounceDrawDeclinedAsync(Player decliner, GameContext context)
		=> context.Announce("game.chess_draw_declined",
			new() { ["player"] = decliner.Name, ["actorId"] = decliner.Id });
}

public sealed class ChessMoveHandler : PlayerCommandHandler<ChessMoveCommand>
{
	protected override async Task<ServerResponse> HandleAsync(ChessMoveCommand command, Player player, GameContext context)
	{
		if (ChessTurnFlow.RequirePlaying(context, out var chess) is { } refusal)
		{
			return refusal;
		}

		if (await ChessTurnFlow.TimeOutAsync(context) is { } timedOut)
		{
			return timedOut;
		}

		if (ChessRulebook.PlayerToMove(chess) != player.Id)
		{
			return new ErrorResponse { Message = "It is not your turn", Code = "NOT_YOUR_TURN" };
		}

		// A move chosen over an older position (a double activation, an engine that answered
		// late) must not be reinterpreted on the current one.
		if (command.Ply != chess.Moves.Count)
		{
			return new ErrorResponse { Message = "The position has changed since that move was chosen", Code = "CHESS_STALE_MOVE" };
		}

		if (ChessMove.Parse(command.Move) is not { } move || !ChessRulebook.Position(chess).IsLegal(move))
		{
			return new ErrorResponse { Message = "That move is not legal", Code = "CHESS_ILLEGAL_MOVE" };
		}

		var record = ChessRulebook.Play(chess, move);
		var clocksStarted = ChessClock.Press(chess, DateTime.UtcNow);
		await ChessTurnFlow.AnnounceMoveAsync(player, record, context);

		if (chess.Outcome is { } outcome)
		{
			await ChessTurnFlow.FinishAsync(outcome, context);
			return new ChessActionResponse { Action = "move", GameEnded = true };
		}

		// Playing on answers the rival's draw offer; the mover's own offer stays on the table.
		if (chess.DrawOfferedBy is { } offerer && offerer != player.Id)
		{
			chess.DrawOfferedBy = null;
			await ChessTurnFlow.AnnounceDrawDeclinedAsync(player, context);
		}

		var next = context.Helper.GetPlayer(ChessRulebook.PlayerToMove(chess))!;
		context.GameState.CurrentTurn = next.Id;
		if (chess.InCheck)
		{
			await context.Announce("game.chess_check", new() { ["player"] = next.Name, ["actorId"] = next.Id });
		}

		if (clocksStarted)
		{
			await context.Announce("game.chess_clock_started", null);
		}

		// Only the player on turn is told: with two players who simply alternate, repeating it
		// to whoever has just moved is noise after every single move.
		await context.Announcer.ToPlayer(next.Id, "game.turn_of_self",
			new() { ["player"] = next.Name, ["actorId"] = next.Id });
		return new ChessActionResponse { Action = "move" };
	}
}

public sealed class ChessOfferDrawHandler : PlayerCommandHandler<ChessOfferDrawCommand>
{
	protected override async Task<ServerResponse> HandleAsync(ChessOfferDrawCommand command, Player player, GameContext context)
	{
		if (ChessTurnFlow.RequirePlaying(context, out var chess) is { } refusal)
		{
			return refusal;
		}

		if (await ChessTurnFlow.TimeOutAsync(context) is { } timedOut)
		{
			return timedOut;
		}

		// Two offers that crossed on the wire: both players have asked for the draw, so it is agreed.
		if (chess.DrawOfferedBy is { } offerer && offerer != player.Id)
		{
			await ChessTurnFlow.FinishAsync(ChessOutcome.Agreement, context);
			return new ChessActionResponse { Action = "offer_draw", GameEnded = true };
		}

		if (!ChessRulebook.CanOfferDraw(chess, player.Id))
		{
			return new ErrorResponse { Message = "A draw cannot be offered again yet", Code = "CHESS_DRAW_ALREADY_OFFERED" };
		}

		ChessRulebook.OfferDraw(chess, player.Id);
		await context.Announce("game.chess_draw_offered", new() { ["player"] = player.Name, ["actorId"] = player.Id });
		return new ChessActionResponse { Action = "offer_draw" };
	}
}

public sealed class ChessAnswerDrawHandler : PlayerCommandHandler<ChessAnswerDrawCommand>
{
	protected override async Task<ServerResponse> HandleAsync(ChessAnswerDrawCommand command, Player player, GameContext context)
	{
		if (ChessTurnFlow.RequirePlaying(context, out var chess) is { } refusal)
		{
			return refusal;
		}

		if (await ChessTurnFlow.TimeOutAsync(context) is { } timedOut)
		{
			return timedOut;
		}

		if (chess.DrawOfferedBy is not { } offerer || offerer == player.Id)
		{
			return new ErrorResponse { Message = "There is no draw offer to answer", Code = "CHESS_NO_DRAW_OFFER" };
		}

		if (command.Accept)
		{
			await ChessTurnFlow.FinishAsync(ChessOutcome.Agreement, context);
			return new ChessActionResponse { Action = "answer_draw", GameEnded = true };
		}

		chess.DrawOfferedBy = null;
		await ChessTurnFlow.AnnounceDrawDeclinedAsync(player, context);
		return new ChessActionResponse { Action = "answer_draw" };
	}
}

/// <summary>The clock service saw a deadline pass. The rules look at the clock again: a move may have
/// been accepted at the very last moment.</summary>
public sealed class ChessExpireClockHandler : ICommandHandler<ChessExpireClockCommand>
{
	public async Task<ServerResponse> HandleAsync(ChessExpireClockCommand command, GameContext context)
		=> ChessTurnFlow.RequirePlaying(context, out _)
			?? await ChessTurnFlow.TimeOutAsync(context)
			?? new ErrorResponse { Message = "Time remains", Code = "CHESS_TIME_REMAINING" };
}
