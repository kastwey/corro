using CorroServer.Extensions;
using CorroServer.Models;
using CorroServer.Services.Accounts;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;

namespace CorroServer.Controllers;

/// <summary>
/// Optional player accounts. Every endpoint here is additive: a player who never signs in keeps
/// creating, joining and playing games exactly as before, so nothing in this controller may become
/// a precondition for gameplay.
/// </summary>
[ApiController]
[Route("api/auth")]
[RequestSizeLimit(AccountApiLimits.MaxBodyBytes)]
public class AuthController : ControllerBase
{
	/// <summary>Carries the provider through the redirect to <see cref="Complete"/>, so the callback
	/// reads which provider it is finishing from the properties WE signed rather than from a query
	/// string the browser could have edited.</summary>
	private const string ProviderItemKey = "corro.provider";

	/// <summary>Whether the provider round-trip that is finishing was a sign-in or a link. Carried in
	/// the signed properties, never in a query string the browser could edit — a link that could be
	/// downgraded to a sign-in would hand the visitor a session on somebody else's account.</summary>
	private const string ModeItemKey = "corro.mode";
	private const string SignInMode = "signin";
	private const string LinkMode = "link";
	private const string ReturnUrlItemKey = "returnUrl";

	/// <summary>The only environment the sign-in stand-in answers in.</summary>
	private const string E2EEnvironment = "E2E";

	private readonly AuthProviderCatalog _catalog;
	private readonly UserAccountService _accounts;
	private readonly AccountSessions _sessions;
	private readonly Services.IGameRepository _games;
	private readonly IHostEnvironment _environment;
	private readonly ILogger<AuthController> _logger;

	/// <summary>The games repository is needed for ONE thing: when two accounts turn out to be one
	/// person, their table seats have to change hands.</summary>
	private readonly Hubs.GameSessionRegistry? _liveTables;

	/// <summary>
	/// Re-point the absorbed account's seats in the store AND in the copies of live tables this
	/// process holds. The store alone was not enough: a live game writes its next snapshot on
	/// top of its cached document, which still named the account that no longer exists, and put
	/// it straight back.
	/// </summary>
	private async Task<int> ReassignSeatsEverywhereAsync(string fromUserId, string toUserId, CancellationToken ct)
	{
		var moved = await _games.ReassignSeatsAsync(fromUserId, toUserId, ct);
		if (_liveTables is not null)
		{
			await _liveTables.ReloadCachedDocumentsSeatingAsync(fromUserId);
		}

		return moved;
	}

	public AuthController(
		AuthProviderCatalog catalog,
		UserAccountService accounts,
		AccountSessions sessions,
		Services.IGameRepository games,
		IHostEnvironment environment,
		ILogger<AuthController> logger,
		// The tables this process is hosting, whose cached documents a merge must refresh.
		// Optional so the controller's own tests keep their slim construction.
		Hubs.GameSessionRegistry? liveTables = null)
	{
		_liveTables = liveTables;
		_catalog = catalog;
		_accounts = accounts;
		_sessions = sessions;
		_games = games;
		_environment = environment;
		_logger = logger;
	}

	/// <summary>The signed-in account of an action marked <see cref="RequireAccountAttribute"/>.</summary>
	private string AccountId => RequireAccountAttribute.AccountOf(this);

	/// <summary>
	/// The sign-in options to offer. An empty list means this deployment configured no provider, and
	/// the client simply shows no account UI at all.
	/// </summary>
	[HttpGet("providers")]
	public ActionResult<object> GetProviders() =>
		Ok(new { Providers = _catalog.Providers.Select(p => p.Key) });

