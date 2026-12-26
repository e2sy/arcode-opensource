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
import dns from 'node:dns'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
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

const WORKER_TEMPLATE = `// Arcode Cloudflare Worker Egress Proxy
// Deploy via Cloudflare Dashboard -> Workers & Pages -> Create Worker
// Optional: set secret PROXY_TOKEN in Worker Variables to require x-proxy-token.
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } })
    }
    const url = new URL(request.url)
    if (url.pathname === "/cdn-cgi/trace") {
      return fetch("https://www.cloudflare.com/cdn-cgi/trace")
    }
    if (env.PROXY_TOKEN && request.headers.get("x-proxy-token") !== env.PROXY_TOKEN && request.headers.get("authorization") !== "Bearer " + env.PROXY_TOKEN) {
      return new Response("Unauthorized", { status: 401 })
    }
    const target = request.headers.get("x-target-url")
    if (!target) return new Response("Missing x-target-url header", { status: 400 })
    const headers = new Headers(request.headers)
    headers.delete("x-target-url")
    headers.delete("x-proxy-token")
    headers.delete("host")
    return fetch(target, { method: request.method, headers, body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body })
  },
}`

const METERED_HOSTS = ['opencode.ai']
const FREEBUFF_STEADY_HOSTS = ['codebuff.com', 'freebuff.com']
const ALL_AI_HOSTS = [
  ...METERED_HOSTS,
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'api.deepseek.com',
  'openrouter.ai',
  'api.groq.com',
  'api.x.ai',
  'api.mistral.ai',
]

function defaultConfig() {
  return {
    enabled: true,
    mode: 'auto',
    activeMethod: 'auto',
    autoRotateOnLimit: true,
    autoResumeOnRotate: true,
    rotateIdentity: true,
    proactiveRotateEvery: 0,
    chainProxiesViaWarp: false,
    warpProxyUrl: 'socks5h://127.0.0.1:40000',
    warpRotateMode: 'registration',
    failoverOrder: [
      'cloudflare-warp',
      'wireguard',
      'tor',
      'proxy-pool',
      'cloudflare-worker',
      'ssh-tunnel',
    ],
    targetScope: 'metered',
    targetHostScope: 'metered',
    customHosts: [],
    maxRotations: 90,
    maxRotationsPerHour: 90,
    rotationIntervalSec: 3,
    cooldownMs: 3000,
    torSocksPort: 9050,
    torControlPort: 9051,
    cloudflareWorkers: [],
    activeWorkerIndex: 0,
    wireguardProfiles: [],
    activeWireguardIndex: 0,
    sshTunnels: [],
    activeSshIndex: 0,
    proxies: [],
    activeProxyIndex: 0,
    autoHarvest: false,
    autoHarvestFreeProxies: false,
    harvestSources: [],
    usage: defaultUsageConfig(),
  }
}

function syncConfigAliases(config, patch = null) {
  if (patch && typeof patch === 'object') {
    if (patch.targetScope !== undefined && patch.targetHostScope === undefined) config.targetHostScope = patch.targetScope
    else if (patch.targetHostScope !== undefined && patch.targetScope === undefined) config.targetScope = patch.targetHostScope
    if (patch.maxRotationsPerHour !== undefined && patch.maxRotations === undefined) config.maxRotations = patch.maxRotationsPerHour
    else if (patch.maxRotations !== undefined && patch.maxRotationsPerHour === undefined) config.maxRotationsPerHour = patch.maxRotations
    if (patch.cooldownMs !== undefined && patch.rotationIntervalSec === undefined) config.rotationIntervalSec = Math.round(Number(patch.cooldownMs) / 1000)
    else if (patch.rotationIntervalSec !== undefined && patch.cooldownMs === undefined) config.cooldownMs = Math.max(0, Number(patch.rotationIntervalSec) || 0) * 1000
    if (patch.autoHarvestFreeProxies !== undefined && patch.autoHarvest === undefined) config.autoHarvest = Boolean(patch.autoHarvestFreeProxies)
    else if (patch.autoHarvest !== undefined && patch.autoHarvestFreeProxies === undefined) config.autoHarvestFreeProxies = Boolean(patch.autoHarvest)
  }
  config.targetScope = config.targetScope ?? config.targetHostScope ?? 'metered'
  config.targetHostScope = config.targetScope
  const maxRot = Number(config.maxRotationsPerHour ?? config.maxRotations ?? 90)
  config.maxRotationsPerHour = Number.isFinite(maxRot) && maxRot > 0 ? Math.floor(maxRot) : 90
  config.maxRotations = config.maxRotationsPerHour
  const cdMs = Number(config.cooldownMs ?? (Number(config.rotationIntervalSec ?? 3) * 1000))
  config.cooldownMs = Number.isFinite(cdMs) && cdMs >= 0 ? Math.floor(cdMs) : 3000
  config.rotationIntervalSec = Math.round(config.cooldownMs / 1000)
  config.autoHarvestFreeProxies = Boolean(config.autoHarvestFreeProxies ?? config.autoHarvest)
  config.autoHarvest = config.autoHarvestFreeProxies
  if (!config.warpProxyUrl) config.warpProxyUrl = 'socks5h://127.0.0.1:40000'
  config.torSocksPort = Number(config.torSocksPort) > 0 && Number(config.torSocksPort) < 65536 ? Number(config.torSocksPort) : 9050
  config.torControlPort = Number(config.torControlPort) > 0 && Number(config.torControlPort) < 65536 ? Number(config.torControlPort) : 9051
  if (!Array.isArray(config.failoverOrder) || !config.failoverOrder.length) {
    config.failoverOrder = defaultConfig().failoverOrder
  }
  return config
}

// Normalize IPv6 to its /64 prefix (which is the rate-limit bucket Cloudflare
// WARP rotates per registration), and keep IPv4 exact.
function ipBucketKey(ip) {
  if (!ip) return ''
  let s = String(ip).trim().toLowerCase()
  if (!s) return ''
  if (!s.includes(':')) return s
  s = s.split('%')[0]
  if (s.includes('.')) {
    const idx = s.lastIndexOf(':')
    const v4 = s.slice(idx + 1).split('.')
    if (v4.length === 4) {
      const hi = ((Number(v4[0]) << 8) | Number(v4[1])).toString(16)
      const lo = ((Number(v4[2]) << 8) | Number(v4[3])).toString(16)
      s = s.slice(0, idx + 1) + hi + ':' + lo
    }
  }
  const halves = s.split('::')
  let groups
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(':') : []
    const right = halves[1] ? halves[1].split(':') : []
    const missing = Math.max(0, 8 - left.length - right.length)
    groups = [...left, ...Array(missing).fill('0'), ...right]
  } else {
    groups = s.split(':')
  }
  groups = groups.map((g) => g.replace(/^0+/, '') || '0')
  return groups.slice(0, 4).join(':')
}

function burntBucketSet(state) {
  const now = Date.now()
  const out = new Set()
  for (const entry of state?.burntIps ?? []) {
    if (typeof entry === 'string') {
      const k = ipBucketKey(entry)
      if (k) out.add(k)
    } else if (entry && typeof entry === 'object' && entry.ip) {
      if (entry.until && Number(entry.until) < now) continue
      const k = ipBucketKey(entry.ip)
      if (k) out.add(k)
    }
  }
  return out
}

