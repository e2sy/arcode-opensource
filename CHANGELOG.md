# Changelog

All notable changes to Arcode are documented here. Versions follow the
application's own version scheme (see `app/VERSION`).

## [Unreleased]

### Fixed - Update button looked dead: no persistent result, bridge over-gated

- The toolbar **Update** pill gave feedback only through a centered toast that
  collided with the composer/Quick Dock and vanished in ~4.5 s; the button
  itself snapped straight back to `Update`, so a successful check was
  indistinguishable from a dead click. A completed check now flips the pill
  into a persistent green **`✓ Up to date · <version>`** state (auto-reverts
  after ~5 s), with the full version in the tooltip and the toast relocated to
  a clear spot above the left toolbar.
- The update check was gated on `window.electron.rotateWarp` via the shared
  `hasIPC` flag. Shells that expose the `arcode.update*` bridge without the
  rotation bridge were wrongly sent down the browser-fallback path (opening
  the GitHub releases page instead of checking in-app). The check, status
  refresh and ready/progress subscriptions now bind directly to the update
  API; the GitHub fallback fires only when no update bridge exists at all.
- Added an explicit `unavailable` result state and a 45 s renderer-side guard
  around the check IPC, so a network/proxy failure or a wedged bridge leaves
  the pill on **Retry update** / **Update unavailable** instead of spinning
  on `Checking…` forever.
- Test: `scripts/test-github-update.mjs` adds regression checks for the
  decoupled bridge, persistent result state, timeout guard, `unavailable`
  handling and toast anchoring (46 checks).

### Fixed - testing loader served stale after a renderer reload

- `oc://` protocol responses now send `Cache-Control: no-store` and
  `Pragma: no-cache` for every asset, not only `.html`; the loader JS/CSS had
  no cache headers, so a window that reloaded after the addon files changed
  on disk kept executing the old `arcode-testing-features.js` from Chromium's
  HTTP cache until a full app restart.
- `index.html` requests the testing loader with a cache-buster
  (`./arcode-testing-features.js?v=1.1.0`, `...css?v=1.1.0`) so already-running
  windows fetch the current file on their next reload.
- Tool: the loader-tag check accepts an optional `?query` on the css/js URLs.

### Fixed - Rune UI pack button did nothing until the Addon Loader was opened

- **Enabled addons now load at boot.** The testing addon loader never fetched
  `addons.json` until the Addon Loader panel (or the Command Center action)
  was opened, so on a fresh start the rune toolbar button flipped local state
  but loaded no rune addon: `setRunePack(true)` looked up each id in an empty
  manifest, found `null`, and skipped every `loadAddonScript` call. The toast
  said "Rune UI pack on" while zero rune addons were running, and the
  `9/9` badge was a guess (`runePackState` treated missing manifest entries
  as default-enabled).
  - `bootAddons()` runs `loadAddons(false)` during `init()` so manifest and
    enabled addons are live a moment after boot.
  - `ensureAddonManifest()` makes `setRunePack(true)` fetch the manifest
    (or wait for an in-flight load) before resolving entries; failed
    manifests toast a real error instead of "on".
  - `runePackState()` no longer counts manifest-less ids as enabled — before
    the manifest lands it only counts an addon that is actually loaded.
  - `loadAddons` renders addon controls as soon as the manifest is ready so
    the `Addons on/total` badge appears while scripts are still streaming.
- Self-check: 3 new static needles (`bootAddons()`, `ensureAddonManifest()`,
  honest-count marker) and 4 new live checks in `scripts/arcode-testing-tool.mjs`
  that boot a fresh isolated profile and exercise the Rune button before any
  Addon Loader visit (manifest 57, `7/9` badge, click off, click on → all 9
  loaded). Gates: quick 351/351, live 415/415, exe 362/362.

### Fixed - Linux renderer kill recovery + canvas resize debounce (PR #44, @sang765)

- `render-process-gone` with `reason: "killed"` now reloads the window in
  place (max 3 reloads per 60 s, then the existing recovery dialog) as long
  as the window is open, visible and not closing (`__arcodeClosing` set on
  `close`). Covers OOM-watchdog SIGTERM of the Chromium renderer on Linux
  (exit 241 / `exitCode 61696`).
- `happy-new-year.js`, `arcode-testing-addons/wallpaper.js` and
  `runeembers.js` debounce canvas resize (150 ms), size both axes and
  restore the DPR transform instead of resizing on every resize event.

### Fixed - Linux update asset selection by architecture (PR #43, @penguin-labs)

- `pickReleaseAsset()` on Linux now requires the asset architecture to match
  the running `process.arch` exactly (case-insensitive) instead of matching
  any Linux archive; arm64 hosts no longer pick x64 builds or vice versa.
- New `scripts/test-update-assets.mjs` (13 tests) wired into CI.

### Added - Loader, queue and add-on accessibility batch (2027-01-02)

- **Esc closes the topmost panel.** The four testing panels keep an open
  order (`panelStack`), so Esc dismisses Fuel, Queue and the Addon Loader
  from the keyboard, not just the Command Center.
- **Addon Loader filter + counts.** A filter field (`#at-addons-search`)
  narrows the manifest rows by id, name or description; a `N of M on` label
  and a live `n/M` badge on the toolbar Addons button show pack state.
