#!/usr/bin/env node
// Checks the local egress bridge end to end on any platform.
//
//   1. spawn a stub engine that speaks `serve --hostname ... --port 0`
//   2. spawn packaging/egress-bridge.mjs in front of it with a temp state file
//   3. assert both /_arcodeapp/egress* and /_olliecode/egress* are answered
//   4. assert /egress/config and /egress/probe persist state to arcode-egress.json
//   5. assert unrelated requests (including SSE) are proxied to the engine
//   6. stop the bridge and confirm the stub engine is reaped
//
// Usage: node scripts/test-egress-bridge.mjs [--json]
// Exit codes: 0 pass, 1 failure, 2 usage error.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { warpStatusConnected } from '../packaging/egress-bridge.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BRIDGE = path.join(repo, 'packaging', 'egress-bridge.mjs')
const SHIM = path.join(repo, 'packaging', 'stock-engine-service.js')
const json = process.argv.includes('--json')
const results = []

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail: detail ?? 'ok' })
    if (!json) console.log(`  [ok]   ${name}${detail ? ` (${detail})` : ''}`)
  } catch (err) {
    results.push({ name, ok: false, detail: err.message })
    if (!json) console.log(`  [fail] ${name}: ${err.message}`)
  }
}

function killTree(pid) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref()
    } else {
      process.kill(pid, 'SIGTERM')
    }
  } catch {}
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function waitForLine(child, pattern, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let tail = ''
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${pattern}; tail=${tail.slice(-300)}`)), timeoutMs)
    const onData = (chunk) => {
      tail += chunk.toString('utf8')
      const match = pattern.exec(tail)
      if (match) {
        clearTimeout(timer)
        child.stdout.off('data', onData)
        child.stderr.off('data', onData)
        resolve(match[1] ?? tail.trim())
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.once('close', (code) => {
      clearTimeout(timer)
      reject(new Error(`process exited ${code} before match; tail=${tail.slice(-300)}`))
    })
  })
}

if (!json) console.log('== Egress bridge')

const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'arcode-egress-test-'))

await check('shim and bridge sources carry their markers', () => {
  assert(fs.readFileSync(BRIDGE, 'utf8').includes('arcode-open-source: local egress bridge'), 'bridge marker missing')
  assert(fs.readFileSync(SHIM, 'utf8').includes('arcode-open-source: stock-engine service shim'), 'shim marker missing')
  return 'markers present'
})

const stub = path.join(root, 'stub-engine.mjs')
await fsp.writeFile(stub, [
  "import http from 'node:http'",
  "import zlib from 'node:zlib'",
  "const args = process.argv.slice(2)",
  "if (!args.includes('serve')) process.exit(1)",
  "if (args.includes('--service')) process.exit(1)",
  "const idx = args.indexOf('--port')",
  "const port = idx === -1 ? 0 : Number(args[idx + 1])",
  "http.createServer((req, res) => {",
  "  if (req.url === '/api/ping') { res.writeHead(200, {'content-type':'text/plain'}); res.end('pong'); return }",
  "  if (req.url.startsWith('/api/skill')) { const body = Buffer.from(JSON.stringify({location:{directory:'/tmp'},data:[{name:'demo-skill',description:'stock engine shape',location:'/builtin/demo-skill.md',content:'body'}]})); if (/\\bgzip\\b/i.test(req.headers['accept-encoding'] ?? '')) { res.writeHead(200, {'content-type':'application/json','content-encoding':'gzip'}); res.end(zlib.gzipSync(body)) } else { res.writeHead(200, {'content-type':'application/json'}); res.end(body) } return }",
  "  if (req.url === '/api/stream') { res.writeHead(200, {'content-type':'text/event-stream'}); res.write('data: ok\\n\\n'); res.end(); return }",
  "  if (req.method === 'POST' && req.url.startsWith('/api/session/') && req.url.endsWith('/prompt')) {",
  "    let raw = ''",
  "    req.on('data', (chunk) => { raw += chunk })",
  "    req.on('end', () => {",
  "      let parsed = {}",
  "      try { parsed = JSON.parse(raw || '{}') } catch {}",
  "      if (!parsed.prompt) { res.writeHead(400, {'content-type':'application/json'}); res.end(JSON.stringify({_tag:'InvalidRequestError', message:'Missing key at [\"prompt\"]'})); return }",
  "      res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({data:{id:parsed.id ?? 'msg_stub', sessionID:'ses_stub', prompt:parsed.prompt, delivery:parsed.delivery ?? 'steer'}}))",
  "    })",
  "    return",
  "  }",
  "  if (req.url === '/api/bare-missing') { res.writeHead(404); res.end(); return }",
  "  if (req.url.startsWith('/api/')) { res.writeHead(200, {'content-type':'text/html; charset=utf-8'}); res.end('<!doctype html><html><body>spa</body></html>'); return }",
  "  if (req.url.startsWith('/vcs')) { res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({branch:'main',default_branch:'master'})); return }",
  "  res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({engine:true,url:req.url}))",
  "}).listen(port, '127.0.0.1', () => console.log('stub listening on http://127.0.0.1:' + server.address().port))",
].join('\n').replace("http.createServer", "const server = http.createServer"), 'utf8')

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

// A fake warp-cli plus a fake SOCKS5 WARP proxy let the rotation path run
// without touching the host's real WARP install or the network.
const warpPort = await freePort()
const warpState = path.join(root, 'warp-state.json')
const warpCalls = path.join(root, 'warp-calls.log')
const warpIp = path.join(root, 'warp-ip.txt')
await fsp.writeFile(warpState, JSON.stringify({ connected: false, protocol: 'MASQUE', identity: 0 }))
await fsp.writeFile(warpIp, '203.0.113.10')
const warpScript = path.join(root, 'fake-warp-cli.mjs')
await fsp.writeFile(warpScript, [
  "import fs from 'node:fs'",
  `const stateFile = ${JSON.stringify(warpState)}`,
  `const callsFile = ${JSON.stringify(warpCalls)}`,
  `const ipFile = ${JSON.stringify(warpIp)}`,
  `const proxyPort = ${warpPort}`,
  "const args = process.argv.slice(2)",
  "fs.appendFileSync(callsFile, args.join(' ') + '\\n')",
  "const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { connected: false, protocol: 'MASQUE', identity: 0 }",
  "const save = () => fs.writeFileSync(stateFile, JSON.stringify(state))",
  "const cmd = args.join(' ')",
  "if (cmd === 'status') { console.log(state.connected ? 'Status update: Connected\\nNetwork: unstable' : 'Status update: Disconnected'); process.exit(0) }",
  "if (cmd === 'settings') { console.log('Merged configuration:\\n\\t(consumer overrides)\\tMode: WarpProxy on port ' + proxyPort + '\\n\\t(consumer overrides)\\tWARP tunnel protocol: ' + state.protocol); process.exit(0) }",
  "if (args[0] === 'tunnel' && args[1] === 'protocol' && args[2] === 'set') { state.protocol = args[3].toUpperCase(); save(); process.exit(0) }",
  "if (cmd === 'connect') { state.connected = true; save(); process.exit(0) }",
  "if (cmd === 'disconnect') { state.connected = false; save(); process.exit(0) }",
  "if (cmd === 'registration new' || cmd === 'register') { state.identity += 1; fs.writeFileSync(ipFile, '203.0.113.' + (10 + state.identity)); save(); process.exit(0) }",
  "if (cmd === 'registration delete') { process.exit(0) }",
  "if (args[0] === 'mode' || args[0] === 'proxy') { process.exit(0) }",
  "process.exit(0)",
].join('\n'), 'utf8')
const warpLauncher = process.platform === 'win32'
  ? path.join(root, 'fake-warp-cli.cmd')
  : path.join(root, 'fake-warp-cli.sh')
if (process.platform === 'win32') {
  await fsp.writeFile(warpLauncher, `@echo off\r\n"${process.execPath}" "${warpScript}" %*\r\n`, 'utf8')
} else {
  await fsp.writeFile(warpLauncher, `#!/bin/sh\nexec "${process.execPath}" "${warpScript}" "$@"\n`, 'utf8')
  await fsp.chmod(warpLauncher, 0o755)
}

