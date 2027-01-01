using System.Security.Claims;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Converts between an account and the signed-in principal, independently of how that principal is
/// carried. Today the carrier is a cookie; a native app will later carry a bearer token. Both need
/// exactly this mapping, so it lives on its own rather than inside the cookie wiring.
///
/// The principal holds the account id and two values that only exist to END a session: the
/// account's session stamp and this session's own random id (see <see cref="AccountSessions"/>).
/// Everything a caller might want to KNOW — username, address, linked providers — is read from
/// the account document at request time, so a renamed account is correct immediately instead of
/// after the session expires, and the credential stays small enough to be uninteresting if it
/// ever leaks.
/// </summary>
public static class SessionPrincipal
{
	/// <summary>Identity type recorded on the principal, so a session issued by this app is
	/// distinguishable from one minted by a provider handler.</summary>
	public const string AuthenticationType = "Corro";

	/// <summary>The account's session stamp at the moment this session was issued.</summary>
	public const string StampClaim = "corro.stamp";

	/// <summary>This one session's id, so it can be ended without ending the others.</summary>
	public const string SessionIdClaim = "corro.sid";

	/// <param name="stamp">Null for an account whose sessions were never ended.</param>
	/// <param name="sessionId">Null only where no session is being issued (a test principal).</param>
	public static ClaimsPrincipal For(string userId, string? stamp = null, string? sessionId = null)
	{
		var claims = new List<Claim> { new(ClaimTypes.NameIdentifier, userId) };
		if (!string.IsNullOrEmpty(stamp))
		{
			claims.Add(new Claim(StampClaim, stamp));
		}

		if (!string.IsNullOrEmpty(sessionId))
		{
			claims.Add(new Claim(SessionIdClaim, sessionId));
		}

		return new ClaimsPrincipal(new ClaimsIdentity(claims, AuthenticationType));
	}

	/// <summary>The signed-in account id, or null when the principal is anonymous. Anonymous is a
	/// normal, fully supported state — most players never sign in.</summary>
	public static string? UserId(ClaimsPrincipal? principal)
	{
		var value = principal?.FindFirstValue(ClaimTypes.NameIdentifier);
		return string.IsNullOrWhiteSpace(value) ? null : value;
	}

	/// <summary>The stamp the session was issued under; empty for one issued before stamps, which
	/// is also what an account that never ended its sessions holds.</summary>
	public static string Stamp(ClaimsPrincipal? principal) =>
		principal?.FindFirstValue(StampClaim) ?? string.Empty;

	/// <summary>This session's own id; empty for one issued before sessions had ids.</summary>
	public static string SessionId(ClaimsPrincipal? principal) =>
		principal?.FindFirstValue(SessionIdClaim) ?? string.Empty;
}

/// <summary>
/// Reads the identity a provider asserted out of the principal its handler produced.
/// </summary>
public static class ExternalLogin
{
	/// <summary>
	/// The (issuer, subject) identity plus profile decoration, or null when the provider returned no
	/// subject. A missing subject is not recoverable — without it there is nothing stable to bind an
	/// account to — so callers must treat null as a failed sign-in rather than inventing an id.
	/// </summary>
	public static ExternalIdentity? FromPrincipal(ClaimsPrincipal? principal, string issuer)
	{
		if (principal is null)
		{
			return null;
		}

		var subject = principal.FindFirstValue(ClaimTypes.NameIdentifier);
		if (string.IsNullOrWhiteSpace(subject))
		{
			return null;
		}

		return new ExternalIdentity(
			Issuer: issuer,
			Subject: subject,
			Email: principal.FindFirstValue(ClaimTypes.Email),
			// OIDC's own flag for "we checked this address". Absent means no: an address nobody
			// vouched for is not one to act on. Which providers can ever say yes is decided where
			// their claims are mapped (ExternalClaimMapping), not here.
			EmailVerified: string.Equals(
				principal.FindFirstValue(ExternalClaimMapping.EmailVerifiedClaim),
				"true",
				StringComparison.OrdinalIgnoreCase));
	}
}
