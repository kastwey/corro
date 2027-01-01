using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OAuth.Claims;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Which provider may say "this address was verified", and from what.
///
/// It is decided per provider, on purpose. The claim only does one thing — it lets the server tell
/// somebody that an account already exists with their address — and that is an answer a stranger
/// must not be able to obtain by asserting an address they do not hold. So a provider is trusted
/// for it only where the provider itself documents the claim, and nowhere by inference:
///
/// - **Google** reports <c>email_verified</c> in the userinfo document the handler reads. The
///   handler does not map it by default, which is why it is mapped here.
/// - **Apple** puts <c>email_verified</c> in the ID token, and its handler copies every token claim
///   onto the principal, so there is nothing to map.
/// - **Microsoft** is never trusted. The handler reads the Graph profile, whose <c>mail</c> and
///   <c>userPrincipalName</c> are directory attributes a tenant administrator sets to anything,
///   and which carries no verification claim at all. A Microsoft sign-in therefore never triggers
///   the notice; the address it stores is also never counted as somebody else's verified one.
/// </summary>
public static class ExternalClaimMapping
{
	/// <summary>The claim <see cref="ExternalLogin.FromPrincipal"/> reads. OIDC's own name.</summary>
	public const string EmailVerifiedClaim = "email_verified";

	/// <summary>Copies Google's verification flag from the userinfo document onto the principal.</summary>
	public static void MapGoogle(ClaimActionCollection actions) =>
		actions.MapJsonKey(EmailVerifiedClaim, "email_verified", ClaimValueTypes.Boolean);
}
