// Arcode — integrated WARP rotation engine.
//
// This module is the working OpenCode-build limit-reset engine copied verbatim
// from the live patched build. Only the import bindings and the path lookups
// for the Arcode-lineage runtime layout differ (CLI under <app>/resources,
// opencode-local.db / opencode-local.log).
import { app as g, ipcMain as ee } from "electron";
import { randomUUID as ie } from "node:crypto";
import { existsSync as ae, mkdirSync as oe, readFileSync as y, renameSync as x, rmSync as S, writeFileSync as C } from "node:fs";
import { statSync as _arcStat, openSync as _arcOpen, readSync as _arcRead, closeSync as _arcClose } from "node:fs";
import { homedir as se, tmpdir as w } from "node:os";
import T from "node:path";
import { DatabaseSync as ce } from "node:sqlite";
import { spawn as _arcSpawn, execSync as _execSync } from "node:child_process";
import * as _arcOs from "node:os";
import * as _arcHttp from "node:http";
import * as _arcNet from "node:net";
import * as _arcDns from "node:dns";

// ============================================================
// OpenCode Infinite — integrated WARP rotation engine
// ============================================================
let _arcRotating = false;

function _arcStateFile() {
  return T.join(g.getPath("userData"), "infinite-state.json");
}
function _arcReadState() {
  try { return JSON.parse(y(_arcStateFile(), "utf8")); } catch { return {}; }
}
function _arcWriteState(s) {
  try {
    oe(T.dirname(_arcStateFile()), { recursive: true });
    C(_arcStateFile(), JSON.stringify(s, null, 2), "utf8");
  } catch {}
}
function _arcConfigHome() { return process.env.XDG_CONFIG_HOME || T.join(se(), ".config"); }
function _arcStateHome() { return process.env.XDG_STATE_HOME || T.join(se(), ".local", "state"); }
function _arcDataHome() { return process.env.XDG_DATA_HOME || T.join(se(), ".local", "share"); }
function _arcServiceStateFile() { return T.join(_arcStateHome(), "opencode", "service.json"); }
function _arcNorm64(ip) {
  if (!ip) return "";
  let s = String(ip).trim().toLowerCase();
  if (!s.includes(":")) return "";
  s = s.split("%")[0];
  if (s.includes(".")) {
    const idx = s.lastIndexOf(":");
    const v4 = s.slice(idx + 1).split(".");
    if (v4.length === 4) {
      const hi = ((Number(v4[0]) << 8) | Number(v4[1])).toString(16);
      const lo = ((Number(v4[2]) << 8) | Number(v4[3])).toString(16);
      s = s.slice(0, idx + 1) + hi + ":" + lo;
    }
  }
  const halves = s.split("::");
  let groups;
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const missing = Math.max(0, 8 - left.length - right.length);
    groups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    groups = s.split(":");
  }
  groups = groups.map((g) => g.replace(/^0+/, "") || "0");
  return groups.slice(0, 4).join(":");
}
function _arcKey(ip) {
  const v6 = _arcNorm64(ip);
  if (v6) return v6;
  const s = String(ip || "").trim();
  return s ? s.toLowerCase() : "";
}