	/// <summary>
	/// Who the caller is. Deliberately answers 200 for anonymous callers too: not being signed in is
	/// an ordinary state here, not an error, and the client asks this on every page load.
	/// </summary>
	[HttpGet("me")]
	public async Task<ActionResult<object>> GetMe(CancellationToken ct)
	{
		var userId = SessionPrincipal.UserId(User);
		if (userId is null)
		{
			return Ok(new { SignedIn = false });
		}

		var user = await _accounts.GetAccountAsync(userId, ct);
		if (user is null)
		{
			// The account was erased while this session cookie was still alive. Drop the session so
			// the client returns to a clean signed-out state instead of looping on a dead id.
			await HttpContext.SignOutAsync(AuthenticationExtensions.SessionScheme);
			return Ok(new { SignedIn = false });
		}

		return Ok(new
		{
			SignedIn = true,
			User = new
			{
				user.UserId,
				user.Email,
				// The username and who may see it connected. Both are this player's own settings, so
				// they come back with their own account and nobody else's.
				user.Handle,
				Visibility = user.EffectiveVisibility.ToString(),
				MessagePolicy = user.EffectiveMessagePolicy.ToString(),
				user.HandleChangedAtUtc,
				user.Accessibility,
				// The hidden boards this account carries. Sent with the session so the very first
				// board request from a fresh device already asks for the right ones.
				user.UnlockCodes,
				// Issuer plus the address that provider reported, so the settings screen can show
				// WHICH account each provider is linked to. Subjects stay server-side: they are the
				// identity itself and the client has no use for them.
				Identities = user.Identities.Select(i => new { i.Issuer, i.Email }),
			},
		});
	}

	/// <summary>
	/// Adds another provider to the account the caller is already signed into.
	///
	/// A POST, and that is the whole defence. The session cookie is SameSite=Lax, so it rides along
	/// on any top-level GET — a link on another site, an image tag, a redirect. Starting a link
	/// from a GET therefore let any page a signed-in player visited send them through a provider
	/// they were already signed into and come back with that login attached to their account, or
	/// with two of their accounts irreversibly joined, without one click inside Corro. A cross-site
	/// POST does not carry the cookie, so this route only answers a form submitted by the app
	/// itself. The redirect that FOLLOWS is a GET to the provider, which is fine: nothing on the
	/// account changes until the provider comes back to <see cref="Complete"/>.
	/// </summary>
	[HttpPost("link/{provider}")]
	[RequireAccount]
	[Consumes("application/x-www-form-urlencoded")]
	public async Task<IActionResult> Link(string provider, [FromForm] string? returnUrl, CancellationToken ct)
	{
		var descriptor = _catalog.Find(provider);
		if (descriptor is null)
		{
			return NotFound(new { Error = "PROVIDER_NOT_AVAILABLE" });
		}

		var safeReturnUrl = LocalReturnUrl(returnUrl);

		if (descriptor.IsTestDouble)
		{
			if (E2EStandInIdentity() is not { } identity)
			{
				return NotFound(new { Error = "PROVIDER_NOT_AVAILABLE" });
			}

			var result = await _accounts.LinkIdentityAsync(AccountId, identity, DateTime.UtcNow, ct);
			return Redirect(LinkResultUrl(safeReturnUrl, provider, result.Outcome));
		}

		return Challenge(ChallengeProperties(provider, LinkMode, safeReturnUrl), provider);
	}

	/// <summary>
	/// Removes a provider from the account. A POST: it changes account state, and the session cookie
	/// is SameSite=Lax precisely so a cross-site request can never carry it on one.
	///
	/// Removing a way in ends every session of the account (see
	/// <see cref="UserAccountService.UnlinkIdentityAsync"/>), so this browser is handed a new one:
	/// the player who just did this on purpose stays signed in, and nobody else does.
	/// </summary>
	[HttpPost("unlink/{provider}")]
	[RequireAccount]
	public async Task<IActionResult> Unlink(string provider, CancellationToken ct)
	{
		var result = await _accounts.UnlinkIdentityAsync(AccountId, provider, DateTime.UtcNow, ct);
		switch (result.Outcome)
		{
			case UnlinkOutcome.Unlinked:
				await StartSessionAsync(result.User!);
				return NoContent();
			case UnlinkOutcome.NotLinked:
				return NotFound(new { Error = "PROVIDER_NOT_LINKED" });
			// Not a client mistake to retry: it is the guard against creating an account with no way
			// back into it. The client explains it rather than offering the action at all.
			case UnlinkOutcome.WouldLockAccountOut:
				return Conflict(new { Error = "LAST_SIGN_IN_METHOD" });
			default:
				return Unauthorized();
		}
	}

