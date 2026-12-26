// arcode-open-source: local egress bridge
//
// The stock OpenCode CLI serves the /api/* surface the renderer uses for chat,
// but it has no /_arcodeapp/egress* routes. The renderer's Usage Shield calls
// those routes and gets HTTP 404 on both prefixes, leaving the dialog stuck on
// "Loading egress state...".
//
// This bridge sits in front of the engine on a single loopback port:
//   - /_arcodeapp/egress* and /_olliecode/egress* are answered here
//   - every other request (including SSE streams) is proxied to the engine
//
// One bridge per state file. STARTING A SECOND BRIDGE FOR THE SAME
// service.json is rejected and reuses the running instance, so repeated
// window or service starts cannot fan out into hundreds of engine processes.
// The engine child is reaped when the bridge exits.
//
// It also owns the IP rotation methods: Cloudflare WARP (WireGuard-first with
// proxy-mode recovery for the "Connecting... 26%" / MASQUE failure), Tor,
// WireGuard (wireproxy), HTTP/SOCKS5 proxy pools, Cloudflare Worker relays,
// SSH dynamic tunnels, and an auto failover chain. Bundled helpers are used
// when present; otherwise the system binaries on PATH are.
//
// Zero dependencies. Runs under Node 22+ or Electron with ELECTRON_RUN_AS_NODE=1.
// Usage:
//   node packaging/egress-bridge.mjs --engine <path> --state <service.json>

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const IS_WIN = process.platform === 'win32'
const EXE = IS_WIN ? '.exe' : ''
const BRIDGE_MARKER = 'arcode-open-source: local egress bridge'
const BRIDGE_LOCK_ENTRY = 'bridge.json'
const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace'

// Tests and odd networks can point the trace at another endpoint; the
// default stays Cloudflare's.
function traceUrl() {
  return process.env.ARCODE_TRACE_URL || TRACE_URL
}
const WARP_INSTALL_URL = IS_WIN ? 'https://one.dash.cloudflare.com/' : 'https://pkg.cloudflareclient.com/'
const WARP_DOWNLOAD_URL = IS_WIN
  ? 'https://pkg.cloudflareclient.com/releases/CloudflareWARP.exe'
  : 'https://pkg.cloudflareclient.com/'
const REQUEST_TIMEOUT_MS = 30000
const ROTATE_TIMEOUT_MS = 45000
const TRACE_TIMEOUT_MS = 8000
const STATE_SAVE_DEBOUNCE_MS = 250
const MAX_HISTORY = 40
const MAX_BURNT = 200
const USAGE_LEDGER_ENTRY = 'arcode-usage.json'
const USAGE_SAVE_DEBOUNCE_MS = 500
const MAX_USAGE_RECENT = 50
const MAX_SKILL_RESPONSE_BYTES = 8 * 1024 * 1024

const METHODS = [
  'auto',
  'cloudflare-warp',
  'wireguard',
  'ssh-tunnel',
  'cloudflare-worker',
  'proxy-pool',
  'tor',
  'direct',
]

function defaultConfig() {
  return {
    enabled: true,
    mode: 'auto',
    activeMethod: 'auto',
    autoRotateOnLimit: true,
    autoResumeOnRotate: true,
    chainProxiesViaWarp: false,
    warpRotateMode: 'tunnel',
    failoverOrder: [
      'cloudflare-warp',
      'wireguard',
      'tor',
      'proxy-pool',
      'cloudflare-worker',
      'ssh-tunnel',
    ],
    targetHostScope: 'metered',
    customHosts: [],
    maxRotations: 20,
    rotationIntervalSec: 30,
    cloudflareWorkers: [],
    activeWorkerIndex: 0,
    wireguardProfiles: [],
    sshTunnels: [],
    proxies: [],
    activeProxyIndex: 0,
    autoHarvest: false,
    harvestSources: [],
    usage: defaultUsageConfig(),
  }
}

// --- usage limits ---------------------------------------------------------
//
// The bridge sees every prompt the renderer sends to the engine, so it keeps
// a local ledger next to arcode-egress.json and refuses prompts once a limit
// is hit. Limits of 0 mean unlimited. Days roll over at resetHour local time.

function defaultUsageConfig() {
  return {
    enabled: true,
    dailyRequestLimit: 0,
    dailyTokenLimit: 0,
    perSessionLimit: 0,
    resetHour: 0,
    warnRatio: 0.8,
  }
}

function normalizeUsageConfig(raw) {
  const base = { ...defaultUsageConfig(), ...(raw && typeof raw === 'object' ? raw : {}) }
  const count = (v) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }
  const hour = Number(base.resetHour)
  const ratio = Number(base.warnRatio)
  return {
    enabled: base.enabled !== false,
    dailyRequestLimit: count(base.dailyRequestLimit),
    dailyTokenLimit: count(base.dailyTokenLimit),
    perSessionLimit: count(base.perSessionLimit),
    resetHour: Number.isFinite(hour) ? Math.max(0, Math.min(23, Math.floor(hour))) : 0,
    warnRatio: Number.isFinite(ratio) && ratio > 0 && ratio <= 1 ? ratio : 0.8,
  }
}

function defaultStateFile() {
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'opencode', 'service.json')
}

function usageLedgerPath(serviceFile) {
  return path.join(path.dirname(serviceFile ?? defaultStateFile()), USAGE_LEDGER_ENTRY)
}

function usageDayKey(now, resetHour) {
  const hour = Number.isFinite(Number(resetHour)) ? Math.max(0, Math.min(23, Math.floor(Number(resetHour)))) : 0
  const d = new Date(now - hour * 3600000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function defaultLedger(day) {
  return { day, requests: 0, tokens: 0, blocked: 0, sessions: {}, recent: [] }
}

function normalizeLedger(raw, day) {
  const ledger = defaultLedger(day)
  if (!raw || typeof raw !== 'object' || raw.day !== day) return ledger
  ledger.requests = Math.max(0, Math.floor(Number(raw.requests) || 0))
  ledger.tokens = Math.max(0, Math.floor(Number(raw.tokens) || 0))
  ledger.blocked = Math.max(0, Math.floor(Number(raw.blocked) || 0))
  if (raw.sessions && typeof raw.sessions === 'object') {
    for (const [id, value] of Object.entries(raw.sessions)) {
      if (!value || typeof value !== 'object') continue
      ledger.sessions[id] = {
        requests: Math.max(0, Math.floor(Number(value.requests) || 0)),
        tokens: Math.max(0, Math.floor(Number(value.tokens) || 0)),
      }
    }
  }
  if (Array.isArray(raw.recent)) ledger.recent = raw.recent.slice(0, MAX_USAGE_RECENT)
  return ledger
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text ?? '').length / 4))
}

function promptUsageInfo(pathname, bodyBuffer) {
  const parsed = parseBody(bodyBuffer)
  const prompt = parsed.prompt && typeof parsed.prompt === 'object' ? parsed.prompt : parsed
  const text = typeof prompt.text === 'string' ? prompt.text : ''
  const match = /^\/api\/session\/([^/]+)\/prompt$/.exec(pathname)
  let session = match ? decodeURIComponent(match[1]) : null
  if (!session) session = typeof parsed.sessionID === 'string' ? parsed.sessionID : 'default'
  const rawModel = parsed.model ?? prompt.model ?? parsed.modelID
  let model = 'unknown'
  if (typeof rawModel === 'string') model = rawModel
  else if (rawModel && typeof rawModel === 'object') model = String(rawModel.modelID ?? rawModel.id ?? rawModel.name ?? JSON.stringify(rawModel))
  return { session, model, tokens: estimateTokens(text), textChars: text.length }
}

function usageStatus(config, ledger, session, addTokens = 0) {
  const limits = normalizeUsageConfig(config.usage)
  const sessionUsage = session ? (ledger.sessions[session] ?? { requests: 0, tokens: 0 }) : null
  let limit = null
  if (limits.enabled) {
    if (limits.dailyRequestLimit > 0 && ledger.requests >= limits.dailyRequestLimit) limit = 'daily-requests'
    else if (limits.dailyTokenLimit > 0 && (addTokens > 0 ? ledger.tokens + addTokens > limits.dailyTokenLimit : ledger.tokens >= limits.dailyTokenLimit)) limit = 'daily-tokens'
    else if (limits.perSessionLimit > 0 && sessionUsage && sessionUsage.requests >= limits.perSessionLimit) limit = 'session-requests'
  }
  return { blocked: limit !== null, limit, limits, session: sessionUsage }
}

function usageSummary(config, ledger) {
  const limits = normalizeUsageConfig(config.usage)
  const ratios = []
  if (limits.dailyRequestLimit > 0) ratios.push(ledger.requests / limits.dailyRequestLimit)
  if (limits.dailyTokenLimit > 0) ratios.push(ledger.tokens / limits.dailyTokenLimit)
  const ratio = ratios.length ? Math.max(...ratios) : 0
  return {
    enabled: limits.enabled,
    day: ledger.day,
    requests: ledger.requests,
    tokens: ledger.tokens,
    blocked: ledger.blocked,
    limits,
    remaining: {
      requests: limits.dailyRequestLimit > 0 ? Math.max(0, limits.dailyRequestLimit - ledger.requests) : null,
      tokens: limits.dailyTokenLimit > 0 ? Math.max(0, limits.dailyTokenLimit - ledger.tokens) : null,
    },
    ratio: Math.round(ratio * 1000) / 1000,
    warn: limits.enabled && ratio >= limits.warnRatio && ratio < 1,
    exceeded: limits.enabled && ratio >= 1,
    sessions: ledger.sessions,
    recent: ledger.recent,
  }
}

function recordUsage(ledger, info, outcome) {
  const entry = { ts: Date.now(), session: info.session, model: info.model, tokens: info.tokens, chars: info.textChars ?? 0, outcome }
  if (outcome === 'allowed') {
    ledger.requests += 1
    ledger.tokens += info.tokens
    const session = ledger.sessions[info.session] ?? { requests: 0, tokens: 0 }
    session.requests += 1
    session.tokens += info.tokens
    ledger.sessions[info.session] = session
  } else if (outcome === 'blocked') {
    ledger.blocked += 1
  }
  ledger.recent = [entry, ...ledger.recent].slice(0, MAX_USAGE_RECENT)
  return entry
}

function defaultState() {
  return {
    rotating: false,
    lastRotation: null,
    currentIp: null,
    currentColo: null,
    currentCountry: null,
    lastIp: null,
    lastColo: null,
    lastCountry: null,
    lastProbeAt: 0,
    lastProbeLatencyMs: 0,
    lastStatus: 'idle',
    lastError: null,
    rotationsLastHour: [],
    burntIps: [],
    history: [],
  }
}

export const CLI_PRESETS = {
  opencode: {
    name: 'opencode',
    label: 'OpenCode',
    mode: 'engine',
    upstream: null,
    auth: 'basic',
    authHeader: 'authorization',
    authUser: 'opencode',
    envBaseUrl: 'OPENCODE_BASE_URL',
    envApiKey: 'OPENCODE_API_KEY',
  },
  'claude-code': {
    name: 'claude-code',
    label: 'Claude Code (Anthropic)',
    mode: 'upstream',
    upstream: 'https://api.anthropic.com',
    auth: 'x-api-key',
    authHeader: 'x-api-key',
    envBaseUrl: 'ANTHROPIC_BASE_URL',
    envApiKey: 'ANTHROPIC_API_KEY',
    extraEnv: { ANTHROPIC_AUTH_TOKEN: '$KEY' },
  },
  codex: {
    name: 'codex',
    label: 'Codex / OpenAI',
    mode: 'upstream',
    upstream: 'https://api.openai.com',
    auth: 'bearer',
    authHeader: 'authorization',
    envBaseUrl: 'OPENAI_BASE_URL',
    envApiKey: 'OPENAI_API_KEY',
  },
  gemini: {
    name: 'gemini',
    label: 'Gemini CLI',
    mode: 'upstream',
    upstream: 'https://generativelanguage.googleapis.com',
    auth: 'header',
    authHeader: 'x-goog-api-key',
    envBaseUrl: 'GOOGLE_GEMINI_BASE_URL',
    envApiKey: 'GEMINI_API_KEY',
  },
  openrouter: {
    name: 'openrouter',
    label: 'OpenRouter',
    mode: 'upstream',
    upstream: 'https://openrouter.ai/api',
    auth: 'bearer',
    authHeader: 'authorization',
    envBaseUrl: 'OPENAI_BASE_URL',
    envApiKey: 'OPENAI_API_KEY',
  },
  custom: {
    name: 'custom',
    label: 'Custom Upstream',
    mode: 'upstream',
    upstream: null,
    auth: 'bearer',
    authHeader: 'authorization',
    envBaseUrl: 'OPENAI_BASE_URL',
    envApiKey: 'OPENAI_API_KEY',
  },
}

const VALUE_FLAGS = new Map([
  ['--engine', 'engine'],
  ['--engine-args', 'engineArgs'],
  ['--state', 'state'],
  ['--port', 'port'],
  ['--host', 'host'],
  ['--config', 'config'],
  ['--profile', 'profile'],
  ['--preset', 'preset'],
  ['--upstream', 'upstream'],
  ['--api-key', 'apiKey'],
  ['--auth', 'auth'],
  ['--auth-header', 'authHeader'],
  ['--auth-user', 'authUser'],
  ['--server-key', 'serverKey'],
])

export function parseArgs(argv) {
  const opts = { headers: {} }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (VALUE_FLAGS.has(flag)) {
      opts[VALUE_FLAGS.get(flag)] = argv[++i]
    } else if (flag === '--header' && argv[i + 1]) {
      const raw = argv[++i]
      const sep = raw.indexOf(':')
      if (sep > 0) {
        opts.headers[raw.slice(0, sep).trim()] = raw.slice(sep + 1).trim()
      }
    } else if (flag === '--no-lock') {
      opts.noLock = true
    }
  }
  return opts
}

function resolveEnvValue(value) {
  if (typeof value !== 'string') return value
  const match = /^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim())
  if (!match) return value
  return process.env[match[1]] ?? ''
}

function normalizeHeadersMap(headers) {
  const out = {}
  if (!headers || typeof headers !== 'object') return out
  for (const [k, v] of Object.entries(headers)) {
    if (!k) continue
    const resolved = resolveEnvValue(String(v ?? ''))
    if (resolved) out[k.toLowerCase()] = resolved
  }
  return out
}

function parseEngineArgs(raw) {
  if (!raw) return null
  if (Array.isArray(raw)) return raw.map(String)
  const trimmed = String(raw).trim()
  if (!trimmed) return null
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return parsed.map(String)
    } catch {}
  }
  return trimmed.split(/\s+/).filter(Boolean)
}

function buildAuthHeader(profile) {
  const apiKey = resolveEnvValue(profile.apiKey ?? '')
  if (!apiKey) return null
  const auth = String(profile.auth ?? 'bearer').toLowerCase()
  if (auth === 'none') return null
  if (auth === 'x-api-key') return { name: 'x-api-key', value: apiKey }
  if (auth === 'basic') {
    const user = profile.authUser ?? 'opencode'
    return {
      name: 'authorization',
      value: 'Basic ' + Buffer.from(`${user}:${apiKey}`, 'utf8').toString('base64'),
    }
  }
  if (auth === 'header') {
    const name = String(profile.authHeader ?? 'x-api-key').toLowerCase()
    return { name, value: apiKey }
  }
  return { name: 'authorization', value: `Bearer ${apiKey}` }
}

function resolveProfile(rawProfile, fallbackName) {
  const presetName = rawProfile.preset ?? (CLI_PRESETS[fallbackName] ? fallbackName : null)
  const preset = presetName ? CLI_PRESETS[presetName] : null
  const upstream = rawProfile.upstream ?? preset?.upstream ?? null
  const auth = rawProfile.auth ?? preset?.auth ?? 'bearer'
  const authHeader = rawProfile.authHeader ?? preset?.authHeader ?? 'authorization'
  const authUser = rawProfile.authUser ?? preset?.authUser ?? 'opencode'
  const apiKey = resolveEnvValue(rawProfile.apiKey ?? '')
  const headers = normalizeHeadersMap(rawProfile.headers)
  const engine = rawProfile.engine ?? null
  const engineArgs = parseEngineArgs(rawProfile.engineArgs)
  return {
    name: rawProfile.name ?? fallbackName ?? presetName ?? 'default',
    preset: presetName,
    mode: engine ? 'engine' : (upstream ? 'upstream' : (preset?.mode ?? 'engine')),
    upstream: upstream ? upstream.replace(/\/+$/, '') : null,
    apiKey,
    auth,
    authHeader,
    authUser,
    headers,
    engine,
    engineArgs,
  }
}

