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

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  buildProxyTraceArgs,
  buildTorrc,
  connectViaHttpProxy,
  connectViaSocks5,
  formatUrlHost,
  mergeNoProxy,
  parseProtocolInfoCookieFile,
  parseRequestUrl,
  parseWireguardConf,
  proxyToUpstream,
  sendTorControlNewnym,
  stripIpv6Brackets,
  torPaths,
  wireproxyConfig,
  warpStatusConnected,
  translateStockEvent,
  ensureStockNativeModelConfig,
} from '../packaging/egress-bridge.mjs'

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
  "import crypto from 'node:crypto'",
  "import http from 'node:http'",
  "import zlib from 'node:zlib'",
  "const args = process.argv.slice(2)",
  "if (!args.includes('serve')) process.exit(1)",
  "if (args.includes('--service')) process.exit(1)",
  "const idx = args.indexOf('--port')",
  "const port = idx === -1 ? 0 : Number(args[idx + 1])",
  "http.createServer((req, res) => {",
  "  if (req.url === '/api/ping') { res.writeHead(200, {'content-type':'text/plain'}); res.end('pong'); return }",
  "  if (req.url === '/api/echo-size') {",
  "    const hash = crypto.createHash('sha256')",
  "    let bytes = 0",
  "    req.on('data', (chunk) => { bytes += chunk.length; hash.update(chunk) })",
  "    req.on('end', () => { res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({ bytes, sha256: hash.digest('hex') })) })",
  "    return",
  "  }",
  "  if (req.url.startsWith('/api/skill')) {",
  "    const payload = Buffer.from(JSON.stringify({location:{directory:'/tmp'},data:[{name:'demo-skill',description:'stock engine shape',location:'/builtin/demo-skill.md',content:'body'},{name:'customize-opencode',description:'builtin',location:'',content:'x'}]}), 'utf8')",
  "    const accept = String(req.headers['accept-encoding'] ?? '')",
  "    if (req.url.includes('force-gzip=1') || accept.includes('gzip')) { res.writeHead(200, {'content-type':'application/json','content-encoding':'gzip'}); res.end(zlib.gzipSync(payload)); return }",
  "    res.writeHead(200, {'content-type':'application/json'}); res.end(payload); return",
  "  }",
  "  if (req.url === '/api/stream') { res.writeHead(200, {'content-type':'text/event-stream'}); res.write('data: ok\\n\\n'); res.end(); return }",
  "  if (req.url === '/api/event') {",
  "    res.writeHead(200, {'content-type':'text/event-stream; charset=utf-8'});",
  "    const t = 1700000000000",
  "    const sid = 'ses_sse', mid = 'msg_sse', textId = 'text-0'",
  "    const send = (id, type, data) => res.write('data: ' + JSON.stringify({id, type, data}) + '\\n\\n')",
  "    send('evt_0', 'server.connected', {})",
  "    res.write(': heartbeat\\n\\n')",
  "    send('evt_1', 'session.next.step.started', {timestamp:t, sessionID:sid, assistantMessageID:mid, agent:'build', model:'mock/mock-model'})",
  "    send('evt_2', 'session.next.text.started', {timestamp:t+1, sessionID:sid, assistantMessageID:mid, textID:textId})",
  "    send('evt_3', 'session.next.text.delta', {timestamp:t+2, sessionID:sid, assistantMessageID:mid, textID:textId, delta:'hello'})",
  "    send('evt_4', 'session.next.text.ended', {timestamp:t+3, sessionID:sid, assistantMessageID:mid, textID:textId, text:'hello'})",
  "    send('evt_5', 'session.next.step.ended', {timestamp:t+4, sessionID:sid, assistantMessageID:mid, finish:'stop', cost:0, tokens:{input:10,output:5,reasoning:0,cache:{read:0,write:0}}})",
  "    res.end(); return",
  "  }",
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
  : stub
if (process.platform === 'win32') {
  await fsp.writeFile(engineLauncher, `@echo off\r\n"${process.execPath}" "${stub}" %*\r\n`, 'utf8')
}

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

