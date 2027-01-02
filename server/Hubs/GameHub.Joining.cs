using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using Microsoft.AspNetCore.SignalR;
namespace CorroServer.Hubs;

/// <summary>
/// Taking a seat: joining by code, coming back to a seat already held (by its secret, by a
/// rejoin code or by the account that owns it) and what somebody holding only a code is told
/// about the table.
/// </summary>
public partial class GameHub
{
	/// <summary>Restore an authenticated waiting-room connection after a reload. A REST read can
	/// repaint the room, but only this authenticated hub join restores live lobby broadcasts.</summary>
	public async Task<GameDocument> ReconnectLobby(
		string gameId,
		string playerId,
		string playerSecretId)
	{
		if (!LobbyInput.IsIdentifier(gameId)
			|| !LobbyInput.IsIdentifier(playerId)
			|| !LobbyInput.IsIdentifier(playerSecretId))
		{
			throw new HubException("INVALID_LOBBY_REQUEST");
		}

		var game = await _gameRepository.LoadGameAsync(gameId)
			?? throw new HubException("GAME_NOT_FOUND");
		if (game.Status != GameStatus.WaitingForPlayers)
		{
			throw new HubException("GAME_ALREADY_STARTED");
		}
		var player = game.Players.FirstOrDefault(candidate => candidate.Id == playerId)
			?? throw new HubException("PLAYER_NOT_FOUND");
		if (player.PlayerSecretId != playerSecretId)
		{
			throw new HubException("INVALID_CREDENTIALS");
		}

		await Groups.AddToGroupAsync(Context.ConnectionId, $"lobby_{gameId}");
		_registry.MapConnectionToGame(Context.ConnectionId, gameId);
		_registry.AuthenticateConnection(Context.ConnectionId, playerId);
		_registry.MapLobbyConnection(Context.ConnectionId, gameId);
		return game.Sanitized();
	}

	/// <summary>
	/// Join a game/lobby via SignalR
	/// </summary>
	public async Task JoinGameLobby(JoinGameRequest request)
	{
		try
		{
			if (request is null
				|| !LobbyInput.IsIdentifier(request.GameId)
				|| !LobbyInput.IsIdentifier(request.PlayerToken, optional: true)
				|| !LobbyInput.IsIdentifier(request.SeatId, optional: true))
			{
				await Clients.Caller.SendAsync("Error", "INVALID_LOBBY_REQUEST");
				return;
			}

			if (await SeatNameOfCallerAsync(request.PlayerName) is not { } playerName)
			{
				return;
			}
			request = request with { PlayerName = playerName };

			_logger?.LogDebug("JoinGameLobby: gameId={GameId}, playerName={PlayerName}, token={Token}", request.GameId, request.PlayerName, request.PlayerToken);

			var playerId = IdGenerator.PlayerId();
			var playerSecretId = IdGenerator.SecureId();
			var playerRejoinCode = IdGenerator.RejoinCode();
			var callerUserId = SignedInUserId();
			string? refusal = null;

			// Checked and saved in ONE step under the table's own lock. Read, check and write used
			// to be three separate awaits, so two people joining at the same instant each saw the
			// same free seat: one of them was overwritten, or both kept the same token, or the
			// table ended up with more players than it holds.
			var updatedGame = await _registry.MutateDocumentAsync(request.GameId, game =>
			{
				refusal = JoinRefusal(game, request);
				if (refusal is not null)
				{
					return null;
				}

				var players = game.Players.ToList();
				players.Add(new LobbyPlayer
				{
					Id = playerId,
					Name = request.PlayerName,
					Token = GameFamilies.For(game.GameType).PlayersChooseTokens ? request.PlayerToken! : string.Empty,
					SeatId = request.SeatId,
					IsHost = false,
					IsReady = false,
					PlayerSecretId = playerSecretId,
					RejoinCode = playerRejoinCode,
					UserId = callerUserId,
				});
				return game with { Players = players };
			});

			if (updatedGame is null || refusal is not null)
			{
				_logger?.LogDebug("JoinGameLobby refused for {GameId}: {Refusal}", request.GameId, refusal ?? "GAME_NOT_FOUND");
				await Clients.Caller.SendAsync("Error", refusal ?? "GAME_NOT_FOUND");
				return;
			}

			var game = updatedGame;
			await Groups.AddToGroupAsync(Context.ConnectionId, $"lobby_{game.GameId}");
			_registry.MapConnectionToGame(Context.ConnectionId, game.GameId);
			_registry.AuthenticateConnection(Context.ConnectionId, playerId);
			_registry.MapLobbyConnection(Context.ConnectionId, game.GameId);

			_logger?.LogDebug("JoinGameLobby: Sending LobbyUpdated to group lobby_{GameId}", game.GameId);
			await Clients.Group($"lobby_{game.GameId}").SendAsync("LobbyUpdated", updatedGame.Sanitized());

			var response = new JoinGameResponse
			{
				PlayerId = playerId,
				PlayerSecretId = playerSecretId,
				Game = updatedGame.Sanitized(),
				RejoinCode = RejoinCodeForOwnNewSeat(playerRejoinCode)
			};

			_logger?.LogDebug("JoinGameLobby: Sending GameJoined to caller");
			await Clients.Caller.SendAsync("GameJoined", response);
			_logger?.LogInformation("Player {PlayerName} joined game {GameId} via SignalR", request.PlayerName, request.GameId);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in JoinGameLobby");
			await Clients.Caller.SendAsync("Error", "GAME_JOIN_ERROR");
		}
	}