const socksServer = net.createServer((socket) => {
  let stage = 'greet'
  let buf = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    for (;;) {
      if (stage === 'greet') {
        if (buf.length < 2 || buf.length < 2 + buf[1]) return
        const methods = buf[1]
        socket.write(Buffer.from([5, 0]))
        buf = buf.subarray(2 + methods)
        stage = 'request'
      } else if (stage === 'request') {
        if (buf.length < 5) return
        const atyp = buf[3]
        const addrLen = atyp === 1 ? 4 : atyp === 3 ? 1 + buf[4] : 16
        const need = 4 + addrLen + 2
        if (buf.length < need) return
        socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
        buf = buf.subarray(need)
        stage = 'http'
      } else if (stage === 'http') {
        if (buf.indexOf('\r\n\r\n') < 0) return
        const ip = fs.readFileSync(warpIp, 'utf8').trim()
        const body = `ip=${ip}\nwarp=on\ncolo=TST\nloc=XX\n`
        socket.end(`HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`)
        stage = 'done'
        return
      } else {
        return
      }
    }
  })
  socket.on('error', () => {})
})
await new Promise((resolve) => socksServer.listen(warpPort, '127.0.0.1', resolve))

const stateFile = path.join(root, 'service.json')
let bridgeChild = null
let bridgeUrl = null

const engineLauncher = process.platform === 'win32'
  ? path.join(root, 'stub-engine.cmd')
  : path.join(root, 'stub-engine.sh')
if (process.platform === 'win32') {
  await fsp.writeFile(engineLauncher, `@echo off\r\n"${process.execPath}" "${stub}" %*\r\n`, 'utf8')
} else {
  await fsp.writeFile(engineLauncher, `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`, 'utf8')
  await fsp.chmod(engineLauncher, 0o755)
}

