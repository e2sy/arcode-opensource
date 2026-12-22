#requires -Version 5.1
<#
.SYNOPSIS
    Authenticode-signs Windows binaries with signtool.

.DESCRIPTION
    Resolves signtool.exe in this order:
      1. signtool.exe on PATH
      2. the newest x64 signtool under Windows Kits\10\bin
      3. a cached copy under %LOCALAPPDATA%\arcode-signing\sdk-buildtools,
         fetched from the NuGet package Microsoft.Windows.SDK.BuildTools

    Signs every target with SHA-256 and an RFC 3161 timestamp, then runs
    `signtool verify /pa /all`.

    Credentials come from parameters or environment variables:
      -Thumbprint  / ARCODE_SIGN_THUMBPRINT    code-signing cert in the store
      -PfxPath     / ARCODE_SIGN_PFX           .pfx / .p12 file instead
      -PfxPassword / ARCODE_SIGN_PFX_PASSWORD  password for the .pfx

.PARAMETER Path
    Files or directories to sign. A directory expands to its *.exe files.
    Use -Recurse to walk subdirectories.

.PARAMETER Thumbprint
    SHA-1 thumbprint of a code-signing certificate. Default store is
    CurrentUser\My; pass -MachineStore to use LocalMachine\My.

.PARAMETER PfxPath
    Path to a .pfx/.p12 code-signing certificate instead of -Thumbprint.

.PARAMETER PfxPassword
    Password for -PfxPath. Omit for a password-less .pfx.

.PARAMETER TimestampUrl
    RFC 3161 timestamp server. Default: http://timestamp.digicert.com

.PARAMETER MachineStore
    Add /sm so signtool reads the LocalMachine store.

.PARAMETER Recurse
    Expand directories recursively.

.PARAMETER AllowUntrusted
    Treat a verify failure ("certificate chain is not trusted") as a note
    instead of an error. For local self-signed development certificates.

.PARAMETER VerifyOnly
    Skip signing; only run `signtool verify` on the targets.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 `
      -Path release\arcode-opensource-setup.exe,app\arcode.exe `
      -Thumbprint 0123456789ABCDEF0123456789ABCDEF01234567

