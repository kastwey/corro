using System.Text.Json;
using System.Text.Json.Serialization;

namespace CorroServer.Models;

/// <summary>
/// What a family may ask a table when it decides what identifies a seat (see
/// <c>IGameFamily.SeatToken</c>). Narrow on purpose: a stored table and its
/// <see cref="TableSummary"/> both answer it, so a lobby row never needs the match itself to
/// name a seat.
/// </summary>
public interface ITableSeating
{
	string HostId { get; }

	/// <summary>The host's chosen rule values, which can settle a seat before a match starts.</summary>
	Dictionary<string, JsonElement>? RuleValues { get; }

	/// <summary>Whether a match is being played at this table right now.</summary>
	bool MatchRunning { get; }

	/// <summary>The token the running match gave this player, or null when no match is running or
	/// the player is not in it.</summary>
	string? MatchTokenOf(string? playerId);
}

/// <summary>
/// A table as the lobby's lookups see it: who sits there, what it plays and whether it has room.
/// It is what the cross-partition queries return instead of a <see cref="GameDocument"/>, because
/// a document carries the whole match (twice, once it has finished one), the chat and the deck
/// memory, and a list row reads none of them.
///
/// Every member here is projected by EVERY query that returns this type (see
/// <c>CosmosGameRepository.TableSummaryProjection</c>), so a caller can rely on all of them.
/// It deliberately has no match state, no chat and no seat credentials: somebody who needs those
/// loads the document by its id.
/// </summary>
public sealed record TableSummary : ITableSeating
{
	public required string GameId { get; init; }
	public required GameStatus Status { get; init; }
	public required string HostId { get; init; }
	public string InviteCode { get; init; } = string.Empty;
	public int MaxPlayers { get; init; }
	public string Board { get; init; } = string.Empty;
	public string Language { get; init; } = "en";
	public List<string> ContentLanguages { get; init; } = new();
	public string? PackageToken { get; init; }
	public string? GameType { get; init; }
	public string? ShippedBoardId { get; init; }
	public string? PackageBlobKey { get; init; }
	public int? TeamCount { get; init; }
	public Dictionary<string, JsonElement>? RuleValues { get; init; }
	public DateTime CreatedAt { get; init; }
	public List<TableSeat> Players { get; init; } = new();
	public List<TableInvitation> Invitations { get; init; } = new();
	public List<TableJoinRequest> JoinRequests { get; init; } = new();
	public bool MatchRunning { get; init; }

	/// <summary>The players of the running match with the token it gave each; empty while no
	/// match is running. All a family needs of the match to name a seat.</summary>
	public List<MatchSeat> MatchSeats { get; init; } = new();

	/// <summary>The same answer as <see cref="GameDocument.HasRoom"/>.</summary>
	[JsonIgnore]
	public bool HasRoom => Status == GameStatus.WaitingForPlayers && Players.Count < MaxPlayers;

	public string? MatchTokenOf(string? playerId)
		=> MatchSeats.FirstOrDefault(seat => seat.Id == playerId)?.Token;

	/// <summary>The same answer as <see cref="GameDocument.TokenOf"/>.</summary>
	public string TokenOf(TableSeat seat)
		=> Services.Corro.Families.GameFamilies.For(GameType).SeatToken(this, seat.Id) ?? seat.Token;

	/// <summary>
	/// The summary of a document already in hand. The in-memory repository answers its lookups
	/// with this, and so does anything that describes a table it loaded by id, so a table reads
	/// the same whichever way it was found.
	/// </summary>
	public static TableSummary Of(GameDocument game) => new()
	{
		GameId = game.GameId,
		Status = game.Status,
		HostId = game.HostId,
		InviteCode = game.InviteCode,
		MaxPlayers = game.MaxPlayers,
		Board = game.Board,
		Language = game.Language,
		ContentLanguages = game.ContentLanguages,
		PackageToken = game.PackageToken,
		GameType = game.GameType,
		ShippedBoardId = game.ShippedBoardId,
		PackageBlobKey = game.PackageBlobKey,
		TeamCount = game.TeamCount,
		RuleValues = game.RuleValues,
		CreatedAt = game.CreatedAt,
		Players = game.Players.Select(player => new TableSeat
		{
			Id = player.Id,
			Name = player.Name,
			Token = player.Token,
			SeatId = player.SeatId,
			IsHost = player.IsHost,
			IsReady = player.IsReady,
			TeamIndex = player.TeamIndex,
			UserId = player.UserId,
		}).ToList(),
		Invitations = game.Invitations,
		JoinRequests = game.JoinRequests,
		MatchRunning = game.MatchRunning,
		MatchSeats = game.GameState?.Players
			.Select(player => new MatchSeat { Id = player.Id, Token = player.Token })
			.ToList() ?? new(),
	};
}

/// <summary>
/// A seat as a <see cref="TableSummary"/> carries it: a <see cref="LobbyPlayer"/> without its
/// credentials. The account id stays, since it is how an account's own seat is told apart, and it
/// never leaves the server.
/// </summary>
public sealed record TableSeat
{
	public required string Id { get; init; }
	public required string Name { get; init; }
	public required string Token { get; init; }
	public string? SeatId { get; init; }
	public bool IsHost { get; init; }
	public bool IsReady { get; init; }
	public int? TeamIndex { get; init; }
	public string? UserId { get; init; }
}

/// <summary>A player of the running match and the token it gave them.</summary>
public sealed record MatchSeat
{
	public required string Id { get; init; }
	public required string Token { get; init; }
}

/// <summary>The table a re-entry code belongs to, and which of its seats the code opens.</summary>
public sealed record RejoinSeat(TableSummary Table, string PlayerId);
