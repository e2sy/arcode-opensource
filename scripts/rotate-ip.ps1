#requires -Version 5.1
<#
.SYNOPSIS
  Diagnose Cloudflare WARP and rotate the public egress IP on Windows.

.DESCRIPTION
  Works with the Cloudflare One Client / WARP CLI and the bundled Tor binary.
  Every command prints the public IP before and after, read from
  https://www.cloudflare.com/cdn-cgi/trace.

.PARAMETER Method
  status    Show direct IP, WARP status/IP and Tor status/IP.
  fix-warp  Repair WARP stuck on "Connecting... 26%" or CF_HAPPY_EYEBALLS_MITM_FAILURE:
            switch to proxy mode on 127.0.0.1:40000, force MASQUE, reconnect;
            fall back to WireGuard if MASQUE still fails.
  warp      Disconnect and reconnect WARP (same registration, new edge/exit).
  warp-new  Delete the consumer registration and register a fresh WARP identity.
  warp-flip Flip the tunnel protocol (MASQUE <-> WireGuard) and reconnect.
  tor       Start the bundled Tor if needed, send SIGNAL NEWNYM, verify the new exit.
  auto      Try warp -> fix-warp -> tor and stop at the first method that connects.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method status
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method fix-warp
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method warp
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method tor
#>
[CmdletBinding()]
param(
  [ValidateSet('status', 'fix-warp', 'warp', 'warp-new', 'warp-flip', 'tor', 'auto')]
  [string]$Method = 'status',
  [int]$WarpPort = 40000,
  [int]$TorSocksPort = 9150,
  [int]$TorControlPort = 9151,
  [int]$TimeoutSec = 45,
  [string]$WarpCli = '',
  [string]$CurlExe = 'curl.exe',
  [string]$TraceUrl = 'https://www.cloudflare.com/cdn-cgi/trace',
  [switch]$NoStartTor
)

$ErrorActionPreference = 'Continue'
$script:RepoRoot = Split-Path -Parent $PSScriptRoot

function Write-Step {
  param([string]$Message)
  Write-Host ('[rotate-ip] ' + $Message)
}

function Resolve-WarpCli {
  if ($WarpCli -and (Test-Path -LiteralPath $WarpCli)) { return $WarpCli }
  $cmd = Get-Command 'warp-cli.exe' -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @()
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Cloudflare\Cloudflare WARP\warp-cli.exe') }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Cloudflare\Cloudflare WARP\warp-cli.exe') }
  $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Cloudflare\Cloudflare WARP\warp-cli.exe')
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  return $null
}

function Invoke-Warp {
  param(
    [string[]]$Arguments,
    [switch]$IgnoreFailure
  )
  $exe = Resolve-WarpCli
  if (-not $exe) {
    throw 'warp-cli.exe not found. Install Cloudflare WARP or pass -WarpCli <path>.'
  }
  $output = (& $exe @Arguments 2>&1 | Out-String).Trim()
  $code = $LASTEXITCODE
  if ($code -ne 0 -and -not $IgnoreFailure) {
    throw ('warp-cli ' + ($Arguments -join ' ') + ' failed (exit ' + $code + '): ' + $output)
  }
  return $output
}

