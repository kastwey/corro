# The chess engine installer: checksums, idempotence and what it leaves behind when it refuses.
#
# Everything here runs offline. The rejection cases run the real script against a local directory
# standing in for the release. The successful ones need an archive whose checksum is known, so they
# run a copy of the script whose pins have been replaced by those of a small fixture; the script
# itself has no way to be told a different checksum, which is the property worth keeping.

$ErrorActionPreference = 'Stop'

function Assert-Equal {
    param($Expected, $Actual, [string]$Because)
    if ($Expected -ne $Actual) {
        throw "Assertion failed ($Because). Expected '$Expected', got '$Actual'."
    }
}

function Assert-True {
    param([bool]$Actual, [string]$Because)
    Assert-Equal $true $Actual $Because
}

function Assert-Throws {
    param([scriptblock]$Action, [string]$Containing, [string]$Because)
    $message = $null
    try { & $Action 6> $null | Out-Null } catch { $message = $_.Exception.Message }
    Assert-True ($null -ne $message) "$Because (nothing was thrown)"
    Assert-True ($message.Contains($Containing)) "$Because (the message was: $message)"
}

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$script = Join-Path $root 'tools/install-stockfish.ps1'
Assert-True (Test-Path -LiteralPath $script -PathType Leaf) 'the installer is where CI and the Dockerfile expect it'
$text = Get-Content -LiteralPath $script -Raw

$workspace = Join-Path ([IO.Path]::GetTempPath()) ("corro-stockfish-" + [Guid]::NewGuid().ToString('n'))
[IO.Directory]::CreateDirectory($workspace) | Out-Null

