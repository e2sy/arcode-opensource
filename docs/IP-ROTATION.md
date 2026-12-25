# IP Rotation Guide

Egress routing is handled by `packaging/egress-bridge.mjs`, installed by
`scripts/apply-opensource-patch.mjs` as `resources/egress-bridge.mjs`. The
background service shim (`packaging/stock-engine-service.js`) starts the bridge
in front of the engine, so every `/_arcodeapp/egress*` and
`/_olliecode/egress*` call is answered on one loopback port regardless of the
CLI build's route prefix. Config and state live in `arcode-egress.json` beside
`service.json`.

## Reset engine and auto-continue

WARP identity rotation is owned by the Electron main-process reset engine
(`src/desktop/out/main/arcode-reset-engine.js`), matching the Open Ghost build.
The egress bridge is read-only for WARP: it reports status and refuses
rotations or mode/protocol/registration changes with an ownership message.

The engine runs on startup and watches the engine log for
`FreeUsageLimitError`, `provider.free-limit`, `go-upsell` and other quota
notices. On a hit (or when the toolbar **Reset limit** button is pressed) it:

1. Rotates WARP in full-tunnel mode: renews the registration (with
   `registration new` / `register` fallback), retries with
   `tunnel rotate-keys`, and only reports success when the Cloudflare trace
   shows `warp=on` with a different, non-blacklisted exit IP. On failure it
   reconnects WARP before returning the error.
2. Scrubs limit-reached records from `drafts.sqlite` and the opencode
   databases (error rows, `provider.free-limit` messages, pending events and
   limit/upsell state) without deleting chat history.
3. Queues the affected sessions, relaunches the app, and runs
   `opencode-cli run --session <id> continue` for up to three chats.

The bottom-left toolbar provides **Reset limit** and **Auto-rotate** and uses
the same IPC routine as the log watcher. The IPv6 egress lane proxy listens on
`127.0.0.1:31987` (falling back to `:31988`/`:31989`) and binds outbound
sockets to WARP interface address.

## Methods

| Method | Mechanism | Notes |
| --- | --- | --- |
| `cloudflare-warp` | Official Cloudflare WARP client | Owned by `arcode-reset-engine.js`: full-tunnel identity hop, `warp=on` verification, restore-on-failure. Bridge routes are read-only. |
| `wireguard` | Bundled `wireproxy.exe` against user WireGuard profiles | Add configs in Shield -> Advanced -> WireGuard profiles |
| `tor` | Bundled `tor.exe` with `SIGNAL NEWNYM` | SOCKS on `127.0.0.1:9150`, control on `9151` || `proxy-pool` | HTTP/SOCKS5 proxy list or harvested nodes | `autoHarvest` and `harvestSources` supported |
| `cloudflare-worker` | User-supplied Worker URLs | Each Worker fetches `/cdn-cgi/trace` from its own egress |
| `ssh-tunnel` | `ssh -D` dynamic port forwarding | Add host, user, port, key in Shield -> Advanced |
| `auto` | Failover chain through the enabled methods | Default order: WARP, WireGuard, Tor, proxy pool, Worker, SSH |
| `direct` | No proxy | Direct egress |

## Bridge endpoints

All routes accept `GET` and `POST` JSON unless noted:

- `/_arcodeapp/egress` — `config`, `state`, `capabilities`; `state.lastRotation` carries `{id, ok, method, fromIp, toIp, colo, detail}` for the most recent rotation (success or failure) so the renderer's 4.5s poll can show the reset toast
- `/_arcodeapp/egress/config` — update config; `{"probe":true}` refreshes IP
- `/_arcodeapp/egress/probe` — trace current egress through active proxy
- `/_arcodeapp/egress/rotate` — `{"method":"auto|cloudflare-warp|tor|..."}`
- `/_arcodeapp/egress/test-node` — verify a proxy or Worker URL
- `/_arcodeapp/egress/warp` — `{"action":"status|connect|disconnect|fix|install"}`
- `/_arcodeapp/egress/harvest` — fetch and verify proxy lists from `harvestSources`
- `/_arcodeapp/egress/clear-burnt`, `/_arcodeapp/egress/clear-history`

