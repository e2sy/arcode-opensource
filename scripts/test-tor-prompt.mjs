#!/usr/bin/env node
// Tor install helper, launcher prompt gating, and packaging metadata checks.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const { parseOsRelease, detectTorInstall } = require(path.join(repo, 'launcher/linux/tor-install.cjs'))

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1
  console.log(`  [${ok ? 'ok' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`)
}

const osText = (id, like = '') => [
  `PRETTY_NAME="${id} Linux"`,
  `ID=${id}`,
  like ? `ID_LIKE="${like}"` : '',
].filter(Boolean).join('\n') + '\n'
const finder = (names) => (name) => names.includes(name) ? `/fake/bin/${name}` : null

check('parse os-release quotes', (() => {
  const os = parseOsRelease('PRETTY_NAME="Ubuntu 24.04.1 LTS"\nID=ubuntu\nID_LIKE="debian ubuntu"\n')
  return os.PRETTY_NAME === 'Ubuntu 24.04.1 LTS' && os.ID === 'ubuntu' && os.ID_LIKE === 'debian ubuntu'
})())

const table = [
  ['ubuntu', 'apt-get', 'sudo apt install -y tor', ['install', '-y', 'tor']],
  ['debian', 'apt-get', 'sudo apt install -y tor', ['install', '-y', 'tor']],
  ['fedora', 'dnf', 'sudo dnf install -y tor', ['install', '-y', 'tor']],
  ['arch', 'pacman', 'sudo pacman -S --noconfirm tor', ['-S', '--noconfirm', 'tor']],
  ['opensuse', 'zypper', 'sudo zypper --non-interactive install tor', ['--non-interactive', 'install', 'tor']],
  ['alpine', 'apk', 'sudo apk add tor', ['add', 'tor']],
  ['void', 'xbps-install', 'sudo xbps-install -y tor', ['-y', 'tor']],
  ['solus', 'eopkg', 'sudo eopkg install -y tor', ['install', '-y', 'tor']],
]
for (const [id, program, command, args] of table) {
  const plan = detectTorInstall({ osReleaseText: osText(id), findProgram: finder([program]) })
  const auto = plan.autoInstall
  check(`${id} install plan`, plan.manager && plan.command === command &&
    auto && auto.program === `/fake/bin/${program}` && JSON.stringify(auto.args) === JSON.stringify(args),
    plan.command || 'no command')
}

const gentoo = detectTorInstall({ osReleaseText: osText('gentoo'), findProgram: finder(['emerge']) })
check('gentoo command without auto-install', gentoo.command === 'sudo emerge net-vpn/tor' && gentoo.autoInstall === null, gentoo.command || '')

const nix = detectTorInstall({ osReleaseText: osText('nixos'), findProgram: finder(['nix-env']) })
check('nixos guidance', !nix.command && /services\.tor\.enable = true/.test(nix.note || ''), nix.note || '')

const liked = detectTorInstall({ osReleaseText: osText('futurebuntu', 'ubuntu debian'), findProgram: finder(['apt-get']) })
check('ID_LIKE fallback', liked.manager === 'apt' && liked.command === 'sudo apt install -y tor', liked.manager || 'none')

const unknown = detectTorInstall({ osReleaseText: osText('mystery'), findProgram: finder(['apt-get']) })
check('unknown distro uses available package manager', unknown.manager === 'apt' && !!unknown.autoInstall, unknown.manager || 'none')