// ---------------------------------------------------------------------------
// Egress lane: every provider request is dialled from the WARP tunnel's own
// IPv6 address, through a loopback CONNECT proxy. That is what makes a key
// rotation produce a genuinely different free-tier bucket: the /64 changes,
// not just the shared IPv4 the OS would otherwise pick.
// ---------------------------------------------------------------------------
let _arcV6 = "";
let _arcV6At = 0;
function _arcWarpV6(force) {
  const now = Date.now();
  if (!force && _arcV6 && now - _arcV6At < 1500) return _arcV6;
  let best = "";
  try {
    const ifs = _arcOs.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      const low = name.toLowerCase();
      const warpName = low.includes("cloudflare") || low.includes("warp");
      for (const a of ifs[name] || []) {
        if (a.internal) continue;
        const fam = String(a.family);
        if (fam !== "IPv6" && fam !== "6") continue;
        const addr = String(a.address || "").split("%")[0];
        if (!addr) continue;
        if (addr.toLowerCase().startsWith("2606:4700:110") || warpName) { best = addr; break; }
      }
      if (best) break;
    }
  } catch {}
  _arcV6 = best;
  _arcV6At = now;
  return best;
}
let _arcProxySrv = null;
let _arcProxyPort = 0;
let _arcProxyStarting = false;
const _arcProxyKeys = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
// Any loopback HTTP proxy URL this engine could have advertised. Matching
// values are ours to clear; a dead one is what produced ECONNREFUSED.
function _arcLoopbackProxyRe(value) {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/i.test(String(value || "").trim());
}
function _arcProxyLive() {
  return !!(_arcProxySrv && _arcProxyPort > 0 && _arcProxySrv.listening);
}
function _arcApplyProxyEnv() {
  if (!_arcProxyLive()) {
    _arcClearProxyEnv();
    return false;
  }
  const url = "http://127.0.0.1:" + _arcProxyPort;
  for (const k of _arcProxyKeys) process.env[k] = url;
  process.env.NO_PROXY = "127.0.0.1,localhost,::1";
  process.env.no_proxy = process.env.NO_PROXY;
  return true;
}
function _arcClearProxyEnv() {
  for (const k of _arcProxyKeys) {
    if (_arcLoopbackProxyRe(process.env[k])) delete process.env[k];
  }
  for (const k of ["NO_PROXY", "no_proxy"]) {
    if (process.env[k] === "127.0.0.1,localhost,::1") delete process.env[k];
  }
}
function _arcTcpConnect(opts, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    let sock;
    try { sock = _arcNet.connect(opts); } catch (e) { reject(e); return; }
    let done = false;
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      finish(reject, Object.assign(new Error("connect timeout"), { code: "ETIMEDOUT" }));
    }, timeoutMs);
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 30000);
    sock.once("connect", () => finish(resolve, sock));
    sock.once("error", (err) => finish(reject, err));
  });
}
function _arcDial(host, port) {
  // Prefer the WARP tunnel's IPv6 source; if WARP has no address or the IPv6
  // source path fails, fall back to a normal dial so a request never dies
  // just because the tunnel lane is between rotations.
  return new Promise((resolve, reject) => {
    const direct = () => _arcTcpConnect({ host, port }).then(resolve, reject);
    const v6 = _arcWarpV6(false);
    if (!v6) { direct(); return; }
    _arcDns.lookup(host, { family: 6 }, (err, addr) => {
      if (err || !addr) { direct(); return; }
      _arcTcpConnect({ host: addr, port, family: 6, localAddress: v6 })
        .then(resolve, () => direct());
    });
  });
}
function _arcStartEgressProxy() {
  if (_arcProxySrv) { _arcApplyProxyEnv(); return _arcProxyPort; }
  if (_arcProxyStarting) return _arcProxyPort;
  _arcProxyStarting = true;
  const srv = _arcHttp.createServer((req, res) => {
    try { res.writeHead(405); res.end(); } catch {}
  });
  srv.on("connect", (req, client, head) => {
    const m = /^\[?([^\]\s]+)\]?:(\d+)$/.exec(String(req.url || ""));
    if (!m) { try { client.destroy(); } catch {}; return; }
    const host = m[1];
    const port = Number(m[2]) || 443;
    let closed = false;
    const drop = () => { if (closed) return; closed = true; try { client.destroy(); } catch {}; };
    (async () => {
      let up = null;
      try { up = await _arcDial(host, port); }
      catch { drop(); return; }
      if (closed) { try { up.destroy(); } catch {}; return; }
      try {
        client.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: Arcode\r\n\r\n");
        if (head && head.length) up.write(head);
        up.pipe(client);
        client.pipe(up);
        up.on("error", drop);
        client.on("error", drop);
        up.on("close", drop);
        client.on("close", drop);
      } catch { drop(); }
    })();
  });
  // Permanent no-op handler keeps a late server error from becoming an
  // unhandled 'error' event; listen errors are still caught by onError below.
  srv.on("error", () => {});
  srv.on("close", () => {
    if (_arcProxySrv === srv) {
      _arcProxySrv = null;
      _arcProxyPort = 0;
      _arcClearProxyEnv();
      _arcServiceJson();
    }
  });
  // The listener is address-family agnostic: each CONNECT dial re-reads the
  // WARP IPv6 source, so it binds once and never closes on a lane change.
  const ports = [31987, 31988, 31989, 0];
  const listenNext = (i) => {
    if (i >= ports.length) { _arcProxyStarting = false; return; }
    const onError = () => {
      srv.removeListener("error", onError);
      setImmediate(() => listenNext(i + 1));
    };
    srv.once("error", onError);
    try {
      srv.listen(ports[i], "127.0.0.1", () => {
        srv.removeListener("error", onError);
        _arcProxyStarting = false;
        _arcProxySrv = srv;
        _arcProxyPort = srv.address().port;
        _arcApplyProxyEnv();
        _arcServiceJson();
      });
    } catch {
      srv.removeListener("error", onError);
      setImmediate(() => listenNext(i + 1));
    }
  };
  listenNext(0);
  return _arcProxyPort;
}
function _arcRestartEgressProxy() {
  _arcApplyProxyEnv();
  if (_arcProxyLive()) return _arcProxyPort;
  return _arcStartEgressProxy();
}

// ---------------------------------------------------------------------------
// Auto-continue: after a reset/restart, pick the chats that hit the wall and
// ask the CLI to continue them. No window focus, no synthetic keystrokes.
// ---------------------------------------------------------------------------
function _arcResumeFile() { return T.join(g.getPath("userData"), "arcode-resume.json"); }
function _arcSaveResume(sessions) {
  try { C(_arcResumeFile(), JSON.stringify({ at: Date.now(), sessions }), "utf8"); } catch {}
}
function _arcCliPath() {
  try {
    const names = process.platform === "win32"
      ? ["opencode-cli.exe", "opencode.exe"]
      : ["opencode-cli", "opencode"];
    const dirs = [
      T.join(g.getAppPath(), "resources"),
      ...(process.resourcesPath ? [process.resourcesPath] : []),
    ];
    for (const dir of dirs) for (const name of names) {
      const cli = T.join(dir, name);
      if (ae(cli)) return cli;
    }
    return null;
  } catch { return null; }
}
function _arcAutoResume() {
  let data = null;
  try { data = JSON.parse(y(_arcResumeFile(), "utf8")); } catch { return; }
  if (!data || !Array.isArray(data.sessions) || !data.sessions.length) return;
  if (Date.now() - Number(data.at || 0) > 15 * 60 * 1000) { try { S(_arcResumeFile(), { force: true }); } catch {}; return; }
  const cli = _arcCliPath();
  if (!cli) return;
  let home = "";
  try { home = g.getPath("home"); } catch {}
  for (const sess of data.sessions.slice(0, 3)) {
    if (!sess || !sess.id) continue;
    try {
      const cwd = sess.directory && ae(sess.directory) ? sess.directory : home;
      const child = _arcSpawn(cli, ["run", "--session", sess.id, "continue"], {
        cwd: cwd || undefined,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: process.env,
      });
      child.unref();
    } catch {}
  }
  try { S(_arcResumeFile(), { force: true }); } catch {}
}


