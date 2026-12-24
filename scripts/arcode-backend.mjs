#!/usr/bin/env node
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLI_PRESETS, main as runBridge, parseArgs, resolveBackendRuntime } from '../packaging/egress-bridge.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..')

function usage() {
  console.log(`arcode-backend — standalone egress and multi-CLI backend

Usage:
  arcode-backend start [options]
  arcode-backend env [--preset <name> | --profile <name>] [--url <url>] [--server-key <key>] [--prefix] [--json]
  arcode-backend presets [--json]
  arcode-backend init [--out <file>]
  arcode-backend export --out <dir>

Start options:
  --host <addr>           Bind address (default: 127.0.0.1)
  --port <port>           Listen port (default: 0 for ephemeral)
  --config <file>         JSON config file with defaultProfile and profiles
  --profile <name>        Active profile name from config
  --preset <name>         CLI preset (claude-code, codex, gemini, openrouter, opencode, custom)
  --upstream <url>        Upstream HTTP/HTTPS host URL (upstream proxy mode, no opencode-cli needed)
  --api-key <key>         Upstream API key (supports $ENV_VAR indirection in config)
  --auth <style>          Auth style: bearer, x-api-key, basic, header, none
  --auth-header <name>    Custom header name when --auth header is used
  --auth-user <user>      Basic auth username when --auth basic is used (default: opencode)
  --header <Name:Value>   Extra upstream header (repeatable)
  --server-key <key>      Optional inbound key required by clients calling this backend
  --engine <path>         Local CLI server binary (engine mode, e.g. opencode-cli)
  --engine-args <args>    Custom args for --engine (JSON array or whitespace-separated)
  --state <file>          State file path for egress config and history
  --no-lock               Disable single-instance bridge.json lock`)
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function buildEnvVars(args) {
  let presetName = null
  let profileName = null
  let baseUrl = 'http://127.0.0.1:4318'
  let serverKey = ''
  let usePrefix = false
  let asJson = false
  let configFile = null

  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i]
    if (flag === '--preset' && args[i + 1]) presetName = args[++i]
    else if (flag === '--profile' && args[i + 1]) profileName = args[++i]
    else if (flag === '--url' && args[i + 1]) baseUrl = args[++i]
    else if (flag === '--server-key' && args[i + 1]) serverKey = args[++i]
    else if (flag === '--config' && args[i + 1]) configFile = args[++i]
    else if (flag === '--prefix') usePrefix = true
    else if (flag === '--json') asJson = true
  }

  let effectivePreset = presetName
  if (configFile) {
    const runtime = resolveBackendRuntime({ config: configFile, profile: profileName, preset: presetName })
    effectivePreset = runtime.activeProfile.preset ?? effectivePreset
    profileName = runtime.activeProfile.name
    if (!serverKey && runtime.serverKey) serverKey = runtime.serverKey
  }

  const key = effectivePreset ?? profileName ?? 'custom'
  const preset = CLI_PRESETS[key] ?? CLI_PRESETS.custom
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const targetUrl = usePrefix && profileName ? `${cleanBase}/p/${encodeURIComponent(profileName)}` : cleanBase
  const clientKey = serverKey || 'arcode-local'
  const env = {
    [preset.envBaseUrl]: targetUrl,
    [preset.envApiKey]: clientKey,
  }
  if (preset.extraEnv) {
    for (const [k, v] of Object.entries(preset.extraEnv)) {
      env[k] = v === '$KEY' ? clientKey : v
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ preset: preset.name, profile: profileName ?? preset.name, url: targetUrl, env }, null, 2))
    return
  }
  for (const [k, v] of Object.entries(env)) {
    console.log(`export ${k}=${shellQuote(v)}`)
  }
}

function listPresets(args) {
  const asJson = args.includes('--json')
  const items = Object.values(CLI_PRESETS).map((p) => ({
    name: p.name,
    label: p.label,
    mode: p.mode,
    upstream: p.upstream,
    auth: p.auth,
    authHeader: p.authHeader,
    envBaseUrl: p.envBaseUrl,
    envApiKey: p.envApiKey,
  }))
  if (asJson) {
    console.log(JSON.stringify(items, null, 2))
    return
  }
  for (const p of items) {
    console.log(`${p.name.padEnd(13)} ${p.mode.padEnd(9)} ${(p.upstream ?? '(local engine or --upstream)').padEnd(42)} auth=${p.auth} env=${p.envBaseUrl}`)
  }
}

async function initConfig(args) {
  let outFile = path.resolve(process.cwd(), 'arcode-backend.json')
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out' && args[i + 1]) outFile = path.resolve(args[++i])
  }
  const starter = {
    host: '127.0.0.1',
    port: 4318,
    serverKey: '$ARCODE_BACKEND_SERVER_KEY',
    defaultProfile: 'claude-code',
    profiles: {
      'claude-code': {
        preset: 'claude-code',
        upstream: 'https://api.anthropic.com',
        apiKey: '$ANTHROPIC_API_KEY',
        auth: 'x-api-key',
      },
      codex: {
        preset: 'codex',
        upstream: 'https://api.openai.com',
        apiKey: '$OPENAI_API_KEY',
        auth: 'bearer',
      },
      gemini: {
        preset: 'gemini',
        upstream: 'https://generativelanguage.googleapis.com',
        apiKey: '$GEMINI_API_KEY',
        auth: 'header',
        authHeader: 'x-goog-api-key',
      },
      openrouter: {
        preset: 'openrouter',
        upstream: 'https://openrouter.ai/api',
        apiKey: '$OPENROUTER_API_KEY',
        auth: 'bearer',
      },
    },
  }
  await fsp.mkdir(path.dirname(outFile), { recursive: true })
  await fsp.writeFile(outFile, JSON.stringify(starter, null, 2) + '\n', 'utf8')
  console.log(`Wrote ${outFile}`)
}