const bare = detectTorInstall({ osReleaseText: osText('mystery'), findProgram: () => null })
check('unknown distro without manager gives guide only', !bare.command && bare.autoInstall === null && /^https:\/\//.test(bare.guide), bare.guide)

const packaging = fs.readFileSync(path.join(repo, 'scripts/package-release-linux.sh'), 'utf8')
check('.deb control recommends tor', /^Recommends: tor$/m.test(packaging))

const syntaxOk = ['launcher/linux/tor-install.cjs', 'launcher/linux/tor-prompt/main.cjs'].every((rel) =>
  spawnSync(process.execPath, ['--check', path.join(repo, rel)], { encoding: 'utf8' }).status === 0)
check('Tor helper and prompt syntax', syntaxOk)

const promptPkg = JSON.parse(fs.readFileSync(path.join(repo, 'launcher/linux/tor-prompt/package.json'), 'utf8'))
check('prompt package main', promptPkg.main === 'main.cjs')

const launcher = fs.readFileSync(path.join(repo, 'launcher/linux/arcode'), 'utf8')
check('launcher carries Tor prompt gate', launcher.includes('ARCODE_NO_TOR_PROMPT') &&
  launcher.includes('ARCODE_TOR_PROMPT_MARKER') && launcher.includes('"$app_root/tor-prompt"'))

const build = fs.readFileSync(path.join(repo, 'scripts/build-linux.sh'), 'utf8')
check('build stages Tor prompt files', build.includes('launcher/linux/tor-install.cjs') &&
  build.includes('launcher/linux/tor-prompt/main.cjs') && build.includes('"$out/tor-prompt/"'))

if (process.platform === 'linux') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arcode-tor-test-'))
  try {
    const tree = path.join(tmp, 'app')
    const fakeBin = path.join(tmp, 'bin')
    const fakeHome = path.join(tmp, 'home')
    const fakeConfig = path.join(tmp, 'config')
    const fakeCache = path.join(tmp, 'cache')
    const log = path.join(tmp, 'electron.log')
    for (const dir of [tree, fakeBin, fakeHome, fakeConfig, fakeCache, path.join(tmp, 'tmp')]) fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(path.join(repo, 'launcher/linux/arcode'), path.join(tree, 'arcode'))
    fs.copyFileSync(path.join(repo, 'launcher/linux/tor-install.cjs'), path.join(tree, 'tor-install.cjs'))
    fs.mkdirSync(path.join(tree, 'tor-prompt'), { recursive: true })
    for (const file of ['main.cjs', 'package.json']) {
      fs.copyFileSync(path.join(repo, 'launcher/linux/tor-prompt', file), path.join(tree, 'tor-prompt', file))
    }
    fs.mkdirSync(path.join(tree, 'desktop-pkg'), { recursive: true })
    fs.writeFileSync(path.join(tree, 'desktop-pkg/package.json'), '{}\n')
    fs.mkdirSync(path.join(tree, 'electron'), { recursive: true })
    const fakeElectron = path.join(tree, 'electron/electron')
    fs.writeFileSync(fakeElectron, '#!/bin/sh\nif [ -n "${FAKE_LOG:-}" ]; then printf "%s\\n" "$*" >> "$FAKE_LOG"; fi\nexit 0\n')
    fs.chmodSync(fakeElectron, 0o755)

    // Fake PATH with the utilities the launcher calls, deliberately without tor.
    for (const name of ['readlink', 'dirname', 'cp', 'chmod', 'sha256sum', 'cat', 'stat', 'df', 'tr', 'head', 'awk']) {
      const found = String(process.env.PATH || '').split(path.delimiter).map((dir) => path.join(dir, name)).find((candidate) => {
        try { return fs.statSync(candidate).isFile() } catch { return false }
      })
      if (found) fs.symlinkSync(found, path.join(fakeBin, name))
    }

    const run = (extraEnv = {}) => {
      fs.writeFileSync(log, '')
      const env = {
        ...process.env,
        HOME: fakeHome,
        XDG_CONFIG_HOME: fakeConfig,
        XDG_CACHE_HOME: fakeCache,
        TMPDIR: path.join(tmp, 'tmp'),
        PATH: fakeBin,
        DISPLAY: ':99',
        FAKE_LOG: log,
        ...extraEnv,
      }
      delete env.WAYLAND_DISPLAY
      delete env.ARCODE_ELECTRON
      if (!('ARCODE_NO_TOR_PROMPT' in extraEnv)) delete env.ARCODE_NO_TOR_PROMPT
      const result = spawnSync('/bin/sh', [path.join(tree, 'arcode')], { env, encoding: 'utf8', timeout: 15000 })
      return {
        status: result.status,
        lines: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean),
      }
    }
    const marker = path.join(fakeConfig, 'arcode/no-tor-prompt')

    let runResult = run()
    check('launcher prompts when Tor is missing',
      runResult.status === 0 && runResult.lines.length === 2 &&
      runResult.lines[0].includes('tor-prompt') && runResult.lines[1].includes('desktop-pkg'),
      `${runResult.lines.length} electron launches`)

    fs.mkdirSync(path.dirname(marker), { recursive: true })
    fs.writeFileSync(marker, '1\n')
    runResult = run()
    const summary = () => `${runResult.status} / ${runResult.lines.length} electron launches`
    check('launcher honors no-tor-prompt marker', runResult.status === 0 && runResult.lines.length === 1 &&
      runResult.lines[0].includes('desktop-pkg') && !runResult.lines[0].includes('tor-prompt'), summary())
    fs.rmSync(marker)

    runResult = run({ ARCODE_NO_TOR_PROMPT: '1' })
    check('launcher honors ARCODE_NO_TOR_PROMPT=1', runResult.status === 0 && runResult.lines.length === 1 &&
      !runResult.lines.join(' ').includes('tor-prompt'), summary())

    fs.writeFileSync(path.join(fakeBin, 'tor'), '#!/bin/sh\nexit 0\n')
    fs.chmodSync(path.join(fakeBin, 'tor'), 0o755)
    runResult = run()
    check('launcher skips prompt when tor is on PATH', runResult.status === 0 && runResult.lines.length === 1 &&
      !runResult.lines.join(' ').includes('tor-prompt'), summary())
    fs.rmSync(path.join(fakeBin, 'tor'))

    fs.mkdirSync(path.join(tree, 'deps/tor'), { recursive: true })
    fs.writeFileSync(path.join(tree, 'deps/tor/tor'), '#!/bin/sh\nexit 0\n')
    fs.chmodSync(path.join(tree, 'deps/tor/tor'), 0o755)
    runResult = run()
    check('launcher skips prompt when bundled tor exists', runResult.status === 0 && runResult.lines.length === 1 &&
      !runResult.lines.join(' ').includes('tor-prompt'), summary())
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
} else {
  console.log('  [skip] launcher prompt integration (not Linux)')
}