function _arcAutoRestart() {
  // Same ending as the manual button: relaunch the app so the UI drops the
  // wall, then the startup resume pass continues the queued chats.
  if (_arcRestarting) return;
  _arcRestarting = true;
  setTimeout(() => {
    _arcClearProxyEnv();
    try { g.relaunch(); } catch {}
    try { g.exit(0); } catch {}
  }, 1500);
}
let _arcRestarting = false;

function _arcCoreDbPath() {
  const base = _arcDataHome();
  const local = T.join(base, "opencode", "opencode-local.db");
  if (ae(local)) return local;
  return T.join(base, "opencode", "opencode.db");
}
function _arcStuckRescue() {
  try {
    const dbPath = _arcCoreDbPath();
    if (!ae(dbPath)) return;
    const db = new ce(dbPath);
    try {
      const cutoff = Date.now() - 6 * 60 * 60 * 1000;
      const rows = db.prepare(
        "SELECT DISTINCT m.session_id AS sid FROM session_message AS m " +
        "JOIN session_v2 AS s ON s.id = m.session_id " +
        "WHERE s.time_archived IS NULL AND m.time_created >= ? " +
        "AND json_extract(m.data, '$.finish') = 'error' " +
        "AND (m.data LIKE '%FreeUsageLimitError%' OR m.data LIKE '%provider.free-limit%')"
      ).all(cutoff);
      const out = [];
      for (const r of rows) {
        let newest = null;
        try {
          newest = db.prepare(
            "SELECT json_extract(data, '$.finish') AS f FROM session_message WHERE session_id = ? ORDER BY time_created DESC LIMIT 1"
          ).get(r.sid);
        } catch {}
        if (!newest || newest.f !== "error") continue;
        let dir = "";
        try {
          const s = db.prepare("SELECT directory FROM session_v2 WHERE id = ?").get(r.sid);
          if (s && s.directory) dir = String(s.directory);
        } catch {}
        out.push({ id: String(r.sid), directory: dir });
      }
      if (out.length) _arcSaveResume(out);
    } finally {
      try { db.close(); } catch {}
    }
  } catch {}
}
function _arcWarpCli() {
  const env = process.env;
  if (process.platform !== "win32") {
    for (const p of ["/usr/bin/warp-cli", "/usr/local/bin/warp-cli", "/snap/bin/warp-cli", "/opt/cloudflare-warp/bin/warp-cli"]) {
      try { if (ae(p)) return p; } catch {}
    }
    return null;
  }
  const cands = [
    T.join(env.ProgramFiles || "C:\\Program Files", "Cloudflare", "Cloudflare WARP", "warp-cli.exe"),
    T.join(env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Cloudflare", "Cloudflare WARP", "warp-cli.exe"),
    T.join(env.LOCALAPPDATA || "", "Cloudflare", "Cloudflare WARP", "warp-cli.exe"),
  ];
  for (const c of cands) {
    try { if (ae(c)) return c; } catch {}
  }
  try {
    const out = _execSync("where warp-cli.exe", { encoding: "utf8", timeout: 5000, windowsHide: true });
    const first = out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0];
    if (first) return first;
  } catch {}
  return null;
}
function _arcRun(bin, args, timeout = 20000) {
  try {
    _execSync(`"${bin}" --accept-tos ${args}`, { stdio: "ignore", timeout, windowsHide: true });
    return true;
  } catch { return false; }
}
function _arcOutput(bin, args, timeout = 10000) {
  try {
    return _execSync(`"${bin}" --accept-tos ${args}`, { encoding: "utf8", timeout, windowsHide: true });
  } catch (e) {
    return e && e.stdout ? String(e.stdout) : "";
  }
}
// Newer clients only accept the enum spelling "WireGuard"; older ones only
// accept lowercase "wireguard". Both are tried while disconnected.
function _arcEnsureWireGuard(bin) {
  _arcRun(bin, "mode warp", 10000);
  const active = (s) => /WARP tunnel protocol:\s*WireGuard/i.test(String(s || ""));
  if (active(_arcOutput(bin, "settings"))) return true;
  _arcRun(bin, "disconnect", 10000);
  if (!_arcRun(bin, "tunnel protocol set WireGuard", 10000)) {
    _arcRun(bin, "tunnel protocol set wireguard", 10000);
  }
  return active(_arcOutput(bin, "settings"));
}
function _arcSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function _arcEgressTrace(timeout = 6000) {
  const urls = ["https://cloudflare.com/cdn-cgi/trace", "https://1.1.1.1/cdn-cgi/trace"];
  const parse = (txt) => {
    const s = String(txt || "");
    const ipm = s.match(/^ip=(.+)$/m);
    if (!ipm) return null;
    const wm = s.match(/^warp=(.+)$/m);
    return { ip: ipm[1].trim(), warp: wm ? wm[1].trim().toLowerCase() : "" };
  };
  if (typeof fetch === "function") {
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(timeout),
          headers: { "cache-control": "no-cache" },
        });
        const parsed = parse(await res.text());
        if (parsed) return parsed;
      } catch {}
    }
  }
  let https = null;
  try { https = await import("node:https"); } catch { return { ip: "", warp: "" }; }
  for (const url of urls) {
    const result = await new Promise((resolve) => {
      const req = https.get(url, { timeout, headers: { "cache-control": "no-cache" } }, (r) => {
        let d = "";
        r.on("data", (c) => (d += c));
        r.on("end", () => resolve(parse(d)));
      });
      req.on("error", () => resolve(null));
      req.on("timeout", () => { req.destroy(); resolve(null); });
    });
    if (result) return result;
  }
  return { ip: "", warp: "" };
}
async function _arcEgressIp(timeout = 6000) {
  return (await _arcEgressTrace(timeout)).ip;
}
function _arcPauseKeeper() {
  if (!process.env.LOCALAPPDATA) return null;
  const pauseFile = T.join(process.env.LOCALAPPDATA || "", "opencode-unlimited", "keeper.pause");
  try {
    oe(T.dirname(pauseFile), { recursive: true });
    C(pauseFile, JSON.stringify({ until: Math.floor(Date.now() / 1000) + 300, reason: "desktop-toolbar", pid: process.pid }), "utf8");
    return pauseFile;
  } catch { return null; }
}
function _arcResumeKeeper(pauseFile) {
  if (!pauseFile) return;
  try { S(pauseFile, { force: true }); } catch {}
}
let _arcRotatePromise = null;
function _arcRotateWarp() {
  if (_arcRotatePromise) return _arcRotatePromise;
  _arcRotating = true;
  _arcRotatePromise = _arcRotateWarpInner()
    .catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }))
    .finally(() => {
      _arcRotating = false;
      _arcRotatePromise = null;
    });
  return _arcRotatePromise;
}
async function _arcRotateWarpInner() {
  const bin = _arcWarpCli();
  if (!bin) return { ok: false, error: "warp-cli.exe not found" };

  const state = _arcReadState();
  state.blacklist = Array.isArray(state.blacklist) ? state.blacklist.filter(Boolean).slice(-200) : [];
  state.hops = Number(state.hops || 0);

  const pauseFile = _arcPauseKeeper();
  let baseline = await _arcEgressTrace(8000);
  try {
    let status = "";
    try {
      status = _execSync(`"${bin}" --accept-tos status`, { encoding: "utf8", timeout: 10000, windowsHide: true });
    } catch {}
    if (!/Connected/i.test(status) || /Disconnected/i.test(status)) {
      _arcRun(bin, "connect", 15000);
      for (let i = 0; i < 8; i++) {
        await _arcSleep(1500);
        try {
          status = _execSync(`"${bin}" --accept-tos status`, { encoding: "utf8", timeout: 8000, windowsHide: true });
        } catch {}
        if (/Connected/i.test(status) && !/Disconnected/i.test(status)) break;
      }
    }
    _arcEnsureWireGuard(bin);
    _arcRun(bin, "connect", 15000);

    // Only traffic that actually leaves through WARP (warp=on) counts. While
    // WARP is reconnecting, the trace can briefly show the ISP address; that
    // must never be mistaken for a new identity.
    if (!baseline.ip || baseline.warp !== "on") {
      for (let i = 0; i < 10; i++) {
        await _arcSleep(1400);
        const t = await _arcEgressTrace(5000);
        if (t.ip && t.warp === "on") { baseline = t; break; }
      }
    }
    const oldIp = baseline.ip || "";
    const oldKey = _arcKey(oldIp);
    const avoid = new Set(state.blacklist.map(_arcKey).filter(Boolean));
    if (oldKey) avoid.add(oldKey);

    const accept = (t) => {
      if (!t || !t.ip || t.warp !== "on") return false;
      const key = _arcKey(t.ip);
      if (!key) return false;
      if (oldKey && key === oldKey) return false;
      if (avoid.has(key)) return false;
      if (oldIp && t.ip === oldIp) return false;
      return true;
    };
    const success = (t) => {
      const key = _arcKey(t.ip);
      state.hops += 1;
      state.current = t.ip;
      state.lastHop = Date.now();
      state.blacklist = [...state.blacklist, oldKey || key].filter(Boolean).slice(-200);
      _arcWriteState(state);
      return { ok: true, oldIp, newIp: t.ip, hops: state.hops };
    };

    // Primary hop: renew the WARP registration so Cloudflare assigns a fresh
    // device identity and exit address. Key rotation alone often keeps the
    // same identity, so it is tried after the registration path.
    for (let attempt = 0; attempt < 2; attempt++) {
      _arcRun(bin, "disconnect", 10000);
      _arcRun(bin, "registration delete", 15000);
      await _arcSleep(900);
      let created = _arcRun(bin, "registration new", 30000);
      if (!created) created = _arcRun(bin, "register", 30000);
      if (!created) { await _arcSleep(1200); continue; }
      _arcEnsureWireGuard(bin);
      _arcRun(bin, "connect", 15000);
      for (let i = 0; i < 12; i++) {
        await _arcSleep(1300);
        const t = await _arcEgressTrace(5000);
        if (accept(t)) return success(t);
      }
    }

    // Second path: rotate tunnel keys on the current registration, keeping
    // the tunnel connected between attempts.
    _arcEnsureWireGuard(bin);
    _arcRun(bin, "connect", 15000);
    for (let attempt = 0; attempt < 2; attempt++) {
      _arcRun(bin, "tunnel rotate-keys", 15000);
      _arcRun(bin, "connect", 15000);
      for (let i = 0; i < 10; i++) {
        await _arcSleep(1300);
        const t = await _arcEgressTrace(5000);
        if (accept(t)) return success(t);
      }
    }

    // A failed rotation must leave WARP connected rather than stranding the
    // CLI without a route.
    _arcEnsureWireGuard(bin);
    _arcRun(bin, "connect", 15000);
    const after = await _arcEgressTrace(5000);
    return { ok: false, oldIp, newIp: after.ip || "", error: "ip_unchanged: network identity could not be changed" };
  } finally {
    _arcResumeKeeper(pauseFile);
  }
}
function _arcDisableExternalGuard() {
  if (process.platform !== "win32") return;
  // The custom bar owns auto-rotation; stop the standalone guard so the two
  // never rotate the tunnel on top of each other.
  try {
    _execSync('schtasks /Change /TN "OpencodeUnlimited-Guard" /DISABLE', { stdio: "ignore", timeout: 6000, windowsHide: true });
    _execSync('schtasks /End /TN "OpencodeUnlimited-Guard"', { stdio: "ignore", timeout: 6000, windowsHide: true });
  } catch {}
}