function Test-TcpPort {
  param(
    [string]$TargetHost = '127.0.0.1',
    [int]$Port
  )
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $client.BeginConnect($TargetHost, $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(400, $false)) { return $false }
    $client.EndConnect($iar)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Invoke-Trace {
  param([string]$SocksProxy = '')
  $curl = $CurlExe
  if (-not (Test-Path -LiteralPath $curl)) {
    $cmd = Get-Command $CurlExe -ErrorAction SilentlyContinue
    if (-not $cmd) { throw ('curl not found: ' + $CurlExe) }
    $curl = $cmd.Source
  }
  $curlArgs = @('-s', '--max-time', '12')
  if ($SocksProxy) { $curlArgs += @('--socks5-hostname', $SocksProxy) }
  $curlArgs += $TraceUrl
  $lines = & $curl @curlArgs 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $lines) { return $null }
  $map = @{}
  foreach ($line in $lines) {
    if ($line -match '^([A-Za-z0-9_]+)=(.*)$') { $map[$matches[1]] = $matches[2].Trim() }
  }
  if (-not $map.ContainsKey('ip')) { return $null }
  $warpValue = ''
  if ($map.ContainsKey('warp')) { $warpValue = $map['warp'] }
  $coloValue = ''
  if ($map.ContainsKey('colo')) { $coloValue = $map['colo'] }
  $locValue = ''
  if ($map.ContainsKey('loc')) { $locValue = $map['loc'] }
  return [pscustomobject]@{
    Ip         = $map['ip']
    Warp       = $warpValue
    Colo       = $coloValue
    Loc        = $locValue
    SocksProxy = $SocksProxy
  }
}

function Get-WarpStatus {
  $exe = Resolve-WarpCli
  if (-not $exe) { return 'warp-cli missing' }
  $out = (& $exe status 2>&1 | Out-String).Trim()
  if ($out -match '(?m)^Status update:\s*(.+)$') { return $matches[1].Trim() }
  return $out
}

function Get-WarpProtocol {
  $out = Invoke-Warp -Arguments @('settings') -IgnoreFailure
  if ($out -match '(?i)WARP tunnel protocol:\s*(\w+)') { return $matches[1] }
  return 'MASQUE'
}

function Wait-WarpConnected {
  param([int]$Seconds = 0)
  if ($Seconds -le 0) { $Seconds = $TimeoutSec }
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $status = Get-WarpStatus
    if ($status -match '(?i)^Connected') {
      Start-Sleep -Milliseconds 900
      return $true
    }
    Start-Sleep -Milliseconds 800
  }
  return $false
}

function Wait-WarpTrace {
  param([int]$Seconds = 0)
  if ($Seconds -le 0) { $Seconds = [Math]::Min(25, $TimeoutSec) }
  $deadline = (Get-Date).AddSeconds($Seconds)
  do {
    $trace = Invoke-Trace -SocksProxy ('127.0.0.1:' + $WarpPort)
    if ($trace) { return $trace }
    Start-Sleep -Milliseconds 1000
  } while ((Get-Date) -lt $deadline)
  return $null
}

function Get-ConnectedWarpTrace {
  $trace = Invoke-Trace -SocksProxy ('127.0.0.1:' + $WarpPort)
  if ($trace) { return $trace }
  $direct = Invoke-Trace
  if ($direct -and $direct.Warp -eq 'on') { return $direct }
  return $null
}

function Restart-WarpTunnel {
  Invoke-Warp -Arguments @('disconnect') -IgnoreFailure | Out-Null
  Start-Sleep -Milliseconds 900
  Invoke-Warp -Arguments @('connect') | Out-Null
  if (-not (Wait-WarpConnected)) { return $false }
  Start-Sleep -Milliseconds 900
  return $true
}

function Set-WarpProxyMode {
  Invoke-Warp -Arguments @('mode', 'proxy') | Out-Null
  Invoke-Warp -Arguments @('proxy', 'port', [string]$WarpPort) | Out-Null
  Invoke-Warp -Arguments @('tunnel', 'endpoint', 'reset') -IgnoreFailure | Out-Null
}