await check('stock session.next SSE events translate for the fork reducer', async () => {
  const response = await fetch(bridgeUrl + '/api/event')
  assert(response.status === 200, `event status ${response.status}`)
  assert((response.headers.get('content-type') ?? '').includes('text/event-stream'), 'not an event stream')
  const text = await response.text()
  assert(text.includes('server.connected'), 'server.connected lost')
  assert(text.includes(': heartbeat'), 'heartbeat comment lost')
  assert(!text.includes('session.next.'), 'untranslated session.next event leaked')
  const events = text
    .split(/\n\n/)
    .filter((f) => f.includes('data:'))
    .map((f) => JSON.parse(f.split('\n').find((l) => l.startsWith('data:')).slice(5).trim()))
  const types = events.map((e) => e.type)
  assert(types.includes('session.execution.started'), 'execution.started missing')
  assert(types.includes('session.step.started'), 'step.started missing')
  assert(types.includes('session.text.delta'), 'text.delta missing')
  assert(types.includes('session.step.ended'), 'step.ended missing')
  assert(types.includes('session.execution.succeeded'), 'execution.succeeded missing')
  const started = events.find((e) => e.type === 'session.step.started')
  assert(started.data.started === 1700000000000 && started.created === 1700000000000, 'step.started timing missing')
  const delta = events.find((e) => e.type === 'session.text.delta')
  assert(delta.data.delta === 'hello' && delta.created === 1700000000002, 'text delta shape wrong')
  return 'session.execution / step / text events translated'
})

await check('native opencode models are rewritten to aisdk in global config', async () => {
  const cfgRoot = path.join(root, 'xdg-native')
  const cacheDir = path.join(cfgRoot, 'cache', 'opencode')
  const configDir = path.join(cfgRoot, 'config', 'opencode')
  await fsp.mkdir(cacheDir, { recursive: true })
  await fsp.mkdir(configDir, { recursive: true })
  await fsp.writeFile(path.join(cacheDir, 'models.json'), JSON.stringify({
    opencode: {
      models: {
        'native-one': { id: 'native-one', provider: { api: 'https://opencode.ai/inference/openai/v1' } },
        'aisdk-one': { id: 'aisdk-one', provider: { npm: '@ai-sdk/openai', api: 'https://opencode.ai/inference/openai/v1' } },
      },
    },
  }), 'utf8')
  await fsp.writeFile(path.join(configDir, 'opencode.jsonc'), JSON.stringify({
    provider: { custom: { npm: '@ai-sdk/openai-compatible', models: { keep: { name: 'Keep' } } } },
  }), 'utf8')
  const result = ensureStockNativeModelConfig({
    HOME: cfgRoot,
    XDG_CONFIG_HOME: path.join(cfgRoot, 'config'),
    XDG_CACHE_HOME: path.join(cfgRoot, 'cache'),
  })
  assert(result.changed === true, 'config was not updated')
  const saved = JSON.parse(fs.readFileSync(result.file, 'utf8'))
  assert(saved.provider.custom.models.keep.name === 'Keep', 'existing provider clobbered')
  assert(saved.provider.opencode.models['native-one'].provider.npm === '@ai-sdk/openai-compatible', 'native npm missing')
  assert(saved.provider.opencode.models['native-one'].provider.api === 'https://opencode.ai/inference/openai/v1', 'native api missing')
  assert(saved.provider.opencode.models['aisdk-one'] === undefined, 'aisdk model needlessly rewritten')
  const second = ensureStockNativeModelConfig({
    HOME: cfgRoot,
    XDG_CONFIG_HOME: path.join(cfgRoot, 'config'),
    XDG_CACHE_HOME: path.join(cfgRoot, 'cache'),
  })
  assert(second.changed === false, 'second run was not idempotent')
  return 'merged native-one -> aisdk, custom preserved'
})

