namespace CorroServer.Tests;

/// <summary>
/// A <see cref="FactAttribute"/> that runs only when the Azure Cosmos DB emulator is reachable on
/// 127.0.0.1:8081, and SKIPS otherwise, unless <c>CORRO_REQUIRE_EMULATORS=1</c> turns its absence
/// into a failure, as CI does. Start it with <c>tools/start-emulators.ps1</c> (the vnext-preview
/// emulator serves the NoSQL API over HTTP on :8081).
/// </summary>
public sealed class CosmosFactAttribute : FactAttribute
{
	public CosmosFactAttribute()
	{
		Skip = Emulators.SkipUnless(Emulators.CosmosReachable(),
			"Cosmos emulator is not running on 127.0.0.1:8081 — start it (tools/start-emulators.ps1) to run these tests.");
	}
}

/// <summary>
/// A <see cref="FactAttribute"/> for tests that need BOTH emulators (Azurite + Cosmos) — e.g. the full
/// create→persist→restore flow. Skips, or fails where they are required, unless both are reachable.
/// </summary>
public sealed class EmulatorsFactAttribute : FactAttribute
{
	public EmulatorsFactAttribute()
	{
		Skip = Emulators.SkipUnless(Emulators.Reachable(Emulators.AzuriteBlobPort) && Emulators.CosmosReachable(),
			"Both the Azurite (:10000) and Cosmos (:8081) emulators must be running — start them with tools/start-emulators.ps1.");
	}
}
