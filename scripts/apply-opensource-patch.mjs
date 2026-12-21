#!/usr/bin/env node
// Arcode Open Source — license gate removal patch.
//
// The licensed build shipped a home-grown license gate in the Electron main
// bundle (startup gate + license IPC handlers). This script neutralises the
// gate at its two entry points and folds the version-locked "private build"
// checks into unconditional flags so the app never depends on the 2027.x
// version string again.
//
// Usage:
//   node scripts/apply-opensource-patch.mjs app
//   node scripts/apply-opensource-patch.mjs src/desktop
//   node scripts/apply-opensource-patch.mjs path/to/desktop-pkg/out/main/index.js
//   node scripts/apply-opensource-patch.mjs app --check      # exit 1 if patch needed
//   node scripts/apply-opensource-patch.mjs app --dry-run    # print the plan only
//   node scripts/apply-opensource-patch.mjs app --json       # machine-readable output
//
// Exit codes: 0 success / already patched, 1 patch failure or --check needs patch,
// 2 usage error.
//
// The script is deterministic and idempotent. It refuses to apply if any anchor
// is missing or appears more than once, and it syntax-checks the result with
// `node --check` before writing.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

const DESKTOP_MARKER = path.join('out', 'main', 'index.js')

// --- anchors -----------------------------------------------------------------
// Exact substrings from the shipped Electron main bundle. Each one is asserted
// to occur the expected number of times so a future bundle change fails loudly
// instead of silently leaving a gate behind.
const MENU_GUARD = 'if(!v.getVersion().startsWith(`2027.`))return;'
const GATE_ANCHOR = 'async function Wt(e={}){if(v.getVersion().startsWith(`2027.`)||!Fe())return;'
const VERSION_MARK = 'v.getVersion().startsWith(`2027.`)'

const PATCHED_GATE = 'async function Wt(e={}){return;/* arcode-open-source: no license gate */'
const PATCHED_MARK = '!0'
const MARKER_TEXT = 'arcode-open-source: no license gate'
// The replacement leaves the original gate body in place after the early
// return; the closing brace and every statement after `return;` are dead code
// inside Wt(). Do not append a closing brace here or the remainder escapes
// into module scope and collides with module-level bindings.

// --- CLI ---------------------------------------------------------------------
function usage() {
  console.error('usage: node scripts/apply-opensource-patch.mjs <app dir | desktop-pkg | index.js> [--check] [--dry-run] [--json]')
}

function parseArgs(argv) {
  const flags = { check: false, dryRun: false, json: false, target: null }
  for (const arg of argv) {
    if (arg === '--check') flags.check = true
    else if (arg === '--dry-run') flags.dryRun = true
    else if (arg === '--json') flags.json = true
    else if (arg === '--help' || arg === '-h') { usage(); process.exit(0) }
    else if (arg.startsWith('-')) { console.error('unknown flag: ' + arg); usage(); process.exit(2) }
    else if (flags.target) { console.error('multiple targets: ' + flags.target + ' and ' + arg); usage(); process.exit(2) }
    else flags.target = arg
  }
  if (!flags.target) { usage(); process.exit(2) }
  return flags
}

