#!/usr/bin/env node
// Resolve a Linux engine binary (opencode CLI) into a staged Arcode tree.
//
// The Electron shell spawns `<app>/resources/opencode-cli` and crashes with
// ENOENT when the file is absent. This script makes that file exist, from the
// first source that answers:
//
//   1. --from <file>                        explicit binary
//   2. vendor/opencode-cli-linux-<arch>     hand-placed binary
//   3. vendor/opencode-cli                  hand-placed binary, any name
//   4. npm  opencode-<platform>-<arch>      registry package, official build
//   5. github sst/opencode release asset    fallback when npm is unreachable
//
// Writes, next to the binary: opencode-cli.version (version string the shell
// reads) and opencode-cli.hash (sha256, used by scripts/verify-linux.sh).
//
// Usage:
//   node scripts/fetch-engine.mjs --target build/linux/arcode/desktop-pkg/resources
//   node scripts/fetch-engine.mjs --target <dir> --arch arm64
//   node scripts/fetch-engine.mjs --target <dir> --from /usr/local/bin/opencode
//   node scripts/fetch-engine.mjs --target <dir> --source npm --version 1.19.6
//   node scripts/fetch-engine.mjs --target <dir> --check     # exit 1 if absent
//   node scripts/fetch-engine.mjs --target <dir> --dry-run
//
// Exit codes: 0 resolved (or already present), 1 not resolved, 2 usage error.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENGINE_NAME = 'opencode-cli'
const REGISTRY = process.env.ARCODE_NPM_REGISTRY || 'https://registry.npmjs.org'
const GITHUB_API = (process.env.ARCODE_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '')
const GITHUB_REPO = process.env.ARCODE_GITHUB_REPO || 'sst/opencode'
const GITHUB_LATEST = `${GITHUB_API}/repos/${GITHUB_REPO}/releases/latest`

// Linux releases are verified with the official OpenCode v2.6.7 server API.
// Keep the default pinned here; scripts/build-linux.sh and package.json use it.
export const DEFAULT_LINUX_ENGINE_VERSION = '2.6.7'

export function githubReleaseEndpoint(version) {
  const tag = String(version ?? '').trim().replace(/^v/i, '')
  return tag
    ? `${GITHUB_API}/repos/${GITHUB_REPO}/releases/tags/v${encodeURIComponent(tag)}`
    : GITHUB_LATEST
}

function usage(code = 2) {
  const text = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
  const lines = text.split('\n').slice(1, 26).map((l) => l.replace(/^\/\/ ?/, ''))
  console.error(lines.join('\n').trim())
  process.exit(code)
}

function parseArgs(argv) {
  const opts = {
    target: '',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    from: '',
    source: 'auto',
    version: '',
    variant: '',
    check: false,
    dryRun: false,
    json: false,
    force: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) {
        console.error(`fetch-engine: ${arg} needs a value`)
        process.exit(2)
      }
      i += 1
      return value
    }
    switch (arg) {
      case '--target': opts.target = next(); break
      case '--arch': opts.arch = next(); break
      case '--from': opts.from = next(); break
      case '--source': opts.source = next(); break
      case '--version': opts.version = next(); break
      case '--variant': opts.variant = next(); break
      case '--check': opts.check = true; break
      case '--dry-run': opts.dryRun = true; break
      case '--json': opts.json = true; break
      case '--force': opts.force = true; break
      case '-h':
      case '--help': usage(0); break
      default:
        console.error(`fetch-engine: unknown argument: ${arg}`)
        process.exit(2)
    }
  }
  if (!opts.target) {
    console.error('fetch-engine: --target is required')
    process.exit(2)
  }
  if (!['x64', 'arm64'].includes(opts.arch)) {
    console.error('fetch-engine: --arch must be x64 or arm64')
    process.exit(2)
  }
  if (!['auto', 'vendor', 'npm', 'github'].includes(opts.source)) {
    console.error('fetch-engine: --source must be auto, vendor, npm or github')
    process.exit(2)
  }
  return opts
}

function log(...args) {
  if (!opts.json) console.log(...args)
}

function isMusl() {
  if (opts.variant) return opts.variant === 'musl'
  try {
    if (fs.existsSync('/etc/alpine-release')) return true
  } catch {}
  const ldd = spawnSync('ldd', ['--version'], { encoding: 'utf8' })
  const text = `${ldd.stdout || ''}${ldd.stderr || ''}`
  return /musl/i.test(text)
}

function platformTag() {
  // npm publishes per-platform packages: opencode-linux-x64, -arm64, -musl...
  let tag = `opencode-linux-${opts.arch}`
  if (isMusl()) tag += '-musl'
  if (opts.variant === 'baseline') tag += '-baseline'
  return tag
}

async function sha256(file) {
  return hashFile(file, 'sha256', 'hex')
}

async function hashFile(file, algorithm, encoding) {
  const hash = crypto.createHash(algorithm)
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  return hash.digest(encoding)
}

