namespace CorroServer.Services.Corro;

/// <summary>
/// The ONLY way a name that came from a package (a locale, a card id, a sound file) or from a
/// request (a staging token, a language) becomes a path on disk. Two independent barriers, so a
/// mistake in one is not a file read: every segment must be a plain file name, and the resolved
/// path must still sit under the root it was joined to.
///
/// <c>Path.Combine</c> alone is neither: it DROPS everything before a rooted argument, so
/// <c>Combine(dir, "i18n", "/etc/x" + ".json")</c> is <c>/etc/x.json</c>.
/// </summary>
internal static class PackagePaths
{
	/// <summary>
	/// Whether <paramref name="name"/> is one plain file name: no directory separator of either
	/// platform, no drive or stream marker, no NUL or other control character, and not a relative
	/// step. Checked as text, so the answer is the same on Linux and on a Windows host.
	/// </summary>
	public static bool IsFileName(string? name)
		=> !string.IsNullOrWhiteSpace(name)
			&& name.Length <= 255
			&& name is not ("." or "..")
			&& !name.Any(c => c is '/' or '\\' or ':' || char.IsControl(c));

	/// <summary>
	/// <paramref name="root"/> joined with <paramref name="segments"/>, or null when a segment is
	/// not a plain file name or the result would leave <paramref name="root"/>.
	/// </summary>
	public static string? TryResolveInside(string root, params string[] segments)
	{
		if (segments.Length == 0 || !segments.All(IsFileName))
		{
			return null;
		}

		var fullRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
		var resolved = Path.GetFullPath(Path.Combine([fullRoot, .. segments]));
		return resolved.StartsWith(fullRoot + Path.DirectorySeparatorChar, StringComparison.Ordinal)
			? resolved
			: null;
	}

	/// <summary>Like <see cref="TryResolveInside"/>, but a path that leaves the package rejects it.</summary>
	public static string ResolveInside(string root, params string[] segments)
		=> TryResolveInside(root, segments)
			?? throw new InvalidOperationException(
				$"Package file '{PackageLimits.Clip(string.Join('/', segments))}' is not a file inside the package.");

	/// <summary>
	/// A caller-supplied key (staging token, blob key) reduced to what is safe as one path segment:
	/// ASCII letters, digits, '-' and '_'. Empty when nothing usable is left.
	/// </summary>
	public static string SafeSegment(string key)
		=> string.Concat(key.Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'));
}
