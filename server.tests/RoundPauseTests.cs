using CorroServer.Models;
using CorroServer.Models.Corro;
using CorroServer.Services;
using CorroServer.Services.Bots;
using CorroServer.Services.Commands;
using CorroServer.Services.Corro;
using CorroServer.Services.Rules;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// The rest between two rounds. Reported from play with VoiceOver: a bot drew a card in the new
/// round while the results of the last one were still being read, and cut them short.
/// </summary>
public class RoundPauseTests
{
	/// <summary>A real journey match one card away from the end of its first hand.</summary>
	private static async Task<(GameService Service, List<string> Heard)> OneCardFromTheEndAsync(TimeSpan? pause)
	{
		var def = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir("great-route"));
		var service = new GameService(new CorroRulebook(), new AuctionRulebook(),
			roundPause: pause is { } duration ? new RoundPauseOptions { Duration = duration } : null);
		var heard = new List<string>();
		service.OnGameEvents += batch =>
		{
			lock (heard) { heard.AddRange(batch.Select(line => line.Event.Key)); }
			return Task.CompletedTask;
		};
		await service.InitializeFromDefinitionAsync(new List<Player>
		{
			new() { Id = "a", Name = "Ana", Token = "car" },
			new() { Id = "b", Name = "Bot 1", Token = "motorbike", IsBot = true },
		}, def, "es");

		var journey = service.GameState!.Journey!;
		var seat = JourneyRulebook.SeatOf(journey, "a");
		seat.Hazards.Clear();
		seat.Km = service.GameState.JourneyRules!.GoalKm - 25;
		var hand = JourneyRulebook.MemberOf(journey, "a").Hand;
		hand.Clear();
		hand.Add(new JourneyCardInstance { InstanceId = "last", CardId = "distance-25" });
		journey.HasDrawn = true;
		return (service, heard);
	}

	private static Task<ServerResponse> WinTheHandAsync(GameService service)
		=> service.ExecuteCommandAsync(new JourneyPlayCommand { PlayerId = "a", InstanceId = "last" });

	[Fact]
	public async Task The_next_round_is_dealt_but_nobody_plays_in_it_until_the_rest_is_over()
	{
		var (service, heard) = await OneCardFromTheEndAsync(TimeSpan.FromSeconds(60));
		Assert.IsType<JourneyActionResponse>(await WinTheHandAsync(service));

		var state = service.GameState!;
		Assert.Equal(2, state.Journey!.Round);
		Assert.True(heard.IndexOf("game.journey_new_hand") < heard.IndexOf("game.round_pause"));
		Assert.InRange(RoundPause.Remaining(state, DateTime.UtcNow).TotalSeconds, 30, 60);

		var early = await service.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = state.CurrentTurn! });
		Assert.Equal(RoundPause.ErrorCode, Assert.IsType<ErrorResponse>(early).Code);

		state.RoundPauseUntil = DateTime.UtcNow.AddMilliseconds(-1);
		Assert.IsType<JourneyActionResponse>(
			await service.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = state.CurrentTurn! }));
	}

	[Fact]
	public async Task A_bot_waits_for_the_rest_and_then_plays()
	{
		var rest = TimeSpan.FromSeconds(1.5);
		var (service, _) = await OneCardFromTheEndAsync(rest);
		var draws = new List<DateTime>();
		service.OnGameEvents += batch =>
		{
			if (batch.Any(line => line.Event.Key == "game.journey_drew")) { lock (draws) { draws.Add(DateTime.UtcNow); } }
			return Task.CompletedTask;
		};
		new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero }).Attach("g1", service);
		await WinTheHandAsync(service);
		Assert.Equal("b", service.GameState!.CurrentTurn);
		var until = service.GameState.RoundPauseUntil!.Value;

		var deadline = DateTime.UtcNow.AddSeconds(30);
		while (draws.Count == 0 && DateTime.UtcNow < deadline) await Task.Delay(25);
		Assert.NotEmpty(draws);
		Assert.True(draws[0] >= until, $"the bot drew {(until - draws[0]).TotalMilliseconds} ms early");
	}

	[Fact]
	public async Task Without_a_rest_set_the_match_goes_straight_on_and_says_nothing_about_it()
	{
		var (service, heard) = await OneCardFromTheEndAsync(pause: null);
		await WinTheHandAsync(service);
		Assert.Null(service.GameState!.RoundPauseUntil);
		Assert.DoesNotContain("game.round_pause", heard);
	}

	[Fact]
	public async Task Whoever_leaves_during_the_rest_leaves_the_match_too()
	{
		var (service, _) = await OneCardFromTheEndAsync(TimeSpan.FromSeconds(60));
		await WinTheHandAsync(service);
		var response = await service.ExecuteCommandAsync(new DeclareBankruptcyCommand { PlayerId = "a" });
		Assert.IsNotType<ErrorResponse>(response);
		Assert.True(service.GameState!.IsGameOver, "with one player left there is no match to wait for");
	}

	[Fact]
	public void The_table_can_still_be_read_during_the_rest()
	{
		var state = TestFixtures.NewState([TestFixtures.NewPlayer("a")]);
		state.RoundPauseUntil = DateTime.UtcNow.AddMinutes(1);
		Assert.Null(CommandDispatcher.CheckRoundPause(new GetMoneyCommand { PlayerId = "a" }, state));
		Assert.Equal(RoundPause.ErrorCode, CommandDispatcher.CheckRoundPause(new EndTurnCommand { PlayerId = "a" }, state));
	}

	[Fact]
	public void A_match_rests_ten_seconds_unless_told_otherwise()
		=> Assert.Equal(TimeSpan.FromSeconds(10), new RoundPauseOptions().Duration);
}
