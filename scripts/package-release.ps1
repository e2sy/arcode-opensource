#requires -Version 5.1
<#
.SYNOPSIS
    Packages app/ into a portable zip and writes SHA256SUMS.txt in release/.

.DESCRIPTION
    Uses the Windows built-in bsdtar (tar.exe -a) to create a zip of the
    portable runtime. Existing archives are replaced.
#>
[CmdletBinding()]
param(
    [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Root)) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $Root = Split-Path -Parent $scriptDir
}

$app     = Join-Path $Root 'app'
$release = Join-Path $Root 'release'
$launcher = Join-Path $app 'arcode.exe'
if (-not (Test-Path $launcher)) { throw "runtime missing: $launcher" }

$version = (Get-Content (Join-Path $app 'VERSION') -Raw).Trim()
New-Item -ItemType Directory -Force -Path $release | Out-Null

# Signing is opt-in. Set ARCODE_SIGN_THUMBPRINT (store cert) or
# ARCODE_SIGN_PFX (+ ARCODE_SIGN_PFX_PASSWORD) and the launcher plus every
# release exe get Authenticode-signed before SHA256SUMS.txt is written.
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$signScript = Join-Path $scriptDir 'sign-windows.ps1'
$signThumb = $env:ARCODE_SIGN_THUMBPRINT
$signPfx = $env:ARCODE_SIGN_PFX
$signPfxPw = $env:ARCODE_SIGN_PFX_PASSWORD
$signing = (-not [string]::IsNullOrWhiteSpace($signThumb)) -or (-not [string]::IsNullOrWhiteSpace($signPfx))

function Invoke-SignOne {
    param([string]$Target)
    if (-not $signing) { return }
    if (-not (Test-Path -LiteralPath $signScript)) { throw "signing configured but script missing: $signScript" }
    $psArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $signScript, '-Path', $Target)
    if (-not [string]::IsNullOrWhiteSpace($signThumb)) { $psArgs += @('-Thumbprint', $signThumb) }
    if (-not [string]::IsNullOrWhiteSpace($signPfx)) { $psArgs += @('-PfxPath', $signPfx) }
    if (-not [string]::IsNullOrWhiteSpace($signPfxPw)) { $psArgs += @('-PfxPassword', $signPfxPw) }
    & powershell @psArgs
    if ($LASTEXITCODE -ne 0) { throw ("signing failed: " + $Target) }
}

if ($signing) {
    Write-Host ("Signing launcher: " + $launcher)
    Invoke-SignOne -Target $launcher
} else {
    Write-Host 'Signing: skipped (set ARCODE_SIGN_THUMBPRINT or ARCODE_SIGN_PFX to sign)'
}

$zipName = "arcode-opensource-$version-win-x64.zip"
$zip     = Join-Path $release $zipName
if (Test-Path $zip) { Remove-Item -LiteralPath $zip -Force }

$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path $tar)) { $tar = (Get-Command tar.exe -ErrorAction Stop).Source }

Write-Host ("Archiving {0} -> {1}" -f $app, $zip)
Push-Location $app
try {
    & $tar -a -c -f $zip .
    if ($LASTEXITCODE -ne 0) { throw "tar failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

if ($signing) {
    $releaseExes = Get-ChildItem -LiteralPath $release -File -Filter '*.exe' | Sort-Object Name
    foreach ($exe in $releaseExes) {
        Write-Host ("Signing release exe: " + $exe.Name)
        Invoke-SignOne -Target $exe.FullName
    }
}

$files = Get-ChildItem -LiteralPath $release -File |
    Where-Object { $_.Extension -eq '.zip' -or $_.Extension -eq '.exe' } |
    Sort-Object Name

$lines = @()
foreach ($f in $files) {
    $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $lines += ("{0}  {1}" -f $hash, $f.Name)
    Write-Host ("  {0}  {1} ({2:N1} MB)" -f $hash, $f.Name, ($f.Length / 1MB))
}
Set-Content -LiteralPath (Join-Path $release 'SHA256SUMS.txt') -Value $lines -Encoding ASCII

Write-Host ("ARCHIVE: " + $zip)
