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
