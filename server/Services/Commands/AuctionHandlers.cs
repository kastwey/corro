using CorroServer.Models;
using CorroServer.Services.Rules;

namespace CorroServer.Services.Commands;

/// <summary>How an auction ended, said the same way however it ended.</summary>
internal static class AuctionVoice
{
	public static Task AnnounceResultAsync(GameContext context, AuctionFinalOutcome final)
	{
		var property = AnnouncementVariables.SquareName(context, final.SquareIndex, final.SquareName);
		return final.PropertySold
			? context.Announce("game.auction_won", new Dictionary<string, object>
			{
				["actorId"] = final.WinnerId!,
				["player"] = final.WinnerName!,
				["property"] = property,
				["amount"] = final.WinningBid!
			})
			: context.Announce("game.auction_no_bids", new Dictionary<string, object> { ["property"] = property });
	}
}

/// <summary>
/// Handles the PlaceBid command - player places a bid in an auction.
/// Validates and delegates to AuctionRulebook.
/// </summary>
public class PlaceBidHandler : ICommandHandler<PlaceBidCommand>
{
	private readonly IAuctionRulebook _rulebook;

	public PlaceBidHandler(IAuctionRulebook rulebook)
	{
		_rulebook = rulebook;
	}

	public async Task<ServerResponse> HandleAsync(PlaceBidCommand command, GameContext context)
	{
		var outcome = await _rulebook.PlaceBidAsync(
			command.PlayerId,
			command.SquareIndex,
			command.Amount,
			context);

		if (outcome.AsError() is { } outcomeError)
		{
			return outcomeError;
		}

		// Announce
		await context.Announce("game.bid_placed", new Dictionary<string, object>
		{
			["player"] = outcome.BidderName!,
			["actorId"] = command.PlayerId,
			["amount"] = outcome.Amount,
			["property"] = AnnouncementVariables.SquareName(context, outcome.SquareIndex, outcome.SquareName)
		});

		// The bid may have ended the auction outright (no other bidder could outbid).
		if (outcome.AuctionEnded && outcome.FinalResult != null)
		{
			var final = outcome.FinalResult;
			await AuctionVoice.AnnounceResultAsync(context, final);

			return new AuctionEndedResponse
			{
				SquareIndex = final.SquareIndex,
				SquareName = final.SquareName ?? string.Empty,
				WinnerId = final.WinnerId,
				WinnerName = final.WinnerName,
				WinningBid = final.WinningBid,
				PropertySold = final.PropertySold,
				NextPlayerId = final.NextPlayerId,
				NextPlayerName = final.NextPlayerName
			};
		}

		return new BidPlacedResponse
		{
			SquareIndex = outcome.SquareIndex,
			SquareName = outcome.SquareName ?? string.Empty,
			BidderId = outcome.BidderId ?? string.Empty,
			BidderName = outcome.BidderName ?? string.Empty,
			Amount = outcome.Amount,
			BidTimeoutSeconds = outcome.BidTimeoutSeconds
		};
	}
}

/// <summary>
/// Handles the PassAuction command - player passes on bidding.
/// Validates and delegates to AuctionRulebook.
/// </summary>
public class PassAuctionHandler : ICommandHandler<PassAuctionCommand>
{
	private readonly IAuctionRulebook _rulebook;

	public PassAuctionHandler(IAuctionRulebook rulebook)
	{
		_rulebook = rulebook;
	}

	public async Task<ServerResponse> HandleAsync(PassAuctionCommand command, GameContext context)
	{
		var outcome = await _rulebook.PassAuctionAsync(
			command.PlayerId,
			command.SquareIndex,
			context);

		if (outcome.AsError() is { } outcomeError)
		{
			return outcomeError;
		}

		// Announce pass
		await context.Announce("game.auction_pass", new Dictionary<string, object>
		{
			["player"] = outcome.PlayerName!,
			["actorId"] = command.PlayerId
		});

		// If auction ended, return final result
		if (outcome.AuctionEnded && outcome.FinalResult != null)
		{
			var final = outcome.FinalResult;

			// Announce result
			await AuctionVoice.AnnounceResultAsync(context, final);

			return new AuctionEndedResponse
			{
				SquareIndex = final.SquareIndex,
				SquareName = final.SquareName ?? string.Empty,
				WinnerId = final.WinnerId,
				WinnerName = final.WinnerName,
				WinningBid = final.WinningBid,
				PropertySold = final.PropertySold,
				NextPlayerId = final.NextPlayerId,
				NextPlayerName = final.NextPlayerName
			};
		}

		return new AuctionPassedResponse
		{
			SquareIndex = outcome.SquareIndex,
			PlayerId = outcome.PlayerId ?? string.Empty,
			PlayerName = outcome.PlayerName ?? string.Empty,
			RemainingBidders = outcome.RemainingBidders
		};
	}
}

/// <summary>
/// Handles the EndAuction command - ends auction due to timeout.
/// Validates and delegates to AuctionRulebook.
/// </summary>
public class EndAuctionHandler : ICommandHandler<EndAuctionCommand>
{
	private readonly IAuctionRulebook _rulebook;

	public EndAuctionHandler(IAuctionRulebook rulebook)
	{
		_rulebook = rulebook;
	}

	public async Task<ServerResponse> HandleAsync(EndAuctionCommand command, GameContext context)
	{
		if (!_rulebook.HasActiveAuction(context))
		{
			return new ErrorResponse { Message = "No active auction", Code = "NO_ACTIVE_AUCTION" };
		}

		var outcome = await _rulebook.EndAuctionAsync(context);

		// Announce result
		await AuctionVoice.AnnounceResultAsync(context, outcome);

		return new AuctionEndedResponse
		{
			SquareIndex = outcome.SquareIndex,
			SquareName = outcome.SquareName ?? string.Empty,
			WinnerId = outcome.WinnerId,
			WinnerName = outcome.WinnerName,
			WinningBid = outcome.WinningBid,
			PropertySold = outcome.PropertySold,
			NextPlayerId = outcome.NextPlayerId,
			NextPlayerName = outcome.NextPlayerName
		};
	}
}
