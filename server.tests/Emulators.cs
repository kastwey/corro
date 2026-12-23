using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Serialization;
using CorroServer.Services;
using CorroServer.Extensions;
using CorroServer.Services.Accounts;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Logging.Abstractions;

namespace CorroServer.Tests;

/// <summary>
/// Shared helpers for the local-emulator integration tests: reachability probes (used by the
/// <see cref="AzuriteFactAttribute"/> / <see cref="CosmosFactAttribute"/> / <see cref="EmulatorsFactAttribute"/>
/// gates so they skip when an emulator is down, or fail where it is required) plus the well-known emulator
/// connection details and a Cosmos client/repository configured by the server's own code.
/// Start the emulators with <c>tools/dev.ps1</c> (or <c>docker compose up -d</c>).
/// </summary>
internal static class Emulators
{
	public const int AzuriteBlobPort = 10000;
	public const int CosmosPort = 8081;

	// Well-known emulator endpoints. Azurite's dev shortcut; Cosmos vnext-preview over HTTP on :8081.
	public const string BlobConnectionString = "UseDevelopmentStorage=true";
	public const string CosmosConnectionString =
		"AccountEndpoint=http://localhost:8081/;AccountKey=C2y6yDjf5/R+ob0N8A7Cgv30VRDJIWEHLM+4QDU5DE2nQ9nDuVTqobD4b8mGGyPMbIZnqyMsEcaGQy67XIw/Jw==";

	private static bool Required => Environment.GetEnvironmentVariable("CORRO_REQUIRE_EMULATORS") == "1";

	/// <summary>
	/// What a gate answers: null to run the test, or the reason to skip it. With
	/// <c>CORRO_REQUIRE_EMULATORS=1</c>, which CI sets, an emulator that is down FAILS instead: a
	/// broken start-up must not look like a green run.
	/// </summary>
	public static string? SkipUnless(bool reachable, string reason)
		=> reachable ? null
			: Required ? throw new InvalidOperationException($"CORRO_REQUIRE_EMULATORS=1 but: {reason}")
			: reason;

	// Asked once per run, not once per test. On a busy machine a probe with a short deadline, repeated
	// while other tests keep the thread pool full, sometimes took a healthy emulator for a dead one.
	private static readonly Lazy<bool> Azurite = new(() => Listening(AzuriteBlobPort));
	private static readonly Lazy<bool> Cosmos = new(CosmosAnswers);

	public static bool AzuriteReachable => Azurite.Value;
	public static bool CosmosReachable => Cosmos.Value;

	private static bool Listening(int port)
	{
		try
		{
			// Synchronous on purpose: it needs no free thread, and a closed local port refuses at once.
			using var client = new TcpClient();
			client.Connect("127.0.0.1", port);
			return true;
		}
		catch (SocketException)
		{
			return false;
		}
	}

	/// <summary>
	/// True only when a real Cosmos endpoint answers on :8081 — not just any TCP listener. A TCP probe
	/// alone is fooled by an unrelated dev server squatting on the port, which would make the gated tests
	/// FAIL (talking Cosmos to a foreign server) instead of skip. Confirm it by actually reading the
	/// account; a non-Cosmos server faults the call, so we skip as intended.
	/// </summary>
	private static bool CosmosAnswers()
	{
		if (!Listening(CosmosPort))
		{
			return false;
		}

		try
		{
			using var client = NewCosmosClient();
			var read = client.ReadAccountAsync();
			return read.Wait(TimeSpan.FromSeconds(Required ? 60 : 5)) && !read.IsFaulted;
		}
		catch
		{
			return false;
		}
	}

	/// <summary>A Cosmos client for the emulator, configured by the server itself.</summary>
	public static CosmosClient NewCosmosClient()
		=> new(CosmosConnectionString, ServiceCollectionExtensions.CosmosOptionsFor(CosmosConnectionString));

	/// <summary>The game repository against the emulator, with the CorroGame/Games schema ensured.</summary>
	public static async Task<CosmosGameRepository> NewCosmosRepositoryAsync()
	{
		var client = NewCosmosClient();
		var db = (await client.CreateDatabaseIfNotExistsAsync("CorroGame")).Database;
		await db.CreateContainerIfNotExistsAsync("Games", "/gameId");
		return new CosmosGameRepository(client, NullLogger<CosmosGameRepository>.Instance);
	}

	/// <summary>
	/// The account repository against the emulator, with every container ensured from the SAME list
	/// the server provisions from — never a copy of it. This helper used to keep its own shorter
	/// list, which is how the handle-claim race ended up with no integration coverage at all: the
	/// container it needed was simply never created here.
	/// </summary>
	public static async Task<CosmosUserRepository> NewCosmosUserRepositoryAsync()
	{
		var client = NewCosmosClient();
		var db = (await client.CreateDatabaseIfNotExistsAsync(CosmosUserRepository.DatabaseName)).Database;
		foreach (var (name, partitionKeyPath) in ServiceCollectionExtensions.CosmosContainers)
		{
			await db.CreateContainerIfNotExistsAsync(name, partitionKeyPath);
		}
		return new CosmosUserRepository(client, NullLogger<CosmosUserRepository>.Instance);
	}
}