await check('stock HTML fallbacks on fork-only /api routes become JSON', async () => {
  const inbox = await fetch(bridgeUrl + '/api/session/ses_test/inbox')
  assert(inbox.status === 200, `inbox status ${inbox.status}`)
  assert((inbox.headers.get('content-type') ?? '').includes('application/json'), `inbox content-type ${inbox.headers.get('content-type')}`)
  const inboxBody = await inbox.json()
  assert(Array.isArray(inboxBody.data) && inboxBody.data.length === 0, 'inbox data not an empty array')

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
  assert(Array.isArray(body.data) && body.data.length === 2, 'skill list missing')
  const skill = body.data.find((item) => item.name === 'demo-skill')
  assert(skill, 'demo-skill missing')
  assert(skill.id === 'demo-skill', `id not filled from name: ${skill.id}`)
  assert(skill.path === '/builtin/demo-skill.md', `path not filled from location: ${skill.path}`)
  assert(skill.content === 'body' && skill.description === 'stock engine shape', 'content/description dropped')
  assert(skill.autoinvoke === false, 'autoinvoke default missing')
  const builtin = body.data.find((item) => item.name === 'customize-opencode')
  assert(builtin, 'built-in skill missing')
  assert(builtin.id === 'customize-opencode', `builtin id not filled: ${builtin.id}`)
  assert(typeof builtin.path === 'string' && typeof builtin.autoinvoke === 'boolean', 'builtin shape incomplete')
  assert(body.location?.directory === '/tmp', 'envelope location lost')
  return 'id + path + autoinvoke added'
})