.EXAMPLE
    $env:ARCODE_SIGN_PFX = 'C:\keys\arcode.pfx'
    $env:ARCODE_SIGN_PFX_PASSWORD = 'secret'
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 `
      -Path release -Thumbprint ''
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string[]]$Path,

    [string]$Thumbprint = $env:ARCODE_SIGN_THUMBPRINT,

    [string]$PfxPath = $env:ARCODE_SIGN_PFX,

    [string]$PfxPassword = $env:ARCODE_SIGN_PFX_PASSWORD,

    [string]$TimestampUrl = 'http://timestamp.digicert.com',

    [switch]$MachineStore,

    [switch]$Recurse,

    [switch]$AllowUntrusted,

    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

function Find-SignTool {
    $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $kit = Join-Path $env:ProgramFiles 'Windows Kits'
    $kitX86 = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits'
    foreach ($root in @($kitX86, $kit)) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        $hit = Get-ChildItem -LiteralPath $root -Recurse -Filter 'signtool.exe' -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
            Sort-Object FullName -Descending |
            Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }
    return $null
}

function Install-SignTool {
    $cache = Join-Path $env:LOCALAPPDATA 'arcode-signing\sdk-buildtools'
    $cached = $null
    if (Test-Path -LiteralPath $cache) {
        $cached = Get-ChildItem -LiteralPath $cache -Recurse -Filter 'signtool.exe' -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
            Sort-Object FullName -Descending |
            Select-Object -First 1
    }
    if ($cached) { return $cached.FullName }

    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    $indexUrl = 'https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.buildtools/index.json'
    $index = Invoke-RestMethod -Uri $indexUrl -TimeoutSec 60
    $version = $index.versions | Where-Object { $_ -notmatch '-' } | Select-Object -Last 1
    if (-not $version) { throw 'could not resolve Microsoft.Windows.SDK.BuildTools version' }

    $url = "https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.buildtools/$version/microsoft.windows.sdk.buildtools.$version.nupkg"
    $tmp = Join-Path $env:TEMP ("sdk-buildtools-" + $version + ".zip")
    Write-Host ("  fetching signtool from NuGet: Microsoft.Windows.SDK.BuildTools " + $version)
    Invoke-WebRequest -Uri $url -OutFile $tmp -TimeoutSec 900 -UseBasicParsing
    New-Item -ItemType Directory -Force -Path $cache | Out-Null
    Expand-Archive -LiteralPath $tmp -DestinationPath $cache -Force
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue

    $hit = Get-ChildItem -LiteralPath $cache -Recurse -Filter 'signtool.exe' -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
        Sort-Object FullName -Descending |
        Select-Object -First 1
    if (-not $hit) { throw 'signtool.exe was not found inside the BuildTools package' }
    return $hit.FullName
}

function Resolve-Targets {
    param([string[]]$Items, [bool]$Walk)

    $found = New-Object System.Collections.Generic.List[string]
    foreach ($item in $Items) {
        if ([string]::IsNullOrWhiteSpace($item)) { continue }
        if (Test-Path -LiteralPath $item -PathType Container) {
            $gciArgs = @{ LiteralPath = $item; Filter = '*.exe'; File = $true; ErrorAction = 'Stop' }
            if ($Walk) { $gciArgs['Recurse'] = $true }
            $exes = Get-ChildItem @gciArgs
            foreach ($exe in $exes) { $found.Add($exe.FullName) }
        } elseif (Test-Path -LiteralPath $item -PathType Leaf) {
            $found.Add((Resolve-Path -LiteralPath $item).Path)
        } else {
            throw "sign target not found: $item"
        }
    }
    return @($found | Sort-Object -Unique)
}

$targets = Resolve-Targets -Items $Path -Walk:$Recurse
if ($targets.Count -eq 0) { throw 'no .exe targets found' }

$signtool = Find-SignTool
if (-not $signtool) { $signtool = Install-SignTool }
Write-Host ("signtool: " + $signtool)

$credArgs = @()
if (-not $VerifyOnly) {
    if (-not [string]::IsNullOrWhiteSpace($Thumbprint)) {
        $credArgs += @('/sha1', $Thumbprint.ToUpperInvariant())
        if ($MachineStore) { $credArgs += '/sm' }
    } elseif (-not [string]::IsNullOrWhiteSpace($PfxPath)) {
        if (-not (Test-Path -LiteralPath $PfxPath)) { throw "pfx not found: $PfxPath" }
        $credArgs += @('/f', (Resolve-Path -LiteralPath $PfxPath).Path)
        if (-not [string]::IsNullOrWhiteSpace($PfxPassword)) { $credArgs += @('/p', $PfxPassword) }
    } else {
        throw 'no certificate: pass -Thumbprint or -PfxPath (or set ARCODE_SIGN_THUMBPRINT / ARCODE_SIGN_PFX)'
    }
}

$failed = New-Object System.Collections.Generic.List[string]

# Windows PowerShell 5.1 turns native-command stderr into a terminating error
# when $ErrorActionPreference is Stop, and signtool writes failures to stderr.
# Call it with Continue so exit codes and messages can be handled here.
function Invoke-SignTool {
    param([string[]]$ToolArgs)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $signtool @ToolArgs 2>&1 | ForEach-Object { $_.ToString() }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev
    }
    return New-Object PSObject -Property @{ Output = @($out); ExitCode = $code }
}

foreach ($file in $targets) {
    $name = Split-Path -Leaf $file
    if (-not $VerifyOnly) {
        Write-Host ("[sign] " + $name)
        $signArgs = @('sign', '/fd', 'SHA256', '/td', 'SHA256', '/tr', $TimestampUrl) + $credArgs + @('/v', $file)
        $sign = Invoke-SignTool -ToolArgs $signArgs
        $sign.Output | ForEach-Object { Write-Host ("  " + $_) }
        if ($sign.ExitCode -ne 0) {
            Write-Host ("  sign failed, exit " + $sign.ExitCode)
            $failed.Add($name)
            continue
        }
    }

    Write-Host ("[verify] " + $name)
    $verifyArgs = @('verify', '/pa', '/all', '/v', $file)
    $verify = Invoke-SignTool -ToolArgs $verifyArgs
    if ($verify.ExitCode -eq 0) {
        $verify.Output | Select-Object -Last 4 | ForEach-Object { Write-Host ("  " + $_) }
    } elseif ($AllowUntrusted) {
        Write-Host ("  signature present; chain not trusted on this machine (local/dev certificate)")
        $verify.Output | Where-Object { $_ -match 'Issued to|Signing Certificate Hash|Hash of file' } |
            Select-Object -First 3 | ForEach-Object { Write-Host ("  " + $_) }
    } else {
        $verify.Output | ForEach-Object { Write-Host ("  " + $_) }
        $failed.Add($name)
    }
}

if ($failed.Count -gt 0) {
    Write-Host ("SIGN: FAILED (" + ($failed -join ', ') + ")")
    exit 1
}
Write-Host ("SIGN: OK (" + $targets.Count + " file(s))")
exit 0
