<#
.SYNOPSIS
    Puts the pinned Stockfish chess engine on disk, for the chess bots.

.DESCRIPTION
    Chess bots are played by Stockfish, which the server runs as a separate process and talks to
    over UCI. The engine is a 100 MB binary under its own license (GPL-3.0), so it is never
    committed: this script downloads one official release, checks it against the checksums pinned
    below, and keeps only what has to be there:

        stockfish (or stockfish.exe)   the engine
        Copying.txt                    its license
        SOURCE.txt                     the exact version and where its source code is

    The two text files are not decoration. Whoever hands the binary to somebody else (a Docker
    image, a published server) has to hand over the license and say where the corresponding source
    is, so the three travel together.

    Nothing here is "latest". Moving to another release means changing the version, the archive
    checksums and the engine checksums together, below; the CI cache key follows this file.

    Running it again is free: an engine that already matches its pinned checksum is left alone and
    nothing is downloaded. A download that does not match is refused and whatever was installed
    before stays as it was, because the files are only moved into place once every one of them has
    been checked, and the engine goes last.

    The server looks for the engine in ChessEngine:Path, then in Engines/stockfish beside the
    published application, then (in Development) in .stockfish at the root of the repository, which
    is the default destination here, and finally in PATH.

.PARAMETER Destination
    The directory to install into. Defaults to .stockfish at the root of the repository. Other
    files already in it are not touched.

.PARAMETER Platform
    linux-x64, linux-arm64, macos, windows-x64 or windows-arm64. Defaults to this machine.

.PARAMETER Source
    Where the release archives are: an https address or a local directory. Defaults to the official
    GitHub release. A mirror is held to the same checksums.

.EXAMPLE
    pwsh -File tools/install-stockfish.ps1

.EXAMPLE
    pwsh -File tools/install-stockfish.ps1 -Destination publish/Engines/stockfish -Platform linux-x64
#>
#Requires -Version 7.3
[CmdletBinding()]
param(
    [string]$Destination,
    [string]$Platform,
    [string]$Source
)

$ErrorActionPreference = 'Stop'
# The progress bar costs more than the download itself when the output is not a terminal.
$ProgressPreference = 'SilentlyContinue'

$tag = 'sf_19'
$network = 'nn-1a298aa575a0.nnue'
$repository = 'https://github.com/official-stockfish/Stockfish'

# Every archive holds one "universal" build, which picks the best code path for the CPU it finds
# itself on. Archive is the checksum of the download; Engine is that of the binary inside it, and
# is what lets a later run (or a restored CI cache) be trusted without downloading anything.
$releases = @{
    'linux-x64'     = @{
        Archive = 'stockfish-linux-x86-64-universal.tar.gz'
        ArchiveHash = '9defc0d4e55d49c65a6d042f3e571a39fcea499ade6dbe741b53b8c65e03611f'
        EngineHash = '0f83d24cc46d2c66c60f16001af5444873bc112b7d028594513426894c12da19'
    }
    'linux-arm64'   = @{
        Archive = 'stockfish-linux-arm64-universal.tar.gz'
        ArchiveHash = 'fe26cfd1d9db4c8af3d21e24d9ff34cacb31c1f940085a7583da11796f2bac01'
        EngineHash = 'bb6599ef38b7a4ae79200a601c40e81a854219a49dba78b1110e7eb4620609bf'
    }
    'macos'         = @{
        Archive = 'stockfish-macos-universal.tar.gz'
        ArchiveHash = 'a1f0e3bcc5a6927a11fe6fc8e54a779754645f3c2bae2cf13420fd1957adaa77'
        EngineHash = '8eed61129d1493c5d1f2fd9323f0c54c47ac49319911fbde18c6b9c87e8b13c5'
    }
    'windows-x64'   = @{
        Archive = 'stockfish-windows-x86-64-universal.zip'
        ArchiveHash = '3c8bf1f9ea66a09350a40df4f632288285ac206d99f33ab5842c408fc30b48a7'
        EngineHash = '45bc8e4969147db9c2eb533810637994619bff0eacc81ccfd9854394901bcbd0'
    }
    'windows-arm64' = @{
        Archive = 'stockfish-windows-arm64-universal.zip'
        ArchiveHash = '8372ad3f0d7276deb2c70f801f541ec7db463219fc6d9c7592864e542aa4f401'
        EngineHash = '3b5881df3d6f92817cf6664a6a18a473b50d424c71a1247fe4268090db281413'
    }
}

function Get-CurrentPlatform {
    $architecture = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
    if ($IsMacOS) { return 'macos' }
    $system = if ($IsWindows) { 'windows' } else { 'linux' }
    return "$system-$architecture"
}

