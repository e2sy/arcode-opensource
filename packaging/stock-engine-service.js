// arcode-open-source: stock-engine service shim
//
// The shell's background-service client expects a CLI that implements the
// fork-only contract: `serve --service` plus a `service.json` registration and
// an `/api/info` health endpoint. The published OpenCode CLI (npm
// `opencode-linux-<arch>`, `opencode-ai`) implements none of it — it exits 1
// with the help text when handed `--service`.
//
// This module keeps the shell's exported surface (`Service`, `discover`,
// `ensure`, `stop`, `headers`, `fallback`) and implements it against the stock
// CLI instead: start `serve --hostname 127.0.0.1 --port 0`, read the listening
// URL off stdout, record it in the same `service.json` shape the shell writes,
// and hand back basic-auth credentials the shell accepts.
//
// Dropped relative to the fork client: service takeover/handoff between
// versions, persistent PTY handoff, and the /api/info health probe. The stock
// CLI has no counterpart for any of the three, so they degrade to "start once,
// reuse while the pid is alive".
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const USERNAME = 'opencode'
const START_TIMEOUT_MS = 120000
const PROBE_TIMEOUT_MS = 2000
const STOP_POLL_INTERVAL_MS = 50
const STOP_POLL_ATTEMPTS = 100
const OUTPUT_TAIL_BYTES = 8192
const LISTEN_PATTERN = /listening on (https?:\/\/[^\s"']+)/i

function fallback() {
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'opencode', 'service.json')
}

function headers(auth) {
  if (!auth || auth.type !== 'basic') return undefined
  const password = auth.password ?? ''
  if (password === '') return undefined
  const token = Buffer.from(`${auth.username ?? USERNAME}:${password}`).toString('base64')
  return { authorization: `Basic ${token}` }
}

async function readState(file) {
  try {
    const raw = await readFile(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return undefined
    if (typeof parsed.url !== 'string' || typeof parsed.pid !== 'number') return undefined
    return parsed
  } catch {
    return undefined
  }
}

function isAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

function endpointFor(state) {
  if (!state || !isAlive(state.pid)) return undefined
  return { url: state.url, auth: { type: 'basic', username: USERNAME, password: state.password ?? '' } }
}

async function reachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    return res.status < 500
  } catch {
    return false
  }
}

async function discover(options = {}) {
  const state = await readState(options.file ?? fallback())
  const endpoint = endpointFor(state)
  if (!endpoint) return undefined
  if (!(await reachable(endpoint.url))) return undefined
  return endpoint
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function stop(options = {}) {
  const file = options.file ?? fallback()
  const state = await readState(file)
  if (!state || !isAlive(state.pid)) {
    await rm(file, { force: true }).catch(() => undefined)
    return
  }
  try {
    process.kill(state.pid, 'SIGTERM')
  } catch {
    await rm(file, { force: true }).catch(() => undefined)
    return
  }
  for (let attempt = 0; attempt <= STOP_POLL_ATTEMPTS; attempt += 1) {
    if (!isAlive(state.pid)) break
    if (attempt < STOP_POLL_ATTEMPTS) await sleep(STOP_POLL_INTERVAL_MS)
  }
  if (isAlive(state.pid)) {
    try {
      process.kill(state.pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  await rm(file, { force: true }).catch(() => undefined)
}

function startProcess(binary, args, env) {
  const child = spawn(binary, args, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  })
  child.unref()

  let tail = ''
  let closed = false
  let spawnError

  const capture = (chunk) => {
    tail = (tail + chunk.toString('utf8')).slice(-OUTPUT_TAIL_BYTES)
  }

  child.stdout?.on('data', capture)
  child.stderr?.on('data', capture)
  child.once('error', (err) => {
    spawnError = err
  })
  child.once('close', () => {
    closed = true
  })

  return {
    child,
    tail: () => tail,
    closed: () => closed,
    error: () => spawnError,
    release: () => {
      child.stdout?.removeAllListeners('data')
      child.stderr?.removeAllListeners('data')
      child.stdout?.resume()
      child.stderr?.resume()
    },
  }
}

function waitForUrl(proc, timeoutMs) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const tick = () => {
      const err = proc.error()
      if (err) {
        reject(new Error(`Failed to start server: ${err.message}`))
        return
      }
      const match = LISTEN_PATTERN.exec(proc.tail())
      if (match) {
        resolve(match[1].replace(/[.,;]+$/, ''))
        return
      }
      if (proc.closed()) {
        const tail = proc.tail().trim()
        reject(new Error(`Server process exited before listening${tail ? `\n${tail}` : ''}`))
        return
      }
      if (Date.now() >= deadline) {
        const tail = proc.tail().trim()
        reject(new Error(`Timed out waiting for the server to listen${tail ? `\n${tail}` : ''}`))
        return
      }
      setTimeout(tick, 25)
    }
    tick()
  })
}

// The stock CLI takes `serve` plus its own flags. Anything fork-only
// (`--service`, `--stdio`) is dropped; hostname/port are always ours so the
// shell gets a loopback URL it can reach.
function stockArgs() {
  return ['serve', '--hostname', '127.0.0.1', '--port', '0']
}

function childEnv(extra) {
  const env = { ...process.env, ...(extra ?? {}) }
  // Never inherit a password the stock CLI would enforce: the shell only sends
  // credentials it was handed, and it is handed none.
  delete env.OPENCODE_SERVER_PASSWORD
  delete env.OPENCODE_SERVER_USERNAME
  return env
}

async function ensure(options = {}) {
  const file = options.file ?? fallback()
  const existing = await discover({ file })
  if (existing) return existing

  const command = Array.isArray(options.command) && options.command.length > 0 ? options.command : undefined
  if (!command) throw new Error('Missing service command')
  const [binary] = command
  if (typeof binary !== 'string' || binary === '') throw new Error('Missing service command')

  const version = typeof options.version === 'string' ? options.version : 'unknown'
  options.onStart?.('missing')

  const proc = startProcess(binary, stockArgs(), childEnv(options.env))
  let url
  try {
    url = await waitForUrl(proc, START_TIMEOUT_MS)
  } catch (err) {
    try {
      if (proc.child.pid) process.kill(proc.child.pid, 'SIGKILL')
    } catch {
      // already gone
    }
    proc.release()
    throw err
  }

  const state = {
    id: randomUUID(),
    pid: proc.child.pid,
    url,
    version,
    password: '',
  }

  try {
    await writeFile(file, JSON.stringify(state), { mode: 0o600 })
  } catch (err) {
    try {
      if (proc.child.pid) process.kill(proc.child.pid, 'SIGKILL')
    } catch {
      // already gone
    }
    proc.release()
    throw new Error(`Failed to record the background service: ${err.message}`)
  }

  proc.release()
  return { url, auth: { type: 'basic', username: USERNAME, password: '' } }
}

export const Service = { discover, ensure, stop, headers }
export { discover, ensure, stop, headers }
