<div align="center">

<img src="docs/assets/makima.jpg" alt="Arcode's house tater" width="260" />

# ARCODE

### The workspace that got out of the locked drawer.

**No license. No activation. No trial timer. No phone-home.**

One download. One launch. Straight to the bench.

[![License: MIT](https://img.shields.io/github/license/e2sy/arcode-opensource?color=blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/e2sy/arcode-opensource?label=release&color=success)](https://github.com/e2sy/arcode-opensource/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20Linux%20x64-0078D6)](#system-requirements)
[![Electron](https://img.shields.io/badge/Electron-44.9.1-47848F)](https://www.electronjs.org/)
[![CI](https://img.shields.io/github/actions/workflow/status/e2sy/arcode-opensource/ci.yml?label=ci)](https://github.com/e2sy/arcode-opensource/actions/workflows/ci.yml)
[![Downloads](https://img.shields.io/github/downloads/e2sy/arcode-opensource/total?color=brightgreen)](https://github.com/e2sy/arcode-opensource/releases)

**[Download](#download)** · **[Quick start](#quick-start)** · **[The glow-up](#the-glow-up)** · **[Build it](#build-from-source)** · **[FAQ](docs/FAQ.md)**

<sub>*She watches the gate. She does not let it back in.*</sub>

</div>

---

## What is this?

Arcode is a desktop workspace for code and AI sessions, on **Windows and
Linux**. It is an Electron shell wrapped around the open-source
[OpenCode](https://github.com/sst/opencode) engine — bundled with a PTY,
document previews, offline helpers, and its own CLI, so it runs cold on a clean
machine.

Earlier builds were private: hardware-locked, activation-gated, 24-hour trial.
**This repo is the unshackled release.** Gate gone, source readable, build
reproducible.

| | Back then | Right now |
| --- | --- | --- |
| Activation | Key or 24h trial, HWID-bound | None — the window opens |
| Licensing service | Required at startup + heartbeat | Never contacted |
| Source | Obfuscated public bundle | Readable in `src/desktop` |
| Keys in tree | Ed25519 pair + license DB | None |
| Installer | Gated | Plain per-user installer, no admin |
| Shield / egress | 404 on a wrong-prefix engine | Self-healing prefix fallback |

## Download

Grab a build from **[Releases](https://github.com/e2sy/arcode-opensource/releases/latest)**.

| Artifact | Size | Reach for it when |
| --- | --- | --- |
| `arcode-opensource-setup.exe` | ~289 MB | You want a normal install into `%LOCALAPPDATA%\Programs\Arcode`, Start-menu entry, uninstaller |
| `arcode-opensource-2027.2.21.21-v2-beta-win-x64.zip` | ~392 MB | You want portable — extract anywhere, run `arcode.exe` |
| `arcode-opensource-2027.2.21.21-v2-beta-linux-x64.tar.gz` | ~300 MB | You are on Linux, extract anywhere and run `./arcode` |
| `arcode-opensource-2027.2.21.21-v2-beta-linux-x64.deb` | ~300 MB | You want a system install to `/opt/arcode` |
| `SHA256SUMS.txt` | < 1 KB | You want to check the bytes before you trust them |

```powershell
Get-FileHash .\arcode-opensource-setup.exe -Algorithm SHA256
# compare with SHA256SUMS.txt
```

> SmartScreen may bark — the binaries are unsigned. That is normal for an
> independent build. The checksums are the truth.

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

Either way: workspace, no key field, no countdown.

**Linux**

```bash
mkdir -p ~/.local/lib
tar -xzf arcode-opensource-2027.2.21.21-v2-beta-linux-x64.tar.gz -C ~/.local/lib/arcode
~/.local/lib/arcode/arcode
```

No root, no `.deb` needed. For a menu entry, icons and a `PATH` symlink:

```bash
bash installer/linux/install.sh --from ~/.local/lib/arcode
```

The installer also resolves the engine binary into the tree. If a tree was
built before the engine step existed and sessions fail with
`spawn .../opencode-cli ENOENT`, repair it in place:

```bash
node scripts/fetch-engine.mjs --target ~/.local/lib/arcode/desktop-pkg/resources
```

Full details: [docs/INSTALL-LINUX.md](docs/INSTALL-LINUX.md).

## System requirements

- Windows 10 or 11, x64
- Linux x64 or arm64, glibc distro (X11 or Wayland)
- ~1.2 GB free after install (the engine is ~215 MB unpacked)
- 8 GB RAM recommended
- No Node.js to run; Node 22+ only to build

## The glow-up

The old gate lived in the Electron main bundle. We cut it at the entry points
and folded the version-locked branches into constants. Exact anchors in
[`docs/PATCHING.md`](docs/PATCHING.md).

```js
// Before — ran on app.whenReady(), blocked the window until licensed
async function Wt(e={}){if(v.getVersion().startsWith(`2027.`)||!Fe())return;
  /* status -> activation dialog -> heartbeat -> quit on cancel */
  ...
}

// After — returns immediately. Body unreachable.
async function Wt(e={}){return;/* arcode-open-source: no license gate */
```

Also dropped or folded:

- License IPC registration (`license-status`, `license-activate`, `license-trial`, …) — skipped.
- The three `2027.x` behaviour branches — unconditional. The app no longer
  reads its own version string to decide what it is.
- No obfuscation, no embedded key, no cache salt, no license server, no DB, no
  test TLS material.

The dormant license class is still in the bundle as dead code. Nothing reaches
it; `scripts/verify.ps1` proves that.

### The 404 that got served

The Shield dialog used to die on `HTTP 404` when the running engine answered to
the legacy `/_olliecode/*` prefix instead of `/_arcodeapp/*`. The engine was
fine; the renderer had no plan B.

Now the fetch helper normalises the base URL to its origin and retries the
alternate prefix on an empty 404. One failed hop, one clean retry, no dialog
full of red.

## Verify it yourself

```powershell
# runtime + source tree
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1

# repo health: links, files, secrets, sizes, gate state, egress fallback
node scripts\check-repo.mjs

# patcher self-check — 0 when already gate-free
node scripts\apply-opensource-patch.mjs src\desktop --check
```

```
== Bundle gate state
  [ok]   app bundle: startup gate returns immediately
  [ok]   src bundle: open-source marker present
== No secrets or license-server material
  [ok]   no private keys, issued licenses, or license caches in tree
== Egress route parity
  [ok]   renderer calls /_arcodeapp/*
  [ok]   renderer retries alternate egress prefix on 404
  [ok]   engine serves all 13 /_arcodeapp/* routes
== Source tree parity
  [ok]   app and src main bundles are identical
OPEN-SOURCE VERIFY: PASS
```

Linux has the same checks with the Linux layout on top:

```bash
bash scripts/verify-linux.sh                              # source tree
bash scripts/verify-linux.sh --app build/linux/arcode     # staged tree
node scripts/check-repo.mjs
```

```
== Bundle gate state
  [ok]   src bundle: startup gate returns immediately
  [ok]   src bundle: node --check passed
== Runtime payload
  [ok]   present: desktop-pkg/resources/opencode-cli.version
== Executable bits
  [ok]   executable: arcode
  [ok]   executable: electron/electron
== Launcher syntax
  [ok]   launcher parses under sh
== Engine integrity
  [ok]   opencode-cli sha256 matches .hash (aab0a58cd7fc5a1f...)
  [ok]   engine version recorded: 1.19.6
== Desktop integration
  [ok]   AppStream id matches desktop file
LINUX VERIFY: PASS
```

## Repository layout

```
arcode-opensource/
├─ src/desktop/          Readable application source
│  ├─ package.json       Electron entry declaration
│  ├─ out/main/          Main bundle (window, IPC, PTY, themes, updater)
│  ├─ out/preload/       contextBridge preload
│  ├─ out/renderer/      SPA: HTML, JS chunks, CSS, fonts, wasm previews
│  └─ resources/         CLI engine + integrity hash + icons
├─ docs/assets/          Artwork used by this README
├─ app/                  Staged portable runtime (git-ignored)
├─ scripts/
│  ├─ apply-opensource-patch.mjs   Deterministic gate removal
│  ├─ check-repo.mjs               Repo health + egress parity/fallback
│  ├─ inventory.mjs                Source inventory
│  ├─ verify.ps1                   Gate/secret/payload/route verification
│  ├─ build.ps1                    stage → patch → verify → installer → zip
│  ├─ package-release.ps1          Portable zip + SHA256SUMS.txt
│  ├─ build-linux.sh               stage → deps → engine → patch → verify
│  ├─ verify-linux.sh              Linux tree: gate, bits, engine hash, desktop entry
│  ├─ package-release-linux.sh     tar.gz / deb / AppImage + merged checksums
│  └─ fetch-engine.mjs             Resolve the Linux engine binary (vendor, npm, GitHub)
├─ launcher/linux/       POSIX sh launcher (sandbox, Wayland, engine seed)
├─ installer/            Inno Setup definition + installer/linux (install.sh, .desktop)
├─ docs/                 Architecture, building, patching, security, FAQ, troubleshooting
├─ release/              Built installer, zip, checksums (binaries git-ignored)
└─ .github/              CI workflow, issue/PR templates
```

### Why the big binaries are not in git

Three files bust GitHub's 100 MB ceiling:

| File | Size |
| --- | --- |
| `app/electron/electron.exe` | ~235 MB |
| `app/desktop-pkg/resources/opencode-cli.exe` | ~258 MB |
| `app/freebuff/freebuff.exe` | ~127 MB |

They ship through Releases. Git tracks the readable parts — ~3,600 files,
~94 MB of actual source.

## Build from source

Windows 10/11 x64, Node.js 22+, PowerShell 5.1+, optionally
[Inno Setup 6](https://jrsoftware.org/isinfo.php) for the installer.

```powershell
git clone https://github.com/e2sy/arcode-opensource.git
cd arcode-opensource

# 1. app/ is not in git — extract the portable zip from Releases into app/

# 2. Patch + verify
node scripts\apply-opensource-patch.mjs app
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1

# 3. Full build
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1

# 4. Or just the archive + checksums
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

Details and flags: [`docs/BUILDING.md`](docs/BUILDING.md).

**Linux** — any glibc distro, Node.js 22+, `tar`, `curl`, `unzip` (or
`python3`), and build tools for the native PTY module:

```bash
git clone https://github.com/e2sy/arcode-opensource.git
cd arcode-opensource

# 1. Stage + resolve the engine + dependencies + patch + verify
bash scripts/build-linux.sh

# 2. Run it
./build/linux/arcode/arcode

# 3. Or install to ~/.local (menu entry, icons, PATH symlink)
bash installer/linux/install.sh --from build/linux/arcode

# 4. Package a release artifact
bash scripts/package-release-linux.sh --deb
```

`build-linux.sh` downloads Electron 44.9.1 and the engine
(`opencode-linux-<arch>` from npm, integrity checked), so the first build needs
network access. Offline: put Electron in `vendor/electron/` and a Linux engine
at `vendor/opencode-cli-linux-<arch>`. Details and flags:
[`docs/BUILDING-LINUX.md`](docs/BUILDING-LINUX.md).

## Tech stack

| Layer | What it is |
| --- | --- |
| Shell | Electron 44.9.1 (Chromium), ESM main, `contextBridge` preload |
| UI | SPA bundle, custom themes, bundled fonts |
| Engine | `opencode-cli.exe` (OpenCode, MIT) with SHA-256 check |
| Terminal | `@lydell/node-pty` PTY service |
| Search | `freebuff.exe`, `rg.exe`, `tree-sitter.wasm` |
| Offline helpers | Tor, WireProxy, curl-impersonate |
| Previews | WebAssembly DOCX / PPTX / XLSX engines |
| Launcher | Small .NET Win32 shim (`arcode.exe`) / POSIX `sh` script (`launcher/linux/arcode`) |
| Packaging | Inno Setup 6 + Windows `tar.exe` / `tar` + optional `dpkg-deb` and `appimagetool` |
| Engine (Linux) | `opencode-cli` from `opencode-linux-<arch>` (npm), SHA-256 checked |

More: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and
[`docs/SOURCE-MAP.md`](docs/SOURCE-MAP.md).

## FAQ

Full set in [`docs/FAQ.md`](docs/FAQ.md). Troubleshooting in
[`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md). Security model in
[`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md).

**Do I need a key?** No. No key, no activation, no trial, no phone-home.

**Will it expire?** No. The expiry path is unreachable.

**Same app as the paid one?** Same app, gate removed, source included.

**Why is the main bundle minified?** It is the shipped Rolldown output, kept
byte-identical to the release so the patch stays verifiable. Readable, diffable,
not obfuscated.

**Can I build the engine?** `opencode-cli.exe` is upstream OpenCode (MIT).
Upstream supports building it; this repo ships the prebuilt binary plus its hash.

**Does it phone home?** The licensing service is gone. Normal update checks and
engine feature calls remain.

**Can I contribute?** Yes — [`CONTRIBUTING.md`](CONTRIBUTING.md). Keep verify green.

**Does it run on Linux?** Yes — x64 and arm64, glibc distros, X11 or Wayland.
Portable tarball, `.deb`, AppImage, and a rootless installer are built by
`scripts/build-linux.sh` + `scripts/package-release-linux.sh`. See
[`docs/INSTALL-LINUX.md`](docs/INSTALL-LINUX.md). The Windows-only pieces
(`deps/`, `freebuff/`) are not in the Linux tree; the engine, PTY, previews,
themes and CLI are.

**Linux fails with `spawn .../opencode-cli ENOENT`?** The engine binary was not
staged. Run `node scripts/fetch-engine.mjs --target <tree>/desktop-pkg/resources`,
or rebuild with `scripts/build-linux.sh`. Fixed in issue #3.

**Linux says `Server process exited with code 1` and prints CLI help?** The tree
carries the npm engine, which has plain `serve` and no `--service` flag, while
the shell's service client asks for the fork contract. The patcher detects that
and installs `packaging/stock-engine-service.js` in place of the service chunk:

```bash
node scripts/apply-opensource-patch.mjs ~/.local/lib/arcode
bash scripts/verify-linux.sh --app ~/.local/lib/arcode
```

A fork engine keeps the original client; a stock engine gets the shim. See
[`docs/BUILDING-LINUX.md`](docs/BUILDING-LINUX.md#engine-cli-contract). Fixed in
issue #5.

## Contributing

- Bugs and ideas: issues, using the templates in `.github/ISSUE_TEMPLATE/`.
- PRs: one topic each; the template asks for verification output.
- Security: private advisory, see [`SECURITY.md`](SECURITY.md).
- People: [`CONTRIBUTORS.md`](CONTRIBUTORS.md).

Read the [Code of Conduct](CODE_OF_CONDUCT.md) and
[`CONTRIBUTING.md`](CONTRIBUTING.md) first.

## License

[MIT](LICENSE). Bundled third-party components keep their own licenses — see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and the in-app notices.

Arcode is an independent distribution built on the open-source OpenCode
project. Not affiliated with or endorsed by upstream.

---

<div align="center">
<sub>Built with Electron. Shipped without a gate. Watched over by Makima.</sub>
</div>
