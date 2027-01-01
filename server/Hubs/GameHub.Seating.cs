using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using Microsoft.AspNetCore.SignalR;
namespace CorroServer.Hubs;

/// <summary>
/// What the host arranges around the table before a match: bots and teams.
/// </summary>
public partial class GameHub
{
	/// <summary>
	/// The HOST seats a bot in the waiting room. Bots are ordinary lobby players with
	/// IsBot set — no secret, no re-entry code, no connection. Only families with a bot
	/// policy accept them (see Services/Bots/BotPolicies); the driver takes over at start.
	/// </summary>
	public async Task AddBot(AddBotRequest request)
	{
		try
		{
			if (!await CallerIsHostAsync(request.GameId, request.HostId))
			{
				return;
			}

			var game = await _gameRepository.LoadGameAsync(request.GameId);
			if (game == null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}
			if (game.HostId != request.HostId)
			{
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}
			if (game.Status != GameStatus.WaitingForPlayers)
			{
				await Clients.Caller.SendAsync("Error", "GAME_ALREADY_STARTED");
				return;
			}
			if (game.Players.Count >= game.MaxPlayers)
			{
				await Clients.Caller.SendAsync("Error", "GAME_FULL");
				return;
			}
			// Only families with a bot brain can seat one.
			var definition = game.PackageToken is { } token
				? _packageStore.GetDefinition(token) ?? await _packageRestorer.ReStageAsync(game)
				: null;
			if (!Services.Bots.BotPolicies.Supports(definition?.Manifest.GameType))
			{
				await Clients.Caller.SendAsync("Error", "BOTS_UNSUPPORTED");
				return;
			}
			var strength = Services.Bots.BotPolicies.StrengthFor(definition!.Manifest.GameType);
			if (strength != null && request.Elo is { } elo && !strength.Accepts(elo))
			{
				await Clients.Caller.SendAsync("Error", "BAD_BOT_STRENGTH");
				return;
			}
			// A brain that lives in an engine this server lacks could only pretend to have the
			// strength just asked for, so it is refused here rather than discovered in play.
			var brain = _botDriver?.PolicyFor(definition.Manifest.GameType)
				?? Services.Bots.BotPolicies.For(definition.Manifest.GameType)!;
			if (!await brain.IsReadyAsync(CancellationToken.None))
			{
				await Clients.Caller.SendAsync("Error", "BOT_ENGINE_UNAVAILABLE");
				return;
			}

			// Starting the engine can take seconds, and people join meanwhile: the seat is added to
			// the table as it is NOW, never to the copy read before the wait.
			string? refusal = null;
			var savedGame = await _registry.MutateDocumentAsync(game.GameId, current =>
			{
				refusal = current.HostId != request.HostId ? "HOST_ONLY"
					: current.Status != GameStatus.WaitingForPlayers ? "GAME_ALREADY_STARTED"
					: current.Players.Count >= current.MaxPlayers ? "GAME_FULL"
					: null;
				if (refusal != null)
				{
					return null;
				}

				// Identity: the host's chosen name (unique at the table, length-capped) or a
				// plain numbered fallback — and the first free package token.
				var number = current.Players.Count(p => p.IsBot) + 1;
				var baseName = string.IsNullOrWhiteSpace(request.Name) ? $"Bot {number}" : request.Name.Trim();
				if (baseName.Length > 24)
				{
					baseName = baseName[..24];
				}

				var botName = baseName;
				for (var n = 2; current.Players.Any(p => p.Name.Equals(botName, StringComparison.OrdinalIgnoreCase)); n++)
				{
					botName = $"{baseName} {n}";
				}

				var usedTokens = current.Players.Select(p => p.Token).ToHashSet();
				var freeToken = definition.Manifest.Tokens.Select(t => t.Id).FirstOrDefault(id => !usedTokens.Contains(id))
					?? definition.Manifest.Tokens.Select(t => t.Id).FirstOrDefault()
					?? string.Empty; // a family that gives each seat its token (see TokenOf)

				var bot = new LobbyPlayer
				{
					Id = IdGenerator.PlayerId(),
					Name = botName,
					Token = freeToken,
					IsBot = true,
					BotElo = strength is null ? null : request.Elo ?? strength.Default,
					IsReady = true,
					PlayerSecretId = string.Empty, // never authenticates
					RejoinCode = null,             // nothing to reclaim
				};
				return current with { Players = current.Players.Append(bot).ToList() };
			});
			if (savedGame == null || refusal != null)
			{
				await Clients.Caller.SendAsync("Error", refusal ?? "GAME_NOT_FOUND");
				return;
			}

			await Clients.Group($"lobby_{game.GameId}").SendAsync("LobbyUpdated", savedGame.Sanitized());
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in AddBot");
			await Clients.Caller.SendAsync("Error", "ADD_BOT_FAILED");
		}
	}