function _arcRemoveServiceState() {
  if (process.env.OPENCODE_DESKTOP_TEST_ROOT) return false;
  const file = _arcServiceStateFile();
  if (!ae(file)) return false;
  try { S(file, { force: true }); return true; } catch { return false; }
}

function _arcProcCmdline(pid) {
  if (process.platform !== "linux") return null;
  try { return y(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean); } catch { return null; }
}

function _arcStopRecordedService() {
  if (process.platform === "win32") return { stopped: false, pid: null, reason: "windows" };
  const file = _arcServiceStateFile();
  if (!ae(file)) return { stopped: false, pid: null, reason: "no-service" };
  let st = null;
  try { st = JSON.parse(y(file, "utf8")); } catch { return { stopped: false, pid: null, reason: "invalid-state" }; }
  const pid = st && st.pid;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return { stopped: false, pid: null, reason: "invalid-pid" };
  let loopback = false;
  try {
    const host = new URL(st.url).hostname;
    loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
  } catch {}
  if (!loopback) return { stopped: false, pid: null, reason: "invalid-url" };
  if (!_arcAlive(pid)) return { stopped: false, pid: null, reason: "not-running" };
  // A reused pid must not be mistaken for our bridge; Linux exposes argv here.
  const parts = _arcProcCmdline(pid);
  if (!parts) return { stopped: false, pid: null, reason: "unverifiable" };
  const hasBridge = parts.some((p) => /(?:^|[\\/])egress-bridge\.mjs$/.test(p) || /(?:^|[\\/])bridge-app(?:[\\/]|$)/.test(p));
  const stateIdx = parts.indexOf("--state");
  const sameState = stateIdx !== -1 && stateIdx + 1 < parts.length && T.resolve(parts[stateIdx + 1]) === T.resolve(file);
  if (!hasBridge || !sameState) return { stopped: false, pid: null, reason: "pid-mismatch" };
  try {
    process.kill(pid, "SIGTERM");
    return { stopped: true, pid, reason: "sigterm" };
  } catch {
    return { stopped: false, pid: null, reason: "signal-failed" };
  }
}