await check('gzip-compressed /api/skill is decoded before normalization', async () => {
  const response = await fetch(bridgeUrl + '/api/skill?force-gzip=1', {
    headers: { 'accept-encoding': 'gzip, deflate, br' },
  })
  assert(response.status === 200, `status ${response.status}`)
  assert(!response.headers.get('content-encoding'), `content-encoding leaked: ${response.headers.get('content-encoding')}`)
  const body = await response.json()
  assert(Array.isArray(body.data) && body.data.length === 2, 'compressed skill list missing')
  for (const skill of body.data) {
    assert(typeof skill.id === 'string' && skill.id.length > 0, `${skill.name} missing Skill.ID`)
    assert(typeof skill.path === 'string', `${skill.name} missing path`)
    assert(typeof skill.autoinvoke === 'boolean', `${skill.name} missing autoinvoke`)
  }
  return 'gzip decoded and normalized'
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
    await fetch(url + '/_arcodeapp/egress/config', post({ activeMethod: 'direct' }))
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

await check('torrc quoting, geoip file vs dir, and configured Tor ports', async () => {
  const dirRoot = path.join(root, 'tor dir spaces')
  const fileGeoDir = path.join(dirRoot, 'file-layout')
  const dirGeoDir = path.join(dirRoot, 'dir-layout')
  await fsp.mkdir(fileGeoDir, { recursive: true })
  await fsp.mkdir(path.join(dirGeoDir, 'geoip'), { recursive: true })
  await fsp.writeFile(path.join(fileGeoDir, 'geoip'), 'v4')
  await fsp.writeFile(path.join(fileGeoDir, 'geoip6'), 'v6')
  await fsp.writeFile(path.join(dirGeoDir, 'geoip', 'geoip'), 'v4')

  const fileRc = buildTorrc({
    socksPort: 9150,
    controlPort: 9151,
    data: path.join(dirRoot, 'data dir'),
    log: path.join(dirRoot, 'tor log.txt'),
    geoip: path.join(fileGeoDir, 'geoip'),
  })
  assert(fileRc.includes('DataDirectory "') && fileRc.includes('/data dir"'), `DataDirectory not quoted: ${fileRc}`)
  assert(fileRc.includes('Log notice file "') && fileRc.includes('/tor log.txt"'), `Log not quoted: ${fileRc}`)
  assert(!fileRc.includes('\\'), `Backslash leaked into torrc: ${fileRc}`)
  assert(fileRc.includes('/file-layout/geoip"'), `GeoIPFile wrong for file layout: ${fileRc}`)
  assert(fileRc.includes('/file-layout/geoip6"'), `GeoIPv6File missing for file layout: ${fileRc}`)

  const dirRc = buildTorrc({
    socksPort: 9150,
    controlPort: 9151,
    data: path.join(dirRoot, 'data'),
    log: path.join(dirRoot, 'tor.log'),
    geoip: path.join(dirGeoDir, 'geoip'),
  })
  assert(dirRc.includes('/dir-layout/geoip/geoip"'), `GeoIPFile wrong for dir layout: ${dirRc}`)
  assert(!dirRc.includes('GeoIPv6File'), `GeoIPv6File emitted when missing: ${dirRc}`)

  const customTor = torPaths(root, { torSocksPort: 9250, torControlPort: 9251 })
  assert(customTor.socksPort === 9250 && customTor.controlPort === 9251, 'configured Tor ports ignored')
  const autoControl = torPaths(root, { torSocksPort: 9350 })
  assert(autoControl.socksPort === 9350 && autoControl.controlPort === 9351, 'derived Tor control port wrong')
  return 'quoting + file/dir geoip + configured ports'
})

await check('Tor control-port auth validates AUTHENTICATE and SIGNAL NEWNYM sequentially', async () => {
  const cookieBytes = crypto.randomBytes(32)
  const cookieHex = cookieBytes.toString('hex')
  const cookieFile = path.join(root, 'control_auth_cookie')
  await fsp.writeFile(cookieFile, cookieBytes)

  const startMockTorControl = async (handler) => {
    const commands = []
    const srv = net.createServer((socket) => {
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        let nl
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, '')
          buf = buf.slice(nl + 1)
          commands.push(line)
          handler(line, socket)
        }
      })
      socket.on('error', () => {})
    })
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
    return { port: srv.address().port, commands, close: () => new Promise((r) => srv.close(r)) }
  }

  // Happy path
  const okSrv = await startMockTorControl((line, sock) => {
    if (line === `AUTHENTICATE ${cookieHex}`) sock.write('250 OK\r\n')
    else if (line === 'SIGNAL NEWNYM') sock.write('250 OK\r\n')
    else if (line === 'QUIT') { sock.write('250 closing connection\r\n'); sock.end() }
    else sock.write('515 Bad command\r\n')
  })
  try {
    const ok = await sendTorControlNewnym(okSrv.port, cookieFile, { cookieWaitMs: 200, discoverCookie: false })
    assert(ok === true, 'happy path failed')
    assert(okSrv.commands[0] === `AUTHENTICATE ${cookieHex}`, `unexpected auth cmd: ${okSrv.commands[0]}`)
    assert(okSrv.commands[1] === 'SIGNAL NEWNYM', `unexpected signal cmd: ${okSrv.commands[1]}`)
  } finally {
    await okSrv.close()
  }

  // AUTHENTICATE 250 + SIGNAL NEWNYM 552 must reject (no global /250[- ]OK/ false-pass)
  const failNewnymSrv = await startMockTorControl((line, sock) => {
    if (line === `AUTHENTICATE ${cookieHex}`) sock.write('250 OK\r\n')
    else if (line === 'SIGNAL NEWNYM') sock.write('552 Unrecognized signal\r\n')
    else if (line === 'QUIT') { sock.write('250 closing\r\n'); sock.end() }
  })
  try {
    let err = null
    try {
      await sendTorControlNewnym(failNewnymSrv.port, cookieFile, { cookieWaitMs: 200, discoverCookie: false })
    } catch (e) { err = e }
    assert(err && /NEWNYM rejected: 552/.test(err.message), `expected 552 rejection, got: ${err?.message}`)
  } finally {
    await failNewnymSrv.close()
  }

  // 515 wrong cookie length error
  const badCookieSrv = await startMockTorControl((line, sock) => {
    if (line.startsWith('AUTHENTICATE')) sock.write('515 Authentication failed: Wrong length on authentication cookie.\r\n')
    else if (line === 'QUIT') sock.end()
  })
  try {
    let err = null
    try {
      await sendTorControlNewnym(badCookieSrv.port, cookieFile, { cookieWaitMs: 200, discoverCookie: false })
    } catch (e) { err = e }
    assert(err && /515 Authentication failed/.test(err.message), `expected 515 rejection, got: ${err?.message}`)
  } finally {
    await badCookieSrv.close()
  }

  // PROTOCOLINFO 1 COOKIEFILE discovery when default cookie path does not exist
  const protoSrv = await startMockTorControl((line, sock) => {
    if (line === 'PROTOCOLINFO 1') {
      const escaped = cookieFile.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      sock.write(`250-PROTOCOLINFO 1\r\n250-AUTH METHODS=COOKIE,SAFECOOKIE COOKIEFILE="${escaped}"\r\n250 OK\r\n`)
    } else if (line === `AUTHENTICATE ${cookieHex}`) sock.write('250 OK\r\n')
    else if (line === 'SIGNAL NEWNYM') sock.write('250 OK\r\n')
    else if (line === 'QUIT') { sock.write('250 closing\r\n'); sock.end() }
  })
  try {
    assert(parseProtocolInfoCookieFile('250-AUTH METHODS=COOKIE COOKIEFILE="C:\\\\a b\\\\cookie"') === 'C:\\a b\\cookie', 'COOKIEFILE parse failed')
    const ok = await sendTorControlNewnym(protoSrv.port, path.join(root, 'missing_cookie'), { cookieWaitMs: 0, discoverCookie: true })
    assert(ok === true, 'PROTOCOLINFO discovery failed')
  } finally {
    await protoSrv.close()
  }
  return 'happy + 552 + 515 + PROTOCOLINFO'
})