	/// <summary>The HOST removes a bot from the waiting room.</summary>
	public async Task RemoveBot(RemoveBotRequest request)
	{
		try
		{
			if (!await CallerIsHostAsync(request.GameId, request.HostId))
			{
				return;
			}

			var game = await _gameRepository.LoadGameAsync(request.GameId);
			if (game == null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}
			if (game.HostId != request.HostId)
			{
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}
			if (game.Status != GameStatus.WaitingForPlayers)
			{
				await Clients.Caller.SendAsync("Error", "GAME_ALREADY_STARTED");
				return;
			}
			var bot = game.Players.FirstOrDefault(p => p.Id == request.PlayerId && p.IsBot);
			if (bot == null)
			{
				await Clients.Caller.SendAsync("Error", "PLAYER_NOT_FOUND");
				return;
			}
			var updatedGame = game with { Players = game.Players.Where(p => p.Id != bot.Id).ToList() };
			var savedGame = await _registry.SaveDocumentAsync(updatedGame);
			await Clients.Group($"lobby_{game.GameId}").SendAsync("LobbyUpdated", savedGame.Sanitized());
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in RemoveBot");
			await Clients.Caller.SendAsync("Error", "REMOVE_BOT_FAILED");
		}
	}

	/// <summary>
	/// Team mode: the HOST places a player in a team (or back in the pool with a null
	/// team). The whole room watches: the updated document broadcasts as usual, plus a
	/// TeamAssigned event so clients announce the move ("Berto joins the Red team").
	/// </summary>
	public async Task AssignTeam(AssignTeamRequest request)
	{
		try
		{
			if (!await CallerIsHostAsync(request.GameId, request.HostId))
			{
				return;
			}

			var game = await _gameRepository.LoadGameAsync(request.GameId);
			if (game == null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}
			if (game.HostId != request.HostId)
			{
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}
			if (game.Status != GameStatus.WaitingForPlayers || game.TeamCount is not { } teamCount || teamCount < 2)
			{
				await Clients.Caller.SendAsync("Error", "NO_TEAMS_HERE");
				return;
			}
			var player = game.Players.FirstOrDefault(p => p.Id == request.PlayerId);
			if (player == null)
			{
				await Clients.Caller.SendAsync("Error", "PLAYER_NOT_FOUND");
				return;
			}
			if (request.TeamIndex is { } team)
			{
				var teamSize = game.MaxPlayers / teamCount;
				if (team < 0 || team >= teamCount)
				{
					await Clients.Caller.SendAsync("Error", "BAD_TEAM_COUNT");
					return;
				}
				if (game.Players.Count(p => p.Id != player.Id && p.TeamIndex == team) >= teamSize)
				{
					await Clients.Caller.SendAsync("Error", "TEAM_FULL");
					return;
				}
			}

			var updatedGame = game with
			{
				Players = game.Players
					.Select(p => p.Id == player.Id ? p with { TeamIndex = request.TeamIndex } : p)
					.ToList(),
			};
			var savedGame = await _registry.SaveDocumentAsync(updatedGame);

			var lobbyGroup = $"lobby_{game.GameId}";
			await Clients.Group(lobbyGroup).SendAsync("LobbyUpdated", savedGame.Sanitized());
			// The spoken move: clients build the team word from the index (engine palette).
			await Clients.Group(lobbyGroup).SendAsync("TeamAssigned", new
			{
				gameId = game.GameId,
				playerId = player.Id,
				playerName = player.Name,
				teamIndex = request.TeamIndex,
			});
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in AssignTeam");
			await Clients.Caller.SendAsync("Error", "ASSIGN_TEAM_FAILED");
		}
	}

	/// <summary>
	/// Team mode: the HOST deals every player into the teams at random, in one move. The
	/// arrangement is decided HERE — a client-side shuffle would be a burst of independent
	/// requests that a player arriving mid-burst could leave half applied. The room gets the
	/// usual document broadcast plus a TeamsFilled event so every client speaks the result.
	/// </summary>
	public async Task FillTeamsAtRandom(FillTeamsRequest request)
	{
		try
		{
			if (!await CallerIsHostAsync(request.GameId, request.HostId))
			{
				return;
			}

			var game = await _gameRepository.LoadGameAsync(request.GameId);
			if (game == null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}
			if (game.HostId != request.HostId)
			{
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}
			if (game.Status != GameStatus.WaitingForPlayers || game.TeamCount is not { } teamCount || teamCount < 2)
			{
				await Clients.Caller.SendAsync("Error", "NO_TEAMS_HERE");
				return;
			}

			var placements = LobbyTeams.DealAtRandom(
				game.Players.Select(p => p.Id).ToList(),
				teamCount,
				game.MaxPlayers / teamCount,
				_random);

			var updatedGame = game with
			{
				Players = game.Players
					.Select(p => placements.TryGetValue(p.Id, out var team) ? p with { TeamIndex = team } : p)
					.ToList(),
			};
			var savedGame = await _registry.SaveDocumentAsync(updatedGame);

			var lobbyGroup = $"lobby_{game.GameId}";
			await Clients.Group(lobbyGroup).SendAsync("LobbyUpdated", savedGame.Sanitized());
			await Clients.Group(lobbyGroup).SendAsync("TeamsFilled", new { gameId = game.GameId });
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in FillTeamsAtRandom");
			await Clients.Caller.SendAsync("Error", "FILL_TEAMS_FAILED");
		}
	}
}