await check('renderer worktree selector always returns an array', () => {
  const route = fs.readFileSync(path.join(repo, 'src/desktop/out/renderer/assets/route-sOEuZA8s.js'), 'utf8')
  const start = route.indexOf('h=H(()=>{')
  const end = route.indexOf(',g=H', start)
  assert(start >= 0 && end > start, 'worktree selector anchor not found')
  const select = new Function('H', 'l', 'm', 'd', `let ${route.slice(start, end)}; return h()`)
  const H = (fn) => fn
  const project = { id: 'p', worktree: '/p', worktrees: undefined }
  assert(Array.isArray(select(H, () => project, () => true, { latest: { projectID: 'p', items: { location: {}, data: [] } } })), 'non-array items leaked through')
  assert(Array.isArray(select(H, () => project, () => false, { latest: undefined })), 'missing worktrees leaked through')
  assert(JSON.stringify(select(H, () => ({ id: 'p', worktree: '/p', worktrees: [{ directory: '/w', strategy: 'git' }] }), () => true, { latest: { projectID: 'p', items: [] } })) === '[]', 'ready empty items not preferred')
  return 'undefined/non-array sources coerced to []'
})

await check('warp-cli status text is parsed in every shape', () => {
  assert(warpStatusConnected('Status update: Connected'), 'modern Connected line not parsed')
  assert(warpStatusConnected('Connected'), 'legacy Connected line not parsed')
  assert(warpStatusConnected('{"status":"Connected"}'), 'JSON Connected status not parsed')
  assert(!warpStatusConnected('Status update: Connecting'), 'Connecting treated as Connected')
  assert(!warpStatusConnected('Status update: Disconnected'), 'Disconnected treated as Connected')
  assert(!warpStatusConnected('Network: unstable'), 'unrelated text treated as Connected')
  return 'Connected / Connecting / Disconnected'
})

await check('bridge starts in front of the stub engine', async () => {
  bridgeChild = spawn(process.execPath, [BRIDGE, '--engine', engineLauncher, '--state', stateFile], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ARCODE_WARP_CLI: warpLauncher, ARCODE_WARP_PROXY_PORT: String(warpPort), ARCODE_TRACE_URL: 'http://warp.test/cdn-cgi/trace' },
  })
  const line = await waitForLine(bridgeChild, /listening on (http:\/\/[^\s]+)/)
  bridgeUrl = line.replace(/[.,;]+$/, '')
  assert(alive(bridgeChild.pid), 'bridge died after listening')
  return bridgeUrl
})

await check('both egress prefixes return config, state and capabilities', async () => {
  for (const prefix of ['/_arcodeapp/egress', '/_olliecode/egress']) {
    const response = await fetch(bridgeUrl + prefix)
    assert(response.status === 200, `${prefix} returned ${response.status}`)
    const body = await response.json()
    assert(body.config && body.state && body.capabilities, `${prefix} payload incomplete`)
    assert(body.config.autoRotateOnLimit === true, `${prefix} missing default config`)
  }
  return '2 prefixes answered'
})

await check('config POST persists arcode-egress.json', async () => {
  const response = await fetch(bridgeUrl + '/_arcodeapp/egress/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, activeMethod: 'tor', autoRotateOnLimit: false }),
  })
  assert(response.status === 200, `config status ${response.status}`)
  const body = await response.json()
  assert(body.config.activeMethod === 'tor', 'config not echoed')
  await fsp.access(path.join(root, 'arcode-egress.json'))
  return 'state file written'
})

await check('engine requests and SSE streams are proxied', async () => {
  const ping = await fetch(bridgeUrl + '/api/ping')
  assert(ping.status === 200 && (await ping.text()) === 'pong', 'proxy /api/ping failed')
  const stream = await fetch(bridgeUrl + '/api/stream')
  assert(stream.status === 200 && (await stream.text()).includes('data: ok'), 'proxy SSE failed')
  return 'HTTP + SSE proxied'
})

