using CorroServer.Services.Corro;
using CorroServer.Services.Sounds;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// <see cref="PackagePaths"/> is the one place a name from a package or a request becomes a path.
/// </summary>
public class PackagePathsTests
{
	private static readonly string Root = Path.Combine(Path.GetTempPath(), "corro_paths_root");

	[Theory]
	[InlineData("en.json")]
	[InlineData("help.pt-BR.md")]
	[InlineData("dice roll.ogg")]
	public void A_plain_file_name_resolves_inside_the_root(string name)
		=> Assert.Equal(Path.Combine(Root, "i18n", name), PackagePaths.ResolveInside(Root, "i18n", name));

	[Theory]
	[InlineData("/etc/passwd")]
	[InlineData("../manifest.json")]
	[InlineData("..\\manifest.json")]
	[InlineData("a/b.json")]
	[InlineData("a\\b.json")]
	[InlineData("C:\\Windows\\win.ini")]
	[InlineData("C:win.ini")]
	[InlineData("file.json:stream")]
	[InlineData("..")]
	[InlineData(".")]
	[InlineData("")]
	[InlineData(" ")]
	[InlineData("en\0.json")]
	[InlineData("en\n.json")]
	public void Anything_else_is_refused(string name)
	{
		Assert.False(PackagePaths.IsFileName(name));
		Assert.Null(PackagePaths.TryResolveInside(Root, "i18n", name));
		Assert.Null(PackagePaths.TryResolveInside(Root, name));
		Assert.Contains("not a file inside the package",
			Assert.Throws<InvalidOperationException>(() => PackagePaths.ResolveInside(Root, name)).Message);
	}

	[Fact]
	public void An_overlong_name_and_an_empty_segment_list_are_refused()
	{
		Assert.Null(PackagePaths.TryResolveInside(Root, new string('a', 256)));
		Assert.Null(PackagePaths.TryResolveInside(Root));
		Assert.NotNull(PackagePaths.TryResolveInside(Root, new string('a', 255)));
	}

	[Theory]
	[InlineData("3f2a9c", "3f2a9c")]
	[InlineData("game-1_x", "game-1_x")]
	[InlineData("../../etc", "etc")]
	[InlineData("a/b\\c:d", "abcd")]
	[InlineData("ñandú", "and")]
	[InlineData("..", "")]
	public void SafeSegment_keeps_only_ascii_letters_digits_dash_and_underscore(string key, string expected)
		=> Assert.Equal(expected, PackagePaths.SafeSegment(key));

	// ── The sound pack: its file names come from an uploaded pack.json ─────────

	private static string PackWith(params string[] declared)
	{
		var dir = Path.Combine(Path.GetTempPath(), "corro_soundpack_" + Guid.NewGuid().ToString("N"), "pack");
		Directory.CreateDirectory(dir);
		var files = string.Join(",", declared.Select(name => System.Text.Json.JsonSerializer.Serialize(name)));
		File.WriteAllText(Path.Combine(dir, "pack.json"), $"{{\"packId\":\"p\",\"events\":{{\"dice.roll\":[{files}]}}}}");
		return dir;
	}

	[Fact]
	public void A_sound_pack_serves_a_declared_file_that_sits_in_its_own_folder()
	{
		var dir = PackWith("roll.ogg");
		try
		{
			File.WriteAllText(Path.Combine(dir, "roll.ogg"), "ogg");

			Assert.True(new DefaultSoundPackProvider(dir).TryGetSoundFile("p", "roll.ogg", out var path, out var contentType));
			Assert.Equal(Path.Combine(dir, "roll.ogg"), path);
			Assert.Equal("audio/ogg", contentType);
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(Path.GetDirectoryName(dir)!);
		}
	}

	[Theory]
	[InlineData("../outside.ogg")]
	[InlineData("..\\outside.ogg")]
	[InlineData("{abs}")]
	[InlineData("sub/inside.ogg")]
	public void A_sound_pack_never_serves_a_declared_name_that_leaves_its_folder(string declared)
	{
		// "Only declared files are served" proves nothing when the declaration itself is uploaded:
		// pack.json can declare "../outside.ogg", and a request for exactly that name matched it.
		var parent = Path.Combine(Path.GetTempPath(), "corro_soundpack_" + Guid.NewGuid().ToString("N"));
		var outside = Path.Combine(parent, "outside.ogg");
		var name = declared.Replace("{abs}", outside);
		var dir = Path.Combine(parent, "pack");
		Directory.CreateDirectory(Path.Combine(dir, "sub"));
		try
		{
			File.WriteAllText(outside, "ogg");
			File.WriteAllText(Path.Combine(dir, "sub", "inside.ogg"), "ogg");
			File.WriteAllText(Path.Combine(dir, "pack.json"),
				$"{{\"packId\":\"p\",\"events\":{{\"dice.roll\":[{System.Text.Json.JsonSerializer.Serialize(name)}]}}}}");

			Assert.False(new DefaultSoundPackProvider(dir).TryGetSoundFile("p", name, out var path, out _));
			Assert.Equal(string.Empty, path);
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(parent);
		}
	}

	[Fact]
	public void An_oversized_pack_manifest_is_ignored_rather_than_parsed()
	{
		var dir = PackWith("roll.ogg");
		try
		{
			File.WriteAllText(Path.Combine(dir, "roll.ogg"), "ogg");
			File.AppendAllText(Path.Combine(dir, "pack.json"), new string(' ', PackageLimits.MaxJsonFileBytes));
			var provider = new DefaultSoundPackProvider(dir);

			Assert.Empty(provider.ResolveEvents(null));
			Assert.False(provider.TryGetSoundFile("p", "roll.ogg", out _, out _));
		}
		finally
		{
			CorroPackageLoader.DeleteExtracted(Path.GetDirectoryName(dir)!);
		}
	}
}