function executeResetLimit() {
  const result = { success: true, steps: [] };
  const _resumeSessions = [];
  try {
    if (process.env.OPENCODE_DESKTOP_TEST_ROOT) {
      result.steps.push("Test root: skipped taskkill");
    } else if (process.platform === "win32") {
      _execSync('taskkill /F /IM opencode-cli.exe', { stdio: 'ignore' });
      result.steps.push("Terminated opencode-cli.exe");
    } else {
      const stop = _arcStopRecordedService();
      result.steps.push(stop.stopped ? `Sent SIGTERM to service pid ${stop.pid}` : `Service stop skipped (${stop.reason})`);
    }
  } catch (e) {
    result.steps.push("No opencode-cli running");
  }

  try {
    const draftsPath = T.join(g.getPath("userData"), "drafts.sqlite");
    if (ae(draftsPath)) {
      const db = new ce(draftsPath);
      try { db.exec("PRAGMA busy_timeout=5000;"); } catch {}
      const queries = [
        "DELETE FROM state WHERE key='free-limit';",
        "DELETE FROM state WHERE key='go-upsell';",
        "DELETE FROM state WHERE key='chatgpt-usage-limit';",
        "DELETE FROM state WHERE key='free_usage_limit';",
        "DELETE FROM state WHERE key='usage_limit';",
        "DELETE FROM state WHERE key='quota_exceeded';",
        "DELETE FROM state WHERE key LIKE '%limit%';",
        "DELETE FROM state WHERE key LIKE '%upsell%';",
        "DELETE FROM document WHERE key LIKE '%limit%';",
        "VACUUM;"
      ];
      for (const q of queries) {
        try { db.exec(q); } catch {}
      }
      db.close();
      result.steps.push("drafts.sqlite purged");
    }
  } catch (e) {
    result.steps.push("drafts.sqlite error: " + e.message);
  }

  try {
    const coreDbPath = _arcCoreDbPath();
    if (ae(coreDbPath)) {
      const db = new ce(coreDbPath);
      try { db.exec("PRAGMA busy_timeout=5000;"); } catch {}
      const coreQueries = [
        "DELETE FROM session_pending;",
        "DELETE FROM event WHERE type LIKE '%fail%' OR type LIKE '%limit%';"
      ];
      for (const q of coreQueries) {
        try { db.exec(q); } catch {}
      }

      // Clear the stored refusal without deleting a single message row.
      try {
        const rows = db.prepare(
          "SELECT id, session_id, data FROM session_message WHERE type='idle' AND data LIKE '%provider.free-limit%'"
        ).all();
        if (rows.length) {
          const upd = db.prepare("UPDATE session_message SET data=? WHERE id=?");
          const sessionIds = new Set();
          for (const r of rows) {
            sessionIds.add(r.session_id);
            try {
              const d = JSON.parse(r.data);
              d.outcome = "succeeded";
              delete d.error;
              upd.run(JSON.stringify(d), r.id);
            } catch {}
          }
          const ids = [...sessionIds];
          try {
            for (const id of ids) {
              let dir = "";
              try { const r = db.prepare("SELECT directory FROM session_v2 WHERE id = ?").get(id); dir = r && r.directory ? String(r.directory) : ""; } catch {}
              _resumeSessions.push({ id, directory: dir });
            }
          } catch {}
          const marks = ids.map(() => "?").join(",");
          try {
            db.prepare("UPDATE session_v2 SET idle_outcome='succeeded' WHERE id IN (" + marks + ")").run(...ids);
          } catch {}
          result.steps.push("Cleared " + rows.length + " stored limit errors");
        }
      } catch (e) {
        result.steps.push("limit scrub error: " + e.message);
      }
      if (!_resumeSessions.length) {
        try {
          const r = db.prepare("SELECT id, directory FROM session_v2 WHERE time_archived IS NULL ORDER BY time_updated DESC LIMIT 1").get();
          if (r && r.id) _resumeSessions.push({ id: String(r.id), directory: r.directory ? String(r.directory) : "" });
        } catch {}
      }

      try {
        const errs = db.prepare(
          "SELECT id, session_id FROM session_message WHERE json_extract(data, '$.finish') = 'error' " +
          "AND (data LIKE '%provider.free-limit%' OR data LIKE '%FreeUsageLimitError%' OR data LIKE '%go-upsell%')"
        ).all();
        if (errs.length) {
          const del = db.prepare("DELETE FROM session_message WHERE id = ?");
          for (const r of errs) {
            try { del.run(r.id); } catch {}
            if (r.session_id && !_resumeSessions.some((x) => x.id === String(r.session_id))) {
              let dir = "";
              try { const s = db.prepare("SELECT directory FROM session_v2 WHERE id = ?").get(r.session_id); dir = s && s.directory ? String(s.directory) : ""; } catch {}
              _resumeSessions.push({ id: String(r.session_id), directory: dir });
            }
          }
          result.steps.push("Removed " + errs.length + " blocked limit message(s)");
        }
      } catch (e) {
        result.steps.push("blocked scrub error: " + e.message);
      }
      db.close();
      result.steps.push("opencode.db purged");
    }
  } catch (e) {
    result.steps.push("opencode.db error: " + e.message);
  }

  try {
    const newId = ie();
    const updaterIdPath = T.join(g.getPath("userData"), ".updaterId");
    C(updaterIdPath, newId, "utf8");
    result.newUpdaterId = newId;
    result.steps.push("New .updaterId: " + newId);
  } catch (e) {
    result.steps.push("updaterId error: " + e.message);
  }

  // Window ids and settings are left untouched: rewriting them is what made
  // every reset open a fresh window with no tabs.

  try {
    if (!process.env.OPENCODE_DESKTOP_TEST_ROOT) {
      _arcRemoveServiceState();
      const tempDir = T.join(w(), "opencode");
      if (ae(tempDir)) S(tempDir, { recursive: true, force: true });
    }
    result.steps.push("Temp caches cleared");
  } catch (e) {
    result.steps.push("temp error: " + e.message);
  }

  if (_resumeSessions.length) {
    _arcSaveResume(_resumeSessions);
    result.steps.push("Queued auto-continue for " + _resumeSessions.length + " chat(s)");
  }
  return result;
}
// ---------------------------------------------------------------------------
// Always-on stack: everything the desktop build needs is installed and left
// running at startup. No switches in the UI beyond reset + auto-rotate.
// ---------------------------------------------------------------------------
let _arcKeepTimer = null;
let _arcGuardTimer = null;
let _arcTailOff = 0;
let _arcLastLimitAt = 0;

