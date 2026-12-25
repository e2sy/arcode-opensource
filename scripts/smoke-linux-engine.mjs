#!/usr/bin/env node
// End-to-end smoke against a real OpenCode 2.6.7 engine on Linux.
//
// Starts the engine behind the stock-engine service shim and egress bridge in
// isolated HOME/XDG directories, points one custom provider at a local mock
// OpenAI-compatible server (no external model traffic), then checks the fork
// routes and two sequential prompts on the same session.
//
// Usage:
//   node scripts/smoke-linux-engine.mjs --engine /abs/opencode-cli [--json]
//   ARCODE_SMOKE_ENGINE=/abs/opencode-cli node scripts/smoke-linux-engine.mjs

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DEFAULT_LINUX_ENGINE_VERSION } from './fetch-engine.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SHIM = path.join(repo, 'packaging', 'stock-engine-service.js')
const BRIDGE = path.join(repo, 'packaging', 'egress-bridge.mjs')
const jsonOut = process.argv.includes('--json')
const engineArg = process.argv.indexOf('--engine')
const engine = path.resolve(engineArg !== -1 ? process.argv[engineArg + 1] ?? '' : process.env.ARCODE_SMOKE_ENGINE ?? '')

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail })
  if (!jsonOut) console.log(`  [${ok ? 'ok' : 'fail'}] ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error(`${name}: ${detail ?? 'failed'}`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

if (process.platform !== 'linux') {
  console.error('smoke-linux-engine: Linux-only verification')
  process.exit(2)
}
if (!engine || !fs.existsSync(engine)) {
  console.error('smoke-linux-engine: pass --engine /path/to/opencode-cli (OpenCode 2.6.7)')
  process.exit(2)
}

const version = spawnSync(engine, ['--version'], { encoding: 'utf8', timeout: 10000 })
if (version.status !== 0 || !version.stdout.includes(DEFAULT_LINUX_ENGINE_VERSION)) {
  console.error(`smoke-linux-engine: expected official OpenCode ${DEFAULT_LINUX_ENGINE_VERSION}; got ${(version.stdout || version.stderr || '').trim()}`)
  process.exit(2)
}

const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'arcode-smoke-engine-'))
const project = path.join(root, 'project')
const dirs = {
  home: path.join(root, 'home'),
  config: path.join(root, 'config'),
  data: path.join(root, 'data'),
  cache: path.join(root, 'cache'),
  state: path.join(root, 'state'),
  tmp: path.join(root, 'tmp'),
}
for (const dir of [project, path.join(dirs.config, 'opencode'), ...Object.values(dirs)]) {
  await fsp.mkdir(dir, { recursive: true })
}

const calls = []
let replyCount = 0
const mock = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model', created: 0, owned_by: 'mock' }] }))
      return
    }
    if (req.method === 'POST' && req.url.includes('/chat/completions')) {
      calls.push(body)
      replyCount += 1
      const created = Math.floor(Date.now() / 1000)
      const chunk = (obj) => `data: ${JSON.stringify(obj)}\n\n`
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      res.write(chunk({ id: `chatcmpl-${replyCount}`, object: 'chat.completion.chunk', created, model: 'mock-model', choices: [{ index: 0, delta: { role: 'assistant', content: `MOCK_REPLY_${replyCount}` }, finish_reason: null }] }))
      res.write(chunk({ id: `chatcmpl-${replyCount}`, object: 'chat.completion.chunk', created, model: 'mock-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
})
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
const mockPort = mock.address().port
await fsp.writeFile(path.join(dirs.config, 'opencode', 'opencode.json'), JSON.stringify({
  $schema: 'https://opencode.ai/config.json',
  model: 'mock/mock-model',
  providers: {
    mock: {
      name: 'Mock',
      package: '@ai-sdk/openai-compatible',
      env: ['MOCK_API_KEY'],
      settings: { baseURL: `http://127.0.0.1:${mockPort}/v1` },
      models: { 'mock-model': { modelID: 'mock-model', name: 'Mock', type: 'chat' } },
    },
  },
}, null, 2))

