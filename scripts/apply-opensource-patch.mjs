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
//
// The script is deterministic and idempotent. It refuses to run if any anchor
// is missing or appears more than the expected number of times.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

const DESKTOP_MARKER = path.join('out', 'main', 'index.js')

function resolveMain(arg) {
  if (!arg) return null
  const abs = path.resolve(arg)
  if (!fs.existsSync(abs)) return null
  if (fs.statSync(abs).isFile()) return abs
  const candidates = [
    path.join(abs, DESKTOP_MARKER),
    path.join(abs, 'desktop-pkg', DESKTOP_MARKER),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}

const mainPath = resolveMain(process.argv[2])
if (!mainPath) {
  console.error('usage: node scripts/apply-opensource-patch.mjs <app dir | desktop-pkg | index.js>')
  process.exit(2)
}

// --- anchors -----------------------------------------------------------------
// Exact substrings from the shipped Electron main bundle. Each one is asserted
// to occur the expected number of times so a future bundle change fails loudly
// instead of silently leaving a gate behind.
const MENU_GUARD = 'if(!v.getVersion().startsWith(`2027.`))return;'
const GATE_ANCHOR = 'async function Wt(e={}){if(v.getVersion().startsWith(`2027.`)||!Fe())return;'
const VERSION_MARK = 'v.getVersion().startsWith(`2027.`)'

const PATCHED_GATE = 'async function Wt(e={}){return;/* arcode-open-source: no license gate */'
const PATCHED_MARK = '!0'
// The replacement leaves the original gate body in place after the early
// return; the closing brace and every statement after `return;` are dead code
// inside Wt(). Do not append a closing brace here or the remainder escapes
// into module scope and collides with module-level bindings.

let source = fs.readFileSync(mainPath, 'utf8')
const before = Buffer.byteLength(source, 'utf8')
const alreadyPatched =
  source.includes('arcode-open-source: no license gate') && !source.includes(VERSION_MARK)

if (alreadyPatched) {
  console.log('already patched: ' + mainPath)
  console.log('sha256: ' + crypto.createHash('sha256').update(source).digest('hex'))
  process.exit(0)
}

function count(haystack, needle) {
  if (!needle) return 0
  return haystack.split(needle).length - 1
}

const menuHits = count(source, MENU_GUARD)
const gateHits = count(source, GATE_ANCHOR)

if (menuHits !== 1) {
  console.error(`patch aborted: menu guard anchor found ${menuHits}x (expected 1)`)
  process.exit(1)
}
if (gateHits !== 1) {
  console.error(`patch aborted: gate anchor found ${gateHits}x (expected 1)`)
  process.exit(1)
}

// 1. Drop the version-locked menu guard so the full application menu is always
//    registered.
source = source.split(MENU_GUARD).join('')

// 2. Startup gate: return before any license status check, activation dialog,
//    heartbeat, or quit path can run.
source = source.split(GATE_ANCHOR).join(PATCHED_GATE)

// 3. Remaining 2027.x version checks (license IPC registration, private-build
//    update branch, installer restart flags) become unconditional `!0`, keeping
//    the behaviour the private build already had at runtime.
const remainingBefore = count(source, VERSION_MARK)
if (remainingBefore !== 3) {
  console.error(`patch aborted: expected 3 remaining version marks, found ${remainingBefore}`)
  process.exit(1)
}
source = source.split(VERSION_MARK).join(PATCHED_MARK)

// --- post-conditions ----------------------------------------------------------
const problems = []
if (source.includes(VERSION_MARK)) problems.push('version marks left in bundle')
if (!source.includes('async function Wt(e={}){return;')) problems.push('startup gate not disabled')
if (!source.includes('arcode-open-source: no license gate')) problems.push('patch marker missing')
if (source.includes('async function Wt(e={}){if(')) problems.push('startup gate body still reachable')
if (source.includes('no license gate */}let')) problems.push('gate replacement closed Wt() early')
if (problems.length) {
  console.error('patch failed post-checks: ' + problems.join('; '))
  process.exit(1)
}

// Syntax check before writing: a broken main bundle fails at Electron load
// time with an opaque "Error" dialog, so catch it here.
const checkPath = path.join(
  process.env.TEMP || process.env.TMP || path.dirname(mainPath),
  `arcode-main-syntax-${process.pid}.mjs`
)
fs.writeFileSync(checkPath, source, 'utf8')
const check = spawnSync(process.execPath, ['--check', checkPath], { encoding: 'utf8' })
try { fs.unlinkSync(checkPath) } catch {}
if (check.status !== 0) {
  console.error('patch aborted: patched bundle fails node --check')
  console.error((check.stderr || '').trim())
  process.exit(1)
}

fs.writeFileSync(mainPath, source, 'utf8')
const after = Buffer.byteLength(source, 'utf8')
console.log('patched ' + mainPath)
console.log('bytes: ' + before + ' -> ' + after)
console.log('removed: menu guard x1, startup gate x1; 2027.x marks -> !0 x' + remainingBefore)
console.log('sha256: ' + crypto.createHash('sha256').update(source).digest('hex'))