await check('wireproxyConfig handles mixed-case keys, multi-[Peer], and omits blank auth', () => {
  const conf = [
    '[interface]',
    'privatekey = abc123=',
    'address = 10.9.0.2/32',
    'dns = 1.1.1.1',
    '[PEER]',
    'PublicKey = peerOne=',
    'Endpoint = 198.51.100.1:51820',
    '[peer]',
    'publickey = peerTwo=',
    'allowedips = 0.0.0.0/0',
  ].join('\n')
  const parsed = parseWireguardConf(conf)
  assert(parsed.interface?.length === 1 && parsed.peer?.length === 2, 'multi-[Peer] parse failed')
  const out = wireproxyConfig(conf, 9085)
  assert(out.includes('PrivateKey = abc123='), 'PrivateKey missing')
  assert(out.includes('Address = 10.9.0.2/32'), 'Address missing')
  assert(out.includes('DNS = 1.1.1.1'), 'DNS missing')
  assert((out.match(/\[Peer\]/g) ?? []).length === 2, `expected 2 [Peer] blocks:\n${out}`)
  assert(out.includes('PublicKey = peerOne=') && out.includes('publickey = peerTwo='), 'peer entries lost')
  assert(out.includes('BindAddress = 127.0.0.1:9085'), 'Socks5 BindAddress missing')
  assert(!/Username\s*=/.test(out) && !/Password\s*=/.test(out), 'blank Username/Password should be omitted')
  return 'mixed-case + 2 peers + no blank auth'
})

await check('buildProxyTraceArgs uses --proxy-user, defaults ports, and rejects viaWarp', () => {
  const httpArgs = buildProxyTraceArgs('http://u%201:p%3A2@proxy.example.com', false)
  assert(httpArgs.includes('--proxy-user'), 'missing --proxy-user')
  assert(!httpArgs.includes('--proxy-userpwd'), 'invalid --proxy-userpwd still present')
  assert(httpArgs.includes('http://proxy.example.com:80'), `expected default port 80: ${httpArgs.join(' ')}`)
  assert(httpArgs.includes('u 1:p:2'), `decoded creds missing: ${httpArgs.join(' ')}`)

  const httpsArgs = buildProxyTraceArgs('https://proxy.example.com', false)
  assert(httpsArgs.includes('https://proxy.example.com:443'), 'expected default port 443')

  const socksArgs = buildProxyTraceArgs('socks5h://proxy.example.com', false)
  assert(socksArgs.includes('proxy.example.com:1080'), 'expected default port 1080')

  let warpErr = null
  try { buildProxyTraceArgs('http://proxy.example.com:8080', true) } catch (e) { warpErr = e }
  assert(warpErr && /not supported/i.test(warpErr.message), 'viaWarp should reject instead of passing conflicting flags')
  return '--proxy-user + 80/443/1080 + viaWarp guard'
})

