namespace CorroServer.Services.Accounts;

/// <summary>Bounds on what the account, friends and presence endpoints will read.</summary>
public static class AccountApiLimits
{
	/// <summary>
	/// The largest request body any of them accepts. Every body they take is one short value — a
	/// username, a choice, a handful of unlock codes — so the server default of tens of megabytes
	/// was an invitation to make it parse something enormous for nothing.
	/// </summary>
	public const int MaxBodyBytes = 16 * 1024;
}
