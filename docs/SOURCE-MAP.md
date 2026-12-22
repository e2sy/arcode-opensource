# Source Map

Where to find things. Paths are relative to the repository root.

## Top level

| Path | What it is |
| --- | --- |
| `README.md` | Project overview, downloads, quick start, FAQ summary |
| `LICENSE` | MIT license text for the project |
| `CHANGELOG.md` | Release history |
| `THIRD_PARTY_NOTICES.md` | Bundled component licenses |
| `CONTRIBUTING.md` / `CODE_OF_CONDUCT.md` / `SECURITY.md` | Contribution rules and reporting |
| `package.json` | Repo scripts (`patch`, `check`, `verify`, `build`, `inventory`, …) |

## `src/desktop/` — readable application source

| Path | What it is |
| --- | --- |
| `package.json` | Electron app manifest: name, version, `main`, runtime deps |
| `out/main/index.js` | Main process bundle — window lifecycle, IPC, PTY, theme, updater |
| `out/main/Latch-*.js`, `desktop-*.js`, `effect-*.js`, … | Main-process code-split chunks |
| `out/preload/index.cjs` | `contextBridge` preload surface |
| `out/renderer/index.html` | Renderer entry document |
| `out/renderer/assets/main-*.js` | Renderer application bundle |
| `out/renderer/assets/*.wasm` | Offline document engines (DOCX/PPTX/XLSX) |
| `out/renderer/assets/*.woff2`, `*.ttf` | Bundled fonts |
| `resources/opencode-cli.exe` | Bundled OpenCode engine (not in git — release archive only) |
| `resources/opencode-cli.exe.hash` | SHA-256 of the engine binary |
| `resources/opencode-cli.version` | Engine version string |
| `resources/icons/` | App icons |

## `scripts/`

| Script | Purpose |
| --- | --- |
| `apply-opensource-patch.mjs` | Deterministic gate removal. Flags: `--check`, `--dry-run`, `--json` |
| `check-repo.mjs` | Repo health checks: links, required files, secrets, sizes, gate state |
| `inventory.mjs` | File counts, sizes, areas, largest files |
| `verify.ps1` | Runtime + source verification (gate, secrets, payload, hashes) |
| `build.ps1` | Stage `src/desktop` → `app/desktop-pkg`, patch, verify, installer, archive |
| `package-release.ps1` | Portable zip + `SHA256SUMS.txt` |
| `build-linux.sh` | Stage, unpack Electron, install deps, patch, verify (Linux) |
| `verify-linux.sh` | Linux tree verification: gate, secrets, exec bits, desktop entry |
| `package-release-linux.sh` | Linux `.tar.gz` / `.deb` / `.AppImage` + merged checksums |
| `fetch-engine.mjs` | Resolves the Linux engine binary into `desktop-pkg/resources` (vendor, npm, GitHub) |

## `installer/`

| Path | Purpose |
| --- | --- |
| `arcode-opensource.iss` | Inno Setup 6 script: per-user install, no admin, uninstaller |
| `linux/install.sh` | Rootless Linux installer: prefix copy, launcher link, icons, desktop entry |
| `linux/ai.arcode.desktop` | Freedesktop menu entry (`Exec=arcode`, `Icon=ai.arcode.desktop`) |
| `linux/ai.arcode.desktop.metainfo.xml` | AppStream component for software centres |

## `docs/`

| Doc | Content |
| --- | --- |
| `ARCHITECTURE.md` | Process chain, runtime layout, data/state |
| `BUILDING.md` | Prerequisites, build commands, troubleshooting |
| `BUILDING-LINUX.md` | Linux prerequisites, build flags, native modules, troubleshooting |
| `INSTALL-LINUX.md` | Linux install paths, state locations, uninstall |
| `PATCHING.md` | Anchors and replacements, post-conditions |
| `RELEASING.md` | GitHub push and release steps, checklist |
| `SECURITY-MODEL.md` | Trust boundaries, what ships, what does not |
| `SOURCE-MAP.md` | This file |
| `FAQ.md` | Common questions |

## `app/` — staged runtime (git-ignored)

| Path | What it is |
| --- | --- |
| `arcode.exe` | .NET Win32 launcher |
| `desktop-pkg/` | Electron app root (mirrors `src/desktop`, plus `node_modules/`) |
| `electron/` | Electron 44.9.1 runtime |
| `freebuff/` | Auxiliary engine + ripgrep + tree-sitter |
| `deps/` | Tor, WireProxy, curl-impersonate |
| `shortcuts/` | Legacy shortcut shim |
| `VERSION` | Application version |
| `OPEN-SOURCE.txt` | Ship note |

## `release/`

Built artifacts and checksums. Binaries are git-ignored and attached to GitHub
Releases; `SHA256SUMS.txt` is tracked.

## `launcher/`

| Path | Purpose |
| --- | --- |
| `linux/arcode` | POSIX `sh` launcher: symlink resolution, sandbox selection, Wayland detection |

## Must not exist anywhere in the tree

- `private.pem`, `public.pem`, `server-key.pem`, `server-cert.pem`
- `licenses.json`, `license.json`
- a `license-server/` directory

`scripts/check-repo.mjs` and `scripts/verify.ps1` fail if any of these appear.