function resolveMain(arg) {
  const abs = path.resolve(arg)
  if (!fs.existsSync(abs)) return null
  if (fs.statSync(abs).isFile()) return abs
  const candidates = [
    path.join(abs, DESKTOP_MARKER),
    path.join(abs, 'desktop-pkg', DESKTOP_MARKER),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}

function count(haystack, needle) {
  if (!needle) return 0
  return haystack.split(needle).length - 1
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function isPatched(source) {
  return source.includes(MARKER_TEXT) && !source.includes(VERSION_MARK)
}

// --- core patch --------------------------------------------------------------
function plan(source) {
  const menuHits = count(source, MENU_GUARD)
  const gateHits = count(source, GATE_ANCHOR)
  if (menuHits !== 1) throw new Error(`menu guard anchor found ${menuHits}x (expected 1)`)
  if (gateHits !== 1) throw new Error(`gate anchor found ${gateHits}x (expected 1)`)

  let next = source
  // 1. Drop the version-locked menu guard so the full application menu is
  //    always registered.
  next = next.split(MENU_GUARD).join('')
  const afterMenu = next

  // 2. Startup gate: return before any license status check, activation
  //    dialog, heartbeat, or quit path can run.
  next = next.split(GATE_ANCHOR).join(PATCHED_GATE)
  const afterGate = next

  // 3. Remaining 2027.x version checks (license IPC registration, private-build
  //    update branch, installer restart flags) become unconditional `!0`,
  //    keeping the behaviour the private build already had at runtime.
  const remaining = count(next, VERSION_MARK)
  if (remaining !== 3) throw new Error(`expected 3 remaining version marks, found ${remaining}`)
  next = next.split(VERSION_MARK).join(PATCHED_MARK)

  const changes = [
    { id: 'menu-guard', description: 'remove version-locked menu guard', removed: MENU_GUARD.length, occurrences: menuHits },
    { id: 'startup-gate', description: 'make Wt() return before the license gate body', occurrences: gateHits },
    { id: 'version-marks', description: 'fold 2027.x version checks to !0', occurrences: remaining },
  ]

  return { source: next, changes, intermediate: { afterMenu, afterGate }, counts: { menuHits, gateHits, remaining } }
}

function postCheck(source) {
  const problems = []
  if (source.includes(VERSION_MARK)) problems.push('version marks left in bundle')
  if (!source.includes(PATCHED_GATE)) problems.push('startup gate not disabled')
  if (!source.includes(MARKER_TEXT)) problems.push('patch marker missing')
  if (source.includes('async function Wt(e={}){if(')) problems.push('startup gate body still reachable')
  if (source.includes('no license gate */}let')) problems.push('gate replacement closed Wt() early')
  return problems
}

function syntaxCheck(source, mainPath) {
  const dir = process.env.TEMP || process.env.TMP || path.dirname(mainPath)
  const checkPath = path.join(dir, `arcode-main-syntax-${process.pid}.mjs`)
  fs.writeFileSync(checkPath, source, 'utf8')
  const check = spawnSync(process.execPath, ['--check', checkPath], { encoding: 'utf8' })
  try { fs.unlinkSync(checkPath) } catch {}
  if (check.status !== 0) {
    return (check.stderr || 'node --check failed').trim()
  }
  return null
}

// --- main --------------------------------------------------------------------
const flags = parseArgs(process.argv.slice(2))
const mainPath = resolveMain(flags.target)

function emit(payload, humanLines) {
  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    for (const line of humanLines) console.log(line)
  }
}

if (!mainPath) {
  emit(
    { ok: false, error: 'target not found', target: flags.target },
    ['error: target not found: ' + flags.target]
  )
  process.exit(2)
}

const relMain = path.relative(process.cwd(), mainPath) || mainPath
const source = fs.readFileSync(mainPath, 'utf8')
const beforeBytes = Buffer.byteLength(source, 'utf8')

if (isPatched(source)) {
  const problems = postCheck(source)
  const syntaxError = problems.length ? null : syntaxCheck(source, mainPath)
  const ok = problems.length === 0 && !syntaxError
  const payload = {
    ok,
    state: ok ? 'already-patched' : 'check-failed',
    main: mainPath,
    bytes: beforeBytes,
    sha256: sha256(source),
    problems,
    syntaxError,
  }
  emit(payload, [
    (ok ? 'already patched: ' : 'already marked but invalid: ') + mainPath,
    'sha256: ' + payload.sha256,
    ...problems.map((p) => 'problem: ' + p),
    ...(syntaxError ? ['syntax: ' + syntaxError] : []),
  ])
  process.exit(ok ? 0 : 1)
}

if (flags.check) {
  // Unpatched source: report that a patch is needed without touching the file.
  let planned = null
  try { planned = plan(source) } catch (err) { planned = { error: err.message } }
  const payload = {
    ok: false,
    state: planned.error ? 'anchor-error' : 'needs-patch',
    main: mainPath,
    bytes: beforeBytes,
    sha256: sha256(source),
    error: planned.error ?? null,
    changes: planned.changes ?? [],
  }
  emit(payload, [
    planned.error
      ? 'check failed: ' + planned.error
      : 'patch needed: ' + mainPath + ' (' + planned.changes.length + ' changes)',
    ...(planned.changes ?? []).map((c) => `  - ${c.id}: ${c.description}`),
  ])
  process.exit(1)
}

let planned
try {
  planned = plan(source)
} catch (err) {
  emit(
    { ok: false, state: 'anchor-error', main: mainPath, error: err.message },
    ['patch aborted: ' + err.message]
  )
  process.exit(1)
}

if (flags.dryRun) {
  const payload = {
    ok: true,
    state: 'dry-run',
    main: mainPath,
    bytesBefore: beforeBytes,
    bytesAfter: Buffer.byteLength(planned.source, 'utf8'),
    sha256Before: sha256(source),
    sha256After: sha256(planned.source),
    changes: planned.changes,
  }
  emit(payload, [
    'dry run: ' + mainPath,
    'bytes: ' + beforeBytes + ' -> ' + payload.bytesAfter,
    'sha256 after: ' + payload.sha256After,
    ...planned.changes.map((c) => `  - ${c.id}: ${c.description} (x${c.occurrences})`),
  ])
  process.exit(0)
}

const problems = postCheck(planned.source)
if (problems.length) {
  emit(
    { ok: false, state: 'postcheck-failed', main: mainPath, problems },
    ['patch failed post-checks: ' + problems.join('; ')]
  )
  process.exit(1)
}

const syntaxError = syntaxCheck(planned.source, mainPath)
if (syntaxError) {
  emit(
    { ok: false, state: 'syntax-failed', main: mainPath, syntaxError },
    ['patch aborted: patched bundle fails node --check', syntaxError]
  )
  process.exit(1)
}

fs.writeFileSync(mainPath, planned.source, 'utf8')
const afterBytes = Buffer.byteLength(planned.source, 'utf8')
const afterHash = sha256(planned.source)

emit(
  {
    ok: true,
    state: 'patched',
    main: mainPath,
    bytesBefore: beforeBytes,
    bytesAfter: afterBytes,
    sha256Before: sha256(source),
    sha256After: afterHash,
    changes: planned.changes,
  },
  [
    'patched ' + mainPath,
    'bytes: ' + beforeBytes + ' -> ' + afterBytes,
    'removed: menu guard x1, startup gate x1; 2027.x marks -> !0 x' + planned.counts.remaining,
    'sha256: ' + afterHash,
  ]
)
process.exit(0)
