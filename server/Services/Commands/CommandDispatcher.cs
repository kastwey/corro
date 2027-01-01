using CorroServer.Models;
using CorroServer.Services.Rules;

namespace CorroServer.Services.Commands;

/// <summary>
/// Dispatches commands to their appropriate handlers.
/// This is the central point for command execution, following OCP.
/// </summary>
public class CommandDispatcher
{
	private readonly Dictionary<Type, Func<GameCommand, GameContext, Task<ServerResponse>>> _handlers = new();

	public CommandDispatcher(ICorroRulebook rulebook, IAuctionRulebook auctionRulebook)
	{
		// Register all command handlers
		RegisterHandler(new RollDiceHandler(rulebook));
		RegisterHandler(new BuyPropertyHandler(rulebook));
		RegisterHandler(new EndTurnHandler(rulebook));
		RegisterHandler(new GetMoneyHandler());
		RegisterHandler(new GetReleasePassesHandler());
		RegisterHandler(new AnnounceTurnHandler());
		RegisterHandler(new BusChoiceHandler(rulebook));

		RegisterHandler(new MoveRacePieceHandler());

		// Journey family handlers (draw → play/discard, coup fourré answer).
		RegisterHandler(new JourneyDrawHandler());
		RegisterHandler(new JourneyPlayHandler());
		RegisterHandler(new JourneyDiscardHandler());
		RegisterHandler(new JourneyCoupHandler());
		RegisterHandler(new JourneyReleaseTurnHandler());

		// Assembly family handlers (play/discard).
		RegisterHandler(new AssemblyPlayHandler());
		RegisterHandler(new AssemblyDiscardHandler());

		// Draft family handler (the simultaneous pick; reveal/pass/scoring cascade from it).
		RegisterHandler(new DraftPickHandler());

		// Shedding family handlers (play/draw/keep).
		RegisterHandler(new SheddingPlayHandler());
		RegisterHandler(new SheddingDrawHandler());
		RegisterHandler(new SheddingKeepHandler());
		RegisterHandler(new SheddingDeclareLastCardHandler());
		RegisterHandler(new SheddingCatchLastCardHandler());

		// Exploding family handlers (play an action → the Nope window).
		RegisterHandler(new ExplodingPlayHandler());
		RegisterHandler(new ExplodingNopeHandler());
		RegisterHandler(new ExplodingDrawHandler());
		RegisterHandler(new ExplodingDefuseHandler());
		RegisterHandler(new ExplodingGiveHandler());
		RegisterHandler(new ExplodingResolveWindowHandler());

		// Trivia family handlers (choose judge at start → move after a roll → answer → judge).
		// A dice roll dispatches through the family's ProcessRoll, so no roll handler is needed.
		RegisterHandler(new TriviaChooseJudgeHandler());
		RegisterHandler(new TriviaMoveHandler());
		RegisterHandler(new TriviaAnswerHandler());
		RegisterHandler(new TriviaJudgeHandler());

		// Forbidden family: the clue-giver starts and resolves cards, the opposing monitor may
		// flag a violation, and the server clock ends the turn.
		RegisterHandler(new ForbiddenStartHandler());
		RegisterHandler(new ForbiddenCorrectHandler());
		RegisterHandler(new ForbiddenPassHandler());
		RegisterHandler(new ForbiddenViolationHandler());
		RegisterHandler(new ForbiddenExpireTurnHandler());

		// The break between rounds, in every family that has them
		RegisterHandler(new RoundReadyHandler());
		RegisterHandler(new EndRoundBreakHandler());

		// Categories family: the judge starts and rules the round, the writers fill their sheets,
		// and the authoritative clock closes the writing phase.
		RegisterHandler(new CategoriesStartRoundHandler());
		RegisterHandler(new CategoriesWriteHandler());
		RegisterHandler(new CategoriesFinishWritingHandler());
		RegisterHandler(new CategoriesRulePromptHandler());
		RegisterHandler(new CategoriesExpireRoundHandler());

		// Chess family: moves, and offering or answering a draw. Resigning is the shared leave flow.
		RegisterHandler(new ChessMoveHandler());
		RegisterHandler(new ChessOfferDrawHandler());
		RegisterHandler(new ChessExpireClockHandler());
		RegisterHandler(new ChessAnswerDrawHandler());

		// Holding handlers
		RegisterHandler(new PayReleaseCostHandler(rulebook));
		RegisterHandler(new UseReleasePassHandler(rulebook));

		// Auction handlers
		RegisterHandler(new PlaceBidHandler(auctionRulebook));
		RegisterHandler(new PassAuctionHandler(auctionRulebook));
		RegisterHandler(new EndAuctionHandler(auctionRulebook));

		// Property management handlers
		RegisterHandler(new MortgagePropertyHandler(rulebook));
		RegisterHandler(new UnmortgagePropertyHandler(rulebook));
		RegisterHandler(new SellBuildingsHandler(rulebook));
		RegisterHandler(new BuildHandler(rulebook));

		// Debt & bankruptcy handlers
		RegisterHandler(new DeclareBankruptcyHandler(rulebook));
		RegisterHandler(new GetDebtStatusHandler(rulebook));
		RegisterHandler(new ResolveDebtHandler(rulebook));

		// Trade handlers
		RegisterHandler(new ProposeTradeHandler(rulebook));
		RegisterHandler(new RespondTradeHandler(rulebook));
		RegisterHandler(new CancelTradeHandler(rulebook));
	}

