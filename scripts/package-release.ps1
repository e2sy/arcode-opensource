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
    [string]$Root = '',
    [string]$InstallerExe = ''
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

$versionFile = Join-Path $app 'VERSION'
if (-not (Test-Path -LiteralPath $versionFile)) { throw "version file missing: $versionFile" }
$version = (Get-Content -LiteralPath $versionFile -Raw).Trim()
if ([string]::IsNullOrWhiteSpace($version)) { throw "version file is empty: $versionFile" }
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

$produced = [System.Collections.Generic.List[System.IO.FileInfo]]::new()
$produced.Add((Get-Item -LiteralPath $zip))

if (-not [string]::IsNullOrWhiteSpace($InstallerExe)) {
    if (-not (Test-Path -LiteralPath $InstallerExe)) { throw "installer artifact missing: $InstallerExe" }
    $installerItem = Get-Item -LiteralPath $InstallerExe
    if ($signing) {
        Write-Host ("Signing release exe: " + $installerItem.Name)
        Invoke-SignOne -Target $installerItem.FullName
    }
    $produced.Add($installerItem)
}

# Merge instead of overwrite: a Windows and a Linux run can both feed the file.
$sumsPath = Join-Path $release 'SHA256SUMS.txt'
$producedNames = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
foreach ($f in $produced) { [void]$producedNames.Add($f.Name) }

$merged = [System.Collections.Generic.List[string]]::new()
if (Test-Path -LiteralPath $sumsPath) {
    foreach ($rawLine in (Get-Content -LiteralPath $sumsPath)) {
        $line = $rawLine.TrimEnd("`r")
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $sep = $line.LastIndexOf('  ')
        $existingName = if ($sep -ge 0) { $line.Substring($sep + 2) } else { '' }
        if ($existingName -and $producedNames.Contains($existingName)) { continue }
        $merged.Add($line)
    }
}

foreach ($f in ($produced | Sort-Object Name)) {
    $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $merged.Add(("{0}  {1}" -f $hash, $f.Name))
    Write-Host ("  {0}  {1} ({2:N1} MB)" -f $hash, $f.Name, ($f.Length / 1MB))
}

$sorted = $merged | Sort-Object {
    $sep = $_.LastIndexOf('  ')
    if ($sep -ge 0) { $_.Substring($sep + 2) } else { $_ }
}
[System.IO.File]::WriteAllText($sumsPath, (($sorted -join "`n") + "`n"), [System.Text.Encoding]::ASCII)

Write-Host ("ARCHIVE: " + $zip)