await check('proxyToUpstream routes through local HTTP and SOCKS5 proxies', async () => {
  const targetSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, path: req.url, host: req.headers.host }))
  })
  await new Promise((r) => targetSrv.listen(0, '127.0.0.1', r))
  const targetPort = targetSrv.address().port

  let httpConnects = 0
  const httpProxySrv = http.createServer()
  httpProxySrv.on('connect', (req, clientSock) => {
    httpConnects += 1
    const [host, portStr] = req.url.split(':')
    const up = net.connect(Number(portStr), host, () => {
      clientSock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      up.pipe(clientSock)
      clientSock.pipe(up)
    })
    up.on('error', () => clientSock.destroy())
    clientSock.on('error', () => up.destroy())
  })
  await new Promise((r) => httpProxySrv.listen(0, '127.0.0.1', r))
  const httpProxyPort = httpProxySrv.address().port

  let socksConnects = 0
  const socksProxySrv = net.createServer((clientSock) => {
    let stage = 'greet'
    let buf = Buffer.alloc(0)
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (stage === 'greet') {
        if (buf.length < 2 || buf.length < 2 + buf[1]) return
        const n = buf[1]
        buf = buf.subarray(2 + n)
        clientSock.write(Buffer.from([0x05, 0x00]))
        stage = 'req'
      }
      if (stage === 'req') {
        if (buf.length < 5) return
        const atyp = buf[3]
        if (atyp !== 0x03) { clientSock.destroy(); return }
        const hostLen = buf[4]
        const need = 7 + hostLen
        if (buf.length < need) return
        const host = buf.subarray(5, 5 + hostLen).toString('utf8')
        const port = buf.readUInt16BE(5 + hostLen)
        const leftover = buf.subarray(need)
        clientSock.off('data', onData)
        socksConnects += 1
        const up = net.connect(port, host, () => {
          clientSock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
          if (leftover.length) up.write(leftover)
          up.pipe(clientSock)
          clientSock.pipe(up)
        })
        up.on('error', () => clientSock.destroy())
        clientSock.on('error', () => up.destroy())
      }
    }
    clientSock.on('data', onData)
    clientSock.on('error', () => {})
  })
  await new Promise((r) => socksProxySrv.listen(0, '127.0.0.1', r))
  const socksProxyPort = socksProxySrv.address().port

  const viaHttpBridge = http.createServer((req, res) => {
    proxyToUpstream(req, res, { upstream: `http://127.0.0.1:${targetPort}`, headers: {} }, `http://127.0.0.1:${httpProxyPort}`)
  })
  const viaSocksBridge = http.createServer((req, res) => {
    proxyToUpstream(req, res, { upstream: `http://127.0.0.1:${targetPort}`, headers: {} }, `socks5h://127.0.0.1:${socksProxyPort}`)
  })
  const viaHttpsProxyBridge = http.createServer((req, res) => {
    proxyToUpstream(req, res, { upstream: `https://127.0.0.1:${targetPort}`, headers: {} }, `http://127.0.0.1:${httpProxyPort}`)
  })
  await Promise.all([
    new Promise((r) => viaHttpBridge.listen(0, '127.0.0.1', r)),
    new Promise((r) => viaSocksBridge.listen(0, '127.0.0.1', r)),
    new Promise((r) => viaHttpsProxyBridge.listen(0, '127.0.0.1', r)),
  ])

  try {
    const r1 = await fetch(`http://127.0.0.1:${viaHttpBridge.address().port}/v1/test`)
    assert(r1.status === 200 && (await r1.json()).path === '/v1/test', 'HTTP proxy upstream failed')
    assert(httpConnects === 1, `expected 1 HTTP CONNECT, got ${httpConnects}`)

    const r2 = await fetch(`http://127.0.0.1:${viaSocksBridge.address().port}/v1/socks`)
    assert(r2.status === 200 && (await r2.json()).path === '/v1/socks', 'SOCKS5 proxy upstream failed')
    assert(socksConnects === 1, `expected 1 SOCKS5 CONNECT, got ${socksConnects}`)

    // Target speaks plain HTTP so TLS fails after CONNECT, proving HTTPS also went through the proxy.
    const r3 = await fetch(`http://127.0.0.1:${viaHttpsProxyBridge.address().port}/v1/tls`)
    assert(r3.status === 502, `expected 502 from non-TLS target over CONNECT, got ${r3.status}`)
    assert(httpConnects === 2, `HTTPS request bypassed HTTP proxy (connects=${httpConnects})`)
  } finally {
    await Promise.all([
      new Promise((r) => viaHttpBridge.close(r)),
      new Promise((r) => viaSocksBridge.close(r)),
      new Promise((r) => viaHttpsProxyBridge.close(r)),
      new Promise((r) => httpProxySrv.close(r)),
      new Promise((r) => socksProxySrv.close(r)),
      new Promise((r) => targetSrv.close(r)),
    ])
  }
  return 'HTTP + SOCKS5 + HTTPS CONNECT proxied'
})

