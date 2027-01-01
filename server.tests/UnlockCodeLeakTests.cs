using System.Diagnostics;
using System.Text.Json;

namespace CorroServer.Tests;

/// <summary>
/// A hidden package's unlock code is the only thing between the public and a board that may not
/// be distributed. The one the hidden packages used was written, literally, in the public
/// format documentation and in two public test files — as an example. Examples use a made-up
/// code; this checks every code of every package on disk against every tracked file.
///
/// It can only look at the packages that are present: without the private clone it passes
/// without having compared anything, which the test says rather than hides.
/// </summary>
public class UnlockCodeLeakTests
{
	[Fact]
	public void No_tracked_file_contains_the_unlock_code_of_a_package_on_disk()
	{
		var root = Path.GetDirectoryName(Path.GetDirectoryName(CorroTestPaths.PackagesRoot()))!;
		var codes = Directory.EnumerateFiles(CorroTestPaths.PackagesRoot(), "manifest.json", SearchOption.AllDirectories)
			.Select(path => JsonDocument.Parse(File.ReadAllText(path)).RootElement)
			.Select(manifest => manifest.TryGetProperty("unlockCode", out var code) ? code.GetString() : null)
			.Where(code => !string.IsNullOrWhiteSpace(code))
			.Select(code => code!)
			.Distinct(StringComparer.OrdinalIgnoreCase)
			.ToList();

		foreach (var code in codes)
		{
			// Hidden packages are git-ignored links, so a tracked file is by definition public.
			var hits = TrackedFilesContaining(root, code);
			Assert.True(hits.Count == 0,
				$"The unlock code of a hidden package is written in tracked file(s): {string.Join(", ", hits)}. "
				+ "Use a made-up code in documentation and tests.");
		}
	}

	private static List<string> TrackedFilesContaining(string root, string text)
	{
		using var git = Process.Start(new ProcessStartInfo("git")
		{
			WorkingDirectory = root,
			RedirectStandardOutput = true,
			RedirectStandardError = true,
			ArgumentList = { "grep", "--files-with-matches", "--ignore-case", "--fixed-strings", "-e", text },
		})!;
		var output = git.StandardOutput.ReadToEnd();
		git.WaitForExit();
		// 0: found; 1: not found; anything else means git could not look, which must not pass as clean.
		Assert.True(git.ExitCode is 0 or 1, $"git grep failed: {git.StandardError.ReadToEnd()}");
		return output.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
	}
}