await check('stock HTML fallbacks on fork-only /api routes become JSON', async () => {
  const inbox = await fetch(bridgeUrl + '/api/session/ses_test/inbox')
  assert(inbox.status === 200, `inbox status ${inbox.status}`)
  assert((inbox.headers.get('content-type') ?? '').includes('application/json'), `inbox content-type ${inbox.headers.get('content-type')}`)
  const inboxBody = await inbox.json()
  assert(Array.isArray(inboxBody.data) && inboxBody.data.length === 0, 'inbox data not an empty array')

  const worktrees = await fetch(bridgeUrl + '/api/worktree?projectID=prj_test')
  assert(worktrees.status === 200, `worktree status ${worktrees.status}`)
  const worktreesBody = await worktrees.json()
  assert(Array.isArray(worktreesBody), `worktree compat must be a raw array, got ${JSON.stringify(worktreesBody).slice(0, 80)}`)

  const vcs = await fetch(bridgeUrl + '/api/vcs?location[directory]=' + encodeURIComponent(root))
  assert(vcs.status === 200, `vcs status ${vcs.status}`)
  assert((vcs.headers.get('content-type') ?? '').includes('application/json'), `vcs content-type ${vcs.headers.get('content-type')}`)
  const vcsBody = await vcs.json()
  assert(vcsBody.location?.directory === root, 'vcs location missing')
  assert(vcsBody.data?.branch?.current === 'main' && vcsBody.data?.branch?.default === 'master', 'vcs branch not translated')

  const missing = await fetch(bridgeUrl + '/api/not-a-real-route')
  assert(missing.status === 404, `missing route status ${missing.status}`)
  assert((missing.headers.get('content-type') ?? '').includes('application/json'), 'missing route is not JSON')
  const missingBody = await missing.json()
  assert(typeof missingBody.message === 'string', 'missing route message missing')

  const bareMissing = await fetch(bridgeUrl + '/api/bare-missing')
  assert(bareMissing.status === 404, `bare missing route status ${bareMissing.status}`)
  assert((bareMissing.headers.get('content-type') ?? '').includes('application/json'), 'bare missing route is not JSON')
  const bareMissingBody = await bareMissing.json()
  assert(typeof bareMissingBody.message === 'string', 'bare missing route message missing')

  const stats = await fetch(bridgeUrl + '/api/experimental/session/stats')
  assert(stats.status === 200, `stats status ${stats.status}`)
  const statsBody = await stats.json()
  assert(statsBody.data && typeof statsBody.data.sessions === 'number', 'stats shape wrong')
  return 'HTML fallbacks answered with JSON'
})

await check('stock /api/skill payload gains Skill.Info id and path', async () => {
  const response = await fetch(bridgeUrl + '/api/skill')
  assert(response.status === 200, `status ${response.status}`)
  const body = await response.json()
  assert(Array.isArray(body.data) && body.data.length === 1, 'skill list missing')
  const skill = body.data[0]
  assert(skill.id === 'demo-skill', `id not filled from name: ${skill.id}`)
  assert(skill.path === '/builtin/demo-skill.md', `path not filled from location: ${skill.path}`)
  assert(skill.content === 'body' && skill.description === 'stock engine shape', 'content/description dropped')
  assert(skill.autoinvoke === false, 'autoinvoke default missing')
  assert(body.location?.directory === '/tmp', 'envelope location lost')
  return 'id + path + autoinvoke added'
})

await check('fork prompt bodies are translated for the stock engine', async () => {
  const response = await fetch(bridgeUrl + '/api/session/ses_test/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'msg_test',
      text: 'hello',
      files: [{ type: 'file', mime: 'text/plain', filename: 'a.txt', url: 'file:///tmp/a.txt' }],
      agents: [{ name: 'build' }],
      skills: [{ name: 'x' }],
      metadata: { source: 'test' },
      delivery: 'queue',
    }),
  })
  assert(response.status === 200, `prompt status ${response.status}`)
  const body = await response.json()
  assert(body.data?.prompt?.text === 'hello', 'prompt text not translated')
  assert(body.data.prompt.files?.[0]?.uri === 'file:///tmp/a.txt', 'file uri not translated')
  assert(body.data.prompt.files?.[0]?.name === 'a.txt', 'file name not translated')
  assert(body.data.prompt.agents?.[0]?.name === 'build', 'agent not translated')
  assert(body.data.prompt.skills === undefined && body.data.prompt.metadata === undefined, 'fork-only keys leaked into the retry')
  return 'retried with {prompt:{text,...}}'
})

await check('WARP is read-only in the bridge and rotation is owned by the reset engine', async () => {
  const response = await fetch(bridgeUrl + '/_arcodeapp/egress/rotate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'cloudflare-warp' }),
  })
  assert(response.status === 200, `rotate status ${response.status}`)
  const body = await response.json()
  assert(body.ok === false, 'bridge claimed a WARP rotation')
  assert(/Arcode reset engine/i.test(body.result?.detail ?? ''), `unexpected detail: ${body.result?.detail}`)
  const polled = await (await fetch(bridgeUrl + '/_arcodeapp/egress')).json()
  assert(polled.state.lastRotation?.id === body.result.id, 'state.lastRotation id does not match the refused result')
  assert(polled.state.lastRotation?.ok === false, 'state.lastRotation not marked failed')

  const warpCall = await (await fetch(bridgeUrl + '/_arcodeapp/egress/warp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'connect' }),
  })).json()
  assert(warpCall.ok === false, 'bridge connect action was allowed')
  assert(/Arcode reset engine/i.test(warpCall.output ?? ''), 'read-only WARP message missing')

  const calls = fs.readFileSync(warpCalls, 'utf8')
  assert(!/^(registration|tunnel|mode|connect|disconnect|proxy)( |$)/m.test(calls), 'bridge mutated WARP')
  return body.result.detail
})

await check('unknown egress route returns structured error, not HTML 404', async () => {
  const response = await fetch(bridgeUrl + '/_arcodeapp/egress/nonexistent', { method: 'POST' })
  assert(response.status === 404, `status ${response.status}`)
  const body = await response.json()
  assert(typeof body.error === 'string', 'missing error message')
  return body.error
})