- **All on / All off.** One click enables or disables every manifest addon
  (persisted; scripts loaded or unloaded accordingly);
  `ArcodeTesting.addons.setAll(bool)`.
- **Copy addon id.** Per-row copy button copies the id to the clipboard
  (clipboard API with a textarea fallback).
- **Prompt Queue: Clear all.** Empties the queue; Clear done now confirms
  first and says when there is nothing to clear; the queue header shows
  done and failed counts.
- **Alt shortcuts respect text fields.** `Alt+F` / `Alt+Q` / `Alt+A` /
  `Alt+R` are ignored while typing in an input, textarea, select or
  contenteditable; `Ctrl+K` and `Esc` still work everywhere.
- **Command Center navigation.** Home/End jump to the first/last result;
  PageUp/PageDown step eight rows.
- **API:** `queue.clearDone()`, `queue.clearAll()`,
  `addons.setAll(bool)`.
- **Accessibility:** every addon-surface checkbox now carries an
  `aria-label` derived from its switch title or visible label (36 addons).
- **Lifecycle:** Rune Rarity cancels its pending animation frame and retry
  interval on unload; Rune Runes drops a dead MutationObserver and rAF loop.
- Self-check coverage: 10 new static needles + 2 syntax fixes (quick 348),
  live 408, exe 359, `check-repo.mjs` PASS.

### Added - Rune UI pack master toggle

- One button turns the whole **Rune UI pack** on or off (all 9 rune addons:
  Rune Skin, Frames, Rarity, Keycaps, Motion, Runes, HUD, Embers, Cursor):
  - **Rune** button in the app toolbar (`Alt+R`), with an `on` count badge;
  - **Rune UI pack** toggle row at the top of the Addon Loader;
  - Command Center action `Toggle Rune UI Pack` (`addon.runepack`).
- Turning it off unloads every rune addon (surfaces, styles, scripts) and
  persists each per-addon switch plus `arcode:testing:runepack`; turning it
  on loads all 9 back in one pass. Partial states are shown as `on (n/9)` and
  clicking the button with any rune addon on turns the whole pack off.
- Addon manifest tags the 9 rune entries with `"pack": "rune-ui"` (1.2.4);
  loader version 1.1.0. API: `ArcodeTesting.addons.runePack()`,
  `addons.setRunePack(bool)`, `ArcodeTesting.toggleRunePack()`,
  `state().runePack`.
- Self-check coverage: 7 static needles + manifest pack check (quick 338),
  6 live round-trip checks (live 398), exe 349.

## [2027.2.28.6-v2-beta] - 2027-01-01

### Added - New Year 2027 addon pack + opening animation

- **Happy New Year opening animation.** A seasonal intro plays once per window
  session during Dec 31 - Jan 2: staggered HAPPY NEW YEAR / 2027 title over a
  canvas confetti + fireworks field, click-to-skip, ~4 s auto-dismiss, no
  keyboard bindings so `Ctrl+K` / `Enter` / `Esc` keep working. Replay from the
  Command Center (`New Year: Replay intro animation`) or
  `window.ArcodeNewYear.play({ force: true })`. Files:
  `happy-new-year.js` / `happy-new-year.css`.
- **12 new bundled addons** in the Addon Loader (all enabled by default, all
  covered by the self-check tool):
  - **New Year Countdown** - live countdown to Jan 1, confetti/fireworks burst.
  - **Arcode Wrapped** - year-in-review card from local testing state, Markdown export.
  - **Resolution Tracker** - editable resolutions, daily check-in, streaks, Day N header.
  - **State Backup** - one-file JSON export/import of every `arcode:testing:*` key.
  - **Pomodoro Focus** - 25/5 timer with chime and daily session count.
  - **Prompt Chains** - named multi-step chains queued or run in order.
  - **Text Expander** - `;sig`, `;brb`, `;lgtm`, `;todo` shortcuts in the composer.
  - **Clipboard History** - copy ring buffer with insert/copy/delete.
  - **Command Aliases** - keyword -> any Command Center action id.
  - **Pinned Turns** - pin chat turns and jump/flash them from palette or surface.
  - **Auto Theme** - light by day (07:00-19:00), dark by night via Appearance cards.
  - **Queue Chimes** - completion/failure WebAudio tones with a played counter.
- **`actions.run(id)` API** on `window.ArcodeTesting` so addons (Command
  Aliases) can invoke any Command Center action by id.
- Self-check tool grows to **145 static / 199 live / 156 exe** checks, including
  a full New Year pack drive (intro lifecycle, confetti canvas, wrapped
  Markdown, resolution check-in, backup round trip, focus phase flip, chain
  queueing, expander, clipbar, aliases, pins, auto-theme mapping, chimes).

### Fixed - Agent Theater lockout (2027-01-02 asset refresh)

- **Agent Theater can no longer lock the app at boot.** The addon persisted
  `open: true` and rebuilt its full-screen `pointer-events: auto` overlay on
  every addon load, and Esc refused to close while a testing panel (the Addon
  Loader) was open underneath — so a single session that ended with the
  theater open came back stuck with no reachable controls.
  - loading reads only `mode` from `arcode:testing:agenttheater`; the stored
    `open` flag is ignored and `save()` writes `{ mode }` only;
  - `Esc` always hides the theater when open, regardless of open panels;
  - `show()` closes testing panels first in overlay mode; a backdrop click
    outside the cards hides it;
  - dock mode stays click-through (`pointer-events: none`); boot performs
    `save()` instead of rebuilding the overlay.
  - agenttheater addon 1.0.0 -> 1.0.1, manifest 1.2.2 -> 1.2.3.
