# Contributing to Arcode (Open Source)

Thanks for stopping by. This repo is deliberately small and simple to work on.

## Ground rules

1. **No license gate, no activation, no trial.** This release exists to be free
   and open. PRs that add licensing, telemetry gates, HWID checks, or paywalls
   will be closed.
2. **No private material.** Never commit signing keys, license databases,
   customer data, or local build caches.
3. **Keep verification green.** `scripts/verify.ps1` is the contract. Run it
   before opening a PR.

## Development loop

```powershell
# From the repo root
node scripts\apply-opensource-patch.mjs src\desktop
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1 -SkipInstaller
```

`src/desktop` is the source of truth for the desktop application bundle.
`app/desktop-pkg` is the staged runtime that `build.ps1` refreshes from it.

## What to edit

| Area | Location |
| --- | --- |
| Main process (window, IPC, license-gate cleanup) | `src/desktop/out/main/index.js` |
| Preload bridge | `src/desktop/out/preload/index.cjs` |
| Renderer bundle / assets | `src/desktop/out/renderer/` |
| Packaging scripts | `scripts/` |
| Installer | `installer/arcode-opensource.iss` |
| Docs | `docs/`, `README.md` |

The main bundle is a rolled-up, minified ESM file. Edit it carefully and keep
the open-source patch markers intact (`/* arcode-open-source: no license gate */`).

## Submitting a PR

- One topic per PR, with a clear before/after.
- Include the `verify.ps1` output in the PR description.
- For bundle changes, mention whether `apply-opensource-patch.mjs` still finds
  its anchors.
