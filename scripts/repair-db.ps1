#requires -Version 5.1
<#
.SYNOPSIS
  Inspect and repair the Arcode / OpenCode local database after the
  "Database is not empty and has no session table" startup crash.

.DESCRIPTION
  A newer engine migrates its database to the session_v2 schema. An older
  bundled engine that only knows the legacy session table then exits on start.
  This helper checks which session table exists and can move the database files
  into a timestamped backup folder so the next launch creates a fresh database.

.PARAMETER Action
  check   Show database files, sizes, schema summary and running Arcode processes.
  backup  Copy the database files (and WAL/SHM) into db-backup-<stamp>.
  reset   Move the database files (and WAL/SHM) into db-backup-<stamp>.
          Close Arcode first. Reopen Arcode afterwards to create fresh files.

.PARAMETER DataDir
  Folder holding opencode.db and opencode-local.db.
  Default: %USERPROFILE%\.local\share\opencode

.PARAMETER Force
  Allow backup/reset even when an Arcode process still looks active.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\repair-db.ps1 -Action check
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\repair-db.ps1 -Action reset
#>
[CmdletBinding()]
param(
  [ValidateSet('check', 'backup', 'reset')]
  [string]$Action = 'check',
  [string]$DataDir = '',
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$script:DbFiles = @(
  'opencode.db', 'opencode.db-wal', 'opencode.db-shm',
  'opencode-local.db', 'opencode-local.db-wal', 'opencode-local.db-shm'
)

if (-not $DataDir) { $DataDir = Join-Path $env:USERPROFILE '.local\share\opencode' }
if (-not (Test-Path -LiteralPath $DataDir)) {
  throw ('Data folder not found: ' + $DataDir)
}

function Get-ArcodeProcesses {
  $names = "Name='arcode.exe' OR Name='electron.exe' OR Name='opencode-cli.exe'"
  $all = Get-CimInstance Win32_Process -Filter $names -ErrorAction SilentlyContinue
  $hits = @()
  foreach ($p in $all) {
    $exePath = ''
    if ($p.ExecutablePath) { $exePath = $p.ExecutablePath }
    if ($exePath -match '(?i)arcode') {
      $hits += $p
    }
  }
  return $hits
}

function Get-DbSchemaSummary {
  param([string]$Path)
  $node = Get-Command 'node' -ErrorAction SilentlyContinue
  if (-not $node) { return 'node not found (schema check skipped)' }
  $code = @'
const { DatabaseSync } = require('node:sqlite');
try {
  const db = new DatabaseSync(process.argv[1], { readOnly: true });
  const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session','session_v2')").all().map(r => r.name);
  const n = db.prepare("SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().c;
  console.log((t.length ? t.join('+') : 'none') + ' | tables=' + n);
  db.close();
} catch (e) { console.log('unreadable: ' + e.message); }
'@
  $out = (& $node.Source -e $code $Path 2>$null | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or -not $out) { return 'unreadable' }
  return $out
}

function Show-Check {
  Write-Host ('[repair-db] Data folder: ' + $DataDir)
  $found = 0
  foreach ($name in $script:DbFiles) {
    $path = Join-Path $DataDir $name
    if (-not (Test-Path -LiteralPath $path)) {
      Write-Host ('  ' + $name + ': missing')
      continue
    }
    $found++
    $item = Get-Item -LiteralPath $path
    if ($name -match '\.db$') {
      $schema = Get-DbSchemaSummary -Path $path
      Write-Host ('  ' + $name + ': ' + $item.Length + ' bytes, modified ' + $item.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss') + ' | ' + $schema)
    } else {
      Write-Host ('  ' + $name + ': ' + $item.Length + ' bytes, modified ' + $item.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))
    }
  }
  if ($found -eq 0) { Write-Host '  no database files present' }

  $procs = @(Get-ArcodeProcesses)
  Write-Host ('[repair-db] Running Arcode processes: ' + $procs.Count)
  foreach ($p in $procs) {
    Write-Host ('  pid ' + $p.ProcessId + ' ' + $p.Name + ' ' + $p.ExecutablePath)
  }

  $hasV2 = $false
  $hasV1 = $false
  foreach ($name in @('opencode.db', 'opencode-local.db')) {
    $path = Join-Path $DataDir $name
    if (-not (Test-Path -LiteralPath $path)) { continue }
    $schema = Get-DbSchemaSummary -Path $path
    if ($schema -match 'session_v2') { $hasV2 = $true }
    if ($schema -match '(^|\+)session(\+|$)') { $hasV1 = $true }
  }
  if ($hasV2 -and -not $hasV1) {
    Write-Host '[repair-db] Legacy session table is absent. If the app crashes at startup with "Database is not empty and has no session table":'
    Write-Host '  close Arcode, then run: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\repair-db.ps1 -Action reset'
    Write-Host '  The old files are moved to db-backup-<timestamp> and a fresh database is created on next launch.'
  }
}

function Get-BackupDir {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $dir = Join-Path $DataDir ('db-backup-' + $stamp)
  $suffix = 1
  while (Test-Path -LiteralPath $dir) {
    $suffix++
    $dir = Join-Path $DataDir ('db-backup-' + $stamp + '-' + $suffix)
  }
  return $dir
}

function Assert-NoArcodeProcesses {
  $procs = @(Get-ArcodeProcesses)
  if ($procs.Count -gt 0 -and -not $Force) {
    $pids = ($procs | ForEach-Object { $_.ProcessId }) -join ', '
    throw ('Arcode/OpenCode engine is still running (pid ' + $pids + '). Close it first, or pass -Force.')
  }
}

function Invoke-Backup {
  Assert-NoArcodeProcesses
  $backupDir = Get-BackupDir
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
  $copied = 0
  foreach ($name in $script:DbFiles) {
    $src = Join-Path $DataDir $name
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $backupDir $name) -Force
      $copied++
    }
  }
  if ($copied -eq 0) {
    Remove-Item -LiteralPath $backupDir -Force -ErrorAction SilentlyContinue
    Write-Host '[repair-db] No database files to back up.'
    return
  }
  Write-Host ('[repair-db] Backed up ' + $copied + ' file(s) to ' + $backupDir)
}

function Invoke-Reset {
  Assert-NoArcodeProcesses
  $backupDir = Get-BackupDir
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
  $moved = 0
  foreach ($name in $script:DbFiles) {
    $src = Join-Path $DataDir $name
    if (Test-Path -LiteralPath $src) {
      Move-Item -LiteralPath $src -Destination (Join-Path $backupDir $name) -Force
      $moved++
    }
  }
  if ($moved -eq 0) {
    Remove-Item -LiteralPath $backupDir -Force -ErrorAction SilentlyContinue
    Write-Host '[repair-db] No database files to move. Nothing changed.'
    return
  }
  Write-Host ('[repair-db] Moved ' + $moved + ' file(s) to ' + $backupDir)
  Write-Host '[repair-db] Start Arcode again. It creates a fresh database matching its bundled engine.'
  Write-Host '[repair-db] To restore the old data, close Arcode and copy the files back from the backup folder.'
}

switch ($Action) {
  'check'  { Show-Check }
  'backup' { Invoke-Backup }
  'reset'  { Invoke-Reset }
}
