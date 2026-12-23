# Architecture

Arcode is a Windows x64 desktop application delivered as a portable directory.
The folder is self-contained: there is no installer-only payload and no
network dependency for startup.

## Process chain

```
app/
â”œâ”€ arcode.exe                  native Win32 launcher (24 KB)
â”œâ”€ electron/electron.exe       Electron 44.9.1 runtime (Chromium)
â”‚   â”œâ”€ desktop-pkg/            Electron app root (package.json -> out/main/index.js)
â”‚   â”‚   â”œâ”€ out/main/           Main process bundle + code-split chunks
â”‚   â”‚   â”œâ”€ out/preload/        contextBridge preload (index.cjs)
â”‚   â”‚   â”œâ”€ out/renderer/       SPA: index.html, main-*.js, CSS, fonts, wasm
â”‚   â”‚   â”œâ”€ resources/          opencode-cli.exe engine + integrity hash + icons
â”‚   â”‚   â””â”€ node_modules/       Runtime npm dependencies (node-pty, ffi-rs, ...)
â”‚   â”œâ”€ deps/                   Offline helpers: Tor, WireProxy, curl-impersonate
â”‚   â”œâ”€ freebuff/               Auxiliary engine: freebuff.exe, rg.exe, tree-sitter.wasm
â”‚   â””â”€ shortcuts/              Legacy shortcut compatibility shim
â””â”€ VERSION                     Application version string
```

### 1. Launcher â€” `arcode.exe`

A small native Win32 C launcher (`launcher/windows/arcode.c`, built by
`scripts/build-launcher.ps1`). It resolves its own directory, verifies the
Electron layout exists, clears `ELECTRON_RUN_AS_NODE`, and starts:

```
electron\electron.exe desktop-pkg
```

It is deliberately dumb: no update logic, no network access, no license checks.

### 2. Electron runtime â€” `electron/`

Stock Electron 44.9.1 (Chromium) binaries: `electron.exe`, `ffmpeg.dll`,
`icudtl.dat`, `resources.pak`, `v8_context_snapshot.bin`, Vulkan/SwiftShader
DLLs and locale packs. `app/electron/LICENSE` and
`app/electron/LICENSES.chromium.html` carry the upstream license texts.

### 3. Electron app â€” `desktop-pkg/`

`package.json` declares `"main": "./out/main/index.js"` and `"type": "module"`.
The bundle is a Rolldown output, split into:

- **Main process** (`out/main/index.js` + `Latch-*.js`, `desktop-*.js`, etc.):
  window lifecycle, IPC handlers, terminal/PTY service, theme system, update
  feed, local CLI discovery, and the shell that boots the renderer.
- **Preload** (`out/preload/index.cjs`): a minimal `contextBridge` surface under
  `window.electron` (`windowID`, storage snapshot, theme helpers, update
  callbacks, app metadata). It replaces Node integration in the renderer.
- **Renderer** (`out/renderer/`): a single-page application (`index.html` â†’
  `assets/main-*.js`) with bundled fonts, audio cues, WebAssembly document
  preview engines (`docx`, `pptx`, `xlsx`) and code-splitting chunks.

### 4. Engine â€” `resources/opencode-cli.exe`

The heavy lifting (agent runtime, tool execution, session state) lives in the
bundled OpenCode CLI binary, rebranded for Arcode. The desktop shell discovers
it via `resources/opencode-cli.version` and validates it against
`opencode-cli.exe.hash` (SHA-256).

### Egress bridge host â€” `resources/bridge-app/`

`resources/egress-bridge.mjs` answers the `/_arcodeapp/egress*` and
`/_olliecode/egress*` routes the renderer's Usage Shield calls, proxies every
other request (including SSE) to the engine, and owns IP rotation. It runs
inside `resources/bridge-app/`, a minimal Electron app, rather than as
`electron.exe bridge.mjs` with `ELECTRON_RUN_AS_NODE=1`: builds with the
RunAsNode fuse disabled ignore that variable and the child would boot the full
application instead, recursing into a process explosion. The bridge holds a
`bridge.json` lock per state file, so a second start adopts the running
instance instead of spawning another engine.

### 5. Offline helpers â€” `deps/`

- `deps/tor` â€” Tor client plus GeoIP database.
- `deps/wireproxy` â€” userspace WireGuard proxy.
- `deps/impersonate/curl-impersonate.exe` â€” TLS-fingerprint-preserving HTTP
  client used by certain tool integrations.

### 6. Auxiliary engine â€” `freebuff/`

`freebuff.exe` (OpenCode-derived binary), `rg.exe` (ripgrep) and
`tree-sitter.wasm` for fast code search and parsing.

## What the open-source patch does

The licensed build replaced parts of `out/main/index.js` with a gate:

1. `Wt()` ran on `app.whenReady()` â€” checked a cached license token, opened an
   activation window, or quit the app.
2. `sn()` registered license IPC handlers that the renderer settings page
   called (`arcode:license-status`, `arcode:license-manage-open`, â€¦).
3. A 24-hour trial and server activation flow talked to an Ed25519-signed
   license API.

This release disables (1) and (2) at their entry points and folds the
version-locked `2027.x` branches into constants. The licensing class remains
in the bundle as unreachable dead code; no runtime path reaches it, no network
call is made, and no key is read. Details and exact anchors are in
[`PATCHING.md`](PATCHING.md).

## Data and state

Arcode stores user state under the standard Electron `userData` directory
(`%APPDATA%\arcode-electron` on Windows) and runtime caches under the app's
own directories. No state is sent to a license server.

## Linux layout

The Linux build keeps the same portable shape; only the launcher and the
runtime binaries differ.

```
build/linux/arcode/
|-- arcode                  POSIX sh launcher (launcher/linux/arcode)
|-- VERSION
|-- electron/               Electron 44.9.1 linux-x64 runtime
`-- desktop-pkg/            Electron app root (package.json -> out/main/index.js)
    |-- out/main/           Main process bundle
    |-- out/preload/        contextBridge preload (index.cjs)
    |-- out/renderer/       SPA: index.html, assets, fonts, wasm
    |-- resources/          opencode-cli (no .exe), .hash, .version, icons/
    `-- node_modules/       Runtime npm dependencies, built for linux
```

Differences from Windows:

| Area | Windows | Linux |
| --- | --- | --- |
| Launcher | `arcode.exe` (native C) | `arcode` (`/bin/sh`) |
| Engine name | `opencode-cli.exe` | `opencode-cli` |
| Sandbox | OS-managed | setuid `chrome-sandbox` or user namespaces, else `--no-sandbox` |
| Window | frameless, rounded corners | native decorations; transparency off |
| State | `%APPDATA%\arcode-electron` | `$XDG_CONFIG_HOME/arcode-electron` |
| Offline helpers | `deps/`, `freebuff/` | `deps/` via `scripts/fetch-deps.mjs` (WireProxy, curl-impersonate); Tor from `PATH`; `freebuff/` Windows-only |

`out/main/index.js` already branches on `process.platform` for the CLI binary
name (`opencode-cli` vs `opencode-cli.exe`), the machine-id source
(`/etc/machine-id`, `/var/lib/dbus/machine-id`), the config root
(`$XDG_CONFIG_HOME`), and window transparency, so no bundle patch is needed
for Linux. The build scripts and the launcher carry the platform work.
