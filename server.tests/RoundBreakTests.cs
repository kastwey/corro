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
/// The break between two rounds. Reported from play with VoiceOver: a bot drew a card in the new
/// round while the results of the last one were still being read, and cut them short.
/// </summary>
public class RoundBreakTests
{
	private static readonly TimeSpan Long = TimeSpan.FromSeconds(60);

	/// <summary>A real journey match one card away from the end of its first hand.</summary>
	private static async Task<(GameService Service, List<string> Heard)> OneCardFromTheEndAsync(
		TimeSpan? pause, params Player[] rivals)
	{
		var def = await new CorroPackageLoader().LoadAsync(CorroTestPaths.PackageDir("great-route"));
		var service = new GameService(new CorroRulebook(), new AuctionRulebook(),
			roundBreak: pause is { } duration ? new RoundBreakOptions { Duration = duration } : null);
		var heard = new List<string>();
		service.OnGameEvents += batch =>
		{
			lock (heard) { heard.AddRange(batch.Select(line => line.Event.Key)); }
			return Task.CompletedTask;
		};
		await service.InitializeFromDefinitionAsync(
			[new() { Id = "a", Name = "Ana", Token = "car" }, .. rivals], def, "es");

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

	private static Player Bot => new() { Id = "bot", Name = "Bot 1", Token = "motorbike", IsBot = true };
	private static Player Berto => new() { Id = "b", Name = "Berto", Token = "motorbike" };
	private static Player Carla => new() { Id = "c", Name = "Carla", Token = "van" };

	private static Task<ServerResponse> WinTheHandAsync(GameService service)
		=> service.ExecuteCommandAsync(new JourneyPlayCommand { PlayerId = "a", InstanceId = "last" });

	private static Task<ServerResponse> ReadyAsync(GameService service, string playerId, int round = 1)
		=> service.ExecuteCommandAsync(new RoundReadyCommand { PlayerId = playerId, Round = round });

	[Fact]
	public async Task The_results_wait_on_screen_and_nobody_plays_or_hears_of_the_next_round()
	{
		var (service, heard) = await OneCardFromTheEndAsync(Long, Berto);
		Assert.IsType<JourneyActionResponse>(await WinTheHandAsync(service));

		var state = service.GameState!;
		var pause = state.RoundBreak!;
		Assert.Equal((1, 60), (pause.Round, pause.DurationSeconds));
		Assert.Equal(["a"], pause.WinnerIds);
		Assert.Equal(["a"], pause.Rows[0].MemberIds);
		Assert.True(pause.Rows[0].Points > 0);
		Assert.Equal(pause.Rows[0].Points, pause.Rows[0].Total);
		Assert.Contains(heard, key => key.StartsWith("game.journey_hand_score"));
		Assert.DoesNotContain("game.journey_new_hand", heard);
		Assert.DoesNotContain(heard, key => key.StartsWith("game.turn_of"));

		var early = await service.ExecuteCommandAsync(new JourneyDrawCommand { PlayerId = state.CurrentTurn! });
		Assert.Equal(RoundBreaks.ErrorCode, Assert.IsType<ErrorResponse>(early).Code);
	}

	[Fact]
	public async Task The_round_starts_when_every_person_is_ready_and_bots_are_not_waited_for()
	{
		var (service, heard) = await OneCardFromTheEndAsync(Long, Berto, Bot);
		await WinTheHandAsync(service);

		Assert.False(Assert.IsType<RoundBreakResponse>(await ReadyAsync(service, "a")).Open);
		Assert.False(Assert.IsType<RoundBreakResponse>(await ReadyAsync(service, "a")).Open); // a second tap is not Berto's
		Assert.DoesNotContain("game.journey_new_hand", heard);

		Assert.True(Assert.IsType<RoundBreakResponse>(await ReadyAsync(service, "b")).Open);
		Assert.Null(service.GameState!.RoundBreak);
		Assert.Contains("game.journey_new_hand", heard);
		Assert.IsType<JourneyActionResponse>(await service.ExecuteCommandAsync(
			new JourneyDrawCommand { PlayerId = service.GameState.CurrentTurn! }));

		Assert.IsType<ErrorResponse>(await ReadyAsync(service, "a")); // a late tap on a screen that is gone
	}

	[Fact]
	public async Task The_round_starts_when_the_time_is_up_and_not_before()
	{
		var (service, heard) = await OneCardFromTheEndAsync(TimeSpan.FromSeconds(1), Berto);
		await WinTheHandAsync(service);
		var end = new EndRoundBreakCommand { PlayerId = "a" };
		Assert.IsType<ErrorResponse>(await service.ExecuteCommandAsync(end));

		await Task.Delay(1050);
		Assert.True(Assert.IsType<RoundBreakResponse>(await service.ExecuteCommandAsync(end)).Open);
		Assert.Single(heard, "game.journey_new_hand");
	}

	[Fact]
	public async Task A_bot_plays_only_once_the_round_starts()
	{
		var (service, heard) = await OneCardFromTheEndAsync(Long, Bot);
		new BotDriver(new BotOptions { ActionDelay = TimeSpan.Zero }).Attach("g1", service);
		await WinTheHandAsync(service);
		await service.NotifyStateChangedAsync();
		await Task.Delay(200);
		Assert.DoesNotContain("game.journey_drew", heard);

		await ReadyAsync(service, "a");
		await service.NotifyStateChangedAsync();
		var deadline = DateTime.UtcNow.AddSeconds(20);
		bool Drew() { lock (heard) { return heard.Contains("game.journey_drew"); } }
		while (!Drew() && DateTime.UtcNow < deadline) await Task.Delay(25);
		Assert.True(Drew());
	}

	[Fact]
	public async Task Whoever_leaves_is_not_waited_for_and_loses_the_turn_they_were_about_to_have()
	{
		var (service, heard) = await OneCardFromTheEndAsync(Long, Berto, Carla);
		await WinTheHandAsync(service);
		Assert.Equal("b", service.GameState!.CurrentTurn);
		await ReadyAsync(service, "a");
		await ReadyAsync(service, "c");

		Assert.IsNotType<ErrorResponse>(await service.ExecuteCommandAsync(new DeclareBankruptcyCommand { PlayerId = "b" }));
		Assert.Null(service.GameState.RoundBreak);
		Assert.Equal("c", service.GameState.CurrentTurn);
		Assert.Single(heard, "game.journey_new_hand");
	}

	[Fact]
	public async Task When_leaving_ends_the_match_there_is_no_break_left()
	{
		var (service, _) = await OneCardFromTheEndAsync(Long, Berto);
		await WinTheHandAsync(service);
		await service.ExecuteCommandAsync(new DeclareBankruptcyCommand { PlayerId = "a" });
		Assert.True(service.GameState!.IsGameOver);
		Assert.Null(service.GameState.RoundBreak);
	}

	[Fact]
	public async Task Without_breaks_the_match_goes_straight_on()
	{
		var (service, heard) = await OneCardFromTheEndAsync(pause: null, Berto);
		await WinTheHandAsync(service);
		Assert.Null(service.GameState!.RoundBreak);
		Assert.Contains("game.journey_new_hand", heard);
	}

	/// <summary>The same table, in a match with breaks: for the tests of each family.</summary>
	internal static GameContext WithBreak(GameContext context) => new()
	{
		GameState = context.GameState,
		Helper = context.Helper,
		Settings = context.Settings,
		FamilyRuntime = context.FamilyRuntime,
		Random = context.Random,
		Announce = context.Announce,
		Announcer = context.Announcer,
		Presenter = context.Presenter,
		RoundBreak = TimeSpan.FromSeconds(30),
	};

	[Fact]
	public void The_table_can_still_be_read_during_the_break()
	{
		var state = TestFixtures.NewState([TestFixtures.NewPlayer("a")]);
		state.RoundBreak = new RoundBreak { Round = 1, Rows = [], StartedAt = DateTime.UtcNow, DurationSeconds = 30 };
		Assert.Null(CommandDispatcher.CheckRoundBreak(new GetMoneyCommand { PlayerId = "a" }, state));
		Assert.Equal(RoundBreaks.ErrorCode, CommandDispatcher.CheckRoundBreak(new EndTurnCommand { PlayerId = "a" }, state));
	}

	[Fact]
	public void A_table_waits_half_a_minute_at_most_unless_told_otherwise()
		=> Assert.Equal(TimeSpan.FromSeconds(30), new RoundBreakOptions().Duration);
}
