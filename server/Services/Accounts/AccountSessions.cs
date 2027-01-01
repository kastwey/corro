using System.Collections.Concurrent;
using System.Security.Claims;
using System.Security.Cryptography;
using CorroServer.Models;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Whether a session is still one the account honours — the part a self-contained cookie cannot
/// answer about itself.
///
/// The cookie is signed and carries everything needed to trust it, which is exactly why signing out
/// used to be a request to the browser and nothing more: a COPY of the cookie kept working, and
/// kept renewing itself, for as long as somebody used it. Two small values fix that without a
/// session table:
///
/// - the account's **session stamp**, carried by every session. Replacing it ends all of them at
///   once: "sign out everywhere", removing a sign-in method and joining two accounts do. Erasing
///   the account ends them because there is no account left to compare against.
/// - the session's **own id**. Signing out in one browser records that id on the account, so that
///   one cookie is refused from then on while the phone stays signed in. The record is only needed
///   while a copy of that cookie could still be alive — the session lifetime — and is pruned after.
///
/// The check runs on every authenticated request, so the account's answer is cached for a short
/// while rather than read each time. Ending a session drops the cached answer in this process
/// immediately; another server instance notices within <see cref="CacheLifetime"/>.
///
/// A SignalR connection authenticates once, at its handshake, and then lives for hours.
/// <see cref="ActiveUserId"/> is the check for that case: it needs no storage, so the hub can ask
/// it on every call.
/// </summary>
public sealed class AccountSessions
{
	/// <summary>How long one account's answer is reused. The upper bound on how long an ended
	/// session can still be honoured by ANOTHER server instance; this one forgets at once.</summary>
	public static readonly TimeSpan CacheLifetime = TimeSpan.FromSeconds(60);

	/// <summary>Sessions ended one at a time that an account remembers. Past it, the stamp is
	/// replaced instead: everything is signed out, which is the safe way to lose track.</summary>
	public const int MaxEndedSessions = 20;

	/// <summary>Entries kept, cached or ended, before the expired ones are swept out.</summary>
	private const int SweepThreshold = 5_000;

	public enum Verdict
	{
		/// <summary>The account still honours this session.</summary>
		Valid,

		/// <summary>It was ended, or the account is gone. The cookie should be dropped.</summary>
		Ended,

		/// <summary>The store could not be asked. Not signed in for THIS request, and the cookie is
		/// kept: an outage must not sign everybody out.</summary>
		Unknown,
	}

	private sealed record Known(string Stamp, IReadOnlySet<string> EndedIds, bool Exists, DateTime ReadAtUtc);

	private readonly IUserRepository _users;
	private readonly TimeSpan _sessionLifetime;
	private readonly TimeProvider _clock;
	private readonly ConcurrentDictionary<string, Known> _known = new(StringComparer.Ordinal);

	/// <summary>What was ended through THIS process, kept for as long as the process lives — which
	/// is as long as any SignalR connection it is holding can. Never consulted for a "yes".</summary>
	private readonly ConcurrentDictionary<string, DateTime> _endedHere = new(StringComparer.Ordinal);

	/// <param name="sessionLifetime">How long a session cookie lives without being used.</param>
	public AccountSessions(IUserRepository users, TimeSpan sessionLifetime, TimeProvider? clock = null)
	{
		_users = users;
		_sessionLifetime = sessionLifetime;
		_clock = clock ?? TimeProvider.System;
	}

	private DateTime UtcNow => _clock.GetUtcNow().UtcDateTime;

