#requires -Version 5.1
# SPDX-License-Identifier: AGPL-3.0-or-later
<#
Preview: .\tools\routines\clean-session.ps1
Delete:  .\tools\routines\clean-session.ps1 -Apply
Uses a fixed allowlist. Preserves source, releases, local evidence, accepted
test runs, SDKs, Gradle/Node caches and CodeGraph. Never stops processes.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$Apply,
    [string]$RepoRoot
)

$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) { $RepoRoot = Join-Path $PSScriptRoot '../..' }
$root = [IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/')
$prefix = $root + [IO.Path]::DirectorySeparatorChar
$git = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source

function Assert-LiteralPath([string]$Path) {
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

Assert-LiteralPath $root
$gitRoot = @(& $git -C $root rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or $gitRoot.Count -ne 1 -or
    -not [string]::Equals([IO.Path]::GetFullPath($gitRoot[0]).TrimEnd('\','/'), $root, [StringComparison]::OrdinalIgnoreCase) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'core/scripts/reckon-companion.mjs')) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'ports/idea/build.gradle.kts'))) {
    throw 'RepoRoot must be the literal root of the reckon-agent checkout.'
}

# Only known obsolete attempts, never a wildcard selecting future/accepted runs.
$targets = @(
    'ports/idea/build/idea-sandbox',
    'ports/idea/build/libs',
    'ports/idea/build/libsSearchableOptions',
    'ports/idea/build/searchableOptions',
    'ports/idea/build/tmp',
    'ports/idea/build/distributions',
    '.reckon/test-runs/1792921548579-15272',
    '.reckon/test-runs/1792921865000-4300',
    '.reckon/test-runs/1792923319386-69560',
    '.reckon/test-runs/1792925648443-1204',
    '.reckon/test-runs/1792927927821-42836',
    '.reckon/test-runs/1792945957359-39560'
)

function Get-SafeTarget([string]$Relative) {
    if ($targets -notcontains $Relative) { throw 'Target is not allowlisted.' }
    $absolute = [IO.Path]::GetFullPath((Join-Path $root $Relative))
    if (-not $absolute.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Target escaped the checkout: $Relative"
    }
    Assert-LiteralPath $absolute
    if (-not (Get-Item -LiteralPath $absolute -Force).PSIsContainer) { throw 'Expected a directory.' }
    & $git -C $root check-ignore -q -- $Relative
    if ($LASTEXITCODE -ne 0) { throw "Target is not Git-ignored: $Relative" }
    $tracked = @(& $git -C $root ls-files -- $Relative)
    if ($LASTEXITCODE -ne 0 -or $tracked.Count) { throw "Tracked files under target: $Relative" }

    [long]$bytes = 0
    $stack = New-Object 'System.Collections.Generic.Stack[string]'
    $stack.Push($absolute)
    while ($stack.Count) {
        foreach ($item in Get-ChildItem -LiteralPath $stack.Pop() -Force -ErrorAction Stop) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked descendant refused: $($item.FullName)" }
            if ($item.PSIsContainer) { $stack.Push($item.FullName) } else { $bytes += $item.Length }
        }
    }
    # Build ZIPs are duplicates only when every file has an identical release copy.
    if ($Relative -eq 'ports/idea/build/distributions') {
        foreach ($item in Get-ChildItem -LiteralPath $absolute -Force) {
            if ($item.PSIsContainer -or $item.Name -notmatch '^reckon-intellij-(\d+\.\d+\.\d+)\.zip$') {
                throw 'Unrecognized distribution entry; preserve the entire directory.'
            }
            $copy = Join-Path $root ('.reckon/releases/' + $Matches[1] + '/' + $item.Name)
            Assert-LiteralPath $copy
            if ((Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne
                (Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash) {
                throw "No identical release copy: $($item.Name)"
            }
        }
    }
    [pscustomobject]@{ Relative = $Relative; Path = $absolute; Bytes = $bytes; MiB = [math]::Round($bytes / 1MB, 2) }
}

if ($Apply -and -not $WhatIfPreference) {
    # Refuse to race test/build workers; report only IDs/names, never their arguments.
    $workers = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
        $_.ProcessId -ne $PID -and $_.CommandLine -and (
            $_.CommandLine -match '(?:run-suite|run-test-group)\.mjs|org\.gradle\.launcher\.(?:GradleMain|daemon)' -or
            (($_.Name -match '^(?:java|javaw|idea64)\.exe$') -and
                $_.CommandLine.IndexOf((Join-Path $root 'ports/idea/build').Replace('/','\'), [StringComparison]::OrdinalIgnoreCase) -ge 0)
        )
    })
    if ($workers.Count) {
        $workers | Select-Object ProcessId, Name | Format-Table -AutoSize | Out-Host
        throw 'Active test/build/sandbox workers found. Wait for them to finish, then rerun. No processes were stopped.'
    }
}

$plan = @()
foreach ($relative in $targets) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $relative))) { continue }
    try { $plan += Get-SafeTarget $relative }
    catch { Write-Warning ("Preserved {0}: {1}" -f $relative, $_.Exception.Message) }
}
if (-not $plan.Count) { Write-Host 'No safe cleanup candidates found.'; return }
$plan | Select-Object Relative, MiB | Format-Table -AutoSize | Out-Host
$total = ($plan | Measure-Object -Property Bytes -Sum).Sum
Write-Host ('Planned: {0:N2} MiB' -f ($total / 1MB))
if (-not $Apply) { Write-Host 'Preview only. Rerun with -Apply to delete the listed directories.'; return }

[long]$removed = 0
$failures = 0
foreach ($entry in $plan) {
    try {
        # Recheck absolute containment, Git ownership and links immediately before deletion.
        $checked = Get-SafeTarget $entry.Relative
        if ($PSCmdlet.ShouldProcess($checked.Path, 'Delete allowlisted temporary directory')) {
            # IntelliJ cache filenames can exceed MAX_PATH. The extended path
            # prefix lets .NET remove the already validated tree on Windows.
            [IO.Directory]::Delete(('\\?\' + $checked.Path), $true)
            $removed += $checked.Bytes
        }
    } catch { $failures++; Write-Warning ("Cleanup failed for {0}: {1}" -f $entry.Relative, $_.Exception.Message) }
}
Write-Host ('Removed: {0:N2} MiB; failures: {1}' -f ($removed / 1MB), $failures)
if ($failures) { throw 'Some temporary directories could not be removed; see warnings above.' }