Every `/_olliecode/egress*` path is also answered identically. Other requests
are proxied to the engine, including SSE streams.

## WARP "Connecting... 26%" recovery

`fix` and `scripts/rotate-ip.ps1 -Method fix-warp` perform the same sequence:

1. `warp-cli mode proxy` and `warp-cli proxy port 40000`.
2. `warp-cli tunnel endpoint reset`, then `tunnel protocol set MASQUE`.
3. Disconnect and reconnect; wait for `Status update: Connected`.
4. Trace `https://www.cloudflare.com/cdn-cgi/trace` through
   `socks5h://127.0.0.1:40000` and require `warp=on`.
5. If MASQUE still fails traffic, flip to WireGuard and repeat the trace.
6. If still blocked, delete the registration with `registration delete`,
   register a fresh identity with `registration new`, and reconnect.

Allow UDP `2408`, `500`, `1701`, `4500` and TCP `443`, `80` for WARP. Exclude
Arcode and Cloudflare WARP from HTTPS/TLS inspection if a local proxy or
security suite intercepts traffic.

## Linux

The bridge uses the same methods on Linux. Bundled helpers are Windows-only,
so it falls back to the system binaries on `PATH`:

- `warp-cli` from `/usr/bin`, `/usr/local/bin`, `/snap/bin` or
  `/opt/cloudflare-warp/bin` (override with `ARCODE_WARP_CLI`).
- `tor`, `wireproxy`, `ssh` and `curl` from the distribution.

The `.deb` declares `Recommends: tor`, so apt installs Tor with the package.
AppImage and tarball builds (and `dpkg -i` without recommends) check for Tor
at launch and show an **Install Tor?** prompt with the distro-specific command
(`apt`, `dnf`, `pacman`, `zypper`, `apk`, `xbps`, `eopkg`; guidance for Gentoo
and NixOS). The prompt can run the command via `pkexec`, copy it, or open the
Tor download guide; "Don't ask again" writes `~/.config/arcode/no-tor-prompt`
and `ARCODE_NO_TOR_PROMPT=1` skips it. Tor already on `PATH` or in
`deps/tor/tor` suppresses the prompt.

Install or update the Cloudflare client from
<https://pkg.cloudflareclient.com/>. With the official apt repository and
root, the Shield `{"action":"update"}` route runs `apt-get update` and
`apt-get install -y cloudflare-warp`. Without root it returns the exact
command to run. After install:

```bash
sudo systemctl enable --now warp-svc
warp-cli registration new
warp-cli mode proxy
warp-cli proxy port 40000
warp-cli connect
```

`fix` works the same way: proxy mode, endpoint reset, WireGuard first,
`warp=on` trace check, registration renewal, protocol flip.

## PowerShell helper

`scripts/rotate-ip.ps1` runs the same WARP and Tor operations outside the app:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method status
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method fix-warp
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method warp
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method warp-new
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method warp-flip
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method tor
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\rotate-ip.ps1 -Method auto
```

Parameters: `-WarpPort` (default `40000`), `-TorSocksPort` (`9150`),
`-TorControlPort` (`9151`), `-TimeoutSec` (`45`), `-WarpCli`, `-CurlExe`,
`-TraceUrl`, and `-NoStartTor`. Every command prints the public IP before and
after from the Cloudflare trace endpoint.

## Verification

```powershell
node scripts\test-egress-bridge.mjs
npm run test:service-shim
npm run check
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1
```

`test-egress-bridge.mjs` spawns a stub engine behind the bridge and asserts
both route prefixes, config persistence, HTTP and SSE proxying, structured 404
errors, and engine teardown when the bridge stops.
