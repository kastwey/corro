using CorroServer.Models;
using CorroServer.Services.Accounts;
using Microsoft.Extensions.Logging;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// What the account service writes to the log: account ids and provider names, and nothing that
/// erasing the account is supposed to remove. Logs outlive accounts.
/// </summary>
public class AccountLoggingTests
{
	private static readonly DateTime Now = new(2026, 9, 6, 12, 0, 0, DateTimeKind.Utc);

	private sealed class CapturingLogger : ILogger<UserAccountService>
	{
		public List<string> Lines { get; } = new();

		public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
		public bool IsEnabled(LogLevel logLevel) => true;

		public void Log<TState>(
			LogLevel logLevel, EventId eventId, TState state, Exception? exception,
			Func<TState, Exception?, string> formatter) =>
			Lines.Add(formatter(state, exception));
	}

	[Fact]
	public async Task No_subject_address_or_username_reaches_the_log()
	{
		const string subject = "subject-9f2c";
		const string otherSubject = "subject-77aa";
		const string email = "ana.privada@example.test";
		var users = new InMemoryUserRepository();
		var logger = new CapturingLogger();
		var accounts = AccountTestSupport.Service(users, logger: logger);

		// Every path that logs: create, link, rename, unlink, heal a missing account, merge, erase.
		var account = await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Google, subject, email), Now);
		await accounts.LinkIdentityAsync(account.UserId, new ExternalIdentity(AuthProviders.Microsoft, otherSubject, email), Now);
		await accounts.SetHandleAsync(account.UserId, "NombreSecreto", Now);
		await accounts.UnlinkIdentityAsync(account.UserId, AuthProviders.Microsoft, Now);
		await users.DeleteUserAsync(account.UserId);
		await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Google, subject, email), Now);
		var second = await accounts.SignInAsync(new ExternalIdentity(AuthProviders.Microsoft, otherSubject, email), Now.AddDays(1));
		await accounts.SetHandleAsync(second.UserId, "OtroSecreto", Now.AddDays(1));
		await accounts.MergeAccountsAsync(
			second.UserId, new ExternalIdentity(AuthProviders.Google, subject, email), (_, _, _) => Task.FromResult(0), Now.AddDays(2));
		await accounts.DeleteAccountAsync(account.UserId, Now.AddDays(3));

		Assert.True(logger.Lines.Count >= 7, "The scenario is meant to exercise every log line.");
		foreach (var line in logger.Lines)
		{
			Assert.DoesNotContain(subject, line);
			Assert.DoesNotContain(otherSubject, line);
			Assert.DoesNotContain("example.test", line);
			Assert.DoesNotContain("secreto", line, StringComparison.OrdinalIgnoreCase);
		}
	}
}
