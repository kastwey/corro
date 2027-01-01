using CorroServer.Services.Security;
using Microsoft.AspNetCore.SignalR;

namespace CorroServer.Hubs;

/// <summary>
/// Charges every hub call to its caller's allowance (<see cref="RateLimiter"/>) before the method
/// runs, and caps how many connections one address may hold. A hub filter sees every method, so a
/// new one is limited without anybody remembering to limit it.
/// </summary>
public sealed class HubRateLimitFilter(RateLimiter limiter, ILogger<HubRateLimitFilter> logger) : IHubFilter
{
	public const string RefusalCode = "RATE_LIMITED";

	/// <summary>The calls charged to something narrower than the connection's general budget.
	/// A method that is not named here is still limited, by that general budget.</summary>
	internal static RateClass ClassOf(string hubMethod) => hubMethod switch
	{
		nameof(GameHub.SendChatMessage) or nameof(GameHub.SendDirectMessage) => RateClass.Messages,
		nameof(GameHub.GetGameByInviteCode)
			or nameof(GameHub.ResolveJoinCode)
			or nameof(GameHub.ClaimSeatByRejoinCode)
			or nameof(GameHub.GetGamesInfo)
			or nameof(GameHub.JoinGameLobby)
			or nameof(GameHub.RequestToJoinTable) => RateClass.Lookups,
		nameof(GameHub.CreateGameLobby) => RateClass.TableCreation,
		_ => RateClass.General,
	};

	public async ValueTask<object?> InvokeMethodAsync(
		HubInvocationContext invocationContext,
		Func<HubInvocationContext, ValueTask<object?>> next)
	{
		var connectionId = invocationContext.Context.ConnectionId;
		var rateClass = ClassOf(invocationContext.HubMethodName);
		var allowed = limiter.TryTake(RateClass.General, connectionId) && rateClass switch
		{
			RateClass.General => true,
			RateClass.Messages => limiter.TryTake(rateClass, connectionId),
			_ => limiter.TryTake(rateClass, AddressOf(invocationContext.Context)),
		};
		if (allowed)
		{
			return await next(invocationContext);
		}

		logger.LogWarning("Rate limit reached for {Method} ({Class})", invocationContext.HubMethodName, rateClass);
		// A method that answers is awaited by its caller, which reads the refusal from the failed
		// call. One that does not is told the way every other refusal reaches it.
		if (invocationContext.HubMethod.ReturnType.IsGenericType)
		{
			throw new HubException(RefusalCode);
		}

		await invocationContext.Hub.Clients.Caller.SendAsync("Error", RefusalCode);
		return null;
	}

	public async Task OnConnectedAsync(HubLifetimeContext context, Func<HubLifetimeContext, Task> next)
	{
		if (!limiter.TryOpenConnection(AddressOf(context.Context)))
		{
			logger.LogWarning("Connection refused: too many from one address");
			context.Context.Items[RefusedKey] = true;
			context.Context.Abort();
			return;
		}

		await next(context);
	}

	public async Task OnDisconnectedAsync(
		HubLifetimeContext context,
		Exception? exception,
		Func<HubLifetimeContext, Exception?, Task> next)
	{
		// A connection that was turned away was never counted and never reached the hub.
		if (context.Context.Items.ContainsKey(RefusedKey))
		{
			return;
		}

		limiter.CloseConnection(AddressOf(context.Context));
		limiter.Forget(context.Context.ConnectionId);
		await next(context, exception);
	}

	private const string RefusedKey = "rate-limit-refused";

	internal static string AddressOf(HubCallerContext context)
		=> ClientAddress.Of(context.GetHttpContext());
}
