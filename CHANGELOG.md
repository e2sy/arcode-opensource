# Changelog

All notable changes to Arcode are documented here. Versions follow the
application's own version scheme (see `app/VERSION`).

## [Unreleased]

### Added

- **Linux Tor install prompt and `.deb` recommendation.** The `.deb` now
  declares `Recommends: tor`, so `apt install` brings in Tor with the package.
  When Tor is still missing (AppImage, tarball or `dpkg -i` without recommends),
  the launcher shows an **Install Tor?** prompt with the distro-specific
  command (`apt`, `dnf`, `pacman`, `zypper`, `apk`, `xbps`, `eopkg`; guidance
  for Gentoo and NixOS). The prompt offers `pkexec` auto-install, copy command,
  Tor's download guide and "Don't ask again"
  (`~/.config/arcode/no-tor-prompt`); `ARCODE_NO_TOR_PROMPT=1` skips it. Tor on
  `PATH` or in `deps/tor/` suppresses the prompt.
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

- **Linux stock-engine chat (`native` API models and follow-up prompts).**
  Linux builds/installs now pin the official `sst/opencode` GitHub release
  **`v2.6.7`** instead of npm `1.19.6`. The old stock engine was missing the
  API needed for native API models (`UnsupportedApiError ... native`) and
  follow-up prompts.
  `scripts/fetch-engine.mjs` supports `--source github --version 2.6.7` and
  the build, installer and `npm run engine:linux` default to that pin; the
  patcher keeps the stock shim + egress bridge on every tree and
  `verify-linux.sh` requires the `2.6.7` version/hash.
- **Linux reset cleanup ignored XDG paths and left the engine running.**
  `executeResetLimit()` ran Windows `taskkill /F /IM opencode-cli.exe` on
  Linux and hardcoded `~/.config` / `~/.local/state` / `~/.local/share`.
  The reset engine now honors `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and
  `XDG_DATA_HOME`, validates the recorded bridge PID/loopback URL and
  `/proc/<pid>/cmdline` (`egress-bridge.mjs` / `bridge-app` + exact
  `--state` path), sends `SIGTERM` on non-Windows, and removes the XDG state
  file. Windows semantics are unchanged.
- **Linux auto-continue after a limit reset could never start.** The reset
  engine resolved its CLI binary as `opencode-cli.exe` only, while Linux ships
  `resources/opencode-cli` with no `.exe`. After a reset/relaunch the resume
  pass returned silently with the queued chat still waiting. It now checks the
  platform names from the main-process resolver (`opencode-cli.exe` /
  `opencode.exe` on Windows, `opencode-cli` / `opencode` elsewhere) under
  `app/resources` and `process.resourcesPath`.
- **Older engine crashes on a `session_v2` database (`Database is not empty
  and has no session table`).** After a newer engine migrates the shared
  database, a bundled engine that only knows the legacy `session` table exits
  before listening. `packaging/egress-bridge.mjs` now recovers once on that
  exact error: it moves `opencode.db*` and `opencode-local.db*` into
  `db-backup-<timestamp>` (the same layout as `scripts/repair-db.ps1`), logs
  the backup path, and retries the engine with a fresh database. Old data is
  preserved in the backup folder.
- **`Schema validation failed: Skill.ID`.** The `/api/skill` Skill.Info
  rewrite in the bridge was skipped when the engine compressed the response,
  so a stock payload reached the renderer without `id`. The bridge now forces
  `accept-encoding: identity` for `/api/skill` before proxying.
- **`h(...).filter is not a function` in the worktree picker.** The stock
  HTML fallback for `/api/worktree` returned `{location,data:[]}` while the
  renderer expects a raw `Worktree.List` array, and the route's selector
  returned missing/non-array `worktrees`/`items` unchecked. The compat route
  now answers `[]` and the selector falls back to `[]`.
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
- **WARP ownership.** `packaging/egress-bridge.mjs` is read-only for WARP:
  `/egress/rotate` and mutating `/egress/warp` actions are refused with the
  engine ownership message, while status reads and `state.lastRotation`
  feedback keep working.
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
