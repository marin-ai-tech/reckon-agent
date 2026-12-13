#requires -Version 5.1
# SPDX-License-Identifier: AGPL-3.0-or-later
<#
Preview: .\tools\routines\clean-local-build-caches.ps1
Details: .\tools\routines\clean-local-build-caches.ps1 -ListFiles
Delete:  .\tools\routines\clean-local-build-caches.ps1 -Apply
Include recent cache files: add -OlderThanDays 0 (preview first).

Close IntelliJ and stop your Gradle builds before applying.
Only old, ignored Java class files and explicitly named Gradle cache files
are considered. Unknown files are left in place.
No directory removal, process termination, Git clean/reset, global cache cleanup,
source removal or release/archive removal. Unknown files are left in place.
The script does not modify clean-session.ps1 or the Git index.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [switch]$Apply,
    [switch]$ListFiles,
    [ValidateRange(0, 3650)][int]$OlderThanDays = 1,
    [string]$RepoRoot = (Join-Path $PSScriptRoot '../..')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This script is for Windows PowerShell/PowerShell on Windows.' }

$root = [IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/')
$prefix = $root + [IO.Path]::DirectorySeparatorChar
$git = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$cutoff = [DateTime]::UtcNow.AddDays(-$OlderThanDays)

function Assert-UnlinkedPath([string]$Path) {
    $at = [IO.Path]::GetFullPath($Path)
    while ($at) {
        $item = Get-Item -LiteralPath $at -Force -ErrorAction Stop
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Linked/reparse path refused: $at"
        }
        $parent = [IO.Path]::GetDirectoryName($at)
        if ($parent -eq $at) { break }
        $at = $parent
    }
}

