namespace CorroServer.Services;

/// <summary>Small, transport-independent validation rules for untrusted lobby requests.</summary>
public static class LobbyInput
{
	public const int MaxPlayerNameLength = 20;
	public const int MaxDisplayNameLength = 160;
	public const int MaxIdentifierLength = 128;
	public const int MaxPlayersPerGame = 16;

	/// <summary>The prefix a table's stored document carries in front of the table's id.</summary>
	public const string DocumentIdPrefix = "game-";

	/// <summary>
	/// A table's own id, whichever of its two spellings was given: the stores find a table by its
	/// id and by its document's id ("game-" in front of it) alike. Everything kept PER TABLE
	/// outside a store (the gate its document is written under, the claim to start it, its live
	/// match, its cached document, its connections and groups) is keyed by this one spelling.
	/// Keyed by whatever a caller sent, the same table would be two, and every exclusion between
	/// them would be none.
	/// </summary>
	public static string TableId(string gameId)
		=> gameId.StartsWith(DocumentIdPrefix, StringComparison.Ordinal) ? gameId[DocumentIdPrefix.Length..] : gameId;

	public static bool TryNormalizePlayerName(string? value, out string normalized)
	{
		// One spelling per name (NFC), so two that look the same are the same string.
		normalized = (value ?? string.Empty).Normalize(System.Text.NormalizationForm.FormC).Trim();
		return normalized.Length is > 0 and <= MaxPlayerNameLength
			&& !normalized.Any(IsInvisible);
	}

	/// <summary>Characters that take part in a name without showing in it: control and format
	/// characters (zero-width joiners and spaces, direction overrides),
	/// private-use and unassigned code points, and every separator but the plain space. They are
	/// how "Ana" and "Ana" end up as two different players, and how a name can be made to read
	/// backwards in somebody else's list.</summary>
	private static bool IsInvisible(char c)
		=> char.GetUnicodeCategory(c) switch
		{
			System.Globalization.UnicodeCategory.Control
				or System.Globalization.UnicodeCategory.Format
				or System.Globalization.UnicodeCategory.PrivateUse
				or System.Globalization.UnicodeCategory.OtherNotAssigned
				or System.Globalization.UnicodeCategory.LineSeparator
				or System.Globalization.UnicodeCategory.ParagraphSeparator => true,
			System.Globalization.UnicodeCategory.SpaceSeparator => c != ' ',
			_ => false,
		};

	public static bool IsIdentifier(string? value, bool optional = false)
	{
		if (value is null)
		{
			return optional;
		}

		return value.Length is > 0 and <= MaxIdentifierLength
			&& value.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');
	}

	/// <summary>Normalize bounded human-readable labels, which may contain Unicode, spaces,
	/// and punctuation but never control characters. Board names are display text, not ids.</summary>
	public static bool TryNormalizeDisplayName(string? value, out string normalized)
	{
		normalized = value?.Trim() ?? string.Empty;
		return normalized.Length is > 0 and <= MaxDisplayNameLength
			&& !normalized.Any(char.IsControl);
	}

	/// <summary>Try to resolve one of the application-supported primary locales.</summary>
	public static bool TryNormalizeLanguage(string? value, out string normalized)
	{
		var primary = value?.Trim().Split('-', '_')[0].ToLowerInvariant();
		normalized = primary == "es" ? "es" : "en";
		return primary is "en" or "es";
	}

	/// <summary>Resolve the supported game-content locale, falling back to the public default.</summary>
	public static string NormalizeLanguage(string? value)
		=> TryNormalizeLanguage(value, out var normalized) ? normalized : "en";

	/// <summary>Match an untrusted requested locale to an explicit package-owned language list.
	/// The returned value is the package's canonical spelling, which is also its deck key.</summary>
	public static bool TrySelectLanguage(
		IEnumerable<string> available,
		string? requested,
		out string selected)
	{
		selected = string.Empty;
		if (!TryNormalizeLanguage(requested, out var normalized))
		{
			return false;
		}

		var match = available.FirstOrDefault(candidate =>
			TryNormalizeLanguage(candidate, out var candidateLanguage)
			&& candidateLanguage == normalized);
		if (match is null)
		{
			return false;
		}

		selected = match;
		return true;
	}

	public static bool IsPlayerCount(int value) => value is >= 2 and <= MaxPlayersPerGame;
}
