namespace CorroServer.Tests;

/// <summary>
/// A <see cref="FactAttribute"/> that runs only when the Azurite blob emulator is reachable on
/// 127.0.0.1:10000, and SKIPS otherwise, unless <c>CORRO_REQUIRE_EMULATORS=1</c> turns its absence
/// into a failure, as CI does. Start it with <c>tools/start-emulators.ps1</c> (the compose service
/// passes --skipApiVersionCheck, needed because the SDK sends a newer API version than Azurite
/// supports).
/// </summary>
public sealed class AzuriteFactAttribute : FactAttribute
{
	public AzuriteFactAttribute()
	{
		Skip = Emulators.SkipUnless(Emulators.Reachable(Emulators.AzuriteBlobPort),
			"Azurite is not running on 127.0.0.1:10000 — start it (tools/start-emulators.ps1) to run the blob integration tests.");
	}
}