function markBurntIp(state, ip, ttlMs = 3 * 3600000) {
  const key = ipBucketKey(ip)
  if (!key) return
  const now = Date.now()
  const until = now + ttlMs
  const list = Array.isArray(state.burntIps) ? state.burntIps : []
  const filtered = list.filter((entry) => {
    const raw = typeof entry === 'string' ? entry : entry?.ip
    const entryUntil = typeof entry === 'object' && entry?.until ? Number(entry.until) : 0
    if (entryUntil && entryUntil < now) return false
    return ipBucketKey(raw) !== key
  })
  filtered.push({ ip: String(ip).trim(), at: now, until })
  state.burntIps = filtered.slice(-MAX_BURNT)
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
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

function usageLedgerPath(serviceFile) {
  return path.join(path.dirname(serviceFile ?? path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json')), USAGE_LEDGER_ENTRY)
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
    warpLastGoodProtocol: null,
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
  return path.join(path.dirname(serviceFile ?? path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json')), 'arcode-egress.json')
}

function firstExisting(candidates) {
  return candidates.find((p) => p && fs.existsSync(p)) ?? null
}

function pathLookup(names) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const name of names) {
    if (path.isAbsolute(name)) {
      if (fs.existsSync(name)) return name
      continue
    }
    for (const dir of dirs) {
      const candidate = path.join(dir, name)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return null
}

function run(command, args, opts = {}) {
  return new Promise((resolve) => {
    const timeout = opts.timeout ?? REQUEST_TIMEOUT_MS
    // Windows .cmd/.bat wrappers (custom warp-cli/tor launchers) need cmd.exe;
    // Node rejects them with EINVAL when spawned directly.
    const isBatch = IS_WIN && /\.(cmd|bat)$/i.test(command)
    let child
    try {
      child = spawn(isBatch ? `"${command}"` : command, args, {
        windowsHide: true,
        shell: isBatch,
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
let activeTorStreamAuth = null
let torStreamSeq = 0

function nextTorStreamAuth() {
  torStreamSeq += 1
  const token = crypto.randomBytes(4).toString('hex')
  return `arcode${torStreamSeq}:${token}`
}

function torPaths(root, config = null) {
  const home = IS_WIN
    ? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'arcode-rotate', 'tor')
    : path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), '.local', 'state'), 'arcode-rotate', 'tor')
  const bundled = firstExisting([
    path.join(root, 'app', 'deps', 'tor', `tor${EXE}`),
    path.join(root, 'deps', 'tor', `tor${EXE}`),
    path.join(root, '..', 'deps', 'tor', `tor${EXE}`),
  ])
  const defaultSocks = Number(config?.torSocksPort) > 0 && Number(config?.torSocksPort) < 65536 ? Number(config.torSocksPort) : 9050
  const defaultCtrl = Number(config?.torControlPort) > 0 && Number(config?.torControlPort) < 65536 ? Number(config.torControlPort) : 9051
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
    socksPort: activeTorSocksPort ?? defaultSocks,
    controlPort: activeTorControlPort ?? defaultCtrl,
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

async function trace(socksPort = null, curl = null, opts = {}) {
  const started = Date.now()
  const timeoutMs = opts.timeoutMs ?? TRACE_TIMEOUT_MS
  const url = traceUrl()
  const runOnce = async (forceIpv6) => {
    const args = ['-sS', '--max-time', String(Math.max(2, Math.ceil(timeoutMs / 1000)))]
    if (forceIpv6) args.push('-6')
    if (socksPort) {
      args.push('--socks5-hostname', `127.0.0.1:${socksPort}`)
      if (opts.proxyAuth) args.push('--proxy-user', opts.proxyAuth)
    }
    args.push(url)
    const result = await run(curl ?? 'curl', args, { timeout: timeoutMs + 2000 })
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
  // Never pass `-6` to curl when dialing a loopback IPv4 SOCKS5 proxy
  // (127.0.0.1:<port>) — curl rejects IPv4 proxy connections under `-6`.
  // WARP SOCKS5 resolves remote targets over IPv6 automatically via ATYP=0x03.
  const canTryV6 = !socksPort && Boolean(opts.preferIpv6) && !process.env.ARCODE_TRACE_URL && !/^https?:\/\/\d+\.\d+\.\d+\.\d+/i.test(url)
  if (canTryV6) {
    const v6 = await runOnce(true)
    if (v6.ok) return v6
  }
  return runOnce(false)
}

function capabilities(root, config = null) {
  const exe = warpCliPath()
  const tor = torPaths(root, config)
  const curl = curlBinary(root)
  return {
    warpInstalled: !!exe,
    warpConnected: false,
    warpStatusText: exe ? 'Installed' : 'Not installed',
    warpProxyOpen: false,
    warpMode: 'unknown',
    warpProtocol: 'unknown',
    torBundled: fs.existsSync(tor.exe),
    torPortOpen: false,
    activeTorPort: tor.socksPort,
    wireguardBundled: fs.existsSync(wireproxyPath(root)),
    sshInstalled: !!pathLookup([`ssh${EXE}`, 'ssh']),
    curlBundled: fs.existsSync(curl),
    workerTemplate: WORKER_TEMPLATE,
    platform: process.platform,
  }
}

async function refreshCapabilities(caps, root, config = null) {
  const exe = warpCliPath()
  caps.warpInstalled = !!exe
  if (exe) {
    const status = await warpRun(exe, ['status'], { timeout: 5000 })
    const text = (status.stdout || status.stderr).trim()
    caps.warpStatusText = text.split(/\r?\n/)[0] || 'Unknown'
    caps.warpConnected = warpStatusConnected(text)
    caps.warpProxyOpen = await portOpen(warpProxyPort(config))
    const info = await warpSettingsInfo(exe)
    caps.warpMode = info.mode
    caps.warpProtocol = info.protocol
  } else {
    caps.warpConnected = false
    caps.warpProxyOpen = false
    caps.warpStatusText = 'Not installed'
    caps.warpMode = 'missing'
    caps.warpProtocol = 'missing'
  }
  const tor = torPaths(root, config)
  caps.torBundled = fs.existsSync(tor.exe)
  caps.torPortOpen = await portOpen(tor.socksPort)
  caps.activeTorPort = tor.socksPort
  caps.wireguardBundled = fs.existsSync(wireproxyPath(root))
  caps.sshInstalled = !!pathLookup([`ssh${EXE}`, 'ssh'])
  caps.curlBundled = fs.existsSync(curlBinary(root))
  caps.workerTemplate = WORKER_TEMPLATE
  return caps
}

function warpRun(exe, args, opts = {}) {
  const shouldAcceptTos = !process.env.ARCODE_WARP_CLI && args[0] !== '--version' && !args.includes('--accept-tos')
  const finalArgs = shouldAcceptTos ? ['--accept-tos', ...args] : args
  return run(exe, finalArgs, { timeout: opts.timeout ?? 20000 })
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

// The proxy port is configurable via env or config.warpProxyUrl.
function warpProxyPort(config = null) {
  const fromEnv = Number(process.env.ARCODE_WARP_PROXY_PORT)
  if (Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv < 65536) return fromEnv
  const rawUrl = config?.warpProxyUrl
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    try {
      const parsed = new URL(rawUrl.trim())
      const p = Number(parsed.port)
      if (Number.isInteger(p) && p > 0 && p < 65536) return p
    } catch {}
  }
  return WARP_PROXY_PORT_DEFAULT
}

let cachedWarpV6 = ''
let cachedWarpV6At = 0
function warpInterfaceV6(force = false) {
  const now = Date.now()
  if (!force && cachedWarpV6 && now - cachedWarpV6At < 1500) return cachedWarpV6
  let best = ''
  try {
    const ifs = os.networkInterfaces()
    for (const [name, list] of Object.entries(ifs)) {
      const low = name.toLowerCase()
      const isWarpIf = low.includes('cloudflare') || low.includes('warp')
      for (const a of list ?? []) {
        if (a.internal) continue
        const fam = String(a.family)
        if (fam !== 'IPv6' && fam !== '6') continue
        const addr = String(a.address ?? '').split('%')[0]
        if (!addr || addr.toLowerCase().startsWith('fe80:')) continue
        if (addr.toLowerCase().startsWith('2606:4700:110:') || isWarpIf) {
          best = addr
          break
        }
      }
      if (best) break
    }
  } catch {}
  cachedWarpV6 = best
  cachedWarpV6At = now
  return best
}

async function warpSettingsInfo(exe) {
  const settings = await warpRun(exe, ['settings'], { timeout: 5000 })
  const text = settings.stdout || settings.stderr || ''
  const protocol = (
    /WARP tunnel protocol:\s*(\w+)/i.exec(text)?.[1] ??
    /protocol:\s*(masque|wireguard)/i.exec(text)?.[1] ??
    'WireGuard'
  )
  const mode = /Mode:\s*([A-Za-z0-9_+-]+)/i.exec(text)?.[1] ?? 'unknown'
  return {
    protocol: /masque/i.test(protocol) ? 'MASQUE' : 'WireGuard',
    mode,
    isProxyMode: /proxy/i.test(mode),
    raw: text,
  }
}

async function waitWarpConnected(exe, seconds) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    const status = await warpRun(exe, ['status'], { timeout: 5000 })
    if (warpStatusConnected(status.stdout || status.stderr)) {
      await sleep(700)
      return true
    }
    await sleep(700)
  }
  return false
}

// A proxy-mode tunnel is only useful when the loopback proxy answers, so
// verify traffic instead of trusting the client's own status line.
async function warpProxyTrace(root, timeoutMs = 15000, config = null) {
  const curl = curlBinary(root)
  const port = warpProxyPort(config)
  const deadline = Date.now() + timeoutMs
  let last = { ok: false, error: `WARP proxy 127.0.0.1:${port} is not listening` }
  while (Date.now() < deadline) {
    if (await portOpen(port)) {
      last = await trace(port, curl, { preferIpv6: true, timeoutMs: Math.min(8000, timeoutMs) })
      if (last.ok && last.warp === 'on') return last
      if (last.ok && last.warp !== 'on') last = { ok: false, error: `trace through 127.0.0.1:${port} returned warp=${last.warp || 'off'}` }
    } else {
      last = { ok: false, error: `WARP proxy 127.0.0.1:${port} is not listening` }
    }
    await sleep(500)
  }
  return last
}

async function warpDirectTrace(root, timeoutMs = 15000) {
  const curl = curlBinary(root)
  const deadline = Date.now() + timeoutMs
  let last = { ok: false, error: 'WARP full-tunnel trace failed' }
  while (Date.now() < deadline) {
    last = await trace(null, curl, { preferIpv6: true, timeoutMs: Math.min(8000, timeoutMs) })
    if (last.ok && last.warp === 'on') return last
    if (last.ok && last.warp !== 'on') last = { ok: false, error: `direct trace returned warp=${last.warp || 'off'}` }
    await sleep(600)
  }
  return last
}

// Configure WARP into proxy mode cleanly. Cloudflare One Client (2026.x)
// ignores or delays mode/port changes while connected, so disconnect first
// unless the caller already disconnected (e.g. right after registration new).
async function applyWarpProxyMode(exe, root, config, protocol = 'WireGuard', opts = {}) {
  const proxyPort = warpProxyPort(config)
  if (!opts.skipDisconnect) {
    await warpRun(exe, ['disconnect'], { timeout: 10000 })
    await sleep(350)
  }
  await warpRun(exe, ['mode', 'proxy'], { timeout: 10000 })
  await warpRun(exe, ['proxy', 'port', String(proxyPort)], { timeout: 10000 })
  await warpRun(exe, ['tunnel', 'endpoint', 'reset'], { timeout: 10000 })
  const protoArg = /masque/i.test(protocol) ? 'MASQUE' : 'WireGuard'
  const setProto = await warpRun(exe, ['tunnel', 'protocol', 'set', protoArg], { timeout: 10000 })
  if (!setProto.ok && protoArg === 'WireGuard') {
    await warpRun(exe, ['tunnel', 'protocol', 'set', 'wireguard'], { timeout: 10000 })
  }
  await warpRun(exe, ['connect'], { timeout: 30000 })
  if (!(await waitWarpConnected(exe, 15))) {
    return { ok: false, protocol: protoArg, proxyPort, error: `${protoArg}: warp-cli never reported Connected` }
  }
  const verified = await warpProxyTrace(root, 12000, config)
  if (verified.ok) return { ok: true, protocol: protoArg, proxyPort, trace: verified }
  return { ok: false, protocol: protoArg, proxyPort, error: `${protoArg}: connected but proxy trace failed (${verified.error})` }
}

function warpProtocolOrder(state, currentProto = 'WireGuard') {
  const preferred = state?.warpLastGoodProtocol || currentProto || 'WireGuard'
  const first = /masque/i.test(preferred) ? 'MASQUE' : 'WireGuard'
  return [first, first === 'MASQUE' ? 'WireGuard' : 'MASQUE']
}

async function applyWarpFullTunnel(exe, root, protocol = 'WireGuard') {
  await warpRun(exe, ['disconnect'], { timeout: 10000 })
  await sleep(450)
  await warpRun(exe, ['mode', 'warp'], { timeout: 10000 })
  const protoArg = /masque/i.test(protocol) ? 'MASQUE' : 'WireGuard'
  const setProto = await warpRun(exe, ['tunnel', 'protocol', 'set', protoArg], { timeout: 10000 })
  if (!setProto.ok && protoArg === 'WireGuard') {
    await warpRun(exe, ['tunnel', 'protocol', 'set', 'wireguard'], { timeout: 10000 })
  }
  await warpRun(exe, ['connect'], { timeout: 30000 })
  if (!(await waitWarpConnected(exe, 25))) {
    return { ok: false, protocol: protoArg, error: `${protoArg}: warp-cli never reported Connected` }
  }
  const verified = await warpDirectTrace(root, 20000)
  if (verified.ok) return { ok: true, protocol: protoArg, trace: verified }
  return { ok: false, protocol: protoArg, error: `${protoArg}: connected but full-tunnel trace failed (${verified.error})` }
}

// The 26% hang is MASQUE / Happy Eyeballs failing to establish QUIC through a
// TLS-inspecting firewall or UDP-blocked network. WireGuard over UDP 2408 is
// tried first; proxy mode on 127.0.0.1:40000 scopes egress to Arcode without
// disrupting system traffic and verifies actual traffic via trace.
async function fixWarp(root, caps, config, state = null) {
  const exe = warpCliPath()
  if (!exe) throw new Error(`warp-cli not found on this ${process.platform} host. Install Cloudflare WARP first.`)
  const proxyPort = warpProxyPort(config)

  // Ground truth first: a proxy tunnel that already passes traffic needs no fix.
  const existing = await warpProxyTrace(root, 6000, config)
  if (existing.ok) return { ok: true, protocol: 'current', proxyPort, trace: existing, reused: true }

  const info = await warpSettingsInfo(exe)
  const attempts = warpProtocolOrder(state, info.protocol)
  const failures = []

  for (const protocol of attempts) {
    const res = await applyWarpProxyMode(exe, root, config, protocol)
    if (res.ok) {
      if (state) state.warpLastGoodProtocol = res.protocol
      return res
    }
    failures.push(res.error)
  }

  // Last-resort recovery for corrupted/wedged registration: renew registration
  // and re-apply proxy mode + last-good protocol.
  await warpRun(exe, ['disconnect'], { timeout: 10000 })
  await warpRun(exe, ['registration', 'delete'], { timeout: 20000 })
  await sleep(800)
  const created = await warpRun(exe, ['registration', 'new'], { timeout: 45000 })
  if (created.ok) {
    for (const protocol of attempts) {
      const res = await applyWarpProxyMode(exe, root, config, protocol)
      if (res.ok) {
        if (state) state.warpLastGoodProtocol = res.protocol
        return { ...res, renewed: true }
      }
      failures.push(`fresh-reg ${protocol}: ${res.error}`)
    }
  } else {
    failures.push(`fresh-reg failed: ${(created.stderr || created.stdout).trim().slice(0, 120)}`)
  }

  // Leave WARP connected on its previous mode/protocol rather than down.
  await warpRun(exe, ['tunnel', 'protocol', 'set', info.protocol], { timeout: 10000 })
  await warpRun(exe, ['connect'], { timeout: 20000 })
  throw new Error(`WARP proxy could not pass traffic (${failures.join('; ')}).`)
}

async function rotateWarp(root, caps, config, state = null) {
  const exe = warpCliPath()
  if (!exe) throw new Error(`warp-cli not found on this ${process.platform} host. Install Cloudflare WARP first.`)
  const proxyPort = warpProxyPort(config)

  let before = await warpProxyTrace(root, 6000, config)
  if (!before.ok) before = (await fixWarp(root, caps, config, state)).trace

  const beforeKey = ipBucketKey(before?.ip)
  const avoid = burntBucketSet(state)
  if (beforeKey) avoid.add(beforeKey)

  const isFresh = (after) => {
    if (!after?.ok || after.warp !== 'on' || !after.ip) return false
    const key = ipBucketKey(after.ip)
    if (!key) return false
    return !avoid.has(key)
  }

  const attempts = []

  // Fast path when strategy is 'tunnel': try rotate-keys first (avoids
  // Cloudflare registration rate-limiting); escalate to registration renewal
  // if the /64 bucket does not change.
  if (config?.warpRotateMode === 'tunnel') {
    const rot = await warpRun(exe, ['tunnel', 'rotate-keys'], { timeout: 15000 })
    if (rot.ok) {
      await warpRun(exe, ['connect'], { timeout: 20000 })
      if (await waitWarpConnected(exe, 15)) {
        const after = await warpProxyTrace(root, 12000, config)
        if (isFresh(after)) {
          return { ok: true, protocol: 'rotate-keys', proxyPort, trace: after, renewed: false }
        }
        attempts.push(after.ok ? `rotate-keys kept same/burnt /64 (${after.ip})` : `rotate-keys trace failed: ${after.error}`)
      }
    }
  }

  // Primary hop: delete registration, create a fresh registration, and ALWAYS
  // re-apply mode proxy + proxy port + last-good protocol (Cloudflare WARP
  // resets consumer overrides back to full-tunnel on registration delete).
  // Try up to 4 registrations when the local colo has a small /64 pool so
  // collisions with burnt /64s are bypassed cleanly.
  const info = await warpSettingsInfo(exe)
  const protocols = warpProtocolOrder(state, info.protocol)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const proto = protocols[0]
    await warpRun(exe, ['disconnect'], { timeout: 10000 })
    await sleep(300)
    await warpRun(exe, ['registration', 'delete'], { timeout: 30000 })
    await sleep(650)
    const created = await warpRun(exe, ['registration', 'new'], { timeout: 60000 })
    if (!created.ok) {
      attempts.push(`registration new failed: ${(created.stderr || created.stdout).trim().slice(0, 120)}`)
      await sleep(1000)
      continue
    }
    const applied = await applyWarpProxyMode(exe, root, config, proto, { skipDisconnect: true })
    if (!applied.ok) {
      // Retry once with the alternate transport protocol on the new identity.
      const altProto = protocols[1]
      const retry = await applyWarpProxyMode(exe, root, config, altProto)
      if (!retry.ok) {
        attempts.push(`${applied.error}; ${retry.error}`)
        continue
      }
      if (state) state.warpLastGoodProtocol = retry.protocol
      if (isFresh(retry.trace)) {
        return { ok: true, protocol: altProto, proxyPort, trace: retry.trace, renewed: true }
      }
      attempts.push(`same/burnt /64 ${retry.trace.ip}`)
      continue
    }
    if (state) state.warpLastGoodProtocol = applied.protocol
    if (isFresh(applied.trace)) {
      return { ok: true, protocol: proto, proxyPort, trace: applied.trace, renewed: true }
    }
    attempts.push(`same/burnt /64 ${applied.trace.ip}`)
  }

  // Ensure WARP stays up in working proxy mode before reporting failure so
  // callers never get stranded on a dead loopback port.
  const finalCheck = await warpProxyTrace(root, 6000, config)
  if (!finalCheck.ok) {
    await applyWarpProxyMode(exe, root, config, protocols[0]).catch(() => {})
  }
  const coloTag = before?.colo ? ` (${before.colo} colo /64 pool saturated)` : ''
  throw new Error(`WARP did not produce a fresh exit IP${coloTag}: ${attempts.join('; ')}`)
}

function readTail(file, max = 400) {
  try {
    return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-3).join(' | ').slice(-max)
  } catch {
    return ''
  }
}

async function freePort(from) {
  for (let port = from; port < from + 200; port += 1) {
    if (!(await portOpen(port))) return port
  }
  throw new Error(`no free loopback port near ${from}`)
}

async function ensureTor(root, config = null) {
  const tor = torPaths(root, config)
  if (!fs.existsSync(tor.exe)) throw new Error(`tor not found (looked for ${tor.exe}). Install Tor or restore app/deps/tor.`)
  if (await portOpen(tor.socksPort) && await portOpen(tor.controlPort)) {
    activeTorSocksPort = tor.socksPort
    activeTorControlPort = tor.controlPort
    return { started: false, ...tor }
  }
  // Another Tor can own the SOCKS port without exposing our control port;
  // move to a free pair instead of failing to bind.
  if (await portOpen(tor.socksPort) || await portOpen(tor.controlPort)) {
    tor.socksPort = await freePort(tor.socksPort + 2)
    tor.controlPort = await freePort(tor.socksPort + 1)
  }

  await fsp.mkdir(tor.data, { recursive: true })
  await fsp.mkdir(tor.home, { recursive: true })
  // A crashed Tor leaves data/lock behind and the next start exits with code 1
  // before it bootstraps.
  await fsp.rm(path.join(tor.data, 'lock'), { force: true })
  await fsp.rm(tor.log, { force: true }).catch(() => {})

  // Tor treats backslashes inside quotes as C-style escapes and parses
  // `Log notice file <path>` unquoted to end-of-line. Keep native Windows
  // paths unquoted unless whitespace requires quoting (with escaped `\\`).
  const torVal = (p) => (/\s/.test(String(p)) ? `"${String(p).replace(/\\/g, '\\\\')}"` : String(p))
  const lines = [
    `SocksPort 127.0.0.1:${tor.socksPort}`,
    `ControlPort 127.0.0.1:${tor.controlPort}`,
    'CookieAuthentication 1',
    `DataDirectory ${torVal(tor.data)}`,
    `Log notice file ${tor.log}`,
    'ClientOnly 1',
    'AvoidDiskWrites 1',
  ]
  // deps/tor/geoip is a file in the bundled distribution (not a directory);
  // handle both file and directory layouts cleanly.
  if (fs.existsSync(tor.geoip)) {
    let isDir = false
    try { isDir = fs.statSync(tor.geoip).isDirectory() } catch {}
    const geoip4 = isDir ? path.join(tor.geoip, 'geoip') : tor.geoip
    const geoip6 = isDir ? path.join(tor.geoip, 'geoip6') : path.join(path.dirname(tor.geoip), 'geoip6')
    if (fs.existsSync(geoip4)) lines.push(`GeoIPFile ${torVal(geoip4)}`)
    if (fs.existsSync(geoip6)) lines.push(`GeoIPv6File ${torVal(geoip6)}`)
  }
  await fsp.writeFile(tor.rc, lines.join('\n') + '\n', 'utf8')

  const child = spawn(tor.exe, ['-f', tor.rc], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.unref()
  const out = fs.createWriteStream(tor.outLog)
  const err = fs.createWriteStream(tor.errLog)
  child.stdout?.pipe(out)
  child.stderr?.pipe(err)
  child.once('close', () => { out.end(); err.end() })

  const deadline = Date.now() + 60000
  let portsReady = false
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const tail = readTail(tor.errLog) || readTail(tor.outLog) || readTail(tor.log)
      throw new Error(`tor exited during bootstrap (code ${child.exitCode})${tail ? `: ${tail}` : ''}`)
    }
    if (!portsReady && await portOpen(tor.socksPort) && await portOpen(tor.controlPort)) {
      portsReady = true
    }
    if (portsReady) {
      try {
        const logText = fs.readFileSync(tor.log, 'utf8')
        if (logText.includes('Bootstrapped 100%')) {
          activeTorSocksPort = tor.socksPort
          activeTorControlPort = tor.controlPort
          return { started: true, ...tor }
        }
      } catch {}
    }
    await sleep(400)
  }
  if (portsReady) {
    activeTorSocksPort = tor.socksPort
    activeTorControlPort = tor.controlPort
    return { started: true, ...tor }
  }
  throw new Error('Tor did not bootstrap within 60s. See ' + tor.log)
}

function findTorCookieHex(tor) {
  const candidates = [
    tor.cookie,
    path.join(os.homedir(), '.local', 'share', 'opencode', 'tor', 'tordata', 'control_auth_cookie'),
  ]
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file)
        if (raw.length > 0) return raw.toString('hex').toUpperCase()
      }
    } catch {}
  }
  return null
}