	/// <summary>
	/// Starts a sign-in. A GET because it is a top-level browser navigation to the provider, and it
	/// changes nothing on its own — the account is only touched once the provider comes back.
	/// </summary>
	[HttpGet("signin/{provider}")]
	public async Task<IActionResult> SignIn(string provider, [FromQuery] string? returnUrl, CancellationToken ct)
	{
		var descriptor = _catalog.Find(provider);
		if (descriptor is null)
		{
			return NotFound(new { Error = "PROVIDER_NOT_AVAILABLE" });
		}

		var safeReturnUrl = LocalReturnUrl(returnUrl);

		// The E2E stand-in has no provider to visit: it completes the sign-in here and redirects
		// straight back, so the browser suite exercises the real client flow and the real session
		// cookie without an external dependency.
		if (descriptor.IsTestDouble)
		{
			if (E2EStandInIdentity() is not { } identity)
			{
				return NotFound(new { Error = "PROVIDER_NOT_AVAILABLE" });
			}

			await IssueSessionAsync(identity, ct);
			return Redirect(safeReturnUrl);
		}

		return Challenge(ChallengeProperties(provider, SignInMode, safeReturnUrl), provider);
	}

	/// <summary>
	/// Where the provider's handler lands once it has authenticated the player. Exchanges the
	/// short-lived external cookie for this app's own session and sends the browser back where it
	/// started.
	/// </summary>
	[HttpGet("complete")]
	public async Task<IActionResult> Complete(CancellationToken ct)
	{
		var result = await HttpContext.AuthenticateAsync(AuthenticationExtensions.ExternalScheme);
		if (!result.Succeeded)
		{
			_logger.LogWarning("External sign-in completed without a valid external cookie.");
			return Redirect(SignInFailureUrl());
		}

		var items = result.Properties?.Items;
		var provider = Item(items, ProviderItemKey);
		var returnUrl = LocalReturnUrl(Item(items, ReturnUrlItemKey));

		// The provider must be one this deployment actually registered. Reading it from the signed
		// properties already prevents tampering; re-checking it keeps an issuer that was switched
		// off since the challenge from reaching the account store.
		if (provider is null || _catalog.Find(provider) is null)
		{
			_logger.LogWarning("External sign-in named unknown provider {Provider}.", provider);
			return Redirect(SignInFailureUrl());
		}

		var identity = ExternalLogin.FromPrincipal(result.Principal, provider);
		if (identity is null)
		{
			_logger.LogWarning("Provider {Provider} returned no subject claim; cannot bind an account.", provider);
			return Redirect(SignInFailureUrl());
		}

		// Finishing a LINK must not be able to fall through to issuing a session. If the session
		// that started the link is gone, the safe answer is to abandon the link — signing this
		// visitor in instead would attach the provider to whoever is holding the browser now.
		if (Item(items, ModeItemKey) == LinkMode)
		{
			await HttpContext.SignOutAsync(AuthenticationExtensions.ExternalScheme);

			var userId = SessionPrincipal.UserId(User);
			if (userId is null)
			{
				_logger.LogWarning("A link from {Provider} completed with no signed-in session; abandoning it.", provider);
				return Redirect(LinkResultUrl(returnUrl, provider, LinkOutcome.AccountNotFound));
			}

			var link = await _accounts.LinkIdentityAsync(userId, identity, DateTime.UtcNow, ct);

			// That login already opens another account — and the player has just proved they hold
			// BOTH, by being signed into this one and completing that login. Two accounts, one
			// person: join them instead of refusing. The refusal stands for every other case, where
			// nobody has shown they own the account being taken from.
			if (link.Outcome == LinkOutcome.ClaimedByAnotherAccount)
			{
				var merge = await _accounts.MergeAccountsAsync(
					userId,
					identity,
					ReassignSeatsEverywhereAsync,
					DateTime.UtcNow,
					ct);

				if (merge.Outcome == MergeOutcome.Merged)
				{
					// The session may have been issued for the account that just disappeared, and
					// the merge ended every session of the one that survived, so this browser is
					// handed a new one for it.
					await StartSessionAsync(merge.User!);

					// Name both sides, as the second-account notice does: "these two now open the
					// same account" is only reassuring if you can see WHICH two.
					return Redirect(MergedUrl(
						returnUrl,
						merge.SeatsMoved,
						provider,
						merge.User!.Identities
							.Select(i => i.Issuer)
							.Where(i => !string.Equals(i, provider, StringComparison.OrdinalIgnoreCase))
							.ToList()));
				}
			}

			return Redirect(LinkResultUrl(returnUrl, provider, link.Outcome));
		}

		var existingProviders = await IssueSessionAsync(identity, ct);
		return Redirect(existingProviders.Count > 0
			? SecondAccountUrl(returnUrl, provider, existingProviders)
			: returnUrl);
	}