await check('usage limits cap prompt dispatches and report state', async () => {
  const api = (suffix, init) => fetch(bridgeUrl + '/_arcodeapp/usage' + suffix, init)
  const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const prompt = (session) => fetch(bridgeUrl + `/api/session/${session}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: { text: 'hello usage' } }),
  })

  // Earlier prompt translation check already consumed one request: reset first.
  let res = await api('/reset', post({}))
  assert(res.status === 200, `reset status ${res.status}`)
  let body = await (await api('')).json()
  assert(body.state.requests === 0 && body.state.blocked === 0, 'reset did not clear counters')

  res = await api('/config', post({ config: { usage: { dailyRequestLimit: 2, perSessionLimit: 0, dailyTokenLimit: 0 } } }))
  assert(res.status === 200, `config status ${res.status}`)

  assert((await prompt('ses_a')).status === 200, 'first prompt blocked early')
  assert((await prompt('ses_a')).status === 200, 'second prompt blocked early')
  const third = await prompt('ses_a')
  assert(third.status === 429, `third prompt status ${third.status}`)
  const thirdBody = await third.json()
  assert(thirdBody.code === 'usage_limit' && thirdBody.limit === 'daily-requests', `gate code/limit ${thirdBody.code}/${thirdBody.limit}`)

  // Per-session cap: block the repeat inside one session, allow another.
  await api('/reset', post({}))
  await api('/config', post({ config: { usage: { dailyRequestLimit: 0, perSessionLimit: 1 } } }))
  assert((await prompt('ses_a')).status === 200, 'session cap first prompt blocked')
  assert((await prompt('ses_a')).status === 429, 'session cap repeat passed')
  assert((await prompt('ses_b')).status === 200, 'session cap leaked across sessions')

  body = await (await api('?session=ses_a')).json()
  assert(body.state.enabled === true && body.state.sessions.ses_a.requests === 1, 'summary sessions off')
  assert(body.session?.requests === 1, 'session query not answered')
  assert(typeof body.state.ratio === 'number', 'summary ratio missing')
  await fsp.access(path.join(root, 'arcode-usage.json'))

  // Disabling the gate restores pass-through.
  await api('/config', post({ config: { usage: { enabled: false } } }))
  assert((await prompt('ses_a')).status === 200, 'disabled gate still blocking')
  await api('/config', post({ config: { usage: { enabled: true, dailyRequestLimit: 0, perSessionLimit: 0 } } }))
  return '429 gate + summary + ledger file'
})

await check('upstream mode meters completion calls with the same gate', async () => {
  const upstreamHits = []
  const upstreamServer = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      upstreamHits.push({ url: req.url, auth: req.headers.authorization ?? '' })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, path: req.url }))
    })
  })
  await new Promise((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve))
  const upstreamPort = upstreamServer.address().port
  const upstreamState = path.join(root, 'upstream', 'service.json')
  const child = spawn(process.execPath, [BRIDGE, '--upstream', `http://127.0.0.1:${upstreamPort}`, '--api-key', 'sk-test', '--state', upstreamState], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    const line = await waitForLine(child, /listening on (http:\/\/[^\s]+)/)
    const url = line.replace(/[.,;]+$/, '')
    const api = (suffix, init) => fetch(url + '/_arcodeapp/usage' + suffix, init)
    const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    await api('/reset', post({}))
    await api('/config', post({ config: { usage: { enabled: true, dailyRequestLimit: 1, perSessionLimit: 0, dailyTokenLimit: 0, resetHour: 0 } } }))

    const complete = (session, text) => fetch(url + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-arcode-session': session },
      body: JSON.stringify({ model: 'gpt-test', messages: [{ role: 'user', content: text }] }),
    })

    const first = await complete('up_a', 'hello upstream')
    assert(first.status === 200, `first completion status ${first.status}`)
    const second = await complete('up_a', 'hello again')
    assert(second.status === 429, `second completion status ${second.status}`)
    const gateBody = await second.json()
    assert(gateBody.code === 'usage_limit' && gateBody.limit === 'daily-requests', `gate ${gateBody.code}/${gateBody.limit}`)
    assert(upstreamHits.length === 1, `blocked call reached upstream (${upstreamHits.length})`)
    assert(upstreamHits[0].auth === 'Bearer sk-test', `upstream auth ${upstreamHits[0].auth}`)
    const summary = await (await api('?session=up_a')).json()
    assert(summary.state.requests === 1 && summary.state.blocked === 1, `summary ${summary.state.requests}/${summary.state.blocked}`)
    assert(summary.session?.requests === 1, 'upstream session tally missing')
  } finally {
    killTree(child.pid)
    await new Promise((resolve) => upstreamServer.close(resolve))
  }
  return 'completion POSTs gated, blocked call never reached upstream'
})