const uiHarness = `
const path = require('node:path')
const Module = require('node:module')
const scenario = JSON.parse(process.env.SCENARIO)
const calls = { dialogs: [], spawns: [], clipboard: [], opened: [], exit: null }
let responseIndex = 0
const fakeElectron = {
  app: {
    disableHardwareAcceleration() {},
    whenReady() { return Promise.resolve() },
    exit(code) { calls.exit = code; process.stdout.write(JSON.stringify(calls)); process.exit(0) },
  },
  dialog: {
    async showMessageBox(options) {
      calls.dialogs.push({ title: options.title, message: options.message, buttons: options.buttons, detail: options.detail })
      return scenario.responses[responseIndex++] || { response: options.buttons.length - 1, checkboxChecked: false }
    },
  },
  clipboard: { writeText(text) { calls.clipboard.push(text) } },
  shell: { async openExternal(url) { calls.opened.push(url) } },
}
const originalLoad = Module._load
Module._load = function(request, parent, isMain) {
  if (request === 'electron') return fakeElectron
  if (request === '../tor-install.cjs') {
    return { detectTorInstall: () => scenario.plan, findProgram: (name) => scenario.programs?.[name] || null }
  }
  if (request === 'node:child_process') {
    return { spawnSync(program, args) { calls.spawns.push({ program, args }); return { status: scenario.spawnStatus ?? 0, stdout: '', stderr: scenario.spawnStderr || '' } } }
  }
  return originalLoad.call(this, request, parent, isMain)
}
setTimeout(() => { process.stderr.write('prompt harness timeout'); process.exit(2) }, 5000)
require(path.join(process.env.REPO, 'launcher/linux/tor-prompt/main.cjs'))
`
const runPrompt = (scenario, marker) => {
  const res = spawnSync(process.execPath, ['-e', uiHarness], {
    env: { ...process.env, REPO: repo, SCENARIO: JSON.stringify(scenario), ARCODE_TOR_PROMPT_MARKER: marker },
    encoding: 'utf8',
    timeout: 10000,
  })
  if (res.status !== 0) return { error: res.stderr || `exit ${res.status}` }
  try { return { calls: JSON.parse(res.stdout) } } catch { return { error: `bad JSON: ${res.stdout}` } }
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arcode-tor-ui-'))
  try {
    const autoPlan = {
      distro: 'Ubuntu 24.04',
      command: 'sudo apt install -y tor',
      autoInstall: { program: '/fake/bin/apt-get', args: ['install', '-y', 'tor'] },
      guide: 'https://example.test/tor',
      note: null,
    }
    const installMarker = path.join(tmp, 'markers/install')
    const installed = runPrompt({
      plan: autoPlan,
      programs: { pkexec: '/fake/pkexec', tor: '/usr/bin/tor' },
      responses: [{ response: 0, checkboxChecked: true }, { response: 0 }],
      spawnStatus: 0,
    }, installMarker)
    check('prompt install runs pkexec and stores skip marker', !!installed.calls &&
      installed.calls.dialogs[0]?.message === 'Install Tor for better usability?' &&
      installed.calls.dialogs[1]?.title === 'Tor Installed' &&
      installed.calls.spawns.length === 1 &&
      installed.calls.spawns[0].program === '/fake/pkexec' &&
      JSON.stringify(installed.calls.spawns[0].args) === JSON.stringify(['/fake/bin/apt-get', 'install', '-y', 'tor']) &&
      fs.existsSync(installMarker) && installed.calls.exit === 0,
      installed.error || '')

    const failedMarker = path.join(tmp, 'markers/failed')
    const noPkexec = runPrompt({ plan: autoPlan, programs: {}, responses: [{ response: 0 }, { response: 0 }] }, failedMarker)
    check('prompt failed install offers copy command', !!noPkexec.calls &&
      noPkexec.calls.spawns.length === 0 &&
      noPkexec.calls.dialogs[1]?.title === 'Tor Install Failed' &&
      JSON.stringify(noPkexec.calls.dialogs[1]?.buttons) === JSON.stringify(['Copy command', 'Close']) &&
      noPkexec.calls.clipboard[0] === autoPlan.command && !fs.existsSync(failedMarker),
      noPkexec.error || '')

    const copyMarker = path.join(tmp, 'markers/copy')
    const copyPlan = { ...autoPlan, autoInstall: null }
    const copied = runPrompt({
      plan: copyPlan,
      responses: [{ response: 0, checkboxChecked: false }, { response: 0 }],
    }, copyMarker)
    check('prompt copy-command action copies without marker', !!copied.calls &&
      copied.calls.spawns.length === 0 && copied.calls.clipboard[0] === copyPlan.command &&
      !fs.existsSync(copyMarker) && copied.calls.exit === 0,
      copied.error || '')

    const guide = runPrompt({
      plan: { distro: 'NixOS', command: null, autoInstall: null, guide: 'https://example.test/tor', note: 'enable services.tor' },
      responses: [{ response: 0, checkboxChecked: false }],
    }, path.join(tmp, 'markers/guide'))
    check('prompt guide-only plan opens Tor download guide', !!guide.calls &&
      guide.calls.dialogs[0]?.buttons[0] === 'Open install guide' &&
      guide.calls.opened[0] === 'https://example.test/tor' && guide.calls.exit === 0,
      guide.error || '')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

if (failed) {
  console.error(`TOR PROMPT: FAIL (${failed} failed)`)
  process.exit(1)
}
console.log('TOR PROMPT: PASS')
