#!/usr/bin/env node
// Checks the staged Linux tree end to end: the service bridge answers the
// egress routes, and fork-only /api routes come back as JSON instead of the
// stock engine's HTML shell.
//
//   node scripts/test-linux-egress.mjs                     # skip when not applicable
//   node scripts/test-linux-egress.mjs --tree build/linux/arcode --require
//
// Runs on Linux only (the tree carries a Linux engine binary). Exit codes:
// 0 pass/skip, 1 failure, 2 usage error.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const json = process.argv.includes('--json')
const required = process.argv.includes('--require')
let tree = 'build/linux/arcode'
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--tree') tree = args[++i] ?? ''
}
const treeDir = path.resolve(tree)
const bridge = path.join(treeDir, 'desktop-pkg', 'resources', 'egress-bridge.mjs')
const engine = path.join(treeDir, 'desktop-pkg', 'resources', 'opencode-cli')

const log = (...line) => {
  if (!json) console.log(...line)
}

function skip(reason) {
  if (required) {
    console.error(`LINUX EGRESS: FAIL (${reason})`)
    process.exit(1)
  }
  log(`  [skip] ${reason}`)
  log('LINUX EGRESS: SKIP')
  process.exit(0)
}

if (process.platform !== 'linux') skip(`not Linux (${process.platform}); the staged engine is a Linux binary`)
if (!fs.existsSync(bridge)) skip(`bridge missing: ${bridge}`)
if (!fs.existsSync(engine)) skip(`engine missing: ${engine}`)

const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'arcode-linux-egress-'))
const stateFile = path.join(root, 'opencode', 'service.json')
await fsp.mkdir(path.dirname(stateFile), { recursive: true })

const child = spawn(process.execPath, [bridge, '--engine', engine, '--state', stateFile], {
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })

const deadline = Date.now() + 120000
let url = null
while (Date.now() < deadline) {
  const match = /listening on (https?:\/\/[^\s"']+)/i.exec(output)
  if (match) { url = match[1].replace(/[.,;]+$/, ''); break }
  if (child.exitCode !== null) break
  await new Promise((resolve) => setTimeout(resolve, 100))
}

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail })
  log(`  [${ok ? 'ok' : 'FAIL'}] ${name}${detail ? ` (${detail})` : ''}`)
}

async function probe(pathname) {
  const res = await fetch(url + pathname, { signal: AbortSignal.timeout(20000) })
  return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() }
}

if (!url) {
  check('bridge listens in front of the engine', false, output.trim().split('\n').slice(-3).join(' | ').slice(0, 300))
} else {
  log(`bridge ${url}`)
  for (const [name, pathname] of [
    ['egress config', '/_arcodeapp/egress/config'],
    ['session inbox', '/api/session/ses_missing/inbox'],
    ['form list', '/api/form'],
    ['vcs info', '/api/vcs?location[directory]=' + encodeURIComponent(treeDir)],
    ['mcp servers', '/api/mcp'],
    ['shell list', '/api/shell'],
    ['server info', '/api/info'],
    ['session stats', '/api/experimental/session/stats'],
    ['usage limits', '/api/experimental/usage/limits'],
    ['unknown route', '/api/not-a-route'],
  ]) {
    try {
      const res = await probe(pathname)
      check(name, res.type.includes('application/json'), `${res.status} ${res.type} ${res.body.slice(0, 70).replace(/\s+/g, ' ')}`)
    } catch (err) {
      check(name, false, String(err.message ?? err))
    }
  }
}

let enginePid = null
try {
  const lock = JSON.parse(await fsp.readFile(path.join(path.dirname(stateFile), 'bridge.json'), 'utf8'))
  if (Number.isInteger(lock?.enginePid) && lock.enginePid > 0) enginePid = lock.enginePid
} catch {}

const isAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

try { child.kill('SIGTERM') } catch {}
await new Promise((resolve) => setTimeout(resolve, 600))
try { child.kill('SIGKILL') } catch {}
if (url) {
  const port = Number(new URL(url).port)
  let open = true
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/info`, { signal: AbortSignal.timeout(1500) })
    open = res.ok
  } catch {
    open = false
  }
  let engineDead = true
  if (enginePid) {
    engineDead = false
    for (let i = 0; i < 30; i += 1) {
      if (!isAlive(enginePid)) { engineDead = true; break }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  check('engine reaped after bridge exit', !open && engineDead, enginePid ? `enginePid=${enginePid} dead=${engineDead}` : 'port closed')
}
await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined)

const failed = checks.filter((entry) => !entry.ok)
if (json) console.log(JSON.stringify({ checks, ok: failed.length === 0 }, null, 2))
else console.log(failed.length === 0 ? '\nLINUX EGRESS: PASS' : `\nLINUX EGRESS: FAIL (${failed.length})`)
process.exit(failed.length === 0 ? 0 : 1)
