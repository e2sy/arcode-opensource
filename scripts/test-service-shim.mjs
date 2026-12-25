#!/usr/bin/env node
// Checks the stock-engine service shim end to end.
//
//   1. patcher installs the service shim and local egress bridge for both
//      stock and fork engines (the bridge answers /_arcodeapp/egress*)
//   2. discover — a live pid with a reachable URL is reused, a dead pid is not
//   3. ensure/stop — a stub engine is spawned behind the bridge, its listening
//      URL recorded in service.json, and the pid is reaped on stop (POSIX only;
//      the stub needs an exec bit and a shebang)
//
// Usage: node scripts/test-service-shim.mjs [--json]
// Exit codes: 0 pass, 1 failure, 2 usage error.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PATCHER = path.join(repo, 'scripts', 'apply-opensource-patch.mjs')
const SHIM = path.join(repo, 'packaging', 'stock-engine-service.js')
const BRIDGE = path.join(repo, 'packaging', 'egress-bridge.mjs')
const json = process.argv.includes('--json')

const results = []
function check(name, fn) {
  try {
    const detail = fn()
    results.push({ name, ok: true, detail })
    if (!json) console.log(`  [ok]   ${name}${detail ? ` (${detail})` : ''}`)
  } catch (err) {
    results.push({ name, ok: false, detail: err.message })
    if (!json) console.log(`  [fail] ${name}: ${err.message}`)
  }
}

async function checkAsync(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail })
    if (!json) console.log(`  [ok]   ${name}${detail ? ` (${detail})` : ''}`)
  } catch (err) {
    results.push({ name, ok: false, detail: err.message })
    if (!json) console.log(`  [fail] ${name}: ${err.message}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'arcode-shim-'))
const mainSource = fs.readFileSync(path.join(repo, 'src', 'desktop', 'out', 'main', 'index.js'), 'utf8')

function makeTree(name, engineContents) {
  const pkg = path.join(root, name)
  fs.mkdirSync(path.join(pkg, 'out', 'main'), { recursive: true })
  fs.mkdirSync(path.join(pkg, 'resources'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'out', 'main', 'index.js'), mainSource, 'utf8')
  fs.writeFileSync(path.join(pkg, 'out', 'main', 'service-TESTCHUNK.js'), '// stock service chunk\n', 'utf8')
  fs.writeFileSync(path.join(pkg, 'resources', 'opencode-cli'), engineContents, 'latin1')
  return pkg
}

function runPatcher(pkg) {
  const out = spawnSync(process.execPath, [PATCHER, pkg, '--json'], { encoding: 'utf8' })
  let payload = null
  try {
    payload = JSON.parse(out.stdout)
  } catch {
    throw new Error(`patcher produced no JSON (exit ${out.status}): ${(out.stderr || '').trim()}`)
  }
  return { status: out.status, payload }
}

const chunkText = (pkg) => fs.readFileSync(path.join(pkg, 'out', 'main', 'service-TESTCHUNK.js'), 'utf8')

if (!json) console.log('== Service shim')

check('stock engine (no --service) gets the shim', () => {
  const pkg = makeTree('stock', 'binary bytes without the fork flag')
  const { status, payload } = runPatcher(pkg)
  assert(status === 0, `patcher exit ${status}`)
  assert(payload.serviceShim?.state === 'needed', `state=${payload.serviceShim?.state}`)
  const text = chunkText(pkg)
  assert(text.includes('stock-engine service shim'), 'chunk not replaced')
  assert(!text.includes('serve`,`--service`'), 'fork command left in chunk')
  assert(payload.egressBridge?.state === 'installed', `bridge state=${payload.egressBridge?.state}`)
  assert(fs.existsSync(path.join(pkg, 'resources', 'egress-bridge.mjs')), 'bridge not staged')
  return 'chunk + bridge installed'
})

check('fork engine also gets the shim and egress bridge', () => {
  const pkg = makeTree('fork', 'binary bytes with --service inside')
  const { status, payload } = runPatcher(pkg)
  assert(status === 0, `patcher exit ${status}`)
  assert(payload.serviceShim?.state === 'needed', `state=${payload.serviceShim?.state}`)
  assert(payload.egressBridge?.state === 'installed', `bridge state=${payload.egressBridge?.state}`)
  assert(chunkText(pkg).includes('stock-engine service shim'), 'chunk not replaced')
  return 'shim + bridge installed'
})

check('re-running the patcher is idempotent', () => {
  const pkg = makeTree('again', 'binary bytes without the fork flag')
  const first = runPatcher(pkg)
  assert(first.payload.serviceShim?.state === 'needed', 'first run did not install')
  const second = runPatcher(pkg)
  assert(second.status === 0, `second exit ${second.status}`)
  assert(second.payload.serviceShim?.state === 'present', `second state=${second.payload.serviceShim?.state}`)
  assert(second.payload.serviceShim?.applied === false, 'second run rewrote the chunk')
  assert(second.payload.egressBridge?.applied === false, 'second run rewrote the bridge')
  return 'present, not rewritten'
})