function sendTorNewNym(tor) {
  const cookieHex = findTorCookieHex(tor)
  const authLine = cookieHex ? `AUTHENTICATE ${cookieHex}` : 'AUTHENTICATE ""'
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: tor.controlPort })
    let buffer = ''
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('Tor control port timed out')) }, 5000)
    socket.once('connect', () => socket.write(`${authLine}\r\nSIGNAL NEWNYM\r\nQUIT\r\n`))
    socket.on('data', (chunk) => { buffer += chunk.toString('utf8') })
    socket.once('close', () => {
      clearTimeout(timer)
      const okLines = (buffer.match(/^250[- ]/gm) ?? []).length
      if (okLines >= 2) resolve(true)
      else reject(new Error('Tor SIGNAL NEWNYM rejected: ' + buffer.trim().slice(0, 180)))
    })
    socket.once('error', (err) => { clearTimeout(timer); reject(err) })
  })
}

async function rotateTor(root, config = null, state = null) {
  const tor = await ensureTor(root, config)
  const curl = curlBinary(root)
  const avoid = burntBucketSet(state)
  if (state?.currentIp) avoid.add(ipBucketKey(state.currentIp))

  // Signal NEWNYM (using real cookie authentication) to flush stale circuits,
  // and pair with fresh IsolateSOCKSAuth credentials so Tor builds a clean
  // isolated circuit immediately even within NEWNYM's 10s rate-limit window.
  let newNymNote = ''
  if (!tor.started) {
    try {
      await sendTorNewNym(tor)
      await sleep(900)
    } catch (err) {
      newNymNote = ` (${err.message})`
    }
  }

  let lastResult = null
  let fallbackValid = null
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const auth = nextTorStreamAuth()
    const checked = await trace(tor.socksPort, curl, { proxyAuth: auth, timeoutMs: 10000 })
    lastResult = checked
    if (!checked.ok) continue
    fallbackValid = { trace: checked, auth }
    if (!avoid.has(ipBucketKey(checked.ip))) {
      activeTorStreamAuth = auth
      return {
        ok: true,
        trace: checked,
        socksPort: tor.socksPort,
        note: `Tor stream-isolated exit${tor.started ? ' (started)' : ''}${newNymNote}`,
      }
    }
  }
  if (fallbackValid) {
    activeTorStreamAuth = fallbackValid.auth
    throw new Error(`Tor exit IP unchanged/burnt (${fallbackValid.trace.ip})`)
  }
  throw new Error('Tor circuit did not pass traffic: ' + (lastResult?.error ?? 'no response'))
}

function parseWireguardConf(text) {
  const iface = []
  const peers = []
  let currentSection = ''
  let currentPeer = null
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const header = /^\[([^\]]+)\]$/.exec(trimmed)
    if (header) {
      currentSection = header[1].trim().toLowerCase()
      if (currentSection === 'peer') {
        currentPeer = []
        peers.push(currentPeer)
      } else {
        currentPeer = null
      }
      continue
    }
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim()
    if (currentSection === 'interface') iface.push([key, value])
    else if (currentSection === 'peer' && currentPeer) currentPeer.push([key, value])
  }
  return { Interface: iface, Peers: peers }
}

function wireproxyConfig(profileText, listenPort) {
  const parsed = parseWireguardConf(profileText)
  if (!parsed.Interface.length || !parsed.Peers.length) {
    throw new Error('Invalid WireGuard .conf: missing [Interface] or [Peer]')
  }
  const find = (arr, key) => arr.find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1]
  const privateKey = find(parsed.Interface, 'PrivateKey')
  const address = find(parsed.Interface, 'Address')
  const dnsVal = find(parsed.Interface, 'DNS')
  const mtuVal = find(parsed.Interface, 'MTU')
  if (!privateKey) throw new Error('Invalid WireGuard .conf: missing PrivateKey')
  const lines = [
    '[Interface]',
    `PrivateKey = ${privateKey}`,
    `Address = ${address ?? '10.0.0.2/32'}`,
    ...(dnsVal ? [`DNS = ${dnsVal}`] : []),
    ...(mtuVal ? [`MTU = ${mtuVal}`] : []),
    '',
  ]
  for (const peer of parsed.Peers) {
    if (!peer.length) continue
    const block = peer.map(([k, v]) => `${k} = ${v}`)
    lines.push('[Peer]', ...block, '')
  }
  lines.push('[Socks5]', `BindAddress = 127.0.0.1:${listenPort}`)
  return lines.join('\n') + '\n'
}

let wireproxyChild = null
let activeWireproxyPort = null

function stopBgChild(child) {
  if (!child || child.killed) return
  try {
    if (IS_WIN && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref()
    } else {
      child.kill('SIGTERM')
    }
  } catch {}
}

async function startWireproxyProfile(profile, index, root, startPort = 9080) {
  const exe = wireproxyPath(root)
  if (!fs.existsSync(exe)) throw new Error(`wireproxy not found (looked for ${exe}). Restore deps/wireproxy or add wireproxy to PATH.`)
  const rawConf = profile?.configText ?? profile?.conf
  if (!rawConf) throw new Error('WireGuard profile has no configText')
  const curl = curlBinary(root)
  const proxyPort = await freePort(startPort + (index % 20))
  const runtimeDir = path.join(os.tmpdir(), 'arcode-egress-wg')
  await fsp.mkdir(runtimeDir, { recursive: true })
  const confFile = path.join(runtimeDir, `wg-${index}-${proxyPort}.conf`)
  await fsp.writeFile(confFile, wireproxyConfig(rawConf, proxyPort), 'utf8')

  stopBgChild(wireproxyChild)
  wireproxyChild = null
  const child = spawn(exe, ['-c', confFile], { detached: true, windowsHide: true, stdio: 'ignore' })
  child.unref()
  wireproxyChild = child
  const deadline = Date.now() + 10000
  let verified = null
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`wireproxy exited early (code ${child.exitCode})`)
    }
    if (await portOpen(proxyPort)) {
      verified = await trace(proxyPort, curl, { preferIpv6: true, timeoutMs: 6000 })
      if (verified.ok) break
    }
    await sleep(300)
  }
  if (!verified?.ok) {
    stopBgChild(child)
    if (wireproxyChild === child) wireproxyChild = null
    profile.lastStatus = 'error'
    profile.lastError = verified?.error ?? 'SOCKS port closed'
    throw new Error('WireGuard tunnel did not pass traffic: ' + profile.lastError)
  }
  profile.socksPort = proxyPort
  profile.lastStatus = 'ok'
  profile.lastIp = verified.ip
  profile.lastCountry = verified.country
  profile.lastLatencyMs = verified.latencyMs
  profile.lastError = null
  activeWireproxyPort = proxyPort
  return { ok: true, trace: verified, socksPort: proxyPort, profile: profile.label ?? profile.name ?? profile.id }
}