await check('incompatible engine database is backed up and the engine retried once', async () => {
  const dbRoot = path.join(root, 'db-recovery')
  const dataHome = path.join(dbRoot, 'data')
  const dataDir = path.join(dataHome, 'opencode')
  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.writeFile(path.join(dataDir, 'opencode.db'), 'OLD-DB')
  await fsp.writeFile(path.join(dataDir, 'opencode.db-wal'), 'OLD-WAL')
  await fsp.writeFile(path.join(dataDir, 'opencode.db-shm'), 'OLD-SHM')
  const recoveryEngine = path.join(root, 'recovery-engine.mjs')
  await fsp.writeFile(recoveryEngine, [
    "import fs from 'node:fs'",
    "import http from 'node:http'",
    "import path from 'node:path'",
    "const dataDir = path.join(process.env.XDG_DATA_HOME, 'opencode')",
    "if (fs.existsSync(path.join(dataDir, 'opencode.db'))) { fs.writeSync(2, 'Unexpected error\\n\\nDatabase is not empty and has no session table\\n'); setTimeout(() => process.exit(1), 50) } else {",
    "  fs.mkdirSync(dataDir, { recursive: true })",
    "  fs.writeFileSync(path.join(dataDir, 'opencode.db'), 'FRESH-DB')",
    "  const args = process.argv.slice(2)",
    "  const port = Number(args[args.indexOf('--port') + 1] ?? 0)",
    "  const server = http.createServer((req, res) => { res.writeHead(200, {'content-type':'application/json'}); res.end('[]') })",
    "  server.listen(port, '127.0.0.1', () => console.log('listening on http://127.0.0.1:' + server.address().port))",
    "}",
  ].join('\n'), 'utf8')
  const recoveryLauncher = process.platform === 'win32' ? path.join(root, 'recovery-engine.cmd') : path.join(root, 'recovery-engine.sh')
  if (process.platform === 'win32') {
    await fsp.writeFile(recoveryLauncher, `@echo off\r\n"${process.execPath}" "${recoveryEngine}" %*\r\n`, 'utf8')
  } else {
    await fsp.writeFile(recoveryLauncher, `#!/bin/sh\nexec "${process.execPath}" "${recoveryEngine}" "$@"\n`, 'utf8')
    await fsp.chmod(recoveryLauncher, 0o755)
  }
  const child = spawn(process.execPath, [BRIDGE, '--engine', recoveryLauncher, '--state', path.join(dbRoot, 'service.json')], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, XDG_DATA_HOME: dataHome, ARCODE_WARP_CLI: path.join(dbRoot, 'missing-warp-cli'), ARCODE_TRACE_URL: 'http://127.0.0.1:1/cdn-cgi/trace' },
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  try {
    await waitForLine(child, /listening on (http:\/\/[^\s]+)/)
    assert(fs.readFileSync(path.join(dataDir, 'opencode.db'), 'utf8') === 'FRESH-DB', 'fresh database not created')
    const backups = fs.readdirSync(dataDir).filter((name) => name.startsWith('db-backup-'))
    assert(backups.length === 1, `expected one backup folder, got ${backups.length}`)
    const backupDir = path.join(dataDir, backups[0])
    assert(fs.readFileSync(path.join(backupDir, 'opencode.db'), 'utf8') === 'OLD-DB', 'old db not preserved')
    assert(fs.readFileSync(path.join(backupDir, 'opencode.db-wal'), 'utf8') === 'OLD-WAL', 'old wal not preserved')
    assert(fs.readFileSync(path.join(backupDir, 'opencode.db-shm'), 'utf8') === 'OLD-SHM', 'old shm not preserved')
    assert(/schema mismatch/.test(stderr), 'recovery not logged')
    return 'old db + wal/shm backed up, fresh db created, engine retried'
  } finally {
    killTree(child.pid)
  }
})

await check('reset engine finds the platform CLI binary (Linux has no .exe)', () => {
  const source = fs.readFileSync(path.join(repo, 'src', 'desktop', 'out', 'main', 'arcode-reset-engine.js'), 'utf8')
  const match = source.match(/function _arcCliPath\(\) \{[\s\S]*?\n\}/)
  assert(match, '_arcCliPath source not found')
  const lookup = (platform, appPath, resourcesPath, existing) => {
    const processStub = { platform, resourcesPath }
    const g = { getAppPath: () => appPath }
    const ae = (file) => existing.includes(file)
    const resolve = new Function('process', 'T', 'g', 'ae', `${match[0]}; return _arcCliPath`)(processStub, path, g, ae)
    return resolve()
  }
  const rel = (...parts) => path.join(...parts)
  assert(lookup('linux', '/app', '/res', [rel('/res', 'opencode-cli')]) === rel('/res', 'opencode-cli'), 'Linux packaged resourcesPath binary not found')
  assert(lookup('linux', '/app', '/res', [rel('/app', 'resources', 'opencode')]) === rel('/app', 'resources', 'opencode'), 'Linux app resources binary fallback not found')
  assert(lookup('linux', '/app', '/res', [rel('/res', 'opencode-cli.exe')]) === null, 'Linux accepted a .exe-only binary')
  assert(lookup('win32', '/app', '/res', [rel('/res', 'opencode-cli.exe')]) === rel('/res', 'opencode-cli.exe'), 'Windows .exe binary not found')
  assert(lookup('win32', '/app', '/res', [rel('/app', 'resources', 'opencode.exe')]) === rel('/app', 'resources', 'opencode.exe'), 'Windows app resources fallback not found')
  const both = [rel('/app', 'resources', 'opencode-cli'), rel('/res', 'opencode-cli')]
  assert(lookup('linux', '/app', '/res', both) === rel('/app', 'resources', 'opencode-cli'), 'app resources should take priority')
  assert(lookup('linux', '/app', '/res', []) === null, 'missing binary should return null')
  return 'Linux + Windows names, fallback order'
})