const shim = await import(pathToFileURL(SHIM).href)

await checkAsync('discover ignores a dead pid', async () => {
  const file = path.join(root, 'dead.json')
  await fsp.writeFile(file, JSON.stringify({ id: 'x', pid: 999999999, url: 'http://127.0.0.1:1', version: '1' }))
  const endpoint = await shim.discover({ file })
  assert(endpoint === undefined, 'dead pid was reused')
  return 'undefined'
})

await checkAsync('discover ignores an unreachable url', async () => {
  const file = path.join(root, 'unreachable.json')
  await fsp.writeFile(file, JSON.stringify({ id: 'x', pid: process.pid, url: 'http://127.0.0.1:1', version: '1' }))
  const endpoint = await shim.discover({ file })
  assert(endpoint === undefined, 'unreachable url was reused')
  return 'undefined'
})

await checkAsync('discover reuses a live, reachable service', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const file = path.join(root, 'live.json')
  await fsp.writeFile(file, JSON.stringify({ id: 'x', pid: process.pid, url: `http://127.0.0.1:${port}`, version: '1' }))
  try {
    const endpoint = await shim.discover({ file })
    assert(endpoint?.url === `http://127.0.0.1:${port}`, `endpoint=${JSON.stringify(endpoint)}`)
    assert(endpoint.auth?.type === 'basic', 'auth is not basic')
    return endpoint.url
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

await checkAsync('ensure deduplicates per state file and isolates distinct files', async () => {
  const dir = path.join(root, 'concurrent-bridge')
  await fsp.mkdir(dir, { recursive: true })
  const countFile = path.join(dir, 'starts.log')
  const fakeBridge = path.join(dir, 'fake-bridge.mjs')
  await fsp.writeFile(fakeBridge, [
    "import fs from 'node:fs'",
    "import http from 'node:http'",
    `const countFile = ${JSON.stringify(countFile)}`,
    "const stateIdx = process.argv.indexOf('--state')",
    "const stateFile = stateIdx >= 0 ? process.argv[stateIdx + 1] : 'unknown'",
    "fs.appendFileSync(countFile, stateFile + '\\n')",
    "const srv = http.createServer((req, res) => { res.writeHead(200); res.end('ok') })",
    "setTimeout(() => srv.listen(0, '127.0.0.1', () => console.log('arcode-open-source: local egress bridge listening on http://127.0.0.1:' + srv.address().port)), 150)",
    "process.on('SIGTERM', () => process.exit(0))",
  ].join('\n'), 'utf8')

  const fileA = path.join(dir, 'a', 'service.json')
  const fileB = path.join(dir, 'b', 'service.json')
  try {
    const [a1, a2, b1] = await Promise.all([
      shim.ensure({ file: fileA, version: '1', command: ['ignored'], bridge: fakeBridge }),
      shim.ensure({ file: fileA, version: '1', command: ['ignored'], bridge: fakeBridge }),
      shim.ensure({ file: fileB, version: '1', command: ['ignored'], bridge: fakeBridge }),
    ])
    assert(a1.url === a2.url, 'same state file did not share in-flight ensure')
    assert(a1.url !== b1.url, 'distinct state files were collapsed into one ensure')
    const lines = (await fsp.readFile(countFile, 'utf8')).trim().split(/\r?\n/).filter(Boolean)
    assert(lines.length === 2, `expected 2 spawned bridges (one per file), got ${lines.length}`)
    return `${lines.length} starts for 3 calls across 2 files`
  } finally {
    await shim.stop({ file: fileA }).catch(() => undefined)
    await shim.stop({ file: fileB }).catch(() => undefined)
  }
})

await checkAsync('ensure captures split-chunk (reused pid N)', async () => {
  const dir = path.join(root, 'split-reuse')
  await fsp.mkdir(dir, { recursive: true })
  const fakeBridge = path.join(dir, 'split-bridge.mjs')
  await fsp.writeFile(fakeBridge, [
    "process.stdout.write('arcode-open-source: local egress bridge listening on http://127.0.0.1:4321')",
    "setTimeout(() => { process.stdout.write(' (reused pid 424242)\\n'); process.exit(0) }, 60)",
  ].join('\n'), 'utf8')
  const file = path.join(dir, 'nested', 'service.json')
  const ep = await shim.ensure({ file, version: '1', command: ['ignored'], bridge: fakeBridge })
  assert(ep.url === 'http://127.0.0.1:4321', `unexpected url=${ep.url}`)
  const state = JSON.parse(await fsp.readFile(file, 'utf8'))
  assert(state.pid === 424242, `expected reused pid 424242, got ${state.pid}`)
  await fsp.rm(file, { force: true }).catch(() => undefined)
  return `captured reused pid ${state.pid} and created parent dir`
})

if (process.platform === 'win32') {
  results.push({ name: 'ensure/stop against a stub engine', ok: true, detail: 'skipped on win32' })
  if (!json) console.log('  [skip] ensure/stop against a stub engine (win32)')
} else {
  await checkAsync('ensure creates missing parent dir in no-bridge fallback', async () => {
    const dir = path.join(root, 'nobridge')
    fs.mkdirSync(dir, { recursive: true })
    const stub = path.join(dir, 'opencode-cli')
    fs.writeFileSync(stub, [
      '#!/usr/bin/env node',
      "const http = require('node:http')",
      "const srv = http.createServer((req, res) => { res.writeHead(200); res.end('ok') })",
      "srv.listen(0, '127.0.0.1', () => console.log('listening on http://127.0.0.1:' + srv.address().port))",
      '',
    ].join('\n'), { mode: 0o755 })
    fs.chmodSync(stub, 0o755)
    const file = path.join(dir, 'deep', 'missing', 'service.json')
    try {
      const ep = await shim.ensure({ file, version: '1', command: [stub, '--no-bridge'] })
      assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(ep.url), `url=${ep.url}`)
      assert(fs.existsSync(file), 'service.json not written')
      return ep.url
    } finally {
      await shim.stop({ file }).catch(() => undefined)
    }
  })

  await checkAsync('ensure/stop against a stub engine', async () => {
    const dir = path.join(root, 'stub')
    fs.mkdirSync(dir, { recursive: true })
    const stub = path.join(dir, 'opencode-cli')
    const script = [
      '#!/usr/bin/env node',
      "const http = require('node:http')",
      'const args = process.argv.slice(2)',
      "if (!args.includes('serve')) { console.error('expected serve, got ' + args.join(' ')); process.exit(1) }",
      "if (args.includes('--service')) { console.error('stock engine rejects --service'); process.exit(1) }",
      "const idx = args.indexOf('--hostname')",
      "const host = idx === -1 ? '127.0.0.1' : args[idx + 1]",
      "const pidx = args.indexOf('--port')",
      "const port = pidx === -1 ? 0 : Number(args[pidx + 1])",
      'const server = http.createServer((req, res) => { res.writeHead(200); res.end("ok") })',
      "server.listen(port, host, () => console.log(`opencode server listening on http://${host}:${server.address().port}`))",
      '',
    ].join('\n')
    fs.writeFileSync(stub, script, { mode: 0o755 })
    fs.chmodSync(stub, 0o755)

    const file = path.join(root, 'state', 'service.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })

    const endpoint = await shim.ensure({
      file,
      version: '9.9.9',
      command: [stub, 'serve', '--service'],
      bridge: BRIDGE,
    })
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint.url), `url=${endpoint.url}`)
    assert(endpoint.auth?.type === 'basic', 'auth is not basic')

    const egress = await fetch(endpoint.url + '/_arcodeapp/egress')
    assert(egress.status === 200, `egress status ${egress.status}`)
    const body = await egress.json()
    assert(body.config && body.state && body.capabilities, 'egress payload incomplete')

    const alt = await fetch(endpoint.url + '/_olliecode/egress')
    assert(alt.status === 200, `alternate prefix status ${alt.status}`)

    const proxied = await fetch(endpoint.url + '/api/ping')
    assert(proxied.status === 200 && (await proxied.text()) === 'ok', 'engine proxy failed')

    const state = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert(state.url === endpoint.url, 'state url mismatch')
    assert(state.version === '9.9.9', `state version=${state.version}`)
    assert(typeof state.pid === 'number' && state.pid > 0, 'state pid missing')

    let enginePid = null
    try {
      const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'bridge.json'), 'utf8'))
      if (Number.isInteger(lock?.enginePid) && lock.enginePid > 0) enginePid = lock.enginePid
    } catch {}
    assert(enginePid > 0, 'bridge.json missing enginePid')

    const reuse = await shim.discover({ file })
    assert(reuse?.url === endpoint.url, 'discover did not reuse the recorded service')

    await shim.stop({ file })
    assert(!fs.existsSync(file), 'state file survived stop')
    const isPidAlive = (pid) => {
      try { process.kill(pid, 0); return true } catch { return false }
    }
    assert(!isPidAlive(state.pid), `bridge pid ${state.pid} still running`)
    assert(!isPidAlive(enginePid), `stub engine ${enginePid} still running`)
    return `bridge ${state.pid} + engine ${enginePid} reaped`
  })
}

await fsp.rm(root, { recursive: true, force: true })

const failed = results.filter((r) => !r.ok)
if (json) {
  console.log(JSON.stringify({ ok: failed.length === 0, checks: results }, null, 2))
} else {
  console.log('')
  console.log(failed.length === 0 ? 'SERVICE SHIM: PASS' : `SERVICE SHIM: FAIL (${failed.length})`)
}
process.exit(failed.length === 0 ? 0 : 1)