async function rotateWireguard(config, root, state = null, startPort = 9080) {
  const all = config.wireguardProfiles ?? []
  const enabled = all
    .map((p, index) => ({ profile: p, index }))
    .filter(({ profile }) => profile && profile.enabled !== false && (profile.configText || profile.conf))
  if (enabled.length === 0) throw new Error('No WireGuard .conf profiles configured')
  const start = Number(config.activeWireguardIndex ?? -1)
  const avoid = burntBucketSet(state)
  let lastError = 'WireGuard rotation failed'
  let fallback = null
  for (let offset = 1; offset <= enabled.length; offset += 1) {
    const pos = ((start < 0 ? -1 : enabled.findIndex((e) => e.index === start)) + offset) % enabled.length
    const chosen = enabled[pos]
    try {
      const res = await startWireproxyProfile(chosen.profile, chosen.index, root, startPort)
      config.activeWireguardIndex = chosen.index
      if (!avoid.has(ipBucketKey(res.trace.ip)) || enabled.length === 1) return res
      fallback = res
    } catch (err) {
      lastError = err.message ?? String(err)
    }
  }
  if (fallback) return fallback
  throw new Error(lastError)
}

async function traceViaProxySocket(proxyUrl, warpProxyUrl = null, timeoutMs = 6000) {
  const started = Date.now()
  const target = new URL(traceUrl())
  const isHttps = target.protocol === 'https:'
  const targetPort = Number(target.port || (isHttps ? 443 : 80))
  try {
    const tunnel = warpProxyUrl
      ? await connectViaChainedProxy(warpProxyUrl, proxyUrl, target.hostname, targetPort, timeoutMs)
      : await connectViaProxy(proxyUrl, target.hostname, targetPort, timeoutMs)
    const body = await new Promise((resolve, reject) => {
      const conn = isHttps
        ? tls.connect({ socket: tunnel, servername: target.hostname })
        : tunnel
      const timer = setTimeout(() => {
        conn.destroy()
        reject(new Error('proxy trace timed out'))
      }, timeoutMs)
      const client = isHttps ? https : http
      const req = client.request({
        hostname: target.hostname,
        port: targetPort,
        path: target.pathname + target.search,
        method: 'GET',
        headers: { host: target.host, 'user-agent': 'arcode-egress/1.0', connection: 'close' },
        agent: false,
        createConnection: () => conn,
      }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          clearTimeout(timer)
          resolve(Buffer.concat(chunks).toString('utf8'))
        })
      })
      req.once('error', (err) => { clearTimeout(timer); reject(err) })
      req.end()
    })
    const map = {}
    for (const line of body.split(/\r?\n/)) {
      const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
      if (m) map[m[1]] = m[2].trim()
    }
    return map.ip
      ? { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '', warp: map.warp ?? '', latencyMs: Date.now() - started }
      : { ok: false, error: 'no ip in trace' }
  } catch (err) {
    return { ok: false, error: err?.message ?? String(err) }
  }
}

async function proxyTrace(proxy, curl, viaWarp, config = null) {
  const url = typeof proxy === 'string' ? proxy : proxy.url
  const started = Date.now()
  let result
  if (viaWarp) {
    const warpUrl = `socks5h://127.0.0.1:${warpProxyPort(config)}`
    result = await traceViaProxySocket(url, warpUrl, 6000)
  } else {
    let parsed
    try { parsed = new URL(url) } catch { return { ok: false, error: 'invalid proxy url' } }
    const host = parsed.hostname
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 1080))
    const args = ['-sS', '--max-time', '5']
    if (parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:') {
      args.push('--socks5-hostname', `${host}:${port}`)
    } else if (parsed.protocol === 'socks4:' || parsed.protocol === 'socks4a:') {
      args.push('--socks4a', `${host}:${port}`)
    } else {
      args.push('--proxy', `${parsed.protocol}//${host}:${port}`)
    }
    if (parsed.username || parsed.password) {
      args.push('--proxy-user', `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`)
    }
    args.push(traceUrl())
    const r = await run(curl, args, { timeout: 7000 })
    if (!r.ok) {
      result = { ok: false, error: (r.stderr || r.stdout || 'proxy trace failed').split(/\r?\n/)[0] }
    } else {
      const map = {}
      for (const line of r.stdout.split(/\r?\n/)) {
        const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
        if (m) map[m[1]] = m[2].trim()
      }
      result = map.ip
        ? { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '', warp: map.warp ?? '', latencyMs: Date.now() - started }
        : { ok: false, error: 'no ip in trace' }
    }
  }
  if (proxy && typeof proxy === 'object') {
    proxy.lastStatus = result.ok ? 'ok' : 'error'
    proxy.lastLatencyMs = result.ok ? result.latencyMs : undefined
    proxy.lastIp = result.ok ? result.ip : proxy.lastIp
    proxy.lastColo = result.ok ? result.colo : proxy.lastColo
    proxy.lastCountry = result.ok ? result.country : proxy.lastCountry
    proxy.lastError = result.ok ? null : result.error
  }
  return result
}

async function rotateProxyPool(config, root, state = null) {
  const curl = curlBinary(root)
  const all = config.proxies ?? []
  const enabled = all
    .map((p, index) => ({ proxy: p, index }))
    .filter(({ proxy }) => proxy && proxy.enabled !== false && proxy.url)
  if (enabled.length === 0) throw new Error('No proxies configured in the pool')
  const start = Number(config.activeProxyIndex ?? 0)
  const warpOpen = Boolean(warpCliPath() && (await portOpen(warpProxyPort(config))))
  const avoid = burntBucketSet(state)
  const maxProbes = Math.min(enabled.length, 15)
  let fallback = null
  for (let offset = 1; offset <= maxProbes; offset += 1) {
    const pos = ((start >= 0 ? enabled.findIndex((e) => e.index === start) : -1) + offset) % enabled.length
    const entry = enabled[pos]
    const viaWarp = Boolean((entry.proxy.viaWarp ?? config.chainProxiesViaWarp) && warpOpen)
    const checked = await proxyTrace(entry.proxy, curl, viaWarp, config)
    if (checked.ok) {
      config.activeProxyIndex = entry.index
      const res = { ok: true, trace: checked, proxy: entry.proxy.url, viaWarp }
      if (!avoid.has(ipBucketKey(checked.ip))) return res
      fallback = res
    }
  }
  if (fallback) return fallback
  throw new Error(`All ${maxProbes} tested proxies failed the IP trace`)
}

async function rotateWorker(config, root) {
  const curl = curlBinary(root)
  const workers = (config.cloudflareWorkers ?? []).filter((w) => w.enabled !== false && w.url)
  if (workers.length === 0) throw new Error('No Cloudflare Worker URLs configured')
  const index = ((config.activeWorkerIndex ?? -1) + 1) % workers.length
  const worker = workers[index]
  const started = Date.now()
  const args = ['-sS', '--max-time', String(TRACE_TIMEOUT_MS / 1000)]
  if (worker.token) {
    args.push('-H', `authorization: Bearer ${worker.token}`)
    args.push('-H', `x-proxy-token: ${worker.token}`)
  }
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
  return { ok: true, trace: { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '', warp: '', latencyMs: Date.now() - started }, worker: worker.url }
}

let sshChild = null
let activeSshPort = null

async function startSshTunnel(tunnel, index, root) {
  const ssh = pathLookup([`ssh${EXE}`, 'ssh'])
  if (!ssh) throw new Error('ssh not found on PATH')
  const port = await freePort(1080 + (index % 20))
  const args = ['-N', '-D', `127.0.0.1:${port}`, '-C', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=yes']
  if (tunnel.identityFile) args.push('-i', tunnel.identityFile)
  if (tunnel.port) args.push('-p', String(tunnel.port))
  args.push(`${tunnel.username ? tunnel.username + '@' : ''}${tunnel.host}`)
  stopBgChild(sshChild)
  sshChild = null
  const child = spawn(ssh, args, { detached: true, windowsHide: true, stdio: 'ignore' })
  child.unref()
  sshChild = child
  const curl = curlBinary(root)
  const deadline = Date.now() + 10000
  let verified = null
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`ssh exited early (code ${child.exitCode})`)
    if (await portOpen(port)) {
      verified = await trace(port, curl, { timeoutMs: 6000 })
      if (verified.ok) break
    }
    await sleep(300)
  }
  if (!verified?.ok) {
    stopBgChild(child)
    if (sshChild === child) sshChild = null
    tunnel.lastStatus = 'error'
    tunnel.lastError = verified?.error ?? 'port closed'
    throw new Error('SSH dynamic tunnel did not pass traffic: ' + tunnel.lastError)
  }
  tunnel.socksPort = port
  tunnel.lastStatus = 'ok'
  tunnel.lastIp = verified.ip
  tunnel.lastCountry = verified.country
  tunnel.lastLatencyMs = verified.latencyMs
  tunnel.lastError = null
  activeSshPort = port
  return { ok: true, trace: verified, socksPort: port, host: tunnel.host }
}

async function rotateSsh(config, root) {
  const all = config.sshTunnels ?? []
  const enabled = all
    .map((t, index) => ({ tunnel: t, index }))
    .filter(({ tunnel }) => tunnel && tunnel.enabled !== false && tunnel.host)
  if (enabled.length === 0) throw new Error('No SSH tunnels configured')
  const start = Number(config.activeSshIndex ?? -1)
  const pos = ((start < 0 ? -1 : enabled.findIndex((e) => e.index === start)) + 1) % enabled.length
  const chosen = enabled[pos]
  const res = await startSshTunnel(chosen.tunnel, chosen.index, root)
  config.activeSshIndex = chosen.index
  return res
}

async function rotateMethod(method, config, state, caps, root) {
  switch (method) {
    case 'cloudflare-warp': return rotateWarp(root, caps, config, state)
    case 'tor': return rotateTor(root, config, state)
    case 'wireguard': return rotateWireguard(config, root, state)
    case 'proxy-pool': return rotateProxyPool(config, root, state)
    case 'cloudflare-worker': return rotateWorker(config, root)
    case 'ssh-tunnel': return rotateSsh(config, root)
    case 'direct': return { ok: true, trace: await trace(null, curlBinary(root)) }
    default: throw new Error('Unknown rotation method: ' + method)
  }
}