	/// <summary>
	/// Registers a command handler for a specific command type. The handler is wrapped
	/// in a typed delegate so dispatch needs no reflection.
	/// </summary>
	public void RegisterHandler<TCommand>(ICommandHandler<TCommand> handler) where TCommand : GameCommand
	{
		_handlers[typeof(TCommand)] = (command, context) => handler.HandleAsync((TCommand)command, context);
	}

	/// <summary>
	/// Server-authoritative turn guard. Turn-bound commands (<see cref="GameCommand.RequiresTurn"/>)
	/// may only be executed by the player whose turn it currently is. Returns the error code to
	/// reject the command with, or null when it is allowed to proceed. Pure so it can be unit-tested
	/// without constructing a dispatcher.
	/// </summary>
	public static string? CheckTurn(GameCommand command, string? currentTurn)
		=> command.RequiresTurn && command.PlayerId != currentTurn ? "NOT_YOUR_TURN" : null;

	/// <summary>
	/// Trade freeze guard. While a player-to-player trade is pending, every state-mutating
	/// command is rejected EXCEPT the trade response (accept / decline) and cancellation, which
	/// are the only ways to resolve it. Read-only queries (<see cref="GameCommand.MutatesState"/>
	/// false) keep working so players can still inspect the board. Returns the rejection error
	/// code, or null when the command may proceed. Pure for unit testing.
	/// </summary>
	public static string? CheckTradeFreeze(GameCommand command, GameState state)
	{
		if (state.ActiveTrade is not { IsActive: true })
		{
			return null;
		}

		if (command is RespondTradeCommand or CancelTradeCommand or DeclareBankruptcyCommand)
		{
			return null;
		}

		return command.MutatesState ? "TRADE_IN_PROGRESS" : null;
	}

	/// <summary>
	/// Auction freeze guard. While an auction is running the game is frozen the same way a trade
	/// freezes it: every state-mutating command is rejected EXCEPT the auction actions (bid / pass)
	/// and the auction-ending command — the bid timeout ends the auction through the dispatcher too,
	/// so <see cref="EndAuctionCommand"/> must stay allowed. Read-only queries keep working so
	/// players can still inspect the board. Without this the player who declined the purchase — who
	/// remains the current turn holder until the auction resolves — could roll again on doubles
	/// (playtest #9) or open a trade that then freezes everyone, including the auction's own bids
	/// (playtest #6). Returns the rejection error code, or null when the command may proceed. Pure
	/// for unit testing.
	/// </summary>
	public static string? CheckAuctionFreeze(GameCommand command, GameState state)
	{
		if (state.ActiveAuction is not { IsActive: true })
		{
			return null;
		}

		if (command is PlaceBidCommand or PassAuctionCommand or EndAuctionCommand or DeclareBankruptcyCommand)
		{
			return null;
		}

		return command.MutatesState ? "AUCTION_IN_PROGRESS" : null;
	}

