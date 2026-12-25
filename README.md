<div align="center">

<img src="docs/assets/makima.jpg" alt="Arcode's house tater" width="260" />

# ARCODE

### The workspace that got out of the locked drawer.

**No license key. No activation. No trial timer. No licensing phone-home.**

One download. One launch. Straight to the bench.

[![License: MIT](https://img.shields.io/github/license/e2sy/arcode-opensource?color=blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/e2sy/arcode-opensource?label=release&color=success)](https://github.com/e2sy/arcode-opensource/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20Linux%20x64%20%26%20arm64-0078D6)](#download)
[![Electron](https://img.shields.io/badge/Electron-44.9.1-47848F)](https://www.electronjs.org/)
[![CI](https://img.shields.io/github/actions/workflow/status/e2sy/arcode-opensource/ci.yml?label=ci)](https://github.com/e2sy/arcode-opensource/actions/workflows/ci.yml)
[![Linux CI](https://img.shields.io/github/actions/workflow/status/e2sy/arcode-opensource/linux.yml?label=linux)](https://github.com/e2sy/arcode-opensource/actions/workflows/linux.yml)
[![Downloads](https://img.shields.io/github/downloads/e2sy/arcode-opensource/total?color=brightgreen)](https://github.com/e2sy/arcode-opensource/releases)
[![Stars](https://img.shields.io/github/stars/e2sy/arcode-opensource?color=yellow)](https://github.com/e2sy/arcode-opensource/stargazers)
[![Discussions](https://img.shields.io/github/discussions/e2sy/arcode-opensource?color=blueviolet)](https://github.com/e2sy/arcode-opensource/discussions)

**[Download](#download)** &nbsp;·&nbsp; **[Quick start](#quick-start)** &nbsp;·&nbsp; **[Feature tour](#feature-tour)** &nbsp;·&nbsp; **[What's new](#whats-new)** &nbsp;·&nbsp; **[Build from source](#build-from-source)** &nbsp;·&nbsp; **[FAQ](#faq)** &nbsp;·&nbsp; **[Docs](#documentation)**

</div>

---

## The short version

Arcode is a desktop workspace for code and AI sessions: an Electron shell around
the open-source [OpenCode](https://github.com/sst/opencode) engine, bundled with
a real terminal, document previews, a diff viewer, 25 themes and offline
helpers — so it runs cold on a clean machine, with no Node.js installed.

The earlier private builds were hardware-locked, activation-gated and on a
24-hour trial. This repository is the unshackled release: gate removed, source
readable, build reproducible.

|  | Private builds | This repository |
| --- | --- | --- |
| Activation | Key or 24h trial, HWID-bound | None — the window opens |
| Licensing service | Required at startup + heartbeat | Never contacted |
| Source | Obfuscated bundle | Readable `src/desktop` |
| Keys in tree | Ed25519 pair + license DB | None |
| Installer | Gated | Plain per-user installer, no admin |
| Egress prefix | Hardcoded — 404 on mismatch | Self-healing `/_arcodeapp/*` fallback |
| Platforms | Windows x64 | Windows x64 · Linux x64 & arm64 |

### Automatic limit reset

Arcode now ships the same hands-free reset stack as the Open Ghost build:

- WARP full-tunnel identity rotation that verifies a real new exit IP (`warp=on`) before reporting success and restores WARP if every attempt fails.
- Automatic detection of free-limit notices in the engine log and the UI (Auto-rotate), including retries after a failed hop.
- Local cleanup of limit-reached messages in drafts and opencode databases without deleting chat history.
- Auto-continue: affected chats are queued, reloaded after the app restarts, and continued automatically.
- Bottom-left Reset limit / Auto-rotate toolbar, IPv6 egress lane, service.json mirror, firewall guard and autostart.

---

## Demo

<img src="docs/assets/arcode-demo.gif" alt="Screen recording of Arcode: welcome composer, session workspace, start menu launch, model connection panel and streamed reply" width="900" />

*46 seconds of the real app, recorded on Windows: the welcome composer, the
session workspace, `Connected` model handshake and a streamed reply.*

▶ **[Watch the full-quality clip (`docs/assets/arcode-demo.mp4`, 1920×1080, 46 s)](docs/assets/arcode-demo.mp4)**

---

## Feature tour

| | Feature | What you get |
| --- | --- | --- |
| 🤖 | **AI sessions** | OpenCode engine wired into the desktop shell — streaming replies, tool calls, session history, model switching. |
| 💻 | **Terminal** | Ghostty web terminal backed by `@lydell/node-pty` — tabs, splits, full ANSI colour. |
| 📄 | **Document previews** | In-app preview and edit for `.docx`, `.xlsx` and `.pptx`, rendered with bundled WebAssembly engines. |
| 🎨 | **25 themes** | 17 dark and 8 light palettes — Aurora, Graphite, Ink, Lagoon, Neon, Vapor, Midnight, Phosphor, Paper, Sakura, Porcelain and more. |
| 🔀 | **Diff & Git** | Integrated diff viewer and Git status inside the workspace. |
| 🛡️ | **Egress Shield** | Bridge-backed egress actions (Tor, WireProxy, warp, harvest) on `/_arcodeapp/*` routes, with prefix fallback when an engine speaks the legacy route. |
| 🛡️ | **Usage limits** | Local prompt ledger with daily request/token caps and per-session caps, enforced by the bridge (`/_arcodeapp/usage*`) - see [`docs/USAGE-LIMITS.md`](docs/USAGE-LIMITS.md). |
| ⚡ | **Offline helpers** | Windows ships Tor, WireProxy and curl-impersonate in `deps/`, plus `freebuff` helpers in `freebuff/`. Linux bundles WireProxy and curl-impersonate via `scripts/fetch-deps.mjs` and uses the distro Tor (`.deb` recommends `tor`; AppImage/tarball prompt to install it when missing). |
| 🧩 | **Readable source** | The main bundle is the source of truth — no obfuscation, no loader, no hidden layer. |

---

## What's new

### Linux — a first-class portable tree

Not a wrapper, not "download Electron yourself". The Linux build ships the same
shape as Windows: launcher + Electron runtime + `desktop-pkg` + `VERSION`,
nothing needs root.

- **[`scripts/build-linux.sh`](scripts/build-linux.sh)** stages `src/desktop`, unpacks Electron 44.9.1 for `linux-x64`/`linux-arm64`, installs production dependencies, resolves the engine, patches and verifies.
- **[`launcher/linux/arcode`](launcher/linux/arcode)** resolves symlinks, chooses a sandbox mode from setuid/`unprivileged_userns_clone`, detects Wayland, and adds `--disable-dev-shm-usage` on small `/dev/shm`.
- **[`scripts/verify-linux.sh`](scripts/verify-linux.sh)** mirrors `verify.ps1` for the Linux layout — launcher `sh -n`, exec bits, engine hash, desktop entry, AppStream id, engine/chunk pairing.
- **[`scripts/package-release-linux.sh`](scripts/package-release-linux.sh)** produces `.tar.gz`, optional `.deb` and optional `.AppImage`, and merges checksums into `release/SHA256SUMS.txt`.
- **[`installer/linux/`](installer/linux/install.sh)** adds a rootless installer, uninstaller path, `ai.arcode.desktop` entry, hicolor 32–256 icons, and AppStream metadata.
- **[`.github/workflows/linux.yml`](.github/workflows/linux.yml)** runs source checks on `ubuntu-24.04` and builds the x64 tarball in CI.
- Docs: [`docs/BUILDING-LINUX.md`](docs/BUILDING-LINUX.md), [`docs/INSTALL-LINUX.md`](docs/INSTALL-LINUX.md).

### Platform parity

Same shell, same bridge routes, different engine packaging.

| Area | Windows x64 | Linux x64 / arm64 |
| --- | --- | --- |
| Desktop shell | Electron + `desktop-pkg` | same |
| Engine | Arcode fork CLI (`opencode-cli.exe`) | official OpenCode CLI `v2.6.7` (GitHub release) + service shim/bridge |
| Egress Shield | `/_arcodeapp/egress*` on the bridge | same routes, same bridge |
| IP methods | WARP, Tor, WireGuard, proxy pool, Worker, SSH | same; WARP needs the Cloudflare client, Tor comes from the distro (`.deb` Recommends or install prompt), PATH or `deps/` |
| Bundled helpers | Tor, WireProxy, curl-impersonate | WireProxy and curl-impersonate via `scripts/fetch-deps.mjs`; Tor from the distro |
| Freebuff engine | `freebuff/` auxiliary engine | not shipped (no Linux build) |

### The engine finds itself

No more `spawn .../opencode-cli ENOENT`. **[`scripts/fetch-engine.mjs`](scripts/fetch-engine.mjs)**
resolves the Linux engine. The build, installer and `npm run engine:linux`
pin the official GitHub release `sst/opencode` **`v2.6.7`**
(`--source github --version 2.6.7`); manual invocations can still select an
explicit `--from <file>` or `--engine-from`, a vendor binary, npm, or the
latest GitHub release when no version is passed. Explicit source order:

1. `--from <file>` — explicit binary
2. `vendor/opencode-cli-linux-<arch>` — hand-placed binary
3. npm `opencode-linux-<arch>` — official build, integrity checked
4. [`sst/opencode`](https://github.com/sst/opencode) release asset — default in `build-linux.sh`, pinned to `v2.6.7`

It writes `opencode-cli`, `.version` and `.hash` next to each other, and
`build-linux.sh` fails instead of producing a tree that dies on first session.

### Stock-engine service shim and egress bridge

The desktop shell expects `opencode serve --service` and a `service.json`
registration. The official `v2.6.7` engine implements that contract, but still
does not answer Arcode's fork-only `/_arcodeapp/*` routes or normalize its
Skill.Info shape. **[`packaging/stock-engine-service.js`](packaging/stock-engine-service.js)**
is therefore always installed by the patcher together with
**[`packaging/egress-bridge.mjs`](packaging/egress-bridge.mjs)**:

| Engine in `resources/` | Result |
| --- | --- |
| present (official `v2.6.7` or fork CLI) | stock shim + bridge installed: plain `serve --hostname 127.0.0.1 --port 0`, URL/password read from stdout, recorded in `service.json`; `/_arcodeapp/*` handled by the bridge |
| absent | patch state `no-engine`; build fails with the fetch command |

The shim keeps the module surface the shell imports (`Service`, `discover`,
`ensure`, `stop`, `headers`, `fallback`), drops `--service`/`--stdio`, and
reuses a service by pid + reachability. Installing the bridge on every tree
keeps the fork-only routes working on both engine builds.

```bash
node scripts/apply-opensource-patch.mjs build/linux/arcode            # install shim + bridge
node scripts/apply-opensource-patch.mjs build/linux/arcode --check    # report only
node scripts/test-service-shim.mjs                                    # detection + spawn/stop + egress
```

[`scripts/test-service-shim.mjs`](scripts/test-service-shim.mjs) covers
detection, idempotence, discovery (dead pid, unreachable URL, live service) and
spawn/stop against a stub engine; `verify-linux.sh` requires the pinned engine
version, service shim and bridge marker.

### The build checks everything

- **[`scripts/check-repo.mjs`](scripts/check-repo.mjs)** — required files, local markdown links, npm script wiring, no keys/license-server material, no tracked file over 100 MB, source bundle gate state, egress route parity, no placeholder markers.
- **[`scripts/apply-opensource-patch.mjs`](scripts/apply-opensource-patch.mjs)** — `--check`, `--dry-run`, `--json`, idempotent, deterministic.
- **CI** — `ci.yml` and `linux.yml` both green on `main`; Linux build job asserts the tarball carries `node-pty` and `opencode-cli`.

Full history: [`CHANGELOG.md`](CHANGELOG.md).

---

## Download

### Windows x64

Grab the latest from **[Releases](https://github.com/e2sy/arcode-opensource/releases/latest)**:

| File | Size | Use it for |
| --- | --- | --- |
| `arcode-opensource-setup.exe` | 289 MB | Per-user installer — Start-menu entry, uninstaller, no admin |
| `arcode-opensource-2027.2.21.21-v2-beta-win-x64.zip` | 392 MB | Portable tree — run from a folder or USB stick |
| `SHA256SUMS.txt` | 213 B | Verify the download before you run it |

The current release binaries are unsigned, so SmartScreen may show a
reputation prompt on first launch. Compare the file's SHA-256 with
`SHA256SUMS.txt` or check the release page. Signing is wired into the build:
set `ARCODE_SIGN_THUMBPRINT` or `ARCODE_SIGN_PFX` and `package-release.ps1`
signs the launcher and installer — the certificate routes and the full
pipeline are in [`docs/CODE-SIGNING.md`](docs/CODE-SIGNING.md).

### Linux x64 / arm64

Linux artifacts are produced by the [`linux` workflow](.github/workflows/linux.yml)
(`arcode-linux-x64` artifact on `main`) and by the packaging script — they are
not attached to the GitHub Release page yet.

```bash
git clone https://github.com/e2sy/arcode-opensource.git
cd arcode-opensource
bash scripts/build-linux.sh          # stage + Electron + deps + engine + patch + verify
./build/linux/arcode/arcode          # run it
```

Prefer it on your menu and `PATH`? Install rootless:

```bash
bash installer/linux/install.sh --from build/linux/arcode
```

Build an artifact to share:

```bash
bash scripts/package-release-linux.sh              # .tar.gz
bash scripts/package-release-linux.sh --deb        # .deb (needs dpkg-deb)
bash scripts/package-release-linux.sh --appimage   # .AppImage (needs appimagetool)
```

The `.deb` declares `Recommends: tor`, so `apt install ./arcode-*.deb` installs
Tor from the distro repos. AppImage, tarball and `dpkg -i` launches show an
"Install Tor?" prompt with the per-distro install command when Tor is missing.

---

## Quick start

### Windows

1. Run `arcode-opensource-setup.exe`, or extract the portable zip anywhere.
2. Launch **Arcode** (`arcode.exe` in the portable tree).
3. First window opens straight into the workspace — no key prompt, no login gate.

### Linux

Requirements: any glibc distro (x64 or arm64), Node.js 22+, `tar`, `gzip`,
`curl`, `unzip` (or `python3`), and build tools for native `node-pty`.

```bash
# Debian / Ubuntu
sudo apt-get install -y build-essential python3 curl unzip tar gzip coreutils dpkg-dev appstream

# Fedora
sudo dnf install -y gcc gcc-c++ make python3 curl unzip tar gzip coreutils dpkg appstream
```

Then:

```bash
git clone https://github.com/e2sy/arcode-opensource.git
cd arcode-opensource
bash scripts/build-linux.sh
./build/linux/arcode/arcode
```

`scripts/build-linux.sh` flags worth knowing:

| Flag | Effect |
| --- | --- |
| `--arch arm64` | cross-stage for arm64 |
| `--skip-electron` | no Electron download (reuse cached runtime) |
| `--skip-engine` | skip engine resolution |
| `--engine-from <file>` | use a specific engine binary |
| `--engine-source npm\|github` | pin the engine source |

Offline machines: drop a Linux build at `vendor/opencode-cli-linux-x64` (or
`-arm64`) before building, or copy one from a machine that has it. The launcher
also seeds the binary from an `opencode` on `PATH`, and
`installer/linux/install.sh` resolves it into an installed tree.

---

## Build from source

### Windows

Requirements: Windows 10/11 x64, Node.js 22+, PowerShell 5.1+, optionally Inno
Setup 6 for the installer.

```powershell
node scripts\apply-opensource-patch.mjs app
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

`app/` holds binaries over GitHub's 100 MB file limit, so it lives in the
Release archive rather than git. Extract the portable zip into `app/` first.
More: [`docs/BUILDING.md`](docs/BUILDING.md).

### Verify it yourself

```powershell
# Windows
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1
node scripts\check-repo.mjs
node scripts\apply-opensource-patch.mjs src\desktop --check
```

```bash
# Linux
bash scripts/verify-linux.sh                                  # source tree
bash scripts/verify-linux.sh --app build/linux/arcode         # staged tree
node scripts/check-repo.mjs
node scripts/test-service-shim.mjs
node scripts/test-fetch-engine.mjs
node scripts/test-tor-prompt.mjs
node scripts/apply-opensource-patch.mjs src/desktop --check
```

Expected tail:

```text
== Engine service contract
  [ok]   service shim source present
  [ok]   service chunk carries the stock-engine shim (used for every Linux engine)
  [ok]   egress bridge staged in desktop-pkg/resources
LINUX VERIFY: PASS

REPO CHECK: PASS
SERVICE SHIM: PASS
PASS: 3/3 fetch-engine checks
TOR PROMPT: PASS
```

### How the tree is laid out

```text
arcode/
├─ arcode / arcode.exe        launcher (POSIX sh on Linux, .NET shim on Windows)
├─ electron/                  stock Electron 44.9.1 runtime (+ license texts)
├─ desktop-pkg/               the app
│  ├─ out/main/               main process bundle + code-split chunks
│  ├─ out/preload/            contextBridge preload (index.cjs)
│  ├─ out/renderer/           SPA: HTML, JS chunks, CSS, fonts, wasm previews
│  ├─ resources/              engine binary + version + hash + icons
│  └─ node_modules/           runtime deps (@lydell/node-pty, ...)
├─ deps/                      offline helpers (Tor, WireProxy, curl-impersonate)
├─ freebuff/                  Windows-only auxiliary engine (freebuff.exe, ...)
└─ VERSION
```

- `app/` (the staged Windows runtime), `deps/`, `freebuff/`, Electron and the engine binaries are **not in git** — they ship through Releases or are fetched by build scripts.
- The source of truth is [`src/desktop/`](src/desktop/package.json). Entry points: `out/main/index.js`, `out/preload/index.cjs`, `out/renderer/index.html`.
- Trust boundaries and what runs with which rights: [`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md).

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Shell | Electron 44.9.1 (Chromium), contextBridge preload |
| Engine | OpenCode CLI (MIT) — fork build on Windows, official `v2.6.7` on Linux via service shim + egress bridge |
| Terminal | `ghostty-web` + `@lydell/node-pty` 1.2.0-beta.12 |
| Previews | Bundled WebAssembly for `.docx`, `.xlsx`, `.pptx` |
| Runtime deps | `@zip.js/zip.js`, `ffi-rs`, `electron-context-menu`, `electron-log`, `electron-updater`, `lighthouse` |
| Build | Node.js ≥22, npm, bash (Linux) / PowerShell 5.1 (Windows), Inno Setup 6 optional |
| License | MIT |

---

## On the bench

Nothing here is shipped yet — this is the roadmap, not a changelog entry.

- **UI refresh** — mica/acrylic titlebar (Windows 11), `Ctrl+K` command palette over sessions/projects/models/themes, live Theme Studio with import/export, aurora backdrop layer, bottom HUD (quota ring, tok/s, cost tokens).
- **Session Replay** — scrub through a session's steps, diffs and file state like a timeline.
- **Mobile companion** — a host-client PWA: sessions, chat, terminal and HUD on a phone against an engine running on a desktop or homelab box, wrapped later with Capacitor.

---

## Documentation

| Doc | What's inside |
| --- | --- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Process chain, launcher, shell, engine, IPC, update path |
| [`docs/USAGE-LIMITS.md`](docs/USAGE-LIMITS.md) | Local prompt ledger, daily/session caps, `/_arcodeapp/usage*` routes |
| [`docs/STANDALONE-BACKEND.md`](docs/STANDALONE-BACKEND.md) | Stripped standalone backend, upstream host + API key proxy, CLI presets |
| [`docs/PATCHING.md`](docs/PATCHING.md) | Every anchor the patch changes, and why |
| [`docs/BUILDING.md`](docs/BUILDING.md) | Windows build from scratch |
| [`docs/BUILDING-LINUX.md`](docs/BUILDING-LINUX.md) | Linux build, engine contract, launcher flags, troubleshooting |
| [`docs/INSTALL-LINUX.md`](docs/INSTALL-LINUX.md) | Rootless and system-wide install |
| [`docs/RELEASING.md`](docs/RELEASING.md) | Release checklist and artifacts |
| [`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md) | Trust boundaries and what runs with which rights |
| [`docs/FAQ.md`](docs/FAQ.md) | Licensing, downloads, building, privacy |
| [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) | Common errors and fixes |
| [`docs/SOURCE-MAP.md`](docs/SOURCE-MAP.md) | Where every feature lives in the bundle |
| [`CHANGELOG.md`](CHANGELOG.md) | Everything that changed, per PR/issue |
| [`SECURITY.md`](SECURITY.md) | How to report a vulnerability privately |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | How to send a patch that passes |

---

## Repository map

| Path | What it is |
| --- | --- |
| [`src/desktop/`](src/desktop/package.json) | Readable app source + bundled assets |
| [`scripts/apply-opensource-patch.mjs`](scripts/apply-opensource-patch.mjs) | Gate removal + stock-engine shim installer |
| [`scripts/check-repo.mjs`](scripts/check-repo.mjs) | Repository health checks |
| [`scripts/fetch-engine.mjs`](scripts/fetch-engine.mjs) | Linux engine resolver (vendor → npm → GitHub, pinned `v2.6.7` default) |
| [`scripts/test-service-shim.mjs`](scripts/test-service-shim.mjs) | Service-shim contract tests |
| [`scripts/test-tor-prompt.mjs`](scripts/test-tor-prompt.mjs) | Tor prompt/distro-command tests + launcher gating |
| [`scripts/verify.ps1`](scripts/verify.ps1) · [`scripts/verify-linux.sh`](scripts/verify-linux.sh) | Runtime verification |
| [`scripts/build.ps1`](scripts/build.ps1) · [`scripts/build-linux.sh`](scripts/build-linux.sh) | Full builds |
| [`scripts/package-release.ps1`](scripts/package-release.ps1) · [`scripts/package-release-linux.sh`](scripts/package-release-linux.sh) | Release artifacts |
| [`packaging/stock-engine-service.js`](packaging/stock-engine-service.js) | Stock-engine service shim |
| [`launcher/linux/arcode`](launcher/linux/arcode) | POSIX launcher |
| [`launcher/linux/tor-prompt/`](launcher/linux/tor-prompt/main.cjs) | Missing-Tor install prompt and distro command mapping |
| [`installer/`](installer/linux/install.sh) | Inno Setup definition + Linux installer, `.desktop`, AppStream |
| [`.github/workflows/`](.github/workflows/linux.yml) | `ci.yml` + `linux.yml` |
| [`docs/`](docs/BUILDING-LINUX.md) | Documentation and assets |

---

## FAQ

**Do I need a license key?**
No. No key, no activation, no trial, no licensing phone-home. The app opens
straight into the workspace.

**Wasn't Arcode a paid app?**
An earlier build was licensed per machine with a 24-hour trial. This repository
is the open-source release of the same application; the licensed build and its
license server are not part of it.

**Why is there still licensing code in the bundle?**
The dormant class stays as unreachable dead code rather than rewriting
minified chunks. `verify.ps1` and `check-repo.mjs` assert nothing reaches it.

**Does it need Node.js or any runtime installed?**
No. Electron and the engine ship inside the app folder.

**Does it work on Linux?**
Yes — x64 and arm64, portable tree, rootless installer, `.desktop` + AppStream
entry, and CI builds the tarball. See [`docs/BUILDING-LINUX.md`](docs/BUILDING-LINUX.md).

**What about macOS?**
Not shipped. The renderer is browser tech, so a future port is mostly packaging
— but no macOS build exists today.

**Linux prints `Server process exited with code 1` with CLI help text, or chat
fails with `UnsupportedApiError ... native` / follow-up prompts stuck on
`Working`.**
The tree likely carries the old stock npm `1.19.6` engine or predates the
pinned `v2.6.7` fetch. Re-fetch the official release and re-run the patcher:

```bash
node scripts/fetch-engine.mjs --target ~/.local/lib/arcode/desktop-pkg/resources --force --source github --version 2.6.7
node scripts/apply-opensource-patch.mjs ~/.local/lib/arcode
bash scripts/verify-linux.sh --app ~/.local/lib/arcode
```

The patcher installs the service shim + egress bridge on both official and
fork engines.

**Linux fails with `spawn .../opencode-cli ENOENT`.**
Run `node scripts/fetch-engine.mjs --target <tree>/desktop-pkg/resources --source github --version 2.6.7`, or
rebuild with `scripts/build-linux.sh`.

**SmartScreen warned me. Is it safe?**
The release binaries are unsigned, so SmartScreen shows a reputation prompt
for a new publisher. Compare the file's SHA-256 with `SHA256SUMS.txt`.
[`docs/CODE-SIGNING.md`](docs/CODE-SIGNING.md) explains the prompt and the
signing pipeline.

More answers: [`docs/FAQ.md`](docs/FAQ.md) and [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md).

---

## Security

- **No licensing phone-home.** `/api/activate`, `/api/trial`, `/api/validate` are never called from the bundle.
- **No secrets in the repository.** No signing keys, no issued-license database, no test TLS material — `check-repo.mjs` and CI fail if any appear.
- **Engine integrity.** `opencode-cli` matches its recorded SHA-256; `verify-linux.sh` and `verify.ps1` check it.
- **Source parity.** Staged and source main bundles are byte-identical; Linux verify checks the pairing and the engine/chunk contract.
- **Report a vulnerability privately** — use the Security tab → private advisory. Details in [`SECURITY.md`](SECURITY.md).

---

## Contributing

PRs welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md); keep `verify`,
`check-repo.mjs` and, on Linux, `test-service-shim.mjs` green. Issues get a
template — OS, version, steps, and exported debug logs.

Feature ideas and show-and-tell live in
[Discussions](https://github.com/e2sy/arcode-opensource/discussions). A full
project report (architecture, patch, verification, security posture) is posted
there as a pinned reference.

---

## License

[MIT](LICENSE). Bundled third-party components keep their own licenses — see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and the in-app notices.

Arcode is an independent distribution built on the open-source OpenCode
project. Not affiliated with or endorsed by upstream.

---

<div align="center">
<sub>Built with Electron. Shipped without a gate. Watched over by Makima.</sub>
</div>
