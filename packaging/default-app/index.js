// Arcode default app.
//
// Electron runs this file when the runtime is started without an app path —
// a double-click on electron.exe, or `electron` with no arguments. The stock
// Electron default app shows the "To run a local app, execute the following"
// welcome page, which reads as a broken install to anyone who finds the
// biggest binary in the folder first.
//
// This replacement hands control to the real entry point (arcode.exe on
// Windows, ./arcode on Linux) and exits, so the app comes up exactly as a
// normal launch: same argv, same environment, same single-instance lock.
'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { app, dialog } = require('electron')

const TAG = '[arcode-default-app]'
// __dirname is <tree>/electron/resources/default_app.asar
const treeRoot = path.resolve(__dirname, '..', '..', '..')

function candidates() {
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

function main() {
  const launcher = candidates().find((candidate) => {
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

app.whenReady().then(main)