function Show-Status {
  $exe = Resolve-WarpCli
  if ($exe) {
    Write-Step ('WARP CLI: ' + $exe)
    Write-Step ('WARP status: ' + (Get-WarpStatus))
    Write-Step ('WARP protocol: ' + (Get-WarpProtocol))
  } else {
    Write-Step 'WARP CLI: not found'
  }

  $direct = Invoke-Trace
  if ($direct) {
    Write-Step ('Direct: ip=' + $direct.Ip + ' warp=' + $direct.Warp + ' colo=' + $direct.Colo + ' loc=' + $direct.Loc)
  } else {
    Write-Step 'Direct: trace failed'
  }

  $warpTrace = Invoke-Trace -SocksProxy ('127.0.0.1:' + $WarpPort)
  if ($warpTrace) {
    Write-Step ('WARP proxy socks5h://127.0.0.1:' + $WarpPort + ': ip=' + $warpTrace.Ip + ' warp=' + $warpTrace.Warp + ' colo=' + $warpTrace.Colo)
  } else {
    Write-Step ('WARP proxy socks5h://127.0.0.1:' + $WarpPort + ': no trace (not in proxy mode or port closed)')
  }

  $torUp = Test-TcpPort -Port $TorSocksPort
  if ($torUp) {
    $torTrace = Invoke-Trace -SocksProxy ('127.0.0.1:' + $TorSocksPort)
    if ($torTrace) {
      Write-Step ('Tor socks5h://127.0.0.1:' + $TorSocksPort + ': ip=' + $torTrace.Ip + ' colo=' + $torTrace.Colo + ' loc=' + $torTrace.Loc)
    } else {
      Write-Step ('Tor socks5h://127.0.0.1:' + $TorSocksPort + ': port open, trace failed')
    }
  } else {
    Write-Step ('Tor socks5h://127.0.0.1:' + $TorSocksPort + ': not running')
  }
}

function Invoke-WarpFix {
  if (-not (Resolve-WarpCli)) {
    throw 'warp-cli.exe not found. Install Cloudflare WARP first.'
  }
  Write-Step ('WARP status before: ' + (Get-WarpStatus))
  Set-WarpProxyMode
  Invoke-Warp -Arguments @('tunnel', 'protocol', 'set', 'MASQUE') | Out-Null
  Write-Step ('Reconnecting WARP in proxy mode on 127.0.0.1:' + $WarpPort + ' with MASQUE...')
  Invoke-Warp -Arguments @('disconnect') -IgnoreFailure | Out-Null
  Start-Sleep -Milliseconds 900
  Invoke-Warp -Arguments @('connect') | Out-Null
  $connected = Wait-WarpConnected
  $trace = $null
  if ($connected) { $trace = Wait-WarpTrace }

  if ($trace -and $trace.Warp -eq 'on') {
    Write-Step ('WARP fixed: status=Connected protocol=MASQUE ip=' + $trace.Ip + ' colo=' + $trace.Colo + ' warp=' + $trace.Warp)
    return
  }

  Write-Step ('MASQUE did not pass traffic (status: ' + (Get-WarpStatus) + '). Trying WireGuard...')
  Invoke-Warp -Arguments @('tunnel', 'protocol', 'set', 'WireGuard') -IgnoreFailure | Out-Null
  Invoke-Warp -Arguments @('disconnect') -IgnoreFailure | Out-Null
  Start-Sleep -Milliseconds 900
  Invoke-Warp -Arguments @('connect') | Out-Null
  $connected2 = Wait-WarpConnected
  $trace2 = $null
  if ($connected2) { $trace2 = Wait-WarpTrace }

  if ($trace2 -and $trace2.Warp -eq 'on') {
    Write-Step ('WARP fixed: status=Connected protocol=WireGuard ip=' + $trace2.Ip + ' colo=' + $trace2.Colo + ' warp=' + $trace2.Warp)
    return
  }

  throw ('WARP still cannot pass traffic (status: ' + (Get-WarpStatus) + '). Exclude Arcode/WARP from HTTPS/TLS scanning, allow UDP 2408/500/1701/4500 and TCP 443/80, then rerun -Method fix-warp. See docs/IP-ROTATION.md.')
}