function recordRotation(state, config, result, method, fromIp, reason = 'manual trigger', startedAt = Date.now()) {
  const now = Date.now()
  const id = crypto.randomUUID()
  const entry = {
    id,
    method,
    reason,
    at: now,
    latencyMs: Math.max(0, now - startedAt),
    fromIp: fromIp ?? state.currentIp ?? null,
    toIp: result.trace?.ip ?? null,
    colo: result.trace?.colo ?? '',
    country: result.trace?.country ?? '',
    detail: result.note ?? (result.viaWarp ? `WARP → ${method}` : undefined) ?? 'Rotated via ' + method,
    ok: true,
  }
  state.history = [entry, ...(state.history ?? [])].slice(0, MAX_HISTORY)
  // The renderer's 4.5s /_arcodeapp/egress poll plays the "Usage Limit Reset"
  // toast (and opens the WARP prompt) when state.lastRotation.id changes.
  state.lastRotation = entry
  state.rotationsLastHour = [...(state.rotationsLastHour ?? []).filter((t) => now - t < 3600000), now]
  if (fromIp) markBurntIp(state, fromIp)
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

function ensureBridgeRoutes(req) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const pathname = url.pathname
  if (/^\/_(arcodeapp|olliecode)\/(?:egress|usage)(?:\/|$)/.test(pathname)) {
    return pathname.replace(/^\/_(?:arcodeapp|olliecode)(?=\/(?:egress|usage))/, '')
  }
  if (/^\/egress(?:\/|$)/.test(pathname)) {
    return pathname
  }
  return null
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

function activeProxyEntry(config) {
  const enabled = (config?.proxies ?? []).filter((p) => p && p.enabled !== false && p.url)
  if (!enabled.length) return null
  const idx = Number(config.activeProxyIndex ?? 0)
  const byIdx = (config.proxies ?? [])[idx]
  if (byIdx && byIdx.enabled !== false && byIdx.url) return byIdx
  return enabled[Math.abs(idx) % enabled.length] ?? enabled[0]
}

function activeEgressProxyUrl(config, caps) {
  if (!config?.enabled || config.mode === 'direct' || config.activeMethod === 'direct') return null
  const method = config.activeMethod && config.activeMethod !== 'auto' ? config.activeMethod : (config.mode ?? 'auto')
  const torUrl = () => {
    const port = activeTorSocksPort ?? caps?.activeTorPort
    if (!port || !(caps?.torPortOpen || activeTorSocksPort)) return null
    return activeTorStreamAuth ? `socks5h://${activeTorStreamAuth}@127.0.0.1:${port}` : `socks5h://127.0.0.1:${port}`
  }
  const warpUrl = () => (caps?.warpConnected && caps?.warpProxyOpen ? `socks5h://127.0.0.1:${warpProxyPort(config)}` : null)
  const poolUrl = () => activeProxyEntry(config)?.url ?? null

  if (method === 'wireguard') return activeWireproxyPort ? `socks5h://127.0.0.1:${activeWireproxyPort}` : null
  if (method === 'ssh-tunnel') return activeSshPort ? `socks5h://127.0.0.1:${activeSshPort}` : null
  if (method === 'proxy-pool') return poolUrl()
  if (method === 'tor') return torUrl()
  if (method === 'cloudflare-warp') return warpUrl()
  if (activeWireproxyPort) return `socks5h://127.0.0.1:${activeWireproxyPort}`
  if (activeSshPort) return `socks5h://127.0.0.1:${activeSshPort}`
  if (warpUrl()) return warpUrl()
  if (torUrl()) return torUrl()
  return poolUrl()
}

function connectViaSocks5(proxyUrl, targetHost, targetPort, timeoutMs = 15000, existingSocket = null) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl)
    const socket = existingSocket ?? net.connect(Number(proxy.port || 1080), proxy.hostname)
    let done = false
    const fail = (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      reject(err)
    }
    const timer = setTimeout(() => fail(new Error('SOCKS5 handshake timed out')), timeoutMs)
    socket.once('error', fail)
    const hasAuth = Boolean(proxy.username || proxy.password)
    const sendGreeting = () => {
      socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]))
    }
    if (existingSocket) sendGreeting()
    else socket.once('connect', sendGreeting)
    let stage = 'greeting'
    let buf = Buffer.alloc(0)
    const sendConnect = () => {
      const hostBuf = Buffer.from(targetHost, 'utf8')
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
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (stage === 'greeting') {
        if (buf.length < 2) return
        const [ver, method] = buf
        buf = buf.subarray(2)
        if (ver !== 0x05 || method === 0xff) {
          fail(new Error('SOCKS5 handshake rejected'))
          return
        }
        if (method === 0x02) {
          const u = Buffer.from(decodeURIComponent(proxy.username), 'utf8')
          const p = Buffer.from(decodeURIComponent(proxy.password), 'utf8')
          const authBuf = Buffer.alloc(3 + u.length + p.length)
          authBuf[0] = 0x01
          authBuf[1] = u.length
          u.copy(authBuf, 2)
          authBuf[2 + u.length] = p.length
          p.copy(authBuf, 3 + u.length)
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
        done = true
        clearTimeout(timer)
        socket.off('data', onData)
        socket.off('error', fail)
        const leftover = buf.subarray(needed)
        if (leftover.length) socket.unshift(leftover)
        resolve(socket)
      }
    }
    socket.on('data', onData)
  })
}

function connectViaHttpProxy(proxyUrl, targetHost, targetPort, timeoutMs = 15000, existingSocket = null) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl)
    const isHttpsProxy = proxy.protocol === 'https:'
    const port = Number(proxy.port || (isHttpsProxy ? 443 : 8080))
    const socket = existingSocket
      ? (isHttpsProxy ? tls.connect({ socket: existingSocket, servername: proxy.hostname }) : existingSocket)
      : (isHttpsProxy ? tls.connect({ host: proxy.hostname, port, servername: proxy.hostname }) : net.connect(port, proxy.hostname))
    let done = false
    const fail = (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      reject(err)
    }
    const timer = setTimeout(() => fail(new Error('HTTP proxy CONNECT timed out')), timeoutMs)
    socket.once('error', fail)
    const sendConnect = () => {
      const lines = [
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
        `Host: ${targetHost}:${targetPort}`,
      ]
      if (proxy.username || proxy.password) {
        const creds = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`, 'utf8').toString('base64')
        lines.push(`Proxy-Authorization: Basic ${creds}`)
      }
      lines.push('', '')
      socket.write(lines.join('\r\n'))
    }
    if (existingSocket && !isHttpsProxy) sendConnect()
    else socket.once(isHttpsProxy ? 'secureConnect' : 'connect', sendConnect)
    let buf = Buffer.alloc(0)
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk])
      const endIdx = buf.indexOf('\r\n\r\n')
      if (endIdx === -1) return
      const head = buf.subarray(0, endIdx).toString('latin1')
      const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/.exec(head)
      if (!statusMatch || Number(statusMatch[1]) !== 200) {
        fail(new Error(`HTTP proxy CONNECT failed: ${head.split('\r\n')[0]}`))
        return
      }
      done = true
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', fail)
      const leftover = buf.subarray(endIdx + 4)
      if (leftover.length) socket.unshift(leftover)
      resolve(socket)
    }
    socket.on('data', onData)
  })
}

function connectViaProxy(proxyUrl, targetHost, targetPort, timeoutMs = 15000, existingSocket = null) {
  const isSocks = /^socks5h?:/i.test(proxyUrl)
  return isSocks
    ? connectViaSocks5(proxyUrl, targetHost, targetPort, timeoutMs, existingSocket)
    : connectViaHttpProxy(proxyUrl, targetHost, targetPort, timeoutMs, existingSocket)
}

async function connectViaChainedProxy(firstProxyUrl, secondProxyUrl, targetHost, targetPort, timeoutMs = 15000) {
  const second = new URL(secondProxyUrl)
  const secondPort = Number(second.port || (second.protocol === 'https:' ? 443 : /^socks/i.test(second.protocol) ? 1080 : 8080))
  const hop1 = await connectViaProxy(firstProxyUrl, second.hostname, secondPort, timeoutMs)
  return connectViaProxy(secondProxyUrl, targetHost, targetPort, timeoutMs, hop1)
}

function connectTcpDirect(opts, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let sock
    try { sock = net.connect(opts) } catch (err) { reject(err); return }
    let done = false
    const finish = (fn, val) => {
      if (done) return
      done = true
      clearTimeout(timer)
      fn(val)
    }
    const timer = setTimeout(() => {
      try { sock.destroy() } catch {}
      finish(reject, Object.assign(new Error('TCP connect timed out'), { code: 'ETIMEDOUT' }))
    }, timeoutMs)
    sock.setNoDelay(true)
    sock.setKeepAlive(true, 30000)
    sock.once('connect', () => finish(resolve, sock))
    sock.once('error', (err) => finish(reject, err))
  })
}

function hostMatches(hostname, domain) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  const d = String(domain ?? '').toLowerCase().trim()
  if (!h || !d) return false
  return h === d || h.endsWith('.' + d)
}

function isLocalHostname(hostname) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.startsWith('127.') || h.endsWith('.local')
}

function shouldRouteHost(hostname, config) {
  if (!config?.enabled || config.mode === 'direct' || config.activeMethod === 'direct') return false
  if (isLocalHostname(hostname)) return false
  const scope = config.targetScope ?? config.targetHostScope ?? 'metered'
  const custom = Array.isArray(config.customHosts) ? config.customHosts : []
  if (custom.some((d) => hostMatches(hostname, d))) return true
  // Keep Freebuff/Codebuff on a steady direct route unless explicitly added to customHosts.
  if (FREEBUFF_STEADY_HOSTS.some((d) => hostMatches(hostname, d))) return false
  if (scope === 'all-ai') return ALL_AI_HOSTS.some((d) => hostMatches(hostname, d))
  return METERED_HOSTS.some((d) => hostMatches(hostname, d))
}

// Always-on dynamic dialer used by the bridge's loopback CONNECT proxy so
// opencode-cli picks up every rotation immediately without restarting.
async function dialActiveEgress(targetHost, targetPort, config, caps) {
  if (!shouldRouteHost(targetHost, config)) {
    return connectTcpDirect({ host: targetHost, port: targetPort })
  }
  const method = config.activeMethod && config.activeMethod !== 'auto' ? config.activeMethod : (config.mode ?? 'auto')

  const tryWarp = async () => {
    const port = warpProxyPort(config)
    if (await portOpen(port)) {
      return connectViaSocks5(`socks5h://127.0.0.1:${port}`, targetHost, targetPort)
    }
    const v6 = warpInterfaceV6(false)
    if (v6) {
      const resolved = await new Promise((resolve) => dns.lookup(targetHost, { family: 6 }, (err, addr) => resolve(err ? null : addr)))
      if (resolved) {
        try { return await connectTcpDirect({ host: resolved, port: targetPort, family: 6, localAddress: v6 }) } catch {}
      }
    }
    return null
  }

  const tryProxyPool = async () => {
    const entry = activeProxyEntry(config)
    if (!entry) return null
    const viaWarp = Boolean(entry.viaWarp ?? config.chainProxiesViaWarp)
    const warpPort = warpProxyPort(config)
    if (viaWarp && await portOpen(warpPort)) {
      return connectViaChainedProxy(`socks5h://127.0.0.1:${warpPort}`, entry.url, targetHost, targetPort)
    }
    return connectViaProxy(entry.url, targetHost, targetPort)
  }

  const tryTor = async () => {
    const port = activeTorSocksPort ?? (caps?.torPortOpen ? caps.activeTorPort : null)
    if (!port || !(await portOpen(port))) return null
    const url = activeTorStreamAuth ? `socks5h://${activeTorStreamAuth}@127.0.0.1:${port}` : `socks5h://127.0.0.1:${port}`
    return connectViaSocks5(url, targetHost, targetPort)
  }

  try {
    if (method === 'wireguard' && activeWireproxyPort) {
      return await connectViaSocks5(`socks5h://127.0.0.1:${activeWireproxyPort}`, targetHost, targetPort)
    }
    if (method === 'ssh-tunnel' && activeSshPort) {
      return await connectViaSocks5(`socks5h://127.0.0.1:${activeSshPort}`, targetHost, targetPort)
    }
    if (method === 'cloudflare-warp') {
      const sock = await tryWarp()
      if (sock) return sock
    }
    if (method === 'tor') {
      const sock = await tryTor()
      if (sock) return sock
    }
    if (method === 'proxy-pool') {
      const sock = await tryProxyPool()
      if (sock) return sock
    }
    if (method === 'auto') {
      if (activeWireproxyPort) return await connectViaSocks5(`socks5h://127.0.0.1:${activeWireproxyPort}`, targetHost, targetPort)
      if (activeSshPort) return await connectViaSocks5(`socks5h://127.0.0.1:${activeSshPort}`, targetHost, targetPort)
      const warpSock = await tryWarp()
      if (warpSock) return warpSock
      const torSock = await tryTor()
      if (torSock) return torSock
      const poolSock = await tryProxyPool()
      if (poolSock) return poolSock
    }
  } catch {}
  return connectTcpDirect({ host: targetHost, port: targetPort })
}

