#!/usr/bin/env node
// GitHub auto-update helpers + wiring checks.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_ASSET_BYTES,
  assetFileName,
  chooseChecksum,
  compareVersions,
  normalizeSha256,
  parseSums,
  parseVersion,
  pickReleaseAsset,
  windowsInstallerArgs,
} from '../src/desktop/out/main/arcode-update-core.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`  [${ok ? 'ok' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`)
}

check('parseVersion reads release tags', JSON.stringify(parseVersion('v2027.2.21.21-v2-beta')?.nums) === '[2027,2,21,21]')
check('parseVersion rejects garbage', parseVersion('latest') === null)
check('compareVersions orders numeric core', compareVersions('2027.2.21.21', '2027.2.20.9') > 0)
check('compareVersions ignores channel suffix', compareVersions('2027.2.21.21-v2-beta', '2027.2.21.21') === 0)
check('compareVersions newer release detected', compareVersions('2027.3.1.1-v2-beta', '2027.2.21.21') > 0)

const sha = 'a'.repeat(64)
check('normalizeSha256 accepts plain hex', normalizeSha256(sha) === sha)
check('normalizeSha256 accepts API digest prefix', normalizeSha256(`sha256:${'B'.repeat(64)}`) === 'b'.repeat(64))
check('normalizeSha256 rejects short', normalizeSha256('abc') === null)

const sums = parseSums(`# sums\r\n${sha}  arcode-opensource-setup.exe\r\n${'b'.repeat(64)} *sub/dir/other.zip\r\nbad line\r\n`)
check('parseSums maps filenames', sums.get('arcode-opensource-setup.exe') === sha && sums.get('other.zip') === 'b'.repeat(64))