function _arcQuotaHit(text) {
  return /FreeUsageLimitError|provider\.free-limit|free-limit|Free usage limit|freeUsageExceeded|Rate limit exceeded|quota[_ ]?exceeded|usage[_ ]?limit/i.test(String(text || ""));
}

// Mirror the active lane into the CLI service config so anything reading it
// (the bundled service, the CLI, plugins) inherits the same egress.
function _arcServiceJson() {
  try {
    const dir = T.join(_arcConfigHome(), "opencode");
    const file = T.join(dir, "service.json");
    const live = _arcProxyLive();
    if (!live && !ae(file)) return false;
    let cfg = {};
    try { cfg = JSON.parse(y(file, "utf8")) || {}; } catch { cfg = {}; }
    if (typeof cfg !== "object") cfg = {};
    const env = cfg.env && typeof cfg.env === "object" ? cfg.env : {};
    if (live) {
      const url = "http://127.0.0.1:" + _arcProxyPort;
      for (const k of _arcProxyKeys) env[k] = url;
      env.NO_PROXY = "127.0.0.1,localhost,::1";
      env.no_proxy = env.NO_PROXY;
    } else {
      // Never publish a loopback proxy URL nothing is listening on.
      for (const k of _arcProxyKeys) {
        if (_arcLoopbackProxyRe(env[k])) delete env[k];
      }
      for (const k of ["NO_PROXY", "no_proxy"]) {
        if (env[k] === "127.0.0.1,localhost,::1") delete env[k];
      }
    }
    cfg.env = env;
    oe(dir, { recursive: true });
    C(file, JSON.stringify(cfg, null, 2), "utf8");
    return live;
  } catch { return false; }
}

