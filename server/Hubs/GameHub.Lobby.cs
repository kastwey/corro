using CorroServer.Models;
using CorroServer.Services;
using CorroServer.Services.Corro;
using CorroServer.Services.Corro.Families;
using Microsoft.AspNetCore.SignalR;
namespace CorroServer.Hubs;

/// <summary>
/// Setting a table up: creating it, and what its host may change before a match — the language
/// of its content, its house rules and who the host is.
/// </summary>
public partial class GameHub
{
	/// <summary>
	/// Create a new game/lobby via SignalR
	/// </summary>
	public async Task CreateGameLobby(CreateGameRequest request)
	{
		try
		{
			var requestedLanguage = request?.Language;
			if (request is null
				|| !LobbyInput.IsIdentifier(request.HostToken, optional: true)
				|| !LobbyInput.TryNormalizeDisplayName(request.Board, out var boardName)
				|| !LobbyInput.IsIdentifier(request.PackageToken, optional: true)
				|| !LobbyInput.IsIdentifier(request.HostSeatId, optional: true)
				|| !LobbyInput.IsPlayerCount(request.MaxPlayers))
			{
				await Clients.Caller.SendAsync("Error", "INVALID_LOBBY_REQUEST");
				return;
			}

			if (await SeatNameOfCallerAsync(request.HostName) is not { } hostName)
			{
				return;
			}
			request = request with
			{
				HostName = hostName,
				Board = boardName,
				Language = LobbyInput.NormalizeLanguage(request.Language),
			};
			var gameId = IdGenerator.GameId();
			var inviteCode = IdGenerator.InviteCode();
			var hostId = IdGenerator.PlayerId();
			var hostSecretId = IdGenerator.SecureId();
			var hostRejoinCode = IdGenerator.RejoinCode();

			// A package game records how to re-derive its package on restore: a shipped board by id,
			// or an uploaded board by its durable blob key (tracked by the store at stage time).
			var origin = request.PackageToken is { } token ? _packageStore.GetOrigin(token) : null;
			if (request.PackageToken is not null && origin is null)
			{
				// The upload may have expired before the host submitted the lobby. Never persist a
				// package game that has no shipped source or durable blob from which it can restore.
				await Clients.Caller.SendAsync("Error", "INVALID_LOBBY_REQUEST");
				return;
			}
			var stagedDefinition = request.PackageToken is { } stagedToken
				? _packageStore.GetDefinition(stagedToken)
				: null;
			// The lobby only offers sizes the board supports; a client that asks for another would
			// open a table that can never start.
			if (stagedDefinition is { Manifest.Players: { } seats }
				&& (request.MaxPlayers < seats.Min || request.MaxPlayers > seats.Max))
			{
				await Clients.Caller.SendAsync("Error", "INVALID_LOBBY_REQUEST");
				return;
			}
			// A family whose content is language-split (forbidden's words, trivia's questions) makes
			// the host pick ONE deck for the whole table; everyone else keeps their own UI locale.
			var contentLanguages = stagedDefinition is null
				? new List<string>()
				: GameFamilies.For(stagedDefinition.Manifest.GameType).ContentLanguages(stagedDefinition).ToList();
			if (contentLanguages.Count > 0)
			{
				if (!LobbyInput.TrySelectLanguage(contentLanguages, requestedLanguage, out var selectedContentLanguage))
				{
					await Clients.Caller.SendAsync("Error", "CONTENT_LANGUAGE_UNAVAILABLE");
					return;
				}
				request = request with { Language = selectedContentLanguage };
			}
			// A family that plays only in teams (forbidden: clue-giver vs the opposing monitor) says
			// how many; the table must split evenly into exactly that many. The host's house rules
			// are part of the question: the same family seated "everyone for themselves" has no
			// teams to arrange, and then a team count is the thing that does not fit.
			var family = GameFamilies.For(stagedDefinition?.Manifest.GameType);
			if (family.PlayersChooseTokens && request.HostToken is null)
			{
				await Clients.Caller.SendAsync("Error", "INVALID_LOBBY_REQUEST");
				return;
			}
			var requiredTeams = family.RequiredTeamsUnder(request.RuleValues);
			if (requiredTeams is { } required
				&& (request.TeamCount != required
					|| request.MaxPlayers % required != 0
					|| request.MaxPlayers / required < 2))
			{
				await Clients.Caller.SendAsync("Error", "BAD_TEAM_COUNT");
				return;
			}
			if (requiredTeams is null && family.RequiredTeamCount is not null && request.TeamCount is > 0)
			{
				await Clients.Caller.SendAsync("Error", "BAD_TEAM_COUNT");
				return;
			}

			// Team mode: the count must produce at least two EQUAL teams of at least
			// two players out of the (now exact) player count.
			if (request.TeamCount is { } teamCount && teamCount != 0
				&& (teamCount < 2 || request.MaxPlayers % teamCount != 0 || request.MaxPlayers / teamCount < 2))
			{
				await Clients.Caller.SendAsync("Error", "BAD_TEAM_COUNT");
				return;
			}

			var gameDocument = new GameDocument
			{
				Id = $"game-{gameId}",
				GameId = gameId,
				Status = GameStatus.WaitingForPlayers,
				HostId = hostId,
				InviteCode = inviteCode,
				MaxPlayers = request.MaxPlayers,
				Board = request.Board,
				Language = request.Language,
				ContentLanguages = contentLanguages,
				PackageToken = request.PackageToken,
				// What this table is set up to play, recorded now so its own page can offer the
				// family's setup later without re-staging the package to find out.
				GameType = stagedDefinition?.Manifest.GameType,
				ShippedBoardId = origin?.ShippedId,
				PackageBlobKey = origin?.BlobKey,
				RuleValues = stagedDefinition is null
					? request.RuleValues
					: family.TableRuleValues(stagedDefinition, request.RuleValues),
				RaceTeams = request.RaceTeams,
				TeamCount = request.TeamCount is 0 ? null : request.TeamCount,
				// Voice is a property of the DEPLOYMENT, not a per-game decision made before anyone
				// knows they will want it: a game created without it could never be given it later,
				// which is exactly when a table discovers it wants to talk. Every game where the
				// relay exists therefore offers the room from the start, and the host opens or
				// closes it from inside the game. Joining stays each player's own choice.
				VoiceChatEnabled = _voiceService?.IsConfigured == true,
				Settings = request.Settings ?? new GameSettings(),
				Players = new List<LobbyPlayer>
				{
					new LobbyPlayer
					{
						Id = hostId,
						Name = request.HostName,
						Token = family.PlayersChooseTokens ? request.HostToken! : string.Empty,
						SeatId = request.HostSeatId,
						IsHost = true,
						IsReady = true,
						PlayerSecretId = hostSecretId,
						RejoinCode = hostRejoinCode,
						// Read from the caller's own session, never from the request: a client that
						// could name its account could name somebody else's.
						UserId = SignedInUserId(),
					}
				}
			};

			var savedGame = await _gameRepository.CreateGameAsync(gameDocument);

			await Groups.AddToGroupAsync(Context.ConnectionId, $"lobby_{gameId}");
			await SeatCallerAtAsync(gameId, hostId);
			_registry.MapLobbyConnection(Context.ConnectionId, gameId);

			var response = new CreateGameResponse
			{
				GameId = gameId,
				InviteCode = inviteCode,
				Game = savedGame.Sanitized(),
				HostSecretId = hostSecretId,
				HostRejoinCode = RejoinCodeForOwnNewSeat(hostRejoinCode)
			};

			await Clients.Caller.SendAsync("GameCreated", response);
			_logger?.LogInformation("Game created via SignalR: {GameId}", gameId);
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in CreateGameLobby");
			await Clients.Caller.SendAsync("Error", "GAME_CREATE_ERROR");
		}
	}

