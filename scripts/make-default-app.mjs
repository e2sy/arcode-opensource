#!/usr/bin/env node
// Make a staged Arcode tree self-explanatory.
//
// Two jobs:
//
// 1. Replace `<tree>/electron/resources/default_app.asar` with the Arcode
//    default app. Electron runs that file when the runtime is started without
//    an app path — a double-click on electron.exe, or `electron` with no
//    arguments — and the stock one shows Electron's "To run a local app"
//    welcome page, which reads as a broken install.
//
// 2. Drop RUN-ARCODE.cmd (Windows) and README-FIRST.txt at the tree root so
//    the entry point is the obvious file in the folder.
//
// No dependencies: the asar container is written directly (header pickle plus
// concatenated file bodies), the same layout @electron/asar produces.
//
// Usage:
//   node scripts/make-default-app.mjs --tree app
//   node scripts/make-default-app.mjs --tree build/linux/arcode
//   node scripts/make-default-app.mjs --tree app --check    # exit 1 if stock
//   node scripts/make-default-app.mjs --tree app --dry-run
//
// Exit codes: 0 written (or already correct), 1 check failed / not applicable,
// 2 usage error.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE_DIR = path.join(repo, 'packaging', 'default-app')
const MARKER = 'arcode-default-app'

function usage(code = 2) {
  const text = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
  const lines = text.split('\n').slice(1, 25).map((l) => l.replace(/^\/\/ ?/, ''))
  console.error(lines.join('\n').trim())
  process.exit(code)
}

const opts = { tree: '', check: false, dryRun: false, json: false }
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i]
  const next = () => {
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) {
      console.error(`make-default-app: ${arg} needs a value`)
      process.exit(2)
    }
    i += 1
    return value
  }
  switch (arg) {
    case '--tree': opts.tree = next(); break
    case '--check': opts.check = true; break
    case '--dry-run': opts.dryRun = true; break
    case '--json': opts.json = true; break
    case '-h':
    case '--help': usage(0); break
    default:
      console.error(`make-default-app: unknown argument: ${arg}`)
      process.exit(2)
  }
}
if (!opts.tree) {
  console.error('make-default-app: --tree is required')
  process.exit(2)
}

function log(...args) {
  if (!opts.json) console.log(...args)
}

function report(payload) {
  if (opts.json) console.log(JSON.stringify(payload, null, 2))
}

// --- asar container ----------------------------------------------------------

function buildAsar(entries) {
  // entries: [{ name, data: Buffer }] at the archive root
  //
  // Container layout, as Electron's archive.cc reads it:
  //   u32  @0   4                      size of the pickle header below
  //   u32  @4   headerLength + 8
  //   u32  @8   headerLength + 4
  //   u32  @12  headerLength           JSON byte length
  //   json @16  {"files":{name:{size,offset}}}, padded to 4 bytes
  //   data @16 + paddedHeaderLength
  const header = { files: {} }
  let offset = 0
  for (const entry of entries) {
    header.files[entry.name] = { size: entry.data.length, offset: String(offset) }
    offset += entry.data.length
  }
  const json = Buffer.from(JSON.stringify(header), 'utf8')
  const headerLength = json.length // stock Electron archives are unpadded
  const prefix = Buffer.alloc(16)
  prefix.writeUInt32LE(4, 0)
  prefix.writeUInt32LE(headerLength + 8, 4)
  prefix.writeUInt32LE(headerLength + 4, 8)
  prefix.writeUInt32LE(headerLength, 12)
  return Buffer.concat([prefix, json, ...entries.map((entry) => entry.data)])
}

function parseAsarHeader(buffer) {
  if (buffer.length < 16) throw new Error('archive shorter than its prefix')
  const headerLength = buffer.readUInt32LE(12)
  if (headerLength === 0 || 16 + headerLength > buffer.length) {
    throw new Error(`implausible header length: ${headerLength}`)
  }
  const json = buffer.subarray(16, 16 + headerLength).toString('utf8')
  return { header: JSON.parse(json), dataStart: 16 + headerLength }
}