// Outbound kill-switch: the CLI may reach loopback only. Public ranges are
// blocked at the OS layer, so nothing can slip past the lane.
function _arcFirewall() {
  if (process.platform !== "win32") return false;
  try {
    const cli = _arcCliPath();
    if (!cli) return false;
    const name = "Arcode-LeakGuard-CLI";
    const ranges = "0.0.0.0-9.255.255.255,11.0.0.0-126.255.255.255,128.0.0.0-172.15.255.255,172.32.0.0-192.167.255.255,192.169.0.0-255.255.255.255,2000::/3";
    const add = `netsh advfirewall firewall add rule name="${name}" dir=out action=block program="${cli}" remoteip=${ranges} profile=any enable=yes`;
    let present = false;
    try {
      const out = _execSync(`netsh advfirewall firewall show rule name="${name}"`, { encoding: "utf8", timeout: 8000, windowsHide: true });
      present = out.includes(name);
    } catch {}
    if (present) return true;
    try {
      _execSync(add, { stdio: "ignore", timeout: 15000, windowsHide: true });
      return true;
    } catch {}
    // The app runs unelevated; the rule needs one admin consent, once.
    if (_arcFwAsked) return false;
    _arcFwAsked = true;
    try {
      const inner = add.replace(/"/g, '`"');
      _execSync(`powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process netsh -Verb RunAs -WindowStyle Hidden -ArgumentList 'advfirewall firewall add rule name=${name} dir=out action=block program=${cli} remoteip=${ranges} profile=any enable=yes'"`, { stdio: "ignore", timeout: 20000, windowsHide: true });
      return true;
    } catch { return false; }
  } catch { return false; }
}

function _arcAutostart() {
  if (process.platform !== "win32") return false;
  try {
    const exe = g.getPath("exe");
    if (!exe) return false;
    const ps = `New-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'Arcode' -Value '"${exe}"' -PropertyType String -Force | Out-Null`;
    _execSync(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps}"`, { stdio: "ignore", timeout: 10000, windowsHide: true });
    return true;
  } catch { return false; }
}

let _arcLegacyRetired = 9;
let _arcFwAsked = false;

// The machine may still be running the Python stack this build replaces. It
// rewrites service.json back to its own port, which quietly steals the lane.
// Retire it: tasks first, then any process it left behind.
function _arcRetireLegacy() {
  if (process.platform !== "win32") return false;
  try {
    for (const t of ["OpencodeUnlimited-Keeper", "OpencodeUnlimited-Guard"]) {
      try { _execSync(`schtasks /Change /TN "${t}" /DISABLE`, { stdio: "ignore", timeout: 8000, windowsHide: true }); } catch {}
      try { _execSync(`schtasks /End /TN "${t}"`, { stdio: "ignore", timeout: 8000, windowsHide: true }); } catch {}
    }
  } catch {}
  try {
    const ps = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'opencode-unlimited|oc-rotator' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }";
    _execSync(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps}"`, { stdio: "ignore", timeout: 20000, windowsHide: true });
    _arcLegacyRetired++;
    return true;
  } catch { return false; }
}

function _arcRebindProxy() {
  // The listener is address-agnostic and each CONNECT dial reads the current
  // WARP IPv6 source. Keep the same socket bound so no request lands on a
  // closed port between teardown and rebind.
  _arcApplyProxyEnv();
  if (_arcProxyLive()) return _arcProxyPort;
  return _arcStartEgressProxy();
}

// Keep the tunnel up, the lane bound to the current address and the service
// config in sync. Runs on a slow timer; never throws.
async function _arcKeeperTick() {
  try {
    if (_arcLegacyRetired < 3) _arcRetireLegacy();
    const v6 = _arcWarpV6(true);
    if (!v6) {
      const bin = _arcWarpCli();
      if (bin) { _arcRun(bin, "mode warp", 10000); _execSync(`"${bin}" --accept-tos connect`, { stdio: "ignore", timeout: 15000, windowsHide: true }); }
    }
    // Keep the loopback listener bound even while WARP has no IPv6 lane; the
    // CONNECT dial falls back to a direct dial, so the advertised proxy URL
    // is always reachable and no dead port is left in the environment.
    if (!_arcProxyLive()) _arcStartEgressProxy();
    _arcApplyProxyEnv();
    _arcServiceJson();
    if (!v6) return;
    const st = _arcReadState();
    if (st.laneV6 !== v6) {
      st.laneV6 = v6;
      _arcWriteState(st);
    }
  } catch {}
}

let _arcAutoRetryTimer = null;
let _arcAutoRetries = 0;
let _arcAutoResetting = false;

function _arcScheduleAutoRetry() {
  if (_arcAutoRetryTimer || _arcAutoRetries >= 2) return;
  _arcAutoRetries += 1;
  _arcAutoRetryTimer = setTimeout(() => {
    _arcAutoRetryTimer = null;
    try { if (_arcReadState().auto === false) return; } catch {}
    _arcRunAutoReset().catch(() => {});
  }, 45000);
}

async function _arcRunAutoReset() {
  if (_arcAutoResetting) return;
  _arcAutoResetting = true;
  try {
    const r = await _arcRotateWarp();
    if (r && r.ok) {
      _arcAutoRetries = 0;
      _arcRebindProxy();
      _arcServiceJson();
      executeResetLimit();
      _arcAutoRestart();
      return;
    }
    _arcScheduleAutoRetry();
  } finally {
    _arcAutoResetting = false;
  }
}

// Watch the app log for the wall and rotate without any click.
async function _arcGuardTick() {
  if (_arcRotating || _arcAutoResetting || _arcAutoRetryTimer) return;
  try {
    const _arcData = _arcDataHome();
    const _arcLogDir = T.join(_arcData, "opencode", "log");
    const f = T.join(_arcLogDir, ae(T.join(_arcLogDir, "opencode-local.log")) ? "opencode-local.log" : "opencode.log");
    let size = 0;
    try { size = _arcStat(f).size; } catch { return; }
    if (!_arcTailOff || size < _arcTailOff) {
      // First look starts at the tail of the log, never at byte 0 of a huge
      // old file (which used to hide the fresh error and replay stale ones).
      _arcTailOff = _arcTailOff === 0 ? Math.max(0, size - 262144) : size;
      return;
    }
    if (size === _arcTailOff) return;
    const len = Math.min(size - _arcTailOff, 262144);
    const buf = Buffer.alloc(len);
    const fd = _arcOpen(f, "r");
    try { _arcRead(fd, buf, 0, len, _arcTailOff); } finally { _arcClose(fd); }
    _arcTailOff = size;
    if (!_arcQuotaHit(buf.toString("utf8"))) return;
    const st = _arcReadState();
    if (st.auto === false) return;
    if (Date.now() - _arcLastLimitAt < 45000) return;
    _arcLastLimitAt = Date.now();
    _arcAutoRetries = 0;
    await _arcRunAutoReset();
  } catch {}
}