function Invoke-WarpRotate {
  if (-not (Resolve-WarpCli)) {
    throw 'warp-cli.exe not found. Install Cloudflare WARP first.'
  }
  $before = Get-ConnectedWarpTrace
  if ($before) { Write-Step ('Before: ' + $before.Ip + ' (warp=' + $before.Warp + ')') } else { Write-Step 'Before: unavailable' }
  if (-not (Restart-WarpTunnel)) {
    throw ('WARP did not reconnect within ' + $TimeoutSec + 's. Run -Method fix-warp.')
  }
  $after = Get-ConnectedWarpTrace
  if (-not $after) {
    throw ('WARP is connected but the trace did not pass. Run -Method fix-warp.')
  }
  Write-Step ('After:  ' + $after.Ip + ' (warp=' + $after.Warp + ', colo=' + $after.Colo + ')')
  if ($before -and $before.Ip -eq $after.Ip) {
    Write-Step 'Same IP returned. Try -Method warp-flip or -Method warp-new for a different identity.'
  } else {
    Write-Step 'IP changed.'
  }
}

function Invoke-WarpNewIdentity {
  if (-not (Resolve-WarpCli)) {
    throw 'warp-cli.exe not found. Install Cloudflare WARP first.'
  }
  $before = Get-ConnectedWarpTrace
  if ($before) { Write-Step ('Before: ' + $before.Ip + ' (warp=' + $before.Warp + ')') } else { Write-Step 'Before: unavailable' }
  Write-Step 'Deleting the current WARP registration...'
  Invoke-Warp -Arguments @('disconnect') -IgnoreFailure | Out-Null
  Invoke-Warp -Arguments @('registration', 'delete') | Out-Null
  Write-Step 'Registering a fresh WARP identity...'
  Invoke-Warp -Arguments @('registration', 'new') | Out-Null
  Invoke-Warp -Arguments @('connect') | Out-Null
  if (-not (Wait-WarpConnected)) {
    throw ('New WARP registration did not connect within ' + $TimeoutSec + 's. Run -Method fix-warp.')
  }
  $after = Get-ConnectedWarpTrace
  if (-not $after) {
    throw 'New WARP registration connected but the trace did not pass. Run -Method fix-warp.'
  }
  Write-Step ('After:  ' + $after.Ip + ' (warp=' + $after.Warp + ', colo=' + $after.Colo + ')')
  Write-Step 'New WARP identity active.'
}

function Invoke-WarpFlip {
  if (-not (Resolve-WarpCli)) {
    throw 'warp-cli.exe not found. Install Cloudflare WARP first.'
  }
  $protocol = Get-WarpProtocol
  $next = 'MASQUE'
  if ($protocol -ieq 'MASQUE') { $next = 'WireGuard' }
  $before = Get-ConnectedWarpTrace
  if ($before) { Write-Step ('Before: ' + $before.Ip + ' (warp=' + $before.Warp + ')') } else { Write-Step 'Before: unavailable' }
  Write-Step ('Protocol: ' + $protocol + ' -> ' + $next)
  Invoke-Warp -Arguments @('tunnel', 'protocol', 'set', $next) | Out-Null
  if (-not (Restart-WarpTunnel)) {
    Write-Step ('Protocol ' + $next + ' did not connect. Restoring ' + $protocol + '...')
    Invoke-Warp -Arguments @('tunnel', 'protocol', 'set', $protocol) -IgnoreFailure | Out-Null
    Restart-WarpTunnel | Out-Null
    throw ('WARP could not connect with ' + $next + '; restored ' + $protocol + '.')
  }
  $after = Get-ConnectedWarpTrace
  if (-not $after) {
    Write-Step ('Protocol ' + $next + ' connected but no trace passed. Restoring ' + $protocol + '...')
    Invoke-Warp -Arguments @('tunnel', 'protocol', 'set', $protocol) -IgnoreFailure | Out-Null
    Restart-WarpTunnel | Out-Null
    throw ('WARP could not pass traffic with ' + $next + '; restored ' + $protocol + '.')
  }
  Write-Step ('After:  ' + $after.Ip + ' (warp=' + $after.Warp + ', colo=' + $after.Colo + ')')
  if ($before -and $before.Ip -eq $after.Ip) {
    Write-Step 'Same IP returned. Run -Method warp-new for a different registration.'
  } else {
    Write-Step 'IP changed.'
  }
}

