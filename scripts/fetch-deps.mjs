#!/usr/bin/env node
// Fetches optional helper binaries for a staged Linux tree.
//
//   node scripts/fetch-deps.mjs --target build/linux/arcode
//   node scripts/fetch-deps.mjs --target build/linux/arcode --arch arm64
//   node scripts/fetch-deps.mjs --target build/linux/arcode --force
//   node scripts/fetch-deps.mjs --target build/linux/arcode --tor /usr/bin/tor
//
// The layout matches the Windows portable runtime, so packaging/egress-bridge.mjs
// resolves the helpers the same way on both platforms:
//
//   <target>/deps/wireproxy/wireproxy          userspace WireGuard proxy
//   <target>/deps/impersonate/curl-impersonate  TLS-fingerprint curl
//   <target>/deps/tor/tor                      only with --tor (see below)
//
// Tor is not downloaded: the Tor Project publishes no static Linux build, so
// the bridge falls back to `tor` on PATH (install the distro package). Pass
// --tor <path> to copy a tor binary into the tree anyway.
//
// Usage: node scripts/fetch-deps.mjs --target <tree> [--arch x64|arm64]
//        [--force] [--skip-wireproxy] [--skip-curl] [--tor <path>] [--json]
// Exit codes: 0 pass, 1 failure, 2 usage error.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const WIREPROXY_VERSION = process.env.ARCODE_WIREPROXY_VERSION ?? 'v1.1.3'
const CURL_IMPERSONATE_VERSION = process.env.ARCODE_CURL_IMPERSONATE_VERSION ?? 'v2.4.2'
const WIREPROXY_BASE =
  process.env.ARCODE_WIREPROXY_MIRROR ?? `https://github.com/windtf/wireproxy/releases/download/${WIREPROXY_VERSION}`
const CURL_IMPERSONATE_BASE =
  process.env.ARCODE_CURL_IMPERSONATE_MIRROR ??
  `https://github.com/lexiforest/curl-impersonate/releases/download/${CURL_IMPERSONATE_VERSION}`

const json = process.argv.includes('--json')
const log = (...args) => {
  if (!json) console.log(...args)
}

function usage(message) {
  if (message) console.error(message)
  console.error('usage: node scripts/fetch-deps.mjs --target <tree> [--arch x64|arm64] [--force] [--skip-wireproxy] [--skip-curl] [--tor <path>] [--json]')
  process.exit(2)
}

const args = process.argv.slice(2)
let target = ''
let arch = process.arch === 'arm64' ? 'arm64' : 'x64'
let force = false
let skipWireproxy = false
let skipCurl = false
let torPath = ''

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  switch (arg) {
    case '--target': target = args[++i] ?? ''; break
    case '--arch': arch = args[++i] ?? ''; break
    case '--force': force = true; break
    case '--skip-wireproxy': skipWireproxy = true; break
    case '--skip-curl': skipCurl = true; break
    case '--tor': torPath = args[++i] ?? ''; break
    case '--json': break
    case '-h':
    case '--help': usage(); break
    default: usage(`unknown argument: ${arg}`)
  }
}

if (!target) usage('--target is required')
if (arch !== 'x64' && arch !== 'arm64') usage(`unsupported arch: ${arch}`)
const targetDir = path.resolve(target)
if (!fs.existsSync(targetDir)) usage(`target does not exist: ${targetDir}`)

const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'arcode-deps-'))
const results = []