	/// <summary>
	/// A pending Bus choice blocks THE PLAYER WHO OWES IT, and nobody else.
	///
	/// Unlike a trade or an auction, this is not a table-wide event: it is one player deciding how
	/// their own bonus die moves them. Freezing everyone meant a rival mortgaging a property, or
	/// answering a trade, was told to "choose your bonus-die movement" for a die they never threw —
	/// and could do nothing until that player got around to deciding.
	///
	/// The owner still cannot slip past it: every mutating command of theirs except the answer is
	/// refused, so the choice cannot be abandoned half-made.
	/// </summary>
	public static string? CheckBusChoiceFreeze(GameCommand command, GameState state)
	{
		if (state.PendingBusChoice is not { } pending || command is BusChoiceCommand or DeclareBankruptcyCommand)
		{
			return null;
		}

		if (command.PlayerId != pending.PlayerId)
		{
			return null;
		}

		return command.MutatesState ? "BUS_CHOICE_REQUIRED" : null;
	}

	/// <summary>
	/// The break between two rounds: the next one is dealt, but nobody plays in it while the results
	/// are on screen. Reading the table is always allowed, and so is leaving it: the seat goes either
	/// way, and a match that did not hear of it would wait for that player forever. Pure for unit testing.
	/// </summary>
	public static string? CheckRoundBreak(GameCommand command, GameState state)
		=> state.RoundBreak is not null && command.MutatesState
			&& command is not (RoundReadyCommand or EndRoundBreakCommand or DeclareBankruptcyCommand)
				? RoundBreaks.ErrorCode
				: null;

	/// <summary>
	/// The pre-dispatch gate, in order: turn ownership first (a turn-bound command from anyone
	/// but the current player never runs, whatever the client did), then the four freezes. A
	/// pending trade or auction is a TABLE event: while one is open, only the commands that resolve
	/// it (plus read-only queries) may mutate, for anybody. A pending Bus choice is one player's
	/// own decision and freezes only them. The auction freeze matters twice over: the player who
	/// declined the purchase is still the turn holder, so without it they could roll again on
	/// doubles (playtest #9) or open a trade that freezes the auction's own bids (playtest #6).
	/// Each check stays a pure static method, unit-tested without constructing a dispatcher.
	/// None of them stops a player who leaves: the seat goes either way, and a match that did not
	/// hear of it would wait for them forever.
	/// </summary>
	private static readonly (Func<GameCommand, GameState, string?> Check, string Message)[] Guards =
	{
		(CheckTradeFreeze, "A trade is in progress"),
		(CheckAuctionFreeze, "An auction is in progress"),
		(CheckBusChoiceFreeze, "A bonus-die movement choice is required"),
		(CheckRoundBreak, "The next round has not started yet"),
	};

	/// <summary>
	/// Dispatches a command to its handler and returns the response.
	/// </summary>
	public Task<ServerResponse> DispatchAsync(GameCommand command, GameContext context)
	{
		if (CheckTurn(command, context.Helper.GetCurrentTurn()) is { } turnError)
		{
			return Task.FromResult<ServerResponse>(new ErrorResponse
			{
				Message = "It is not your turn",
				Code = turnError
			});
		}

		foreach (var (check, message) in Guards)
		{
			if (check(command, context.GameState) is { } code)
			{
				return Task.FromResult<ServerResponse>(new ErrorResponse { Message = message, Code = code });
			}
		}

		if (!_handlers.TryGetValue(command.GetType(), out var handler))
		{
			return Task.FromResult<ServerResponse>(new ErrorResponse
			{
				Message = $"No handler registered for command type: {command.GetType().Name}",
				Code = "UNKNOWN_COMMAND"
			});
		}

		return handler(command, context);
	}

}