await check('IPv6 bracket stripping, RFC guards, and EOF handshake rejection', async () => {
  assert(stripIpv6Brackets('[::1]') === '::1', 'brackets not stripped')
  assert(formatUrlHost('::1') === '[::1]', 'IPv6 host not bracketed')
  assert(formatUrlHost('127.0.0.1') === '127.0.0.1', 'IPv4 should stay unbracketed')

  // RFC 1928 255-byte hostname limit
  let lenErr = null
  try { await connectViaSocks5('socks5://127.0.0.1:1', 'a'.repeat(256), 80) } catch (e) { lenErr = e }
  assert(lenErr && /255/.test(lenErr.message), 'expected 255-byte hostname guard')

  // EOF during SOCKS5 and HTTP proxy handshakes must reject instead of hanging
  const openSockets = new Set()
  const track = (sock) => { openSockets.add(sock); sock.on('close', () => openSockets.delete(sock)); sock.on('error', () => {}) }
  const eofSrv = net.createServer((sock) => { track(sock); sock.end() })
  await new Promise((r) => eofSrv.listen(0, '127.0.0.1', r))
  const eofPort = eofSrv.address().port

  // Unoffered 0x02 auth method must be rejected
  const authMismatchSrv = net.createServer((sock) => {
    track(sock)
    sock.once('data', () => sock.write(Buffer.from([0x05, 0x02])))
  })
  await new Promise((r) => authMismatchSrv.listen(0, '127.0.0.1', r))
  const mismatchPort = authMismatchSrv.address().port

  try {
    let sErr = null
    try { await connectViaSocks5(`socks5://127.0.0.1:${eofPort}`, '[::1]', 443) } catch (e) { sErr = e }
    assert(sErr && /closed/i.test(sErr.message), `expected SOCKS5 EOF error, got: ${sErr?.message}`)

    let hErr = null
    try { await connectViaHttpProxy(`http://127.0.0.1:${eofPort}`, '[::1]', 443) } catch (e) { hErr = e }
    assert(hErr && /closed/i.test(hErr.message), `expected HTTP proxy EOF error, got: ${hErr?.message}`)

    let mErr = null
    try { await connectViaSocks5(`socks5://127.0.0.1:${mismatchPort}`, 'example.test', 443) } catch (e) { mErr = e }
    assert(mErr && /rejected/i.test(mErr.message), `expected unoffered 0x02 rejection, got: ${mErr?.message}`)
  } finally {
    for (const s of openSockets) s.destroy()
    await new Promise((r) => eofSrv.close(r))
    await new Promise((r) => authMismatchSrv.close(r))
  }
  return 'IPv6 + 255-byte + EOF + 0x02 guard'
})

