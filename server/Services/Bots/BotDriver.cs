using System.Collections.Concurrent;
using System.Diagnostics;
using CorroServer.Models;
using CorroServer.Services.Corro.Families;

namespace CorroServer.Services.Bots;

/// <summary>Tuning knobs for the driver. The E2E environment shortens the delay.</summary>
public sealed record BotOptions
{
	/// <summary>Pause before each bot action: humanizing, and it lets the announcement flow
	/// breathe — a screen-reader player follows a bot's turn like a human's. Live-play
	/// tuning: 1.2s felt rushed (the bot's lines stepped on the player's own turn still
	/// being read); 3.5s gives the reader room to finish before the bot "thinks".</summary>
	public TimeSpan ActionDelay { get; init; } = TimeSpan.FromMilliseconds(3500);
}

/// <summary>
/// Drives every BOT seat of a live game from OUTSIDE the engine. The separation contract:
/// the engine (GameService, rulebooks, handlers) has no idea bots exist — this class
/// observes the game's state-changed event and, when a bot owns the next decision, executes
/// its policy's command through <see cref="IGameService.ExecuteCommandAsync"/>, the exact
/// pipeline a human's command takes (same gates, same announcements, same persistence).
///
/// One action per pass: each executed command changes the state, the event fires again and
/// the NEXT decision (possibly another bot's — bot-versus-bot chains) is taken. A bot
/// decides over its own PROJECTED view, so hidden information stays hidden from the machine
/// exactly as from a human.
///
/// There is never more than one pass running per game. A policy may think for a while, and an
/// event arriving meanwhile (a draw offer, somebody reconnecting) only marks the game to be
/// looked at again afterwards: no second search, and no event lost. A pass that throws or whose
/// command is rejected is repeated a couple of times and then left alone until the next event —
/// no hot loops by construction.
/// </summary>
public sealed class BotDriver
{
	private const int MaxRetries = 2;

	/// <summary>Times one pass decides again because its decision went stale, before it leaves the
	/// game to a new pass with its own pause.</summary>
	private const int MaxFreshDecisions = 3;

	private sealed class Attachment
	{
		public required IGameService Service { get; init; }
		public required IReadOnlyList<string> Bots { get; init; }
		public required IBotPolicy Policy { get; init; }
		/// <summary>What the caller does after a bot's command lands — the hub's own after-command
		/// work, which a bot move needs just as much as a human one.</summary>
		public Func<Task>? AfterCommand { get; init; }
		public Func<GameState, Task>? StateHandler { get; set; }
		public Func<IReadOnlyList<AnnouncementDispatch>, Task>? EventsHandler { get; set; }
		/// <summary>Cancelled when the game is no longer watched, so nobody keeps thinking for it.</summary>
		public CancellationTokenSource Stop { get; } = new();
		/// <summary>Guards the two flags below.</summary>
		public object Gate { get; } = new();
		public bool Running { get; set; }
		/// <summary>Something happened since the running pass last looked.</summary>
		public bool Dirty { get; set; }
	}

	private readonly ConcurrentDictionary<string, Attachment> _games = new();
	private readonly BotOptions _options;
	private readonly ILogger<BotDriver>? _logger;
	private readonly IReadOnlyList<IBotPolicy> _overrides;

	/// <param name="overrides">Policies built with services, preferred over the static registry's.</param>
	public BotDriver(BotOptions? options = null, ILogger<BotDriver>? logger = null, IEnumerable<IBotPolicy>? overrides = null)
	{
		_options = options ?? new BotOptions();
		_logger = logger;
		_overrides = overrides?.ToList() ?? new List<IBotPolicy>();
	}

	/// <summary>The policy that will really play a family, or null when it has no bots.</summary>
	public IBotPolicy? PolicyFor(string? gameType)
		=> _overrides.FirstOrDefault(policy => policy.GameType == gameType) ?? BotPolicies.For(gameType);