	/// <summary>
	/// Ends the session. A POST so the Lax session cookie cannot ride along on a cross-site
	/// navigation and sign the player out behind their back.
	///
	/// The session is ended on the SERVER first, and only then is the browser told to drop its
	/// cookie. Dropping the cookie alone ended nothing: a copy of it — from a shared computer, a
	/// backup, a stolen profile — went on working, and renewing itself, indefinitely.
	/// </summary>
	[HttpPost("signout")]
	public async Task<IActionResult> SignOutSession(CancellationToken ct)
	{
		await _sessions.EndAsync(User, ct);
		await HttpContext.SignOutAsync(AuthenticationExtensions.SessionScheme);
		return NoContent();
	}

	/// <summary>
	/// Ends EVERY session of the account, on every device, this one included: the remedy for "I
	/// signed in somewhere I should not have" and for a cookie that may have been copied.
	/// </summary>
	[HttpPost("signout/everywhere")]
	[RequireAccount]
	public async Task<IActionResult> SignOutEverywhere(CancellationToken ct)
	{
		await _sessions.EndAllAsync(AccountId, ct);
		await HttpContext.SignOutAsync(AuthenticationExtensions.SessionScheme);
		return NoContent();
	}

	/// <summary>
	/// Erases the account: the profile and every provider mapping pointing at it. Games the player
	/// took part in are NOT rewritten — they belong to the other players too — they simply stop
	/// being attributed to an account.
	/// </summary>
	[HttpDelete("me")]
	[RequireAccount]
	public async Task<IActionResult> DeleteMe(CancellationToken ct)
	{
		await _accounts.DeleteAccountAsync(AccountId, DateTime.UtcNow, ct);
		await HttpContext.SignOutAsync(AuthenticationExtensions.SessionScheme);
		return NoContent();
	}

	public sealed record HandleRequest(string Handle);
	/// <summary>Who may write to this player, by name: Nobody, Friends or Anyone.</summary>
	public sealed record MessagePolicyRequest(string? Policy);

	/// <summary>What to read first on a square, by name: Content or Square.</summary>
	public sealed record AccessibilityRequest(string? SquareReading);

	/// <summary>Codes typed on some device, in whatever shape they were typed.</summary>
	public sealed record UnlockCodesRequest(IReadOnlyList<string>? Codes);

	/// <summary>The chosen audience, by name: Nobody, Friends or Everyone.</summary>
	public sealed record VisibilityRequest(string? Visibility);

	/// <summary>
	/// Whether a handle could be claimed right now. Deliberately says only yes or no: telling a
	/// caller WHO holds a name would turn this into a directory of everybody's handle, which is
	/// exactly what a member-only presence list is designed not to be.
	/// </summary>
	[HttpGet("handle/available")]
	[RequireAccount]
	public async Task<ActionResult<object>> HandleAvailable(
		[FromQuery] string handle, CancellationToken ct)
	{
		var rejection = PlayerHandle.Validate(handle);
		return new
		{
			Available = rejection == PlayerHandle.Rejection.None
				&& await _accounts.IsHandleAvailableAsync(handle, AccountId, DateTime.UtcNow, ct),
			Rejection = rejection.ToString(),
		};
	}

