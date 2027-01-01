using CorroServer.Models;
using CorroServer.Services;
using Microsoft.AspNetCore.Mvc;

namespace CorroServer.Controllers;

[ApiController]
[Route("api/[controller]")]
public class GameController : ControllerBase
{
	private readonly IGameRepository _gameRepository;
	private readonly ILogger<GameController> _logger;

	public GameController(IGameRepository gameRepository, ILogger<GameController> logger)
	{
		_gameRepository = gameRepository;
		_logger = logger;
	}

	/// <summary>
	/// Whether a table exists and what stage it is at — and nothing else. This endpoint is
	/// unauthenticated and a table's id is short, so it answers the one question a returning
	/// browser asks before it proves its seat to the hub. It used to return the whole (sanitised)
	/// document, which handed the table's chat history, invite code and package token to anybody
	/// who knew or guessed the id.
	/// </summary>
	[HttpGet("{gameId}")]
	public async Task<ActionResult<GameSummary>> GetGame(string gameId)
	{
		if (!LobbyInput.IsIdentifier(gameId))
		{
			return NotFound("GAME_NOT_FOUND");
		}

		try
		{
			_logger.LogInformation("Getting game: {GameId}", gameId);

			var game = await _gameRepository.LoadGameAsync(gameId);

			if (game == null)
			{
				return NotFound("GAME_NOT_FOUND");
			}

			return Ok(GameSummary.Of(game));
		}
		catch (Exception ex)
		{
			_logger.LogError(ex, "Error getting game: {GameId}", gameId);
			return StatusCode(500, "INTERNAL_SERVER_ERROR");
		}
	}

}

/// <summary>The public answer of <see cref="GameController.GetGame"/>. The stage is spelled the
/// way the hub spells it (<c>waiting_for_players</c>), so a client compares one vocabulary.</summary>
public sealed record GameSummary(string GameId, string Status)
{
	public static GameSummary Of(GameDocument game)
		=> new(game.GameId, System.Text.Json.JsonNamingPolicy.SnakeCaseLower.ConvertName(game.Status.ToString()));
}
