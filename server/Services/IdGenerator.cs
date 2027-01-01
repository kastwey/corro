using System.Security.Cryptography;

namespace CorroServer.Services;

/// <summary>
/// Centralized ID generation for games, invite codes, and secure player IDs.
/// </summary>
public static class IdGenerator
{
	private const string AlphanumericUppercase = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
	private const string AlphanumericMixed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
	/// <summary>No I/O/0/1: re-entry codes are dictated aloud and copied by ear (screen
	/// reader), so every character must be unmistakable. Exactly 32 symbols, which also
	/// makes the byte-mod mapping bias-free.</summary>
	private const string UnambiguousUppercase = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

	/// <summary>How long a table's id is. Twelve characters of 36 is about 4.7e18 ids: a table
	/// can be joined by its id alone, so the id must not be something a caller can sweep. It was
	/// six (2.2e9), and one connection walked the whole space in minutes.</summary>
	public const int GameIdLength = 12;

	/// <summary>How long an invite code is: short, because people read it out and type it. It is
	/// guessable in principle, which is why looking one up is rate-limited per address.</summary>
	public const int InviteCodeLength = 6;

	/// <summary>A table's id (uppercase alphanumeric), e.g. "A3X9K2P07QHD".</summary>
	public static string GameId()
	{
		return GenerateRandomString(AlphanumericUppercase, GameIdLength);
	}

	/// <summary>A table's invite code (uppercase alphanumeric), e.g. "A3X9K2".</summary>
	public static string InviteCode()
	{
		return GenerateRandomString(AlphanumericUppercase, InviteCodeLength);
	}

	/// <summary>
	/// Generates a 32-character secure ID for player authentication.
	/// Uses mixed case for increased entropy.
	/// </summary>
	public static string SecureId()
	{
		return GenerateRandomString(AlphanumericMixed, 32);
	}

	/// <summary>
	/// Generates a new player ID using GUID.
	/// </summary>
	public static string PlayerId()
	{
		return Guid.NewGuid().ToString();
	}

	/// <summary>
	/// A new account ID. Opaque and independent of any provider subject or email address, so an
	/// account survives the player changing either one.
	/// </summary>
	public static string UserId()
	{
		return Guid.NewGuid().ToString();
	}

	/// <summary>
	/// A player's personal RE-ENTRY code: 8 characters, unambiguous alphabet. It is a
	/// credential (whoever types it can reclaim the seat while it is disconnected), so it
	/// must be unguessable (32^8 ≈ 10^12) yet short enough to note down or dictate.
	/// </summary>
	public static string RejoinCode()
	{
		return GenerateRandomString(UnambiguousUppercase, 8);
	}

	private static string GenerateRandomString(string chars, int length)
	{
		// Cryptographic RNG: these strings are credentials (secret ids, re-entry codes),
		// not just identifiers. The byte-mod mapping is bias-free for 32-symbol alphabets
		// and negligibly biased for the 36/62 ones.
		var bytes = new byte[length];
		RandomNumberGenerator.Fill(bytes);
		return new string(bytes.Select(b => chars[b % chars.Length]).ToArray());
	}
}
