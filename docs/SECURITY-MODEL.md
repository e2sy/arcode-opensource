# Security Model

This document states the trust boundaries of the Arcode Open Source
distribution: what runs, what it can reach, and what the repository guarantees.

## Trust boundaries

| Boundary | Runs with | Can do |
| --- | --- | --- |
| `app/arcode.exe` launcher | User rights | Starts `electron\electron.exe desktop-pkg` |
| Electron main process | User rights | Windows, IPC, PTY, local files, network (as the app) |
| Preload bridge | Renderer | Exposes a narrow `window.electron` API via `contextBridge` |
| Renderer | Chromium sandbox | UI only; no direct Node access |
| Engine (`opencode-cli.exe`) | User rights | Sessions, tools, model calls — launched by the main process |
| Offline helpers (`deps/`, `freebuff/`) | User rights | Invoked by the app when the corresponding feature is used |

Electron's `webPreferences` in the main bundle are left as shipped by the
upstream build (context isolation on, Node integration off in the renderer).
The activation dialog the licensed build created with `nodeIntegration: true`
is never opened because the gate that opened it is unreachable.

## What the open-source patch guarantees

Verified by `scripts/verify.ps1` and `scripts/check-repo.mjs`:

1. **Gate unreachable.** `Wt()` returns before any license check, dialog,
   heartbeat, or quit path.
2. **No license IPC handlers.** `sn()` returns before registering them.
3. **No version-locked behaviour.** No `2027.x` checks remain in the main
   bundle; the app cannot silently behave differently on a version string.
4. **No secrets in the repository.** No signing keys, no issued-license
   database, no self-signed test TLS material.
5. **Engine integrity.** `opencode-cli.exe` matches
   `resources/opencode-cli.exe.hash`.
6. **Source parity.** `app/desktop-pkg/out/main/index.js` and
   `src/desktop/out/main/index.js` are byte-identical.

## What ships in the runtime

- `electron/` — stock Electron 44.9.1 binaries and license texts.
- `desktop-pkg/` — the Electron app from `src/desktop` plus `node_modules/`.
- `deps/`, `freebuff/` — offline networking and search helpers.
- `arcode.exe` — small .NET launcher.

No component is signed with a code-signing certificate, which is why
SmartScreen may warn on a fresh download. Verify hashes against
`release/SHA256SUMS.txt`.

## Network behaviour

- **Licensing:** none. `/api/activate`, `/api/trial`, `/api/validate` are not
  called; the licensing client is unreachable.
- **Updates:** the app's normal update check (unless disabled in settings).
- **Features:** whatever model providers and package registries you configure.

## Reading the bundle before running

```powershell
# Find every outbound URL in the main process
Select-String -Path src\desktop\out\main\*.js -Pattern 'https?://' -AllMatches |
  ForEach-Object { $_.Matches.Value } | Sort-Object -Unique

# Confirm the gate returns immediately
Select-String -Path src\desktop\out\main\index.js -Pattern 'async function Wt'
```

## Reporting

Report vulnerabilities through a private GitHub Security Advisory. See
[`../SECURITY.md`](../SECURITY.md).