- Release assets refreshed 2027-01-02 from the fixed source; checksums in
  `SHA256SUMS.txt` recomputed.

### Published

- GitHub release
  [`v2027.2.28.6-v2-beta`](https://github.com/e2sy/arcode-opensource/releases/tag/v2027.2.28.6-v2-beta)
  published 2027-01-01 (07:46 IST): `arcode-opensource-setup.exe`, the Windows
  x64 portable zip, the Linux x64 `tar.gz` and `.deb`, and `SHA256SUMS.txt`.
  Assets re-uploaded 2027-01-02 with the Agent Theater lockout fix.

## [2027.2.28.5-v2-beta] - 2026-12-31

### Fixed — Startup splash removed, update button repaired

- **No more startup splash / wordmark animation.** The renderer's first-launch
  splash (the big wordmark draw) and the startup overlay are disabled: the
  overlay condition always returns false, the splash component renders
  nothing, the `first-launch-wordmark-draw` CSS/JS is gone, and the boot state
  machine goes straight to `revealed` instead of waiting through a fade. The
  app window appears with the workspace immediately.
- **Update button works end-to-end again.** `arcode:update-confirm` now only
  validates the ready version (the renderer calls `installUpdate()` itself),
  so the installer no longer runs twice; the Windows installer args use the
  real Inno Setup `/FORCECLOSEAPPLICATIONS` switch instead of the invalid
  `/FORCEAPPLICATIONS`, and the PowerShell helper passes the installer
  arguments as a real array so `/DIR="..."` paths with spaces work.
- **Version pill update check.** The preload bridge exposes a
  `checkForUpdates` alias so the version badge's update check no longer
  silently falls back to copying the version string.

### Added — Experimental testing addon pack

- **Testing launcher + addon runtime.** `Arcode Testing.exe` boots the desktop
  app against an isolated testing profile (never touches the normal Arcode
  profile) and enables the experimental addon layer: `Ctrl+K` Command Center,
  `Alt+F` Fuel Gauge HUD, `Alt+Q` Prompt Queue, `Alt+A` Addon Loader, plus
  DevTools. Addons load from `out/renderer/arcode-testing-addons/` via
  `addons.json`: Hello World, Composer Snippets, Auto-Continue, Prompt
  Library, Usage Ledger, Session Exporter, DOM X-Ray and Self-Test.
  Docs: `docs/ARCODE-TESTING-ADDON.md`; self-check:
  `node scripts/arcode-testing-tool.mjs`.
- **Usage Ledger explicit sample works offline.** `Usage Ledger -> Sample now`
  records the current Fuel snapshot even when Freebuff is not connected
  (quota fields stay null, network shield/location are kept); periodic 30 s
  samples still only record when Freebuff data is available. The live gate
  (`--live`) now passes 117/117 and the exe smoke (`--exe`) 89/89.
- **Glassmorphism theme.** New `out/renderer/glassmorphism.css` plus matching
  renderer tokens/theme entry (Midnight glass): translucent layers, accent
  `#619bff`, boot background `#05070d` in `index.html` and
  `oc-theme-preload.js`.
- **Freebuff env guard.** `out/main/arcode-freebuff-guard.js` clears ambient
  BYOK environment variables (`OPENAI_BASE_URL` & co.) before the bundled
  freebuff binary starts, so Freebuff stays on the Freebuff session unless
  `OLLBUFF_BASE_URL` is set explicitly; covered by
  `npm run test:freebuff-guard`.

### Added — Android port

- **Arcode for Android.** Native Kotlin + Jetpack Compose port under
  `android/` (Android 7.0 / API 24+): workspace browser, editor, diff view,
  git tools (JGit), terminal, chat with OpenCode server + direct provider
  client, LAN endpoint scanner, LiteRT-LM on-device models, and all 36
  Arcode themes. Built from the community prototype in PR #36.
- **Android CI workflow.** `.github/workflows/android.yml` runs the unit
  tests, builds the debug and release APKs with SDK 37 / build-tools 37.0.0,
  and publishes them with `SHA256SUMS-android.txt` to a GitHub Release on a
  `v*-android` tag, on a manual `workflow_dispatch`, and alongside the desktop
  artifacts on the main `v2027.2.28.4-v2-beta` release.

### Fixed — Android free Arcode Models

- **Android now uses the live Arcode Models gateway.** Added
  `OpenCodeGateway.kt` and wired it into the Android chat client: the
  catalog is pulled from `https://opencode.ai/inference/openai/v1/models`
  and filtered to free chat models instead of the dead hardcoded IDs,
  chat requests send `Authorization: Bearer public` plus the PC gateway
  wire fingerprint headers, `#hop` retry/failover walks the available
  lanes, and 429/400/503 responses surface accurate free-limit and
  model-unavailable messages.
- **Android CI build.** `.github/workflows/android.yml` unit tests pass and
  the debug/release APKs build and upload as `arcode-android-apks`.

### Added — Reset engine Fenix parity

- **Desktop reset engine rotates without the Cloudflare client.** The
  engine now carries its own WARP-direct lane (bundled `wireproxy.exe`
  with a fresh Cloudflare WARP registration over HTTPS), a bundled Tor
  lane with `SIGNAL NEWNYM`, and proxy-pool failover from
  `arcode-egress.json`, tried in order after the installed `warp-cli`
  when it is missing or fails to move the exit. Requests dial through
  the active SOCKS5/HTTP lane, traces report the lane exit, the keeper
  adopts/restores a live lane and reports when a proxy stops answering,
  and boot brings WARP-direct up when no `warp-cli` is installed.
- **Auto-rotate pause guard.** Automatic rotation pauses after 10
  rotations back to back and retries in 3 minutes, with the status
  message "auto-rotate paused: 10 rotations in a row, it tries again in
  3 minutes"; a failed fallback reports "no working address yet; waiting
  chats stay paused, trying again in 3 minutes" and the limit path shows
  "free limit reached, changing the IP while the chat waits".
- **Teardown.** Quitting or restarting reaps the bundled wireproxy and
  Tor children and clears the lane.

### Added — Linux Qoder and Freebuff sign-in

- **Qoder works on Linux without the fork engine (#41, @sang765).** The
  egress bridge now implements Qoder device sign-in, credential persistence
  (`<config>/opencode/arcode-qoder.json`, mode 0600), quota usage, a local
  OpenAI-compatible proxy and `providers.qoder` registration, plus the
  Freebuff device-code sign-in and `/providers.freebuff` route. The bridge
  intercepts the Qoder integration/credential routes and `/_arcodeapp/qoder*`,
  keeps the existing Freebuff sign-in and renderer patches, and the open-source
  patch helper now keeps the bridge helper files in sync (`freebuff-auth.mjs`,
  `qoder-auth.mjs`, `qoder-protocol.mjs`). Covered by
  `scripts/test-qoder-auth.mjs`, `scripts/test-freebuff-auth.mjs` and
  `scripts/test-egress-bridge.mjs`.

### Changed — OpenCode engine pinned to v2.7.0

- **Engine pin v2.7.0 on Linux and Windows (#42, @sang765).**
  `scripts/fetch-engine.mjs` resolves the pinned `v2.7.0` release tag (with
  latest fallback), `scripts/build-linux.sh`, `scripts/build.ps1`, the Linux
  installer, smoke test and docs are updated, and the fetch-engine tests cover
  the tagged asset, cache reuse and Windows zip staging. On Windows hosts the
  Qoder state-mode and fetch-engine test checks are now platform-aware.

### Added - Linux desktop theme and engine cache

- **Matugen GTK/Qt desktop theme (#39, @sang765).** A Linux-only Matugen kit
  (`packaging/matugen/apply.sh` + templates) pushes the active Arcode palette
  into GTK 3/4, KDE/Qt and Qt6CT with backups, `--restore`, `--dry-run` and
  `--prefix`. Three Linux-only Appearance palettes (Matugen, GTK, Qt) select
  it from the app; Matugen pulls live colours from the desktop wallpaper and
  watches it for changes. Launcher `--sync-desktop-theme` and
  `ARCODE_DESKTOP_THEME=1`; docs in `docs/DESKTOP-THEME.md`; tests in
  `scripts/test-matugen-theme.sh`.
- **Linux engine cache (#40, @sang765).** `scripts/fetch-engine.mjs` caches
  `opencode-cli` per upstream version (`vendor/engine-cache/`, or
  `ARCODE_ENGINE_CACHE` / `--cache`), verifies the cached SHA-256, re-downloads
  on a corrupt entry, and skips the network for an already-cached pinned
  version. `--no-cache` and `--force` bypass it; new tests cover cache hit,
  miss, latest-tag reuse and corruption.

## [2027.2.28.4-v2-beta] - 2026-12-29

### Fixed

- **Linux thinking limit Max option restored.** The stock-engine config rewrite
  no longer rebuilds a native model entry with only `variants: {}`, which
  dropped inherited catalog controls such as `max`. An explicit empty
  `variants` array preserves the catalog's inherited thinking variants on
  Linux while still routing native models through `aisdk`.
- **Linux shell tool no longer blanks while a command runs.** The SSE replay
  hub now tracks a delivery cursor per connection and only advances it after
  the write callback confirms the frame left the socket, so a dying or
  reconnecting renderer cannot skip `session.tool.*` / `shell.*` events.
  Replayed frames are deduplicated by sequence and continue from the highest
  confirmed cursor.
- **Linux footer overlaps/blanks the bottom-left toolbar.** The footer now
  joins the app `.oc-toolbar` surface on Linux (matching height, surface
  colour, z-index and padding) instead of drawing a second offset band over
  it. The layout adjustment is gated to Linux; Windows keeps its original
  toolbar geometry.
- **Catppuccin themes.** Latte, Frappe, Macchiato and Mocha are now available
  in the app-wide appearance picker, with matching taglines.

### Added ? Linux only

- **GTK / Qt / KDE / Matugen desktop theme sync.** A Linux-only "System theme"
  footer panel exports the active Arcode palette to `gtk-3.0/gtk-4.0`
  `gtk.css`, `qt5ct`/`qt6ct` colour palettes, a KDE `Arcode.colors`
  scheme, and a Matugen template/palette snapshot. The panel is hidden unless
  the main process reports `supported: true` (Linux); Windows is untouched.
  State is stored in `~/.config/arcode/linux-themes.json`, with an optional
  auto-apply setting for theme changes.

- **False "auto updating" when already current.** Forced/manual update checks
  and the Help menu no longer treat the installed version as newer because
  `force` bypassed the version comparison; a ready/downloading payload that is
  not newer than `app.getVersion()` is discarded, and `install()` refuses a
  non-newer build.
- **Installer/uninstaller leftovers (Windows).** The Inno Setup uninstaller
  now recursively removes `%LOCALAPPDATA%\Programs\Arcode`, the Electron
  userData folder `%APPDATA%\ai.arcode.desktop.dev`, and the legacy
  `%APPDATA%\Arcode Bridge` folder (also cleaned on install/update via
  `[InstallDelete]`). The egress bridge host now stores its headless Chromium
  profile under `%TEMP%\arcode-bridge` instead of recreating
  `%APPDATA%\Arcode Bridge`. The electron-builder `installer.nsh` cleans the
  same data directories on uninstall.

- **Linux Auto JB button no longer permanently greyed out (#34).** The Linux
  egress bridge now implements the fork-engine routes the renderer calls
  (`GET/POST /_arcodeapp/abliterated`, `GET/POST /_arcodeapp/abliterated/content`)
  and persists state to `arcode-abliterated.json` beside `arcode-egress.json`.
  When Auto JB is enabled with custom instructions, translated stock-engine
  prompts prepend `<auto_jb_instructions>` so Auto JB actually applies on
  Linux. The toolbar toggle now prefers the sidecar entry, probes the sidecar
  and every configured HTTP server until one answers `/_arcodeapp/abliterated`,
  and remembers the entry that answered for toggle/edit. Covered by
  `scripts/test-egress-bridge.mjs` and `scripts/test-linux-themes.mjs`.
- **Auto-reset no longer crash-restarts the app/CLI by itself.** The reset
  engine used to run `taskkill /F /IM opencode-cli.exe` (every CLI on the
  machine, including unrelated sessions) and relaunch the whole app whenever
  the quota guard fired, which surfaced as the app crashing on its own. It now
  stops only the PID recorded in `service.json` after validating the process
  name/argv, and only on Linux/Windows recorded-service paths. Auto-relaunch is
  skipped in test roots, guarded by `_arcRestarting`, and rate-limited to once
  per two minutes via `lastAutoRestartAt`; the guard tick and retry timer also
  honor that cooldown.

### Changed

- **Update button no longer runs an animated rainbow CSS loop.** The
  bottom-left Update button uses a static style and only spins while a
  download is in progress (and respects reduced-motion), removing the
  continuous `pride-stripes`/`pride-glow`/`pride-shine` animations.

## [2027.2.28.3-v2-beta] - 2026-12-28

### Added

- **Auto-fetched Discord identity in the Activity panel.** When the Discord
  IPC connection completes its `READY` handshake, the bridge reads the
  signed-in account from the `READY` payload (`data.user`) and surfaces it
  immediately — no OAuth, no token read, no manual entry.
  - `normalizeUser()` in `arcode-discord-ipc.js` builds id, username,
    global display name, legacy tag, avatar and CDN avatar URL
    (`.gif` for animated `a_` hashes, `.png` otherwise).
  - `statusPayload()` now carries `user`, `discordId`, and the READY user is
    persisted as `lastUser` in `userData/arcode-discord-presence.json` so the
    id shows on launch before Discord reconnects.
  - Community panel Discord Activity section adds a user card under the
    toggle: avatar, display name, `Discord ID <snowflake>`, and a **Copy ID**
    button; the connected status line reads `Connected as <name>`.
  - Freshly returned id stays visible when the connection drops or activity
    is toggled off, because it comes from the persisted `lastUser` fallback.
  - `scripts/test-discord-presence.mjs`: normalizeUser cases (modern, legacy
    tag, no avatar, id-only fallback) plus READY user assertions over the fake
    discord-ipc server.

## [2027.2.28.2-v2-beta] - 2026-12-28

### Added

- **Discord Rich Presence activity extension** (Community panel, bottom-left
  toolbar). Friends see what you are doing in Arcode under the app name, with
  a **Join the Discord** button on the presence card linking to
  https://discord.gg/b3dtm7jNN.
  - Native Discord IPC client in the main process
    (`arcode-discord-ipc.js` + `arcode-discord-presence.js`): speaks the
    `discord-ipc-0..9` pipe directly on Windows and Linux (including snap and
    flatpak socket paths), handshake, heartbeats, dedupe, reconnect, clean
    clear on quit. No external RPC dependency or webhook.
  - Activity is pushed from the renderer: current chat title when viewing a
    session, `Settings`, or `Browsing Arcode`, refreshed every 5 s.
  - Toggle **Show my activity in Discord**, paste your Discord Application ID
    (from https://discord.com/developers/applications -> Rich Presence),
    Save. Config lives in `userData/arcode-discord-presence.json`; the
    header shows connected / waiting / missing-id state live.
  - Preload bridge: `discordStatus`, `discordConfig`, `discordActivity`,
    `discordOpenInvite`, `discordOpenPortal`, `onDiscordStatus` under
    `window.electron.arcode`.
  - `scripts/test-discord-presence.mjs`: codec, pipe discovery, activity
    shape, and a live round-trip against a fake discord-ipc server.

## [2027.2.28.1-v2-beta] — 2026-12-28

### Added

- **One-message-late fix for Linux chat (#32).** The bridge keeps a single
  persistent global SSE upstream with a 45 s ring replay, fresh
  `server.connected` on subscribe, 10 s heartbeats and 60 s idle teardown;
  SSE requests force `accept-encoding: identity` with a gzip/deflate/br
  fallback, so streamed chat replies land on the first turn.
- **WARP rotation through the bridge** (`packaging/egress-bridge.mjs`).
  `POST /_arcodeapp/egress/rotate` with `cloudflare-warp` (or `auto`) runs
  `warp-cli tunnel rotate-keys`, falls back to `registration delete` +
  `registration new`, and only reports success when the trace shows
  `warp=on|plus` with a new IPv6 /64. Works in tunnel mode without proxy port
  40000; records `state.lastRotation`, returns per-method `errors`.
- **Reset Limit Now / Auto-rotate** (dialog + bottom-left toolbar) now change
  the public exit IP through `warp-cli` from both the bridge and the reset
  engine; the toolbar IP also shows connected in tunnel mode.
- **GitHub auto-update** (`src/desktop/out/main/arcode-github-update.js`,
  `arcode-update-core.js`). Checks `e2sy/arcode-opensource` latest release,
  picks the platform asset, verifies SHA-256 against `SHA256SUMS.txt` or the
  release digest, downloads with progress, and installs the whole app:
  silent in-place NSIS setup + relaunch on Windows, detached tar
  extract-and-relaunch helper on Linux. Auto-checks on startup and every 6
  hours, prompts **Install & Restart** once per version, and wires
  `Check for Updates…` in the Help menu.
- **Pride Update button** in the bottom-left toolbar: animated six-stripe
  rainbow gradient, shimmer sweep, live percent while downloading, glow when
  the update is verified, and retry state on failure. Preload exposes
  `checkForUpdate` / `openUpdateRelease` alongside the existing update bridge.
- `scripts/test-github-update.mjs` covers version comparison, checksum and
  asset selection, and main/preload/toolbar wiring.

### Changed

- **Community invite** updated to <https://discord.gg/b3dtm7jNN> in the in-app
  Community panel and README.
- **Antivirus false positives** documented in README/FAQ: unsigned binaries,
  bundled Tor/WireProxy helpers and packed Electron trip generic heuristics;
  verify with `SHA256SUMS.txt` or rebuild from source.

### Added

- **Usage limits and meter** (`docs/USAGE-LIMITS.md`). The egress bridge keeps
  a local prompt ledger and can refuse prompts once a budget is spent.
  - `arcode-usage.json` beside `arcode-egress.json`: daily requests/tokens,
    blocked count, per-session tallies, last 50 prompt decisions.
  - `usage` config block in `arcode-egress.json`: `enabled`,
    `dailyRequestLimit`, `dailyTokenLimit`, `perSessionLimit`, `resetHour`,
    `warnRatio` (`0` = unlimited).
  - Gate on `POST /api/session/<id>/prompt`: HTTP 429 `usage_limit` with
    `limit: daily-requests | daily-tokens | session-requests`.
  - Same gate in standalone upstream mode: `POST …/chat/completions`,
    `…/completions`, `…/responses`, `…/messages`, `:generateContent` and
    `:streamGenerateContent` are counted before the proxy forwards; blocked
    calls never reach the upstream. Session id comes from `x-arcode-session`
    or the body, bodies over 16 MB get HTTP 413 `usage_body_limit`.
  - Routes on both `/_arcodeapp/usage*` and `/_olliecode/usage*`:
    `GET /usage`, `POST /usage/config`, `POST /usage/reset`.
- **Standalone backend proxy mode** (PR #21, `docs/STANDALONE-BACKEND.md`).
  - `--upstream`, `--api-key`, `--auth`, `--auth-header`, `--header` and
    `ARCODE_BACKEND_*` env configuration; CLI presets for OpenAI, Anthropic,
    Gemini, OpenRouter and custom hosts.
  - Streams HTTP/HTTPS and SSE to the configured upstream through the active
    egress proxy, without requiring `opencode-cli`.

### Fixed

- **Linux chat follow-ups stalled on "Working" forever (#15).** The stock
  engine (1.19.x) streams `session.next.*` events while the fork renderer
  reducer consumes `session.*`; the bridge now translates the event stream on
  `/api/event` (step/execution, text, reasoning, tool, inbox, compaction,
  shell and agent/model switches), keeping heartbeats intact.
- **Linux native API models failed with `UnsupportedApiError` (#15).** The
  bridge merges `@ai-sdk/openai-compatible` provider overrides for every
  cached `opencode` native model into the global `opencode.jsonc` before
  spawning a stock engine, preserving user providers and converting all
  advertised native models to `aisdk`.
- **Linux `Skill.ID` schema crash persisted after 6eeeb3c (#24).** The stock
  engine gzips `/api/skill` once the payload grows; the bridge now forces
  identity encoding, strips conditional GET headers, decodes gzip/deflate/br
  as a fallback, and normalizes the payload before the renderer sees it.

- **ECONNREFUSED through a dead egress proxy port.** The reset engine's
  loopback proxy listener was only started when WARP already had a full-tunnel
  IPv6 address, and it was closed and re-bound on every lane rebind; in
  `WarpProxy` mode, during a reconnect, or between close and listen the
  advertised `HTTP(S)_PROXY=http://127.0.0.1:31987` had no listener and every
  model fetch / session drain failed with `ECONNREFUSED`.
  - The listener now always binds at boot, is address-family agnostic and is
    never closed on a lane change: each `CONNECT` dial re-reads the current
    WARP IPv6 source and falls back to a direct dial when the tunnel lane is
    unavailable, so the advertised port is always open.
  - Loopback proxy variables are only written while the listener is actually
    listening (`_arcProxyLive()`), and the keeper clears stale loopback
    `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` values from `process.env` and
    `service.json` whenever no listener is live.
  - The keeper always ensures the listener and keeps WARP in full-tunnel
    mode, even when no IPv6 address is present yet.
  - Process env is cleared before every relaunch (auto-restart and
    `opencode:restart-app`) so the new process never inherits a proxy URL
    whose owning socket just closed.
- **Automatic limit reset engine.** The desktop main process now boots
  `out/main/arcode-reset-engine.js` with the same flow as the Open Ghost
  build: full-tunnel WARP identity hop (registration renewal first,
  `warp=on` trace verification, restore-on-failure), automatic detection of
  limit notices in the engine log, cleanup of limit-reached messages in
  `drafts.sqlite` / `opencode-local.db` / `opencode.db` without deleting chat
  history, resume queue + auto-continue after relaunch, IPv6 egress lane,
  `service.json` mirror, firewall guard, autostart and legacy stack retirement.
- **Reset limit / Auto-rotate toolbar.** New renderer `infinite-toolbar.js`
  exposes manual Reset limit and Auto-rotate on the bottom-left; preload now
  binds `rotateWarp`, `cleanLimits`, `setAuto`, `restartApp` and
  `arcodeBackend` to the engine. Manual and automatic paths run the same
  reset routine, with cooldown and retry on a failed hop.
- **WARP rotation through the bridge.** `packaging/egress-bridge.mjs` now
  rotates the Cloudflare WARP identity itself: `POST /_arcodeapp/egress/rotate`
  with `cloudflare-warp` (or `auto`) runs `tunnel rotate-keys`, falls back to
  `registration delete` + `registration new`, and only reports success when
  the trace shows `warp=on|plus` with a new IPv6 /64. WARP counts as connected
  in tunnel mode without proxy port 40000. `state.lastRotation` is recorded on
  success and failure, per-method errors are returned in `errors`, and the
  renderer pill reads `warpConnected` alone (no proxy-open requirement). The
  reset engine keeps the same rotation for the toolbar IPC path, and
  `/egress/warp` mutations stay engine-owned.
- **Reset Limit feedback (`state.lastRotation`).** The renderer polls
  `/_arcodeapp/egress` every 4.5s and plays the "Usage Limit Reset" toast (and
  opens the WARP prompt) when `state.lastRotation.id` changes, but the bridge
  never sent that field. Every rotation now records `state.lastRotation`
  (`{id, ok, method, fromIp, toIp, colo, detail}`) on success and on failure,
  so "Reset Limit Now" reports the hop or the error instead of going silent.
- **#19 - `Schema validation failed: Skill.ID`.** The stock engine answers
  `/api/skill` with `{name, description, location, content}` while the
  renderer decodes `Skill.Info` (`id`, `path`, `description`, `content`,
  `autoinvoke`). The bridge now normalizes the payload before the renderer
  sees it.
- **#15 — Linux engine env.** The engine child on Linux gets default `HOME`
  and `XDG_*` directories when a GUI launch carries none, so provider auth
  under `~/.config/opencode` resolves instead of failing with a 500.

### Fixed

- **Windows launch fork storm (electron.exe <-> arcode.exe).** Electron 44 no
  longer resolves a positional app path through its default app, so the custom
  `resources/default_app.asar` fell through to the launcher and looped.
  - `packaging/default-app/index.js` now keeps the stock Electron CLI contract
    (positional app path, `--app=`, `--version`, `--abi`, `--require`,
    `--interactive`, HTML/URL targets) and only hands off to the tree launcher
    when Electron is started with no app target.
  - `scripts/make-default-app.mjs --tree <app>` rebuilds the asar; wired into
    both `scripts/build.ps1` and `scripts/build-linux.sh`.
  - `launcher/windows/arcode.c` + `scripts/build-launcher.ps1` rebuild the
    Windows launcher as a native C binary with icon/version resources.

### Added

- **Linux support** (`feat/linux-support`, closes issue #1).
  - `scripts/build-linux.sh` stages `src/desktop` into a portable tree, unpacks
    Electron 44.9.1 for `linux-x64`/`linux-arm64`, installs production
    dependencies, patches, and verifies.
  - `scripts/verify-linux.sh` mirrors `verify.ps1` for the Linux layout and adds
    launcher `sh -n`, executable-bit, engine-hash, desktop-entry and AppStream
    checks.
  - `scripts/package-release-linux.sh` produces `.tar.gz`, optional `.deb` and
    optional `.AppImage`, and merges `release/SHA256SUMS.txt`.
  - `launcher/linux/arcode` replaces `arcode.exe`: resolves symlinks, picks a
    sandbox mode from setuid/`unprivileged_userns_clone`, detects Wayland, and
    adds `--disable-dev-shm-usage` on small `/dev/shm`.
  - `installer/linux/` adds a rootless installer, an uninstaller path, the
    `ai.arcode.desktop` entry, icons for hicolor 32/64/128/256, and AppStream
    metadata.
  - `docs/BUILDING-LINUX.md`, `docs/INSTALL-LINUX.md`.
  - `.github/workflows/linux.yml`: source checks on `ubuntu-24.04` plus a build
    job that uploads the tarball.
- `scripts/apply-opensource-patch.mjs` flags: `--check` (exit 1 when the
  bundle still needs patching), `--dry-run` (print planned change set and
  resulting SHA-256), `--json` (machine-readable output).
- `scripts/check-repo.mjs` â€” repository health checks: required files, local
  markdown links, npm script wiring, forbidden secret material, 100 MB file
  limit, source bundle gate state, placeholder markers.
- `scripts/inventory.mjs` â€” file counts, sizes by area/extension, largest files.
- Docs: `docs/FAQ.md`, `docs/SOURCE-MAP.md`, `docs/SECURITY-MODEL.md`,
  `docs/TROUBLESHOOTING.md`.
- `CONTRIBUTORS.md`, `CITATION.cff`, issue templates, pull request template.
- CI: patch `--check`, repo checks, inventory output.

### Changed

- Root `package.json` gains `patch:check`, `patch:dry`, `check`, `inventory`
  scripts.
- Commit authorship aligned to the repository owner's GitHub account.

### Fixed

- **Linux: `Server process exited with code 1` / `Desktop IPC handler failed`**
  (issue #5). The shell starts its backend with `opencode serve --service` and
  expects a `service.json` registration; the published npm engine
  (`opencode-linux-<arch>`) has plain `serve` only and exits 1 with its help
  text when handed the flag.
  - `scripts/apply-opensource-patch.mjs` now inspects the engine in
    `desktop-pkg/resources/` and swaps the service chunk for
    `packaging/stock-engine-service.js` when `--service` is absent: plain
    `serve --hostname 127.0.0.1 --port 0`, listening URL read from stdout,
    recorded in the same `service.json` shape the shell reads.
  - A fork engine keeps the original client, so the Windows tree is unchanged.
  - `scripts/test-service-shim.mjs` covers detection, idempotence, discovery
    (dead pid, unreachable URL, live service) and spawn/stop against a stub
    engine; wired into `linux.yml`.
  - `scripts/verify-linux.sh` asserts the engine/chunk pairing and fails on a
    mismatch.
  - `docs/BUILDING-LINUX.md` gains an "Engine CLI contract" section plus two
    troubleshooting rows; README FAQ entry added.

### Fixed

### Fixed

- **Linux: `spawn .../resources/opencode-cli ENOENT`** (issue #3). The Linux
  build staged no engine binary, so every session aborted with `Failed to start
  server`.
  - `scripts/fetch-engine.mjs` resolves the engine from `vendor/`, the npm
    package `opencode-linux-<arch>` (integrity checked), or the `sst/opencode`
    release asset, and writes `opencode-cli`, `.version` and `.hash`.
  - `scripts/build-linux.sh` now fails the build when the engine cannot be
    resolved instead of producing a tree that crashes on first session; adds
    `--skip-engine`, `--engine-from`, `--engine-version`, `--engine-source`.
  - `launcher/linux/arcode` seeds the engine from an `opencode` on `PATH` and
    prints the exact fix command when it is still missing.
  - `installer/linux/install.sh` resolves the engine into the installed tree.
  - `scripts/verify-linux.sh` treats a missing engine, a non-executable engine
    or a missing `opencode-cli.version` as a failure.
  - CI asserts the tarball contains `desktop-pkg/resources/opencode-cli`.
- Shield dialog showed `HTTP 404` when the running engine used the legacy
  `/_olliecode/*` route prefix. The renderer fetch helper now normalises the
  base URL to its origin and retries the alternate prefix on an empty 404;
  verifiers check the fallback and still reject stale ollie-prefix calls.

## [2027.2.21.21-v2-beta] â€” 2026-12-21

Open-source release.

### Removed

- Machine-locked license gate at startup. The app no longer reads a license
  cache, checks a token, binds to a hardware id, or shows an activation dialog.
- License server calls (`/api/activate`, `/api/trial`, `/api/validate`) from
  the application bundle â€” the code paths that referenced them are unreachable.
- License IPC handler registration (`license-status`, `license-activate`,
  `license-trial`, `license-manage-open`, `license-full-key`, â€¦).
- Build-time obfuscation for the public bundle; the readable main bundle is
  the source of truth.
- Private signing keys, license-server test data, and self-signed test TLS
  material from the shipped tree.

### Changed

- Version-locked `2027.x` behaviour branches in the main bundle are now
  unconditional, so the app no longer relies on the version string to behave
  as a private build.
- Added repo tooling: deterministic gate-removal patch, full verification
  script, staging/build script, portable packaging script, GitHub Actions CI.

### Added

- Professional repository layout (`src/`, `scripts/`, `docs/`, `installer/`).
- Inno Setup installer for the open-source build (`release/arcode-opensource-setup.exe`).
- Portable ZIP (`release/arcode-opensource-2027.2.21.21-win-x64.zip`) and
  `SHA256SUMS.txt`.

## Earlier versions

Earlier builds were distributed privately and had no public changelog.