async function exportStandalone(args) {
  let outDir = null
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i])
  }
  if (!outDir) {
    throw new Error('Missing --out <dir>')
  }

  await fsp.mkdir(outDir, { recursive: true })
  const bridgeSrc = await fsp.readFile(path.join(REPO_ROOT, 'packaging', 'egress-bridge.mjs'), 'utf8')
  await fsp.writeFile(path.join(outDir, 'egress-bridge.mjs'), bridgeSrc, 'utf8')

  const cliSrc = await fsp.readFile(path.join(REPO_ROOT, 'scripts', 'arcode-backend.mjs'), 'utf8')
  const standaloneCli = cliSrc.replace("'../packaging/egress-bridge.mjs'", "'./egress-bridge.mjs'")
  const cliDest = path.join(outDir, 'arcode-backend.mjs')
  await fsp.writeFile(cliDest, standaloneCli, 'utf8')
  await fsp.chmod(cliDest, 0o755)

  for (const [srcRel, destName] of [
    ['packaging/stock-engine-service.js', 'stock-engine-service.js'],
    ['scripts/fetch-engine.mjs', 'fetch-engine.mjs'],
    ['scripts/fetch-deps.mjs', 'fetch-deps.mjs'],
  ]) {
    const absSrc = path.join(REPO_ROOT, srcRel)
    if (fs.existsSync(absSrc)) {
      await fsp.copyFile(absSrc, path.join(outDir, destName))
    }
  }

  const pkg = {
    name: 'arcode-backend',
    version: '1.0.0',
    private: true,
    type: 'module',
    description: 'Standalone egress bridge and multi-CLI proxy backend extracted from arcode-opensource.',
    license: 'MIT',
    bin: {
      'arcode-backend': './arcode-backend.mjs',
    },
    scripts: {
      start: 'node ./arcode-backend.mjs start',
      presets: 'node ./arcode-backend.mjs presets',
      init: 'node ./arcode-backend.mjs init',
      'fetch:engine': 'node ./fetch-engine.mjs',
      'fetch:deps': 'node ./fetch-deps.mjs',
    },
    engines: {
      node: '>=22',
    },
  }
  await fsp.writeFile(path.join(outDir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8')

  const readme = [
    '# Arcode Standalone Backend',
    '',
    'Zero-dependency Node.js backend stripped from `arcode-opensource` with no Electron shell or desktop dependencies.',
    '',
    '## Quick start',
    '',
    'Point the backend at any upstream host with an API key:',
    '',
    '```bash',
    'node ./arcode-backend.mjs start --preset claude-code --port 4318 --api-key "$ANTHROPIC_API_KEY"',
    '```',
    '',
    'Or generate a multi-profile config file and export environment variables for any CLI:',
    '',
    '```bash',
    'node ./arcode-backend.mjs init',
    'node ./arcode-backend.mjs start --config ./arcode-backend.json',
    'eval "$(node ./arcode-backend.mjs env --config ./arcode-backend.json --profile claude-code --url http://127.0.0.1:4318 --prefix)"',
    '```',
    '',
    '## Control routes',
    '',
    '- `GET /health` reports backend mode, active profile, and egress status.',
    '- `GET /egress` and `POST /egress/rotate` control IP rotation (also available under `/_arcodeapp/egress*`).',
    '- `/p/<profile>/...` routes requests to a named profile from your config file.',
    '',
  ].join('\n')
  await fsp.writeFile(path.join(outDir, 'README.md'), readme, 'utf8')
  console.log(`Exported standalone backend to ${outDir}`)
}

async function run() {
  const argv = process.argv.slice(2)
  const first = argv[0]
  if (!first || first === '-h' || first === '--help' || first === 'help') {
    usage()
    return
  }
  if (first === 'presets') {
    listPresets(argv.slice(1))
    return
  }
  if (first === 'env') {
    buildEnvVars(argv.slice(1))
    return
  }
  if (first === 'init') {
    await initConfig(argv.slice(1))
    return
  }
  if (first === 'export') {
    await exportStandalone(argv.slice(1))
    return
  }
  const bridgeArgs = first === 'start' ? argv.slice(1) : argv
  const parsed = parseArgs(bridgeArgs)
  if (!parsed.upstream && !parsed.engine && !parsed.config && !parsed.preset && !process.env.ARCODE_BACKEND_UPSTREAM && !process.env.ARCODE_BACKEND_ENGINE && !process.env.ARCODE_BACKEND_CONFIG && !process.env.ARCODE_BACKEND_PRESET) {
    usage()
    process.exit(2)
  }
  await runBridge(bridgeArgs)
}

run().catch((err) => {
  console.error(`[arcode-backend] ${err.message ?? err}`)
  process.exit(1)
})
