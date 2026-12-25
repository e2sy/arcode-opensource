'use strict'

const fs = require('node:fs')
const path = require('node:path')

const GUIDE_URL = 'https://www.torproject.org/download/'

const MANAGERS = {
  apt: { command: 'sudo apt install -y tor', program: 'apt-get', args: ['install', '-y', 'tor'] },
  dnf: { command: 'sudo dnf install -y tor', program: 'dnf', args: ['install', '-y', 'tor'] },
  pacman: { command: 'sudo pacman -S --noconfirm tor', program: 'pacman', args: ['-S', '--noconfirm', 'tor'] },
  zypper: { command: 'sudo zypper --non-interactive install tor', program: 'zypper', args: ['--non-interactive', 'install', 'tor'] },
  apk: { command: 'sudo apk add tor', program: 'apk', args: ['add', 'tor'] },
  xbps: { command: 'sudo xbps-install -y tor', program: 'xbps-install', args: ['-y', 'tor'] },
  eopkg: { command: 'sudo eopkg install -y tor', program: 'eopkg', args: ['install', '-y', 'tor'] },
  emerge: { command: 'sudo emerge net-vpn/tor' },
  nix: { note: 'NixOS: set services.tor.enable = true; in configuration.nix and rebuild.' },
}

const DISTRO_MANAGERS = {
  ubuntu: 'apt',
  debian: 'apt',
  linuxmint: 'apt',
  pop: 'apt',
  elementary: 'apt',
  zorin: 'apt',
  kali: 'apt',
  raspbian: 'apt',
  fedora: 'dnf',
  rhel: 'dnf',
  centos: 'dnf',
  rocky: 'dnf',
  almalinux: 'dnf',
  ol: 'dnf',
  nobara: 'dnf',
  arch: 'pacman',
  endeavouros: 'pacman',
  manjaro: 'pacman',
  garuda: 'pacman',
  cachyos: 'pacman',
  opensuse: 'zypper',
  'opensuse-leap': 'zypper',
  'opensuse-tumbleweed': 'zypper',
  sles: 'zypper',
  sled: 'zypper',
  alpine: 'apk',
  void: 'xbps',
  solus: 'eopkg',
  gentoo: 'emerge',
  nixos: 'nix',
}

const FALLBACK_ORDER = ['apt', 'dnf', 'pacman', 'zypper', 'apk', 'xbps', 'eopkg']

function parseOsRelease(text) {
  const out = {}
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2 && ((value[0] === '"' && value.at(-1) === '"') || (value[0] === "'" && value.at(-1) === "'"))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

function readOsRelease() {
  try {
    return fs.readFileSync('/etc/os-release', 'utf8')
  } catch {
    return ''
  }
}

function findProgram(name) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    try {
      if (fs.statSync(candidate).isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      }
    } catch {}
  }
  return null
}

function detectTorInstall(options = {}) {
  const os = options.osRelease ?? parseOsRelease(options.osReleaseText ?? readOsRelease())
  const find = options.findProgram ?? findProgram
  const id = String(os.ID || '').toLowerCase()
  const likes = String(os.ID_LIKE || '').toLowerCase().split(/\s+/).filter(Boolean)
  let manager = DISTRO_MANAGERS[id] || likes.map((token) => DISTRO_MANAGERS[token]).find(Boolean) || null
  if (!manager) {
    manager = FALLBACK_ORDER.find((key) => {
      const program = MANAGERS[key].program
      return program && find(program)
    }) || null
  }
  const spec = manager ? MANAGERS[manager] : null
  const program = spec?.program ? find(spec.program) : null
  return {
    distro: os.PRETTY_NAME || os.NAME || 'Linux',
    id,
    manager,
    command: spec?.command ?? null,
    autoInstall: program ? { program, args: [...spec.args] } : null,
    guide: GUIDE_URL,
    note: spec?.note ?? (!spec ? 'Install Tor with your distribution package manager, then restart Arcode.' : null),
  }
}

module.exports = { GUIDE_URL, parseOsRelease, findProgram, detectTorInstall }
