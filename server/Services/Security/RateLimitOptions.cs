namespace CorroServer.Services.Security;

/// <summary>
/// The limits on what one caller may ask of the server (configuration section
/// <c>RateLimits</c>). Nothing was limited before: an anonymous connection could sweep every
/// table id in minutes, guess codes at thousands a second, create tables without end and run a
/// cross-partition query per call against a database billed by the request.
///
/// The defaults are far above what a person playing does (a turn is a handful of calls) and far
/// below what a sweep needs. They are per CONNECTION where the call is cheap and per ADDRESS
/// where it costs the server something or guesses at a secret, since a new connection is free.
/// </summary>
public sealed class RateLimitOptions
{
	public const string Section = "RateLimits";

	/// <summary>Off only for the scripted browser suite, which drives hundreds of tables from
	/// one address in a few minutes.</summary>
	public bool Enabled { get; set; } = true;

	/// <summary>Every hub call of one connection.</summary>
	public RateRule Connection { get; set; } = new() { Burst = 120, PerMinute = 1200 };

	/// <summary>Chat lines and direct messages of one connection.</summary>
	public RateRule Messages { get; set; } = new() { Burst = 10, PerMinute = 40 };

	/// <summary>Calls that look a table or a seat up by something the caller typed — an invite
	/// code, a re-entry code, a table id — per address. Each is a guess at a key.</summary>
	public RateRule Lookups { get; set; } = new() { Burst = 30, PerMinute = 30 };

	/// <summary>New tables per address.</summary>
	public RateRule TableCreation { get; set; } = new() { Burst = 15, PerMinute = 6 };

	/// <summary>Open hub connections per address.</summary>
	public int ConnectionsPerAddress { get; set; } = 60;

	/// <summary>REST API requests per address.</summary>
	public RateRule Api { get; set; } = new() { Burst = 120, PerMinute = 240 };

	/// <summary>Package uploads and stagings per address: each parses and stores a whole package.</summary>
	public RateRule PackageUploads { get; set; } = new() { Burst = 12, PerMinute = 6 };
}