	/// <summary>
	/// Claim a handle or change to another one. POST, never GET: the session cookie is SameSite=Lax,
	/// so a GET that changes account state is reachable from another site.
	/// </summary>
	[HttpPost("handle")]
	[RequireAccount]
	public async Task<ActionResult<object>> SetHandle(
		[FromBody] HandleRequest request, CancellationToken ct)
	{
		var result = await _accounts.SetHandleAsync(AccountId, request.Handle ?? string.Empty, DateTime.UtcNow, ct);
		return result.Outcome switch
		{
			UserAccountService.HandleOutcome.Ok =>
				Ok(new { handle = result.User!.Handle }),
			// Each refusal is a different thing to tell somebody, so each keeps its own code
			// rather than collapsing into "invalid".
			UserAccountService.HandleOutcome.Invalid =>
				BadRequest(new { code = $"HANDLE_{result.Rejection.ToString().ToUpperInvariant()}" }),
			UserAccountService.HandleOutcome.Taken =>
				Conflict(new { code = "HANDLE_TAKEN" }),
			UserAccountService.HandleOutcome.TooSoon =>
				Conflict(new { code = "HANDLE_TOO_SOON", changeableAtUtc = result.ChangeableAtUtc }),
			_ => Unauthorized(),
		};
	}

	/// <summary>
	/// Who may send this player a private message. An unrecognised value is refused rather than
	/// resolved to a default, for the same reason visibility refuses one: there is no safer
	/// mistake to make on somebody's behalf.
	/// </summary>
	[HttpPatch("message-policy")]
	[RequireAccount]
	public Task<ActionResult<object>> SetMessagePolicy(
		[FromBody] MessagePolicyRequest request, CancellationToken ct) =>
		SetChoiceAsync<MessagePolicy>(
			request?.Policy,
			"UNKNOWN_MESSAGE_POLICY",
			_accounts.SetMessagePolicyAsync,
			user => new { policy = user.EffectiveMessagePolicy.ToString() },
			ct);

	/// <summary>
	/// How the game is read to this player. An unrecognised value is refused, like the other
	/// settings here.
	/// </summary>
	[HttpPatch("accessibility")]
	[RequireAccount]
	public Task<ActionResult<object>> SetAccessibility(
		[FromBody] AccessibilityRequest request, CancellationToken ct) =>
		SetChoiceAsync<SquareReading>(
			request?.SquareReading,
			"UNKNOWN_SQUARE_READING",
			(userId, reading, token) => _accounts.SetAccessibilityAsync(
				userId, new AccessibilitySettings { SquareReading = reading }, token),
			user => user.Accessibility,
			ct);

	/// <summary>
	/// Adds unlock codes to the account, so the hidden boards they reveal follow the player to
	/// every device instead of living in one browser's storage.
	///
	/// Additive only. The browser keeps its own copy — unlocking has never needed an account and
	/// still does not — so there is nothing to remove here that would not simply come back on the
	/// next request from that device.
	///
	/// A POST rather than a GET, like everything else that changes account state: the session
	/// cookie is SameSite=Lax, so a GET could be fired by a link from anywhere.
	/// </summary>
	[HttpPost("unlock-codes")]
	[RequireAccount]
	public async Task<ActionResult<object>> AddUnlockCodes(
		[FromBody] UnlockCodesRequest request, CancellationToken ct)
	{
		var codes = await _accounts.AddUnlockCodesAsync(
			AccountId, request?.Codes ?? Array.Empty<string>(), ct);
		return Ok(new { unlockCodes = codes });
	}

