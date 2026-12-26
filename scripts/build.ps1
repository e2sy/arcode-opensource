#requires -Version 5.1
<#
.SYNOPSIS
    Stages src/desktop into app/desktop-pkg, applies the open-source patch,
    refreshes the launcher and default app, verifies the tree, builds the
    installer and packages the portable archive.

.DESCRIPTION
    Order of operations:
      1. robocopy src\desktop -> app\desktop-pkg (keeps node_modules and opencode-cli.exe)
      2. node scripts\apply-opensource-patch.mjs app   (idempotent)
      3. node scripts\make-default-app.mjs --tree app  (Arcode default app, early app-path support)
      4. scripts\build-launcher.ps1                    (native app\arcode.exe)
      5. scripts/verify.ps1
      6. ISCC installer\arcode-opensource.iss          (unless -SkipInstaller)
      7. scripts\package-release.ps1                   (unless -SkipArchive)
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
if (-not (Test-Path $appPkg)) {
    throw "runtime app tree missing: $appPkg (app/ is git-ignored; populate the portable Windows runtime tree before running build.ps1; see docs/BUILDING.md)"
}

Write-Host '[1/7] Staging src/desktop -> app/desktop-pkg'
& robocopy $src $appPkg /E /XD node_modules /XF opencode-cli.exe opencode-cli.exe.hash opencode-cli.exe.version opencode-cli.version /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }

Write-Host '[2/7] Applying open-source patch'
& $node (Join-Path $scriptDir 'apply-opensource-patch.mjs') (Join-Path $Root 'app')
if ($LASTEXITCODE -ne 0) { throw 'open-source patch failed' }

Write-Host '[3/7] Installing Arcode default app'
& $node (Join-Path $scriptDir 'make-default-app.mjs') --tree (Join-Path $Root 'app')
if ($LASTEXITCODE -ne 0) { throw 'default app build failed' }

Write-Host '[4/7] Building launcher'
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'build-launcher.ps1') -Root $Root
if ($LASTEXITCODE -ne 0) { throw 'launcher build failed' }

Write-Host '[5/7] Verifying tree'
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'verify.ps1') -Root $Root
if ($LASTEXITCODE -ne 0) { throw 'verification failed' }

$installerExe = ''
if (-not $SkipInstaller) {
    Write-Host '[6/7] Building installer'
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
    $installerExe = Join-Path $Root 'release\arcode-opensource-setup.exe'
} else {
    Write-Host '[6/7] Skipping installer'
}

if (-not $SkipArchive) {
    Write-Host '[7/7] Packaging portable archive'
    $pkgArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $scriptDir 'package-release.ps1'), '-Root', $Root)
    if ($installerExe -and (Test-Path -LiteralPath $installerExe)) {
        $pkgArgs += @('-InstallerExe', $installerExe)
    }
    & powershell @pkgArgs
    if ($LASTEXITCODE -ne 0) { throw 'archive failed' }
} else {
    Write-Host '[7/7] Skipping archive'
}

Write-Host 'BUILD: DONE'
