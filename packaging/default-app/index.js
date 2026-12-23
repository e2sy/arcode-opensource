// Arcode default app.
//
// Electron loads `resources/default_app.asar` when the runtime is started
// without `resources/app.asar` or `resources/app`. Stock Electron's default
// app is the piece that resolves an app path passed on the command line
// (`electron.exe <path>`); replacing it wholesale means every explicit app
// path — desktop-pkg, bridge-app, any test app — is ignored.
//
// So this file keeps the stock command-line contract (app path, --app=,
// --version, --abi, --require, --interactive, html/URL targets) and adds one
// rule of its own: when Electron is started with no app target at all
// (double-click on electron.exe, or `electron` with no arguments), hand off
// to the tree launcher (arcode.exe on Windows, ./arcode on Linux) instead of
// showing the stock welcome page.
'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const Module = require('node:module')
const electron = require('electron')
const { app, dialog, BrowserWindow } = electron

const TAG = '[arcode-default-app]'
// __dirname is <tree>/electron/resources/default_app.asar
const treeRoot = path.resolve(__dirname, '..', '..', '..')

function parseArgv(argv) {
  const option = {
    file: null,
    noHelp: Boolean(process.env.ELECTRON_NO_HELP),
    version: false,
    webdriver: false,
    interactive: false,
    abi: false,
    modules: [],
  }
  let nextArgIsRequire = false
  for (const arg of argv) {
    if (nextArgIsRequire) {
      option.modules.push(arg)
      nextArgIsRequire = false
      continue
    } else if (arg === '--version' || arg === '-v') {
      option.version = true
      break
    } else if (arg.startsWith('--app=')) {
      option.file = arg.slice('--app='.length)
      break
    } else if (arg === '--interactive' || arg === '-i' || arg === '-repl') {
      option.interactive = true
    } else if (arg === '--test-type=webdriver') {
      option.webdriver = true
    } else if (arg === '--require' || arg === '-r') {
      nextArgIsRequire = true
      continue
    } else if (arg === '--abi' || arg === '-a') {
      option.abi = true
      continue
    } else if (arg === '--no-help') {
      option.noHelp = true
      continue
    } else if (arg[0] === '-') {
      continue
    } else {
      option.file = arg
      break
    }
  }
  return { option, nextArgIsRequire }
}

function defaultDesktopName(name) {
  const slug = name &&
    name
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  return slug ? `${slug}.desktop` : `${path.basename(process.execPath)}.desktop`
}

function showErrorMessage(message) {
  try { app.focus() } catch {}
  dialog.showErrorBox('Error launching app', message)
  process.exit(1)
}

async function loadApplicationPackage(packagePath) {
  // Mark the process as started from the default app, like stock Electron.
  if (!Object.prototype.hasOwnProperty.call(process, 'defaultApp')) {
    Object.defineProperty(process, 'defaultApp', {
      configurable: false,
      enumerable: true,
      value: true,
    })
  }
  try {
    packagePath = path.resolve(packagePath)
    const packageJsonPath = path.join(packagePath, 'package.json')
    let appPath = null
    if (fs.existsSync(packageJsonPath)) {
      let packageJson
      try {
        packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
      } catch (err) {
        showErrorMessage(`Unable to parse ${packageJsonPath}\n\n${err.message}`)
        return
      }
      if (packageJson.version) app.setVersion(String(packageJson.version))
      if (packageJson.productName) app.name = String(packageJson.productName)
      else if (packageJson.name) app.name = String(packageJson.name)
      if (typeof app.setDesktopName === 'function') {
        app.setDesktopName(packageJson.desktopName || defaultDesktopName(app.name))
      }
      if (packageJson.v8Flags) {
        require('node:v8').setFlagsFromString(String(packageJson.v8Flags))
      }
      appPath = packagePath
    }
    let filePath
    try {
      filePath = Module._resolveFilename(packagePath, null, true)
      app.setAppPath(appPath || path.dirname(filePath))
    } catch (err) {
      showErrorMessage(`Unable to find Electron app at ${packagePath}\n\n${err.message}`)
      return
    }
    await import(pathToFileURL(filePath).toString())
  } catch (err) {
    console.error('App threw an error during load')
    console.error(err && err.stack ? err.stack : err)
    throw err
  }
}