async function verifyDist(file, dist, label) {
  // npm exposes dist.integrity (SRI, usually sha512) and dist.shasum (sha1).
  if (dist.integrity && typeof dist.integrity === 'string') {
    const [algorithm, expected] = dist.integrity.split('-')
    const normalised = algorithm === 'sha512' ? 'sha512' : algorithm === 'sha256' ? 'sha256' : 'sha1'
    const actual = await hashFile(file, normalised, 'base64')
    if (actual !== expected) {
      throw new Error(`${label}: integrity mismatch (${normalised})`)
    }
    return
  }
  if (dist.shasum) {
    const actual = await hashFile(file, 'sha1', 'hex')
    if (actual !== dist.shasum) {
      throw new Error(`${label}: shasum mismatch (sha1)`)
    }
  }
}

async function download(url, dest, label) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'arcode-opensource/fetch-engine' },
    redirect: 'follow',
  })
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status} for ${url}`)
  const total = Number(res.headers.get('content-length') || 0)
  await fsp.mkdir(path.dirname(dest), { recursive: true })
  const tmp = `${dest}.part`
  const handle = await fsp.open(tmp, 'w')
  try {
    if (!res.body) {
      await handle.writeFile(Buffer.from(await res.arrayBuffer()))
    } else {
      let seen = 0
      let lastPrint = 0
      for await (const chunk of res.body) {
        await handle.write(chunk)
        seen += chunk.length
        if (!opts.json && total && Date.now() - lastPrint > 1500) {
          lastPrint = Date.now()
          const pct = ((seen / total) * 100).toFixed(0)
          process.stdout.write(`  ${label}: ${pct}% (${(seen / 1048576).toFixed(1)} MB)\r`)
        }
      }
      if (!opts.json) process.stdout.write('\r\x1b[K')
    }
  } finally {
    await handle.close()
  }
  await fsp.rename(tmp, dest)
  return dest
}

function extractBinary(archive, workDir, wanted) {
  // npm tarballs and release tarballs are both gzipped tar. Extract the whole
  // archive: the binaries are large but the temp dir is discarded afterwards.
  const res = spawnSync('tar', ['-xzf', archive, '-C', workDir], { encoding: 'utf8' })
  if (res.status !== 0) {
    throw new Error(`tar failed on ${path.basename(archive)}: ${(res.stderr || '').trim()}`)
  }
  const found = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (wanted(entry.name)) found.push(full)
    }
  }
  walk(workDir)
  if (found.length === 0) throw new Error(`no binary matching ${ENGINE_NAME} inside ${path.basename(archive)}`)
  // Prefer the shortest path: package/bin/opencode beats a nested copy.
  found.sort((a, b) => a.length - b.length)
  return found[0]
}

function vendorCandidates() {
  return [
    path.join(repo, 'vendor', `opencode-cli-linux-${opts.arch}`),
    path.join(repo, 'vendor', `opencode-cli-${opts.arch}`),
    path.join(repo, 'vendor', 'opencode-cli'),
    path.join(repo, 'app', 'desktop-pkg', 'resources', 'opencode-cli'),
  ]
}

async function resolveVendor() {
  for (const candidate of vendorCandidates()) {
    if (fs.existsSync(candidate)) {
      return { binary: candidate, version: await readVersionHint(), origin: `vendor:${path.relative(repo, candidate)}` }
    }
  }
  return null
}

async function readVersionHint() {
  const hints = [
    path.join(repo, 'vendor', 'opencode-cli.version'),
    path.join(repo, 'app', 'desktop-pkg', 'resources', 'opencode-cli.version'),
  ]
  for (const hint of hints) {
    try {
      const value = (await fsp.readFile(hint, 'utf8')).trim()
      if (value) return value
    } catch {}
  }
  return '0.0.0-local'
}

async function resolveNpm() {
  const tag = platformTag()
  log(`  npm: ${tag}`)
  const metaRes = await fetch(`${REGISTRY}/${tag}`, {
    headers: { 'user-agent': 'arcode-opensource/fetch-engine', accept: 'application/json' },
  })
  if (!metaRes.ok) throw new Error(`npm: HTTP ${metaRes.status} for ${tag}`)
  const meta = await metaRes.json()
  const version = opts.version || meta['dist-tags']?.latest
  if (!version) throw new Error(`npm: no dist-tags.latest for ${tag}`)
  const entry = meta.versions?.[version]
  if (!entry?.dist?.tarball) throw new Error(`npm: no tarball for ${tag}@${version}`)

  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'arcode-engine-'))
  try {
    const archive = path.join(work, `${tag}.tgz`)
    log(`  npm: ${tag}@${version}`)
    await download(entry.dist.tarball, archive, tag)
    await verifyDist(archive, entry.dist, `npm:${tag}@${version}`)
    const binary = extractBinary(archive, work, (name) => name === 'opencode' || name === ENGINE_NAME)
    const copy = path.join(work, ENGINE_NAME)
    await fsp.copyFile(binary, copy)
    // main() installs from here, then removes `work`.
    return { binary: copy, version, origin: `npm:${tag}@${version}`, cleanup: work }
  } catch (err) {
    fs.rmSync(work, { recursive: true, force: true })
    throw err
  }
}

async function resolveGithub() {
  const version = String(opts.version ?? '').trim().replace(/^v/i, '')
  log(`  github: sst/opencode ${version ? `v${version}` : 'latest release'}`)
  const res = await fetch(githubReleaseEndpoint(version), {
    headers: {
      'user-agent': 'arcode-opensource/fetch-engine',
      accept: 'application/vnd.github+json',
    },
  })
  if (!res.ok) throw new Error(`github: HTTP ${res.status}`)
  const release = await res.json()
  const wanted = `opencode-linux-${opts.arch}.tar.gz`
  const asset = (release.assets || []).find((a) => a.name === wanted)
  if (!asset) throw new Error(`github: no asset named ${wanted} in ${release.tag_name}`)

  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'arcode-engine-'))
  const archive = path.join(work, wanted)
  await download(asset.browser_download_url, archive, wanted)
  const binary = extractBinary(archive, work, (name) => name === 'opencode' || name === ENGINE_NAME)
  const copy = path.join(work, ENGINE_NAME)
  await fsp.copyFile(binary, copy)
  return {
    binary: copy,
    version: String(release.tag_name || '').replace(/^v/, '') || '0.0.0-github',
    origin: `github:${release.tag_name}`,
    cleanup: work,
  }
}

async function install(resolved) {
  const target = path.join(opts.target, ENGINE_NAME)
  if (opts.dryRun) {
    log(`  would install ${resolved.origin} -> ${target}`)
    return { target, version: resolved.version, origin: resolved.origin }
  }
  await fsp.mkdir(opts.target, { recursive: true })
  await fsp.copyFile(resolved.binary, target)
  await fsp.chmod(target, 0o755)

  const hash = await sha256(target)
  await fsp.writeFile(path.join(opts.target, `${ENGINE_NAME}.hash`), `${hash}\n`, 'utf8')
  await fsp.writeFile(path.join(opts.target, `${ENGINE_NAME}.version`), `${resolved.version}\n`, 'utf8')

  // A stale Windows artifact next to the engine confuses the shell's probe.
  const staleExe = path.join(opts.target, `${ENGINE_NAME}.exe`)
  if (fs.existsSync(staleExe)) await fsp.rm(staleExe, { force: true })

  return { target, version: resolved.version, origin: resolved.origin, sha256: hash }
}

let opts = null

async function main() {
  opts = parseArgs(process.argv.slice(2))
  const existing = path.join(opts.target, ENGINE_NAME)
  if (fs.existsSync(existing) && !opts.force && !opts.from) {
    const version = await readInstalledVersion()
    if (opts.check) {
      report({ ok: true, target: existing, version, origin: 'existing' })
      return 0
    }
    log(`Engine already staged: ${existing} (${version})`)
    log('  pass --force to replace it')
    report({ ok: true, target: existing, version, origin: 'existing' })
    return 0
  }

  if (opts.check) {
    report({ ok: false, target: existing, reason: 'not staged' })
    return 1
  }

  log('Resolving Linux engine binary')

  let resolved = null
  const errors = []

  if (opts.from) {
    if (!fs.existsSync(opts.from)) {
      console.error(`fetch-engine: --from path does not exist: ${opts.from}`)
      return 1
    }
    resolved = { binary: opts.from, version: await readVersionHint(), origin: `file:${opts.from}` }
  }

  if (!resolved && (opts.source === 'auto' || opts.source === 'vendor')) {
    resolved = await resolveVendor().catch((err) => {
      errors.push(err.message)
      return null
    })
  }

  if (!resolved && (opts.source === 'auto' || opts.source === 'npm')) {
    try {
      resolved = await resolveNpm()
    } catch (err) {
      errors.push(err.message)
    }
  }

  if (!resolved && (opts.source === 'auto' || opts.source === 'github')) {
    try {
      resolved = await resolveGithub()
    } catch (err) {
      errors.push(err.message)
    }
  }

  if (!resolved) {
    console.error('fetch-engine: no engine binary found.')
    for (const message of errors) console.error(`  ${message}`)
    console.error('')
    console.error('Place a Linux build of the engine at one of:')
    for (const candidate of vendorCandidates().slice(0, 3)) {
      console.error(`  ${path.relative(repo, candidate)}`)
    }
    console.error('or run with network access so the npm source can be used.')
    report({ ok: false, target: existing, errors })
    return 1
  }

  const result = await install(resolved)
  if (resolved.cleanup) fs.rmSync(resolved.cleanup, { recursive: true, force: true })

  log(`  source:  ${result.origin}`)
  log(`  version: ${result.version}`)
  log(`  target:  ${result.target}`)
  if (result.sha256) log(`  sha256:  ${result.sha256.slice(0, 16)}...`)
  report({ ok: true, ...result })
  return 0
}

async function readInstalledVersion() {
  try {
    return (await fsp.readFile(path.join(opts.target, `${ENGINE_NAME}.version`), 'utf8')).trim() || 'unknown'
  } catch {
    return 'unknown'
  }
}

function report(payload) {
  if (opts.json) console.log(JSON.stringify(payload, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main())
}
