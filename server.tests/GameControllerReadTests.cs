using CorroServer.Controllers;
using CorroServer.Models;
using CorroServer.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

public class GameControllerReadTests
{
	[Fact]
	public async Task GetGame_returns_not_found_for_an_unknown_id()
	{
		var result = await new GameController(new FakeRepository(null), NullLogger<GameController>.Instance)
			.GetGame("missing");

		Assert.Equal("GAME_NOT_FOUND", Assert.IsType<NotFoundObjectResult>(result.Result).Value);
	}

	/// <summary>
	/// The endpoint is unauthenticated, so it says whether the table exists and what stage it is
	/// at, and nothing else. It used to return the whole document minus the credentials — chat
	/// history, invite code and package token included — to anybody who knew or guessed the id.
	/// </summary>
	[Fact]
	public async Task GetGame_says_only_that_the_table_exists_and_its_stage()
	{
		var game = new GameDocument
		{
			Id = "game-1",
			GameId = "1",
			Status = GameStatus.WaitingForPlayers,
			HostId = "host",
			InviteCode = "INV1",
			PackageToken = "staged-token",
			ChatMessages = new List<ChatMessage>
			{
				new() { Id = "m1", PlayerId = "host", PlayerName = "Host", Text = "a private word", SentAt = DateTime.UtcNow },
			},
			Players = new List<LobbyPlayer>
			{
				new()
				{
					Id = "host", Name = "Host", Token = "disc", IsHost = true,
					PlayerSecretId = "secret", RejoinCode = "REJOIN12",
				},
			},
		};

		var result = await new GameController(new FakeRepository(game), NullLogger<GameController>.Instance)
			.GetGame("1");

		var summary = Assert.IsType<GameSummary>(Assert.IsType<OkObjectResult>(result.Result).Value);
		Assert.Equal(new GameSummary("1", "waiting_for_players"), summary);
		var json = System.Text.Json.JsonSerializer.Serialize(summary);
		foreach (var leaked in new[] { "a private word", "INV1", "staged-token", "secret", "REJOIN12", "Host" })
		{
			Assert.DoesNotContain(leaked, json);
		}
	}

	[Theory]
	[InlineData("../../etc")]
	[InlineData("a b")]
	[InlineData("")]
	public async Task GetGame_does_not_look_up_what_could_not_be_an_id(string id)
	{
		var result = await new GameController(new FakeRepository(null, failOnRead: true), NullLogger<GameController>.Instance)
			.GetGame(id);

		Assert.IsType<NotFoundObjectResult>(result.Result);
	}

	/// <summary>The copy sent to everybody at a table on every lobby update.</summary>
	[Fact]
	public void The_copy_sent_to_clients_carries_no_chat_and_no_storage_key()
	{
		var safe = new GameDocument
		{
			Id = "game-1", GameId = "1", Status = GameStatus.WaitingForPlayers, HostId = "host", InviteCode = "INV1",
			PackageBlobKey = "packages/abc.corro",
			ChatMessages = new List<ChatMessage>
			{
				new() { Id = "m1", PlayerId = "host", PlayerName = "Host", Text = "a private word", SentAt = DateTime.UtcNow },
			},
			Players = new List<LobbyPlayer>
			{
				new() { Id = "host", Name = "Host", Token = "disc", IsHost = true, PlayerSecretId = "secret", RejoinCode = "REJOIN12" },
			},
		}.Sanitized();

		Assert.Empty(safe.ChatMessages);
		Assert.Null(safe.PackageBlobKey);
		Assert.Equal(string.Empty, Assert.Single(safe.Players).PlayerSecretId);
		Assert.Null(safe.Players[0].RejoinCode);
	}

	private sealed class FakeRepository(GameDocument? game, bool failOnRead = false) : IGameRepository
	{
	/// <summary>Nothing invites anybody in this stub; the tests that care use their own.</summary>
	public Task<IReadOnlyList<TableSummary>> GetTablesInvitingUserAsync(
		string userId, int maxCount, CancellationToken ct = default) =>
		Task.FromResult<IReadOnlyList<TableSummary>>(Array.Empty<TableSummary>());

		public Task<GameDocument?> LoadGameAsync(string gameId)
			=> failOnRead ? throw new InvalidOperationException("The repository must not be read") : Task.FromResult(game);
		public Task<TableSummary?> GetByInviteCodeAsync(string inviteCode) => Task.FromResult<TableSummary?>(null);
		public Task<RejoinSeat?> GetByRejoinCodeAsync(string rejoinCode) => Task.FromResult<RejoinSeat?>(null);
		public Task<IReadOnlyList<TableSummary>> GetGamesForUserAsync(string userId, int maxCount, CancellationToken ct = default)
			=> Task.FromResult<IReadOnlyList<TableSummary>>(Array.Empty<TableSummary>());
		public Task<int> ReassignSeatsAsync(string fromUserId, string toUserId, CancellationToken ct = default)
			=> Task.FromResult(0);
		public Task<bool> DeleteGameAsync(string gameId) => throw new NotImplementedException();
		public async IAsyncEnumerable<string> GetGameIdsLastUpdatedBeforeAsync(DateTime cutoffUtc, int maxCount, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct = default)
		{
			await Task.CompletedTask;
			yield break;
		}
		public Task<bool> HasPackageReferenceAsync(string? packageToken, string? packageBlobKey, CancellationToken ct = default)
			=> Task.FromResult(false);
		public Task<IReadOnlySet<string>> GetReferencedPackageBlobKeysAsync(CancellationToken ct = default)
			=> Task.FromResult<IReadOnlySet<string>>(new HashSet<string>());
		public Task<GameDocument> CreateGameAsync(GameDocument value) => throw new NotImplementedException();
		public Task<GameDocument> UpdateGameAsync(GameDocument value) => throw new NotImplementedException();
	}
}