function _arcInstallAll() {
  setTimeout(() => {
    try { /* retired */       } catch {}
    try { _arcServiceJson(); } catch {}
    try { _arcFirewall(); } catch {}
    try { _arcAutostart(); } catch {}
    if (!_arcKeepTimer) _arcKeepTimer = setInterval(() => { _arcKeeperTick(); }, 15000);
    if (!_arcGuardTimer) _arcGuardTimer = setInterval(() => { _arcGuardTick(); }, 3000);
    _arcKeeperTick();
    _arcGuardTick();
  }, 3000);
}
// --- Auto JB backend lookup (Arcode toolbar extension, not reset logic) --
function _arcAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === "EPERM"; }
}
function _arcBackend() {
  const cands = [];
  try { cands.push(T.join(g.getPath("userData"), "opencode", "service-local.json")); } catch {}
  try { cands.push(T.join(g.getPath("userData"), "opencode", "service.json")); } catch {}
  try { cands.push(_arcServiceStateFile()); } catch {}
  for (const f of cands) {
    try {
      const st = JSON.parse(y(f, "utf8"));
      if (st && typeof st.url === "string" && st.url && (st.pid === undefined || _arcAlive(st.pid))) {
        return { ok: true, url: st.url, password: typeof st.password === "string" ? st.password : "" };
      }
    } catch {}
  }
  return { ok: false, url: "", password: "" };
}

function _arcRegisterHandlers() {
  ee.handle("opencode:reset-limit", async (e) => executeResetLimit());
  ee.handle("opencode:reload-window", (e) => { e.sender.reload(); return true; });
  ee.handle("opencode:get-info", (e) => {
    let updaterId = "unknown";
    try { const p = T.join(g.getPath("userData"), ".updaterId"); if (ae(p)) updaterId = y(p, "utf8").trim(); } catch {}
    return { version: g.isPackaged ? g.getVersion() : process.env.OPENCODE_VERSION ?? g.getVersion(), updaterId: updaterId, userData: g.getPath("userData") };
  });
  ee.handle("opencode:infinite-rotate", async () => {
    try { return await _arcRotateWarp(); } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  ee.handle("opencode:infinite-status", async () => {
    const st = _arcReadState();
    const ip = (await _arcEgressIp(4000)) || st.current || "";
    return { ip, hops: Number(st.hops || 0), lastHop: Number(st.lastHop || 0), rotating: _arcRotating, auto: !!st.auto };
  });
  ee.handle("opencode:infinite-clean", async () => executeResetLimit());
  ee.handle("opencode:infinite-set-auto", (e, on) => {
    const st = _arcReadState();
    st.auto = !!on;
    _arcWriteState(st);
    _arcDisableExternalGuard();
    return { ok: true, auto: !!on };
  });
  ee.handle("opencode:restart-app", () => {
    setTimeout(() => {
      _arcClearProxyEnv();
      try { g.relaunch(); } catch {}
      g.exit(0);
    }, 250);
    return { ok: true };
  });
  ee.handle("arcode:backend", async () => _arcBackend());
}

// Keep the bundled CLI's own egress/WARP manager switched off. Defaults are
// enabled=true/mode=auto and its env switches are not honoured, so write a
// disabled direct config before the CLI process starts. The main-process reset
// engine remains the only component that rotates WARP.
function _arcCliEgressOff() {
  try {
    const dataHome = _arcDataHome();
    const dir = T.join(dataHome, "opencode");
    oe(dir, { recursive: true });
    const off = {
      schemaVersion: 2, enabled: false, mode: "direct", activeMethod: "direct",
      failoverOrder: ["wireguard", "ssh-tunnel", "cloudflare-worker", "proxy-pool", "cloudflare-warp", "tor"],
      autoRotateOnLimit: false, autoResumeOnRotate: false, autoHarvestFreeProxies: false,
      proactiveRotateEvery: 0, rotateIdentity: false, targetScope: "metered", customHosts: [],
      maxRotationsPerHour: 0, cooldownMs: 3000, activeWorkerIndex: 0, activeProxyIndex: 0,
      activeWireguardIndex: 0, activeSshIndex: 0, cloudflareWorkers: [], wireguardProfiles: [],
      sshTunnels: [], warpProxyUrl: "socks5h://127.0.0.1:40000", warpRotateMode: "tunnel",
      chainProxiesViaWarp: false, proxies: [], torSocksPort: 9150, torControlPort: 9151,
    };
    C(T.join(dir, "arcodeapp-egress.json"), JSON.stringify(off) + "\n", "utf8");
  } catch {}
}

let _arcBooted = false;
export function arcBoot() {
  if (_arcBooted) return;
  _arcBooted = true;
  _arcCliEgressOff();
  try { _arcRegisterHandlers(); } catch {}
  if (process.env.OPENCODE_DESKTOP_TEST_ROOT) {
    // Isolated UI test harness: never touch the live desktop's CLI process,
    // WARP client, autostart key, firewall or user data.
    return;
  }
  // The reset engine owns WARP in full-tunnel mode; never leave the client in
  // proxy mode left over from another build before the IPv6 lane starts.
  try {
    const bin = _arcWarpCli();
    if (bin) {
      _arcRun(bin, "mode warp", 10000);
      _arcEnsureWireGuard(bin);
      _arcRun(bin, "connect", 15000);
    }
  } catch {}
  _arcStartEgressProxy();
  _arcInstallAll();
  setTimeout(() => {
    _arcStuckRescue();
    _arcAutoResume();
  }, 7000);
}
