using CorroServer.Models;

namespace CorroServer.Services.Commands;

/// <summary>Somebody has heard enough of the results. Saying it twice changes nothing.</summary>
public sealed class RoundReadyHandler : PlayerCommandHandler<RoundReadyCommand>
{
	protected override async Task<ServerResponse> HandleAsync(RoundReadyCommand command, Player player, GameContext context)
	{
		if (context.GameState.RoundBreak is not { } pause || pause.Round != command.Round || player.IsBankrupt)
		{
			return new ErrorResponse { Message = "That break is over", Code = "ROUND_BREAK_OVER" };
		}

		if (!pause.ReadyIds.Contains(player.Id))
		{
			pause.ReadyIds.Add(player.Id);
			await RoundBreaks.OpenIfEverybodyIsReadyAsync(context);
			if (context.GameState.RoundBreak is not null)
			{
				await context.Announcer.ToPlayer(player.Id, "game.round_ready_self", new());
			}
		}

		return new RoundBreakResponse { Open = context.GameState.RoundBreak is null };
	}
}

public sealed class EndRoundBreakHandler : ICommandHandler<EndRoundBreakCommand>
{
	public async Task<ServerResponse> HandleAsync(EndRoundBreakCommand command, GameContext context)
	{
		if (context.GameState.RoundBreak is not { } pause || !RoundBreaks.TimeIsUp(pause, DateTime.UtcNow))
		{
			return new ErrorResponse { Message = "That break is over", Code = "ROUND_BREAK_OVER" };
		}

		await RoundBreaks.OpenAsync(context);
		return new RoundBreakResponse { Open = true };
	}
}