const stateFile = path.join(dirs.state, 'opencode', 'service.json')
const env = {
  ...process.env,
  HOME: dirs.home,
  XDG_CONFIG_HOME: dirs.config,
  XDG_DATA_HOME: dirs.data,
  XDG_CACHE_HOME: dirs.cache,
  XDG_STATE_HOME: dirs.state,
  TMPDIR: dirs.tmp,
  MOCK_API_KEY: 'mock-key',
}
const shim = await import(pathToFileURL(SHIM).href)
let endpoint = null
let bridgePid = null
let passed = false
try {
  if (!jsonOut) console.log('== Linux engine smoke (official 2.6.7, local mock provider)')
  const found = await shim.ensure({ file: stateFile, version: DEFAULT_LINUX_ENGINE_VERSION, command: [engine, 'serve', '--service'], bridge: BRIDGE, env })
  endpoint = found.url
  const state = JSON.parse(await fsp.readFile(stateFile, 'utf8'))
  bridgePid = state.pid
  check('stock shim + bridge start and record service.json', /^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint) && Number.isInteger(bridgePid) && bridgePid > 0, `bridge pid ${bridgePid}`)

  const req = async (method, pathname, body, timeout = 15000) => {
    const response = await fetch(endpoint + pathname, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch {}
    return { status: response.status, data, text }
  }

  const egress = await req('GET', '/_arcodeapp/egress')
  check('/_arcodeapp/egress is JSON from the bridge', egress.status === 200 && Boolean(egress.data?.config && egress.data?.state && egress.data?.capabilities))
  const egressAlt = await req('GET', '/_olliecode/egress')
  check('/_olliecode/egress alias also works', egressAlt.status === 200 && Boolean(egressAlt.data?.config && egressAlt.data?.state))

  const info = await req('GET', '/api/info')
  check('/api/info reflects the pinned engine', info.status === 200 && String(info.data?.version).includes(DEFAULT_LINUX_ENGINE_VERSION), `version ${info.data?.version}`)
  const skill = await req('GET', `/api/skill?location[directory]=${encodeURIComponent(project)}`)
  check('/api/skill returns a normalized array', skill.status === 200 && Array.isArray(skill.data?.data) && skill.data.data.every((item) => typeof item.id === 'string' && typeof item.path === 'string'))
  const provider = await req('GET', `/api/provider?location[directory]=${encodeURIComponent(project)}`)
  check('/api/provider answers through the bridge', provider.status === 200 && Array.isArray(provider.data?.data) && provider.data.location?.directory === project)
  const model = await req('GET', `/api/model?location[directory]=${encodeURIComponent(project)}`)
  check('/api/model answers with the location envelope', model.status === 200 && Array.isArray(model.data?.data) && model.data.location?.directory === project)

  const created = await req('POST', '/api/session', { title: 'smoke', location: { directory: project } })
  const sid = created.data?.data?.id
  const projectID = created.data?.data?.projectID
  check('POST /api/session creates a session', created.status === 200 && typeof sid === 'string' && Boolean(projectID), `session ${sid}`)
  const worktree = await req('GET', `/api/worktree?projectID=${encodeURIComponent(projectID)}`)
  check('/api/worktree returns the raw array', worktree.status === 200 && Array.isArray(worktree.data), `status ${worktree.status} type ${Array.isArray(worktree.data) ? 'array' : typeof worktree.data}`)

  const messages = async () => {
    const res = await req('GET', `/api/session/${encodeURIComponent(sid)}/message?limit=50&order=asc`)
    return { ...res, data: res.data }
  }
  const waitFor = async (predicate, timeoutMs = 20000) => {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      last = await messages()
      if (predicate(last)) return last
      await sleep(100)
    }
    throw new Error(`timed out waiting for session response (${last?.status}): ${String(last?.text ?? '').slice(0, 300)}`)
  }

  const first = await req('POST', `/api/session/${encodeURIComponent(sid)}/prompt`, { text: 'hello one', resume: true })
  check('first prompt accepted (fork-shaped body)', first.status === 200 && first.data?.data?.payload?.text === 'hello one')
  await waitFor((res) => res.status === 200 && res.text.includes('MOCK_REPLY_1'))
  check('first prompt reached the mock provider', calls.length === 1 && calls[0].includes('hello one'))

  const second = await req('POST', `/api/session/${encodeURIComponent(sid)}/prompt`, { text: 'hello two', resume: true })
  check('follow-up prompt accepted on the same session', second.status === 200 && second.data?.data?.payload?.text === 'hello two')
  const afterSecond = await waitFor((res) => res.status === 200 && res.text.includes('MOCK_REPLY_2'))
  check('follow-up prompt reached the mock provider', calls.length === 2 && calls[1].includes('hello two') && calls[1].includes('MOCK_REPLY_1'))
  check('session keeps both replies', afterSecond.text.includes('MOCK_REPLY_1') && afterSecond.text.includes('MOCK_REPLY_2'))

  const childFile = `/proc/${bridgePid}/task/${bridgePid}/children`
  const enginePid = Number((fs.readFileSync(childFile, 'utf8').trim().split(/\s+/)[0]) || 0)
  check('bridge spawned the real engine child', Number.isInteger(enginePid) && enginePid > 0 && alive(enginePid), `engine pid ${enginePid}`)
  await shim.stop({ file: stateFile })
  let stopped = false
  for (let i = 0; i < 60; i += 1) {
    if (!fs.existsSync(stateFile) && !alive(bridgePid) && !alive(enginePid)) { stopped = true; break }
    await sleep(50)
  }
  check('shim.stop removes service state and reaps bridge + engine', stopped)
  passed = true
} catch (err) {
  if (!jsonOut) console.error(`  smoke error: ${err.message}`)
  if (!results.some((r) => !r.ok)) results.push({ name: 'smoke run', ok: false, detail: err.message })
} finally {
  try { await shim.stop({ file: stateFile }) } catch {}
  await new Promise((resolve) => mock.close(resolve))
  if (passed) await fsp.rm(root, { recursive: true, force: true })
  else if (!jsonOut) console.error(`  kept diagnostics directory: ${root}`)
}
const ok = passed && results.every((r) => r.ok)
if (jsonOut) console.log(JSON.stringify({ ok, engine, results }, null, 2))
else console.log(ok ? `SMOKE ENGINE: PASS (${results.length} checks)` : `SMOKE ENGINE: FAIL (${results.filter((r) => r.ok).length}/${results.length})`)
process.exit(ok ? 0 : 1)