const assets = [
  { name: 'arcode-opensource-2027.2.21.21-linux-x64.deb', browser_download_url: 'https://github.com/e2sy/arcode-opensource/releases/download/v1/x.deb', size: 100, digest: 'sha256:' + 'c'.repeat(64) },
  { name: 'arcode-opensource-2027.2.21.21-linux-x64.tar.gz', browser_download_url: 'https://github.com/e2sy/arcode-opensource/releases/download/v1/x-linux-x64.tar.gz', size: 100, digest: 'sha256:' + 'd'.repeat(64) },
  { name: 'arcode-opensource-setup.exe', browser_download_url: 'https://github.com/e2sy/arcode-opensource/releases/download/v1/arcode-opensource-setup.exe', size: 100, digest: 'sha256:' + sha },
  { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/e2sy/arcode-opensource/releases/download/v1/SHA256SUMS.txt', size: 50 },
]
const win = pickReleaseAsset(assets, { platform: 'win32', arch: 'x64' })
const lin = pickReleaseAsset(assets, { platform: 'linux', arch: 'x64' })
check('pickReleaseAsset chooses Windows setup', win?.name === 'arcode-opensource-setup.exe')
check('pickReleaseAsset chooses Linux tarball', lin?.name === 'arcode-opensource-2027.2.21.21-linux-x64.tar.gz')
check('pickReleaseAsset returns null for missing platform', pickReleaseAsset(assets, { platform: 'darwin', arch: 'x64' }) === null)
check('pickReleaseAsset rejects non-https asset', pickReleaseAsset([{ ...assets[2], browser_download_url: 'http://x/setup.exe' }], { platform: 'win32', arch: 'x64' }) === null)
check('pickReleaseAsset rejects oversized asset', pickReleaseAsset([{ ...assets[2], size: MAX_ASSET_BYTES + 1 }], { platform: 'win32', arch: 'x64' }) === null)

const agreed = chooseChecksum(win, new Map([[win.name, sha]]))
check('chooseChecksum agrees with release digest', agreed.sha256 === sha && !agreed.error)
const disagree = chooseChecksum(win, new Map([[win.name, 'e'.repeat(64)]]))
check('chooseChecksum flags digest mismatch', !disagree.sha256 && /disagree/.test(disagree.error))
const missing = chooseChecksum({ name: 'x', digest: null }, new Map())
check('chooseChecksum requires a published digest', !missing.sha256 && /no published/.test(missing.error))
const fromDigest = chooseChecksum(win, new Map())
check('chooseChecksum falls back to API digest', fromDigest.sha256 === sha)

check('assetFileName rejects http', assetFileName('http://x/y.zip', 'y.zip') === null)
check('assetFileName rejects traversal', assetFileName('https://github.com/a/%2e%2e%2fb', null) === null)
check('assetFileName reads safe name', assetFileName('https://github.com/a/arcode-opensource-setup.exe', null) === 'arcode-opensource-setup.exe')
const args = windowsInstallerArgs('C:\\Program Files\\Arcode', true)
check('windowsInstallerArgs includes silent flags and quoted /DIR', args.includes('/SILENT') && args.includes('/DIR=C:\\Program Files\\Arcode') && args.some((a) => a.startsWith('/DIR=')))
check('windowsInstallerArgs omits /DIR when unwritable', !windowsInstallerArgs('C:\\X', false).some((a) => a.startsWith('/DIR=')))

// Wiring: main register + menu + preload bridge + toolbar button.
const read = (p) => fs.readFileSync(path.join(repo, p), 'utf8')
const main = read('src/desktop/out/main/index.js')
const updater = read('src/desktop/out/main/arcode-github-update.js')
const preload = read('src/desktop/out/preload/index.cjs')
const toolbar = read('src/desktop/out/renderer/infinite-toolbar.js')
check('main imports updater', main.includes('./arcode-github-update.js') && main.includes('_arcGithubUpdate()'))
check('main menu uses updater check', main.includes('_arcGithubPrompt().catch'))
check('updater uses GitHub releases API', updater.includes('/releases/latest') && updater.includes('e2sy/arcode-opensource') && updater.includes('SHA256SUMS.txt'))
check('updater verifies sha256 before install', updater.includes('SHA-256 mismatch') && updater.includes('installWindows') && updater.includes('installLinux'))
check('updater registers all IPC channels', ['arcode:update-status', 'arcode:update-check', 'arcode:update-install', 'arcode:update-confirm', 'arcode:update-open-release', 'arcode:app-version'].every((c) => updater.includes(c)))
check('preload exposes checkForUpdate + openUpdateRelease', preload.includes('checkForUpdate') && preload.includes('openUpdateRelease'))
check('updater treats equal versions as up to date even on forced checks', !updater.includes('!newer && !force') && updater.includes('if (!newer) {'))
check('updater refuses to install a non-newer ready build', updater.includes('Arcode is already up to date.'))
check('toolbar renders static update button', toolbar.includes('id="ui-btn-update"') && !toolbar.includes('pride') && !/linear-gradient\(100deg, #e40303/.test(toolbar))
check('toolbar has no animated rainbow update css', !/pride-stripes|pride-glow|pride-shine/.test(toolbar))
check('toolbar wires update flow', toolbar.includes('checkForUpdate') && toolbar.includes('installUpdate') && toolbar.includes('onUpdateReady'))
check('toolbar uses preload arcode namespace', toolbar.includes('window.electron.arcode') && !/window\.electron\.(checkForUpdate|installUpdate|updateStatus|onUpdateReady|onUpdateProgress)/.test(toolbar))
check('toolbar update check is not gated on rotateWarp bridge', !/if \(!hasIPC \|\| !checkFn\)/.test(toolbar) && toolbar.includes('const checkFn = updateApi("checkForUpdate")'))
check('toolbar gives persistent in-button result states', toolbar.includes('flashUpdateNote') && toolbar.includes('data-state="current"') && toolbar.includes('Up to date ·'))
check('toolbar guards a wedged update IPC with a timeout', toolbar.includes('withUpdateTimeout') && toolbar.includes('GitHub did not answer in time'))
check('toolbar handles unavailable status explicitly', toolbar.includes('status === "unavailable"') && toolbar.includes('Update unavailable'))
check('preload exposes checkForUpdates alias for the version pill', preload.includes('checkForUpdates:t=>e.ipcRenderer.invoke(`arcode:update-check`'))
check('toolbar toast is anchored above the left toolbar, not under the composer', /#ui-toast\s*\{[^}]*left:\s*12px/.test(toolbar) && !/#ui-toast\s*\{[^}]*left:\s*50%/.test(toolbar))
check('confirm handler validates only so install runs once', (() => {
  const start = updater.indexOf("handle('arcode:update-confirm'")
  const end = updater.indexOf("handle('arcode:update-open-release'")
  if (start < 0 || end < 0) return false
  const body = updater.slice(start, end)
  return body.includes('return { ok: true, version: entry.version }') && !/\bawait install\(\)/.test(body)
})())
const updateCore = read('src/desktop/out/main/arcode-update-core.js')
check('windows updater uses valid Inno force-close flag', updateCore.includes('/FORCECLOSEAPPLICATIONS') && !updateCore.includes("'/FORCEAPPLICATIONS'"))

// Startup splash is off: no overlay, no splash markup, no wordmark animation.
const rendererJs = read('src/desktop/out/renderer/assets/main-CfpkwrXc.js')
const rendererCss = read('src/desktop/out/renderer/assets/main-DDjVURoH.css')
check('startup overlay never renders', rendererJs.includes('function o2n(e){return!1}') && rendererJs.includes('function h2n(e){return null}'))
check('startup splash has no wordmark draw animation', !rendererJs.includes('first-launch-wordmark-draw') && !rendererCss.includes('first-launch-wordmark-draw') && !rendererCss.includes('first-launch-splash'))
check('boot skips the fade wait', rendererJs.includes('function J0n(e){return Q9({status:`revealed`'))

if (failed) {
  console.error(`GITHUB UPDATE: FAIL (${failed} failed)`)
  process.exit(1)
}
console.log('GITHUB UPDATE: PASS')