	/// <summary>
	/// Who may see this player in the list of who is connected. Only the handle is ever published
	/// there, so nothing here can expose a name imported from a provider.
	///
	/// An unrecognised value is refused rather than resolved to a default: guessing would either
	/// publish somebody who asked to be hidden or hide somebody who asked to be seen, and there is
	/// no way to pick the safer mistake.
	/// </summary>
	[HttpPatch("visibility")]
	[RequireAccount]
	public Task<ActionResult<object>> SetVisibility(
		[FromBody] VisibilityRequest request, CancellationToken ct) =>
		SetChoiceAsync<PresenceVisibility>(
			request?.Visibility,
			"UNKNOWN_VISIBILITY",
			_accounts.SetVisibilityAsync,
			user => new { visibility = user.EffectiveVisibility.ToString() },
			ct);

	/// <summary>
	/// The one shape all three settings share: a choice sent BY NAME, stored on the account, and
	/// echoed back as stored. Only one of the choice's own names is accepted — not a number that
	/// happens to be one of its values, and never a default in place of something unrecognised.
	/// </summary>
	private async Task<ActionResult<object>> SetChoiceAsync<TChoice>(
		string? sent,
		string refusalCode,
		Func<string, TChoice, CancellationToken, Task<UserDocument?>> save,
		Func<UserDocument, object?> answer,
		CancellationToken ct)
		where TChoice : struct, Enum
	{
		var name = Enum.GetNames<TChoice>()
			.FirstOrDefault(known => string.Equals(known, sent?.Trim(), StringComparison.OrdinalIgnoreCase));
		if (name is null)
		{
			return BadRequest(new { code = refusalCode });
		}

		var user = await save(AccountId, Enum.Parse<TChoice>(name), ct);
		return user is null ? Unauthorized() : Ok(answer(user));
	}

	/// <summary>One value the challenge stashed in the authentication properties. Items is a plain
	/// IDictionary, so it has no GetValueOrDefault of its own.</summary>
	private static string? Item(IDictionary<string, string?>? items, string key) =>
		items is not null && items.TryGetValue(key, out var value) ? value : null;

	/// <summary>What a trip to a provider has to bring back, signed: which provider, whether it is
	/// a sign-in or a link, and where the player was.</summary>
	private AuthenticationProperties ChallengeProperties(string provider, string mode, string returnUrl)
	{
		var properties = new AuthenticationProperties { RedirectUri = Url.Action(nameof(Complete)) };
		properties.Items[ProviderItemKey] = provider;
		properties.Items[ModeItemKey] = mode;
		properties.Items[ReturnUrlItemKey] = returnUrl;
		return properties;
	}

	/// <summary>
	/// Resolves the account and issues this app's session, dropping the provider's external cookie
	/// now that it has served its one purpose. Returns the providers that open the account the
	/// player ALREADY had, when this sign-in quietly made them a second one — empty otherwise. The
	/// destination names them, because "the service you used last time" is exactly what somebody in
	/// that situation cannot remember.
	/// </summary>
	private async Task<IReadOnlyList<string>> IssueSessionAsync(ExternalIdentity identity, CancellationToken ct)
	{
		var user = await _accounts.SignInAsync(identity, DateTime.UtcNow, ct);

		await StartSessionAsync(user);
		await HttpContext.SignOutAsync(AuthenticationExtensions.ExternalScheme);
		return await _accounts.ExistingAccountProvidersAsync(user, identity, ct);
	}

	/// <summary>Hands this browser a new session of the account: its current stamp, and an id of
	/// its own so it can later be signed out without signing out the others.</summary>
	private Task StartSessionAsync(UserDocument user) =>
		HttpContext.SignInAsync(
			AuthenticationExtensions.SessionScheme,
			AccountSessions.Issue(user),
			new AuthenticationProperties { IsPersistent = true });

	/// <summary>
	/// A destination that is definitely inside this site. An attacker-supplied absolute URL here
	/// would turn the sign-in route into an open redirect — a phishing lever, since the hop starts on
	/// a page the player already trusts.
	/// </summary>
	private string LocalReturnUrl(string? returnUrl) =>
		!string.IsNullOrWhiteSpace(returnUrl) && Url.IsLocalUrl(returnUrl) ? returnUrl : "/";