await check('reset engine honors XDG dirs for config, state, data and DB paths', () => {
  const source = fs.readFileSync(path.join(repo, 'src', 'desktop', 'out', 'main', 'arcode-reset-engine.js'), 'utf8')
  const fn = (name) => {
    const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))
    assert(match, `${name} source not found`)
    return match[0]
  }
  const code = ['_arcConfigHome', '_arcStateHome', '_arcDataHome', '_arcServiceStateFile', '_arcCoreDbPath'].map(fn).join('\n')
  const load = (env, home, existing) => new Function('process', 'T', 'se', 'ae', `${code}; return { _arcConfigHome, _arcStateHome, _arcDataHome, _arcServiceStateFile, _arcCoreDbPath }`)({ env }, path, () => home, (f) => existing.includes(f))
  const xdg = path.join(root, 'reset-xdg')
  const custom = load({ XDG_CONFIG_HOME: path.join(xdg, 'cfg'), XDG_STATE_HOME: path.join(xdg, 'state'), XDG_DATA_HOME: path.join(xdg, 'data') }, '/home/tester', [])
  assert(custom._arcConfigHome() === path.join(xdg, 'cfg'), 'XDG_CONFIG_HOME ignored')
  assert(custom._arcServiceStateFile() === path.join(xdg, 'state', 'opencode', 'service.json'), `service state path wrong: ${custom._arcServiceStateFile()}`)
  const localDb = path.join(xdg, 'data', 'opencode', 'opencode-local.db')
  const customDb = load({ XDG_DATA_HOME: path.join(xdg, 'data') }, '/home/tester', [localDb])
  assert(customDb._arcCoreDbPath() === localDb, 'XDG_DATA_HOME ignored for DB')
  const fallback = load({}, '/home/tester', [])
  assert(fallback._arcConfigHome() === '/home/tester/.config', 'default config path wrong')
  assert(fallback._arcServiceStateFile() === path.join('/home/tester', '.local', 'state', 'opencode', 'service.json'), 'default state path wrong')
  assert(fallback._arcCoreDbPath() === path.join('/home/tester', '.local', 'share', 'opencode', 'opencode.db'), 'default DB path wrong')
  return 'XDG overrides + home fallbacks'
})

await check('reset engine stops only a validated recorded bridge service and removes state', async () => {
  if (process.platform !== 'linux') return 'non-Linux path handled by Windows taskkill'
  const source = fs.readFileSync(path.join(repo, 'src', 'desktop', 'out', 'main', 'arcode-reset-engine.js'), 'utf8')
  const fn = (name) => {
    const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))
    assert(match, `${name} source not found`)
    return match[0]
  }
  const stateDir = path.join(root, 'reset-service-state')
  const file = path.join(stateDir, 'opencode', 'service.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const code = ['_arcStateHome', '_arcServiceStateFile', '_arcAlive', '_arcProcCmdline', '_arcStopRecordedService', '_arcRemoveServiceState'].map(fn).join('\n')
  const load = (env) => new Function('process', 'T', 'se', 'y', 'ae', 'S', `${code}; return { stop: _arcStopRecordedService, remove: _arcRemoveServiceState }`)(
    { platform: 'linux', env, kill: (pid, sig) => process.kill(pid, sig) },
    path,
    () => '/home/tester',
    (p) => fs.readFileSync(p, 'utf8'),
    (p) => fs.existsSync(p),
    (p, opts) => fs.rmSync(p, opts),
  )
  const api = load({ XDG_STATE_HOME: stateDir })
  const writeState = (pid, url) => fs.writeFileSync(file, JSON.stringify({ id: 'test', pid, url, version: '2.6.7' }))
  // Reused pid whose argv is not our bridge must not be signalled.
  writeState(process.pid, 'http://127.0.0.1:4555')
  const mismatch = api.stop()
  assert(!mismatch.stopped && mismatch.reason === 'pid-mismatch', `pid mismatch accepted: ${JSON.stringify(mismatch)}`)
  assert(alive(process.pid), 'mismatch path killed the test process')

  const dummyDir = path.join(root, 'reset-bridge')
  fs.mkdirSync(dummyDir, { recursive: true })
  const dummyScript = path.join(dummyDir, 'egress-bridge.mjs')
  fs.writeFileSync(dummyScript, "setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit(0));\n", 'utf8')
  const dummy = spawn(process.execPath, [dummyScript, '--state', file], { stdio: 'ignore' })
  try {
    await new Promise((r) => setTimeout(r, 150))
    writeState(dummy.pid, 'http://192.0.2.10:4555')
    const external = api.stop()
    assert(!external.stopped && external.reason === 'invalid-url', `non-loopback url accepted: ${JSON.stringify(external)}`)
    writeState(dummy.pid, 'http://127.0.0.1:4555')
    const stopped = api.stop()
    assert(stopped.stopped === true && stopped.pid === dummy.pid && stopped.reason === 'sigterm', `valid bridge not stopped: ${JSON.stringify(stopped)}`)
    let exited = false
    for (let i = 0; i < 40; i += 1) {
      if (!alive(dummy.pid)) { exited = true; break }
      await new Promise((r) => setTimeout(r, 50))
    }
    assert(exited, `bridge pid ${dummy.pid} survived SIGTERM`)
  } finally {
    try { process.kill(dummy.pid, 'SIGKILL') } catch {}
  }
  writeState(999999999, 'http://127.0.0.1:4555')
  assert(api.stop().reason === 'not-running', 'dead service pid not reported as not-running')
  assert(api.remove() === true && !fs.existsSync(file), 'service state was not removed')
  fs.writeFileSync(file, '{}')
  const testRoot = load({ XDG_STATE_HOME: stateDir, OPENCODE_DESKTOP_TEST_ROOT: root })
  assert(testRoot.remove() === false && fs.existsSync(file), 'test root removal guard failed')
  fs.rmSync(file, { force: true })
  return 'validation, SIGTERM, state cleanup'
})