async function download(url, destination) {
  log(`  fetching ${url}`)
  const res = await fetch(url, { headers: { 'user-agent': 'arcode-build' }, redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  await fsp.writeFile(destination, bytes)
  return bytes.length
}

function extract(archive, directory) {
  const out = spawnSync('tar', ['-xzf', archive, '-C', directory], { encoding: 'utf8' })
  if (out.status !== 0) throw new Error(`tar failed: ${(out.stderr || out.stdout || '').trim()}`)
}

async function installFromArchive({ label, url, archiveName, binaryName, destination }) {
  if (fs.existsSync(destination) && !force) {
    log(`  ${label}: already present (${path.relative(process.cwd(), destination)})`)
    results.push({ name: label, path: destination, status: 'present' })
    return
  }
  const archive = path.join(work, archiveName)
  await download(url, archive)
  const unpacked = path.join(work, `${label}-unpacked`)
  await fsp.mkdir(unpacked, { recursive: true })
  extract(archive, unpacked)
  const binary = path.join(unpacked, binaryName)
  if (!fs.existsSync(binary)) throw new Error(`${label}: ${binaryName} not found in archive`)
  await fsp.mkdir(path.dirname(destination), { recursive: true })
  await fsp.copyFile(binary, destination)
  await fsp.chmod(destination, 0o755)
  log(`  ${label}: installed (${path.relative(process.cwd(), destination)})`)
  results.push({ name: label, path: destination, status: 'installed' })
}

let failed = false
function recordError(name, err) {
  failed = true
  const detail = String(err?.message ?? err)
  results.push({ name, status: 'failed', detail })
  if (!json) console.error(`  ${name}: ERROR ${detail}`)
}

try {
  if (!skipWireproxy) {
    try {
      await installFromArchive({
        label: 'wireproxy',
        url: `${WIREPROXY_BASE}/wireproxy_linux_${arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz`,
        archiveName: 'wireproxy.tar.gz',
        binaryName: 'wireproxy',
        destination: path.join(targetDir, 'deps', 'wireproxy', 'wireproxy'),
      })
    } catch (err) {
      recordError('wireproxy', err)
    }
  } else {
    log('  wireproxy: skipped')
  }

  if (!skipCurl) {
    try {
      await installFromArchive({
        label: 'curl-impersonate',
        url: `${CURL_IMPERSONATE_BASE}/curl-impersonate-${CURL_IMPERSONATE_VERSION}.${arch === 'arm64' ? 'aarch64' : 'x86_64'}-linux-gnu.tar.gz`,
        archiveName: 'curl-impersonate.tar.gz',
        binaryName: 'curl-impersonate',
        destination: path.join(targetDir, 'deps', 'impersonate', 'curl-impersonate'),
      })
    } catch (err) {
      recordError('curl-impersonate', err)
    }
  } else {
    log('  curl-impersonate: skipped')
  }

  if (torPath) {
    try {
      const source = path.resolve(torPath)
      if (!fs.existsSync(source)) throw new Error(`--tor path does not exist: ${source}`)
      const destination = path.join(targetDir, 'deps', 'tor', process.platform === 'win32' ? 'tor.exe' : 'tor')
      const torDestDir = path.dirname(destination)
      await fsp.mkdir(torDestDir, { recursive: true })
      await fsp.copyFile(source, destination)
      await fsp.chmod(destination, 0o755)
      log(`  tor: copied (${path.relative(process.cwd(), destination)})`)
      for (const dataFile of ['geoip', 'geoip6']) {
        const dataSrc = path.join(path.dirname(source), dataFile)
        if (fs.existsSync(dataSrc) && fs.statSync(dataSrc).isFile()) {
          const dataDst = path.join(torDestDir, dataFile)
          await fsp.copyFile(dataSrc, dataDst)
          log(`  tor: copied sibling ${dataFile} (${path.relative(process.cwd(), dataDst)})`)
        }
      }
      results.push({ name: 'tor', path: destination, status: 'installed' })
    } catch (err) {
      recordError('tor', err)
    }
  } else {
    log('  tor: not bundled (install the distro package; the bridge uses tor from PATH)')
  }
} finally {
  await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined)
}

if (json) {
  console.log(JSON.stringify({ target: targetDir, arch, results, ok: !failed }, null, 2))
} else {
  console.log(failed ? 'FETCH DEPS: FAIL' : 'FETCH DEPS: DONE')
}
process.exit(failed ? 1 : 0)
