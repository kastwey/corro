namespace CorroServer.Services.Chess;

/// <summary>Finds the engine binary and makes sure it can be executed.</summary>
public static class ChessEngineLocator
{
	private const UnixFileMode Execute = UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute;

	private static string FileName => OperatingSystem.IsWindows() ? "stockfish.exe" : "stockfish";

	/// <summary>
	/// The first existing candidate, or null: the configured path, the engine published beside the
	/// server, in development the one tools/install-stockfish.ps1 leaves at the repository root,
	/// and finally the PATH.
	/// </summary>
	public static string? Find(string? configured, string baseDirectory, bool development, string? pathVariable,
		Func<string, bool> exists)
		=> Candidates(configured, baseDirectory, development, pathVariable).FirstOrDefault(exists);

	/// <summary>The same lookup over the real machine.</summary>
	public static string? Find(ChessEngineOptions options, bool development)
		=> Find(options.Path, AppContext.BaseDirectory, development, Environment.GetEnvironmentVariable("PATH"), File.Exists);

	private static IEnumerable<string> Candidates(string? configured, string baseDirectory, bool development, string? pathVariable)
	{
		if (!string.IsNullOrWhiteSpace(configured))
		{
			yield return configured;
		}

		yield return Path.Combine(baseDirectory, "Engines", "stockfish", FileName);

		if (development)
		{
			for (var directory = new DirectoryInfo(baseDirectory); directory != null; directory = directory.Parent)
			{
				yield return Path.Combine(directory.FullName, ".stockfish", FileName);
			}
		}

		foreach (var folder in (pathVariable ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
		{
			yield return Path.Combine(folder, FileName);
		}
	}

	/// <summary>
	/// A path that can really be executed. A zip deployment may drop the executable bit, and the
	/// application folder may be read-only so it cannot be put back: then the binary is copied to a
	/// private temporary folder, which the caller deletes when it is done.
	/// </summary>
	public static (string Path, string? TemporaryFolder) MakeExecutable(string path)
	{
		if (OperatingSystem.IsWindows() || (File.GetUnixFileMode(path) & Execute) != 0)
		{
			return (path, null);
		}

		try
		{
			File.SetUnixFileMode(path, File.GetUnixFileMode(path) | Execute);
			return (path, null);
		}
		catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
		{
			return CopyExecutable(path);
		}
	}

	internal static (string Path, string? TemporaryFolder) CopyExecutable(string path)
	{
		var folder = Directory.CreateTempSubdirectory("corro-chess-engine-").FullName;
		try
		{
			var copy = Path.Combine(folder, Path.GetFileName(path));
			File.Copy(path, copy);
			if (!OperatingSystem.IsWindows())
			{
				File.SetUnixFileMode(copy, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
			}

			return (copy, folder);
		}
		catch
		{
			// Every start of the engine copies again: a full disk must not fill up with half copies.
			Directory.Delete(folder, recursive: true);
			throw;
		}
	}
}
