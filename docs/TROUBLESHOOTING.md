# Troubleshooting

## App

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Window titled `Error` appears on launch, then closes | Main bundle failed to load (syntax error or missing chunk) | Run `node scripts\apply-opensource-patch.mjs app --check`; re-run `scripts\build.ps1` |
| App opens to a license/activation screen | You are running the old licensed build, not `app\arcode.exe` | Launch from `app\arcode.exe` in this repo |
| Second launch immediately exits | Another instance holds the single-instance lock | Bring the existing window forward or close it first |
| Blank window | Renderer assets missing or blocked | Confirm `app\desktop-pkg\out\renderer\index.html` exists; run `scripts\verify.ps1` |
| `Egress rotation failed` / `HTTP 404` / `Loading egress state...` in Usage Shield | Installed engine was built with `/_olliecode/*` routes while the renderer calls `/_arcodeapp/*` (or vice versa), so both prefixes 404 | The background service now starts `resources\egress-bridge.mjs` in front of the engine. It answers both `/_arcodeapp/egress*` and `/_olliecode/egress*` and proxies every other request, including SSE. Re-run `npm run patch -- --json` to install it, then restart the app. `node scripts\test-egress-bridge.mjs` verifies the bridge end to end |
| `Connecting... 26%` / `CF_HAPPY_EYEBALLS_MITM_FAILURE` in Cloudflare WARP | MASQUE tunnel cannot pass traffic on the current network path | Use Shield -> WARP -> Fix, or `POST /_arcodeapp/egress/warp` with `{"action":"fix"}`, or `scripts\rotate-ip.ps1 -Method fix-warp`. It switches WARP to proxy mode on `127.0.0.1:40000`, resets the endpoint, verifies `warp=on` in the Cloudflare trace, then falls back to WireGuard, registration renewal, or protocol flip. See [IP-ROTATION.md](IP-ROTATION.md) |
| Hundreds of background `opencode-cli` / `electron` processes after launch | A stale `service.json` (dead pid) made every window start another engine, and `ELECTRON_RUN_AS_NODE` is ignored in builds with the RunAsNode fuse disabled, so each start re-entered the full app | Fixed: the bridge runs in a bounded Electron host (`resources/bridge-app/`), holds a per-state-file lock (`bridge.json`), and a second start adopts the running instance; the service shim records the reused pid and serializes starts. Kill leftovers, then relaunch. `GET /_arcodeapp/egress` returns the active bridge state |
| `IP Switch Failed` with a `detail` but no toast | Backend reachable, method failed (WARP missing, no node configured) | Check the Shield dialog; install WARP or add a proxy node |
| `Database is not empty and has no session table` / `Engine exited before listening` | The shared database was migrated to `session_v2` by a newer engine; an older bundled engine only accepts the legacy `session` table | `packaging/egress-bridge.mjs` moves `opencode.db*` and `opencode-local.db*` to `db-backup-<timestamp>` and retries once with a fresh database; the backup remains in the data folder (`~/.local/share/opencode` or `%USERPROFILE%\.local\share\opencode`). `scripts/repair-db.ps1 -Action check` inspects the same files. See `docs/INCIDENT-2026-12-25.md` |
| `Unable to move the cache: Access is denied` | Two instances sharing one user-data dir | Close other instances, or set `OPENCODE_DESKTOP_USER_DATA` to a separate folder |

If the app will not start cleanly, capture logs with:

```powershell
$env:ELECTRON_ENABLE_LOGGING = '1'
$env:OPENCODE_DESKTOP_USER_DATA = "$env:TEMP\arcode-debug"
.\app\arcode.exe
```

Logs land in `%TEMP%\arcode-debug\logs\`.

## Patcher

| Error | Meaning | Fix |
| --- | --- | --- |
| `menu guard anchor found 0x (expected 1)` | Main bundle changed; anchor moved | Update `MENU_GUARD` in `scripts/apply-opensource-patch.mjs` |
| `gate anchor found 0x (expected 1)` | Same for the startup gate | Update `GATE_ANCHOR` |
| `expected 3 remaining version marks, found N` | Version checks differ | Update the count assertion and verify each site |
| `patched bundle fails node --check` | Replacement produced invalid JS | Check for early `}` in `PATCHED_GATE` (must not close `Wt()`) |
| `--check` exits 1 with `needs-patch` | Bundle is the unpatched original | Run the patcher without `--check` |

`--dry-run` shows the planned change set and the resulting SHA-256 without
writing anything; `--json` makes the same output machine-readable.

## Repo checks

| Error from `npm run check` | Fix |
| --- | --- |
| `required-files: missing: …` | Restore the file or update `REQUIRED` in `scripts/check-repo.mjs` |
| `local-links: broken: …` | Fix the markdown link target |
| `npm-scripts: missing: …` | Point the `package.json` script at an existing file |
| `file-size: over 100 MB: …` | Move the file to Releases and add it to `.gitignore` |
| `no-placeholders: …` | Replace placeholder markers left in project files with a real value or an issue link |

The placeholder scan skips bundled third-party assets under
`src/desktop/out/renderer/` and `src/desktop/resources/`; vendored grammars
there contain upstream markers.

## Build

| Symptom | Fix |
| --- | --- |
| `ISCC.exe (Inno Setup 6) not found` | Install Inno Setup 6 or pass `-SkipInstaller` |
| `runtime app tree missing` | Extract the portable release zip into `app/` first |
| `app and src main bundles differ` | Run `scripts\build.ps1` to re-stage `src` into `app` |
| `tar failed` | Ensure `C:\Windows\System32\tar.exe` exists (Windows 10 1803+) |

## PowerShell basics

- All `.ps1` scripts can be run with
  `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\<name>.ps1`.
- If a script fails with `Missing closing '}'` or similar parse error, you
  likely have Windows PowerShell 5.1 and an unsupported operator (`??`, `&&`).
  The shipped scripts target 5.1; keep new script code 5.1-compatible.

## Git and GitHub

| Symptom | Fix |
| --- | --- |
| Push rejected for large file | File exceeds GitHub's 100 MB limit; move to Releases |
| Contributors list shows an unlinked name | Commit with the account's email (`git config user.email`) |
| Release asset upload fails with "already_exists" | Delete the existing asset on the release page and re-upload |