	/// <summary>A value nobody can guess or repeat. Used for stamps and for session ids alike.</summary>
	public static string NewToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(16));

	/// <summary>The principal for a NEW session of this account: its current stamp, and an id of
	/// its own.</summary>
	public static ClaimsPrincipal Issue(UserDocument user) =>
		SessionPrincipal.For(user.UserId, user.SessionStamp, NewToken());

	/// <summary>Whether the account still honours the session this principal came from.</summary>
	public async Task<Verdict> ValidateAsync(ClaimsPrincipal? principal, CancellationToken ct = default)
	{
		var userId = SessionPrincipal.UserId(principal);
		if (userId is null || ActiveUserId(principal) is null)
		{
			return Verdict.Ended;
		}

		Known? known;
		try
		{
			known = await KnownAsync(userId, ct);
		}
		catch (Exception ex) when (ex is not OperationCanceledException)
		{
			return Verdict.Unknown;
		}

		var sessionId = SessionPrincipal.SessionId(principal);
		return known.Exists
			&& known.Stamp == SessionPrincipal.Stamp(principal)
			&& (sessionId.Length == 0 || !known.EndedIds.Contains(sessionId))
			? Verdict.Valid
			: Verdict.Ended;
	}

	/// <summary>
	/// The account behind a principal that was authenticated EARLIER — a SignalR connection — unless
	/// its session has been ended through this server since. Synchronous and storage-free, so it
	/// can be asked on every hub call.
	/// </summary>
	public string? ActiveUserId(ClaimsPrincipal? principal)
	{
		var userId = SessionPrincipal.UserId(principal);
		if (userId is null)
		{
			return null;
		}

		var sessionId = SessionPrincipal.SessionId(principal);
		return _endedHere.ContainsKey(AccountKey(userId))
			|| _endedHere.ContainsKey(StampKey(userId, SessionPrincipal.Stamp(principal)))
			|| (sessionId.Length > 0 && _endedHere.ContainsKey(SessionKey(userId, sessionId)))
			? null
			: userId;
	}

	/// <summary>
	/// Ends the ONE session this principal came from: plain sign-out. Other devices stay signed in.
	/// A session from before sessions had ids cannot be singled out, and a list that is full cannot
	/// take another entry, so both fall back to ending every session — never to ending none.
	/// </summary>
	public async Task EndAsync(ClaimsPrincipal? principal, CancellationToken ct = default)
	{
		var userId = SessionPrincipal.UserId(principal);
		if (userId is null)
		{
			return;
		}

		var sessionId = SessionPrincipal.SessionId(principal);
		var stamp = SessionPrincipal.Stamp(principal);
		var now = UtcNow;
		var endedAll = false;

		await _users.MutateUserAsync(userId, user =>
		{
			endedAll = false;
			if ((user.SessionStamp ?? string.Empty) != stamp)
			{
				return null; // already ended with all the others
			}

			var remembered = user.EndedSessions
				.Where(ended => now - ended.EndedAtUtc < _sessionLifetime && ended.Id != sessionId)
				.ToList();
			if (sessionId.Length == 0 || remembered.Count >= MaxEndedSessions)
			{
				endedAll = true;
				return WithNewStamp(user);
			}

			remembered.Add(new EndedSession { Id = sessionId, EndedAtUtc = now });
			return user with { EndedSessions = remembered };
		}, ct);

		if (endedAll)
		{
			StampReplaced(userId, stamp);
		}
		else
		{
			EndedHere(userId, SessionKey(userId, sessionId));
		}
	}

	/// <summary>Ends every session of the account: "sign out everywhere".</summary>
	/// <returns>The account afterwards, so the caller can issue a fresh session if it wants the
	/// current browser to stay in; null when there is no such account.</returns>
	public async Task<UserDocument?> EndAllAsync(string userId, CancellationToken ct = default)
	{
		string? replaced = null;
		var user = await _users.MutateUserAsync(userId, current =>
		{
			replaced = current.SessionStamp ?? string.Empty;
			return WithNewStamp(current);
		}, ct);

		if (replaced is not null)
		{
			StampReplaced(userId, replaced);
		}

		return user;
	}

	/// <summary>The account with every session it has issued so far no longer honoured. For a
	/// change that is already writing the account and must end its sessions in the same write.</summary>
	public static UserDocument WithNewStamp(UserDocument user) =>
		user with { SessionStamp = NewToken(), EndedSessions = new List<EndedSession>() };

	/// <summary>Told that an account's stamp was replaced, by whoever wrote it. Drops the cached
	/// answer and closes the connections still holding the old stamp.</summary>
	public void StampReplaced(string userId, string? previousStamp)
	{
		EndedHere(userId, StampKey(userId, previousStamp ?? string.Empty));
	}

	/// <summary>Told that an account no longer exists: nothing of it is honoured any more.</summary>
	public void AccountErased(string userId)
	{
		EndedHere(userId, AccountKey(userId));
	}

	/// <summary>Records an ending and forgets the cached answer for that account. Entries older
	/// than a session can live are swept once there are many: no cookie or connection that old is
	/// left for them to refuse.</summary>
	private void EndedHere(string userId, string key)
	{
		var now = UtcNow;
		if (_endedHere.Count >= SweepThreshold)
		{
			foreach (var (old, endedAt) in _endedHere)
			{
				if (now - endedAt >= _sessionLifetime)
				{
					_endedHere.TryRemove(old, out _);
				}
			}
		}

		_endedHere[key] = now;
		_known.TryRemove(userId, out _);
	}

	private async Task<Known> KnownAsync(string userId, CancellationToken ct)
	{
		var now = UtcNow;
		if (_known.TryGetValue(userId, out var cached) && now - cached.ReadAtUtc < CacheLifetime)
		{
			return cached;
		}

		var user = await _users.GetUserAsync(userId, ct);
		var known = user is null
			? new Known(string.Empty, new HashSet<string>(), Exists: false, now)
			: new Known(
				user.SessionStamp ?? string.Empty,
				user.EndedSessions.Select(ended => ended.Id).ToHashSet(StringComparer.Ordinal),
				Exists: true,
				now);

		if (_known.Count >= SweepThreshold)
		{
			foreach (var (key, value) in _known)
			{
				if (now - value.ReadAtUtc >= CacheLifetime)
				{
					_known.TryRemove(key, out _);
				}
			}
		}

		_known[userId] = known;
		return known;
	}

	// The separator cannot occur in an account id, a stamp or a session id, so no two keys collide.
	private static string AccountKey(string userId) => $"a\n{userId}";
	private static string StampKey(string userId, string stamp) => $"s\n{userId}\n{stamp}";
	private static string SessionKey(string userId, string sessionId) => $"i\n{userId}\n{sessionId}";
}