function Get-RelativePath([string]$Path) {
    $absolute = [IO.Path]::GetFullPath($Path)
    if (-not $absolute.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Path outside checkout refused: $absolute"
    }
    return $absolute.Substring($prefix.Length).Replace('\', '/')
}

function Test-Ignored([string]$Relative) {
    & $git --no-optional-locks -C $root check-ignore -q -- $Relative
    $code = $LASTEXITCODE
    if ($code -gt 1) { throw "Cannot check Git ignore status: $Relative" }
    return $code -eq 0
}

Assert-UnlinkedPath $root
$gitRoot = @(& $git --no-optional-locks -C $root rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or $gitRoot.Count -ne 1 -or
    -not [string]::Equals([IO.Path]::GetFullPath($gitRoot[0]).TrimEnd('\', '/'), $root, [StringComparison]::OrdinalIgnoreCase) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'core/scripts/reckon-companion.mjs')) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'ports/idea/build.gradle.kts'))) {
    throw 'RepoRoot must be the literal root of the reckon-agent checkout.'
}

# Never traverse dist, distributions, libs, resources, source trees, .reckon,
# .git, .codegraph, user profiles, global Gradle caches or system temp folders.
$cacheRoots = @(
    'ports/idea/.gradle',
    'ports/idea/build/classes',
    'ports/idea/build/instrumented',
    'ports/idea/build/tmp',
    'ports/idea/build/kotlin'
)
$extensions = @('.class', '.bin', '.lock')
$cacheFileNames = @(
    'checksums.lock', 'md5-checksums.bin', 'sha1-checksums.bin',
    'sha256-checksums.bin', 'sha512-checksums.bin',
    'executionHistory.bin', 'executionHistory.lock', 'expanded.lock',
    'last-build.bin', 'fileHashes.bin', 'fileHashes.lock',
    'resourceHashesCache.bin', 'buildOutputCleanup.lock',
    'outputFiles.bin', 'previous-compilation-data.bin'
)
$protectedDirectories = @('.git', '.reckon', '.codegraph', 'dist', 'distributions', 'src', 'source', 'sources', 'resources', 'libs', 'node_modules')
$plan = New-Object 'System.Collections.Generic.List[object]'
$skipped = 0

function Assert-IgnoredCache([string]$Relative) {
    if ($cacheRoots -notcontains $Relative) { throw 'Cache root is not allowlisted.' }
    if (-not (Test-Ignored $Relative)) { throw "Cache root is not Git-ignored: $Relative" }
    # Batch checks: never spawn one Git process per cache file. Preserve an
    # entire root if it contains tracked files or unignored custom files.
    $protected = @(& $git --no-optional-locks -C $root ls-files --cached --others --exclude-standard -- $Relative)
    if ($LASTEXITCODE -ne 0 -or $protected.Count -gt 0) {
        throw "Tracked or unignored files under cache root; preserving it: $Relative"
    }
    $headFiles = @(& $git --no-optional-locks -C $root ls-tree -r --name-only HEAD -- $Relative)
    if ($LASTEXITCODE -ne 0 -or $headFiles.Count -gt 0) {
        throw "Committed files under cache root; preserving it: $Relative"
    }
}

function Test-GeneratedCacheFile([IO.FileInfo]$File) {
    if ($File.Extension -ine '.class') { return $cacheFileNames -contains $File.Name }
    $stream = [IO.File]::Open($File.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        [byte[]]$header = @(0, 0, 0, 0)
        return ($stream.Read($header, 0, 4) -eq 4 -and
            $header[0] -eq 0xCA -and $header[1] -eq 0xFE -and
            $header[2] -eq 0xBA -and $header[3] -eq 0xBE)
    } finally { $stream.Dispose() }
}

foreach ($relativeRoot in $cacheRoots) {
    $absoluteRoot = [IO.Path]::GetFullPath((Join-Path $root $relativeRoot))
    $null = Get-RelativePath $absoluteRoot
    if (-not (Test-Path -LiteralPath $absoluteRoot)) { continue }
    Assert-UnlinkedPath $absoluteRoot
    if (-not (Get-Item -LiteralPath $absoluteRoot -Force).PSIsContainer) { throw "Expected directory: $relativeRoot" }
    Assert-IgnoredCache $relativeRoot

    $pending = New-Object 'System.Collections.Generic.Stack[string]'
    $pending.Push($absoluteRoot)
    while ($pending.Count -gt 0) {
        $directory = $pending.Pop()
        Assert-UnlinkedPath $directory
        foreach ($item in Get-ChildItem -LiteralPath $directory -Force -ErrorAction Stop) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                Write-Warning "Skipped link: $($item.FullName)"
                $skipped++
                continue
            }
            if ($item.PSIsContainer) {
                if ($protectedDirectories -contains $item.Name.ToLowerInvariant() -or $item.Name.EndsWith('.git', [StringComparison]::OrdinalIgnoreCase)) {
                    $skipped++
                } else { $pending.Push($item.FullName) }
                continue
            }
            if ($extensions -notcontains $item.Extension.ToLowerInvariant() -or $item.LastWriteTimeUtc -gt $cutoff -or
                ($item.Attributes -band [IO.FileAttributes]::ReadOnly)) {
                $skipped++
                continue
            }
            $relative = Get-RelativePath $item.FullName
            try {
                if (-not (Test-GeneratedCacheFile $item)) { $skipped++; continue }
                $hash = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
                $plan.Add([pscustomobject]@{
                    Path = $item.FullName; Relative = $relative; Cache = $relativeRoot
                    Bytes = $item.Length; Written = $item.LastWriteTimeUtc; Hash = $hash
                })
            } catch { Write-Warning "Skipped unreadable/locked file: $relative"; $skipped++ }
        }
    }
}

Write-Host "Cache files older than $OlderThanDays day(s); cutoff UTC: $($cutoff.ToString('u'))"
if ($plan.Count -eq 0) { Write-Host 'No eligible cache files. Nothing changed.'; return }
$plan | Group-Object Cache | ForEach-Object {
    [pscustomobject]@{
        Cache = $_.Name; Files = $_.Count
        MiB = [math]::Round(($_.Group | Measure-Object Bytes -Sum).Sum / 1MB, 2)
    }
} | Format-Table -AutoSize | Out-Host
if ($ListFiles) { $plan | Select-Object Relative, Bytes, Written | Format-Table -AutoSize | Out-Host }
Write-Host "Eligible: $($plan.Count) file(s). Preserved recent, unknown or unreadable entries: $skipped."
if (-not $Apply) { Write-Host 'PREVIEW ONLY. Review the list, then use -Apply to remove these cache files.'; return }

$removed = 0
[long]$freed = 0
foreach ($group in ($plan | Group-Object Cache)) {
    try { Assert-IgnoredCache $group.Name }
    catch { Write-Warning $_.Exception.Message; continue }
    foreach ($entry in $group.Group) {
        # Recheck immediately before each literal file removal. Do not delete a
        # changed file, and never remove a containing directory.
        try {
            $null = Get-RelativePath $entry.Path
            Assert-UnlinkedPath $entry.Path
            $current = Get-Item -LiteralPath $entry.Path -Force -ErrorAction Stop
            if ($current.PSIsContainer -or ($current.Attributes -band [IO.FileAttributes]::ReadOnly) -or
                $extensions -notcontains $current.Extension.ToLowerInvariant() -or
                $current.Length -ne $entry.Bytes -or $current.LastWriteTimeUtc -ne $entry.Written -or
                $current.LastWriteTimeUtc -gt $cutoff -or
                (Get-FileHash -LiteralPath $entry.Path -Algorithm SHA256 -ErrorAction Stop).Hash -ne $entry.Hash) {
                Write-Warning "Skipped changed file: $($entry.Relative)"
                continue
            }
            if ($PSCmdlet.ShouldProcess($entry.Path, 'Remove old ignored build-cache file')) {
                Remove-Item -LiteralPath $entry.Path -Force -ErrorAction Stop
                $removed++
                $freed += $entry.Bytes
            }
        } catch { Write-Warning "Preserved $($entry.Relative): $($_.Exception.Message)" }
    }
}
Write-Host "Removed: $removed file(s), $([math]::Round($freed / 1MB, 2)) MiB. Directories and archives preserved."
