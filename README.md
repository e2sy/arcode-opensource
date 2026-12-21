# Arcode — Open Source

> **The gate-free, source-available release of the Arcode desktop workspace.**
> No license key. No activation server. No trial timer. Just run it.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](#license)
[![Platform: Windows x64](https://img.shields.io/badge/platform-Windows%20x64-0078D6.svg)](#quick-start)
[![Electron 44.9.1](https://img.shields.io/badge/Electron-44.9.1-47848F.svg)](https://www.electronjs.org/)
[![Release](https://img.shields.io/badge/version-2027.2.21.21--v2--beta-success.svg)](#downloads)

Arcode is a desktop coding workspace: an Electron shell around the open-source
OpenCode engine, packaged with a terminal/PTY stack, local tooling helpers, and
a bundled set of offline dependencies so it works on a clean Windows machine.

This repository is the **open-source release**. The licensed distribution that
shipped before this one was machine-locked behind an activation dialog and a
24-hour trial. This build removes that entire gate from the application bundle.

---

## Highlights

- **No license gate.** The startup gate and the license IPC handlers are
  disabled in the shipped main bundle; the app never contacts a licensing
  service, never asks for a key, and never expires.
- **Readable source included.** `src/desktop` carries the full Electron main,
  preload and renderer code as shipped. The only binary without source is the
  upstream compiled CLI engine (OpenCode, MIT) and the small `.NET` launcher.
- **Portable runtime.** `app/` is a complete runnable Windows x64 tree — copy
  it anywhere, no installation needed.
- **Installer + portable zip.** Both are produced by the scripts in this repo
  and published in `release/`.
- **No secrets in the repository.** No signing keys, no license database, no
  customer records.

## Quick start

Portable (recommended):

```powershell
.\app\arcode.exe
```

Installed copy:

```powershell
.\release\arcode-opensource-setup.exe
```

Both launch the workspace directly. There is no activation dialog and no key
field. Once the window opens you are in.

Verify the build yourself:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1
```

## Downloads

Artifacts are built locally into `release/` and are attached to GitHub Releases
(they are intentionally excluded from git history — see *Repository layout*).

| Artifact | Path | Notes |
| --- | --- | --- |
| Windows installer | `release/arcode-opensource-setup.exe` | x64, per-user install, no admin rights |
| Portable ZIP | `release/arcode-opensource-2027.2.21.21-v2-beta-win-x64.zip` | Extract and run `arcode.exe` |
| Checksums | `release/SHA256SUMS.txt` | SHA-256 for everything above |

## Repository layout

```
arcode-opensource/
├─ app/                     Portable Windows x64 build (run arcode.exe) — git-ignored
├─ src/
│  └─ desktop/              Readable application source (package.json, out/main, out/preload, out/renderer, resources)
├─ scripts/
│  ├─ apply-opensource-patch.mjs   Deterministic gate-removal patch (idempotent)
│  ├─ build.ps1                    Stage src -> app, patch, verify, installer, archive
│  ├─ verify.ps1                   Full runtime + source verification
│  └─ package-release.ps1          Build portable zip + SHA256SUMS
├─ installer/
│  └─ arcode-opensource.iss Inno Setup script for the installer
├─ docs/
│  ├─ ARCHITECTURE.md       How the desktop shell, launcher and engine fit together
│  ├─ BUILDING.md           Prerequisites and build commands
│  ├─ PATCHING.md           Exactly what the open-source patch changes and why
│  └─ RELEASING.md          Publishing to GitHub + attaching release binaries
├─ release/                 Built installer, portable zip, checksums
├─ .github/workflows/ci.yml Source sanity checks on every push
├─ README.md
├─ LICENSE
├─ CONTRIBUTING.md
├─ CODE_OF_CONDUCT.md
├─ SECURITY.md
├─ CHANGELOG.md
└─ THIRD_PARTY_NOTICES.md
```

### Why `app/` and `release/` are git-ignored

GitHub rejects files larger than 100 MB. The runtime ships three binaries above
that limit (`electron.exe` ~235 MB, `opencode-cli.exe` ~258 MB, `freebuff.exe`
~127 MB). Those live in GitHub Releases as the installer and portable ZIP; the
git repository tracks every readable source file, script, and doc.

## What changed in this release

Full details are in [`docs/PATCHING.md`](docs/PATCHING.md). At a glance:

| Before (licensed build) | After (this release) |
| --- | --- |
| Startup called the gate: required a cached key or showed an activation dialog | `Wt()` returns immediately — no check, no dialog, no heartbeat, no quit path |
| License IPC handlers (`license-status`, `license-activate`, `license-trial`, …) registered on launch | Registration skipped — the handlers are never bound |
| Private-build behaviour depended on the version starting with `2027.` | Version checks folded into unconditional flags |
| Public build had an obfuscated main bundle and an Ed25519/HWID scheme | No obfuscation, no embedded public key, no cache salt, no license server |

The dormant licensing module still exists inside the bundled JS as dead code,
but no code path reaches it. `scripts/verify.ps1` asserts the gate entry points
are unreachable.

## Building from source

Requires Windows 10/11 x64, Node.js 22+, PowerShell 5.1+, and (optionally)
[Inno Setup 6](https://jrsoftware.org/isinfo.php) for the installer.

```powershell
# 1. Re-apply the open-source patch to app/ (idempotent) and verify
node scripts\apply-opensource-patch.mjs app
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1

# 2. Stage src/desktop -> app/desktop-pkg, patch, verify, build installer + zip
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1

# 3. Only the portable archive + checksums
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

Scripts are safe to re-run. The patcher refuses to run if its expected anchors
are missing, so a bundle change cannot silently reintroduce the gate.

## Tech stack

- **Shell:** Electron 44.9.1 (Chromium), ESM main process, preload bridge.
- **Engine:** bundled OpenCode CLI (`opencode-cli.exe`) plus `freebuff`,
  `rg.exe` and `tree-sitter.wasm`.
- **Offline helpers:** Tor (`deps/tor`), WireProxy (`deps/wireproxy`),
  curl-impersonate (`deps/impersonate`).
- **Launcher:** small .NET Win32 shim (`arcode.exe`) that starts Electron
  against `desktop-pkg`.
- **Packaging:** Inno Setup 6 (installer), `tar.exe` zip writer (portable zip).

## Contributing

Issues and pull requests are welcome. Read
[`CONTRIBUTING.md`](CONTRIBUTING.md) first. In short: keep `scripts/verify.ps1`
green, do not reintroduce gating, and do not commit private keys or license
data.

## License

MIT — see [`LICENSE`](LICENSE). Bundled third-party components remain under
their own licenses; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