	/// <summary>Why this player cannot take a seat at this table right now, as the error code the
	/// client is told, or null when they can. Pure, so the join decides on the document it is
	/// about to write and on nothing older.</summary>
	internal static string? JoinRefusal(GameDocument game, JoinGameRequest request)
	{
		if (game.Status != GameStatus.WaitingForPlayers)
		{
			return "GAME_ALREADY_STARTED";
		}

		if (game.Players.Count >= game.MaxPlayers)
		{
			return "GAME_FULL";
		}

		var choosesToken = GameFamilies.For(game.GameType).PlayersChooseTokens;
		if (choosesToken && request.PlayerToken is null)
		{
			return "INVALID_LOBBY_REQUEST";
		}

		if (choosesToken && game.Players.Any(p => p.Token == request.PlayerToken))
		{
			return "TOKEN_IN_USE";
		}

		// A chosen race seat is exclusive, like the token: first come, first seated.
		if (!string.IsNullOrEmpty(request.SeatId) && game.Players.Any(p => p.SeatId == request.SeatId))
		{
			return "SEAT_IN_USE";
		}

		return null;
	}

	/// <summary>
	/// Get game information by invite code via SignalR
	/// </summary>
	public async Task<object> GetGameByInviteCode(string inviteCode)
	{
		TableSummary? game;
		try
		{
			game = await _gameRepository.GetByInviteCodeAsync(inviteCode);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in GetGameByInviteCode");
			throw new HubException("GAME_LOOKUP_ERROR");
		}

		// A missing game is an expected outcome (expired/invalid code), not a server
		// failure: surface a clean GAME_NOT_FOUND so the client can react accordingly
		// instead of the generic GAME_LOOKUP_ERROR.
		if (game == null)
		{
			throw new HubException("GAME_NOT_FOUND");
		}

		return await BuildJoinableGameInfoAsync(game);
	}