	/// <summary>The host changes the one shared content deck while waiting — the forbidden words
	/// to guess, the trivia questions to answer. The selected package language is persisted and
	/// broadcast; game start then resolves exactly that one deck for every player. A game whose
	/// package has no language-split content offers no choice, so this rejects it.</summary>
	public async Task SetContentLanguage(SetContentLanguageRequest request)
	{
		try
		{
			if (request is null
				|| !LobbyInput.IsIdentifier(request.GameId)
				|| !LobbyInput.IsIdentifier(request.HostId))
			{
				await Clients.Caller.SendAsync("Error", "INVALID_LOBBY_REQUEST");
				return;
			}
			if (!IsConnectionAuthenticated(out var callerId, out var callerGameId)
				|| callerId != request.HostId
				|| callerGameId != request.GameId)
			{
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}

			// Decided and saved in one step under the table's gate, and only the language is
			// changed: a copy read first and saved whole undid whatever was written in between.
			string? refusal = null;
			string? selectedLanguage = null;
			var savedGame = await _registry.MutateDocumentAsync(request.GameId, game =>
			{
				var selected = string.Empty;
				refusal = game.HostId != request.HostId ? "HOST_ONLY"
					: game.Status != GameStatus.WaitingForPlayers ? "GAME_ALREADY_STARTED"
					: !LobbyInput.TrySelectLanguage(game.ContentLanguages, request.Language, out selected)
						? "CONTENT_LANGUAGE_UNAVAILABLE"
					: null;
				if (refusal is not null || game.Language == selected)
				{
					return null;
				}

				selectedLanguage = selected;
				return game with { Language = selected };
			});
			if (savedGame is null || refusal is not null)
			{
				await Clients.Caller.SendAsync("Error", refusal ?? "GAME_NOT_FOUND");
				return;
			}
			if (selectedLanguage is null)
			{
				return; // already the table's language: nothing to say
			}

			var lobbyGroup = $"lobby_{savedGame.GameId}";
			await Clients.Group(lobbyGroup).SendAsync("LobbyUpdated", savedGame.Sanitized());
			await Clients.Group(lobbyGroup).SendAsync("ContentLanguageChanged", new
			{
				gameId = savedGame.GameId,
				language = selectedLanguage,
			});
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in SetContentLanguage");
			await Clients.Caller.SendAsync("Error", "SET_CONTENT_LANGUAGE_FAILED");
		}
	}

