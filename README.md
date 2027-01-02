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
[![Discord](https://img.shields.io/badge/Discord-Arcode%20Community-5865F2?logo=discord&logoColor=white)](https://discord.gg/b3dtm7jNN)

**[Download](#download)** &nbsp;·&nbsp; **[Quick start](#quick-start)** &nbsp;·&nbsp; **[Feature tour](#feature-tour)** &nbsp;·&nbsp; **[What's new](#whats-new)** &nbsp;·&nbsp; **[Build from source](#build-from-source)** &nbsp;·&nbsp; **[FAQ](#faq)** &nbsp;·&nbsp; **[Docs](#documentation)**

</div>

---

## The short version

Arcode is a desktop workspace for code and AI sessions: an Electron shell around
the open-source [OpenCode](https://github.com/sst/opencode) engine, bundled with
a real terminal, document previews, a diff viewer, 29 themes (including
Catppuccin Latte/Frappe/Macchiato/Mocha) and offline helpers — so it runs cold
on a clean machine, with no Node.js installed.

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

- Cloudflare WARP identity rotation from both the Reset Limit dialog (bridge `/egress/rotate`) and the toolbar (reset engine): `tunnel rotate-keys` first, registration renewal fallback, `warp=on|plus` + new IPv6 /64 verification before success. Tunnel mode needs no proxy port.
- Automatic detection of free-limit notices in the engine log and the UI (Auto-rotate), including retries after a failed hop.
- Local cleanup of limit-reached messages in drafts and opencode databases without deleting chat history.
- Auto-continue: affected chats are queued, reloaded after the app restarts, and continued automatically.
- Reset stops only the service PID Arcode recorded in `service.json` (validated by process name/argv on Windows/Linux) — it no longer kills every `opencode-cli.exe` on the machine. Auto-relaunch is skipped in test roots and rate-limited to once per two minutes.
- Bottom-left Reset limit / Auto-rotate toolbar, IPv6 egress lane, service.json mirror, firewall guard and autostart.

### Auto-update from GitHub

The bottom-left toolbar carries a static **Update** button next to
**Community** with live download percent and a prepared state once an update
is downloaded and verified. Click it to:

- Check the latest release on [`e2sy/arcode-opensource`](https://github.com/e2sy/arcode-opensource/releases/latest) from inside the app.
- Download the right asset for your platform (Windows setup `.exe`, Linux
  portable `.tar.gz`) with a live progress percentage.
- Verify the file's SHA-256 against `SHA256SUMS.txt` / the release API digest
  before anything runs.
- Install the whole app automatically: silent in-place NSIS setup on Windows
  with relaunch, or a detached extract-and-relaunch helper on Linux. Chats and
  settings are kept.

The main process also auto-checks at startup and every 6 hours
(`src/desktop/out/main/arcode-github-update.js`), offers **Install & Restart**
once per version, and exposes `Check for Updates…` in the Help menu. All
checks, downloads and installs are covered by `scripts/test-github-update.mjs`.

### Community

The **Community** button in the bottom-left toolbar opens the in-app panel with
the Discord server invite, developer profile and links:

- Discord: [discord.gg/b3dtm7jNN](https://discord.gg/b3dtm7jNN)
- X / Twitter: [@mayankbhaskarrr](https://x.com/mayankbhaskarrr)
- YouTube: [@mayankforge](https://www.youtube.com/@mayankforge)
- Telegram: [@ExploitArc](https://t.me/ExploitArc)
- GitHub: [e2sy/arcode-opensource](https://github.com/e2sy/arcode-opensource)

### Discord activity (Rich Presence)

The Community panel in the bottom-left toolbar now carries a **Discord
Activity** section. Turn on **Show my activity in Discord**, paste your Discord
Application ID (Discord Developer Portal → your app → Rich Presence), hit
**Save**, and friends see what you are doing in Arcode — current chat title,
Settings, or Browsing Arcode — with a **Join the Discord** button pointing at
[discord.gg/b3dtm7jNN](https://discord.gg/b3dtm7jNN).

- Native Discord IPC client in the main process (`arcode-discord-ipc.js`,
  `arcode-discord-presence.js`): talks `discord-ipc-0..9` directly on Windows
  and Linux (including snap/flatpak paths), with heartbeat, dedupe, reconnect
  and a clean clear on quit. No webhook, no external RPC package.
- When Discord connects, Arcode auto-fetches the signed-in account from the
  Discord IPC `READY` payload and shows an identity card right under the
  toggle — avatar, display name, `Discord ID <snowflake>` and a **Copy ID**
  button. The last known account is persisted in the config as `lastUser`
  and restored on launch before Discord reconnects.
- Config is stored in `userData/arcode-discord-presence.json`; the toggle,
  status dot and ID field live in the same panel.
- Covered by `scripts/test-discord-presence.mjs` (codec, pipe discovery,
  activity shape, live round-trip against a fake discord-ipc server).

"Join Discord server" opens the invite, "Open Discord" opens Discord, and
"Add Friend" copies the developer's Discord handle.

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
| 🎨 | **29 themes + 3 Linux desktop palettes** | 20 dark and 9 light palettes — Aurora, Catppuccin Latte/Frappe/Macchiato/Mocha and more, plus Linux-only Matugen, GTK and Qt desktop palettes — see [`docs/DESKTOP-THEME.md`](docs/DESKTOP-THEME.md). |
| 🖥️ | **Matugen desktop theme (Linux)** | Syncs the active Arcode palette into GTK 3/4, KDE/Qt and Qt6CT, with live wallpaper colours — see [`docs/DESKTOP-THEME.md`](docs/DESKTOP-THEME.md). |
| 🔀 | **Diff & Git** | Integrated diff viewer and Git status inside the workspace. |
| 🪄 | **Rune UI pack** | Nine rune-themed addons (skin, frames, rarity, keycaps, motion, runes, HUD, embers, cursor) toggled as one pack with `Alt+R` or the **Rune** toolbar button; a filter, counts, All on/off and per-addon switches live in the Addon Loader. |
| 🛡️ | **Egress Shield** | Bridge-backed egress actions (Tor, WireProxy, warp, harvest) on `/_arcodeapp/*` routes, with prefix fallback when an engine speaks the legacy route. |
| 🛡️ | **Usage limits** | Local prompt ledger with daily request/token caps and per-session caps, enforced by the bridge (`/_arcodeapp/usage*`) - see [`docs/USAGE-LIMITS.md`](docs/USAGE-LIMITS.md). |
| ⚡ | **Offline helpers** | Windows ships Tor, WireProxy and curl-impersonate in `deps/`, plus `freebuff` helpers in `freebuff/`. Linux bundles WireProxy and curl-impersonate via `scripts/fetch-deps.mjs` and uses the distro Tor. |
| 🧩 | **Readable source** | The main bundle is the source of truth — no obfuscation, no loader, no hidden layer. |

---

## What's new

### Rune UI pack, add-on loader upgrades and Linux fixes (2027-01-02)

- **Rune UI pack, one button.** The nine rune addons (Rune Skin, Frames, Rarity, Keycaps, Motion, Runes, HUD, Embers, Cursor) toggle as one pack: the **Rune** toolbar button (`n/9` badge), `Alt+R`, the **Rune UI pack** row at the top of the Addon Loader, and the Command Center action **Toggle Rune UI Pack**. Manifest tags them `"pack": "rune-ui"`. API: `ArcodeTesting.addons.runePack()`, `addons.setRunePack(bool)`, `toggleRunePack()`, `state().runePack`.
- **Addon Loader upgrades.** Filter field over id / name / description, `N of M on` count + live `n/M` toolbar badge, **All on / All off**, copy-id button per addon, and an `aria-label` on every addon switch (36 addons).
- **Panels, palette and shortcuts.** `Esc` closes the topmost open panel (palette, Fuel, Queue or Addon Loader); Command Center gains Home / End / PageUp / PageDown; `Alt+F` / `Alt+Q` / `Alt+A` / `Alt+R` are ignored while typing in an input, textarea or contenteditable (`Ctrl+K` and `Esc` still work everywhere).
- **Prompt Queue.** `Clear all` button; `Clear done` confirms first; the header shows `pending · done · failed` counts; API adds `queue.clearDone()` and `queue.clearAll()`.
- **Lifecycle fixes.** Rune Rarity cancels its pending animation frame and retry interval on unload; Rune Runes drops a dead MutationObserver / rAF loop.
- **Linux fixes (PR #43, PR #44).** Update asset selection requires the matching Linux architecture (arm64 no longer picks x64); a renderer killed by an OOM watchdog reloads in place (max 3 per 60 s) instead of dropping to the recovery dialog; canvas resize in the New Year overlay, Wallpaper and Rune Embers is debounced 150 ms.
- Self-check coverage grows to **348 static / 408 live / 359 exe** checks; new `scripts/test-update-assets.mjs` (13 tests) is wired into CI.

### New Year 2027 pack: opening animation + 12 addons (2027.2.28.6)

- **Happy New Year opening animation.** A seasonal intro plays once per window session around the turn of the year (Dec 31 - Jan 2): staggered **HAPPY NEW YEAR / 2027** title over canvas confetti and fireworks, click to skip, ~4 s auto-dismiss, no keyboard capture. Replay from `Ctrl+K` → **New Year: Replay intro animation**.
- **12 new bundled addons** in the Addon Loader (`Alt+A`): New Year Countdown (confetti/fireworks), Arcode Wrapped (year-in-review Markdown), Resolution Tracker (daily check-ins + streaks), State Backup (export/import all `arcode:testing:*` keys), Pomodoro Focus (25/5 + chime), Prompt Chains, Text Expander (`;sig`, `;brb`, `;lgtm`, `;todo`), Clipboard History, Command Aliases, Pinned Turns, Auto Theme (light by day / dark by night), and Queue Chimes.
- **`actions.run(id)`** joins the `window.ArcodeTesting` API for invoking any Command Center action by id.
- Self-check coverage grows to **145 static / 199 live / 156 exe** checks; the New Year pack is driven end-to-end by `node scripts/arcode-testing-tool.mjs --live`.

### Update button no longer looks dead on "up to date" (Unreleased)

- **Persistent in-button result.** A manual Update check now ends on a green `✓ Up to date · <version>` pill state (full version in the tooltip) instead of only a short-lived centered toast that could be hidden behind the composer; the toast is anchored above the left toolbar.
- **Bridge decoupled from rotation.** The Update flow binds directly to `window.electron.arcode.*`; a shell with the update bridge but no `rotateWarp` bridge no longer gets bounced to the GitHub releases page. The browser fallback now fires only when the update API itself is missing.
- **Failure visibility.** `unavailable` results and IPC timeouts (45 s renderer guard) leave the pill on `Update unavailable` / `Retry update` with the reason in the tooltip and toast, instead of spinning on `Checking…`.
- Coverage: `scripts/test-github-update.mjs` now asserts the decoupled bridge, persistent result state, timeout guard, `unavailable` handling and toast anchoring.

### Startup splash removed, update button repaired, features in the standard app (2027.2.28.5)

- **Startup splash gone.** Opening Arcode goes straight to the workspace; the first-launch wordmark draw, startup splash fallback and startup overlay are disabled, and boot reveals immediately.
- **Update button fixed.** `arcode:update-confirm` validates only (no double installer launch), the Windows silent setup uses `/FORCECLOSEAPPLICATIONS`, PowerShell installer args are a real array, and the preload exposes the `checkForUpdates` alias the version pill calls.
- **Testing addon pack ships in the real app.** The Command Center (`Ctrl+K`), Fuel Gauge HUD (`Alt+F`), Prompt Queue (`Alt+Q`), Addon Loader (`Alt+A`), the Midnight glass theme and the bundled addons (Auto-Continue, Prompt Library, Usage Ledger, Session Exporter, DOM X-Ray, Self-Test, Composer Snippets, Hello World) are part of the standard `arcode.exe` window, no separate testing launcher needed. `Arcode Testing.exe` remains for an isolated testing profile.

### Linux fixes and desktop themes (2027.2.28.4)

The open Linux issues from the 2027.2.28.3 beta are fixed:

- **Thinking limit `Max` (#35).** The stock-engine config rewrite no longer
  replaces a native model entry with `variants: {}`; an empty `variants` array
  preserves the catalog's inherited thinking variants (`max` included).
- **Shell tool blank while running (#37).** The SSE replay hub tracks a
  delivery cursor per connection, advances it only on the write callback, and
  keeps a detached fallback cursor so a dying/reconnecting socket cannot skip
  `session.tool.*` / `shell.*` events.
- **Auto JB permanently disabled on Linux (#34).** The bridge already answers
  `/_arcodeapp/abliterated` and its content routes; the toolbar toggle now
  prefers the sidecar entry, probes the sidecar and every configured HTTP
  server until one answers, and remembers the entry that worked.
- **Bottom-left footer overlap on Linux.** The footer joins the app
  `.oc-toolbar` surface on Linux (same height, colour, z-index and padding);
  Windows keeps its original toolbar geometry.
- **Catppuccin + Linux desktop themes.** Latte, Frappe, Macchiato and Mocha
  are in the app-wide appearance picker. On Linux a "System theme" panel
  exports the active palette to GTK 3/4, Qt5CT/Qt6CT, KDE `Arcode.colors`
  and a Matugen template/palette snapshot, with an optional auto-apply toggle
  (gated on `supported: true`; nothing mounts on Windows).
- **Auto-reset crash loop.** Reset now stops only the recorded service PID
  instead of `taskkill /F /IM opencode-cli.exe`, and auto-relaunch is skipped
  in test roots and rate-limited to once per two minutes.

### Linux — a first-class portable tree

Not a wrapper, not "download Electron yourself". The Linux build ships the same
shape as Windows: launcher + Electron runtime + `desktop-pkg` + `VERSION`,
nothing needs root.

- **[`scripts/build-linux.sh`](scripts/build-linux.sh)** stages `src/desktop`, unpacks Electron 44.9.1 for `linux-x64`/`linux-arm64`, installs production dependencies, resolves the engine, patches and verifies.
- **[`launcher/linux/arcode`](launcher/linux/arcode)** resolves symlinks, chooses a sandbox mode from setuid/`unprivileged_userns_clone`, detects Wayland, and adds `--disable-dev-shm-usage` on small `/dev/shm`.
- **[`scripts/verify-linux.sh`](scripts/verify-linux.sh)** mirrors `verify.ps1` for the Linux layout — launcher `sh -n`, exec bits, engine hash, desktop entry, AppStream id, engine/chunk pairing.
- **[`scripts/package-release-linux.sh`](scripts/package-release-linux.sh)** produces `.tar.gz`, optional `.deb` and optional `.AppImage`, and merges checksums into `release/SHA256SUMS.txt`.
- **[`installer/linux/`](installer/linux/install.sh)** adds a rootless installer, uninstaller path, `ai.arcode.desktop` entry, hicolor 32–256 icons, and AppStream metadata.
- **[`packaging/matugen/`](packaging/matugen/apply.sh)** ships the Matugen GTK 3/4 + KDE/Qt + Qt6CT theme kit (`arcode --sync-desktop-theme`); backed up with `--restore`, documented in [`docs/DESKTOP-THEME.md`](docs/DESKTOP-THEME.md).
- **[`.github/workflows/linux.yml`](.github/workflows/linux.yml)** runs source checks on `ubuntu-24.04` and builds the x64 tarball in CI.
- Docs: [`docs/BUILDING-LINUX.md`](docs/BUILDING-LINUX.md), [`docs/INSTALL-LINUX.md`](docs/INSTALL-LINUX.md).

### Platform parity

Same shell, same bridge routes, different engine packaging.

| Area | Windows x64 | Linux x64 / arm64 |
| --- | --- | --- |
| Desktop shell | Electron + `desktop-pkg` | same |
| Engine | OpenCode v2.7.0 (`opencode-cli.exe`) | OpenCode v2.7.0 + service shim; fork-only routes answered by the bridge |
| Egress Shield | `/_arcodeapp/egress*` on the bridge | same routes, same bridge |
| IP methods | WARP, Tor, WireGuard, proxy pool, Worker, SSH | same; WARP needs the Cloudflare client, Tor comes from PATH or `deps/` |
| Bundled helpers | Tor, WireProxy, curl-impersonate | WireProxy and curl-impersonate via `scripts/fetch-deps.mjs`; Tor from the distro |
| Freebuff engine | `freebuff/` auxiliary engine | not shipped (no Linux build) |

### The engine finds itself

No more `spawn .../opencode-cli ENOENT`. **[`scripts/fetch-engine.mjs`](scripts/fetch-engine.mjs)**
resolves the engine (`opencode-cli` on Linux, `opencode-cli.exe` on Windows)
from the first source that answers:

1. `--from <file>` — explicit binary
2. `vendor/opencode-cli-<platform>-<arch>` — hand-placed binary
3. npm `opencode-<platform>-<arch>` — official build, integrity checked
4. [`sst/opencode`](https://github.com/sst/opencode) release asset — fallback

It writes `<engine-name>`, `.version` and `.hash` next to each other. Both
`build-linux.sh` and `build.ps1` pin v2.7.0 and fetch into `vendor/engine-cache/`
per platform/version, failing instead of producing a tree that dies on first session.

### Stock-engine service shim (issue #5)

The desktop shell starts its backend with `opencode serve --service` and waits
for a `service.json` registration. Only the fork CLI implements that contract.
The published npm engine (`opencode-linux-x64` 1.19.6) has plain `serve` — given
`--service`, it prints help text and exits 1.

**[`packaging/stock-engine-service.js`](packaging/stock-engine-service.js)** is
the compat module. The patcher checks the staged engine for `--service` and
swaps it into the service chunk when the flag is absent:

| Engine in `resources/` | Result |
| --- | --- |
| accepts `--service` (fork CLI) | fork client kept — Windows tree untouched |
| no `--service` (npm build) | shim installed: `serve --hostname 127.0.0.1 --port 0`, URL read from stdout, recorded in `service.json` |
| absent | patch state `no-engine`; build fails with the fetch command |

The shim keeps the module surface the shell imports (`Service`, `discover`,
`ensure`, `stop`, `headers`, `fallback`) and reuses a service by pid +
reachability instead of the fork-only `/api/info` probe.

```bash
node scripts/apply-opensource-patch.mjs build/linux/arcode            # detect + install
node scripts/apply-opensource-patch.mjs build/linux/arcode --check    # report only
node scripts/test-service-shim.mjs                                    # detection + spawn/stop
```

[`scripts/test-service-shim.mjs`](scripts/test-service-shim.mjs) covers
detection, idempotence, discovery (dead pid, unreachable URL, live service) and
spawn/stop against a stub engine; `verify-linux.sh` fails the build on any
engine/chunk mismatch.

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
| `arcode-opensource-2027.2.28.6-v2-beta-win-x64.zip` | 392 MB | Portable tree — run from a folder or USB stick |
| `SHA256SUMS.txt` | 213 B | Verify the download before you run it |

The current release binaries are unsigned, so SmartScreen may show a
reputation prompt on first launch. Compare the file's SHA-256 with
`SHA256SUMS.txt` or check the release page. Signing is wired into the build:
set `ARCODE_SIGN_THUMBPRINT` or `ARCODE_SIGN_PFX` and `package-release.ps1`
signs the launcher and installer — the certificate routes and the full
pipeline are in [`docs/CODE-SIGNING.md`](docs/CODE-SIGNING.md).

### Antivirus flags on the release files?

Arcode is **not malware**. The release contains no keylogger, stealer, miner,
ransomware or backdoor — the app is an Electron shell around the open-source
OpenCode engine, and every byte of `src/desktop` is readable in this repo. The
download is a bundled Electron runtime + packed Node engines, which is a
common false-positive shape for Defender, Chrome Safe Browsing, SmartScreen
and third-party scanners:

- unsigned binaries from a new publisher have no SmartScreen reputation yet;
- the launcher and the Tor / WireProxy helpers bundle network code that
  heuristic engines score as generic "PUA" or "HackTool" for no other reason;
- packed Electron apps (ASAR + node_modules) trigger packer detection.

Verify instead of guessing:

1. Compare the SHA-256 of what you downloaded against
   [`SHA256SUMS.txt`](https://github.com/e2sy/arcode-opensource/releases/latest/download/SHA256SUMS.txt):
   `Get-FileHash .\arcode-opensource-setup.exe -Algorithm SHA256` on Windows,
   `sha256sum <file>` on Linux.
2. Check the hash matches the one in the GitHub release notes for that tag.
3. `scripts/verify.ps1` / `scripts/verify-linux.sh` and
   `node scripts/check-repo.mjs` confirm source parity and that no license
   gate or hidden layer is active.
4. If you still don't trust the binary, build it from source with
   `scripts/build.ps1` or `scripts/build-linux.sh` — the scripts in this repo
   produce the same tree.

If a scanner blocks the file, add an exclusion or report the hash as a false
positive to the vendor; discussions and false-positive reports happen in the
Discord: **[discord.gg/b3dtm7jNN](https://discord.gg/b3dtm7jNN)**.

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

### Android (beta)

A native Kotlin + Jetpack Compose port lives in [`android/`](android/README.md)
(Android 7.0 / API 24+). The [`android` workflow](.github/workflows/android.yml)
runs the unit tests, builds both APKs, and publishes them to GitHub Releases on
a `v*-android` tag or a manual `workflow_dispatch`. Both APKs ship in the
current release
[`v2027.2.28.4-v2-beta`](https://github.com/e2sy/arcode-opensource/releases/tag/v2027.2.28.4-v2-beta)
and in the Android prerelease
[`v2027.2.28.4-android`](https://github.com/e2sy/arcode-opensource/releases/tag/v2027.2.28.4-android):

| File | Use it for |
| --- | --- |
| `arcode-android-release.apk` | Daily install — `adb install arcode-android-release.apk` |
| `arcode-android-debug.apk` | Debug build with inspection tooling |
| `SHA256SUMS-android.txt` | Verify the download |

It ships the workspace browser, editor, diff view, git tools, terminal, chat
(OpenCode server + direct provider keys in Android Keystore), LAN endpoint
scanner, LiteRT-LM on-device models, and all 36 Arcode themes. Build locally
with `cd android && ./gradlew :app:testDebugUnitTest :app:assembleDebug`.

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
node scripts/apply-opensource-patch.mjs src/desktop --check
```

Expected tail:

```text
== Engine service contract
  [ok]   service shim source present
  [ok]   stock engine; service chunk carries the shim
LINUX VERIFY: PASS

REPO CHECK: PASS
SERVICE SHIM: PASS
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
| Engine | OpenCode CLI (MIT) — fork build on Windows, stock npm `opencode-linux-<arch>` 1.19.6 on Linux via service shim |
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
| [`docs/DESKTOP-THEME.md`](docs/DESKTOP-THEME.md) | Matugen GTK/Qt desktop theme sync and Linux Appearance palettes |
| [`docs/ARCODE-TESTING-ADDON.md`](docs/ARCODE-TESTING-ADDON.md) | Testing addon platform: Command Center, Fuel Gauge, Prompt Queue, Addon Loader, Rune UI pack, addon contract and API |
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
| [`scripts/fetch-engine.mjs`](scripts/fetch-engine.mjs) | Linux/Windows engine resolver (vendor → npm → GitHub) |
| [`scripts/test-service-shim.mjs`](scripts/test-service-shim.mjs) | Service-shim contract tests |
| [`scripts/verify.ps1`](scripts/verify.ps1) · [`scripts/verify-linux.sh`](scripts/verify-linux.sh) | Runtime verification |
| [`scripts/build.ps1`](scripts/build.ps1) · [`scripts/build-linux.sh`](scripts/build-linux.sh) | Full builds |
| [`scripts/package-release.ps1`](scripts/package-release.ps1) · [`scripts/package-release-linux.sh`](scripts/package-release-linux.sh) | Release artifacts |
| [`packaging/stock-engine-service.js`](packaging/stock-engine-service.js) | Stock-engine service shim |
| [`launcher/linux/arcode`](launcher/linux/arcode) | POSIX launcher |
| [`installer/`](installer/linux/install.sh) | Inno Setup definition + Linux installer, `.desktop`, AppStream |
| [`android/`](android/README.md) | Native Kotlin + Jetpack Compose Android port (Gradle project) |
| [`.github/workflows/`](.github/workflows/linux.yml) | `ci.yml` + `linux.yml` + `android.yml` |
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

**Linux prints `Server process exited with code 1` with CLI help text.**
The tree carries the npm engine, which has plain `serve` and no `--service`
flag, while the shell's service client expects the fork contract. Re-run the
patcher on the tree:

```bash
node scripts/apply-opensource-patch.mjs ~/.local/lib/arcode
bash scripts/verify-linux.sh --app ~/.local/lib/arcode
```

A fork engine keeps the original client; a stock engine gets the shim.

**Linux fails with `spawn .../opencode-cli ENOENT`.**
Run `node scripts/fetch-engine.mjs --target <tree>/desktop-pkg/resources`, or
rebuild with `scripts/build-linux.sh`.

**SmartScreen warned me. Is it safe?**
The release binaries are unsigned, so SmartScreen shows a reputation prompt
for a new publisher. Compare the file's SHA-256 with `SHA256SUMS.txt`.
[`docs/CODE-SIGNING.md`](docs/CODE-SIGNING.md) explains the prompt and the
signing pipeline.

**Is this a virus? Why does my antivirus flag it?**
No. Arcode is an Electron shell around the open-source OpenCode engine with
readable source in `src/desktop`, no license phone-home, and no hidden
component. Unsigned fresh binaries, the bundled Tor/WireProxy helpers and the
packed Electron tree trip generic heuristics. Verify the SHA-256 against
`SHA256SUMS.txt` (or rebuild from source); see
[Antivirus flags](#antivirus-flags-on-the-release-files).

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