function Get-Sha256 { param([string]$Path) (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }

# One entry per platform, read from the script itself so a new one cannot go untested.
$releasePattern = "(?s)'(?<platform>[a-z0-9-]+)'\s*= @\{\s*Archive = '(?<archive>[^']+)'\s*ArchiveHash = '(?<archiveHash>[0-9a-f]{64})'\s*EngineHash = '(?<engineHash>[0-9a-f]{64})'"
$pins = [Regex]::Matches($text, $releasePattern)

# Builds a release directory holding a small archive for every platform, and a copy of the
# installer pinned to it. The copy lives in <root>/tools so its default destination is <root>/.stockfish.
function New-Fixture {
    param([string]$Name, [switch]$WithoutLicense, [switch]$WrongEngine)
    $fixtureRoot = Join-Path $workspace $Name
    $releaseDirectory = Join-Path $fixtureRoot 'release'
    [IO.Directory]::CreateDirectory((Join-Path $fixtureRoot 'tools')) | Out-Null
    [IO.Directory]::CreateDirectory($releaseDirectory) | Out-Null
    $copy = $text
    foreach ($pin in $pins) {
        $archiveName = $pin.Groups['archive'].Value
        $payload = Join-Path $fixtureRoot "payload-$($pin.Groups['platform'].Value)"
        $folder = Join-Path $payload 'stockfish'
        [IO.Directory]::CreateDirectory((Join-Path $folder 'src')) | Out-Null
        $engineName = $archiveName -replace '\.tar\.gz$', '' -replace '\.zip$', '.exe'
        $enginePath = Join-Path $folder $engineName
        [IO.File]::WriteAllText($enginePath, "engine for $($pin.Groups['platform'].Value)")
        if (-not $WithoutLicense) { [IO.File]::WriteAllText((Join-Path $folder 'Copying.txt'), 'the license') }
        [IO.File]::WriteAllText((Join-Path $folder 'src/main.cpp'), 'source code that is not installed')
        $archivePath = Join-Path $releaseDirectory $archiveName
        if ($archiveName.EndsWith('.zip')) {
            [IO.Compression.ZipFile]::CreateFromDirectory($payload, $archivePath)
        } else {
            & tar -czf $archivePath -C $payload stockfish
            if ($LASTEXITCODE -ne 0) { throw 'Could not build the fixture archive.' }
        }
        $copy = $copy.Replace($pin.Groups['archiveHash'].Value, (Get-Sha256 $archivePath))
        if (-not $WrongEngine) { $copy = $copy.Replace($pin.Groups['engineHash'].Value, (Get-Sha256 $enginePath)) }
    }
    $copyPath = Join-Path $fixtureRoot 'tools/install-stockfish.ps1'
    [IO.File]::WriteAllText($copyPath, $copy)
    return @{ Root = $fixtureRoot; Script = $copyPath; Release = $releaseDirectory }
}

function Get-Names {
    param([string]$Directory)
    return (Get-ChildItem -LiteralPath $Directory -Force | Sort-Object Name | ForEach-Object Name) -join ','
}

try {
    # ── The pins ───────────────────────────────────────────────────────────────
    Assert-Equal 'linux-arm64,linux-x64,macos,windows-arm64,windows-x64' `
        (($pins | ForEach-Object { $_.Groups['platform'].Value } | Sort-Object) -join ',') `
        'every platform the server runs on has a pinned archive and a pinned engine'
    $hashes = @($pins | ForEach-Object { $_.Groups['archiveHash'].Value; $_.Groups['engineHash'].Value })
    Assert-Equal $hashes.Count @($hashes | Sort-Object -Unique).Count 'no checksum was pasted twice'
    Assert-True ($text -match "\`$tag = 'sf_\d+(\.\d+)?'") 'one exact release is pinned'
    Assert-True ($text -notmatch 'releases/latest') 'the installer never follows the latest release'

    # ── A successful install, on every platform ────────────────────────────────
    $fixture = New-Fixture 'good'
    foreach ($pin in $pins) {
        $platform = $pin.Groups['platform'].Value
        $destination = Join-Path $workspace "installed/$platform"
        & $fixture.Script -Destination $destination -Platform $platform -Source $fixture.Release 6> $null
        $engineName = if ($platform.StartsWith('windows-')) { 'stockfish.exe' } else { 'stockfish' }
        Assert-Equal "Copying.txt,SOURCE.txt,$engineName" (Get-Names $destination) `
            "only the engine, its license and its source notice are left for $platform"
        Assert-Equal "engine for $platform" ([IO.File]::ReadAllText((Join-Path $destination $engineName))) `
            "the engine installed for $platform is the one from its own archive"
        if (-not $IsWindows) {
            $mode = [IO.File]::GetUnixFileMode((Join-Path $destination $engineName))
            Assert-True ($mode.HasFlag([IO.UnixFileMode]::UserExecute) -and $mode.HasFlag([IO.UnixFileMode]::OtherExecute)) `
                "the engine for $platform can be executed by whichever user runs the server"
        }
        # GPL-3.0 section 6d: the notice next to the binary says where its exact source is.
        $notice = [IO.File]::ReadAllText((Join-Path $destination 'SOURCE.txt'))
        Assert-True ($notice -match 'https://github\.com/official-stockfish/Stockfish/archive/refs/tags/sf_\d') `
            'the notice links the source code of the exact release'
        Assert-True ($notice.Contains($pin.Groups['archive'].Value)) 'the notice names the exact build'
        Assert-True ($notice -match 'Neural network:\s+https://\S+nn-[0-9a-f]{12}\.nnue') `
            'the notice links the network embedded in the engine'
    }

    # ── Defaults: this machine, and .stockfish at the root of the repository ───
    & $fixture.Script -Source $fixture.Release 6> $null
    $default = Join-Path $fixture.Root '.stockfish'
    $native = Join-Path $default $(if ($IsWindows) { 'stockfish.exe' } else { 'stockfish' })
    Assert-True (Test-Path -LiteralPath $native -PathType Leaf) 'the default destination is the ignored directory of the repository'
    & git -C $root check-ignore --quiet '.stockfish/stockfish'
    Assert-Equal 0 $LASTEXITCODE 'the default destination is ignored by git'

    # ── A second run is a no-op, and needs no archive at all ───────────────────
    $nowhere = Join-Path $workspace 'nowhere'
    $before = (Get-Item -LiteralPath $native).LastWriteTimeUtc
    & $fixture.Script -Source $nowhere 6> $null
    Assert-Equal $before (Get-Item -LiteralPath $native).LastWriteTimeUtc 'an engine already in place is not written again'

    # A cache or a copy that dropped the executable bit is repaired without a download.
    if (-not $IsWindows) {
        & chmod 644 $native
        & $fixture.Script -Source $nowhere 6> $null
        Assert-True ([IO.File]::GetUnixFileMode($native).HasFlag([IO.UnixFileMode]::UserExecute)) `
            'a lost executable bit is restored'
    }

    # ── A damaged or incomplete install is replaced, and nothing else is touched ─
    [IO.File]::WriteAllText($native, 'truncated')
    [IO.File]::WriteAllText((Join-Path $default 'mine.txt'), 'not ours')
    & $fixture.Script -Source $fixture.Release 6> $null
    Assert-True ([IO.File]::ReadAllText($native).StartsWith('engine for ')) 'an engine that does not match its checksum is replaced'
    Assert-Equal 'not ours' ([IO.File]::ReadAllText((Join-Path $default 'mine.txt'))) 'other files in the destination are left alone'
    Remove-Item -LiteralPath (Join-Path $default 'Copying.txt')
    & $fixture.Script -Source $fixture.Release 6> $null
    Assert-True (Test-Path -LiteralPath (Join-Path $default 'Copying.txt') -PathType Leaf) `
        'an engine without its license is not considered installed'

    # ── Refusals ───────────────────────────────────────────────────────────────
    # The REAL script, given archives that are not the pinned release.
    $refused = Join-Path $workspace 'refused'
    [IO.Directory]::CreateDirectory($refused) | Out-Null
    [IO.File]::WriteAllText((Join-Path $refused 'stockfish'), 'the engine from before')
    foreach ($pin in $pins) {
        Assert-Throws { & $script -Destination $refused -Platform $pin.Groups['platform'].Value -Source $fixture.Release } `
            'Checksum mismatch' "an archive that is not the pinned $($pin.Groups['platform'].Value) one is refused"
    }
    Assert-Equal 'stockfish' (Get-Names $refused) 'a refused download leaves no new file and no staging directory'
    Assert-Equal 'the engine from before' ([IO.File]::ReadAllText((Join-Path $refused 'stockfish'))) `
        'a refused download leaves the previous engine in place'

    $wrongEngine = New-Fixture 'wrong-engine' -WrongEngine
    Assert-Throws { & $wrongEngine.Script -Destination $refused -Platform linux-x64 -Source $wrongEngine.Release } `
        'Checksum mismatch for the engine' 'an engine that does not match its own pin is refused'
    $unlicensed = New-Fixture 'unlicensed' -WithoutLicense
    Assert-Throws { & $unlicensed.Script -Destination $refused -Platform linux-x64 -Source $unlicensed.Release } `
        'does not contain stockfish/Copying.txt' 'an archive without the license is refused'
    Assert-Equal 'stockfish' (Get-Names $refused) 'an incomplete archive installs nothing'

    Assert-Throws { & $script -Destination $refused -Platform 'linux-s390x' } `
        "no Stockfish build for 'linux-s390x'" 'an unknown platform is named instead of guessed'

    # CI relies on the exit code, not on the exception.
    & pwsh -NoProfile -File $script -Destination $refused -Platform linux-x64 -Source $fixture.Release *> $null
    Assert-True ($LASTEXITCODE -ne 0) 'a refusal fails the step that asked for the engine'
    # A workflow step ends with the last native exit code, and that one was meant to fail.
    $global:LASTEXITCODE = 0
} finally {
    Remove-Item -LiteralPath $workspace -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host 'Stockfish installer: all tests passed.'