	/// <summary>
	/// The host hands the sceptre to somebody else without leaving. The same succession a
	/// departure performs, done on purpose: only the host may, only to a human who is actually at
	/// this table, and never to a bot.
	/// </summary>
	public async Task TransferHost(string newHostId)
	{
		try
		{
			if (!IsConnectionAuthenticated(out var playerId, out var gameId))
			{
				await Clients.Caller.SendAsync("Error", "NOT_AUTHENTICATED");
				return;
			}

			string? refusal = null;
			var saved = await _registry.MutateDocumentAsync(gameId!, document =>
			{
				if (document.HostId != playerId)
				{
					refusal = "HOST_ONLY";
					return null;
				}
				var target = document.Players.FirstOrDefault(p => p.Id == newHostId);
				if (target is null || target.IsBot)
				{
					refusal = "PLAYER_NOT_FOUND";
					return null;
				}
				if (target.Id == playerId)
				{
					return null; // already the host: nothing to say
				}
				return document with
				{
					Players = document.Players.Select(p => p with { IsHost = p.Id == newHostId }).ToList(),
					HostId = newHostId,
				};
			});

			if (refusal is not null)
			{
				await Clients.Caller.SendAsync("Error", refusal);
				return;
			}
			if (saved is null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}

			await Clients.Group(gameId!).SendAsync("HostChanged", new
			{
				GameId = gameId,
				HostId = saved.HostId,
				HostName = saved.Players.FirstOrDefault(p => p.Id == saved.HostId)?.Name,
			});
			await Clients.Group(gameId!).SendAsync("LobbyUpdated", saved.Sanitized());
			await Clients.Group($"lobby_{gameId}").SendAsync("LobbyUpdated", saved.Sanitized());
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in TransferHost");
			await Clients.Caller.SendAsync("Error", "TRANSFER_HOST_FAILED");
		}
	}

	/// <summary>
	/// The caller has closed the notice that this table's match was lost
	/// (<see cref="GameDocument.InterruptedMatch"/>), so their seat stops owing it, on every
	/// device. Nobody else is told: it changes nothing anyone else is shown. A caller that is not
	/// seated, or names a notice that is not the table's, changes nothing.
	/// </summary>
	public async Task AcknowledgeInterruptedMatch(string noticeId)
	{
		if (!IsConnectionAuthenticated(out var playerId, out var gameId))
		{
			return;
		}

		await _registry.AcknowledgeInterruptedMatchAsync(gameId!, playerId!, noticeId);
	}