export function resolveBackendRuntime(opts) {
  let fileCfg = {}
  const configFile = opts.config ?? process.env.ARCODE_BACKEND_CONFIG
  if (configFile) {
    fileCfg = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  }
  const host = opts.host ?? process.env.ARCODE_BACKEND_HOST ?? fileCfg.host ?? '127.0.0.1'
  const port = opts.port ?? process.env.ARCODE_BACKEND_PORT ?? fileCfg.port ?? 0
  const serverKey = resolveEnvValue(opts.serverKey ?? process.env.ARCODE_BACKEND_SERVER_KEY ?? fileCfg.serverKey ?? '')
  const noLock = Boolean(opts.noLock || process.env.ARCODE_BACKEND_NO_LOCK === '1' || fileCfg.noLock)

  const profiles = {}
  if (fileCfg.profiles && typeof fileCfg.profiles === 'object') {
    for (const [name, entry] of Object.entries(fileCfg.profiles)) {
      if (entry && typeof entry === 'object') {
        profiles[name] = resolveProfile({ ...entry, name }, name)
      }
    }
  }

  const activeName = opts.profile ?? process.env.ARCODE_BACKEND_PROFILE ?? fileCfg.defaultProfile ?? opts.preset ?? process.env.ARCODE_BACKEND_PRESET ?? 'default'
  const baseProfile = profiles[activeName] ?? {}
  const mergedRaw = {
    ...baseProfile,
    name: activeName,
    preset: opts.preset ?? process.env.ARCODE_BACKEND_PRESET ?? baseProfile.preset,
    upstream: opts.upstream ?? process.env.ARCODE_BACKEND_UPSTREAM ?? baseProfile.upstream,
    apiKey: opts.apiKey ?? process.env.ARCODE_BACKEND_API_KEY ?? baseProfile.apiKey,
    auth: opts.auth ?? process.env.ARCODE_BACKEND_AUTH ?? baseProfile.auth,
    authHeader: opts.authHeader ?? process.env.ARCODE_BACKEND_AUTH_HEADER ?? baseProfile.authHeader,
    authUser: opts.authUser ?? process.env.ARCODE_BACKEND_AUTH_USER ?? baseProfile.authUser,
    engine: opts.engine ?? process.env.ARCODE_BACKEND_ENGINE ?? baseProfile.engine,
    engineArgs: opts.engineArgs ?? process.env.ARCODE_BACKEND_ENGINE_ARGS ?? baseProfile.engineArgs,
    headers: { ...(baseProfile.headers ?? {}), ...(opts.headers ?? {}) },
  }
  const activeProfile = resolveProfile(mergedRaw, activeName)
  if (activeProfile.upstream) {
    profiles[activeProfile.name] = activeProfile
  }

  const defaultState = activeProfile.mode === 'upstream'
    ? path.join(os.homedir(), '.local', 'state', 'arcode-backend', 'service.json')
    : path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json')
  const stateFile = opts.state ?? process.env.ARCODE_BACKEND_STATE ?? fileCfg.state ?? defaultState

  return {
    host,
    port: Number(port ?? 0),
    serverKey,
    noLock: noLock || (activeProfile.mode === 'upstream' && !opts.state && !process.env.ARCODE_BACKEND_STATE && !fileCfg.state),
    stateFile,
    activeProfile,
    profiles,
  }
}

function repoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

function configPath(serviceFile) {
  return path.join(path.dirname(serviceFile ?? defaultStateFile()), 'arcode-egress.json')
}

function firstExisting(candidates) {
  return candidates.find((p) => p && fs.existsSync(p)) ?? null
}

function isExecutableFile(candidate) {
  try {
    if (!fs.statSync(candidate).isFile()) return false
    if (!IS_WIN) fs.accessSync(candidate, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function pathLookup(names) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const name of names) {
    if (path.isAbsolute(name)) {
      if (isExecutableFile(name)) return name
      continue
    }
    for (const dir of dirs) {
      const candidate = path.join(dir, name)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

export function buildWinCmdLine(command, args) {
  const inner = [command, ...args].map((token) => `"${String(token).replace(/"/g, '""')}"`).join(' ')
  return `"${inner}"`
}

function spawnCommand(command, args, options = {}) {
  if (IS_WIN && /\.(cmd|bat)$/i.test(command)) {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildWinCmdLine(command, args)], {
      ...options,
      shell: false,
      windowsVerbatimArguments: true,
    })
  }
  return spawn(command, args, { ...options, shell: false })
}

function run(command, args, opts = {}) {
  return new Promise((resolve) => {
    const timeout = opts.timeout ?? REQUEST_TIMEOUT_MS
    let child
    try {
      child = spawnCommand(command, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(opts.env ?? {}) },
      })
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: String(err.message ?? err), code: -1 })
      return
    }
    let stdout = ''
    let stderr = ''
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try { child.kill('SIGKILL') } catch {}
      resolve({ ok: false, stdout, stderr: stderr + '\ntimed out', code: -1 })
    }, timeout)
    child.stdout?.on('data', (chunk) => { stdout = (stdout + chunk.toString('utf8')).slice(-65536) })
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-65536) })
    child.once('error', (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ ok: false, stdout, stderr: String(err.message ?? err), code: -1 })
    })
    child.once('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ ok: code === 0, stdout: stdout.trim(), stderr: stderr.trim(), code: code ?? -1 })
    })
  })
}

function curlBinary(root) {
  const bundled = firstExisting([
    path.join(root, 'app', 'deps', 'impersonate', `curl-impersonate${EXE}`),
    path.join(root, 'deps', 'impersonate', `curl-impersonate${EXE}`),
    // The portable tree keeps helpers beside the app directory
    // (<tree>/deps next to <tree>/desktop-pkg), so root/.. is the tree top.
    path.join(root, '..', 'deps', 'impersonate', `curl-impersonate${EXE}`),
  ])
  if (bundled) return bundled
  return pathLookup(IS_WIN ? ['curl.exe', 'curl'] : ['curl-impersonate', 'curl']) ?? 'curl'
}

function warpCliPath() {
  const candidates = IS_WIN
    ? [
        path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe'),
        path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe'),
        path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe'),
        path.join(process.env.LOCALAPPDATA ?? '', 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe'),
      ]
    : [
        '/usr/bin/warp-cli',
        '/usr/local/bin/warp-cli',
        '/usr/bin/warp-cli-beta',
        '/snap/bin/warp-cli',
        '/opt/cloudflare-warp/bin/warp-cli',
      ]
  return firstExisting([process.env.ARCODE_WARP_CLI, process.env.WARP_CLI, ...candidates]) ?? pathLookup([`warp-cli${EXE}`, 'warp-cli'])
}

let activeTorSocksPort = null
let activeTorControlPort = null

function validPort(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null
}

export function torPaths(root, config = null) {
  const home = IS_WIN
    ? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'arcode-rotate', 'tor')
    : path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'arcode-rotate', 'tor')
  const bundled = firstExisting([
    path.join(root, 'app', 'deps', 'tor', `tor${EXE}`),
    path.join(root, 'deps', 'tor', `tor${EXE}`),
    path.join(root, '..', 'deps', 'tor', `tor${EXE}`),
  ])
  const configuredSocks = validPort(config?.torSocksPort)
  const configuredControl = validPort(config?.torControlPort)
  const socksPort = configuredSocks ?? 9050
  const defaultControl = configuredSocks
    ? (configuredSocks < 65535 ? configuredSocks + 1 : configuredSocks - 1)
    : (socksPort === 9051 ? 9052 : 9051)
  const controlPort = configuredControl ?? defaultControl
  return {
    home,
    exe: bundled ?? pathLookup([`tor${EXE}`, 'tor']) ?? path.join(root, 'app', 'deps', 'tor', `tor${EXE}`),
    geoip: bundled ? path.join(path.dirname(bundled), 'geoip') : path.join(root, 'app', 'deps', 'tor', 'geoip'),
    data: path.join(home, 'data'),
    rc: path.join(home, 'torrc'),
    cookie: path.join(home, 'data', 'control_auth_cookie'),
    log: path.join(home, 'tor.log'),
    outLog: path.join(home, 'tor.out.log'),
    errLog: path.join(home, 'tor.err.log'),
    socksPort,
    controlPort,
  }
}

function wireproxyPath(root) {
  return firstExisting([
    path.join(root, 'app', 'deps', 'wireproxy', `wireproxy${EXE}`),
    path.join(root, 'deps', 'wireproxy', `wireproxy${EXE}`),
    path.join(root, '..', 'deps', 'wireproxy', `wireproxy${EXE}`),
  ]) ?? pathLookup([`wireproxy${EXE}`, 'wireproxy']) ?? path.join(root, 'app', 'deps', 'wireproxy', `wireproxy${EXE}`)
}

function portOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    socket.setTimeout(350)
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('timeout', () => { socket.destroy(); resolve(false) })
    socket.once('error', () => { socket.destroy(); resolve(false) })
  })
}

async function trace(socksPort = null, curl = null) {
  const started = Date.now()
  const args = ['-sS', '--max-time', String(TRACE_TIMEOUT_MS / 1000)]
  if (socksPort) args.push('--socks5-hostname', `127.0.0.1:${socksPort}`)
  args.push(traceUrl())
  const result = await run(curl ?? 'curl', args, { timeout: TRACE_TIMEOUT_MS + 2000 })
  if (!result.ok) return { ok: false, error: result.stderr || result.stdout || 'trace failed' }
  const map = {}
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
    if (match) map[match[1]] = match[2].trim()
  }
  if (!map.ip) return { ok: false, error: 'trace returned no ip' }
  return {
    ok: true,
    ip: map.ip,
    warp: map.warp ?? '',
    colo: map.colo ?? '',
    country: map.loc ?? '',
    latencyMs: Date.now() - started,
  }
}

function capabilities(root) {
  const exe = warpCliPath()
  const tor = torPaths(root)
  const curl = curlBinary(root)
  return {
    warpInstalled: !!exe,
    warpConnected: false,
    warpStatusText: exe ? 'Installed' : 'Not installed',
    warpProxyOpen: false,
    torBundled: fs.existsSync(tor.exe),
    torPortOpen: false,
    activeTorPort: tor.socksPort,
    wireguardBundled: fs.existsSync(wireproxyPath(root)),
    sshInstalled: !!pathLookup([`ssh${EXE}`, 'ssh']),
    curlBundled: fs.existsSync(curl),
    platform: process.platform,
  }
}

async function refreshCapabilities(caps, root, config = null) {
  const exe = warpCliPath()
  caps.warpInstalled = !!exe
  if (exe) {
    const status = await run(exe, ['status'], { timeout: 5000 })
    const text = (status.stdout || status.stderr).trim()
    caps.warpStatusText = text.split(/\r?\n/)[0] || 'Unknown'
    caps.warpConnected = warpStatusConnected(text)
    caps.warpProxyOpen = await portOpen(warpProxyPort())
  } else {
    caps.warpConnected = false
    caps.warpProxyOpen = false
    caps.warpStatusText = 'Not installed'
  }
  const tor = torPaths(root, config)
  caps.torBundled = fs.existsSync(tor.exe)
  const configuredSocks = validPort(config?.torSocksPort)
  let torPort = tor.socksPort
  let torOpen = await portOpen(torPort)
  if (activeTorSocksPort && (!configuredSocks || activeTorSocksPort === configuredSocks || !torOpen)) {
    const activeOpen = await portOpen(activeTorSocksPort)
    if (activeOpen) {
      torPort = activeTorSocksPort
      torOpen = true
    }
  }
  caps.torPortOpen = torOpen
  caps.activeTorPort = torOpen ? torPort : (activeTorSocksPort && !configuredSocks ? activeTorSocksPort : tor.socksPort)
  caps.wireguardBundled = fs.existsSync(wireproxyPath(root))
  caps.sshInstalled = !!pathLookup([`ssh${EXE}`, 'ssh'])
  caps.curlBundled = fs.existsSync(curlBinary(root))
  return caps
}

function warpRun(exe, args, opts = {}) {
  return run(exe, args, { timeout: opts.timeout ?? 20000 })
}

const WARP_PROXY_PORT_DEFAULT = 40000

// warp-cli 2026 prints `Status update: Connected` (older builds print
// `Connected`, JSON builds print {"status":"Connected"}). `Disconnected`
// contains the word `connected`, so the negative forms are checked first.
export function warpStatusConnected(text) {
  const raw = String(text ?? '')
  if (/\bdisconnected\b/i.test(raw)) return false
  if (/\bconnecting\b/i.test(raw)) return false
  return /\bconnected\b/i.test(raw) || /"status"\s*:\s*"Connected"/i.test(raw)
}

// The proxy port is configurable in warp-cli; tests and unusual installs can
// override it without editing the bridge.
function warpProxyPort() {
  const fromEnv = Number(process.env.ARCODE_WARP_PROXY_PORT)
  return Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv < 65536 ? fromEnv : WARP_PROXY_PORT_DEFAULT
}

function readTail(file, max = 400) {
  try {
    return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-3).join(' | ').slice(-max)
  } catch {
    return ''
  }
}

function stopChild(child, signal = 'SIGTERM', processGroup = false) {
  if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    if (IS_WIN) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref()
    } else if (processGroup) {
      try { process.kill(-child.pid, signal) } catch { child.kill(signal) }
    } else {
      child.kill(signal)
    }
  } catch {}
}

function stopChildAndWait(child, timeoutMs = 2000, processGroup = false) {
  if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let settled = false
    let graceTimer = null
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (graceTimer) clearTimeout(graceTimer)
      resolve()
    }
    child.once('close', finish)
    child.once('exit', finish)
    stopChild(child, 'SIGTERM', processGroup)
    const timer = setTimeout(() => {
      if (!IS_WIN && child.exitCode === null && child.signalCode === null) {
        stopChild(child, 'SIGKILL', processGroup)
      }
      graceTimer = setTimeout(finish, 250)
      graceTimer.unref?.()
    }, timeoutMs)
    timer.unref?.()
  })
}

async function freePort(from, exclude = new Set()) {
  const start = Math.max(1024, Math.min(65535, from))
  const limit = Math.min(65536, start + 200)
  for (let port = start; port < limit; port += 1) {
    if (exclude.has(port)) continue
    if (!(await portOpen(port))) return port
  }
  throw new Error(`no free loopback port near ${from}`)
}

export function torrcPathValue(filePath) {
  return '"' + String(filePath).replace(/\\/g, '/').replace(/"/g, '\\"') + '"'
}

export function buildTorrc(tor) {
  const lines = [
    `SocksPort 127.0.0.1:${tor.socksPort}`,
    `ControlPort 127.0.0.1:${tor.controlPort}`,
    'CookieAuthentication 1',
    `DataDirectory ${torrcPathValue(tor.data)}`,
    `Log notice file ${torrcPathValue(tor.log)}`,
  ]
  if (tor.geoip && fs.existsSync(tor.geoip)) {
    let stat = null
    try { stat = fs.statSync(tor.geoip) } catch {}
    if (stat?.isDirectory()) {
      const v4 = path.join(tor.geoip, 'geoip')
      const v6 = path.join(tor.geoip, 'geoip6')
      if (fs.existsSync(v4)) lines.push(`GeoIPFile ${torrcPathValue(v4)}`)
      if (fs.existsSync(v6)) lines.push(`GeoIPv6File ${torrcPathValue(v6)}`)
    } else if (stat?.isFile()) {
      lines.push(`GeoIPFile ${torrcPathValue(tor.geoip)}`)
      const v6 = path.join(path.dirname(tor.geoip), 'geoip6')
      if (fs.existsSync(v6)) lines.push(`GeoIPv6File ${torrcPathValue(v6)}`)
    }
  }
  return lines.join('\n') + '\n'
}

export async function readTorCookieHex(cookiePath, timeoutMs = 3000) {
  if (!cookiePath) return null
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const buf = await fsp.readFile(cookiePath)
      if (buf.length === 32) return buf.toString('hex')
    } catch {}
    if (Date.now() >= deadline) return null
    await new Promise((r) => setTimeout(r, 150))
  }
}