	/// <summary>
	/// The lobby's ONE code box accepts two kinds of codes; this resolves which. An INVITE
	/// code answers the joinable-game info (kind "game"); a player's RE-ENTRY code answers
	/// a read-only seat preview (kind "seat") - name, board, status, whether somebody is
	/// connected on it - so the client can confirm before actually claiming (claiming
	/// rotates the seat's secret, so it must be an explicit second step).
	/// </summary>
	public async Task<object> ResolveJoinCode(string code)
	{
		code = code?.Trim().ToUpperInvariant() ?? "";
		TableSummary? game;
		RejoinSeat? byRejoin;
		try
		{
			game = await _gameRepository.GetByInviteCodeAsync(code);
			byRejoin = game == null ? await _gameRepository.GetByRejoinCodeAsync(code) : null;
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in ResolveJoinCode");
			throw new HubException("GAME_LOOKUP_ERROR");
		}

		if (game != null)
		{
			return new { kind = "game", game = await BuildJoinableGameInfoAsync(game) };
		}

		if (byRejoin == null)
		{
			throw new HubException("GAME_NOT_FOUND");
		}

		var table = byRejoin.Table;
		var seat = table.Players.First(p => p.Id == byRejoin.PlayerId);
		return new
		{
			kind = "seat",
			gameId = table.GameId,
			board = table.Board,
			status = table.Status,
			playerName = seat.Name,
			token = table.TokenOf(seat),
			isHost = seat.IsHost,
			connected = _registry.ConnectedPlayerIds(table.GameId).Contains(seat.Id),
			gameOver = table.Status is GameStatus.Completed or GameStatus.Abandoned,
		};
	}

	/// <summary>
	/// Reclaim a seat with its player's RE-ENTRY code (see <see cref="RejoinService"/>).
	/// Returns the FULL fresh session (secret id newly rotated) for the client to save and
	/// resume with; throws GAME_NOT_FOUND / GAME_OVER / SEAT_CONNECTED otherwise.
	/// </summary>
	public async Task<SeatClaimedResponse> ClaimSeatByRejoinCode(string code)
	{
		RejoinService.ClaimResult result;
		try
		{
			result = await RejoinService.ClaimAsync(
				code?.Trim().ToUpperInvariant() ?? "",
				_gameRepository,
				id => _registry.ConnectedPlayerIds(id));
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in ClaimSeatByRejoinCode");
			throw new HubException("GAME_LOOKUP_ERROR");
		}

		if (result.Session == null)
		{
			throw new HubException(result.Error);
		}

		// Refresh the persistence cache so the very next authenticated call (chat, commands)
		// validates against the ROTATED secret, not a stale cached document.
		_registry.CacheDocument(result.Session.GameId, result.UpdatedGame!);
		_logger?.LogInformation("Seat {PlayerId} in game {GameId} reclaimed via re-entry code",
			result.Session.PlayerId, result.Session.GameId);
		return result.Session;
	}

	/// <summary>
	/// Adopt into this account the seats this BROWSER can prove it holds.
	///
	/// Somebody who played for months before signing in has all of it in one browser's storage.
	/// Signing in should not mean starting again on the next device, so the seats come across —
	/// and from then on the account carries them.
	///
	/// THE PROOF IS THE SEAT'S OWN SECRET, sent back from where it was stored. That is the same
	/// credential every other authenticated call uses; a seat whose secret does not match is
	/// skipped in silence, because a caller guessing game ids learns nothing from the difference.
	///
	/// A seat that ALREADY belongs to an account is never taken. Adoption is for seats nobody has
	/// claimed, and moving one between accounts is the takeover this design refuses everywhere else.
	///
	/// Nothing is deleted from the browser. Its stored seat stays valid and keeps working signed
	/// out — this ADDS a way back, it does not replace one.
	/// </summary>
	public async Task<int> AdoptSeats(List<SeatAdoption> seats)
	{
		var userId = SignedInUserId();
		if (userId == null || seats == null || seats.Count == 0)
		{
			return 0;
		}

		var adopted = 0;
		foreach (var seat in seats.Take(MyTablesLimit))
		{
			try
			{
				// The flag is set INSIDE the mutation, because that is the only place that knows a
				// change was made. Reading the result afterwards cannot tell "I just took this" from
				// "this was already mine" — and since the lobby runs this on every load, that
				// difference is the one being counted: it would otherwise announce the same tables
				// as newly added, every single time.
				var took = false;
				await _registry.MutateDocumentAsync(seat.GameId, game =>
				{
					var player = game.Players.FirstOrDefault(p => p.Id == seat.PlayerId);
					// Unproven, already owned, or a bot's chair: not ours to take.
					if (player is null
						|| player.PlayerSecretId != seat.PlayerSecretId
						|| player.UserId != null)
					{
						return null;
					}

					took = true;
					return game with
					{
						Players = game.Players
							.Select(p => p.Id == seat.PlayerId ? p with { UserId = userId } : p)
							.ToList(),
					};
				});

				if (took)
				{
					adopted++;
				}
			}
			catch (Exception ex)
			{
				// One unreachable table must not cost the player the rest.
				_logger?.LogError(ex, "Could not adopt seat {PlayerId} in {GameId}", seat.PlayerId, seat.GameId);
			}
		}

		if (adopted > 0)
		{
			_logger?.LogInformation("Adopted {Count} browser-held seat(s) into account {UserId}", adopted, userId);
		}
		return adopted;
	}

