# Third-Party Notices

Arcode is built on open-source software. This repository distributes the
compiled runtime under MIT, but bundled components remain under their own
licenses. Full license texts ship with the runtime and inside the app
(Settings → About → Third-party notices).

## Bundled components

| Component | Location | License |
| --- | --- | --- |
| Electron | `app/electron/` | MIT — full text in `app/electron/LICENSE`; Chromium third-party licenses in `app/electron/LICENSES.chromium.html` |
| Chromium / V8 / Blink | `app/electron/` | BSD-style and other open-source licenses (see `LICENSES.chromium.html`) |
| OpenCode engine (`opencode-cli.exe`) | `app/desktop-pkg/resources/opencode-cli.exe` | MIT (OpenCode) — rebranded build |
| freebuff engine | `app/freebuff/freebuff.exe` | MIT (OpenCode-derived) |
| ripgrep | `app/freebuff/rg.exe` | MIT / Unlicense |
| tree-sitter runtime | `app/freebuff/tree-sitter.wasm` | MIT |
| Tor | `app/deps/tor/` | BSD 3-Clause |
| WireProxy | `app/deps/wireproxy/wireproxy.exe` | GPL-3.0 |
| curl-impersonate | `app/deps/impersonate/curl-impersonate.exe` | curl license + bundled component licenses; texts in `app/deps/impersonate/LICENSE*` |
| Fonts in document previews | `app/desktop-pkg/out/renderer/assets/` | SIL Open Font License 1.1; notices in-app |

## npm dependencies (inside `app/desktop-pkg/node_modules`)

Included in the portable runtime: `@lydell/node-pty`, `@zip.js/zip.js`,
`electron-context-menu`, `electron-log`, `electron-updater`, `ffi-rs`,
`lighthouse`, and their transitive dependencies. Each package keeps its own
`LICENSE` file in its directory.

## Project relationship

Arcode is an independent distribution built on top of the open-source OpenCode
project (MIT). Upstream copyright holders retain all rights to their work. This
repository is not affiliated with or endorsed by them.