function readSourceEntries() {
  const names = fs.readdirSync(SOURCE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
  for (const required of ['index.js', 'package.json']) {
    if (!names.includes(required)) {
      throw new Error(`default app source missing ${required} in ${SOURCE_DIR}`)
    }
  }
  return names.map((name) => ({ name, data: fs.readFileSync(path.join(SOURCE_DIR, name)) }))
}

// --- tree files --------------------------------------------------------------

function readmeFirst(platform) {
  if (platform === 'win') {
    return [
      'Arcode - start here',
      '===================',
      '',
      'Run arcode.exe in this folder. That is the application.',
      '',
      '  arcode.exe            <- double-click this',
      '  desktop-pkg\\          the app itself',
      '  electron\\electron.exe the runtime it uses',
      '',
      'If you start electron.exe directly, it now opens Arcode as well.',
      'Do not move the folders apart: arcode.exe expects this layout.',
      '',
      'Version is recorded in VERSION. Uninstall: remove this folder, plus',
      '%APPDATA%\\arcode-electron for settings.',
      '',
    ].join('\r\n')
  }
  return [
    'Arcode - start here',
    '===================',
    '',
    'Run ./arcode in this folder. That is the application.',
    '',
    '  arcode                <- run this',
    '  desktop-pkg/          the app itself',
    '  electron/electron     the runtime it uses',
    '',
    'If you start electron/electron directly, it now opens Arcode as well.',
    'Do not move the folders apart: ./arcode expects this layout.',
    '',
    'Version is recorded in VERSION. User state lives in',
    '$XDG_CONFIG_HOME/arcode-electron (~/.config/arcode-electron).',
    '',
  ].join('\n')
}

const RUN_CMD = [
  '@echo off',
  'rem Starts Arcode from this folder. Safe to double-click.',
  'setlocal',
  'set "ARCODE_HOME=%~dp0"',
  'if not exist "%ARCODE_HOME%arcode.exe" (',
  '  echo arcode.exe is missing next to this script.',
  '  echo Re-extract the archive, or reinstall.',
  '  pause',
  '  exit /b 78',
  ')',
  'start "" "%ARCODE_HOME%arcode.exe" %*',
  'endlocal',
  '',
].join('\r\n')

// --- main --------------------------------------------------------------------

const tree = path.resolve(opts.tree)
const electronDir = path.join(tree, 'electron')
const resourcesDir = path.join(electronDir, 'resources')
const target = path.join(resourcesDir, 'default_app.asar')
const isWindows = fs.existsSync(path.join(electronDir, 'electron.exe'))
const isLinux = !isWindows && fs.existsSync(path.join(electronDir, 'electron'))

if (!fs.existsSync(electronDir)) {
  console.error(`make-default-app: no Electron runtime in ${electronDir}`)
  report({ ok: false, tree, reason: 'no electron runtime' })
  process.exit(1)
}

const platform = isWindows ? 'win' : isLinux ? 'linux' : 'unknown'

if (opts.check) {
  if (!fs.existsSync(target)) {
    console.error(`make-default-app: default_app.asar missing in ${resourcesDir}`)
    report({ ok: false, tree, reason: 'default_app.asar missing' })
    process.exit(1)
  }
  const existing = fs.readFileSync(target).toString('latin1')
  const ours = existing.includes(MARKER)
  if (!ours) {
    console.error('make-default-app: default_app.asar is the stock Electron welcome app')
    report({ ok: false, tree, reason: 'stock default app' })
    process.exit(1)
  }
  log(`default app: ours (${platform})`)
  report({ ok: true, tree, platform, state: 'ours' })
  process.exit(0)
}

let entries
try {
  entries = readSourceEntries()
} catch (err) {
  console.error(`make-default-app: ${err.message}`)
  process.exit(1)
}
const archive = buildAsar(entries)

const writes = [
  { path: target, data: archive, mode: 0o644 },
  { path: path.join(tree, 'README-FIRST.txt'), data: Buffer.from(readmeFirst(platform), 'utf8'), mode: 0o644 },
]
if (platform === 'win') {
  writes.push({ path: path.join(tree, 'RUN-ARCODE.cmd'), data: Buffer.from(RUN_CMD, 'utf8'), mode: 0o644 })
}

for (const write of writes) {
  if (opts.dryRun) {
    log(`  would write ${path.relative(tree, write.path)} (${write.data.length} bytes)`)
    continue
  }
  fs.mkdirSync(path.dirname(write.path), { recursive: true })
  fs.writeFileSync(write.path, write.data, { mode: write.mode })
  log(`  wrote ${path.relative(tree, write.path)} (${write.data.length} bytes)`)
}

// Sanity: the archive must parse back to what we put in.
const back = fs.existsSync(target) && !opts.dryRun ? fs.readFileSync(target) : null
if (back) {
  try {
    const { header } = parseAsarHeader(back)
    const names = Object.keys(header.files || {})
    if (!names.includes('index.js') || !names.includes('package.json')) {
      throw new Error('missing index.js or package.json in header')
    }
  } catch (err) {
    console.error(`make-default-app: archive round-trip failed: ${err.message}`)
    process.exit(1)
  }
}

report({ ok: true, tree, platform, bytes: archive.length, files: entries.map((e) => e.name) })
