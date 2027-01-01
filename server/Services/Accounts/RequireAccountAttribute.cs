using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace CorroServer.Services.Accounts;

/// <summary>
/// Marks an action — or a whole controller — as needing a signed-in account, and answers 401
/// before the action runs when there is none. The action reads who is asking with
/// <see cref="AccountOf"/>.
///
/// It replaces the same five lines at the top of eighteen actions. Not the framework's
/// <c>[Authorize]</c>, deliberately: that needs the authorization middleware in the pipeline, and
/// an attribute that silently does nothing when one line elsewhere is missing is the wrong kind of
/// guard for "must be signed in". This one is the whole check, and it is unit tested as such.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class RequireAccountAttribute : ActionFilterAttribute
{
	public override void OnActionExecuting(ActionExecutingContext context)
	{
		if (SessionPrincipal.UserId(context.HttpContext.User) is null)
		{
			context.Result = new UnauthorizedResult();
		}
	}

	/// <summary>
	/// The signed-in account of a request that passed this filter. Throws rather than returning
	/// null: reaching it without an account means the action is missing the attribute, and that
	/// has to fail loudly in a test instead of acting for nobody in production.
	/// </summary>
	public static string AccountOf(ControllerBase controller) =>
		SessionPrincipal.UserId(controller.User)
		?? throw new InvalidOperationException(
			"This action reads the signed-in account but is not marked [RequireAccount].");
}