function Get-Sha256 {
    param([string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-Archive {
    param([string]$From, [string]$Name, [string]$Target)
    if ($From -notmatch '^https?://') {
        Copy-Item -LiteralPath (Join-Path $From $Name) -Destination $Target
        return
    }
    $address = "$($From.TrimEnd('/'))/$Name"
    $attempts = 3
    for ($attempt = 1; $attempt -le $attempts; $attempt++) {
        try {
            Invoke-WebRequest -Uri $address -OutFile $Target -TimeoutSec 120
            return
        } catch {
            if ($attempt -eq $attempts) { throw "Could not download ${address}: $($_.Exception.Message)" }
            Start-Sleep -Seconds (2 * $attempt)
        }
    }
}

# Copies exactly the named entries out of the archive, to paths chosen here. Nothing is extracted
# by the name an archive gives it, so no archive can write anywhere else.
function Expand-Entry {
    param([string]$Archive, [hashtable]$Entries)
    $pending = [Collections.Generic.HashSet[string]]::new([string[]]$Entries.Keys)
    if ($Archive.EndsWith('.zip')) {
        $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
        try {
            foreach ($entry in $zip.Entries) {
                if (-not $pending.Remove($entry.FullName)) { continue }
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $Entries[$entry.FullName])
            }
        } finally { $zip.Dispose() }
    } else {
        Add-Type -AssemblyName System.Formats.Tar
        $file = [IO.File]::OpenRead($Archive)
        try {
            $gzip = [IO.Compression.GZipStream]::new($file, [IO.Compression.CompressionMode]::Decompress)
            $tar = [Formats.Tar.TarReader]::new($gzip)
            while ($pending.Count -gt 0 -and $null -ne ($entry = $tar.GetNextEntry())) {
                if (-not $pending.Remove($entry.Name)) { continue }
                $entry.ExtractToFile($Entries[$entry.Name], $false)
            }
        } finally { $file.Dispose() }
    }
    if ($pending.Count -gt 0) {
        throw "The archive does not contain $(@($pending) -join ', ')."
    }
}

function Set-Executable {
    param([string]$Path)
    if ($IsWindows) { return }
    & chmod 755 $Path
    if ($LASTEXITCODE -ne 0) { throw "Could not make $Path executable." }
}

if (-not $Platform) { $Platform = Get-CurrentPlatform }
if (-not $releases.ContainsKey($Platform)) {
    throw "There is no Stockfish build for '$Platform'. Known platforms: $(($releases.Keys | Sort-Object) -join ', ')."
}
if (-not $Destination) { $Destination = Join-Path (Split-Path -Parent $PSScriptRoot) '.stockfish' }
# .NET resolves a relative path against the process, not against the location of this shell.
$Destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (-not $Source) { $Source = "$repository/releases/download/$tag" }

$release = $releases[$Platform]
$engineName = if ($Platform.StartsWith('windows-')) { 'stockfish.exe' } else { 'stockfish' }
$engine = Join-Path $Destination $engineName
$license = Join-Path $Destination 'Copying.txt'
$notice = Join-Path $Destination 'SOURCE.txt'

$noticeText = @"
Stockfish $($tag.Substring(3)) (release $tag), official "$($release.Archive)" build, unmodified.
Copyright (C) the Stockfish developers. License: GNU General Public License version 3, in Copying.txt.

Its complete corresponding source code is available at no charge from:

  Source code:     $repository/archive/refs/tags/$tag.tar.gz
  Browse it:       $repository/tree/$tag
  Neural network:  https://data.stockfishchess.org/nn/$network
  This build:      $repository/releases/download/$tag/$($release.Archive)

Corro runs this program as a separate process and exchanges text with it over UCI.
"@.Replace("`r`n", "`n")

$installed = (Test-Path -LiteralPath $engine -PathType Leaf) `
    -and (Test-Path -LiteralPath $license -PathType Leaf) `
    -and (Test-Path -LiteralPath $notice -PathType Leaf) `
    -and ([IO.File]::ReadAllText($notice) -eq $noticeText) `
    -and ((Get-Sha256 $engine) -eq $release.EngineHash)
if ($installed) {
    Set-Executable $engine
    Write-Host "Stockfish $tag ($Platform) is already installed in $Destination."
    return
}

[IO.Directory]::CreateDirectory($Destination) | Out-Null
# Inside the destination, so that the final moves are renames within one file system.
$staging = Join-Path $Destination ".partial-$([Guid]::NewGuid().ToString('n'))"
[IO.Directory]::CreateDirectory($staging) | Out-Null
try {
    Write-Host "Installing Stockfish $tag ($Platform) into $Destination ..."
    $archive = Join-Path $staging $release.Archive
    Get-Archive -From $Source -Name $release.Archive -Target $archive
    $actual = Get-Sha256 $archive
    if ($actual -ne $release.ArchiveHash) {
        throw "Checksum mismatch for $($release.Archive): expected $($release.ArchiveHash), got $actual. Nothing was installed."
    }

    $stagedEngine = Join-Path $staging $engineName
    $stagedLicense = Join-Path $staging 'Copying.txt'
    $stagedNotice = Join-Path $staging 'SOURCE.txt'
    $entryName = $release.Archive -replace '\.(tar\.gz|zip)$', ''
    if ($engineName.EndsWith('.exe')) { $entryName += '.exe' }
    Expand-Entry -Archive $archive -Entries @{
        "stockfish/$entryName"  = $stagedEngine
        'stockfish/Copying.txt' = $stagedLicense
    }
    $actual = Get-Sha256 $stagedEngine
    if ($actual -ne $release.EngineHash) {
        throw "Checksum mismatch for the engine in $($release.Archive): expected $($release.EngineHash), got $actual. Nothing was installed."
    }
    Set-Executable $stagedEngine
    [IO.File]::WriteAllText($stagedNotice, $noticeText)

    # The engine last: once it is there, so are its license and its notice.
    [IO.File]::Move($stagedLicense, $license, $true)
    [IO.File]::Move($stagedNotice, $notice, $true)
    [IO.File]::Move($stagedEngine, $engine, $true)
} finally {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "Stockfish $tag ($Platform) installed: $engine"
