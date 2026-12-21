<div align="center">

# Arcode

**A desktop coding workspace for Windows — now fully open source.**

No license key. No activation server. No trial timer. Download, run, read the code.

[![License: MIT](https://img.shields.io/github/license/e2sy/arcode-opensource?color=blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/e2sy/arcode-opensource?label=release&color=success)](https://github.com/e2sy/arcode-opensource/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D6)](#system-requirements)
[![Electron](https://img.shields.io/badge/Electron-44.9.1-47848F)](https://www.electronjs.org/)
[![CI](https://img.shields.io/github/actions/workflow/status/e2sy/arcode-opensource/ci.yml?label=ci)](https://github.com/e2sy/arcode-opensource/actions/workflows/ci.yml)
[![Downloads](https://img.shields.io/github/downloads/e2sy/arcode-opensource/total?color=brightgreen)](https://github.com/e2sy/arcode-opensource/releases)

[Download](#download) · [Quick start](#quick-start) · [What changed](#what-changed) · [Build from source](#build-from-source) · [FAQ](docs/FAQ.md)

</div>

---

## What is this?

Arcode is a Windows desktop application for working with code and AI-assisted
sessions. It is an Electron shell around the open-source
[OpenCode](https://github.com/sst/opencode) engine, packaged with a terminal
(PTY) stack, document previews, offline helpers, and a bundled CLI so it runs on
a clean machine without extra setup.

Earlier builds of Arcode were distributed privately: machine-locked behind an
activation dialog, a hardware-bound token, and a 24-hour trial. **This
repository is the open-source release.** The gate is gone from the shipped
bundle, the source is readable, and the build is reproducible with the scripts
in this repo.

| | Licensed build (before) | This release (now) |
| --- | --- | --- |
| Activation | Key or 24-hour trial, HWID-bound | None — the app opens straight to the workspace |
| Licensing service | Required at startup, with heartbeat | Never contacted |
| Source | Public build obfuscated | Readable bundle in `src/desktop` |
| Keys in tree | Ed25519 keypair + license DB on the build box | None |
| Installer | Gated installer | Standard per-user installer, no admin |

## Download

Get the latest build from
**[Releases →](https://github.com/e2sy/arcode-opensource/releases/latest)**

| Artifact | Size | Use it if |
| --- | --- | --- |
| `arcode-opensource-setup.exe` | ~289 MB | You want a normal install into `%LOCALAPPDATA%\Programs\Arcode`, with Start-menu entry and uninstaller |
| `arcode-opensource-2027.2.21.21-v2-beta-win-x64.zip` | ~392 MB | You want a portable copy — extract anywhere and run `arcode.exe` |
| `SHA256SUMS.txt` | < 1 KB | You want to verify the download |

Verify a download:

```powershell
Get-FileHash .\arcode-opensource-setup.exe -Algorithm SHA256
# compare against SHA256SUMS.txt
```

> Windows SmartScreen may warn because the binaries are unsigned. That is
> expected for an independent open-source build; the checksums let you confirm
> the file is the one published here.

## Quick start

**Portable**

```powershell
Expand-Archive .\arcode-opensource-2027.2.21.21-v2-beta-win-x64.zip -DestinationPath .\arcode
.\arcode\arcode.exe
```

**Installed**

```powershell
.\arcode-opensource-setup.exe
```

Either way you land in the workspace. There is no activation window, no key
field, and no expiry.

## System requirements

- Windows 10 or 11, x64
- ~1.2 GB free disk after install
- 8 GB RAM recommended (Electron + engine + language tooling)
- No Node.js required to run; Node.js 22+ is required only to build

## What changed

The licensed build placed its gate in the Electron main bundle. This release
neutralises it at the entry points and removes the build-time licensing
machinery. The exact anchors and replacements are documented in
[`docs/PATCHING.md`](docs/PATCHING.md).

```js
// Before — ran on app.whenReady(), blocked the window until licensed
async function Wt(e={}){if(v.getVersion().startsWith(`2027.`)||!Fe())return;
  /* license status -> activation dialog -> heartbeat -> quit on cancel */
  ...
}

// After — returns immediately, body unreachable
async function Wt(e={}){return;/* arcode-open-source: no license gate */
```

Also removed or folded:

- License IPC handler registration (`license-status`, `license-activate`,
  `license-trial`, `license-manage-open`, `license-full-key`, …) is skipped.
- The three remaining `2027.x`-version behaviour branches become
  unconditional — the app no longer depends on its version string.
- No obfuscated bundle, no embedded public key, no cache salt, no license
  server code, no license database, no test TLS material.

The dormant licensing class remains in the bundle as unreachable dead code;
`scripts/verify.ps1` asserts no code path reaches it.

## Verify it yourself

```powershell
# verify the runtime and source trees
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1

# repo health: links, required files, secrets, sizes, gate state
node scripts\check-repo.mjs

# patch tool self-check: exit 0 when the bundle is already gate-free
node scripts\apply-opensource-patch.mjs src\desktop --check
```

```
== Bundle gate state
  [ok]   app bundle: startup gate returns immediately
  [ok]   app bundle: open-source marker present
  [ok]   app bundle: no version-locked 2027.x checks
  [ok]   app bundle: gate body unreachable
  [ok]   app bundle: Wt() body remains scoped
  [ok]   app bundle: node --check passed
== No secrets or license-server material
  [ok]   no private keys, issued licenses, or license caches in tree
== Runtime payload
  [ok]   present: app\desktop-pkg\resources\opencode-cli.exe
  ...
== CLI integrity hash
  [ok]   opencode-cli.exe sha256 matches .hash
== Source tree parity
  [ok]   app and src main bundles are identical
OPEN-SOURCE VERIFY: PASS
```

## Repository layout

```
arcode-opensource/
├─ src/desktop/          Readable application source
│  ├─ package.json       Electron entry point declaration
│  ├─ out/main/          Main-process bundle (window, IPC, PTY, themes, updater)
│  ├─ out/preload/       contextBridge preload
│  ├─ out/renderer/      SPA: HTML, JS chunks, CSS, fonts, wasm previews
│  └─ resources/         CLI engine binary + integrity hash + icons
├─ app/                  Staged portable runtime (git-ignored, see below)
├─ scripts/
│  ├─ apply-opensource-patch.mjs   Deterministic gate removal (--check, --dry-run, --json)
│  ├─ check-repo.mjs               Repo health checks (links, secrets, sizes, gate state)
│  ├─ inventory.mjs                Source inventory (counts, sizes, largest files)
│  ├─ verify.ps1                   Gate/secret/payload verification
│  ├─ build.ps1                    Stage → patch → verify → installer → archive
│  └─ package-release.ps1          Portable zip + SHA256SUMS.txt
├─ installer/            Inno Setup script
├─ docs/                 Architecture, building, patching, security model, source map, FAQ, troubleshooting, releasing
├─ release/              Built installer, zip, checksums (binaries git-ignored)
├─ .github/              CI workflow, issue/PR templates
├─ CONTRIBUTORS.md       Maintainer and contributor list
└─ CITATION.cff          Citation metadata
```

### Why `app/` and the release binaries are not in git

Three shipped binaries exceed GitHub's 100 MB per-file limit:

| File | Size |
| --- | --- |
| `app/electron/electron.exe` | ~235 MB |
| `app/desktop-pkg/resources/opencode-cli.exe` | ~258 MB |
| `app/freebuff/freebuff.exe` | ~127 MB |

They are distributed through GitHub Releases instead. The git repository tracks
every readable source file, script, installer definition, and doc — about
3,600 files, ~94 MB.

## Build from source

Requirements: Windows 10/11 x64, Node.js 22+, PowerShell 5.1+, and optionally
[Inno Setup 6](https://jrsoftware.org/isinfo.php) for the installer.

```powershell
git clone https://github.com/e2sy/arcode-opensource.git
cd arcode-opensource

# 1. Reconstruct the runtime from the release archive (app/ is not in git)
#    Download the portable zip from Releases and extract it into app/.

# 2. Apply the gate-removal patch (idempotent) and verify
node scripts\apply-opensource-patch.mjs app
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1

# 3. Full build: stage src -> app, patch, verify, installer, portable zip
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1

# 4. Or just the portable archive + checksums
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

Full details, flags, and troubleshooting: [`docs/BUILDING.md`](docs/BUILDING.md).

## Tech stack

| Layer | What it is |
| --- | --- |
| Shell | Electron 44.9.1 (Chromium), ESM main process, `contextBridge` preload |
| UI | Single-page renderer bundle, custom theme system, bundled fonts |
| Engine | `opencode-cli.exe` (OpenCode, MIT) with integrity hash check |
| Terminal | `@lydell/node-pty` PTY service |
| Search/parse | `freebuff.exe`, `rg.exe`, `tree-sitter.wasm` |
| Offline helpers | Tor (`deps/tor`), WireProxy, curl-impersonate |
| Previews | WebAssembly document engines for DOCX/PPTX/XLSX |
| Launcher | Small .NET Win32 shim (`arcode.exe`) |
| Packaging | Inno Setup 6 + Windows `tar.exe` |

Deeper detail: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), and the full
file map in [`docs/SOURCE-MAP.md`](docs/SOURCE-MAP.md).

## FAQ

More questions in [`docs/FAQ.md`](docs/FAQ.md). Troubleshooting in
[`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md). Security model in
[`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md).

**Do I need a license key?**
No. There is no key, no activation, no trial, and no phone-home.

**Will it stop working after some time?**
No. The trial/expiry code path is unreachable.

**Is this the same app as the paid build?**
Same application, same features, with the gate removed and the source included.

**Why is the main bundle minified?**
It is the shipped Rolldown output, kept byte-identical to the released build so
the patch stays verifiable. It is readable and diffable; it is not obfuscated.

**Can I rebuild the engine binary myself?**
`opencode-cli.exe` is the upstream OpenCode CLI (MIT). Building it from upstream
source is supported by that project; this repo ships the prebuilt engine plus
its SHA-256 for verification.

**Does the app phone home?**
The licensing service is gone. The app still has its normal update check and any
network calls the engine makes for the features you use.

**Can I contribute?**
Yes — see [`CONTRIBUTING.md`](CONTRIBUTING.md). Keep `scripts/verify.ps1` green.

## Contributing

- Bug reports and feature ideas: open an issue using the templates in `.github/ISSUE_TEMPLATE/`.
- Pull requests: one topic each; the PR template asks for the verification output.
- Security issues: private advisory, see [`SECURITY.md`](SECURITY.md).
- Maintainer and contributor list: [`CONTRIBUTORS.md`](CONTRIBUTORS.md).

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) and
[`CONTRIBUTING.md`](CONTRIBUTING.md) first.

## License

Released under the [MIT License](LICENSE). Bundled third-party components keep
their own licenses — see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and
the in-app notices.

Arcode is an independent distribution built on the open-source OpenCode project.
It is not affiliated with or endorsed by the upstream maintainers.

---

<div align="center">
<sub>Built with Electron. Shipped without a gate.</sub>
</div>