async function loadApplicationByURL(appUrl) {
  await app.whenReady()
  const win = new BrowserWindow({ width: 1024, height: 768 })
  win.loadURL(appUrl)
}

async function loadApplicationByFile(appPath) {
  await app.whenReady()
  const win = new BrowserWindow({ width: 1024, height: 768 })
  win.loadFile(appPath)
}

async function startRepl() {
  if (process.platform === 'win32') {
    console.error('Electron REPL not currently supported on Windows')
    process.exit(1)
  }
  // Keep alive without windows, like the stock REPL.
  app.on('window-all-closed', () => {})
  const { start } = await import('node:repl')
  const repl = start({ prompt: '> ' }).on('exit', () => process.exit(0))
  repl.context.electron = electron
  for (const api of Object.keys(electron)) {
    if (api in repl.context) continue
    repl.context[api] = electron[api]
  }
}

async function loadTarget(file) {
  // Drive paths start with a letter + colon too, so match the explicit
  // schemes Electron's default app supports instead of URL.canParse alone.
  const isUrl = /^(https?|file|chrome):/i.test(file)
  const extension = path.extname(file).toLowerCase()
  if (isUrl) {
    await loadApplicationByURL(file)
  } else if (extension === '.html' || extension === '.htm') {
    await loadApplicationByFile(path.resolve(file))
  } else {
    await loadApplicationPackage(file)
  }
}

function launcherCandidates() {
  return [
    path.join(treeRoot, 'arcode.exe'),
    path.join(treeRoot, 'arcode'),
    path.join(treeRoot, 'RUN-ARCODE.cmd'),
  ]
}

function fail(message, detail) {
  console.error(`${TAG} ${message}`)
  if (detail) console.error(`${TAG} ${detail}`)
  dialog.showErrorBox('Arcode', `${message}\n\n${detail || ''}`.trim())
  app.exit(1)
}

async function handOff() {
  const launcher = launcherCandidates().find((candidate) => {
    try {
      return fs.existsSync(candidate)
    } catch {
      return false
    }
  })

  if (!launcher) {
    fail(
      'Arcode launcher not found.',
      `Looked for arcode.exe / arcode in ${treeRoot}.\n\n` +
        'electron.exe is the runtime, not the app. Run arcode.exe from the ' +
        'folder that contains desktop-pkg, or reinstall.'
    )
    return
  }

  const isCmd = launcher.toLowerCase().endsWith('.cmd')
  const command = isCmd ? process.env.ComSpec || 'cmd.exe' : launcher
  const args = isCmd ? ['/c', launcher] : []

  console.log(`${TAG} handing off to ${launcher}`)
  try {
    const child = spawn(command, args, {
      cwd: treeRoot,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    })
    child.unref()
  } catch (err) {
    fail('Arcode failed to start.', err && err.stack ? err.stack : String(err))
    return
  }

  // The launcher owns the window from here. Exit without tearing down the
  // child: it was started detached.
  app.exit(0)
}

async function run() {
  const { option, nextArgIsRequire } = parseArgv(process.argv.slice(1))
  if (nextArgIsRequire) {
    console.error('Invalid Usage: --require [file]\n\n"file" is required')
    process.exit(1)
  }
  if (option.modules.length > 0) {
    Module._preloadModules(option.modules)
  }

  if (option.file && !option.webdriver) {
    await loadTarget(option.file)
    return
  }
  if (option.version) {
    console.log('v' + process.versions.electron)
    process.exit(0)
  }
  if (option.abi) {
    console.log(process.versions.modules)
    process.exit(0)
  }
  if (option.interactive) {
    await startRepl()
    return
  }

  // Bare launch: no app path on the command line.
  await app.whenReady()
  await handOff()
}

run().catch((err) => {
  console.error(`${TAG} failed to start: ${err && err.stack ? err.stack : err}`)
  try {
    dialog.showErrorBox('Arcode', String(err && err.stack ? err.stack : err))
  } catch {}
  app.exit(1)
})