function Write-Utf8NoBom {
  param([string]$Path, [string]$Text)
  $enc = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Text, $enc)
}

function Get-TorPaths {
  $torHome = Join-Path $env:LOCALAPPDATA 'arcode-rotate\tor'
  $torExe = Join-Path $script:RepoRoot 'app\deps\tor\tor.exe'
  if (-not (Test-Path -LiteralPath $torExe)) {
    $cmd = Get-Command 'tor.exe' -ErrorAction SilentlyContinue
    if ($cmd) { $torExe = $cmd.Source } else { $torExe = $null }
  }
  $geoIp = Join-Path $script:RepoRoot 'app\deps\tor\geoip'
  if (-not (Test-Path -LiteralPath $geoIp)) { $geoIp = $null }
  $dataDir = Join-Path $torHome 'data'
  return [pscustomobject]@{
    Home    = $torHome
    Exe     = $torExe
    GeoIp   = $geoIp
    Data    = $dataDir
    Rc      = (Join-Path $torHome 'torrc')
    Cookie  = (Join-Path $dataDir 'control_auth_cookie')
    Log     = (Join-Path $torHome 'tor.log')
    OutLog  = (Join-Path $torHome 'tor.out.log')
    ErrLog  = (Join-Path $torHome 'tor.err.log')
  }
}

function Start-TorIfNeeded {
  $socksUp = Test-TcpPort -Port $TorSocksPort
  $controlUp = Test-TcpPort -Port $TorControlPort
  if ($socksUp -and $controlUp) { return 'already running' }
  if ($socksUp -and -not $controlUp) {
    throw ('A Tor SOCKS listener is on port ' + $TorSocksPort + ' but control port ' + $TorControlPort + ' is closed. Enable CookieAuthentication + ControlPort in Tor or stop the other instance.')
  }
  if ($NoStartTor) { throw 'Tor is not running and -NoStartTor was set.' }

  $paths = Get-TorPaths
  if (-not $paths.Exe) {
    throw 'tor.exe not found. The Windows app bundles it at app\deps\tor\tor.exe; install Tor or restore that folder.'
  }
  New-Item -ItemType Directory -Force -Path $paths.Home, $paths.Data | Out-Null
  $lines = @(
    ('SocksPort 127.0.0.1:' + $TorSocksPort),
    ('ControlPort 127.0.0.1:' + $TorControlPort),
    'CookieAuthentication 1',
    ('DataDirectory "' + $paths.Data + '"'),
    ('Log notice file "' + $paths.Log + '"'),
    'ClientOnly 1',
    'AvoidDiskWrites 1'
  )
  if ($paths.GeoIp) { $lines += ('GeoIPFile "' + $paths.GeoIp + '"') }
  Write-Utf8NoBom -Path $paths.Rc -Text (($lines -join "`r`n") + "`r`n")

  Write-Step ('Starting bundled Tor (' + $paths.Exe + ')...')
  $proc = Start-Process -FilePath $paths.Exe -ArgumentList @('-f', $paths.Rc) -WindowStyle Hidden -PassThru -RedirectStandardOutput $paths.OutLog -RedirectStandardError $paths.ErrLog
  $waitSec = [Math]::Max($TimeoutSec, 40)
  $deadline = (Get-Date).AddSeconds($waitSec)
  while ((Get-Date) -lt $deadline) {
    if ($proc.HasExited) {
      throw ('tor.exe exited early (code ' + $proc.ExitCode + '). See ' + $paths.ErrLog + ' or ' + $paths.Log)
    }
    if ((Test-TcpPort -Port $TorSocksPort) -and (Test-Path -LiteralPath $paths.Log)) {
      $text = Get-Content -LiteralPath $paths.Log -Raw -ErrorAction SilentlyContinue
      if ($text -and $text -match 'Bootstrapped 100%') { return 'started' }
    }
    Start-Sleep -Seconds 1
  }
  throw ('Tor did not bootstrap within ' + $waitSec + 's. See ' + $paths.Log + ' or ' + $paths.ErrLog)
}