export function parseProtocolInfoCookieFile(reply) {
  const match = /COOKIEFILE="((?:\\.|[^"\\])*)"/.exec(String(reply ?? ''))
  if (!match) return null
  return match[1].replace(/\\(["\\])/g, '$1')
}

export async function sendTorControlNewnym(controlPort, cookiePath, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 5000
  const cookieWaitMs = opts.cookieWaitMs ?? 3000
  const discoverCookie = opts.discoverCookie !== false
  let cookieHex = await readTorCookieHex(cookiePath, cookieWaitMs)

  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: controlPort })
    let buffer = ''
    let settled = false
    let pending = null
    let inPlusBlock = false
    let collected = []

    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (pending) {
        const p = pending
        pending = null
        if (err) p.reject(err)
      }
      socket.destroy()
      if (err) reject(err)
      else resolve(value)
    }

    const timer = setTimeout(() => finish(new Error('Tor control port timed out')), timeoutMs)

    const processLines = () => {
      while (pending) {
        const nl = buffer.indexOf('\n')
        if (nl < 0) return
        const rawLine = buffer.slice(0, nl).replace(/\r$/, '')
        buffer = buffer.slice(nl + 1)
        if (inPlusBlock) {
          collected.push(rawLine)
          if (rawLine === '.') inPlusBlock = false
          continue
        }
        collected.push(rawLine)
        const m = /^(\d{3})([ +-])(.*)$/.exec(rawLine)
        if (!m) continue
        if (m[2] === '+') {
          inPlusBlock = true
          continue
        }
        if (m[2] === ' ') {
          const reply = { code: Number(m[1]), finalLine: rawLine, text: collected.join('\n') }
          collected = []
          const p = pending
          pending = null
          p.resolve(reply)
        }
      }
    }

    const sendCommand = (cmd) => new Promise((resCmd, rejCmd) => {
      if (settled) {
        rejCmd(new Error('Tor control connection closed'))
        return
      }
      pending = { resolve: resCmd, reject: rejCmd }
      socket.write(`${cmd}\r\n`)
      processLines()
    })

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      processLines()
    })
    socket.once('error', (err) => finish(err))
    socket.once('end', () => finish(new Error('Tor control port closed connection unexpectedly')))
    socket.once('close', () => finish(new Error('Tor control port closed connection unexpectedly')))

    socket.once('connect', async () => {
      try {
        let authCmd = null
        if (cookieHex) {
          authCmd = `AUTHENTICATE ${cookieHex}`
        } else if (discoverCookie) {
          const info = await sendCommand('PROTOCOLINFO 1')
          if (info.code === 250) {
            const discovered = parseProtocolInfoCookieFile(info.text)
            if (discovered) {
              cookieHex = await readTorCookieHex(discovered, 1000)
              if (cookieHex) authCmd = `AUTHENTICATE ${cookieHex}`
            }
            if (!authCmd && /\bMETHODS=[^\r\n]*\bNULL\b/.test(info.text)) {
              authCmd = 'AUTHENTICATE ""'
            }
          }
        }
        if (!authCmd) {
          try { socket.write('QUIT\r\n') } catch {}
          finish(new Error(`Tor control auth cookie not found or invalid length (looked for ${cookiePath})`))
          return
        }
        const authReply = await sendCommand(authCmd)
        if (authReply.code !== 250) {
          try { socket.write('QUIT\r\n') } catch {}
          finish(new Error(`Tor AUTHENTICATE rejected: ${authReply.finalLine}`))
          return
        }
        const newnymReply = await sendCommand('SIGNAL NEWNYM')
        if (newnymReply.code !== 250) {
          try { socket.write('QUIT\r\n') } catch {}
          finish(new Error(`Tor SIGNAL NEWNYM rejected: ${newnymReply.finalLine}`))
          return
        }
        try { socket.write('QUIT\r\n') } catch {}
        finish(null, true)
      } catch (err) {
        finish(err)
      }
    })
  })
}

async function ensureTor(root, config = null) {
  const tor = torPaths(root, config)
  if (!fs.existsSync(tor.exe)) throw new Error(`tor not found (looked for ${tor.exe}). Install Tor or restore app/deps/tor.`)
  const configuredSocks = validPort(config?.torSocksPort)
  const configuredControl = validPort(config?.torControlPort)
  const socksOpen = await portOpen(tor.socksPort)
  const controlOpen = await portOpen(tor.controlPort)
  if (socksOpen && controlOpen && tor.socksPort !== tor.controlPort) {
    activeTorSocksPort = tor.socksPort
    activeTorControlPort = tor.controlPort
    return { started: false, ...tor }
  }
  // Another process may hold either port (or both were configured identically);
  // reuse an already-running bridge-started Tor when defaults are in use, or
  // pick a distinct free pair instead of failing to bind.
  if (socksOpen || controlOpen || tor.socksPort === tor.controlPort) {
    if (
      activeTorSocksPort && activeTorControlPort && activeTorSocksPort !== activeTorControlPort
      && !configuredSocks && !configuredControl
      && (await portOpen(activeTorSocksPort)) && (await portOpen(activeTorControlPort))
    ) {
      tor.socksPort = activeTorSocksPort
      tor.controlPort = activeTorControlPort
      return { started: false, ...tor }
    }
    tor.socksPort = await freePort(tor.socksPort + 2)
    tor.controlPort = await freePort(tor.socksPort + 1, new Set([tor.socksPort]))
  }

  await fsp.mkdir(tor.data, { recursive: true })
  await fsp.mkdir(tor.home, { recursive: true })
  // A crashed Tor leaves data/lock behind and the next start exits with code 1
  // before it bootstraps.
  await fsp.rm(path.join(tor.data, 'lock'), { force: true })
  await fsp.writeFile(tor.rc, buildTorrc(tor), 'utf8')

  const child = spawn(tor.exe, ['-f', tor.rc], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.unref()
  let spawnError = null
  const out = fs.createWriteStream(tor.outLog)
  const err = fs.createWriteStream(tor.errLog)
  child.stdout?.pipe(out)
  child.stderr?.pipe(err)
  child.once('error', (e) => { spawnError = e })
  child.once('close', () => { out.end(); err.end() })

  const deadline = Date.now() + 60000
  try {
    while (Date.now() < deadline) {
      if (spawnError) {
        throw new Error(`failed to spawn tor: ${spawnError.message}`)
      }
      if (child.exitCode !== null) {
        const tail = readTail(tor.errLog) || readTail(tor.outLog) || readTail(tor.log)
        throw new Error(`tor exited during bootstrap (code ${child.exitCode})${tail ? `: ${tail}` : ''}`)
      }
      if (await portOpen(tor.socksPort) && await portOpen(tor.controlPort)) {
        activeTorSocksPort = tor.socksPort
        activeTorControlPort = tor.controlPort
        return { started: true, ...tor }
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error('Tor did not open its SOCKS and control ports within 60s. See ' + tor.errLog)
  } catch (e) {
    stopChild(child, 'SIGTERM', true)
    throw e
  }
}

async function rotateTor(root, config = null) {
  const tor = await ensureTor(root, config)
  const curl = curlBinary(root)
  if (tor.started) {
    const first = await trace(tor.socksPort, curl)
    if (first.ok) return { ok: true, trace: first, socksPort: tor.socksPort, note: 'Tor circuit started' }
  }
  const response = await sendTorControlNewnym(tor.controlPort, tor.cookie, { discoverCookie: !tor.started })
  if (!response) throw new Error('Tor SIGNAL NEWNYM failed')
  await new Promise((r) => setTimeout(r, 1200))
  const after = await trace(tor.socksPort, curl)
  if (!after.ok) throw new Error('Tor circuit did not pass traffic: ' + after.error)
  return { ok: true, trace: after, socksPort: tor.socksPort }
}

export function parseWireguardConf(text) {
  const sections = {}
  let currentEntries = null
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const header = /^\[([^\]]+)\]$/.exec(trimmed)
    if (header) {
      const name = header[1].trim().toLowerCase()
      sections[name] = sections[name] ?? []
      currentEntries = []
      sections[name].push(currentEntries)
      continue
    }
    const eq = trimmed.indexOf('=')
    if (eq > 0 && currentEntries) {
      currentEntries.push([trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim()])
    }
  }
  return sections
}

export function wireproxyConfig(profileText, listenPort) {
  const parsed = parseWireguardConf(profileText)
  const iface = parsed.interface?.[0]
  const peers = parsed.peer
  if (!iface || !peers?.length) throw new Error('Invalid WireGuard .conf: missing [Interface] or [Peer]')
  const find = (arr, key) => arr.find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1]
  const privateKey = find(iface, 'PrivateKey')
  const address = find(iface, 'Address')
  const dns = find(iface, 'DNS')
  if (!privateKey) throw new Error('Invalid WireGuard .conf: missing PrivateKey')
  const lines = [
    `[Interface]`,
    `PrivateKey = ${privateKey}`,
    `Address = ${address ?? '10.0.0.2/32'}`,
    ...(dns ? [`DNS = ${dns}`] : []),
    '',
  ]
  for (const peer of peers) {
    const block = []
    for (const [k, v] of peer) block.push(`${k} = ${v}`)
    lines.push('[Peer]', ...block, '')
  }
  lines.push(`[Socks5]`, `BindAddress = 127.0.0.1:${listenPort}`)
  return lines.join('\n')
}