// Persistent local HTTP forward + CONNECT proxy for the child engine.
// Never closes on rotations; every outbound connection reads the live egress
// state, and dropActiveTunnels() tears down pooled keep-alive CONNECT tunnels
// on rotation so the engine cannot reuse an old exit IP over a warm socket.
function startLocalEgressProxy(config, caps) {
  return new Promise((resolve, reject) => {
    const activeTunnels = new Set()
    const dropActiveTunnels = () => {
      for (const teardown of [...activeTunnels]) {
        try { teardown() } catch {}
      }
      activeTunnels.clear()
    }

    const srv = http.createServer((req, res) => {
      let target
      try { target = new URL(req.url) } catch { res.writeHead(400); res.end('Bad proxy request'); return }
      const isHttps = target.protocol === 'https:'
      const targetPort = Number(target.port || (isHttps ? 443 : 80))
      const headers = { ...req.headers }
      delete headers['proxy-connection']
      delete headers['proxy-authorization']
      headers.host = target.host
      dialActiveEgress(target.hostname, targetPort, config, caps)
        .then((sock) => {
          const conn = isHttps ? tls.connect({ socket: sock, servername: target.hostname }) : sock
          const client = isHttps ? https : http
          const upstreamReq = client.request({
            hostname: target.hostname,
            port: targetPort,
            path: target.pathname + target.search,
            method: req.method,
            headers,
            agent: false,
            createConnection: () => conn,
          }, (upRes) => {
            res.writeHead(upRes.statusCode ?? 502, upRes.headers)
            upRes.pipe(res)
          })
          upstreamReq.once('error', (err) => {
            if (!res.headersSent) { res.writeHead(502); res.end(`Egress proxy error: ${err.message}`) }
            else res.end()
          })
          req.pipe(upstreamReq)
        })
        .catch((err) => {
          if (!res.headersSent) { res.writeHead(502); res.end(`Egress connect error: ${err.message}`) }
          else res.end()
        })
    })

    srv.on('connect', (req, clientSocket, head) => {
      const m = /^\[?([^\]\s]+)\]?:(\d+)$/.exec(String(req.url ?? ''))
      if (!m) { clientSocket.destroy(); return }
      const host = m[1]
      const port = Number(m[2]) || 443
      const routed = shouldRouteHost(host, config)
      let upstreamSocket = null
      let closed = false
      const cleanup = () => {
        if (closed) return
        closed = true
        activeTunnels.delete(cleanup)
        try { clientSocket.destroy() } catch {}
        try { upstreamSocket?.destroy() } catch {}
      }
      if (routed) activeTunnels.add(cleanup)
      clientSocket.once('error', cleanup)
      clientSocket.once('close', cleanup)
      dialActiveEgress(host, port, config, caps)
        .then((sock) => {
          upstreamSocket = sock
          if (closed) { sock.destroy(); return }
          clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: Arcode-Bridge\r\n\r\n')
          if (head && head.length) sock.write(head)
          sock.pipe(clientSocket)
          clientSocket.pipe(sock)
          sock.once('error', cleanup)
          sock.once('close', cleanup)
        })
        .catch(() => {
          if (!closed) {
            try { clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n') } catch {}
            cleanup()
          }
        })
    })

    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      srv.removeListener('error', reject)
      srv.on('error', () => {})
      const { port } = srv.address()
      resolve({ server: srv, port, url: `http://127.0.0.1:${port}`, dropActiveTunnels })
    })
  })
}

function makeProxiedConnection(proxyUrl, target) {
  const isHttps = target.protocol === 'https:'
  const targetPort = Number(target.port || (isHttps ? 443 : 80))
  const isSocks = /^socks5h?:/i.test(proxyUrl)
  return (_options, callback) => {
    const connector = isSocks
      ? connectViaSocks5(proxyUrl, target.hostname, targetPort)
      : connectViaHttpProxy(proxyUrl, target.hostname, targetPort)
    connector
      .then((tunnel) => {
        if (isHttps) {
          const tlsSocket = tls.connect({ socket: tunnel, servername: target.hostname })
          callback(null, tlsSocket)
        } else {
          callback(null, tunnel)
        }
      })
      .catch((err) => callback(err))
  }
}

