using System.Text.Json;
using CorroServer.Controllers;
using CorroServer.Models;
using CorroServer.Services.Accounts;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace CorroServer.Tests;

/// <summary>How the game is read to a player, kept on their account so it follows them.</summary>
public class AccessibilitySettingsTests
{
	private readonly InMemoryUserRepository _users = new();

	private UserAccountService Service => new(_users, NullLogger<UserAccountService>.Instance);

	private Task<UserDocument> SignInAsync(string issuer, int month = 1) => Service.SignInAsync(
		new ExternalIdentity(issuer, "s-1", "Ana", "ana@example.test"), new DateTime(2026, month, 1));

	private AuthController ControllerFor(string? userId)
	{
		var http = new DefaultHttpContext();
		if (userId is not null)
		{
			http.User = SessionPrincipal.For(userId);
		}

		return new AuthController(
			new AuthProviderCatalog(Array.Empty<AuthProviderDescriptor>()), Service, NullLogger<AuthController>.Instance)
		{
			ControllerContext = new ControllerContext { HttpContext = http },
		};
	}

	private static async Task<JsonElement> MeAsync(AuthController controller)
	{
		var result = Assert.IsType<OkObjectResult>((await controller.GetMe(default)).Result);
		return JsonSerializer.SerializeToElement(result.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web))
			.GetProperty("user").GetProperty("accessibility");
	}

	[Fact]
	public async Task A_choice_comes_back_with_the_session_and_an_account_never_asked_says_so()
	{
		var controller = ControllerFor((await SignInAsync("google")).UserId);
		Assert.Equal(JsonValueKind.Null, (await MeAsync(controller)).ValueKind);

		Assert.IsType<OkObjectResult>((await controller.SetAccessibility(new("Square"), default)).Result);
		Assert.Equal("Square", (await MeAsync(controller)).GetProperty("squareReading").GetString());

		Assert.IsType<OkObjectResult>((await controller.SetAccessibility(new("Content"), default)).Result);
		Assert.Equal("Content", (await MeAsync(controller)).GetProperty("squareReading").GetString());
	}

	[Theory]
	[InlineData(null)]
	[InlineData("")]
	[InlineData("Diagonal")]
	[InlineData("7")]
	public async Task An_unknown_reading_is_refused_and_changes_nothing(string? reading)
	{
		var controller = ControllerFor((await SignInAsync("google")).UserId);
		await controller.SetAccessibility(new("Square"), default);

		Assert.IsType<BadRequestObjectResult>((await controller.SetAccessibility(new(reading), default)).Result);
		Assert.Equal("Square", (await MeAsync(controller)).GetProperty("squareReading").GetString());
	}

	[Fact]
	public async Task Without_an_account_there_is_nothing_to_save_to()
	{
		Assert.IsType<UnauthorizedResult>((await ControllerFor(null).SetAccessibility(new("Square"), default)).Result);
		Assert.IsType<UnauthorizedResult>((await ControllerFor("erased").SetAccessibility(new("Square"), default)).Result);
	}

	[Theory]
	[InlineData(null, SquareReading.Square, SquareReading.Square)]
	[InlineData(SquareReading.Content, SquareReading.Square, SquareReading.Content)]
	public async Task Joining_two_accounts_keeps_the_choice_that_was_made(
		SquareReading? older, SquareReading newer, SquareReading expected)
	{
		var survivor = await SignInAsync("google");
		var absorbed = await SignInAsync("microsoft", month: 6);
		if (older is { } reading)
		{
			await Service.SetAccessibilityAsync(survivor.UserId, new() { SquareReading = reading });
		}

		await Service.SetAccessibilityAsync(absorbed.UserId, new() { SquareReading = newer });

		var merged = await Service.MergeAccountsAsync(
			survivor.UserId, new ExternalIdentity("microsoft", "s-1", "Ana", null),
			(_, _, _) => Task.FromResult(0), DateTime.UtcNow);

		Assert.Equal(survivor.UserId, merged.User!.UserId);
		Assert.Equal(expected, merged.User.Accessibility!.SquareReading);
	}
}