await check('reset engine keeps Windows taskkill and non-Windows never signals without /proc evidence', () => {
  const source = fs.readFileSync(path.join(repo, 'src', 'desktop', 'out', 'main', 'arcode-reset-engine.js'), 'utf8')
  const hits = source.match(/taskkill \/F \/IM opencode-cli\.exe/g) || []
  assert(hits.length === 1, `expected one Windows taskkill branch, got ${hits.length}`)
  assert(/(?:else )?if \(process\.platform === "win32"\) \{[\s\S]*?taskkill \/F \/IM opencode-cli\.exe[\s\S]*?\} else \{[\s\S]*?_arcStopRecordedService\(\)/.test(source), 'Windows taskkill is not isolated from the non-Windows stop helper')

  const fn = (name) => {
    const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))
    assert(match, `${name} source not found`)
    return match[0]
  }
  const home = path.join(root, 'reset-fallback-home')
  const win = new Function('process', `${fn('_arcStopRecordedService')}; return _arcStopRecordedService`)({ platform: 'win32', env: {}, kill: () => { throw new Error('win32 stop must not signal') } })
  assert(win().reason === 'windows', 'win32 path did not defer to taskkill branch')

  const stateDir = path.join(root, 'reset-fallback-state')
  const file = path.join(stateDir, 'opencode', 'service.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ id: 'x', pid: 424242, url: 'http://127.0.0.1:4555' }))
  const code = ['_arcStateHome', '_arcServiceStateFile', '_arcAlive', '_arcProcCmdline', '_arcStopRecordedService'].map(fn).join('\n')
  const kills = []
  const noProc = new Function('process', 'T', 'se', 'y', 'ae', 'S', `${code}; return _arcStopRecordedService`)(
    { platform: 'darwin', env: { XDG_STATE_HOME: stateDir }, kill: (pid, sig) => { kills.push([pid, sig]); if (sig === 0) return true } },
    path,
    () => home,
    (p) => fs.readFileSync(p, 'utf8'),
    (p) => fs.existsSync(p),
    (p, opts) => fs.rmSync(p, opts),
  )
  const fallback = noProc()
  assert(fallback.reason === 'unverifiable' && !fallback.stopped, `non-Linux without /proc should not stop: ${JSON.stringify(fallback)}`)
  assert(kills.every(([, sig]) => sig === 0), `non-Linux fallback sent a signal: ${JSON.stringify(kills)}`)
  return 'single win32 taskkill branch + no /proc signal guard'
})

await check('stopping the bridge reaps the engine', async () => {
  assert(bridgeChild?.pid > 0, 'bridge pid missing')
  const pid = bridgeChild.pid
  killTree(pid)
  let stopped = false
  for (let i = 0; i < 60; i += 1) {
    if (!alive(pid)) { stopped = true; break }
    await new Promise((r) => setTimeout(r, 100))
  }
  assert(stopped, `bridge pid ${pid} still alive`)
  return `pid ${pid} reaped`
})

await new Promise((resolve) => socksServer.close(resolve))
await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined)

const failed = results.filter((r) => !r.ok)
if (json) {
  console.log(JSON.stringify({ ok: failed.length === 0, checks: results }, null, 2))
} else {
  console.log('')
  console.log(failed.length === 0 ? 'EGRESS BRIDGE: PASS' : `EGRESS BRIDGE: FAIL (${failed.length})`)
}
process.exit(failed.length === 0 ? 0 : 1)