await check('mergeNoProxy preserves existing entries and adds loopback', () => {
  const merged = mergeNoProxy('corp.internal, example.com')
  assert(merged === 'corp.internal,example.com,127.0.0.1,localhost,::1', `unexpected mergeNoProxy: ${merged}`)
  const dedup = mergeNoProxy('localhost,::1,corp.internal')
  assert(dedup === 'localhost,::1,corp.internal,127.0.0.1', `duplicate entry: ${dedup}`)
  return merged
})

await check('SSRF protocol-relative and malformed URLs return 400', async () => {
  assert(parseRequestUrl('//127.0.0.1:9999/secret') === null, 'protocol-relative URL accepted')
  assert(parseRequestUrl('/\\evil.test/x') === null, 'backslash URL accepted')
  assert(parseRequestUrl('http://evil.test/x') === null, 'absolute URL accepted')
  assert(parseRequestUrl('/api/ping?a=1')?.pathname === '/api/ping', 'valid origin-form URL rejected')

  const rawGet = (rawPath) => new Promise((resolve, reject) => {
    const parsed = new URL(bridgeUrl)
    const req = http.request({ hostname: parsed.hostname, port: parsed.port, path: rawPath, method: 'GET' }, (res) => {
      res.resume()
      res.once('end', () => resolve(res.statusCode))
    })
    req.once('error', reject)
    req.end()
  })
  assert((await rawGet('//127.0.0.1:9999/secret')) === 400, 'protocol-relative path did not return 400')
  assert((await rawGet('/\\evil.test/x')) === 400, 'backslash path did not return 400')
  return '//host and /\\host returned 400'
})

await check('>1 MiB egress body returns 413 and non-prompt engine POST streams intact', async () => {
  const big = Buffer.alloc(1024 * 1024 + 65536, 0x61)
  const expectedHash = crypto.createHash('sha256').update(big).digest('hex')

  const egressRes = await fetch(bridgeUrl + '/_arcodeapp/egress/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: big,
  })
  assert(egressRes.status === 413, `expected 413 on >1 MiB egress POST, got ${egressRes.status}`)

  const engineRes = await fetch(bridgeUrl + '/api/echo-size', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: big,
  })
  assert(engineRes.status === 200, `expected 200 on >1 MiB engine stream, got ${engineRes.status}`)
  const echoed = await engineRes.json()
  assert(echoed.bytes === big.length && echoed.sha256 === expectedHash, `stream mismatch: ${JSON.stringify(echoed)}`)
  return `${big.length} bytes streamed intact; egress 413`
})

await check('stopping the bridge reaps both bridge and engine', async () => {
  assert(bridgeChild?.pid > 0, 'bridge pid missing')
  const pid = bridgeChild.pid
  let enginePid = null
  try {
    const lock = JSON.parse(await fsp.readFile(path.join(root, 'bridge.json'), 'utf8'))
    if (Number.isInteger(lock?.enginePid) && lock.enginePid > 0) enginePid = lock.enginePid
  } catch {}
  assert(enginePid > 0, 'bridge.json missing enginePid')

  killTree(pid)
  let bridgeStopped = false
  let engineStopped = false
  for (let i = 0; i < 60; i += 1) {
    if (!alive(pid)) bridgeStopped = true
    if (!alive(enginePid)) engineStopped = true
    if (bridgeStopped && engineStopped) break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert(bridgeStopped, `bridge pid ${pid} still alive`)
  assert(engineStopped, `engine pid ${enginePid} still alive`)
  return `bridge ${pid} + engine ${enginePid} reaped`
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
