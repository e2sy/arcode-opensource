'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { app, clipboard, dialog, shell } = require('electron')
const { detectTorInstall, findProgram } = require('../tor-install.cjs')

app.disableHardwareAcceleration()

function markerPath() {
  if (process.env.ARCODE_TOR_PROMPT_MARKER) return process.env.ARCODE_TOR_PROMPT_MARKER
  const configHome = process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || '', '.config')
  return path.join(configHome, 'arcode', 'no-tor-prompt')
}

function rememberSkip() {
  try {
    fs.mkdirSync(path.dirname(markerPath()), { recursive: true })
    fs.writeFileSync(markerPath(), '1\n')
  } catch {}
}

function runInstall(plan) {
  const pkexec = findProgram('pkexec')
  if (!pkexec) {
    return { ok: false, message: `Automatic install needs pkexec (PolicyKit). Run this command in a terminal:\n${plan.command}` }
  }
  const result = spawnSync(pkexec, [plan.autoInstall.program, ...plan.autoInstall.args], {
    encoding: 'utf8',
    timeout: 300000,
  })
  if (result.error) return { ok: false, message: result.error.message }
  if (result.status !== 0) {
    const output = String(result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(-3).join('\n')
    return { ok: false, message: output || `Installer exited with code ${result.status}.` }
  }
  const installed = findProgram('tor') || fs.existsSync('/usr/bin/tor')
  return {
    ok: true,
    message: installed ? 'Tor was installed. Restart Arcode to use it.' : 'Install finished, but tor was not found on PATH. Check your PATH or reinstall Tor.',
  }
}

async function main() {
  const plan = detectTorInstall()
  const lines = ['Tor is not installed. Install it to use IP rotation in Arcode.', '', `Detected: ${plan.distro}`]
  if (plan.command) lines.push(`Command: ${plan.command}`)
  if (plan.note) lines.push(plan.note)
  if (plan.autoInstall) lines.push('', 'Install Tor will ask for administrator approval.')

  const buttons = plan.autoInstall
    ? ['Install Tor', 'Copy command', 'Not now']
    : plan.command
      ? ['Copy command', 'Open install guide', 'Not now']
      : ['Open install guide', 'Not now']
  const result = await dialog.showMessageBox({
    type: 'question',
    title: 'Install Tor?',
    message: 'Install Tor for better usability?',
    detail: lines.join('\n'),
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    checkboxLabel: "Don't ask again",
    checkboxChecked: false,
    noLink: true,
  })
  if (result.checkboxChecked) rememberSkip()

  const choice = buttons[result.response]
  if (choice === 'Install Tor') {
    const outcome = runInstall(plan)
    if (outcome.ok) {
      await dialog.showMessageBox({ type: 'info', title: 'Tor Installed', message: outcome.message, buttons: ['OK'] })
    } else {
      const detail = `${outcome.message}${plan.command ? `\n\nCommand: ${plan.command}` : ''}`
      const failButtons = plan.command ? ['Copy command', 'Close'] : ['Close']
      const failure = await dialog.showMessageBox({
        type: 'error',
        title: 'Tor Install Failed',
        message: 'Tor was not installed automatically',
        detail,
        buttons: failButtons,
        defaultId: 0,
        cancelId: failButtons.length - 1,
        noLink: true,
      })
      if (plan.command && failure.response === 0) clipboard.writeText(plan.command)
    }
  } else if (choice === 'Copy command') {
    clipboard.writeText(plan.command)
    await dialog.showMessageBox({ type: 'info', title: 'Command Copied', message: 'Tor install command copied to the clipboard', detail: plan.command, buttons: ['OK'] })
  } else if (choice === 'Open install guide') {
    await shell.openExternal(plan.guide)
  }
}

app.whenReady().then(main).then(
  () => app.exit(0),
  (err) => {
    console.error('tor-prompt:', err?.message || err)
    app.exit(0)
  },
)