	/// <summary>The lobby, flagged so it can explain that signing in did not complete. Failures come
	/// back to the app rather than showing a server error page, because the player can still play
	/// without an account.</summary>
	private static string SignInFailureUrl() => "/?signInError=1";

	/// <summary>Back where they started, saying the two accounts are now one — and how many tables
	/// came across, because "did my games survive?" is the question they will actually have.</summary>
	private static string MergedUrl(
		string returnUrl, int seatsMoved, string provider, IReadOnlyList<string> otherProviders) =>
		WithOutcome(
			returnUrl,
			("merged", "1"),
			("mergedTables", seatsMoved.ToString(System.Globalization.CultureInfo.InvariantCulture)),
			("linkProvider", provider),
			("existingProviders", string.Join(',', otherProviders)));

	/// <summary>
	/// Back where the player started, flagged so the lobby can explain that this login made a NEW
	/// account rather than opening the one they already had — and how to join the two.
	/// </summary>
	private static string SecondAccountUrl(
		string returnUrl, string provider, IReadOnlyList<string> existingProviders) =>
		WithOutcome(
			returnUrl,
			("secondAccount", "1"),
			("newProvider", provider),
			("existingProviders", string.Join(',', existingProviders)));

	/// <summary>Back where the player started, carrying what became of the link.</summary>
	private static string LinkResultUrl(string returnUrl, string provider, LinkOutcome outcome) =>
		WithOutcome(returnUrl, ("linkResult", LinkResultCode(outcome)), ("linkProvider", provider));

	/// <summary>
	/// The return destination with an outcome attached. A provider round-trip is a full page
	/// navigation, so what happened has to survive in the URL — there is no response left to put it
	/// in. Every value is a CODE from a fixed set (an outcome, a provider key, a count), never a
	/// sentence: the client turns codes into words and ignores any it does not know, so a link
	/// somebody crafted can at most show one of the app's own messages.
	/// </summary>
	private static string WithOutcome(string returnUrl, params (string Name, string Value)[] markers) =>
		QueryHelpers.AddQueryString(
			returnUrl,
			markers.Select(marker => new KeyValuePair<string, string?>(marker.Name, marker.Value)));

	/// <summary>The outcome as a stable code the client turns into a translated sentence. Codes
	/// rather than messages: the server does not know the player's language here.</summary>
	private static string LinkResultCode(LinkOutcome outcome) => outcome switch
	{
		LinkOutcome.Linked => "linked",
		LinkOutcome.AlreadyLinked => "already_linked",
		LinkOutcome.ProviderAlreadyUsed => "provider_in_use",
		LinkOutcome.ClaimedByAnotherAccount => "claimed",
		_ => "failed",
	};

	/// <summary>
	/// The identity the E2E stand-in signs in as — and THE guard on it: null anywhere but under
	/// <c>ASPNETCORE_ENVIRONMENT=E2E</c>, whatever the catalog says. The stand-in is only ever
	/// registered there, so this is a second lock on a door that is already shut; it exists because
	/// what is behind the door is "sign in as anybody by naming them".
	///
	/// Deterministic, and the optional subject (a query value on sign-in, a form field on link)
	/// lets one browser run sign in as several distinct accounts.
	/// </summary>
	private ExternalIdentity? E2EStandInIdentity()
	{
		if (!_environment.IsEnvironment(E2EEnvironment))
		{
			_logger.LogError("The E2E sign-in stand-in was reached outside the E2E environment; refused.");
			return null;
		}

		var subject = Request.HasFormContentType
			? Request.Form["subject"].FirstOrDefault()
			: Request.Query["subject"].FirstOrDefault();
		var id = string.IsNullOrWhiteSpace(subject) ? "e2e-player" : subject.Trim();
		return new ExternalIdentity(
			Issuer: AuthProviders.E2E,
			Subject: id,
			Email: $"{id}@e2e.invalid");
	}
}