function Send-TorNewNym {
  $paths = Get-TorPaths
  $candidates = @(
    $paths.Cookie,
    (Join-Path $env:USERPROFILE '.local\share\opencode\tor\tordata\control_auth_cookie')
  )
  $cookie = $null
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath $c) { $cookie = $c; break }
  }
  if (-not $cookie) {
    throw 'Tor control auth cookie not found. Use CookieAuthentication 1 in torrc and restart Tor.'
  }
  $bytes = [System.IO.File]::ReadAllBytes($cookie)
  $hex = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $client.Connect('127.0.0.1', $TorControlPort)
    $stream = $client.GetStream()
    $writer = New-Object System.IO.StreamWriter($stream, [System.Text.Encoding]::ASCII)
    $writer.NewLine = "`r`n"
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII)
    $writer.WriteLine('AUTHENTICATE ' + $hex)
    $writer.Flush()
    $resp = $reader.ReadLine()
    if ($resp -notmatch '^250') { throw ('Tor AUTHENTICATE failed: ' + $resp) }
    $writer.WriteLine('SIGNAL NEWNYM')
    $writer.Flush()
    $resp = $reader.ReadLine()
    if ($resp -notmatch '^250') { throw ('Tor SIGNAL NEWNYM failed: ' + $resp) }
    $writer.WriteLine('QUIT')
    $writer.Flush()
  } finally {
    $client.Close()
  }
}

function Invoke-TorRotate {
  $state = Start-TorIfNeeded
  Write-Step ('Tor: ' + $state)
  $before = Invoke-Trace -SocksProxy ('127.0.0.1:' + $TorSocksPort)
  if ($before) { Write-Step ('Before: ' + $before.Ip + ' (' + $before.Colo + ', ' + $before.Loc + ')') } else { Write-Step 'Before: unavailable' }
  Send-TorNewNym
  Write-Step 'Sent SIGNAL NEWNYM; waiting for a fresh circuit...'
  Start-Sleep -Seconds 2
  $after = $null
  for ($i = 0; $i -lt 6 -and -not $after; $i++) {
    $after = Invoke-Trace -SocksProxy ('127.0.0.1:' + $TorSocksPort)
    if (-not $after) { Start-Sleep -Seconds 2 }
  }
  if (-not $after) { throw 'Tor circuit did not come up after NEWNYM.' }
  Write-Step ('After:  ' + $after.Ip + ' (' + $after.Colo + ', ' + $after.Loc + ')')
  if ($before -and $before.Ip -eq $after.Ip) {
    Write-Step 'Exit node reused. Run -Method tor again after a few seconds.'
  } else {
    Write-Step 'IP changed.'
  }
}

function Invoke-Auto {
  try {
    Invoke-WarpRotate
    return
  } catch {
    Write-Step ('WARP reconnect: ' + $_.Exception.Message)
  }
  try {
    Invoke-WarpFix
    $t = Wait-WarpTrace
    if ($t) { Write-Step ('Active WARP IP: ' + $t.Ip); return }
  } catch {
    Write-Step ('WARP fix: ' + $_.Exception.Message)
  }
  try {
    Invoke-TorRotate
    return
  } catch {
    Write-Step ('Tor: ' + $_.Exception.Message)
  }
  throw 'No rotation method succeeded. Run -Method status for diagnostics.'
}

switch ($Method) {
  'status'    { Show-Status }
  'fix-warp'  { Invoke-WarpFix }
  'warp'      { Invoke-WarpRotate }
  'warp-new'  { Invoke-WarpNewIdentity }
  'warp-flip' { Invoke-WarpFlip }
  'tor'       { Invoke-TorRotate }
  'auto'      { Invoke-Auto }
}