	/// <summary>
	/// Take back the seat this account holds at a table, from a device that has never seen it.
	/// The account-less path asks for a code the player had to keep; this one asks for nothing,
	/// because the seat already knows whose it is.
	///
	/// The guards are the SAME ones (see RejoinService): the table must still be playable and
	/// nobody may be sitting on that seat right now, and the claim rotates the seat's secret, so
	/// an old browser still holding the previous one loses it. Signing in does not let you evict
	/// yourself from a seat you are actively using somewhere else.
	/// </summary>
	public async Task<SeatClaimedResponse> ClaimSeatAsAccount(string gameId)
	{
		var userId = SignedInUserId();
		if (userId == null)
		{
			// Not a lookup failure and not worth a distinct code: an anonymous caller has no seat
			// to claim, which is exactly what "no seat found" means.
			throw new HubException("GAME_NOT_FOUND");
		}

		RejoinService.ClaimResult result;
		try
		{
			result = await RejoinService.ClaimForUserAsync(
				gameId,
				userId,
				_gameRepository,
				id => _registry.ConnectedPlayerIds(id));
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in ClaimSeatAsAccount");
			throw new HubException("GAME_LOOKUP_ERROR");
		}

		if (result.Session == null)
		{
			throw new HubException(result.Error);
		}

		_registry.CacheDocument(result.Session.GameId, result.UpdatedGame!);
		_logger?.LogInformation("Seat {PlayerId} in game {GameId} reclaimed by its account",
			result.Session.PlayerId, result.Session.GameId);
		return result.Session;
	}

	/// <summary>The joinable-game projection shared by the code paths: board, tokens, race
	/// seats and the players WITHOUT any credentials.</summary>
	private async Task<object> BuildJoinableGameInfoAsync(TableSummary game)
	{
		// Resolve the package (if any) so a joiner sees the BOARD's own tokens in the lobby selector,
		// not the built-in set. Re-stage from disk/blob if it isn't already staged on this instance;
		// ReStageAsync is a no-op when already staged, so repeated invite-link opens don't re-download.
		var definition = game.PackageToken is { } packageToken
			? _packageStore.GetDefinition(packageToken) ?? await _packageRestorer.ReStageAsync(game)
			: null;

		var gameInfo = new
		{
			gameId = game.GameId,
			hostId = game.HostId,
			inviteCode = game.InviteCode,
			status = game.Status,
			maxPlayers = game.MaxPlayers,
			board = game.Board,
			language = game.Language,
			contentLanguages = game.ContentLanguages,
			packageToken = game.PackageToken,
			teamCount = game.TeamCount, // null = individual play
			// What the joiner will be, in a family that gives each seat its token; null where they choose.
			openSeatToken = GameFamilies.For(game.GameType).SeatToken(game, null),
			tokens = definition?.Manifest.Tokens, // the board's player pieces; null => client uses the 8 built-ins
												  // A race board's seats (squadron colours) so the joiner can pick one; null otherwise.
			seats = definition?.RaceBoard?.Seats
				.Select(s => new { id = s.Id, color = s.Color, nameKey = s.NameKey })
				.ToArray(),
			players = game.Players.Select(p => new
			{
				id = p.Id,
				name = p.Name,
				token = game.TokenOf(p),
				seatId = p.SeatId,
				isHost = p.IsHost,
				isReady = p.IsReady,
				teamIndex = p.TeamIndex
			}).ToArray()
		};

		return gameInfo;
	}
}
