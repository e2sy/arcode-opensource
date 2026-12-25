#!/usr/bin/env node
// Checks the Linux engine default pin and versioned GitHub release resolution.
// Network is mocked on loopback; no external request is made.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DEFAULT_LINUX_ENGINE_VERSION, githubReleaseEndpoint } from './fetch-engine.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arcode-fetch-engine-'))
const results = []
function assert(condition, message) {
  if (!condition) throw new Error(message)
}
async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail })
    console.log(`  [ok]   ${name}${detail ? ` (${detail})` : ''}`)
  } catch (err) {
    results.push({ name, ok: false, detail: err.message })
    console.log(`  [fail] ${name}: ${err.message}`)
  }
}

try {
  await check('pins Linux default to v2.6.7 and builds versioned release URLs', () => {
    assert(DEFAULT_LINUX_ENGINE_VERSION === '2.6.7', `default=${DEFAULT_LINUX_ENGINE_VERSION}`)
    assert(
      githubReleaseEndpoint('2.6.7') === 'https://api.github.com/repos/sst/opencode/releases/tags/v2.6.7',
      `endpoint=${githubReleaseEndpoint('2.6.7')}`,
    )
    assert(
      githubReleaseEndpoint('v2.6.7') === 'https://api.github.com/repos/sst/opencode/releases/tags/v2.6.7',
      'leading v not normalized',
    )
    assert(githubReleaseEndpoint('') === 'https://api.github.com/repos/sst/opencode/releases/latest', 'latest fallback wrong')
    return '2.6.7 + latest fallback'
  })

  const asset = path.join(root, 'opencode')
  fs.writeFileSync(asset, '#!/bin/sh\necho mock-engine\n', { mode: 0o755 })
  const archive = path.join(root, 'opencode-linux-x64.tar.gz')
  const tar = spawnSync('tar', ['-czf', archive, '-C', root, 'opencode'], { encoding: 'utf8' })
  assert(tar.status === 0, `tar fixture failed: ${tar.stderr}`)

  const requests = []
  const server = http.createServer((req, res) => {
    requests.push(req.url)
    const base = `http://127.0.0.1:${server.address().port}`
    if (req.url === '/asset/opencode-linux-x64.tar.gz') {
      res.writeHead(200, { 'content-type': 'application/gzip' })
      fs.createReadStream(archive).pipe(res)
      return
    }
    const tag = /\/(?:releases\/tags\/v(\d[^/]*)|releases\/latest)$/.exec(req.url)
    if (tag) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        tag_name: 'v2.6.7',
        assets: [{ name: 'opencode-linux-x64.tar.gz', browser_download_url: `${base}/asset/opencode-linux-x64.tar.gz` }],
      }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const run = (target, args) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(repo, 'scripts', 'fetch-engine.mjs'), '--target', target, '--arch', 'x64', '--source', 'github', '--force', '--json', ...args], {
        env: { ...process.env, ARCODE_GITHUB_API: base, ARCODE_GITHUB_REPO: 'sst/opencode' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => child.kill('SIGKILL'), 30000)
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('close', (status) => {
        clearTimeout(timer)
        let payload = null
        try { payload = JSON.parse(stdout) } catch {}
        resolve({ out: { status, stdout, stderr }, payload })
      })
    })

    await check('--version 2.6.7 requests the release tag and installs tagged asset', async () => {
      requests.length = 0
      const target = path.join(root, 'pinned')
      const { out, payload } = await run(target, ['--version', '2.6.7'])
      assert(out.status === 0, `exit ${out.status}: ${out.stderr?.trim()}`)
      assert(requests.includes('/repos/sst/opencode/releases/tags/v2.6.7'), `requests=${requests.join(',')}`)
      assert(!requests.includes('/repos/sst/opencode/releases/latest'), 'pinned build hit latest')
      assert(payload?.ok === true && payload.origin === 'github:v2.6.7', `payload=${out.stdout}`)
      assert(payload.version === '2.6.7', `version=${payload.version}`)
      assert(fs.readFileSync(path.join(target, 'opencode-cli.version'), 'utf8').trim() === '2.6.7', 'version file wrong')
      assert(fs.readFileSync(path.join(target, 'opencode-cli'), 'utf8').includes('mock-engine'), 'binary not installed')
      assert(/^[a-f0-9]{64}$/.test(fs.readFileSync(path.join(target, 'opencode-cli.hash'), 'utf8').trim()), 'hash file wrong')
      return 'release tag + archive verified'
    })

    await check('omitted version falls back to the latest release endpoint', async () => {
      requests.length = 0
      const target = path.join(root, 'latest')
      const { out, payload } = await run(target, [])
      assert(out.status === 0, `exit ${out.status}: ${out.stderr?.trim()}`)
      assert(requests.includes('/repos/sst/opencode/releases/latest'), `requests=${requests.join(',')}`)
      assert(payload?.version === '2.6.7', `version=${payload?.version}`)
      return 'latest endpoint'
    })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${failed.length ? 'FAIL' : 'PASS'}: ${results.length - failed.length}/${results.length} fetch-engine checks`)
  process.exitCode = failed.length ? 1 : 0
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