let wireproxyChild = null
let activeWireproxyPort = null
async function rotateWireguard(config, root, startPort = 9080) {
  const exe = wireproxyPath(root)
  if (!fs.existsSync(exe)) throw new Error(`wireproxy not found (looked for ${exe}). Restore app/deps/wireproxy or add wireproxy to PATH.`)
  const enabled = (config.wireguardProfiles ?? []).filter((p) => p.enabled !== false && (p.configText || p.conf))
  if (enabled.length === 0) throw new Error('No WireGuard .conf profiles configured')
  const curl = curlBinary(root)
  const nextIndex = ((config.activeWireguardIndex ?? -1) + 1) % enabled.length
  const profile = enabled[nextIndex]
  const proxyPort = startPort + (nextIndex % 20)
  const runtimeDir = path.join(os.tmpdir(), 'arcode-egress-wg')
  await fsp.mkdir(runtimeDir, { recursive: true, mode: 0o700 })
  await fsp.chmod(runtimeDir, 0o700).catch(() => {})
  const confFile = path.join(runtimeDir, `wg-${nextIndex}.conf`)
  await fsp.writeFile(confFile, wireproxyConfig(profile.configText || profile.conf, proxyPort), { encoding: 'utf8', mode: 0o600 })
  await fsp.chmod(confFile, 0o600).catch(() => {})

  if (wireproxyChild) {
    await stopChildAndWait(wireproxyChild, 2000, true)
    wireproxyChild = null
    activeWireproxyPort = null
  }
  const child = spawn(exe, ['-c', confFile], { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  child.unref()
  let stderrTail = ''
  let spawnError = null
  child.stderr?.on('data', (chunk) => { stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2048) })
  child.stderr?.unref?.()
  child.once('error', (err) => { spawnError = err })
  wireproxyChild = child
  const deadline = Date.now() + 8000
  let verified = null
  try {
    while (Date.now() < deadline) {
      if (spawnError) throw new Error(`failed to spawn wireproxy: ${spawnError.message}`)
      if (child.exitCode !== null) {
        const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ')
        throw new Error(`wireproxy exited (code ${child.exitCode})${detail ? `: ${detail}` : ''}`)
      }
      if (await portOpen(proxyPort)) {
        verified = await trace(proxyPort, curl)
        if (verified.ok) break
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    if (!verified?.ok) {
      const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ')
      throw new Error('WireGuard tunnel did not pass traffic: ' + (verified?.error ?? (detail || 'SOCKS port closed')))
    }
  } catch (err) {
    child.stderr?.destroy()
    await stopChildAndWait(child, 1000, true)
    if (wireproxyChild === child) wireproxyChild = null
    activeWireproxyPort = null
    throw err
  }
  child.stderr?.destroy()
  config.activeWireguardIndex = nextIndex
  activeWireproxyPort = proxyPort
  return { ok: true, trace: verified, socksPort: proxyPort, profile: profile.label ?? profile.name ?? profile.id }
}

export function buildProxyTraceArgs(proxy, viaWarp = false) {
  if (viaWarp) {
    throw new Error('Chaining an external proxy through WARP is not supported by curl; disable chainProxiesViaWarp')
  }
  const url = typeof proxy === 'string' ? proxy : proxy.url
  const parsed = new URL(url)
  const host = parsed.hostname
  const defaultPort = parsed.protocol === 'http:' ? 80 : parsed.protocol === 'https:' ? 443 : 1080
  const port = Number(parsed.port || defaultPort)
  const args = ['-sS', '--max-time', String(TRACE_TIMEOUT_MS / 1000)]
  if (parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:') {
    args.push('--socks5-hostname', `${host}:${port}`)
  } else {
    args.push('--proxy', `${parsed.protocol}//${host}:${port}`)
  }
  if (parsed.username || parsed.password) {
    args.push('--proxy-user', `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`)
  }
  args.push(traceUrl())
  return args
}

function proxyTrace(proxy, curl, viaWarp) {
  let args
  try {
    args = buildProxyTraceArgs(proxy, viaWarp)
  } catch (err) {
    return Promise.resolve({ ok: false, error: err.message ?? String(err) })
  }
  return run(curl, args, { timeout: TRACE_TIMEOUT_MS + 2000 }).then((result) => {
    if (!result.ok) return { ok: false, error: result.stderr || 'proxy trace failed' }
    const map = {}
    for (const line of result.stdout.split(/\r?\n/)) {
      const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
      if (m) map[m[1]] = m[2].trim()
    }
    return map.ip ? { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '', warp: map.warp ?? '' } : { ok: false, error: 'no ip in trace' }
  })
}

async function rotateProxyPool(config, root) {
  const curl = curlBinary(root)
  const enabled = (config.proxies ?? []).filter((p) => p.enabled !== false && p.url)
  if (enabled.length === 0) throw new Error('No proxies configured in the pool')
  const start = Number(config.activeProxyIndex ?? 0)
  const viaWarp = !!config.chainProxiesViaWarp && !!(warpCliPath() && (await portOpen(warpProxyPort())))
  for (let offset = 1; offset <= enabled.length; offset += 1) {
    const index = (start + offset) % enabled.length
    const checked = await proxyTrace(enabled[index], curl, viaWarp)
    if (checked.ok) {
      config.activeProxyIndex = index
      return { ok: true, trace: checked, proxy: enabled[index].url, viaWarp }
    }
  }
  throw new Error('All configured proxies failed the IP trace')
}

async function rotateWorker(config, root) {
  const curl = curlBinary(root)
  const workers = (config.cloudflareWorkers ?? []).filter((w) => w.enabled !== false && w.url)
  if (workers.length === 0) throw new Error('No Cloudflare Worker URLs configured')
  const index = ((config.activeWorkerIndex ?? -1) + 1) % workers.length
  const worker = workers[index]
  const args = ['-sS', '--max-time', String(TRACE_TIMEOUT_MS / 1000)]
  if (worker.token) args.push('-H', `authorization: Bearer ${worker.token}`)
  args.push(worker.url.replace(/\/+$/, '') + '/cdn-cgi/trace')
  const result = await run(curl, args, { timeout: TRACE_TIMEOUT_MS + 2000 })
  if (!result.ok) throw new Error('Worker trace failed: ' + (result.stderr || 'unknown error'))
  const map = {}
  for (const line of result.stdout.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
    if (m) map[m[1]] = m[2].trim()
  }
  if (!map.ip) throw new Error('Worker returned no IP')
  config.activeWorkerIndex = index
  return { ok: true, trace: { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '', warp: '' }, worker: worker.url }
}

let sshChild = null
let activeSshPort = null
async function rotateSsh(config, root) {
  const ssh = pathLookup([`ssh${EXE}`, 'ssh'])
  if (!ssh) throw new Error('ssh not found on PATH')
  const tunnels = (config.sshTunnels ?? []).filter((t) => t.enabled !== false && t.host)
  if (tunnels.length === 0) throw new Error('No SSH tunnels configured')
  const index = ((config.activeSshIndex ?? -1) + 1) % tunnels.length
  const tunnel = tunnels[index]
  const port = 1080 + (index % 20)
  const args = ['-N', '-D', `127.0.0.1:${port}`, '-C', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=yes']
  if (tunnel.identityFile) args.push('-i', tunnel.identityFile)
  if (tunnel.port) args.push('-p', String(tunnel.port))
  args.push(`${tunnel.username ? tunnel.username + '@' : ''}${tunnel.host}`)
  if (sshChild) {
    await stopChildAndWait(sshChild, 2000, true)
    sshChild = null
    activeSshPort = null
  }
  const child = spawn(ssh, args, { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  child.unref()
  let stderrTail = ''
  let spawnError = null
  child.stderr?.on('data', (chunk) => { stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2048) })
  child.stderr?.unref?.()
  child.once('error', (err) => { spawnError = err })
  sshChild = child
  const curl = curlBinary(root)
  const deadline = Date.now() + 10000
  let verified = null
  try {
    while (Date.now() < deadline) {
      if (spawnError) throw new Error(`failed to spawn ssh: ${spawnError.message}`)
      if (child.exitCode !== null) {
        const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ')
        throw new Error(`ssh exited (code ${child.exitCode})${detail ? `: ${detail}` : ''}`)
      }
      if (await portOpen(port)) {
        verified = await trace(port, curl)
        if (verified.ok) break
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    if (!verified?.ok) {
      const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ')
      throw new Error('SSH dynamic tunnel did not pass traffic: ' + (verified?.error ?? (detail || 'port closed')))
    }
  } catch (err) {
    child.stderr?.destroy()
    await stopChildAndWait(child, 1000, true)
    if (sshChild === child) sshChild = null
    activeSshPort = null
    throw err
  }
  child.stderr?.destroy()
  config.activeSshIndex = index
  activeSshPort = port
  return { ok: true, trace: verified, socksPort: port, host: tunnel.host }
}

async function rotateMethod(method, config, state, caps, root) {
  switch (method) {
    case 'cloudflare-warp': throw new Error('WARP rotation is handled by the Arcode reset engine')
    case 'tor': return rotateTor(root, config)
    case 'wireguard': return rotateWireguard(config, root)
    case 'proxy-pool': return rotateProxyPool(config, root)
    case 'cloudflare-worker': return rotateWorker(config, root)
    case 'ssh-tunnel': return rotateSsh(config, root)
    case 'direct': return trace(null, curlBinary(root))
    default: throw new Error('Unknown rotation method: ' + method)
  }
}

function recordRotation(state, config, result, method, fromIp) {
  const now = Date.now()
  const id = crypto.randomUUID()
  const entry = {
    id,
    method,
    at: now,
    fromIp: fromIp ?? state.currentIp ?? null,
    toIp: result.trace?.ip ?? null,
    colo: result.trace?.colo ?? '',
    country: result.trace?.country ?? '',
    detail: result.note ?? (result.viaWarp ? `WARP â†’ ${method}` : undefined) ?? 'Rotated via ' + method,
    ok: true,
  }
  state.history = [entry, ...(state.history ?? [])].slice(0, MAX_HISTORY)
  // The renderer's 4.5s /_arcodeapp/egress poll plays the "Usage Limit Reset"
  // toast (and opens the WARP prompt) when state.lastRotation.id changes.
  state.lastRotation = entry
  state.rotationsLastHour = [...(state.rotationsLastHour ?? []).filter((t) => now - t < 3600000), now]
  if (result.trace?.ip && result.trace.ip !== fromIp && !state.burntIps.includes(result.trace.ip)) {
    state.burntIps = [...state.burntIps, result.trace.ip].slice(-MAX_BURNT)
  }
  state.currentIp = result.trace?.ip ?? state.currentIp
  state.currentColo = result.trace?.colo ?? ''
  state.currentCountry = result.trace?.country ?? ''
  state.lastIp = fromIp ?? state.lastIp
  state.lastColo = state.currentColo
  state.lastCountry = state.currentCountry
  state.lastProbeAt = now
  state.lastProbeLatencyMs = result.trace?.latencyMs ?? 0
  state.lastStatus = 'ok'
  state.lastError = null
  return entry
}

export function parseRequestUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//') || rawUrl.startsWith('/\\')) {
    return null
  }
  try {
    const parsed = new URL(rawUrl, 'http://127.0.0.1')
    if (parsed.origin !== 'http://127.0.0.1') return null
    return parsed
  } catch {
    return null
  }
}

function ensureBridgeRoutes(parsedUrl) {
  const pathname = parsedUrl.pathname
  if (/^\/_(arcodeapp|olliecode)\/(?:egress|usage)(?:\/|$)/.test(pathname)) {
    return pathname.replace(/^\/_(?:arcodeapp|olliecode)(?=\/(?:egress|usage))/, '')
  }
  if (/^\/egress(?:\/|$)/.test(pathname)) {
    return pathname
  }
  return null
}

const MAX_BRIDGE_BODY = 1024 * 1024

function readCappedBody(req, maxBytes, onBody, onTooLarge) {
  const chunks = []
  let size = 0
  let overflow = false
  let finished = false
  req.on('data', (chunk) => {
    size += chunk.length
    if (size > maxBytes) {
      overflow = true
      return
    }
    chunks.push(chunk)
  })
  req.on('error', () => {
    if (finished) return
    finished = true
    onTooLarge(new Error('request stream error'))
  })
  req.on('end', () => {
    if (finished) return
    finished = true
    if (overflow) {
      onTooLarge()
      return
    }
    onBody(chunks.length ? Buffer.concat(chunks) : null)
  })
}

// Prompt routes that consume model quota. Only POST counts; GET/HEAD reads of
// session state pass through untouched.
function isPromptDispatch(method, pathname) {
  return String(method).toUpperCase() === 'POST' && /^\/api\/session\/[^/]+\/prompt$/.test(pathname)
}

// Standalone upstream mode talks to provider APIs directly instead of the
// engine's /api/session route, so the metered calls are the completion POSTs
// themselves (OpenAI/OpenRouter chat+responses, Anthropic messages, Gemini
// generate). The same ledger and 429 gate apply to them.
const MAX_UPSTREAM_BODY = 16 * 1024 * 1024

function isUpstreamPromptDispatch(method, pathname) {
  if (String(method).toUpperCase() !== 'POST') return false
  return /(?:^|\/)(?:chat\/completions|completions|responses|messages)$/.test(pathname)
    || /:streamGenerateContent$/.test(pathname)
    || /:generateContent$/.test(pathname)
}

function readUpstreamPrompt(req, onBody, onTooLarge) {
  const chunks = []
  let size = 0
  let overflow = false
  req.on('data', (chunk) => {
    size += chunk.length
    if (size > MAX_UPSTREAM_BODY) {
      overflow = true
      return
    }
    chunks.push(chunk)
  })
  req.on('end', () => {
    if (overflow) {
      onTooLarge()
      return
    }
    onBody(chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0))
  })
}

function collectPromptText(value, depth = 0) {
  if (depth > 6 || value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((item) => collectPromptText(item, depth + 1)).join(' ')
  if (typeof value !== 'object') return ''
  if (typeof value.text === 'string') return value.text
  if (typeof value.content === 'string') return value.content
  if (value.parts !== undefined) return collectPromptText(value.parts, depth + 1)
  return ''
}

function upstreamPromptInfo(headers, bodyBuffer) {
  const parsed = parseBody(bodyBuffer)
  const headerSession = headers?.['x-arcode-session'] ?? headers?.['x-session-id']
  let session = typeof headerSession === 'string' ? headerSession.trim() : ''
  if (!session && parsed && typeof parsed === 'object') {
    const candidate = parsed.session_id ?? parsed.sessionId ?? parsed.conversation_id ?? parsed.conversationId
      ?? parsed.metadata?.session_id ?? parsed.metadata?.sessionId
    if (typeof candidate === 'string' && candidate.trim()) session = candidate.trim()
  }
  if (!session) session = 'upstream'
  const model = typeof parsed?.model === 'string' ? parsed.model : 'unknown'
  const text = [
    collectPromptText(parsed?.messages),
    collectPromptText(parsed?.input),
    collectPromptText(parsed?.system),
    collectPromptText(parsed?.prompt),
    collectPromptText(parsed?.contents),
  ].join(' ').trim()
  return { session, model, tokens: estimateTokens(text), textChars: text.length }
}
function timingSafeMatch(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8')
  const bufB = Buffer.from(String(b ?? ''), 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function extractInboundKey(req) {
  const direct = req.headers['x-arcode-key'] ?? req.headers['x-api-key'] ?? req.headers['x-goog-api-key']
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  const auth = req.headers.authorization
  if (typeof auth === 'string') {
    const bearer = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (bearer) return bearer[1].trim()
    const basic = /^Basic\s+(.+)$/i.exec(auth.trim())
    if (basic) {
      const decoded = Buffer.from(basic[1].trim(), 'base64').toString('utf8')
      const idx = decoded.indexOf(':')
      return idx >= 0 ? decoded.slice(idx + 1) : decoded
    }
  }
  return ''
}

function isAuthorized(req, serverKey) {
  if (!serverKey) return true
  const supplied = extractInboundKey(req)
  if (!supplied) return false
  return timingSafeMatch(supplied, serverKey)
}

function activeEgressProxyUrl(config, caps) {
  if (!config?.enabled || config.activeMethod === 'direct') return null
  const method = config.activeMethod ?? 'auto'
  const pickProxyPool = () => {
    const enabled = (config.proxies ?? []).filter((p) => p.enabled !== false && p.url)
    if (!enabled.length) return null
    const idx = Number(config.activeProxyIndex ?? 0) % enabled.length
    return enabled[idx]?.url ?? null
  }
  if (method === 'wireguard') {
    return activeWireproxyPort ? `socks5h://127.0.0.1:${activeWireproxyPort}` : null
  }
  if (method === 'ssh-tunnel') {
    return activeSshPort ? `socks5h://127.0.0.1:${activeSshPort}` : null
  }
  if (method === 'proxy-pool') return pickProxyPool()
  if (method === 'tor') {
    return caps?.torPortOpen && caps.activeTorPort ? `socks5h://127.0.0.1:${caps.activeTorPort}` : null
  }
  if (method === 'cloudflare-warp') {
    return caps?.warpConnected && caps?.warpProxyOpen ? `socks5h://127.0.0.1:${warpProxyPort()}` : null
  }
  if (activeWireproxyPort) return `socks5h://127.0.0.1:${activeWireproxyPort}`
  if (activeSshPort) return `socks5h://127.0.0.1:${activeSshPort}`
  if (caps?.warpConnected && caps?.warpProxyOpen) return `socks5h://127.0.0.1:${warpProxyPort()}`
  if (caps?.torPortOpen && caps.activeTorPort) return `socks5h://127.0.0.1:${caps.activeTorPort}`
  return pickProxyPool()
}

const PROXY_HANDSHAKE_TIMEOUT_MS = 10000
const MAX_PROXY_HEADER_BYTES = 64 * 1024

export function stripIpv6Brackets(hostname) {
  const s = String(hostname ?? '')
  return s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s
}

export function formatUrlHost(host) {
  const bare = stripIpv6Brackets(host)
  return net.isIPv6(bare) ? `[${bare}]` : bare
}

export function connectViaSocks5(proxyUrl, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    let proxy
    try {
      proxy = new URL(proxyUrl)
    } catch (err) {
      reject(err)
      return
    }
    const proxyHost = stripIpv6Brackets(proxy.hostname)
    const proxyPort = Number(proxy.port || 1080)
    const bareTarget = stripIpv6Brackets(targetHost)
    const hostBuf = Buffer.from(bareTarget, 'utf8')
    if (hostBuf.length === 0 || hostBuf.length > 255) {
      reject(new Error('SOCKS5 target hostname length must be 1..255 bytes'))
      return
    }
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      reject(new Error(`SOCKS5 invalid target port: ${targetPort}`))
      return
    }
    const hasAuth = Boolean(proxy.username || proxy.password)
    const userBuf = hasAuth ? Buffer.from(decodeURIComponent(proxy.username), 'utf8') : null
    const passBuf = hasAuth ? Buffer.from(decodeURIComponent(proxy.password), 'utf8') : null
    if (hasAuth && (userBuf.length > 255 || passBuf.length > 255)) {
      reject(new Error('SOCKS5 username/password length exceeds 255 bytes'))
      return
    }

    const socket = net.connect(proxyPort, proxyHost)
    let settled = false
    const onTimeout = () => fail(new Error('SOCKS5 handshake timed out'))
    const onClose = () => fail(new Error('SOCKS5 proxy closed connection during handshake'))
    const cleanup = () => {
      socket.off('data', onData)
      socket.off('error', fail)
      socket.off('end', onClose)
      socket.off('close', onClose)
      socket.off('timeout', onTimeout)
      socket.setTimeout(0)
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      reject(err)
    }
    socket.setTimeout(PROXY_HANDSHAKE_TIMEOUT_MS)
    socket.once('timeout', onTimeout)
    socket.once('error', fail)
    socket.once('end', onClose)
    socket.once('close', onClose)
    socket.once('connect', () => {
      socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]))
    })
    let stage = 'greeting'
    let buf = Buffer.alloc(0)
    const sendConnect = () => {
      const req = Buffer.alloc(7 + hostBuf.length)
      req[0] = 0x05
      req[1] = 0x01
      req[2] = 0x00
      req[3] = 0x03
      req[4] = hostBuf.length
      hostBuf.copy(req, 5)
      req.writeUInt16BE(targetPort, 5 + hostBuf.length)
      stage = 'connect'
      socket.write(req)
    }
    function onData(chunk) {
      buf = Buffer.concat([buf, chunk])
      if (stage === 'greeting') {
        if (buf.length < 2) return
        const [ver, method] = buf
        buf = buf.subarray(2)
        if (ver !== 0x05 || method === 0xff || (method !== 0x00 && !(method === 0x02 && hasAuth))) {
          fail(new Error('SOCKS5 handshake rejected'))
          return
        }
        if (method === 0x02) {
          const authBuf = Buffer.alloc(3 + userBuf.length + passBuf.length)
          authBuf[0] = 0x01
          authBuf[1] = userBuf.length
          userBuf.copy(authBuf, 2)
          authBuf[2 + userBuf.length] = passBuf.length
          passBuf.copy(authBuf, 3 + userBuf.length)
          stage = 'auth'
          socket.write(authBuf)
        } else {
          sendConnect()
        }
      }
      if (stage === 'auth') {
        if (buf.length < 2) return
        const status = buf[1]
        buf = buf.subarray(2)
        if (status !== 0x00) {
          fail(new Error('SOCKS5 authentication failed'))
          return
        }
        sendConnect()
      }
      if (stage === 'connect') {
        if (buf.length < 4) return
        const rep = buf[1]
        const atyp = buf[3]
        let needed = 0
        if (atyp === 0x01) needed = 10
        else if (atyp === 0x04) needed = 22
        else if (atyp === 0x03) {
          if (buf.length < 5) return
          needed = 7 + buf[4]
        } else {
          fail(new Error('SOCKS5 unsupported address type'))
          return
        }
        if (buf.length < needed) return
        if (rep !== 0x00) {
          fail(new Error(`SOCKS5 connect failed with code ${rep}`))
          return
        }
        settled = true
        cleanup()
        const leftover = buf.subarray(needed)
        if (leftover.length) socket.unshift(leftover)
        resolve(socket)
      }
    }
    socket.on('data', onData)
  })
}

export function connectViaHttpProxy(proxyUrl, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    let proxy
    try {
      proxy = new URL(proxyUrl)
    } catch (err) {
      reject(err)
      return
    }
    const isHttpsProxy = proxy.protocol === 'https:'
    const proxyHost = stripIpv6Brackets(proxy.hostname)
    const port = Number(proxy.port || (isHttpsProxy ? 443 : 8080))
    const authority = `${formatUrlHost(targetHost)}:${targetPort}`
    const socket = isHttpsProxy
      ? tls.connect({ host: proxyHost, port, ...(net.isIP(proxyHost) ? {} : { servername: proxyHost }) })
      : net.connect(port, proxyHost)
    let settled = false
    const onTimeout = () => fail(new Error('HTTP proxy handshake timed out'))
    const onClose = () => fail(new Error('HTTP proxy closed connection during handshake'))
    const cleanup = () => {
      socket.off('data', onData)
      socket.off('error', fail)
      socket.off('end', onClose)
      socket.off('close', onClose)
      socket.off('timeout', onTimeout)
      socket.setTimeout(0)
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      reject(err)
    }
    socket.setTimeout(PROXY_HANDSHAKE_TIMEOUT_MS)
    socket.once('timeout', onTimeout)
    socket.once('error', fail)
    socket.once('end', onClose)
    socket.once('close', onClose)
    socket.once(isHttpsProxy ? 'secureConnect' : 'connect', () => {
      const lines = [
        `CONNECT ${authority} HTTP/1.1`,
        `Host: ${authority}`,
      ]
      if (proxy.username || proxy.password) {
        const creds = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`, 'utf8').toString('base64')
        lines.push(`Proxy-Authorization: Basic ${creds}`)
      }
      lines.push('', '')
      socket.write(lines.join('\r\n'))
    })
    let buf = Buffer.alloc(0)
    function onData(chunk) {
      buf = Buffer.concat([buf, chunk])
      const endIdx = buf.indexOf('\r\n\r\n')
      if (endIdx === -1) {
        if (buf.length > MAX_PROXY_HEADER_BYTES) fail(new Error('HTTP proxy response headers too large'))
        return
      }
      const head = buf.subarray(0, endIdx).toString('latin1')
      const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/.exec(head)
      if (!statusMatch || Number(statusMatch[1]) !== 200) {
        fail(new Error(`HTTP proxy CONNECT failed: ${head.split('\r\n')[0]}`))
        return
      }
      settled = true
      cleanup()
      const leftover = buf.subarray(endIdx + 4)
      if (leftover.length) socket.unshift(leftover)
      resolve(socket)
    }
    socket.on('data', onData)
  })
}

export function makeProxiedConnection(proxyUrl, target) {
  const isHttps = target.protocol === 'https:'
  const targetPort = Number(target.port || (isHttps ? 443 : 80))
  const bareHost = stripIpv6Brackets(target.hostname)
  const isSocks = /^socks5h?:/i.test(proxyUrl)
  return (_options, callback) => {
    const connector = isSocks
      ? connectViaSocks5(proxyUrl, bareHost, targetPort)
      : connectViaHttpProxy(proxyUrl, bareHost, targetPort)
    connector
      .then((tunnel) => {
        if (isHttps) {
          try {
            const tlsSocket = tls.connect({ socket: tunnel, ...(net.isIP(bareHost) ? {} : { servername: bareHost }) })
            callback(null, tlsSocket)
          } catch (err) {
            tunnel.destroy()
            callback(err)
          }
        } else {
          callback(null, tunnel)
        }
      })
      .catch((err) => callback(err))
  }
}

function joinUpstreamUrl(baseUrl, incomingUrl, stripPrefix = '') {
  const base = new URL(baseUrl)
  const parsedIncoming = parseRequestUrl(incomingUrl)
  if (!parsedIncoming) throw new Error('Invalid request URL')
  let relPath = parsedIncoming.pathname
  if (stripPrefix && relPath.startsWith(stripPrefix)) {
    relPath = relPath.slice(stripPrefix.length) || '/'
  }
  const basePath = base.pathname.replace(/\/+$/, '')
  const joinedPath = basePath + (relPath.startsWith('/') ? relPath : '/' + relPath)
  const target = new URL(base.origin)
  target.pathname = joinedPath
  target.search = parsedIncoming.search
  return target
}

export function proxyToUpstream(req, res, profile, egressProxyUrl, stripPrefix = '', serverKey = '', body = null) {
  let target
  try {
    target = joinUpstreamUrl(profile.upstream, req.url, stripPrefix)
  } catch {
    sendJson(res, 400, { error: 'Invalid request URL' })
    return
  }
  const headers = { ...req.headers }
  for (const hop of [
    'host',
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'upgrade',
    'x-arcode-key',
  ]) {
    delete headers[hop]
  }
  headers.host = target.host
  for (const [k, v] of Object.entries(profile.headers ?? {})) {
    headers[k] = v
  }
  const auth = buildAuthHeader(profile)
  if (auth) {
    if (serverKey) {
      delete headers.authorization
      delete headers['x-api-key']
      delete headers['x-goog-api-key']
    }
    headers[auth.name] = auth.value
  }
  const isHttps = target.protocol === 'https:'
  const client = isHttps ? https : http
  const reqOpts = {
    protocol: target.protocol,
    hostname: stripIpv6Brackets(target.hostname),
    port: target.port || (isHttps ? 443 : 80),
    path: target.pathname + target.search,
    method: req.method,
    headers,
  }
  if (egressProxyUrl) {
    const Agent = isHttps ? https.Agent : http.Agent
    const agent = new Agent({ keepAlive: false })
    agent.createConnection = makeProxiedConnection(egressProxyUrl, target)
    reqOpts.agent = agent
  }
  const forwarded = client.request(reqOpts, (upstream) => {
    upstream.on('error', (err) => {
      if (!res.headersSent) sendJson(res, 502, { error: `Upstream stream error: ${err.message}` })
      else res.destroy(err)
    })
    const outHeaders = { ...upstream.headers }
    delete outHeaders['transfer-encoding']
    delete outHeaders.connection
    res.writeHead(upstream.statusCode ?? 502, outHeaders)
    upstream.pipe(res)
  })
  forwarded.once('error', (err) => {
    if (!res.headersSent) sendJson(res, 502, { error: `Upstream unreachable: ${err.message}` })
    else res.destroy(err)
  })
  res.once('close', () => {
    if (!res.writableEnded) forwarded.destroy()
  })
  if (body !== null) forwarded.end(body)
  else req.pipe(forwarded)
}

function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  })
  res.end(payload)
}

// --- stock-engine route compatibility -------------------------------------
//
// The stock npm engine (1.19.x) answers unknown /api/* paths with a 200
// text/html SPA shell. The renderer SDK only accepts JSON and throws
// UnsupportedContentType, which leaves the window stuck at startup. The
// routes below exist only in the fork engine; answer them with the fork's
// JSON shape, translating from the stock bare routes where one exists
// (/vcs, /vcs/status, /mcp, /project) or returning empty defaults where the
// stock engine has no equivalent. Only invoked when upstream answers HTML.

const MAX_COMPAT_BYTES = 2 * 1024 * 1024

function isHtmlResponse(upstream) {
  const type = String(upstream.headers['content-type'] ?? '').toLowerCase()
  return type.includes('text/html')
}

const ENGINE_COMPRESSION_DECODERS = {
  gzip: zlib.gunzipSync,
  'x-gzip': zlib.gunzipSync,
  deflate: zlib.inflateSync,
  br: zlib.brotliDecompressSync,
}

// The stock engine compresses /api/skill once the payload grows past ~1 KB
// (the user's installed skill list). Ask it for identity encoding up front,
// and decode gzip/deflate/br if it answers compressed anyway, so the skill
// normalizer sees JSON instead of opaque bytes and the renderer never gets a
// raw stock entry without Skill.Info id/path.
function decodeCompressedBody(raw, contentEncoding) {
  const encodings = String(contentEncoding ?? '')
    .toLowerCase()
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value && value !== 'identity')
  if (encodings.length === 0) return raw
  let out = raw
  for (const encoding of encodings.reverse()) {
    const decode = ENGINE_COMPRESSION_DECODERS[encoding]
    if (!decode) return null
    out = decode(out)
  }
  return out
}

// The stock engine answers /api/skill with {location, data:[{name, description,
// location, content}]}, but the fork renderer decodes each entry as
// Skill.Info: id (Skill.ID string) and path (string) are required, and
// description/autoinvoke/content must exist. Without the aliases the @-mention
// skill menu throws "Schema validation failed: Skill.ID". Fill the missing
// fields from the stock shape instead of dropping the payload.
function normalizeSkillPayload(parsed) {
  const isArray = Array.isArray(parsed)
  const items = isArray ? parsed : Array.isArray(parsed?.data) ? parsed.data : null
  if (!items) return null
  let changed = false
  const data = items.map((item) => {
    if (!item || typeof item !== 'object') return item
    const out = { ...item }
    const name = typeof out.name === 'string' ? out.name : ''
    if (typeof out.id !== 'string' || !out.id) {
      out.id = name
      changed = true
    }
    if (typeof out.path !== 'string') {
      out.path = typeof out.location === 'string' ? out.location : name
      changed = true
    }
    if (typeof out.description !== 'string') {
      out.description = ''
      changed = true
    }
    if (typeof out.content !== 'string') {
      out.content = ''
      changed = true
    }
    if (typeof out.autoinvoke !== 'boolean') {
      out.autoinvoke = false
      changed = true
    }
    return out
  })
  if (!changed) return null
  return isArray ? data : { ...parsed, data }
}

// --- stock engine 1.19.x compatibility -----------------------------------
//
// Two stock-engine behaviours break the fork renderer:
//   1. Every opencode free model is advertised as `api.type: "native"`, which
//      the stock session runner rejects with UnsupportedApiError. Only the
//      aisdk shape runs. A global model-provider override turns them into
//      @ai-sdk/openai-compatible entries; project config and env overrides do
//      not merge into the built-in `opencode` catalog, so the global config
//      file is the only effective place for it.
//   2. Real-time events stream as `session.next.*`; the fork reducer only
//      understands `session.*`. Translating them at the bridge keeps the UI
//      out of its endless "Working" state between prompts.

const OPENCODE_NATIVE_API = 'https://opencode.ai/inference/openai/v1'
const OPENCODE_NATIVE_PROVIDER = {
  npm: '@ai-sdk/openai-compatible',
  api: OPENCODE_NATIVE_API,
}
const OPENCODE_NATIVE_FALLBACK_IDS = [
  'big-pickle', 'grok-code', 'deepseek-v4.1-flash-free', 'deepseek-v4-flash-free',
  'flint-v1.1-free', 'flint-40b-free', 'iceman-free', 'hy4-flash-free',
  'hy3-free', 'hy3-preview-free', 'glm-5-free', 'glm-5.3-flash-free',
  'glm-4.7-free', 'kimi-k2.5-free', 'minimax-m3-free', 'minimax-m3.1-flash-free',
  'minimax-m2.5-free', 'minimax-m2.1-free', 'minimax-m2.5-free',
  'longcat-2.5-free', 'longcat-2.0-free', 'mimo-v2.6-flash-free',
  'mimo-v2.5-free', 'mimo-v2-flash-free', 'mimo-v2-pro-free', 'mimo-v2-omni-free',
  'nemotron-3.5-super-vl-free', 'nemotron-3.5-lightning-free',
  'nemotron-3-ultra-free', 'nemotron-3-super-free', 'qwen3.6-plus-free',
  'qwen4-max-free', 'step-5-preview-free', 'ling-3.1-flash-free', 'ling-3.0-flash-free',
  'ling-3.0-tiny-free', 'ling-3.0-flash-fin-free', 'ling-2.6-flash-free',
  'ring-2.6-1t-free', 'laguna-s-2.1-free', 'north-mini-code-free',
  'seaglass-alpha-free', 'tidepool-alpha-free', 'pulse-alpha-free',
  'inkling-2-small-free', 'll-alpha-free', 'cat-jam-free', 'exo-free', 'beam-free',
  'fledge-alpha-free', 'space-bunny-free', 'trinity-large-preview-free',
  'x-preview-f-free',
]

function stripJsonComments(text) {
  let out = ''
  let inString = false
  let quote = ''
  let escape = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (escape) escape = false
      else if (ch === '\\') escape = true
      else if (ch === quote) inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      quote = ch
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
      out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i += 1
      continue
    }
    out += ch
  }
  return out.replace(/,\s*([}\]])/g, '$1')
}

function parseJsonObject(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '')
  const trimmed = raw.trim()
  if (!trimmed) return {}
  const parsed = JSON.parse(stripJsonComments(trimmed))
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

function nativeModelIdsFromCatalog(cacheHome) {
  const ids = new Set()
  const files = [
    path.join(cacheHome, 'opencode', 'models.json'),
    path.join(os.homedir(), '.cache', 'opencode', 'models.json'),
  ]
  for (const file of files) {
    try {
      const catalog = JSON.parse(fs.readFileSync(file, 'utf8'))
      const models = catalog?.opencode?.models
      if (!models || typeof models !== 'object') continue
      for (const [id, model] of Object.entries(models)) {
        const provider = model?.provider
        if (provider && typeof provider === 'object' && provider.api && !provider.npm) ids.add(id)
        else if (!provider || typeof provider !== 'object' || !provider.npm) ids.add(id)
      }
      if (ids.size) break
    } catch {}
  }
  // Only native entries lack an explicit provider.npm. If the cache is old or
  // missing, the fallback list covers the free tier the UI selects by default.
  if (ids.size === 0) for (const id of OPENCODE_NATIVE_FALLBACK_IDS) ids.add(id)
  return ids
}

// `env` is the engine environment (XDG_CONFIG_HOME may be supplied by the
// launcher). Merge overrides into the existing global config instead of
// replacing it, and leave explicit user model.provider blocks untouched.
export function ensureStockNativeModelConfig(env = process.env) {
  const configHome = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config')
  const cacheHome = env.XDG_CACHE_HOME || path.join(env.HOME || os.homedir(), '.cache')
  const dir = path.join(configHome, 'opencode')
  const file = path.join(dir, 'opencode.jsonc')
  const fallback = path.join(dir, 'opencode.json')
  const target = fs.existsSync(file) ? file : fs.existsSync(fallback) ? fallback : file
  let config = {}
  try {
    if (fs.existsSync(target)) config = parseJsonObject(fs.readFileSync(target, 'utf8'))
  } catch {
    return { file: target, changed: false, modelCount: 0 }
  }
  const provider = config.provider && typeof config.provider === 'object' && !Array.isArray(config.provider)
    ? { ...config.provider }
    : {}
  const opencode = provider.opencode && typeof provider.opencode === 'object' && !Array.isArray(provider.opencode)
    ? { ...provider.opencode }
    : {}
  const models = opencode.models && typeof opencode.models === 'object' && !Array.isArray(opencode.models)
    ? { ...opencode.models }
    : {}
  let changed = false
  let modelCount = 0
  for (const id of nativeModelIdsFromCatalog(cacheHome)) {
    const existing = models[id] && typeof models[id] === 'object' && !Array.isArray(models[id])
      ? models[id]
      : {}
    const existingProvider = existing.provider
    if (existingProvider && typeof existingProvider === 'object' && existingProvider.npm) {
      modelCount += 1
      continue
    }
    models[id] = { ...existing, provider: { ...OPENCODE_NATIVE_PROVIDER, ...(existingProvider ?? {}) } }
    changed = true
    modelCount += 1
  }
  if (!changed) return { file: target, changed: false, modelCount }
  opencode.models = models
  provider.opencode = opencode
  config.provider = provider
  if (!config.$schema) config.$schema = 'https://opencode.ai/config.json'
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.arcode-tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, target)
  return { file: target, changed: true, modelCount }
}

function stockEventTimestamp(evt) {
  const raw = evt?.data?.timestamp ?? evt?.created
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : Date.now()
}

function uiEvent(evt, type, data, created = stockEventTimestamp(evt)) {
  const out = { id: evt?.id, type, data, created }
  if (evt?.location !== undefined) out.location = evt.location
  if (evt?.durable !== undefined) out.durable = evt.durable
  return out
}

// Translate one stock `session.next.*` event into the fork reducer's
// `session.*` vocabulary. Returns an array because one stock step boundary is
// two fork events (the step row plus the execution running/idle transition).
export function translateStockEvent(evt) {
  if (!evt || typeof evt !== 'object' || typeof evt.type !== 'string') return []
  if (!evt.type.startsWith('session.next.')) return [evt]
  const data = evt.data && typeof evt.data === 'object' ? evt.data : {}
  const created = stockEventTimestamp(evt)
  const sessionID = data.sessionID
  const stepStarted = () => ({ ...data, started: data.started ?? data.timestamp ?? created })
  switch (evt.type) {
    case 'session.next.step.started':
      return [
        uiEvent(evt, 'session.execution.started', { sessionID, timestamp: data.timestamp ?? created }, created),
        uiEvent(evt, 'session.step.started', stepStarted(), created),
      ]
    case 'session.next.step.ended':
      return [
        uiEvent(evt, 'session.step.ended', { ...data, completed: created }, created),
        uiEvent(evt, 'session.execution.succeeded', { sessionID, timestamp: data.timestamp ?? created }, created),
      ]
    case 'session.next.step.failed':
      return [
        uiEvent(evt, 'session.step.failed', { ...data }, created),
        uiEvent(evt, 'session.execution.failed', { sessionID, timestamp: data.timestamp ?? created, error: data.error }, created),
      ]
    case 'session.next.text.started':
    case 'session.next.text.delta':
    case 'session.next.text.ended':
      return [uiEvent(evt, evt.type.replace('session.next.', 'session.'), { ...data }, created)]
    case 'session.next.reasoning.started':
    case 'session.next.reasoning.delta':
    case 'session.next.reasoning.ended':
      return [uiEvent(evt, evt.type.replace('session.next.', 'session.'), { ...data }, created)]
    case 'session.next.tool.input.started':
      return [uiEvent(evt, 'session.tool.input.started', { ...data, id: data.callID, name: data.name }, created)]
    case 'session.next.tool.input.delta':
      return [uiEvent(evt, 'session.tool.input.delta', { ...data, id: data.callID }, created)]
    case 'session.next.tool.input.ended':
      return [uiEvent(evt, 'session.tool.input.ended', { ...data, id: data.callID }, created)]
    case 'session.next.tool.called':
      return [uiEvent(evt, 'session.tool.called', { ...data, id: data.callID, name: data.tool, executed: data.provider?.executed ?? data.executed, metadata: data.provider?.metadata ?? data.metadata }, created)]
    case 'session.next.tool.progress':
      return [uiEvent(evt, 'session.tool.progress', { ...data, id: data.callID }, created)]
    case 'session.next.tool.success':
      return [uiEvent(evt, 'session.tool.success', { ...data, id: data.callID, executed: data.provider?.executed ?? data.executed, metadata: data.provider?.metadata ?? data.metadata }, created)]
    case 'session.next.tool.failed':
      return [uiEvent(evt, 'session.tool.failed', { ...data, id: data.callID, executed: data.provider?.executed ?? data.executed, metadata: data.provider?.metadata ?? data.metadata }, created)]
    case 'session.next.synthetic':
      return [uiEvent(evt, 'session.synthetic', { ...data }, created)]
    case 'session.next.agent.switched':
      return [uiEvent(evt, 'session.agent.selected', { sessionID, agent: data.agent }, created)]
    case 'session.next.model.switched':
      return [uiEvent(evt, 'session.model.selected', { sessionID, model: data.model }, created)]
    case 'session.next.prompt.admitted':
      return [uiEvent(evt, 'session.inbox.delivered', { sessionID, inboxID: data.messageID }, created)]
    case 'session.next.prompted':
      return [uiEvent(evt, 'session.inbox.enqueued', {
        sessionID, inboxID: data.messageID,
        item: { type: 'user', delivery: data.delivery ?? 'steer', payload: { text: data.prompt?.text ?? '', ...(data.prompt ?? {}) } },
      }, created)]
    case 'session.next.retried':
      {
        const assistantMessageID = data.assistantMessageID ?? data.messageID
        if (!assistantMessageID) return []
        return [uiEvent(evt, 'session.retry.scheduled', { sessionID, assistantMessageID, attempt: data.attempt, at: created, error: data.error }, created)]
      }
    case 'session.next.compaction.started':
      return [uiEvent(evt, 'session.compaction.started', { sessionID, inputID: data.messageID, reason: data.reason }, created)]
    case 'session.next.compaction.delta':
      return [uiEvent(evt, 'session.compaction.delta', { sessionID, inputID: data.messageID, text: data.text ?? data.delta ?? '' }, created)]
    case 'session.next.compaction.ended':
      return [uiEvent(evt, 'session.compaction.ended', { sessionID, inputID: data.messageID, reason: data.reason, text: data.text, recent: data.recent }, created)]
    case 'session.next.shell.started':
      return [uiEvent(evt, 'session.shell.started', { ...data, id: data.callID }, created)]
    case 'session.next.shell.ended':
      return [uiEvent(evt, 'session.shell.ended', { ...data, id: data.callID }, created)]
    default:
      return []
  }
}

function sseFrameToEvents(frame) {
  const lines = frame.split(/\r?\n/)
  const dataLines = []
  const kept = []
  let hasNonDataField = false
  for (const line of lines) {
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
    else if (line.startsWith(':')) kept.push(line)
    else if (line.trim()) { hasNonDataField = true; kept.push(line) }
  }
  if (dataLines.length === 0) return [kept.length ? kept.join('\n') : frame]
  let parsed
  try { parsed = JSON.parse(dataLines.join('\n')) } catch { return [frame] }
  if (!parsed || typeof parsed !== 'object') return [frame]
  const translated = translateStockEvent(parsed)
  if (translated.length === 0) return []
  if (translated.length === 1 && translated[0] === parsed && !hasNonDataField) return [frame]
  return translated.map((event) => `data: ${JSON.stringify(event)}`)
}

function pipeTranslatedSse(upstream, res) {
  const headersOut = { ...upstream.headers }
  delete headersOut['content-length']
  delete headersOut['content-encoding']
  delete headersOut['transfer-encoding']
  headersOut['content-type'] = headersOut['content-type'] || 'text/event-stream; charset=utf-8'
  headersOut['cache-control'] = 'no-cache, no-transform'
  headersOut['x-accel-buffering'] = 'no'
  res.writeHead(upstream.statusCode ?? 200, headersOut)
  if (typeof res.flushHeaders === 'function') res.flushHeaders()
  let pending = ''
  const writeFrame = (frame) => {
    if (!frame.trim()) return
    const out = sseFrameToEvents(frame)
    if (out.length === 0) return
    const payload = out.join('\n\n') + '\n\n'
    if (!res.write(payload)) {
      upstream.pause()
      res.once('drain', () => upstream.resume())
    }
  }
  upstream.setEncoding('utf8')
  upstream.on('data', (chunk) => {
    pending += chunk
    let idx
    while ((idx = pending.search(/\r?\n\r?\n/)) >= 0) {
      const match = /\r?\n\r?\n/.exec(pending.slice(idx))
      const frame = pending.slice(0, idx)
      pending = pending.slice(idx + match[0].length)
      writeFrame(frame)
    }
  })
  upstream.on('end', () => {
    if (pending.trim()) writeFrame(pending)
    if (!res.writableEnded) res.end()
  })
  upstream.on('error', () => { if (!res.writableEnded) res.end() })
  res.on('close', () => { try { upstream.destroy() } catch {} })
}

// The fork engine generates a random server password when none is supplied
// and prints it on stdout; every /api/* request must carry it as Basic auth
// (username `opencode`). The stock engine prints nothing and needs no auth.
const ENGINE_PASSWORD_PATTERN = /server password\s+(\S+)/i

function engineBasicAuth(password) {
  if (!password) return null
  return 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64')
}

function compatDirectory(url) {
  const raw =
    url.searchParams.get('location[directory]') ??
    url.searchParams.get('directory') ??
    url.searchParams.get('location')
  return raw || process.cwd()
}

function queryEngineJson(upstreamUrl, pathname, params, authHeader) {
  return new Promise((resolve) => {
    let target
    try {
      target = new URL(pathname, upstreamUrl)
    } catch {
      resolve(null)
      return
    }
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined && value !== null && value !== '') target.searchParams.set(key, String(value))
    }
    const probe = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: 'GET',
        headers: { accept: 'application/json', ...(authHeader ? { authorization: authHeader } : {}) },
      },
      (res) => {
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size <= MAX_COMPAT_BYTES) chunks.push(chunk)
        })
        res.on('end', () => {
          const type = String(res.headers['content-type'] ?? '').toLowerCase()
          if (res.statusCode !== 200 || !type.includes('json')) {
            resolve(null)
            return
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch {
            resolve(null)
          }
        })
      },
    )
    probe.once('error', () => resolve(null))
    probe.setTimeout(8000, () => {
      probe.destroy()
      resolve(null)
    })
    probe.end()
  })
}

async function compatApiResponse(method, url, upstreamUrl, authHeader) {
  const pathname = url.pathname
  const verb = method.toUpperCase()
  const directory = compatDirectory(url)
  const location = { directory }
  const located = (data) => ({ location, data })

  if (verb === 'GET' || verb === 'HEAD') {
    if (/^\/api\/session\/[^/]+\/inbox$/.test(pathname)) return { status: 200, body: { data: [] } }
    if (/^\/api\/session\/[^/]+\/form$/.test(pathname)) return { status: 200, body: { data: [] } }
    if (/^\/api\/session\/[^/]+\/diff$/.test(pathname)) return { status: 200, body: { data: [] } }
    if (pathname === '/api/form') return { status: 200, body: located([]) }
    if (pathname === '/api/config/shell') return { status: 200, body: [] }
    if (pathname === '/api/config') {
      return { status: 200, body: [{ type: 'directory', path: path.join(os.homedir(), '.config', 'opencode') }] }
    }
    if (pathname === '/api/vcs') {
      const info = await queryEngineJson(upstreamUrl, '/vcs', { directory }, authHeader)
      const branch = {}
      if (info && typeof info === 'object') {
        if (typeof info.branch === 'string') branch.current = info.branch
        if (typeof info.default_branch === 'string') branch.default = info.default_branch
      }
      return { status: 200, body: located({ branch }) }
    }
    if (pathname === '/api/vcs/base') return { status: 200, body: located(null) }
    if (pathname === '/api/vcs/branch') return { status: 200, body: located([]) }
    if (pathname === '/api/vcs/diff') {
      const mode = url.searchParams.get('mode') === 'branch' ? 'branch' : 'git'
      const files = await queryEngineJson(upstreamUrl, '/vcs/diff', { directory, mode }, authHeader)
      const data = Array.isArray(files)
        ? files.map((item) => ({
            file: item?.file ?? item?.path ?? '',
            patch: item?.patch ?? '',
            additions: item?.additions ?? 0,
            deletions: item?.deletions ?? 0,
          }))
        : []
      return { status: 200, body: located(data) }
    }
    if (pathname === '/api/vcs/status') {
      const files = await queryEngineJson(upstreamUrl, '/vcs/status', { directory }, authHeader)
      const data = Array.isArray(files)
        ? files.map((item) => ({
            file: item?.file ?? item?.path ?? '',
            additions: item?.additions ?? 0,
            deletions: item?.deletions ?? 0,
            status: item?.status ?? 'modified',
          }))
        : []
      return { status: 200, body: located(data) }
    }
    if (pathname === '/api/mcp') {
      const statuses = await queryEngineJson(upstreamUrl, '/mcp', { directory }, authHeader)
      const data = []
      if (statuses && typeof statuses === 'object') {
        for (const [name, value] of Object.entries(statuses)) {
          const raw = value && typeof value === 'object' ? value : {}
          const state = raw.status && typeof raw.status === 'object' ? raw.status : { status: raw.status ?? 'disconnected' }
          data.push({ ...raw, name: raw.name ?? name, status: state })
        }
      }
      return { status: 200, body: located(data) }
    }
    if (pathname === '/api/mcp/resource') return { status: 200, body: located({ resources: [], templates: [] }) }
    if (pathname === '/api/shell') return { status: 200, body: located([]) }
    if (pathname === '/api/info') {
      return {
        status: 200,
        body: {
          version: 'stock',
          pid: process.pid,
          hostname: os.hostname(),
          urls: [upstreamUrl],
          paths: { tmp: os.tmpdir() },
          capabilities: { persistentPty: false },
        },
      }
    }
    if (pathname === '/api/experimental/usage/limits') return { status: 200, body: located(null) }
    if (pathname === '/api/plugin') return { status: 200, body: located([]) }
    if (pathname === '/api/plugin/gui') {
      const pluginID = url.searchParams.get('id') ?? ''
      return {
        status: 404,
        body: { _tag: 'PluginNotFoundError', pluginID, message: `No active plugin with a ./gui-experimental bundle: ${pluginID}` },
      }
    }
    if (pathname === '/api/credential') return { status: 200, body: { data: [] } }
    if (pathname === '/api/debug/location') return { status: 200, body: [{ directory }] }
    if (pathname === '/api/model/default') {
      return { status: 404, body: { _tag: 'NotFoundError', message: 'No default model on this engine' } }
    }
    if (pathname === '/api/websearch/provider') {
      return {
        status: 200,
        body: located([
          { id: 'exa', name: 'Exa' },
          { id: 'firecrawl', name: 'Firecrawl' },
          { id: 'parallel', name: 'Parallel' },
          { id: 'tavily', name: 'Tavily' },
          { id: 'tinyfish', name: 'TinyFish' },
        ]),
      }
    }
    if (pathname === '/api/project') {
      const projects = await queryEngineJson(upstreamUrl, '/project', { directory }, authHeader)
      const data = Array.isArray(projects)
        ? projects.map((project) => ({
            id: project?.id ?? '',
            canonical: project?.canonical ?? project?.worktree ?? '',
            ...(project?.vcs ? { vcs: project.vcs } : {}),
            worktree: project?.worktree ?? project?.canonical ?? '',
            sandboxes: Array.isArray(project?.sandboxes) ? project.sandboxes : [],
            time: {
              created: project?.time?.created ?? 0,
              updated: project?.time?.updated ?? project?.time?.created ?? Date.now(),
              active: project?.time?.active ?? project?.time?.updated ?? project?.time?.created ?? Date.now(),
              ...(project?.time?.archived !== undefined ? { archived: project.time.archived } : {}),
            },
          }))
        : []
      return { status: 200, body: data }
    }
    if (pathname === '/api/experimental/session/stats') {
      const now = Date.now()
      return {
        status: 200,
        body: {
          data: {
            range: { from: now, to: now },
            sessions: 0,
            subagents: 0,
            prompts: 0,
            steps: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            tools: { mode: 'summary', totals: { calls: 0, succeeded: 0, failed: 0, unfinished: 0 } },
            activeDays: 0,
            streak: 0,
            activity: [],
            models: [],
          },
        },
      }
    }
    if (pathname === '/api/experimental/artifacts') return { status: 200, body: located([]) }
    if (pathname === '/api/experimental/artifacts/providers') {
      return { status: 200, body: located([{ id: 'local', name: 'Local', capabilities: ['static'], default: true }]) }
    }
    if (pathname === '/api/experimental/automation') return { status: 200, body: { data: [] } }
    if (pathname === '/api/experimental/job') return { status: 200, body: { data: [] } }
    if (pathname === '/api/experimental/machine') {
      return { status: 403, body: { _tag: 'ForbiddenError', message: 'Machines are disabled; enable experimental.machines' } }
    }
    if (pathname === '/api/worktree') return { status: 200, body: located([]) }
    if (pathname === '/api/experimental/voice/models') return { status: 200, body: located([]) }

    const agentMatch = /^\/api\/agent\/([^/]+)$/.exec(pathname)
    if (agentMatch) {
      const agentID = decodeURIComponent(agentMatch[1])
      const agents = await queryEngineJson(upstreamUrl, '/api/agent', { directory }, authHeader)
      const list = Array.isArray(agents?.data) ? agents.data : []
      const found = list.find((agent) => agent?.id === agentID || agent?.name === agentID)
      if (found) return { status: 200, body: located(found) }
      return { status: 404, body: { _tag: 'AgentNotFoundError', agentID, message: `Agent not found: ${agentID}` } }
    }
  }

  if (verb === 'DELETE') return { status: 204, body: null }
  return {
    status: 404,
    body: { _tag: 'NotFoundError', message: `Route not implemented by this engine: ${verb} ${pathname}` },
  }
}

function respondCompat(res, result) {
  if (result.status === 204 || result.body === null || result.body === undefined) {
    res.writeHead(result.status, {
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    })
    res.end()
    return
  }
  sendJson(res, result.status, result.body)
}

function parseBody(buffer) {
  if (!buffer || !buffer.length) return {}
  try {
    const parsed = JSON.parse(buffer.toString('utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

// The renderer sends the fork prompt body ({text, files, agents, skills,
// metadata, delivery, resume}) to /api/session/:id/prompt. The stock engine
// serves the same route but expects {id?, prompt: {text, files?, agents?},
// delivery?, resume?} and answers 400 Missing key ["prompt"] otherwise.
// Send the original body first (fork engines accept it) and retry with the
// translated body only when the engine rejects it for the missing prompt key.
function translatePromptBody(buffer) {
  let parsed
  try {
    parsed = JSON.parse(buffer.toString('utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (parsed.prompt !== undefined || typeof parsed.text !== 'string') return null

  const prompt = { text: parsed.text }
  if (Array.isArray(parsed.files) && parsed.files.length > 0) {
    prompt.files = parsed.files
      .map((file) => {
        const item = { uri: file?.uri ?? file?.url ?? file?.path ?? '' }
        const name = file?.name ?? file?.filename
        if (name) item.name = name
        if (file?.description) item.description = file.description
        const source = file?.source
        if (source && typeof source.text === 'string' && Number.isFinite(source.start) && Number.isFinite(source.end)) {
          item.source = { start: source.start, end: source.end, text: source.text }
        }
        return item
      })
      .filter((file) => file.uri)
  }
  if (Array.isArray(parsed.agents) && parsed.agents.length > 0) {
    prompt.agents = parsed.agents
      .map((agent) => {
        const item = { name: agent?.name ?? '' }
        const source = agent?.source
        if (source && typeof source.text === 'string' && Number.isFinite(source.start) && Number.isFinite(source.end)) {
          item.source = { start: source.start, end: source.end, text: source.text }
        }
        return item
      })
      .filter((agent) => agent.name)
  }

  const translated = { prompt }
  if (typeof parsed.id === 'string') translated.id = parsed.id
  if (parsed.delivery) translated.delivery = parsed.delivery
  if (typeof parsed.resume === 'boolean') translated.resume = parsed.resume
  return Buffer.from(JSON.stringify(translated), 'utf8')
}

function decodeBodyForJson(raw, encoding) {
  const enc = String(encoding ?? '').trim().toLowerCase()
  if (!enc || enc === 'identity') return raw
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(raw)
    if (enc === 'deflate') return zlib.inflateSync(raw)
    if (enc === 'br') return zlib.brotliDecompressSync(raw)
  } catch {
    return null
  }
  return null
}

function proxyToEngine(req, res, upstreamUrl, body, authHeader) {
  const parsedReq = parseRequestUrl(req.url)
  if (!parsedReq) {
    sendJson(res, 400, { error: 'Invalid request URL' })
    return
  }
  const base = new URL(upstreamUrl)
  const target = new URL(base.origin)
  target.pathname = parsedReq.pathname
  target.search = parsedReq.search
  const promptTarget = req.method === 'POST' && /^\/api\/session\/[^/]+\/prompt$/.test(target.pathname)
  const headers = { ...req.headers }
  delete headers.host
  delete headers.connection
  if (req.method === 'GET' && target.pathname === '/api/skill') {
    // Force an uncompressed body so the skill normalizer always runs; a
    // compressed stock response used to skip it and crash the renderer.
    headers['accept-encoding'] = 'identity'
    delete headers['if-none-match']
    delete headers['if-modified-since']
  }
  if (promptTarget) headers['accept-encoding'] = 'identity'
  if (authHeader) headers.authorization = authHeader
  let activeUpstreamReq = null
  const onClientClose = () => {
    if (!res.writableEnded && activeUpstreamReq) activeUpstreamReq.destroy()
  }
  res.once('close', onClientClose)
  const forwarded = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method: req.method,
      headers,
    },
    (upstream) => {
      upstream.on('error', (err) => {
        if (!res.headersSent) sendJson(res, 502, { error: `Engine stream error: ${err.message}` })
        else res.destroy(err)
      })
      const sseTarget =
        req.method === 'GET' &&
        /^\/(?:api|global)(?:\/session\/[^/]+)?\/event$/.test(target.pathname) &&
        String(upstream.headers['content-type'] ?? '').toLowerCase().includes('text/event-stream')
      if (sseTarget) {
        pipeTranslatedSse(upstream, res)
        return
      }
      if (promptTarget && upstream.statusCode === 400) {
        const chunks = []
        let size = 0
        let overflow = false
        upstream.on('data', (chunk) => {
          size += chunk.length
          if (size > MAX_COMPAT_BYTES) {
            overflow = true
            return
          }
          chunks.push(chunk)
        })
        upstream.on('end', () => {
          if (overflow) {
            if (!res.headersSent) sendJson(res, 502, { error: 'Engine error response too large' })
            return
          }
          const raw = Buffer.concat(chunks)
          const decoded = decodeBodyForJson(raw, upstream.headers['content-encoding'])
          let parsed = null
          try {
            parsed = JSON.parse((decoded ?? raw).toString('utf8'))
          } catch {}
          const message = String(parsed?.message ?? '')
          const translated = /missing key/i.test(message) && /prompt/i.test(message) ? translatePromptBody(body) : null
          if (!translated) {
            res.writeHead(upstream.statusCode, upstream.headers)
            res.end(raw)
            return
          }
          const retryHeaders = { ...headers, 'content-length': String(translated.length) }
          delete retryHeaders['transfer-encoding']
          const retry = http.request(
            {
              hostname: target.hostname,
              port: target.port,
              path: target.pathname + target.search,
              method: req.method,
              headers: retryHeaders,
            },
            (second) => {
              second.on('error', (err) => {
                if (!res.headersSent) sendJson(res, 502, { error: `Engine stream error: ${err.message}` })
                else res.destroy(err)
              })
              res.writeHead(second.statusCode ?? 502, second.headers)
              second.pipe(res)
            },
          )
          activeUpstreamReq = retry
          retry.once('error', (err) => {
            if (!res.headersSent) sendJson(res, 502, { error: `Engine unreachable: ${err.message}` })
            else res.destroy(err)
          })
          retry.write(translated)
          retry.end()
        })
        return
      }
      // Stock engines return /api/skill in their own schema; rewrite it into
      // the fork renderer's Skill.Info shape before the renderer decodes it.
      const skillTarget = req.method === 'GET' && target.pathname === '/api/skill'
      if (skillTarget && upstream.statusCode === 200 && !isHtmlResponse(upstream)) {
        const chunks = []
        let size = 0
        let overflow = false
        upstream.on('data', (chunk) => {
          size += chunk.length
          if (size > MAX_SKILL_RESPONSE_BYTES) {
            overflow = true
            return
          }
          chunks.push(chunk)
        })
        upstream.on('end', () => {
          if (overflow) {
            if (!res.headersSent) sendJson(res, 502, { error: 'Skill response too large' })
            return
          }
          const raw = Buffer.concat(chunks)
          let decoded = raw
          let decodedOk = true
          const encoding = upstream.headers['content-encoding']
          if (encoding) {
            try {
              const result = decodeCompressedBody(raw, encoding)
              if (result === null) decodedOk = false
              else decoded = result
            } catch {
              decodedOk = false
            }
          }
          if (!decodedOk) {
            res.writeHead(upstream.statusCode, upstream.headers)
            res.end(raw)
            return
          }
          let normalized = null
          try {
            normalized = normalizeSkillPayload(JSON.parse(decoded.toString('utf8')))
          } catch {}
          const payload = normalized ? Buffer.from(JSON.stringify(normalized), 'utf8') : decoded
          const headersOut = { ...upstream.headers }
          delete headersOut['content-encoding']
          delete headersOut['transfer-encoding']
          delete headersOut['content-length']
          headersOut['content-length'] = String(payload.length)
          res.writeHead(upstream.statusCode, headersOut)
          res.end(payload)
        })
        return
      }

      const compatTarget = target.pathname.startsWith('/api/') || target.pathname.startsWith('/auth/')
      if (compatTarget && isHtmlResponse(upstream)) {
        // Stock engine SPA fallback: answer with compat JSON instead of
        // letting the renderer throw UnsupportedContentType: text/html.
        upstream.resume()
        compatApiResponse(req.method ?? 'GET', target, upstreamUrl, authHeader)
          .then((result) => respondCompat(res, result))
          .catch((err) => {
            if (!res.headersSent) sendJson(res, 500, { error: `Route compat failed: ${err.message}` })
            else res.destroy(err)
          })
        return
      }
      res.writeHead(upstream.statusCode ?? 502, upstream.headers)
      upstream.pipe(res)
    },
  )
  activeUpstreamReq = forwarded
  forwarded.once('error', (err) => {
    if (!res.headersSent) sendJson(res, 502, { error: `Engine unreachable: ${err.message}` })
    else res.destroy(err)
  })
  if (body !== null && body !== undefined) {
    if (body.length) forwarded.write(body)
    forwarded.end()
  } else {
    req.pipe(forwarded)
  }
}

export function mergeNoProxy(existing) {
  const required = ['127.0.0.1', 'localhost', '::1']
  const items = String(existing ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const lower = new Set(items.map((s) => s.toLowerCase()))
  for (const host of required) {
    if (!lower.has(host)) {
      items.push(host)
      lower.add(host)
    }
  }
  return items.join(',')
}

function startEngine(opts, egressProxyUrl = null) {
  const engine = opts.engine
  if (!engine) throw new Error('Missing --engine')
  const args = opts.engineArgs?.length ? opts.engineArgs : ['serve', '--hostname', '127.0.0.1', '--port', '0']
  const env = { ...process.env }
  delete env.OPENCODE_SERVER_PASSWORD
  delete env.OPENCODE_SERVER_USERNAME
  if (!IS_WIN) {
    // GUI-launched Linux sessions often carry no XDG_* or HOME variables. The
    // stock engine resolves its config and auth under XDG_CONFIG_HOME, so an
    // empty value hides ~/.config/opencode and every provider call fails with
    // a 500. Fill the standard defaults before spawning the engine.
    const home = env.HOME || os.homedir()
    if (!env.HOME) env.HOME = home
    if (!env.XDG_CONFIG_HOME) env.XDG_CONFIG_HOME = path.join(home, '.config')
    if (!env.XDG_STATE_HOME) env.XDG_STATE_HOME = path.join(home, '.local', 'state')
    if (!env.XDG_CACHE_HOME) env.XDG_CACHE_HOME = path.join(home, '.cache')
    if (!env.XDG_DATA_HOME) env.XDG_DATA_HOME = path.join(home, '.local', 'share')
    try {
      ensureStockNativeModelConfig(env)
    } catch {}
  }
  if (egressProxyUrl) {
    env.HTTP_PROXY = egressProxyUrl
    env.HTTPS_PROXY = egressProxyUrl
    env.ALL_PROXY = egressProxyUrl
    env.http_proxy = egressProxyUrl
    env.https_proxy = egressProxyUrl
    env.all_proxy = egressProxyUrl
    const noProxy = mergeNoProxy([env.NO_PROXY, env.no_proxy].filter(Boolean).join(','))
    env.NO_PROXY = noProxy
    env.no_proxy = noProxy
  }
  const child = spawnCommand(engine, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  })
  let tail = ''
  const capture = (chunk) => { tail = (tail + chunk.toString('utf8')).slice(-8192) }
  child.stdout?.on('data', capture)
  child.stderr?.on('data', capture)
  child.once('error', (err) => { tail += `\nspawn error: ${err.message}` })
  return { child, tail: () => tail }
}

async function waitEngineUrl(proc, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs
  let url = null
  let passwordDeadline = 0
  while (Date.now() < deadline) {
    const tail = proc.tail()
    if (!url) {
      const match = /listening on (https?:\/\/[^\s"']+)/i.exec(tail)
      if (match) {
        url = match[1].replace(/[.,;]+$/, '')
        // Fork engines print the generated password right after the listen
        // line; give stdout a beat to flush it before giving up on auth.
        passwordDeadline = Date.now() + 1500
      }
    }
    if (url) {
      const password = ENGINE_PASSWORD_PATTERN.exec(tail)
      if (password) return { url, password: password[1] }
      if (Date.now() >= passwordDeadline) return { url, password: null }
    }
    if (proc.child.exitCode !== null && proc.child.exitCode !== 0) {
      throw new Error('Engine exited before listening: ' + proc.tail().trim().slice(-400))
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('Timed out waiting for the engine to listen: ' + proc.tail().trim().slice(-400))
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

// A second bridge for the same state file would spawn a second engine, and
// the shell retries service starts, so without this one per window you end up
// with hundreds of engine processes. The lock file records the live bridge pid
// and URL; a dead pid is ignored and replaced.
async function claimBridgeLock(stateFile) {
  const lockFile = path.join(path.dirname(stateFile), BRIDGE_LOCK_ENTRY)
  await fsp.mkdir(path.dirname(lockFile), { recursive: true })
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const handle = await fsp.open(lockFile, 'wx')
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, url: null, enginePid: null, startedAt: Date.now() }), 'utf8')
      } finally {
        await handle.close()
      }
      return { reuse: null, lockFile }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
    let saved = null
    try {
      saved = JSON.parse(await fsp.readFile(lockFile, 'utf8'))
    } catch {
      try {
        const st = await fsp.stat(lockFile)
        if (Date.now() - st.mtimeMs < 1000) {
          await new Promise((r) => setTimeout(r, 75))
          saved = JSON.parse(await fsp.readFile(lockFile, 'utf8'))
        }
      } catch {}
    }
    if (saved && isAlive(saved.pid) && saved.pid !== process.pid) {
      if (saved.url) return { reuse: saved, lockFile }
      const deadline = Date.now() + 30000
      while (Date.now() < deadline && isAlive(saved.pid)) {
        await new Promise((r) => setTimeout(r, 100))
        try {
          const updated = JSON.parse(await fsp.readFile(lockFile, 'utf8'))
          if (updated?.url && isAlive(updated.pid)) return { reuse: updated, lockFile }
          saved = updated ?? saved
        } catch {
          break
        }
      }
      if (saved?.url && isAlive(saved.pid)) return { reuse: saved, lockFile }
      if (isAlive(saved.pid)) {
        throw new Error(`Another bridge (pid ${saved.pid}) holds ${lockFile} but has not started listening`)
      }
    }
    await fsp.rm(lockFile, { force: true }).catch(() => {})
  }
  throw new Error(`Failed to claim bridge lock ${lockFile}`)
}

async function writeBridgeLock(lockFile, payload) {
  const tmpFile = `${lockFile}.${process.pid}.tmp`
  await fsp.writeFile(tmpFile, JSON.stringify(payload), 'utf8')
  await fsp.rename(tmpFile, lockFile)
}

function releaseBridgeLock(lockFile) {
  try {
    const saved = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
    if (saved?.pid === process.pid) fs.rmSync(lockFile, { force: true })
  } catch {}
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv)
  const runtime = resolveBackendRuntime(opts)
  const root = repoRoot()
  const stateFile = runtime.stateFile
  const file = configPath(stateFile)

  let lock = { reuse: null, lockFile: null }
  if (!runtime.noLock) {
    lock = await claimBridgeLock(stateFile)
    if (lock.reuse) {
      console.log(`${BRIDGE_MARKER} listening on ${lock.reuse.url} (reused pid ${lock.reuse.pid})`)
      process.exit(0)
    }
  } else {
    await fsp.mkdir(path.dirname(file), { recursive: true })
  }

  let saved = {}
  try {
    saved = JSON.parse(await fsp.readFile(file, 'utf8'))
  } catch {}
  const config = { ...defaultConfig(), ...(saved.config ?? {}) }
  config.usage = normalizeUsageConfig(config.usage)
  const state = { ...defaultState(), ...(saved.state ?? {}) }
  state.rotating = false
  let writeTimer = null
  const writeNow = () => fsp.writeFile(file, JSON.stringify({ config, state }, null, 2), 'utf8').catch(() => {})

  // Usage ledger: separate file so resetting it never touches egress config,
  // and a day roll at resetHour starts a fresh counter automatically.
  const usageFile = usageLedgerPath(stateFile)
  let usageLedger
  try {
    usageLedger = normalizeLedger(JSON.parse(await fsp.readFile(usageFile, 'utf8')), usageDayKey(Date.now(), config.usage.resetHour))
  } catch {
    usageLedger = defaultLedger(usageDayKey(Date.now(), config.usage.resetHour))
  }
  let usageTimer = null
  const usageWriteNow = () => fsp.writeFile(usageFile, JSON.stringify(usageLedger, null, 2), 'utf8').catch(() => {})
  const persistUsage = () => {
    if (usageTimer) clearTimeout(usageTimer)
    usageTimer = setTimeout(() => {
      usageTimer = null
      usageWriteNow()
    }, USAGE_SAVE_DEBOUNCE_MS)
  }
  const flushUsage = async () => {
    if (usageTimer) { clearTimeout(usageTimer); usageTimer = null }
    await usageWriteNow()
  }
  const rollUsageDay = () => {
    const day = usageDayKey(Date.now(), config.usage.resetHour)
    if (usageLedger.day !== day) {
      usageLedger = defaultLedger(day)
      persistUsage()
    }
    return usageLedger
  }
  const persist = () => {
    if (writeTimer) clearTimeout(writeTimer)
    writeTimer = setTimeout(() => {
      writeTimer = null
      writeNow()
    }, STATE_SAVE_DEBOUNCE_MS)
  }
  const flush = async () => {
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null }
    await writeNow()
  }

  const caps = await refreshCapabilities(capabilities(root), root, config)
  const isUpstreamMode = runtime.activeProfile.mode === 'upstream'
  let proc = null
  let server = null
  let upstreamUrl = runtime.activeProfile.upstream
  let upstreamAuth = null
  try {
    if (!isUpstreamMode) {
      const initialProxy = activeEgressProxyUrl(config, caps)
      proc = startEngine({ ...opts, engine: runtime.activeProfile.engine ?? opts.engine, engineArgs: runtime.activeProfile.engineArgs }, initialProxy)
      const engineInfo = await waitEngineUrl(proc)
      upstreamUrl = engineInfo.url
      upstreamAuth = engineBasicAuth(engineInfo.password)
    } else if (!upstreamUrl) {
      throw new Error('Missing --upstream or --engine')
    }
  } catch (err) {
    stopChild(proc?.child)
    if (lock.lockFile) releaseBridgeLock(lock.lockFile)
    throw err
  }
  if (caps.warpConnected) {
    const curl = curlBinary(root)
    const warpPort = warpProxyPort()
    const initial = await trace(await portOpen(warpPort) ? warpPort : null, curl)
    if (initial.ok) {
      state.currentIp = initial.ip
      state.currentColo = initial.colo
      state.currentCountry = initial.country
      state.lastProbeAt = Date.now()
      state.lastProbeLatencyMs = initial.latencyMs
    }
  }
  persist()

  const handleEgress = async (req, res, route, body) => {
    try {
      switch (route) {
        case '/egress': {
          await refreshCapabilities(caps, root, config)
          if (req.method === 'POST') {
            Object.assign(config, body.config ?? body)
            await flush()
          }
          sendJson(res, 200, { config, state, capabilities: caps })
          return
        }
        case '/egress/config': {
          Object.assign(config, body.config ?? body)
          if (body.probe) {
            const checked = await trace(caps.warpConnected && caps.warpProxyOpen ? warpProxyPort() : null, curlBinary(root))
            if (checked.ok) {
              state.currentIp = checked.ip
              state.currentColo = checked.colo
              state.currentCountry = checked.country
              state.lastProbeAt = Date.now()
              state.lastProbeLatencyMs = checked.latencyMs
            }
          }
          await flush()
          sendJson(res, 200, { ok: true, config, state, capabilities: caps })
          return
        }
        case '/egress/probe': {
          const socks = body.socksPort ?? (caps.warpConnected && caps.warpProxyOpen ? warpProxyPort() : caps.torPortOpen ? caps.activeTorPort : null)
          const checked = await trace(socks, curlBinary(root))
          if (checked.ok) {
            state.currentIp = checked.ip
            state.currentColo = checked.colo
            state.currentCountry = checked.country
            state.lastProbeAt = Date.now()
            state.lastProbeLatencyMs = checked.latencyMs
            state.lastStatus = 'ok'
            state.lastError = null
          } else {
            state.lastStatus = 'error'
            state.lastError = checked.error
          }
          await flush()
          sendJson(res, 200, { ok: checked.ok, config, state, probe: checked })
          return
        }
        case '/egress/rotate': {
          if (state.rotating) {
            sendJson(res, 409, { ok: false, config, state, result: { detail: 'Rotation already in progress' } })
            return
          }
          state.rotating = true
          await flush()
          const fromIp = state.currentIp
          const requested = body.method && METHODS.includes(body.method) ? body.method : config.activeMethod ?? 'auto'
          const order = requested === 'auto'
            ? (config.failoverOrder ?? defaultConfig().failoverOrder).filter((m) => m !== 'direct')
            : [requested]
          let lastError = ''
          let outcome = null
          let usedMethod = requested
          for (const method of order) {
            try {
              outcome = await rotateMethod(method, config, state, caps, root)
              usedMethod = method
              break
            } catch (err) {
              lastError = err.message ?? String(err)
              if (requested !== 'auto') break
            }
          }
          state.rotating = false
          if (!outcome) {
            const failed = {
              id: crypto.randomUUID(),
              method: requested,
              at: Date.now(),
              fromIp: fromIp ?? state.currentIp ?? null,
              toIp: null,
              colo: '',
              country: '',
              detail: lastError || 'No rotation method succeeded',
              ok: false,
            }
            state.lastStatus = 'error'
            state.lastError = lastError
            state.lastRotation = failed
            await flush()
            sendJson(res, 200, {
              ok: false,
              config,
              state,
              result: { id: failed.id, method: failed.method, fromIp: failed.fromIp, toIp: null, detail: failed.detail },
            })
            return
          }
          const entry = recordRotation(state, config, outcome, usedMethod, fromIp)
          await flush()
          sendJson(res, 200, {
            ok: true,
            config,
            state,
            result: {
              id: entry.id,
              method: usedMethod,
              fromIp: entry.fromIp,
              toIp: entry.toIp,
              colo: entry.colo,
              detail: entry.detail,
            },
          })
          return
        }
        case '/egress/warp': {
          // Read-only: WARP connect/disconnect/fix/rotate/mode changes are
          // owned by the Arcode reset engine, never the bridge.
          const action = body.action ?? 'status'
          const exe = warpCliPath()
          let output = ''
          let ok = true
          let downloadUrl = null
          if (!exe) {
            ok = false
            output = IS_WIN
              ? 'warp-cli.exe not found. Install Cloudflare WARP manually.'
              : 'warp-cli not found. Install cloudflare-warp from pkg.cloudflareclient.com.'
          } else if (action === 'status') {
            const status = await warpRun(exe, ['status'], { timeout: 5000 })
            output = (status.stdout || status.stderr).trim()
          } else if (action === 'version') {
            const status = await warpRun(exe, ['--version'], { timeout: 5000 })
            output = (status.stdout || status.stderr).trim()
          } else {
            ok = false
            output = 'WARP is managed by the Arcode reset engine (Reset limit / Auto-rotate).'
          }
          await refreshCapabilities(caps, root, config)
          persist()
          sendJson(res, 200, { ok, config, state, capabilities: caps, output, warpMissing: !exe, downloadUrl })
          return
        }
        case '/egress/harvest': {
          const curl = curlBinary(root)
          const sources = (config.harvestSources ?? []).filter((u) => /^https?:\/\//.test(u))
          const added = []
          for (const source of sources.slice(0, 4)) {
            const fetched = await run(curl, ['-sS', '--max-time', '10', source], { timeout: 12000 })
            if (!fetched.ok) continue
            for (const line of fetched.stdout.split(/\r?\n/)) {
              const candidate = line.trim()
              if (!/^\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}$/.test(candidate)) continue
              const url = `http://${candidate}`
              if ((config.proxies ?? []).some((p) => p.url === url)) continue
              const checked = await proxyTrace(url, curl, false)
              if (checked.ok) added.push({ id: crypto.randomUUID(), url, enabled: true, ip: checked.ip, source })
              if (added.length >= 20) break
            }
            if (added.length >= 20) break
          }
          config.proxies = [...(config.proxies ?? []), ...added].slice(0, 100)
          persist()
          sendJson(res, 200, {
            ok: added.length > 0,
            config,
            state,
            totalPool: config.proxies.length,
            detail: added.length ? `Verified ${added.length} fresh proxies (${config.proxies.length} total)` : 'No working proxies found; add harvest URLs in Advanced',
          })
          return
        }
        case '/egress/test-node': {
          const curl = curlBinary(root)
          const kind = body.kind ?? 'proxy-pool'
          let checked
          if (kind === 'cloudflare-worker') {
            const url = String(body.url ?? '')
            checked = await run(curl, ['-sS', '--max-time', '8', url.replace(/\/+$/, '') + '/cdn-cgi/trace'], { timeout: 10000 })
              .then((r) => {
                if (!r.ok) return { ok: false, error: r.stderr }
                const map = {}
                for (const line of r.stdout.split(/\r?\n/)) {
                  const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
                  if (m) map[m[1]] = m[2].trim()
                }
                return map.ip ? { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '' } : { ok: false, error: 'no ip in trace' }
              })
          } else {
            const proxy = body.url ?? body.endpoint
            checked = proxy ? await proxyTrace(proxy, curl, !!body.viaWarp) : { ok: false, error: 'missing node url' }
          }
          sendJson(res, 200, { ok: checked.ok, config, probe: checked })
          return
        }
        case '/egress/clear-history': {
          state.history = []
          persist()
          sendJson(res, 200, { ok: true, config, state })
          return
        }
        case '/egress/clear-burnt': {
          state.burntIps = []
          persist()
          sendJson(res, 200, { ok: true, config, state })
          return
        }
        case '/usage': {
          const ledger = rollUsageDay()
          const session = typeof body.session === 'string'
            ? body.session
            : new URL(req.url, 'http://127.0.0.1').searchParams.get('session')
          sendJson(res, 200, {
            ok: true,
            config: { usage: config.usage },
            state: usageSummary(config, ledger),
            session: session ? (ledger.sessions[session] ?? { requests: 0, tokens: 0 }) : null,
            sessionLimit: usageStatus(config, ledger, session ?? '').limit,
          })
          return
        }
        case '/usage/config': {
          const patch = body.config?.usage ?? body.usage ?? body
          config.usage = normalizeUsageConfig({ ...config.usage, ...patch })
          await flush()
          const ledger = rollUsageDay()
          sendJson(res, 200, { ok: true, config: { usage: config.usage }, state: usageSummary(config, ledger) })
          return
        }
        case '/usage/reset': {
          usageLedger = defaultLedger(usageDayKey(Date.now(), config.usage.resetHour))
          await flushUsage()
          sendJson(res, 200, { ok: true, config: { usage: config.usage }, state: usageSummary(config, usageLedger) })
          return
        }
        default:
          sendJson(res, 404, { error: `Unknown egress route: ${route}` })
      }
    } catch (err) {
      state.rotating = false
      state.lastStatus = 'error'
      state.lastError = err.message ?? String(err)
      persist()
      sendJson(res, 200, { ok: false, config, state, error: state.lastError, result: { detail: state.lastError } })
    }
  }

  server = http.createServer((req, res) => {
    const parsedReqUrl = parseRequestUrl(req.url)
    if (!parsedReqUrl) {
      sendJson(res, 400, { error: 'Invalid request URL' })
      return
    }
    const pathname = parsedReqUrl.pathname
    const route = ensureBridgeRoutes(parsedReqUrl)

    if (req.method === 'OPTIONS' && (route || pathname === '/health')) {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
      })
      res.end()
      return
    }

    if (pathname === '/health' && req.method === 'GET') {
      if (runtime.serverKey && !isAuthorized(req, runtime.serverKey)) {
        sendJson(res, 200, { ok: true, authRequired: true })
        return
      }
      sendJson(res, 200, {
        ok: true,
        mode: runtime.activeProfile.mode,
        profile: runtime.activeProfile.name,
        upstream: upstreamUrl,
        profiles: Object.keys(runtime.profiles),
        egress: {
          ip: state.currentIp,
          colo: state.currentColo,
          country: state.currentCountry,
          status: state.lastStatus,
          proxy: activeEgressProxyUrl(config, caps),
        },
      })
      return
    }

    if (!isAuthorized(req, runtime.serverKey)) {
      sendJson(res, 401, { error: 'Unauthorized' })
      return
    }

    if (route) {
      readCappedBody(req, MAX_BRIDGE_BODY, (bodyBuffer) => {
        handleEgress(req, res, route, parseBody(bodyBuffer)).catch((err) => {
          if (!res.headersSent) sendJson(res, 500, { error: err.message })
        })
      }, (streamErr) => {
        if (streamErr) {
          if (!res.headersSent) sendJson(res, 400, { error: streamErr.message })
          return
        }
        sendJson(res, 413, { error: 'request body too large', maxBytes: MAX_BRIDGE_BODY })
      })
      return
    }

    // Upstream proxy modes (standalone or /p/<profile>) meter the same ledger
    // when the request is a completion call; everything else streams through.
    const dispatchUpstream = (profile, stripPrefix) => {
      if (!isUpstreamPromptDispatch(req.method, pathname)) {
        proxyToUpstream(req, res, profile, activeEgressProxyUrl(config, caps), stripPrefix, runtime.serverKey)
        return
      }
      readUpstreamPrompt(req, (bodyBuffer) => {
        const ledger = rollUsageDay()
        const info = upstreamPromptInfo(req.headers, bodyBuffer)
        const gate = usageStatus(config, ledger, info.session, info.tokens)
        if (gate.blocked) {
          recordUsage(ledger, info, 'blocked')
          persistUsage()
          sendJson(res, 429, {
            error: 'usage limit reached',
            code: 'usage_limit',
            limit: gate.limit,
            session: info.session,
            usage: usageSummary(config, ledger),
          })
          return
        }
        recordUsage(ledger, info, 'allowed')
        persistUsage()
        proxyToUpstream(req, res, profile, activeEgressProxyUrl(config, caps), stripPrefix, runtime.serverKey, bodyBuffer)
      }, () => {
        sendJson(res, 413, { error: 'request body too large', code: 'usage_body_limit', maxBytes: MAX_UPSTREAM_BODY })
      })
    }

    const prefixMatch = /^\/p\/([^/]+)(\/.*|$)/.exec(pathname)
    if (prefixMatch) {
      const targetName = decodeURIComponent(prefixMatch[1])
      const targetProfile = runtime.profiles[targetName]
      if (!targetProfile || !targetProfile.upstream) {
        sendJson(res, 404, { error: `Unknown profile: ${targetName}` })
        return
      }
      dispatchUpstream(targetProfile, `/p/${prefixMatch[1]}`)
      return
    }

    if (isUpstreamMode) {
      dispatchUpstream(runtime.activeProfile, '')
      return
    }

    if (!isPromptDispatch(req.method, pathname)) {
      proxyToEngine(req, res, upstreamUrl, null, upstreamAuth)
      return
    }

    readCappedBody(req, MAX_UPSTREAM_BODY, (bodyBuffer) => {
      const ledger = rollUsageDay()
      const info = promptUsageInfo(pathname, bodyBuffer)
      const gate = usageStatus(config, ledger, info.session, info.tokens)
      if (gate.blocked) {
        recordUsage(ledger, info, 'blocked')
        persistUsage()
        sendJson(res, 429, {
          error: 'usage limit reached',
          code: 'usage_limit',
          limit: gate.limit,
          session: info.session,
          usage: usageSummary(config, ledger),
        })
        return
      }
      recordUsage(ledger, info, 'allowed')
      persistUsage()
      proxyToEngine(req, res, upstreamUrl, bodyBuffer ?? Buffer.alloc(0), upstreamAuth)
    }, (streamErr) => {
      if (streamErr) {
        if (!res.headersSent) sendJson(res, 400, { error: streamErr.message })
        return
      }
      sendJson(res, 413, { error: 'request body too large', code: 'usage_body_limit', maxBytes: MAX_UPSTREAM_BODY })
    })
  })

  try {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(runtime.port, runtime.host)
    })
  } catch (err) {
    stopChild(proc?.child)
    stopChild(wireproxyChild, 'SIGTERM', true)
    stopChild(sshChild, 'SIGTERM', true)
    if (lock.lockFile) releaseBridgeLock(lock.lockFile)
    throw err
  }
  server.on('error', (err) => {
    console.error(`[egress-bridge] server error: ${err.message}`)
  })

  const { port } = server.address()
  const displayHost = runtime.host === '0.0.0.0' ? '127.0.0.1' : formatUrlHost(runtime.host)
  const url = `http://${displayHost}:${port}`
  if (lock.lockFile) {
    await writeBridgeLock(lock.lockFile, { pid: process.pid, url, enginePid: proc?.child?.pid ?? null, startedAt: Date.now() }).catch(() => {})
  }
  console.log(`${BRIDGE_MARKER} listening on ${url}`)

  let stopping = false
  const shutdown = (exitCode = 0) => {
    if (stopping) return
    stopping = true
    server.close()
    stopChild(proc?.child)
    stopChild(wireproxyChild, 'SIGTERM', true)
    stopChild(sshChild, 'SIGTERM', true)
    usageWriteNow()
    if (lock.lockFile) releaseBridgeLock(lock.lockFile)
    setTimeout(() => process.exit(exitCode), 300).unref()
  }
  process.on('SIGTERM', () => shutdown(0))
  process.on('SIGINT', () => shutdown(0))
  process.on('exit', () => { if (lock.lockFile) releaseBridgeLock(lock.lockFile) })
  proc?.child?.once('exit', (code, signal) => {
    const exitCode = typeof code === 'number' ? code : (signal ? 1 : 0)
    shutdown(exitCode)
  })
}

const invokedDirectly = (() => {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (invokedDirectly) {
  main().catch((err) => {
    console.error(`[egress-bridge] ${err.stack ?? err}`)
    process.exit(1)
  })
}
