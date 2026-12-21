#requires -Version 5.1
<#
.SYNOPSIS
    Stages src/desktop into app/desktop-pkg, applies the open-source patch,
    verifies the tree, builds the installer and packages the portable archive.

.DESCRIPTION
    Order of operations:
      1. robocopy src\desktop -> app\desktop-pkg (keeps node_modules and opencode-cli.exe)
      2. node scripts\apply-opensource-patch.mjs app   (idempotent)
      3. scripts\verify.ps1
      4. ISCC installer\arcode-opensource.iss          (unless -SkipInstaller)
      5. scripts\package-release.ps1                   (unless -SkipArchive)
#>
[CmdletBinding()]
param(
    [switch]$SkipInstaller,
    [switch]$SkipArchive,
    [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Root)) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $Root = Split-Path -Parent $scriptDir
} else {
    $scriptDir = $PSScriptRoot
    if ([string]::IsNullOrWhiteSpace($scriptDir)) { $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path }
}

$src    = Join-Path $Root 'src\desktop'
$appPkg = Join-Path $Root 'app\desktop-pkg'
$node   = (Get-Command node -ErrorAction Stop).Source

if (-not (Test-Path $src))  { throw "source tree missing: $src" }
if (-not (Test-Path $appPkg)) { throw "runtime app tree missing: $appPkg" }

Write-Host '[1/5] Staging src/desktop -> app/desktop-pkg'
& robocopy $src $appPkg /E /XD node_modules /XF opencode-cli.exe /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }

Write-Host '[2/5] Applying open-source patch'
& $node (Join-Path $scriptDir 'apply-opensource-patch.mjs') (Join-Path $Root 'app')
if ($LASTEXITCODE -ne 0) { throw 'open-source patch failed' }

Write-Host '[3/5] Verifying tree'
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'verify.ps1') -Root $Root
if ($LASTEXITCODE -ne 0) { throw 'verification failed' }

if (-not $SkipInstaller) {
    Write-Host '[4/5] Building installer'
    $iscc = $null
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd) { $iscc = $cmd.Source }
    if (-not $iscc) {
        $candidate = Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'
        if (Test-Path $candidate) { $iscc = $candidate }
    }
    if (-not $iscc) { throw 'ISCC.exe (Inno Setup 6) not found. Install Inno Setup or pass -SkipInstaller.' }
    & $iscc (Join-Path $Root 'installer\arcode-opensource.iss')
    if ($LASTEXITCODE -ne 0) { throw "ISCC failed with exit code $LASTEXITCODE" }
} else {
    Write-Host '[4/5] Skipping installer'
}

if (-not $SkipArchive) {
    Write-Host '[5/5] Packaging portable archive'
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'package-release.ps1') -Root $Root
    if ($LASTEXITCODE -ne 0) { throw 'archive failed' }
} else {
    Write-Host '[5/5] Skipping archive'
}

Write-Host 'BUILD: DONE'