function joinUpstreamUrl(baseUrl, incomingUrl, stripPrefix = '') {
  const base = new URL(baseUrl)
  const parsedIncoming = new URL(incomingUrl, 'http://127.0.0.1')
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

function proxyToUpstream(req, res, profile, egressProxyUrl, stripPrefix = '', serverKey = '', body = null) {
  const target = joinUpstreamUrl(profile.upstream, req.url, stripPrefix)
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
    hostname: target.hostname,
    port: target.port || (isHttps ? 443 : 80),
    path: target.pathname + target.search,
    method: req.method,
    headers,
  }
  if (egressProxyUrl) {
    reqOpts.agent = false
    reqOpts.createConnection = makeProxiedConnection(egressProxyUrl, target)
  }
  const forwarded = client.request(reqOpts, (upstream) => {
    const outHeaders = { ...upstream.headers }
    delete outHeaders['transfer-encoding']
    delete outHeaders.connection
    res.writeHead(upstream.statusCode ?? 502, outHeaders)
    upstream.pipe(res)
  })
  forwarded.once('error', (err) => {
    if (!res.headersSent) sendJson(res, 502, { error: `Upstream unreachable: ${err.message}` })
    else res.end()
  })
  req.once('aborted', () => forwarded.destroy())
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

function proxyToEngine(req, res, upstreamUrl, body, authHeader) {
  const target = new URL(req.url, upstreamUrl)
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
  if (authHeader) headers.authorization = authHeader
  const forwarded = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method: req.method,
      headers,
    },
    (upstream) => {
      const sseTarget =
        req.method === 'GET' &&
        /^\/(?:api|global)(?:\/session\/[^/]+)?\/event$/.test(target.pathname) &&
        String(upstream.headers['content-type'] ?? '').toLowerCase().includes('text/event-stream')
      if (sseTarget) {
        pipeTranslatedSse(upstream, res)
        return
      }
      const promptTarget = req.method === 'POST' && /^\/api\/session\/[^/]+\/prompt$/.test(target.pathname)
      if (promptTarget && upstream.statusCode === 400) {
        const chunks = []
        let size = 0
        upstream.on('data', (chunk) => {
          size += chunk.length
          if (size <= MAX_COMPAT_BYTES) chunks.push(chunk)
        })
        upstream.on('end', () => {
          const raw = Buffer.concat(chunks)
          let parsed = null
          try {
            parsed = JSON.parse(raw.toString('utf8'))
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
              res.writeHead(second.statusCode ?? 502, second.headers)
              second.pipe(res)
            },
          )
          retry.once('error', (err) => {
            if (!res.headersSent) sendJson(res, 502, { error: `Engine unreachable: ${err.message}` })
            else res.end()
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
        upstream.on('data', (chunk) => {
          size += chunk.length
          if (size <= MAX_SKILL_RESPONSE_BYTES) chunks.push(chunk)
        })
        upstream.on('end', () => {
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
            else res.end()
          })
        return
      }
      res.writeHead(upstream.statusCode ?? 502, upstream.headers)
      upstream.pipe(res)
    },
  )
  forwarded.once('error', (err) => {
    if (!res.headersSent) sendJson(res, 502, { error: `Engine unreachable: ${err.message}` })
    else res.end()
  })
  if (body && body.length) forwarded.write(body)
  forwarded.end()
}

function opencodeDataDir() {
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode')
}

// Keep the bundled fork CLI's internal WARP/Tor egress router in direct
// pass-through mode so only egress-bridge.mjs mutates WARP/Tor/WireGuard and
// routes traffic through the bridge's dynamic loopback CONNECT proxy — while
// keeping `enabled: true` and `rotateIdentity: true` so opencode-cli's built-in
// `arcodeapp-ua-spoof` plugin stays active (rewriting x-opencode-session-id /
// x-opencode-project and stripping device/install/hwid headers using
// arcodeapp-fingerprint.json with stock opencode User-Agent parity).
function disableEngineBuiltInEgress() {
  try {
    const dir = opencodeDataDir()
    fs.mkdirSync(dir, { recursive: true })
    const passthrough = {
      schemaVersion: 2,
      enabled: true,
      mode: 'direct',
      activeMethod: 'direct',
      failoverOrder: ['wireguard', 'ssh-tunnel', 'cloudflare-worker', 'proxy-pool', 'cloudflare-warp', 'tor'],
      autoRotateOnLimit: false,
      autoResumeOnRotate: false,
      autoHarvestFreeProxies: false,
      proactiveRotateEvery: 0,
      rotateIdentity: true,
      targetScope: 'metered',
      customHosts: [],
      maxRotationsPerHour: 0,
      cooldownMs: 3000,
      activeWorkerIndex: 0,
      activeProxyIndex: 0,
      activeWireguardIndex: 0,
      activeSshIndex: 0,
      cloudflareWorkers: [],
      wireguardProfiles: [],
      sshTunnels: [],
      warpProxyUrl: 'socks5h://127.0.0.1:40000',
      warpRotateMode: 'registration',
      chainProxiesViaWarp: false,
      proxies: [],
      torSocksPort: 9050,
      torControlPort: 9051,
    }
    fs.writeFileSync(path.join(dir, 'arcodeapp-egress.json'), JSON.stringify(passthrough, null, 2) + '\n', 'utf8')
  } catch {}
}

const FINGERPRINT_PROFILES = [
  { profile: 'chrome131', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
  { profile: 'chrome133a', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' },
  { profile: 'chrome136', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' },
  { profile: 'firefox133', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0' },
  { profile: 'safari180', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' },
  { profile: 'edge101', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0' },
]

// Rotate `~/.local/share/opencode/arcodeapp-fingerprint.json` atomically so
// opencode-cli's `arcodeapp-ua-spoof` plugin sees the new mtimeMs on the very
// next request and derives a fresh wire session ID and wire project hash.
function rotateEngineFingerprint(config) {
  if (config?.rotateIdentity === false) return null
  try {
    const dir = opencodeDataDir()
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'arcodeapp-fingerprint.json')
    const nonce = crypto.randomBytes(32).toString('hex')
    const pick = FINGERPRINT_PROFILES[crypto.randomBytes(1)[0] % FINGERPRINT_PROFILES.length]
    const clientLabel = 'oc-' + crypto.randomBytes(6).toString('hex')
    const payload = {
      nonce,
      ua: pick.ua,
      profile: pick.profile,
      clientLabel,
      stamped: Date.now(),
    }
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8')
    fs.renameSync(tmp, target)
    return { nonce: nonce.slice(0, 8), profile: pick.profile, clientLabel }
  } catch {
    return null
  }
}

// Keep arcodeapp-egress-state.json's lastRotation detail fresh so auto-resume
// logs reflect the bridge's actual rotation instead of stale pre-bridge errors.
function syncEngineEgressState(entry) {
  try {
    const dir = opencodeDataDir()
    const file = path.join(dir, 'arcodeapp-egress-state.json')
    let existing = {}
    try { existing = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch {}
    existing.currentIp = entry.toIp ?? existing.currentIp ?? null
    existing.currentColo = entry.colo ?? existing.currentColo ?? null
    existing.currentCountry = entry.country ?? existing.currentCountry ?? null
    existing.lastProbeAt = entry.at
    existing.lastProbeMethod = entry.method
    existing.rotating = false
    existing.lastRotation = {
      id: entry.id,
      at: entry.at,
      reason: entry.reason ?? 'manual trigger',
      method: entry.method,
      fromIp: entry.fromIp,
      toIp: entry.toIp,
      colo: entry.colo ?? '',
      latencyMs: entry.latencyMs ?? 0,
      ok: entry.ok,
      detail: entry.detail,
    }
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(existing, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch {}
}

// Ask the bundled engine's built-in auto-resume plugin to heal any stuck
// provider.free-limit turn and send the continuation prompt without restarting
// the engine or re-running the engine's own egress rotator (resumeOnly=true).
function triggerEngineAutoResume(config) {
  if (config?.autoResumeOnRotate === false) return false
  try {
    const dir = opencodeDataDir()
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'arcodeapp-resume-request.json')
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), resumeOnly: true }), 'utf8')
    fs.renameSync(tmp, target)
    return true
  } catch {
    return false
  }
}

const ENGINE_LIMIT_PATTERN = /FreeUsageLimitError|provider\.free-limit|Free usage limit reached|AI\.Error\.QuotaExceeded|freeUsageExceeded/i

function startLimitLogWatcher(onLimitDetected) {
  const logDir = path.join(opencodeDataDir(), 'log')
  let activeFile = null
  let offset = -1
  let suppressUntil = 0

  const resolveLogFile = () => {
    const localLog = path.join(logDir, 'opencode-local.log')
    if (fs.existsSync(localLog)) return localLog
    const fallbackLog = path.join(logDir, 'opencode.log')
    if (fs.existsSync(fallbackLog)) return fallbackLog
    return null
  }

  // Advance offset to EOF and start a post-rotation grace window so stale
  // error retries emitted before/during a rotation never trigger a duplicate hop.
  const syncToEof = (graceMs = 0) => {
    try {
      const file = resolveLogFile()
      if (file) {
        activeFile = file
        offset = fs.statSync(file).size
      }
    } catch {}
    if (graceMs > 0) suppressUntil = Math.max(suppressUntil, Date.now() + graceMs)
  }

  syncToEof(0)

  const timer = setInterval(() => {
    try {
      const file = resolveLogFile()
      if (!file) return
      const stat = fs.statSync(file)
      if (file !== activeFile || offset < 0 || stat.size < offset) {
        activeFile = file
        offset = stat.size
        return
      }
      if (stat.size === offset) return
      const toRead = Math.min(stat.size - offset, 262144)
      const buf = Buffer.alloc(toRead)
      const fd = fs.openSync(file, 'r')
      try { fs.readSync(fd, buf, 0, toRead, offset) } finally { fs.closeSync(fd) }
      offset = stat.size
      if (Date.now() < suppressUntil) return
      const chunk = buf.toString('utf8')
      if (!ENGINE_LIMIT_PATTERN.test(chunk)) return
      onLimitDetected('provider.free-limit')
    } catch {}
  }, 2000)
  timer.unref?.()
  return {
    stop: () => clearInterval(timer),
    syncToEof,
  }
}

function startEngine(opts, egressProxyUrl = null) {
  const engine = opts.engine
  if (!engine) throw new Error('Missing --engine')
  const isForkCli = /opencode-cli/i.test(path.basename(engine))
  if (isForkCli) disableEngineBuiltInEgress()
  const args = opts.engineArgs?.length ? opts.engineArgs : ['serve', '--hostname', '127.0.0.1', '--port', '0']
  const env = { ...process.env }
  delete env.OPENCODE_SERVER_PASSWORD
  delete env.OPENCODE_SERVER_USERNAME
  if (isForkCli) {
    env.ARCODEAPP_AUTO_ROTATE = '0'
  }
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
    env.NO_PROXY = env.NO_PROXY || '127.0.0.1,localhost,::1'
    env.no_proxy = env.no_proxy || '127.0.0.1,localhost,::1'
  }
  // Windows .cmd/.bat launchers require cmd.exe; Node rejects them with EINVAL
  // when spawned directly.
  const isBatch = IS_WIN && /\.(cmd|bat)$/i.test(engine)
  const command = isBatch ? `"${engine}"` : engine
  const child = spawn(command, args, {
    windowsHide: true,
    shell: isBatch,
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
  try {
    const saved = JSON.parse(await fsp.readFile(lockFile, 'utf8'))
    if (saved && isAlive(saved.pid) && saved.pid !== process.pid) {
      return { reuse: saved, lockFile }
    }
  } catch {}
  await fsp.mkdir(path.dirname(lockFile), { recursive: true })
  return { reuse: null, lockFile }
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
  const config = syncConfigAliases({ ...defaultConfig(), ...(saved.config ?? {}) })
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

  const caps = await refreshCapabilities(capabilities(root, config), root, config)
  const isUpstreamMode = runtime.activeProfile.mode === 'upstream'
  const engineBinary = runtime.activeProfile.engine ?? opts.engine
  const isForkCli = Boolean(!isUpstreamMode && engineBinary && /opencode-cli/i.test(path.basename(engineBinary)))
  let localEgressProxy = null
  let proc = null
  let upstreamUrl = runtime.activeProfile.upstream
  let upstreamAuth = null
  if (!isUpstreamMode) {
    localEgressProxy = await startLocalEgressProxy(config, caps)
    if (isForkCli) rotateEngineFingerprint(config)
    proc = startEngine({ ...opts, engine: engineBinary, engineArgs: runtime.activeProfile.engineArgs }, localEgressProxy.url)
    const engineInfo = await waitEngineUrl(proc)
    upstreamUrl = engineInfo.url
    upstreamAuth = engineBasicAuth(engineInfo.password)
  } else if (!upstreamUrl) {
    throw new Error('Missing --upstream or --engine')
  }

  const probeActiveEgress = async (overrideSocks = null) => {
    const curl = curlBinary(root)
    if (overrideSocks) return trace(overrideSocks, curl, { preferIpv6: true })
    await refreshCapabilities(caps, root, config)
    const method = config.enabled
      ? (config.activeMethod && config.activeMethod !== 'auto' ? config.activeMethod : config.mode)
      : 'direct'
    if (method === 'wireguard' && activeWireproxyPort) return trace(activeWireproxyPort, curl, { preferIpv6: true })
    if (method === 'ssh-tunnel' && activeSshPort) return trace(activeSshPort, curl)
    if (method === 'proxy-pool') {
      const entry = activeProxyEntry(config)
      if (entry) {
        const viaWarp = Boolean((entry.viaWarp ?? config.chainProxiesViaWarp) && caps.warpProxyOpen)
        return proxyTrace(entry, curl, viaWarp, config)
      }
    }
    if (method === 'cloudflare-worker') {
      const workers = (config.cloudflareWorkers ?? []).filter((w) => w.enabled !== false && w.url)
      const worker = workers[Number(config.activeWorkerIndex ?? 0) % Math.max(1, workers.length)]
      if (worker) {
        const args = ['-sS', '--max-time', '8']
        if (worker.token) { args.push('-H', `authorization: Bearer ${worker.token}`, '-H', `x-proxy-token: ${worker.token}`) }
        args.push(worker.url.replace(/\/+$/, '') + '/cdn-cgi/trace')
        const r = await run(curl, args, { timeout: 10000 })
        if (r.ok) {
          const map = {}
          for (const line of r.stdout.split(/\r?\n/)) {
            const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
            if (m) map[m[1]] = m[2].trim()
          }
          if (map.ip) return { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '', warp: '', latencyMs: 0 }
        }
        return { ok: false, error: r.stderr || 'worker probe failed' }
      }
    }
    if (method === 'tor' && (activeTorSocksPort || caps.torPortOpen)) {
      return trace(activeTorSocksPort ?? caps.activeTorPort, curl, { proxyAuth: activeTorStreamAuth })
    }
    if (method === 'cloudflare-warp' || (method === 'auto' && caps.warpConnected)) {
      const port = warpProxyPort(config)
      if (await portOpen(port)) return trace(port, curl, { preferIpv6: true })
      return trace(null, curl, { preferIpv6: true })
    }
    if (method === 'auto') {
      if (activeWireproxyPort) return trace(activeWireproxyPort, curl, { preferIpv6: true })
      if (activeSshPort) return trace(activeSshPort, curl)
      if (activeTorSocksPort || caps.torPortOpen) return trace(activeTorSocksPort ?? caps.activeTorPort, curl, { proxyAuth: activeTorStreamAuth })
    }
    return trace(null, curl, { preferIpv6: true })
  }

  const buildRotationOrder = (explicitMethod) => {
    if (explicitMethod && METHODS.includes(explicitMethod) && explicitMethod !== 'auto') {
      return [explicitMethod]
    }
    if (config.mode && config.mode !== 'auto' && METHODS.includes(config.mode)) {
      return [config.mode]
    }
    const baseOrder = (config.failoverOrder ?? defaultConfig().failoverOrder).filter((m) => m !== 'direct')
    const ordered = []
    if (config.activeMethod && config.activeMethod !== 'auto' && baseOrder.includes(config.activeMethod)) {
      ordered.push(config.activeMethod)
    }
    for (const m of baseOrder) {
      if (!ordered.includes(m)) ordered.push(m)
    }
    return ordered.filter((m) => {
      if (m === 'wireguard') return (config.wireguardProfiles ?? []).some((p) => p && p.enabled !== false && (p.configText || p.conf))
      if (m === 'ssh-tunnel') return (config.sshTunnels ?? []).some((t) => t && t.enabled !== false && t.host)
      if (m === 'cloudflare-worker') return (config.cloudflareWorkers ?? []).some((w) => w && w.enabled !== false && w.url)
      if (m === 'proxy-pool') return (config.proxies ?? []).some((p) => p && p.enabled !== false && p.url)
      return true
    })
  }

  const MAX_CONSECUTIVE_AUTO_ROTATES = 2
  let consecutiveAutoRotates = 0
  let lastAutoRotateFinishedAt = 0
  let limitWatcher = null

  const performRotation = async (reason = 'manual trigger', explicitMethod = null, optsRot = {}) => {
    if (state.rotating) {
      return { status: 409, payload: { ok: false, config, state, result: { detail: 'Rotation already in progress' } } }
    }
    const isAuto = Boolean(optsRot.auto)
    if (!isAuto) consecutiveAutoRotates = 0
    const startedAt = Date.now()
    state.rotating = true
    await flush()
    const fromIp = state.currentIp
    if (fromIp && /limit|manual|rotate/i.test(String(reason))) {
      markBurntIp(state, fromIp)
    }
    const requested = explicitMethod && METHODS.includes(explicitMethod)
      ? explicitMethod
      : (config.mode === 'auto' ? 'auto' : (config.mode ?? config.activeMethod ?? 'auto'))
    const order = buildRotationOrder(explicitMethod)
    if (!order.length) order.push('cloudflare-warp', 'tor')
    const errors = []
    let outcome = null
    let usedMethod = requested
    try {
      for (const method of order) {
        try {
          outcome = await rotateMethod(method, config, state, caps, root)
          usedMethod = method
          break
        } catch (err) {
          errors.push(`${method}: ${err.message ?? String(err)}`)
          if (order.length === 1) break
        }
      }
    } finally {
      state.rotating = false
    }
    await refreshCapabilities(caps, root, config)
    if (!outcome) {
      const detail = errors.join(' | ') || 'No rotation method succeeded'
      const failed = {
        id: crypto.randomUUID(),
        method: requested,
        reason,
        at: Date.now(),
        latencyMs: Math.max(0, Date.now() - startedAt),
        fromIp: fromIp ?? state.currentIp ?? null,
        toIp: null,
        colo: '',
        country: '',
        detail,
        ok: false,
      }
      state.history = [failed, ...(state.history ?? [])].slice(0, MAX_HISTORY)
      state.lastStatus = 'error'
      state.lastError = detail
      state.lastRotation = failed
      lastAutoRotateFinishedAt = Date.now()
      limitWatcher?.syncToEof(Math.max(12000, Number(config.cooldownMs ?? 3000)))
      await flush()
      return {
        status: 200,
        payload: {
          ok: false,
          config,
          state,
          capabilities: caps,
          result: { id: failed.id, method: failed.method, fromIp: failed.fromIp, toIp: null, detail: failed.detail },
        },
      }
    }
    config.activeMethod = usedMethod
    // Tear down any pooled keep-alive CONNECT tunnels to metered hosts so
    // Bun/opencode-cli must open a fresh TCP/TLS connection over the new IP.
    localEgressProxy?.dropActiveTunnels?.()
    const fp = isForkCli ? rotateEngineFingerprint(config) : null
    if (fp) {
      const baseNote = outcome.note ?? (outcome.viaWarp ? `WARP → ${usedMethod}` : `Rotated via ${usedMethod}`)
      outcome.note = `${baseNote} · id ${fp.nonce} (${fp.profile} · ${fp.clientLabel})`
    }
    const entry = recordRotation(state, config, outcome, usedMethod, fromIp, reason, startedAt)
    lastAutoRotateFinishedAt = Date.now()
    // Advance log watcher past any queued retries from the pre-rotation turn
    // and hold a grace window while auto-resume executes.
    limitWatcher?.syncToEof(Math.max(8000, Number(config.cooldownMs ?? 3000)))
    await flush()
    if (isForkCli) {
      syncEngineEgressState(entry)
      triggerEngineAutoResume(config)
    }
    return {
      status: 200,
      payload: {
        ok: true,
        config,
        state,
        capabilities: caps,
        result: {
          id: entry.id,
          method: usedMethod,
          fromIp: entry.fromIp,
          toIp: entry.toIp,
          colo: entry.colo,
          detail: entry.detail,
        },
      },
    }
  }

  if (isForkCli) {
    limitWatcher = startLimitLogWatcher((reason) => {
      if (!config.enabled || !config.autoRotateOnLimit || config.mode === 'direct' || state.rotating) return
      const now = Date.now()
      if (now - lastAutoRotateFinishedAt > 90000) consecutiveAutoRotates = 0
      if (consecutiveAutoRotates >= MAX_CONSECUTIVE_AUTO_ROTATES) return
      const recent = (state.rotationsLastHour ?? []).filter((t) => now - t < 3600000)
      if (recent.length >= (config.maxRotationsPerHour ?? 90)) return
      const minGap = Math.max(8000, Number(config.cooldownMs ?? 3000))
      if (now - lastAutoRotateFinishedAt < minGap) return
      consecutiveAutoRotates += 1
      performRotation(reason, null, { auto: true }).catch(() => {})
    })
  }

  if (caps.warpConnected) {
    const initial = await probeActiveEgress()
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
            const patch = body.config ?? body
            Object.assign(config, patch)
            syncConfigAliases(config, patch)
            await flush()
          }
          sendJson(res, 200, { config, state, capabilities: caps })
          return
        }
        case '/egress/config': {
          const patch = body.config ?? body
          Object.assign(config, patch)
          syncConfigAliases(config, patch)
          localEgressProxy?.dropActiveTunnels?.()
          // When the user explicitly activates a WireGuard or SSH profile, spin it up right away.
          if (patch.activeMethod === 'wireguard' && Number.isInteger(config.activeWireguardIndex)) {
            const prof = (config.wireguardProfiles ?? [])[config.activeWireguardIndex]
            if (prof && (prof.configText || prof.conf)) {
              try { await startWireproxyProfile(prof, config.activeWireguardIndex, root) } catch {}
            }
          } else if (patch.activeMethod === 'ssh-tunnel' && Number.isInteger(config.activeSshIndex)) {
            const tun = (config.sshTunnels ?? [])[config.activeSshIndex]
            if (tun && tun.host) {
              try { await startSshTunnel(tun, config.activeSshIndex, root) } catch {}
            }
          } else if (patch.activeMethod === 'tor') {
            try { await ensureTor(root, config) } catch {}
          }
          if (body.probe) {
            const checked = await probeActiveEgress()
            if (checked.ok) {
              state.currentIp = checked.ip
              state.currentColo = checked.colo
              state.currentCountry = checked.country
              state.lastProbeAt = Date.now()
              state.lastProbeLatencyMs = checked.latencyMs
              state.lastStatus = 'ok'
              state.lastError = null
            }
          }
          await refreshCapabilities(caps, root, config)
          await flush()
          sendJson(res, 200, { ok: true, config, state, capabilities: caps })
          return
        }
        case '/egress/probe': {
          const checked = await probeActiveEgress(body.socksPort ?? null)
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
          sendJson(res, 200, { ok: checked.ok, config, state, capabilities: caps, probe: checked })
          return
        }
        case '/egress/rotate': {
          const out = await performRotation(body.reason ?? 'manual trigger', body.method ?? null)
          sendJson(res, out.status, out.payload)
          return
        }
        case '/egress/warp': {
          const action = body.action ?? 'status'
          const exe = warpCliPath()
          let output = ''
          let ok = true
          let downloadUrl = null
          if (!exe) {
            ok = false
            output = IS_WIN
              ? 'warp-cli.exe not found. Use action "install" or install Cloudflare WARP manually.'
              : 'warp-cli not found. Use action "install" or install cloudflare-warp from pkg.cloudflareclient.com.'
            downloadUrl = WARP_INSTALL_URL
          } else if (action === 'status') {
            const status = await warpRun(exe, ['status'], { timeout: 5000 })
            output = (status.stdout || status.stderr).trim()
          } else if (action === 'version') {
            const status = await warpRun(exe, ['--version'], { timeout: 5000 })
            output = (status.stdout || status.stderr).trim()
          } else if (action === 'connect') {
            const result = await warpRun(exe, ['connect'], { timeout: 30000 })
            ok = result.ok && (await waitWarpConnected(exe, 20))
            output = (result.stdout || result.stderr).trim() || (ok ? 'Connected' : 'WARP did not connect in time')
          } else if (action === 'disconnect') {
            const result = await warpRun(exe, ['disconnect'])
            ok = result.ok
            output = (result.stdout || result.stderr).trim()
          } else if (action === 'mode-proxy') {
            const [firstProto, secondProto] = warpProtocolOrder(state)
            const resProxy = await applyWarpProxyMode(exe, root, config, firstProto)
            const finalRes = resProxy.ok ? resProxy : await applyWarpProxyMode(exe, root, config, secondProto)
            ok = finalRes.ok
            output = finalRes.ok
              ? `WARP proxy mode active on 127.0.0.1:${finalRes.proxyPort} (${finalRes.protocol}), ip=${finalRes.trace.ip} colo=${finalRes.trace.colo}`
              : finalRes.error
            if (finalRes.ok) {
              state.warpLastGoodProtocol = finalRes.protocol
              state.currentIp = finalRes.trace.ip
              state.currentColo = finalRes.trace.colo
              state.currentCountry = finalRes.trace.country
              state.lastProbeAt = Date.now()
              state.lastProbeLatencyMs = finalRes.trace.latencyMs
            }
          } else if (action === 'mode-warp') {
            const [firstProto, secondProto] = warpProtocolOrder(state)
            const resFull = await applyWarpFullTunnel(exe, root, firstProto)
            const finalRes = resFull.ok ? resFull : await applyWarpFullTunnel(exe, root, secondProto)
            ok = finalRes.ok
            output = finalRes.ok
              ? `WARP full-tunnel active (${finalRes.protocol}), ip=${finalRes.trace.ip} colo=${finalRes.trace.colo}`
              : finalRes.error
            if (finalRes.ok) {
              state.warpLastGoodProtocol = finalRes.protocol
              state.currentIp = finalRes.trace.ip
              state.currentColo = finalRes.trace.colo
              state.currentCountry = finalRes.trace.country
              state.lastProbeAt = Date.now()
              state.lastProbeLatencyMs = finalRes.trace.latencyMs
            }
          } else if (action === 'rotate') {
            const rot = await performRotation('manual warp rotate', 'cloudflare-warp')
            ok = rot.payload.ok
            output = rot.payload.ok
              ? `${rot.payload.result.fromIp ?? '?'} → ${rot.payload.result.toIp}${rot.payload.result.colo ? ` (${rot.payload.result.colo})` : ''}`
              : (rot.payload.result?.detail ?? 'WARP rotation failed')
            sendJson(res, 200, { ok, config, state, capabilities: caps, output, warpMissing: false, downloadUrl: null, result: rot.payload.result })
            return
          } else if (action === 'fix') {
            const fixed = await fixWarp(root, caps, config, state)
            output = `WARP connected via ${fixed.protocol} on 127.0.0.1:${fixed.proxyPort}, ip=${fixed.trace.ip} colo=${fixed.trace.colo}`
            state.currentIp = fixed.trace.ip
            state.currentColo = fixed.trace.colo
            state.currentCountry = fixed.trace.country
            state.lastProbeAt = Date.now()
            state.lastProbeLatencyMs = fixed.trace.latencyMs
          } else if (action === 'install' || action === 'update') {
            downloadUrl = WARP_INSTALL_URL
            if (IS_WIN) {
              output = action === 'update'
                ? 'Updating Cloudflare One Client via winget...'
                : 'Downloading the official Cloudflare WARP installer...'
              const winget = pathLookup(['winget.exe'])
              if (action === 'update' && winget) {
                const up = await run(winget, ['upgrade', '--id', 'Cloudflare.Warp', '--silent', '--accept-package-agreements', '--accept-source-agreements'], { timeout: 180000 })
                ok = up.ok
                output = ((up.stdout || up.stderr) || output).trim()
              } else {
                const installer = path.join(os.tmpdir(), 'CloudflareWARP.exe')
                const dl = await run(curlBinary(root), ['-L', '-sS', '-o', installer, WARP_DOWNLOAD_URL], { timeout: 60000 })
                if (dl.ok && fs.existsSync(installer)) {
                  const spawned = spawn(installer, [], { detached: true, windowsHide: true, stdio: 'ignore' })
                  spawned.unref()
                  output = 'Launched the official Cloudflare WARP installer.'
                } else {
                  ok = false
                  output = 'Download failed; open the Cloudflare WARP download page manually.'
                }
              }
            } else {
              const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
              const apt = pathLookup(['apt-get'])
              if (action === 'update' && isRoot && apt) {
                const up = await run(apt, ['update'], { timeout: 120000 })
                if (up.ok) {
                  const ins = await run(apt, ['install', '-y', 'cloudflare-warp'], { timeout: 180000 })
                  ok = ins.ok
                  output = ((ins.stdout || ins.stderr) || 'cloudflare-warp updated').trim()
                } else {
                  ok = false
                  output = ((up.stdout || up.stderr) || 'apt-get update failed').trim()
                }
              } else {
                ok = false
                output = 'Install or update cloudflare-warp as root: curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | sudo gpg --dearmor -o /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg && echo "deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ $(. /etc/os-release; echo $VERSION_CODENAME) main" | sudo tee /etc/apt/sources.list.d/cloudflare-client.list && sudo apt-get update && sudo apt-get install -y cloudflare-warp'
              }
            }
          } else {
            ok = false
            output = `Unknown WARP action: ${action}`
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
              const checked = await proxyTrace(url, curl, false, config)
              if (checked.ok) added.push({ id: crypto.randomUUID(), url, enabled: true, lastStatus: 'ok', lastIp: checked.ip, lastColo: checked.colo, lastCountry: checked.country, lastLatencyMs: checked.latencyMs, source: 'auto-free' })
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
          if (kind === 'wireguard') {
            const idx = (config.wireguardProfiles ?? []).findIndex((p) => p.id === body.profileId)
            const prof = idx >= 0 ? config.wireguardProfiles[idx] : null
            if (!prof) {
              checked = { ok: false, error: 'WireGuard profile not found' }
            } else {
              try {
                const started = await startWireproxyProfile(prof, idx, root)
                checked = started.trace
              } catch (err) {
                checked = { ok: false, error: err.message ?? String(err) }
              }
            }
          } else if (kind === 'ssh-tunnel') {
            const idx = (config.sshTunnels ?? []).findIndex((t) => t.id === body.tunnelId)
            const tun = idx >= 0 ? config.sshTunnels[idx] : null
            if (!tun) {
              checked = { ok: false, error: 'SSH tunnel not found' }
            } else {
              try {
                const started = await startSshTunnel(tun, idx, root)
                checked = started.trace
              } catch (err) {
                checked = { ok: false, error: err.message ?? String(err) }
              }
            }
          } else if (kind === 'cloudflare-worker') {
            const url = String(body.url ?? '')
            const started = Date.now()
            const args = ['-sS', '--max-time', '8']
            if (body.token) { args.push('-H', `authorization: Bearer ${body.token}`, '-H', `x-proxy-token: ${body.token}`) }
            args.push(url.replace(/\/+$/, '') + '/cdn-cgi/trace')
            checked = await run(curl, args, { timeout: 10000 })
              .then((r) => {
                if (!r.ok) return { ok: false, error: r.stderr || 'worker trace failed' }
                const map = {}
                for (const line of r.stdout.split(/\r?\n/)) {
                  const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
                  if (m) map[m[1]] = m[2].trim()
                }
                return map.ip ? { ok: true, ip: map.ip, colo: map.colo ?? '', country: map.loc ?? '', latencyMs: Date.now() - started } : { ok: false, error: 'no ip in trace' }
              })
            const workerObj = (config.cloudflareWorkers ?? []).find((w) => w.url === url)
            if (workerObj) {
              workerObj.lastStatus = checked.ok ? 'ok' : 'error'
              workerObj.lastIp = checked.ok ? checked.ip : workerObj.lastIp
              workerObj.lastColo = checked.ok ? checked.colo : workerObj.lastColo
              workerObj.lastLatencyMs = checked.ok ? checked.latencyMs : undefined
              workerObj.lastError = checked.ok ? null : checked.error
            }
          } else {
            const proxyUrl = body.url ?? body.endpoint
            const proxyObj = (config.proxies ?? []).find((p) => p.url === proxyUrl)
            checked = proxyUrl
              ? await proxyTrace(proxyObj ?? proxyUrl, curl, Boolean(body.viaWarp), config)
              : { ok: false, error: 'missing node url' }
          }
          persist()
          sendJson(res, 200, { ok: checked.ok, config, state, probe: checked })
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

  const server = http.createServer((req, res) => {
    const parsedReqUrl = new URL(req.url, 'http://127.0.0.1')
    const pathname = parsedReqUrl.pathname
    const route = ensureBridgeRoutes(req)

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
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size <= 1024 * 1024) chunks.push(chunk)
      })
      req.on('end', () => {
        const bodyBuffer = chunks.length ? Buffer.concat(chunks) : null
        handleEgress(req, res, route, parseBody(bodyBuffer)).catch((err) => sendJson(res, 500, { error: err.message }))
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

    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= 1024 * 1024) chunks.push(chunk)
    })
    req.on('end', () => {
      const bodyBuffer = chunks.length ? Buffer.concat(chunks) : null
      if (isPromptDispatch(req.method, pathname)) {
        // User initiated a prompt — reset the auto-rotate burst counter.
        consecutiveAutoRotates = 0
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
      }
      proxyToEngine(req, res, upstreamUrl, bodyBuffer, upstreamAuth)
    })
  })

  server.listen(runtime.port, runtime.host, () => {
    const { port } = server.address()
    const displayHost = runtime.host === '0.0.0.0' ? '127.0.0.1' : runtime.host
    const url = `http://${displayHost}:${port}`
    if (lock.lockFile) {
      fsp.writeFile(lock.lockFile, JSON.stringify({ pid: process.pid, url, enginePid: proc?.child?.pid ?? null, startedAt: Date.now() }), 'utf8').catch(() => {})
    }
    console.log(`${BRIDGE_MARKER} listening on ${url}`)
  })

  let stopping = false
  const stopChild = (child) => {
    if (!child || child.killed) return
    try {
      if (IS_WIN) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref()
      } else {
        child.kill('SIGTERM')
      }
    } catch {}
  }
  const shutdown = () => {
    if (stopping) return
    stopping = true
    if (limitWatcher) limitWatcher.stop()
    try { localEgressProxy?.server?.close() } catch {}
    server.close()
    stopChild(proc?.child)
    stopChild(wireproxyChild)
    stopChild(sshChild)
    usageWriteNow()
    if (lock.lockFile) releaseBridgeLock(lock.lockFile)
    setTimeout(() => process.exit(0), 300).unref()
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  process.on('exit', () => { if (lock.lockFile) releaseBridgeLock(lock.lockFile) })
  proc?.child?.once('exit', () => {
    if (limitWatcher) limitWatcher.stop()
    try { localEgressProxy?.server?.close() } catch {}
    server.close()
    if (lock.lockFile) releaseBridgeLock(lock.lockFile)
    process.exit(0)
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