	/// <summary>
	/// The package this table plays: its pieces, its rule catalogue, its player range. Asked
	/// through the hub rather than by token over REST for one reason — a staged package lives in
	/// the PROCESS, and a table outlives processes. Only the game document knows where its board
	/// came from, so this re-stages it when it is no longer in memory, exactly as starting a match
	/// does. Without that, a table opened after a restart named every player's piece by its raw id
	/// and offered the host no rules.
	///
	/// Re-staging also puts the package's own translations and guide back within reach of the
	/// endpoints that serve them by token, so this is what the table asks FIRST.
	/// </summary>
	public async Task<PackageUploadResponse?> GetTablePackage()
	{
		if (!IsConnectionAuthenticated(out _, out var gameId))
		{
			await Clients.Caller.SendAsync("Error", "NOT_AUTHENTICATED");
			return null;
		}

		var game = await _gameRepository.LoadGameAsync(gameId!);
		var token = game?.GameState?.PackageToken ?? game?.PackageToken;
		if (game is null || string.IsNullOrEmpty(token))
		{
			return null;
		}

		var definition = _packageStore.GetDefinition(token) ?? await _packageRestorer.ReStageAsync(game);
		return definition is null ? null : PackageSummaries.For(token, definition);
	}

	/// <summary>
	/// The host changes the board's house rules for the NEXT match, from the table. A table plays
	/// again and again, and a group that has just finished one game is exactly when it decides that
	/// auctions were a mistake — so the values it starts from must be editable while nothing is
	/// running. They are stored raw: the rule CATALOG belongs to the package, and start already
	/// applies these over its defaults through it (GameDefinitionAdapter.EffectiveSettings), so
	/// validating them twice here would only be a second place to get the rules wrong.
	/// </summary>
	public async Task SetTableRules(SetTableRulesRequest request)
	{
		try
		{
			if (request is null
				|| !LobbyInput.IsIdentifier(request.GameId)
				|| !LobbyInput.IsIdentifier(request.HostId))
			{
				await Clients.Caller.SendAsync("Error", "INVALID_LOBBY_REQUEST");
				return;
			}
			if (!IsConnectionAuthenticated(out var callerId, out var callerGameId)
				|| callerId != request.HostId
				|| callerGameId != request.GameId)
			{
				await Clients.Caller.SendAsync("Error", "HOST_ONLY");
				return;
			}

			var game = await _gameRepository.LoadGameAsync(request.GameId);
			if (game is null)
			{
				await Clients.Caller.SendAsync("Error", "GAME_NOT_FOUND");
				return;
			}
			var family = GameFamilies.For(game.GameType);
			string? Refusal(GameDocument table)
				=> table.HostId != request.HostId ? "HOST_ONLY"
				// Mid-match the rules are already in effect; changing them under a live game would
				// mean two different rulebooks in one match.
				: table.Status != GameStatus.WaitingForPlayers ? "GAME_ALREADY_STARTED"
				// The table's shape was fixed when it was created: its size, and whether it is
				// arranged in teams. A rule that would need teams this table never arranged — or
				// drop the ones it did — is not a rule change but a different table, so it is
				// refused here rather than discovered at the start, when the room is full and
				// waiting.
				: family.RequiredTeamsUnder(request.RuleValues) != family.RequiredTeamsUnder(table.RuleValues) ? "BAD_TEAM_COUNT"
				: null;
			if (Refusal(game) is { } early)
			{
				await Clients.Caller.SendAsync("Error", early);
				return;
			}

			// Completed as at creation: what the package settles without asking must survive a save.
			var definition = game.PackageToken is { } packageToken
				? _packageStore.GetDefinition(packageToken) ?? await _packageRestorer.ReStageAsync(game)
				: null;
			var ruleValues = definition is null ? request.RuleValues : family.TableRuleValues(definition, request.RuleValues);

			// Fetching the package can take a while, and the table moves meanwhile: the rules go
			// onto the table as it is NOW, decided again under its gate, and nothing else of it
			// is written. Saving the copy read above undid whatever had been written since.
			string? refusal = null;
			var savedGame = await _registry.MutateDocumentAsync(game.GameId, current =>
			{
				refusal = Refusal(current);
				return refusal is null ? current with { RuleValues = ruleValues } : null;
			});
			if (savedGame is null || refusal is not null)
			{
				await Clients.Caller.SendAsync("Error", refusal ?? "GAME_NOT_FOUND");
				return;
			}

			await Clients.Group($"lobby_{savedGame.GameId}").SendAsync("LobbyUpdated", savedGame.Sanitized());
		}
		catch (Exception ex)
		{
			_logger?.LogError(ex, "Error in SetTableRules");
			await Clients.Caller.SendAsync("Error", "SET_TABLE_RULES_FAILED");
		}
	}
}