	/// <summary>
	/// Watch a live game (fresh start or restore). A no-op when the game has no bot seats
	/// or its family has no policy — attaching is always safe to call.
	/// </summary>
	public void Attach(string gameId, IGameService service, Func<Task>? afterCommand = null)
	{
		var state = service.GameState;
		if (state == null || state.IsGameOver)
		{
			return;
		}

		var bots = state.Players.Where(p => p.IsBot).Select(p => p.Id).ToList();
		if (bots.Count == 0)
		{
			return;
		}

		var policy = PolicyFor(state.GameType);
		if (policy == null)
		{
			_logger?.LogWarning("Game {GameId} has bots but no policy for '{GameType}'", gameId, state.GameType);
			return;
		}

		var attachment = new Attachment
		{
			Service = service, Bots = bots, Policy = policy, AfterCommand = afterCommand,
		};
		while (!_games.TryAdd(gameId, attachment))
		{
			if (!_games.TryGetValue(gameId, out var existing))
			{
				continue;
			}

			if (ReferenceEquals(existing.Service, service))
			{
				return; // already attached
			}

			// The table's PREVIOUS match, not noticed as finished yet: a host may press Start
			// again at once, and the bot must play the new one.
			Detach(gameId, existing);
		}

		// Two pulses, still zero engine knowledge: OnGameEvents flushes at the END of every
		// command (the reliable per-move heartbeat) and OnGameStateChanged covers the rest
		// (init/restore notifications).
		attachment.StateHandler = _ => PulseAsync(gameId, attachment);
		attachment.EventsHandler = _ => PulseAsync(gameId, attachment);
		service.OnGameStateChanged += attachment.StateHandler;
		service.OnGameEvents += attachment.EventsHandler;
		_logger?.LogInformation("BotDriver attached to {GameId}: {Count} bot(s), family {GameType}",
			gameId, bots.Count, state.GameType);
		// A bot may already own the first decision (it opens the game, or a restore landed
		// mid-bot-turn): evaluate once without waiting for a state change.
		Schedule(gameId, attachment);
	}

	/// <summary>Stop watching (game over or torn down). It removes only its OWN attachment: the
	/// table may already be playing the next match.</summary>
	private void Detach(string gameId, Attachment attachment)
	{
		_games.TryRemove(new KeyValuePair<string, Attachment>(gameId, attachment));
		attachment.Service.OnGameStateChanged -= attachment.StateHandler;
		attachment.Service.OnGameEvents -= attachment.EventsHandler;
		// Asynchronously: a pulse arrives from inside a command, and what waits on this token must not
		// run there.
		_ = attachment.Stop.CancelAsync();
	}

	private static bool IsFinished(Attachment attachment)
		=> !attachment.Service.IsGameActive || attachment.Service.GameState is not { IsGameOver: false };

	private Task PulseAsync(string gameId, Attachment attachment)
	{
		// Noticed here and not only between passes, so a bot stops thinking the moment its rival
		// resigns or the table is taken down.
		if (IsFinished(attachment))
		{
			Detach(gameId, attachment);
		}
		else
		{
			Schedule(gameId, attachment);
		}

		return Task.CompletedTask;
	}

	private void Schedule(string gameId, Attachment attachment)
	{
		lock (attachment.Gate)
		{
			attachment.Dirty = true;
			if (attachment.Running)
			{
				return;
			}

			attachment.Running = true;
		}

		_ = Task.Run(() => RunAsync(gameId, attachment));
	}

	/// <summary>Passes until nothing new has happened since the last one looked.</summary>
	private async Task RunAsync(string gameId, Attachment attachment)
	{
		var failures = 0;
		while (true)
		{
			var succeeded = false;
			try
			{
				succeeded = await ActOnceAsync(gameId, attachment);
			}
			catch (OperationCanceledException) when (attachment.Stop.IsCancellationRequested)
			{
				return;
			}
			catch (Exception ex)
			{
				_logger?.LogError(ex, "Bot pass failed for game {GameId}", gameId);
			}

			failures = succeeded ? 0 : failures + 1;
			lock (attachment.Gate)
			{
				if (failures is > 0 and <= MaxRetries)
				{
					attachment.Dirty = true;
				}

				if (!attachment.Dirty || attachment.Stop.IsCancellationRequested)
				{
					attachment.Running = false;
					return;
				}
			}

			if (!succeeded && attachment.Policy.ThinksDuringPause)
			{
				// The other policies pause at the start of every pass anyway.
				await Task.Delay(_options.ActionDelay);
			}
		}
	}

	/// <summary>One look at the game and at most one action. False when the action was refused.</summary>
	private async Task<bool> ActOnceAsync(string gameId, Attachment attachment)
	{
		var stop = attachment.Stop.Token;
		var policy = attachment.Policy;
		if (!policy.ThinksDuringPause)
		{
			await Task.Delay(_options.ActionDelay, stop);
			// Nor does a bot talk over the results of a round. Only what is left: its own pause counts.
			// A timer may wake a moment early, and the move would then be refused: hence the loop.
			while (attachment.Service.GameState is { } resting
				&& RoundPause.Remaining(resting, DateTime.UtcNow) is var rest && rest > TimeSpan.Zero)
			{
				await Task.Delay(rest + TimeSpan.FromMilliseconds(1), stop);
			}
		}

		// Cleared BEFORE looking: whatever happens from here on is seen by the next pass.
		lock (attachment.Gate)
		{
			attachment.Dirty = false;
		}

		if (IsFinished(attachment))
		{
			Detach(gameId, attachment);
			return true;
		}

		// The bot's own PROJECTED view: no peeking at hands or pile order.
		GameState ViewOf(string botId)
		{
			var state = attachment.Service.GameState!;
			return GameFamilies.For(state.GameType).ProjectFor(state, botId);
		}

		foreach (var botId in attachment.Bots)
		{
			var thinking = Stopwatch.StartNew();
			var allowed = policy.PauseFor(ViewOf(botId), botId, _options.ActionDelay);
			var command = await policy.DecideAsync(ViewOf(botId), botId, stop);
			if (command == null)
			{
				continue;
			}

			if (policy.ThinksDuringPause)
			{
				// A stale decision is taken again HERE, against the same clock: whoever outdated it (a
				// draw offer, say) has waited for this pause already and must not wait for another.
				for (var decided = 1; ; decided++)
				{
					var pause = allowed - thinking.Elapsed;
					if (pause > TimeSpan.Zero)
					{
						await Task.Delay(pause, stop);
					}

					stop.ThrowIfCancellationRequested();
					if (policy.StillApplies(command, ViewOf(botId), botId))
					{
						break;
					}

					if (decided > MaxFreshDecisions)
					{
						// The event that outdated it may have come before the flag was cleared.
						Schedule(gameId, attachment);
						return true;
					}

					command = await policy.DecideAsync(ViewOf(botId), botId, stop);
					if (command == null)
					{
						break;
					}
				}

				if (command == null)
				{
					continue; // what happened meanwhile left this bot nothing to do
				}
			}

			var response = await attachment.Service.ExecuteCommandAsync(command);
			if (response is ErrorResponse error)
			{
				_logger?.LogWarning("Bot {BotId} command {Type} rejected in {GameId}: {Code} — {Message}",
					botId, command.Type, gameId, error.Code, error.Message);
				return false;
			}

			// The hub does this after every HUMAN command: broadcast the new state to
			// the clients and enqueue persistence. Without it the clients' announcement
			// gate waits forever for a state that never arrives — and the bot's move
			// would never be saved.
			await attachment.Service.NotifyStateChangedAsync();
			// …and then the hub retires a finished match. Copying only the broadcast left the
			// TABLE believing a game was still running whenever a bot played the last card:
			// its status never returned to waiting, so the group could not start another.
			// Reported from play — a one-round game of Four Colours won by the bot.
			if (attachment.AfterCommand is { } afterCommand)
			{
				await afterCommand();
			}

			return true; // one action per pass; the resulting state change drives the next
		}

		return true;
	}
}
