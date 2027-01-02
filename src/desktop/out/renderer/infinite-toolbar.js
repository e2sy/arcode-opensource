/*
 * Arcode — manual reset + auto reset toolbar.
 *
 * Both paths run the same internal routine owned by arcode-reset-engine.js:
 * rotate the Cloudflare WARP identity, scrub local usage-limit records,
 * restart the app, then auto-continue the chats that hit the wall.
 */
(function () {
  if (window.__ARCODE_TOOLBAR_LOADED__) return;
  window.__ARCODE_TOOLBAR_LOADED__ = true;

  const LS_AUTO = "ui_toolbar_auto";
  const LS_LAST_RESET = "ui_toolbar_last_reset";
  const RESET_COOLDOWN_MS = 3 * 60 * 1000;
  const BOOT_GRACE_MS = 15000;
  const IS_LINUX = /Linux/i.test((navigator.platform || "") + " " + (navigator.userAgent || ""));
  const BAR_HEIGHT = IS_LINUX ? 48 : 40;

  const bootedAt = Date.now();
  let lastResetAt = Number(localStorage.getItem(LS_LAST_RESET) || 0);
  let autoRotate = localStorage.getItem(LS_AUTO) !== "false";
  let busy = false;
  let busyLabel = "";

  const hasIPC = !!(window.electron && typeof window.electron.rotateWarp === "function");

  const style = document.createElement("style");
  style.id = "ui-toolbar-styles";
  style.textContent = `
    #arcode-community { display: none !important; }
    #ui-bar {
      position: fixed;
      bottom: 0; left: 0;
      width: max-content;
      ${IS_LINUX
        ? `max-width: calc(100vw - 20px);
      height: var(--oc-toolbar-height, ${BAR_HEIGHT}px);
      z-index: 61;
      gap: 7px;
      padding: 8px 14px;
      background-color: var(--kit-bg-subtle, var(--kit-bg-layer-01, #f7f7f7));`
        : `max-width: calc(100vw - 320px);
      height: ${BAR_HEIGHT}px;
      z-index: 999999;
      gap: 10px;
      padding: 0 12px;
      background-color: var(--kit-bg-layer-01, #f7f7f7);`}
      display: flex;
      align-items: center;
      justify-content: flex-start;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 12px;
      border-top: 1px solid var(--kit-border-base, rgba(0, 0, 0, 0.08));
      color: var(--kit-text-base, #2c2a38);
      user-select: none;
      -webkit-app-region: no-drag;
      box-sizing: border-box;
    }
    #ui-bar .oc-egress-pill-group,
    #ui-bar .oc-autojb-pill-group {
      height: 30px;
      align-items: stretch;
    }
    #ui-bar button {
      -webkit-app-region: no-drag;
      cursor: pointer;
    }
    #ui-bar .oc-egress-pill-main:disabled { cursor: wait; opacity: .7; }
    #ui-toast {
      position: fixed; bottom: 58px; left: 12px;
      transform: translateY(16px);
      background-color: #1e1b4b; color: #e0e7ff; border: 1px solid #4338ca;
      padding: 9px 16px; border-radius: 8px;
      font-size: 12.5px; font-weight: 500;
      box-shadow: 0 8px 24px rgba(0, 0, 0, .25);
      z-index: 1000000; opacity: 0; pointer-events: none;
      transition: all .25s cubic-bezier(.16, 1, .3, 1);
      max-width: min(440px, calc(100vw - 24px)); text-align: left;
    }
    #ui-toast.show { transform: translateY(0); opacity: 1; }
    #ui-btn-community {
      display: inline-flex; align-items: center; gap: 6px;
      height: 30px; padding: 0 10px 0 6px;
      border: 0; border-radius: 8px;
      background: #5865F2; color: #fff;
      font: inherit; font-size: 12px; font-weight: 600;
      line-height: 1; white-space: nowrap;
      transition: background .15s ease, transform .15s ease;
    }
    #ui-btn-community:hover { background: #4752c4; }
    #ui-btn-community:active { transform: translateY(1px); }
    #ui-btn-community .acd-mini {
      display: inline-flex; align-items: center; justify-content: center;
      width: 20px; height: 20px; border-radius: 6px;
      background: rgba(255,255,255,.16); font-size: 9.5px; font-weight: 800; letter-spacing: .02em;
    }
    #acd-panel {
      position: fixed; left: 10px; bottom: 48px;
      width: 340px; max-width: calc(100vw - 20px);
      max-height: calc(100vh - 64px); overflow-y: auto;
      z-index: 1000002; display: none; box-sizing: border-box;
      padding: 12px; border-radius: 14px;
      background: #12111c; color: #e9e7f6;
      border: 1px solid rgba(255,255,255,.11);
      box-shadow: 0 22px 60px rgba(0,0,0,.5), 0 0 0 1px rgba(0,0,0,.3);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 12px; line-height: 1.35; text-align: left;
      user-select: none;
    }
    #acd-panel.open { display: block; animation: acd-pop .16s cubic-bezier(.16,1,.3,1); }
    @keyframes acd-pop { from { opacity: 0; transform: translateY(6px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
    #acd-panel *, #acd-panel *::before, #acd-panel *::after { box-sizing: border-box; }
    #acd-panel button:focus-visible { outline: 2px solid #a5b4fc; outline-offset: 2px; }
    #acd-panel .acd-hero {
      border-radius: 10px; padding: 11px;
      background:
        radial-gradient(150px 90px at 88% 0%, rgba(255,255,255,.16), transparent 70%),
        linear-gradient(135deg, #5865F2 0%, #4752c4 55%, #2c2f68 100%);
    }
    .acd-hero-top { display: flex; align-items: center; gap: 10px; }
    .acd-server-badge {
      flex: 0 0 40px; width: 40px; height: 40px; border-radius: 11px;
      display: flex; align-items: center; justify-content: center;
      background: #fff; color: #4752c4; font-size: 13px; font-weight: 800; letter-spacing: .02em;
      box-shadow: 0 4px 12px rgba(0,0,0,.22);
    }
    .acd-hero-copy { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; }
    .acd-hero-copy strong { font-size: 13.5px; font-weight: 700; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acd-hero-copy span { font-size: 11px; color: rgba(255,255,255,.82); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acd-close {
      flex: 0 0 auto; width: 24px; height: 24px; border-radius: 7px;
      border: 0; background: rgba(0,0,0,.22); color: #fff;
      font-size: 16px; line-height: 1; cursor: pointer;
    }
    .acd-close:hover { background: rgba(0,0,0,.36); }
    .acd-hero-actions { display: flex; gap: 7px; margin-top: 10px; }
    .acd-join {
      flex: 1 1 auto; display: inline-flex; align-items: center; justify-content: center; gap: 7px;
      height: 32px; padding: 0 12px; border-radius: 8px; border: 0;
      background: #fff; color: #313338; font-size: 12px; font-weight: 700; cursor: pointer;
    }
    .acd-join:hover { background: #eef0ff; }
    .acd-join-mark {
      display: inline-flex; align-items: center; justify-content: center;
      width: 17px; height: 17px; border-radius: 5px; background: #5865F2; color: #fff;
      font-size: 9px; font-weight: 800;
    }
    .acd-ghost {
      flex: 0 0 auto; height: 32px; padding: 0 10px; border-radius: 8px;
      border: 1px solid rgba(255,255,255,.28); background: rgba(255,255,255,.1);
      color: #fff; font-size: 11.5px; font-weight: 600; cursor: pointer;
    }
    .acd-ghost:hover { background: rgba(255,255,255,.2); }
    .acd-section-label {
      margin: 12px 2px 6px; font-size: 10px; font-weight: 700;
      letter-spacing: .08em; text-transform: uppercase; color: #8f8cab;
    }
    .acd-profile {
      display: flex; align-items: center; gap: 10px;
      padding: 9px 10px; border-radius: 10px;
      background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.07);
    }
    .acd-avatar-wrap {
      position: relative; flex: 0 0 42px; width: 42px; height: 42px; border-radius: 50%;
      overflow: hidden; background: linear-gradient(135deg,#5865F2,#a78bfa);
      display: flex; align-items: center; justify-content: center;
    }
    .acd-avatar { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: none; }
    .acd-avatar-wrap.has-img .acd-avatar { display: block; }
    .acd-avatar-fallback { color: #fff; font-size: 13px; font-weight: 800; letter-spacing: .02em; }
    .acd-avatar-wrap.has-img .acd-avatar-fallback { display: none; }
    .acd-profile-copy { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .acd-profile-copy strong { font-size: 12.5px; font-weight: 700; color: #f3f1ff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acd-profile-copy span { font-size: 11px; color: #9b98b8; }
    .acd-friend {
      flex: 0 0 auto; height: 28px; padding: 0 10px; border-radius: 8px; border: 0;
      background: #3ba55d; color: #fff; font-size: 11.5px; font-weight: 700; cursor: pointer;
    }
    .acd-friend:hover { background: #2f8a4d; }
    .acd-links { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
    .acd-link {
      display: flex; align-items: center; gap: 8px; min-width: 0;
      padding: 8px 9px; border-radius: 9px; text-decoration: none;
      background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.07);
      color: #e9e7f6; transition: background .15s ease, border-color .15s ease;
    }
    .acd-link:hover { background: rgba(255,255,255,.09); border-color: rgba(160,150,255,.35); }
    .acd-chip {
      flex: 0 0 24px; width: 24px; height: 24px; border-radius: 7px;
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 9px; font-weight: 800; letter-spacing: .01em; color: #fff;
    }
    .acd-chip-yt { background: #ff0033; }
    .acd-chip-x { background: #111; border: 1px solid rgba(255,255,255,.25); }
    .acd-chip-tg { background: #26a5e4; }
    .acd-chip-gh { background: #3d444d; }
    .acd-link-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .acd-link-text b { font-size: 11.5px; font-weight: 600; color: #f1effc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acd-link-text small { font-size: 9.5px; color: #908dab; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acd-arrow { flex: 0 0 auto; font-size: 11px; color: #77748f; }
    .acd-foot { margin-top: 10px; text-align: center; font-size: 10px; color: #77748f; }
    .acd-rpc {
      padding: 9px 10px; border-radius: 10px;
      background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.07);
      display: flex; flex-direction: column; gap: 8px;
    }
    .acd-rpc-row { display: flex; align-items: center; gap: 9px; }
    .acd-rpc-copy { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .acd-rpc-copy b { font-size: 12px; font-weight: 650; color: #f1effc; }
    .acd-rpc-copy small { font-size: 10px; color: #9b98b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acd-rpc-dot { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 50%; background: #5c5878; }
    .acd-rpc-dot.on { background: #3ba55d; box-shadow: 0 0 8px rgba(59,165,93,.8); }
    .acd-rpc-dot.err { background: #f5a524; }
    .acd-switch {
      position: relative; flex: 0 0 38px; width: 38px; height: 22px; padding: 0;
      border-radius: 999px; border: 0; background: rgba(255,255,255,.16); cursor: pointer;
      transition: background .15s ease;
    }
    .acd-switch::after {
      content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px;
      border-radius: 50%; background: #fff; transition: transform .15s ease;
    }
    .acd-switch[aria-pressed="true"] { background: #5865F2; }
    .acd-switch[aria-pressed="true"]::after { transform: translateX(16px); }
    .acd-rpc-idrow { display: flex; gap: 6px; }
    .acd-rpc-idrow input {
      flex: 1 1 auto; min-width: 0; height: 30px; padding: 0 9px;
      border-radius: 8px; border: 1px solid rgba(255,255,255,.14);
      background: rgba(0,0,0,.28); color: #f1effc; font: inherit; font-size: 11px;
      font-family: ui-monospace, Consolas, monospace; outline: none;
    }
    .acd-rpc-idrow input:focus { border-color: #a5b4fc; }
    .acd-rpc-idrow button {
      flex: 0 0 auto; height: 30px; padding: 0 11px; border-radius: 8px; border: 0;
      background: #5865F2; color: #fff; font: inherit; font-size: 11px; font-weight: 700; cursor: pointer;
    }
    .acd-rpc-idrow button:hover { background: #4752c4; }
    .acd-rpc-help { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 10px; color: #8f8cab; }
    .acd-rpc-help button {
      border: 0; background: none; padding: 0; color: #a5b4fc; font: inherit; font-size: 10px;
      cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
    }
    .acd-rpc-user {
      display: flex; align-items: center; gap: 8px; padding: 6px 8px;
      border-radius: 8px; background: rgba(88,101,242,.12); border: 1px solid rgba(88,101,242,.28);
    }
    .acd-rpc-user[hidden] { display: none; }
    .acd-rpc-user img {
      flex: 0 0 26px; width: 26px; height: 26px; border-radius: 50%;
      object-fit: cover; background: #5865F2;
    }
    .acd-rpc-user-copy { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
    .acd-rpc-user-copy b {
      font-size: 11.5px; font-weight: 700; color: #f1effc;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .acd-rpc-user-copy small {
      font-size: 10px; color: #a5b4fc;
      font-family: ui-monospace, Consolas, monospace; user-select: all;
    }
    .acd-rpc-copyid {
      flex: 0 0 auto; border: 0; background: rgba(255,255,255,.08); color: #cfcde8;
      border-radius: 6px; font: inherit; font-size: 9.5px; font-weight: 700;
      padding: 3px 6px; cursor: pointer;
    }
    .acd-rpc-copyid:hover { background: rgba(255,255,255,.18); }
    @media (prefers-reduced-motion: reduce) { #acd-panel.open { animation: none; } }

    /* GitHub auto-update button (static - no animated rainbow/gradient loops) */
    #ui-btn-update {
      position: relative;
      display: inline-flex; align-items: center; gap: 6px;
      height: 30px; padding: 0 12px 0 9px;
      border: 0; border-radius: 8px;
      color: #f3f1ff; font: inherit; font-size: 12px; font-weight: 700;
      letter-spacing: .01em; line-height: 1; white-space: nowrap;
      background: #2a2a3d;
      box-shadow: 0 0 0 1px rgba(255, 255, 255, .14) inset;
      overflow: hidden;
    }
    #ui-btn-update:hover { background: #33334a; }
    #ui-btn-update:active { transform: translateY(1px); }
    #ui-btn-update[data-state="busy"] { cursor: wait; }
    #ui-btn-update[data-state="ready"] { background: #3a3550; box-shadow: 0 0 0 1px rgba(255, 255, 255, .32) inset; }
    #ui-btn-update[data-state="error"] { background: #4a2836; }
    #ui-btn-update[data-state="current"] { background: #22352b; box-shadow: 0 0 0 1px rgba(110, 231, 160, .42) inset; }
    #ui-btn-update[data-state="note"] { background: #2c2c44; box-shadow: 0 0 0 1px rgba(165, 180, 252, .38) inset; }
    #ui-btn-update[data-state="error"] .acu-ico { background: rgba(255, 120, 140, .22); }
    #ui-btn-update .acu-label { position: relative; z-index: 1; }
    #ui-btn-update .acu-ico {
      position: relative; z-index: 1;
      display: inline-flex; align-items: center; justify-content: center;
      width: 16px; height: 16px; border-radius: 50%;
      background: rgba(0, 0, 0, .28); font-size: 11px; font-weight: 800;
    }
    #ui-btn-update[data-state="busy"] .acu-ico { animation: acu-spin 1s linear infinite; }
    @keyframes acu-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      #ui-btn-update[data-state="busy"] .acu-ico { animation: none; }
    }
  `;
  document.head.appendChild(style);

  function mount() {
    if (document.getElementById("ui-bar")) return;

  const toast = document.createElement("div");
  toast.id = "ui-toast";
  document.body.appendChild(toast);
  let toastTimer = null;
  function showToast(msg, duration = 3500) {
    toast.textContent = msg;
    toast.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), duration);
  }

  const bar = document.createElement("div");
  bar.id = "ui-bar";
  bar.innerHTML = `
    <div class="oc-egress-pill-group" id="ui-reset-group" data-tone="protected" data-slot="arcode-reset-pill">
      <button type="button" class="oc-egress-pill-main" id="ui-btn-reset" title="Reset usage limit">
        <span class="oc-egress-pill-dot" aria-hidden="true"></span>
        <span id="ui-reset-label">Reset limit</span>
      </button>
    </div>
    <div class="oc-autojb-pill-group" id="ui-auto-group" data-enabled="${autoRotate ? "true" : "false"}">
      <button type="button" class="oc-autojb-main" id="ui-chk-auto" aria-pressed="${autoRotate ? "true" : "false"}" title="Reset automatically the moment the limit is hit">
        <span>Auto-rotate</span>
        <span class="oc-autojb-switch" aria-hidden="true"><span class="oc-autojb-thumb"></span></span>
      </button>
    </div>
    <button type="button" id="ui-btn-update" data-state="idle" title="Check GitHub for a newer Arcode build and update automatically">
      <span class="acu-ico" aria-hidden="true">↻</span><span class="acu-label" id="ui-update-label">Update</span>
    </button>
    <button type="button" id="ui-btn-community" aria-haspopup="dialog" aria-expanded="false" title="Community — Discord server and developer links">
      <span class="acd-mini" aria-hidden="true">DC</span><span>Community</span>
    </button>
  `;
  document.body.appendChild(bar);

  const resetBtn = document.getElementById("ui-btn-reset");
  const resetLabel = document.getElementById("ui-reset-label");
  const autoBtn = document.getElementById("ui-chk-auto");
  const communityBtn = document.getElementById("ui-btn-community");
  const updateBtn = document.getElementById("ui-btn-update");
  const updateLabel = document.getElementById("ui-update-label");

  let updateState = "idle";
  let updateBusy = false;
  let updateVersion = "";
  let updatePercent = 0;
  let updateError = "";
  let updateReady = false;
  let updateTimer = null;
  let updateNote = "";
  let updateNoteKind = "ok";
  let updateNoteTitle = "";
  let updateNoteTimer = null;
  function flashUpdateNote(text, kind, ms, title) {
    updateNote = text || "";
    updateNoteKind = kind === "error" ? "error" : kind === "info" ? "info" : "ok";
    updateNoteTitle = title || text || "";
    if (updateNoteTimer) clearTimeout(updateNoteTimer);
    updateNoteTimer = setTimeout(() => { updateNote = ""; updateNoteTitle = ""; updateNoteTimer = null; renderUpdate(); }, ms || 6000);
    renderUpdate();
  }

  function renderUpdate() {
    if (!updateBtn) return;
    let state = "idle";
    let label = "Update";
    let title = "Check GitHub for a newer Arcode build and update automatically";
    if (updateBusy) {
      state = "busy";
      if (updatePercent > 0 && updatePercent < 100) {
        label = `Updating ${updatePercent}%`;
        title = `Downloading Arcode ${updateVersion || "update"} — ${updatePercent}%`;
      } else {
        label = "Checking…";
        title = "Checking GitHub for updates…";
      }
    } else if (updateReady) {
      state = "ready";
      label = updateVersion ? `Install v${updateVersion}` : "Install update";
      title = updateVersion
        ? `Arcode ${updateVersion} is downloaded and verified — click to install and restart`
        : "Update downloaded and verified — click to install and restart";
    } else if (updateError) {
      state = "error";
      label = "Retry update";
      title = `Update failed: ${updateError}`;
    } else if (updateNote) {
      state = updateNoteKind === "error" ? "error" : updateNoteKind === "info" ? "note" : "current";
      label = updateNote;
      title = updateNoteTitle || label;
    }
    updateBtn.dataset.state = state;
    updateLabel.textContent = label;
    const updateIco = updateBtn.querySelector(".acu-ico");
    if (updateIco) updateIco.textContent = state === "current" ? "✓" : state === "error" ? "!" : state === "ready" ? "↓" : "↻";
    updateBtn.title = title;
    updateBtn.setAttribute("aria-busy", updateBusy ? "true" : "false");
  }

  // Update/community APIs live under window.electron.arcode (preload bridge);
  // accept a top-level method too so older shells keep working.
  function updateApi(name) {
    const nested = window.electron && window.electron.arcode
    if (nested && typeof nested[name] === "function") return nested[name].bind(nested)
    if (window.electron && typeof window.electron[name] === "function") return window.electron[name].bind(window.electron)
    return null
  }

  async function refreshUpdateStatus() {
    const statusFn = updateApi("updateStatus");
    if (!statusFn) return;
    try {
      const st = await statusFn();
      if (!st) return;
      if (st.ready) {
        updateReady = true;
        updateVersion = st.version || updateVersion;
        updateError = "";
      } else if (st.downloading) {
        updateBusy = true;
        updatePercent = Number(st.percent) || 0;
        updateVersion = st.version || updateVersion;
      } else {
        updateReady = false;
        updateBusy = false;
        updatePercent = 0;
        updateError = st.error || updateError;
      }
      if (st.latest && st.currentVersion) {
        updateBtn.title = `Arcode v${st.currentVersion} — latest on GitHub: v${st.latest}`;
      }
    } catch {}
    renderUpdate();
  }

  async function installVerifiedUpdate() {
    updateBusy = true;
    updatePercent = 0;
    updateError = "";
    renderUpdate();
    showToast("Installing update — Arcode will restart…", 8000);
    try {
      const installFn = updateApi("installUpdate");
      if (!installFn) {
        updateBusy = false;
        updateError = "update bridge unavailable";
        renderUpdate();
        showToast("Update failed — restart Arcode to load the update bridge.", 9000);
        return false;
      }
      const res = await installFn();
      if (!res || res.ok === false) {
        updateBusy = false;
        updateReady = false;
        updateError = (res && res.message) || "install failed";
        renderUpdate();
        showToast("Update failed: " + updateError, 10000);
        return false;
      }
      updateBusy = true;
      updatePercent = 100;
      renderUpdate();
      return true;
    } catch (err) {
      updateBusy = false;
      updateReady = false;
      updateError = err && err.message ? err.message : String(err);
      renderUpdate();
      showToast("Update failed: " + updateError, 10000);
      return false;
    }
  }

  function withUpdateTimeout(promise, ms, label) {
    let timer = null;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label || "update request timed out")), ms);
    });
    return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
  }

  async function runUpdateCheck(opts = {}) {
    const checkFn = updateApi("checkForUpdate");
    // The update bridge lives under window.electron.arcode and must not be
    // gated on the unrelated rotateWarp bridge (older shells can have one
    // without the other). Only a genuinely missing check API falls back to
    // the releases page.
    if (!checkFn) {
      updateBusy = false;
      updateReady = false;
      updateError = "";
      flashUpdateNote("Opening GitHub…", "info", 4000);
      const openFn = updateApi("openUpdateRelease");
      if (openFn) openFn().catch(() => {});
      else window.open("https://github.com/e2sy/arcode-opensource/releases/latest", "_blank", "noopener");
      showToast("Opening the latest Arcode release on GitHub…", 5000);
      return;
    }
    if (updateBusy) return;
    updateBusy = true;
    updatePercent = 0;
    updateError = "";
    updateNote = "";
    updateNoteTitle = "";
    renderUpdate();
    try {
      // Main side already aborts its GitHub fetch at 25s; this guard covers a
      // wedged IPC bridge so the button can never stay stuck on Checking.
      const res = await withUpdateTimeout(
        Promise.resolve(checkFn({ force: opts.force !== false })),
        45000,
        "GitHub did not answer in time"
      );
      const status = res && res.status;
      if (status === "ready") {
        updateBusy = false;
        updateReady = true;
        updateVersion = (res && res.version) || updateVersion;
        updatePercent = 100;
        renderUpdate();
        if (opts.install !== false) await installVerifiedUpdate();
        else {
          flashUpdateNote(`Install v${updateVersion}`, "ok", 8000, `Arcode ${updateVersion} is downloaded and verified — click Install to restart.`);
          showToast(`Arcode ${updateVersion} is ready — click the Update button to install.`, 6000);
        }
        return;
      }
      updateBusy = false;
      if (status === "up-to-date") {
        updateReady = false;
        updateError = "";
        const v = (res && (res.version || res.latest)) || "";
        const cleanV = String(v).replace(/^v/i, "");
        const shortV = cleanV.replace(/-v\d+-beta$/i, "");
        flashUpdateNote(shortV ? `Up to date · ${shortV}` : "Up to date ✓", "ok", 5200, cleanV ? `You're on the latest version (v${cleanV}).` : "You're on the latest version.");
        showToast(cleanV ? `You're on the latest version (v${cleanV}).` : "You're on the latest version.", 3800);
        return;
      }
      updateReady = false;
      if (status === "unavailable") {
        updateError = (res && res.message) || "GitHub unreachable";
        flashUpdateNote("Update unavailable", "error", 7000, `Could not reach the update service: ${updateError}. Check the connection/proxy and retry.`);
      } else {
        updateError = (res && res.message) || "update check failed";
      }
      renderUpdate();
      showToast("Update check failed — " + updateError, 9000);
    } catch (err) {
      updateBusy = false;
      updateReady = false;
      updateError = err && err.message ? err.message : String(err);
      flashUpdateNote("Retry update", "error", 8000, `Update check failed: ${updateError}`);
      renderUpdate();
      showToast("Update check failed — " + updateError, 9000);
    }
  }

  if (updateBtn) {
    updateBtn.addEventListener("click", () => {
      if (updateBusy) return;
      if (updateReady) {
        const openFn = updateApi("openUpdateRelease");
        if (openFn && !updateVersion) {
          openFn().catch(() => {});
          return;
        }
        installVerifiedUpdate();
        return;
      }
      runUpdateCheck({ force: true, install: true });
    });
    const onReadyFn = updateApi("onUpdateReady");
    if (onReadyFn) {
      onReadyFn((info) => {
        updateReady = true;
        updateBusy = false;
        updateVersion = (info && info.version) || updateVersion;
        updateError = "";
        renderUpdate();
        showToast(`Arcode ${updateVersion} update downloaded — click Install to restart.`, 7000);
      });
    }
    const onProgressFn = updateApi("onUpdateProgress");
    if (onProgressFn) {
      onProgressFn((info) => {
        updateBusy = true;
        updatePercent = Math.max(0, Math.min(100, Number(info && info.percent) || 0));
        updateVersion = (info && info.version) || updateVersion;
        renderUpdate();
      });
    }
    refreshUpdateStatus();
  }

  function render() {
    resetBtn.disabled = busy;
    resetLabel.textContent = busy && busyLabel ? busyLabel : "Reset limit";
    autoBtn.setAttribute("aria-pressed", autoRotate ? "true" : "false");
    document.getElementById("ui-auto-group").dataset.enabled = autoRotate ? "true" : "false";
  }
  function setBusy(on, label = "") {
    busy = on;
    busyLabel = label;
    render();
  }

  function adjustLayout() {
    // Linux joins the app footer (.oc-toolbar), which already reserves its
    // height through --oc-toolbar-height and #root padding-bottom. Other
    // platforms keep the original inline root offset.
    if (IS_LINUX) return;
    const root = document.getElementById("root");
    if (root) {
      root.style.height = `calc(100dvh - ${BAR_HEIGHT}px)`;
      root.style.marginBottom = `${BAR_HEIGHT}px`;
    }
  }
  adjustLayout();
  window.addEventListener("resize", adjustLayout);

  function clearLocalLocks() {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key) continue;
      const k = key.toLowerCase();
      if (k.includes("limit") || k.includes("upsell") || k.includes("quota") || k === "free-limit" || k === "go-upsell") {
        localStorage.removeItem(key);
      }
    }
  }

  function failToast(reason, mode) {
    const r = String(reason || "");
    let hint;
    if (/in progress/i.test(r)) {
      hint = "A reset is already running — give it a few seconds.";
    } else if (/ip_unchanged|identity|burnt|unchanged/i.test(r)) {
      hint = mode === "auto"
        ? "The connection didn't refresh — retrying in a minute."
        : "The network didn't refresh — press Reset limit again.";
    } else if (/not found/i.test(r)) {
      hint = "The connection client is missing — reinstall Arcode to repair it.";
    } else {
      hint = "Check your internet connection, then try again.";
    }
    showToast("Reset failed. " + hint, 10000);
    if (reason) console.warn("[toolbar] reset failed:", reason);
  }

  let autoRetries = 0;
  function scheduleRetry(mode, reason) {
    if (mode !== "auto" || autoRetries >= 2) return;
    if (/in progress/i.test(String(reason || ""))) return;
    if (!/ip_unchanged|identity|burnt|unchanged|not found/i.test(String(reason || ""))) return;
    autoRetries += 1;
    setTimeout(() => { runFlow("auto", true); }, 45000);
  }

  async function runFlow(mode, isRetry = false) {
    if (busy) return;
    if (mode === "auto" && !autoRotate) return;
    if (mode === "auto" && !isRetry && Date.now() - lastResetAt < RESET_COOLDOWN_MS) return;
    if (!isRetry) autoRetries = 0;

    lastResetAt = Date.now();
    localStorage.setItem(LS_LAST_RESET, String(lastResetAt));

    setBusy(true, "Resetting…");
    showToast(mode === "auto" ? "Limit detected — resetting…" : "Resetting…", 6000);

    try {
      clearLocalLocks();

      let res = { ok: true };
      if (hasIPC) res = await window.electron.rotateWarp();

      if (!res || res.ok === false) {
        setBusy(false);
        failToast(res && res.error, mode);
        scheduleRetry(mode, res && res.error);
        return;
      }

      showToast("Clearing limits…", 4000);
      setBusy(true, "Cleaning…");
      if (hasIPC && window.electron.cleanLimits) {
        try { await window.electron.cleanLimits(); } catch {}
      }
      clearLocalLocks();

      setBusy(true, "Restarting…");
      showToast(mode === "auto" ? "Cleared — restarting…" : "Restarting…", 4000);
      if (hasIPC && window.electron.restartApp) {
        await window.electron.restartApp();
      } else if (hasIPC && window.electron.reloadWindow) {
        await window.electron.reloadWindow();
      } else {
        location.reload();
      }
    } catch (err) {
      const reason = err && err.message ? err.message : String(err);
      setBusy(false);
      failToast(reason, mode);
      scheduleRetry(mode, reason);
    } finally {
      setTimeout(() => { if (busy) setBusy(false); }, 2500);
    }
  }

  const LIMIT_PHRASES = [
    "you've used today's free messages",
    "you\u2019ve used today\u2019s free messages",
    "free usage exceeded",
    "free limit reached",
    "free usage limit",
    "usage limit reached",
    "subscribe to opencode go",
    "opencode go to keep going",
    "free models work in opencode",
    "your free messages reset at",
    "freeusagelimiterror",
    "provider.free-limit",
    "go-upsell",
  ];
  const SHORT_TEXT_MAX = 320;
  const CONFIRM_DELAY_MS = 1800;

  function hasLimitText(text) {
    if (!text) return false;
    const t = text.toLowerCase();
    return LIMIT_PHRASES.some((p) => t.includes(p));
  }

  function noticeIn(root) {
    if (!root || root.nodeType !== 1) return null;
    const stack = [root];
    let steps = 0;
    while (stack.length && steps < 1500) {
      const el = stack.pop();
      steps++;
      if (el.offsetParent === null) continue;
      const txt = (el.innerText || "").trim();
      if (txt && txt.length <= SHORT_TEXT_MAX && hasLimitText(txt)) {
        let deeper = false;
        for (const child of el.children) {
          const ct = (child.innerText || "").trim();
          if (ct && ct.length <= SHORT_TEXT_MAX && hasLimitText(ct)) { deeper = true; break; }
        }
        if (!deeper) return el;
      }
      for (const child of el.children) stack.push(child);
    }
    return null;
  }

  let candidate = null;
  let confirmTimer = null;
  function consider(el) {
    if (!el || !autoRotate || busy) return;
    if (Date.now() - bootedAt < BOOT_GRACE_MS) return;
    if (Date.now() - lastResetAt < RESET_COOLDOWN_MS) return;
    if (!el.closest("main") && !el.closest('[role="dialog"],[role="alert"]')) return;
    if (el.closest('[data-testid*="usage" i],[data-testid*="settings" i],[class*="usage" i],[class*="settings" i]')) return;
    const text = (el.innerText || "").trim();
    if (!text || text.length > SHORT_TEXT_MAX || !hasLimitText(text)) return;
    if (candidate && candidate.el === el && candidate.text === text) return;
    candidate = { el, text };
    if (confirmTimer) clearTimeout(confirmTimer);
    confirmTimer = setTimeout(() => {
      if (!candidate) return;
      const node = candidate.el;
      const seen = candidate.text;
      if (!node.isConnected || node.offsetParent === null) return;
      const now = (node.innerText || "").trim();
      if (now !== seen || !hasLimitText(now)) return;
      if (!autoRotate || busy) return;
      if (Date.now() - lastResetAt < RESET_COOLDOWN_MS) return;
      runFlow("auto");
    }, CONFIRM_DELAY_MS);
  }

  const observer = new MutationObserver((records) => {
    if (!autoRotate || busy) return;
    let elementAdds = 0;
    for (const r of records) if (r.type === "childList") elementAdds += r.addedNodes.length;
    if (elementAdds > 15) return;
    for (const r of records) {
      if (r.type === "characterData") {
        const el = r.target && r.target.parentElement;
        const txt = el ? (el.innerText || "").trim() : "";
        if (el && txt && txt.length <= SHORT_TEXT_MAX && hasLimitText(txt)) { consider(el); return; }
        continue;
      }
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        const el = noticeIn(n);
        if (el) { consider(el); return; }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  resetBtn.addEventListener("click", () => runFlow("manual"));
  autoBtn.addEventListener("click", () => {
    autoRotate = !autoRotate;
    localStorage.setItem(LS_AUTO, autoRotate ? "true" : "false");
    if (hasIPC && window.electron.setAuto) window.electron.setAuto(autoRotate).catch(() => {});
    render();
    showToast(`Auto-rotate ${autoRotate ? "enabled" : "disabled"}`, 2500);
  });

  // ---- Community panel: Discord server, developer profile, links --------
  const COMMUNITY = {
    invite: "https://discord.gg/b3dtm7jNN",
    inviteCode: "b3dtm7jNN",
    serverName: "Arcode Community",
    devName: "Mayank Bhaskar",
    devHandle: "godxmaya",
    avatar: "https://github.com/e2sy.png?size=160",
    links: [
      { key: "yt", label: "YouTube", sub: "@mayankforge", url: "https://www.youtube.com/@mayankforge" },
      { key: "x", label: "X / Twitter", sub: "@mayankbhaskarrr", url: "https://x.com/mayankbhaskarrr" },
      { key: "tg", label: "Telegram", sub: "@ExploitArc", url: "https://t.me/ExploitArc" },
      { key: "gh", label: "GitHub", sub: "e2sy/arcode-opensource", url: "https://github.com/e2sy/arcode-opensource" },
    ],
  };

  function openExternal(url) {
    try {
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {}
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch { return false; }
  }

  const linkChips = { yt: "YT", x: "X", tg: "TG", gh: "GH" };
  const linksHtml = COMMUNITY.links.map((l) =>
    '<a class="acd-link" data-acd-link="' + l.key + '" href="' + l.url + '" target="_blank" rel="noreferrer">' +
      '<span class="acd-chip acd-chip-' + l.key + '" aria-hidden="true">' + linkChips[l.key] + '</span>' +
      '<span class="acd-link-text"><b>' + l.label + '</b><small>' + l.sub + '</small></span>' +
      '<span class="acd-arrow" aria-hidden="true">\u2197</span>' +
    '</a>'
  ).join("");

  const panel = document.createElement("section");
  panel.id = "acd-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Arcode community");
  panel.innerHTML =
    '<div class="acd-hero">' +
      '<div class="acd-hero-top">' +
        '<div class="acd-server-badge" id="acd-server-badge" aria-hidden="true">AC</div>' +
        '<div class="acd-hero-copy">' +
          '<strong id="acd-server-name">' + COMMUNITY.serverName + '</strong>' +
          '<span id="acd-counts">Join for builds, updates and support</span>' +
        '</div>' +
        '<button type="button" class="acd-close" id="acd-close" aria-label="Close community panel">\u00d7</button>' +
      '</div>' +
      '<div class="acd-hero-actions">' +
        '<button type="button" class="acd-join" id="acd-join"><span class="acd-join-mark" aria-hidden="true">D</span>Join Discord server</button>' +
        '<button type="button" class="acd-ghost" id="acd-open-discord" title="Open Discord in the browser">Open Discord</button>' +
      '</div>' +
    '</div>' +
    '<div class="acd-section-label">Developer</div>' +
    '<div class="acd-profile">' +
      '<div class="acd-avatar-wrap" id="acd-avatar-wrap">' +
        '<img class="acd-avatar" id="acd-avatar" alt="" src="' + COMMUNITY.avatar + '" referrerpolicy="no-referrer" />' +
        '<span class="acd-avatar-fallback" aria-hidden="true">MB</span>' +
      '</div>' +
      '<div class="acd-profile-copy"><strong>' + COMMUNITY.devName + '</strong><span>@' + COMMUNITY.devHandle + '</span></div>' +
      '<button type="button" class="acd-friend" id="acd-add-friend" title="Copy my Discord username">Add Friend</button>' +
    '</div>' +
    '<div class="acd-section-label">Links</div>' +
    '<div class="acd-links">' + linksHtml + '</div>' +
    '<div class="acd-section-label">Discord Activity</div>' +
    '<div class="acd-rpc">' +
      '<div class="acd-rpc-row">' +
        '<span class="acd-rpc-dot" id="acd-rpc-dot" aria-hidden="true"></span>' +
        '<div class="acd-rpc-copy"><b>Show my activity in Discord</b><small id="acd-rpc-status">Checking\u2026</small></div>' +
        '<button type="button" class="acd-switch" id="acd-rpc-toggle" aria-pressed="false" aria-label="Show my Arcode activity in Discord"></button>' +
      '</div>' +
      '<div class="acd-rpc-user" id="acd-rpc-user" hidden>' +
        '<img id="acd-rpc-avatar" alt="" decoding="async" referrerpolicy="no-referrer" />' +
        '<div class="acd-rpc-user-copy"><b id="acd-rpc-uname"></b><small id="acd-rpc-uid"></small></div>' +
        '<button type="button" class="acd-rpc-copyid" id="acd-rpc-copyid" title="Copy Discord user ID">Copy ID</button>' +
      '</div>' +
      '<div class="acd-rpc-idrow">' +
        '<input type="text" id="acd-rpc-client" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="Discord Application ID" aria-label="Discord Application ID" />' +
        '<button type="button" id="acd-rpc-save">Save</button>' +
      '</div>' +
      '<div class="acd-rpc-help"><span>Uses your Discord developer app id</span><button type="button" id="acd-rpc-portal">Create one \u2197</button></div>' +
    '</div>' +
    '<div class="acd-foot">Arcode Open Source \u00b7 MIT \u00b7 no license key, no trial</div>';
  document.body.appendChild(panel);

  const countsEl = document.getElementById("acd-counts");
  const avatarEl = document.getElementById("acd-avatar");
  const avatarWrap = document.getElementById("acd-avatar-wrap");
  avatarEl.addEventListener("load", () => { if (avatarEl.naturalWidth > 0) avatarWrap.classList.add("has-img"); });
  avatarEl.addEventListener("error", () => { avatarWrap.classList.remove("has-img"); });
  if (avatarEl.complete && avatarEl.naturalWidth > 0) avatarWrap.classList.add("has-img");

  let panelOpen = false;
  let guildLoaded = false;

  function setPanel(open) {
    panelOpen = !!open;
    panel.classList.toggle("open", panelOpen);
    communityBtn.setAttribute("aria-expanded", panelOpen ? "true" : "false");
    if (panelOpen) {
      if (!guildLoaded) loadGuildInfo();
      if (typeof refreshRpc === "function") refreshRpc();
      const joinBtn = document.getElementById("acd-join");
      if (joinBtn) joinBtn.focus();
    }
  }

  async function loadGuildInfo() {
    guildLoaded = true;
    try {
      const url = "https://discord.com/api/v10/invites/" + encodeURIComponent(COMMUNITY.inviteCode) + "?with_counts=true";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.guild) return;
      const name = String(data.guild.name || "").trim();
      if (name) {
        document.getElementById("acd-server-name").textContent = name;
        document.getElementById("acd-server-badge").textContent =
          name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
      }
      const members = Number(data.approximate_member_count);
      const online = Number(data.approximate_presence_count);
      if (Number.isFinite(members) && members > 0) {
        countsEl.textContent = members.toLocaleString() + " members" +
          (Number.isFinite(online) && online > 0 ? " \u00b7 " + online.toLocaleString() + " online" : "");
      }
    } catch {}
  }

  communityBtn.addEventListener("click", () => setPanel(!panelOpen));
  document.getElementById("acd-close").addEventListener("click", () => setPanel(false));
  document.getElementById("acd-join").addEventListener("click", () => {
    openExternal(COMMUNITY.invite);
    showToast("Opening Discord invite\u2026", 2500);
  });
  document.getElementById("acd-open-discord").addEventListener("click", () => {
    openExternal("https://discord.com/channels/@me");
  });
  document.getElementById("acd-add-friend").addEventListener("click", async () => {
    const ok = await copyText(COMMUNITY.devHandle);
    showToast(ok
      ? 'Copied "' + COMMUNITY.devHandle + '" \u2014 paste it in Discord to add me'
      : "Discord username: " + COMMUNITY.devHandle, 3500);
  });
  panel.addEventListener("click", (e) => {
    const a = e.target && e.target.closest ? e.target.closest("a[data-acd-link]") : null;
    if (!a) return;
    e.preventDefault();
    openExternal(a.href);
  });
  document.addEventListener("mousedown", (e) => {
    if (!panelOpen) return;
    if (panel.contains(e.target) || communityBtn.contains(e.target)) return;
    setPanel(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && panelOpen) setPanel(false);
  });

  // ---- Discord Rich Presence (main-process IPC bridge) ------------------
  const rpcEls = {
    dot: document.getElementById("acd-rpc-dot"),
    status: document.getElementById("acd-rpc-status"),
    toggle: document.getElementById("acd-rpc-toggle"),
    client: document.getElementById("acd-rpc-client"),
    save: document.getElementById("acd-rpc-save"),
    portal: document.getElementById("acd-rpc-portal"),
    user: document.getElementById("acd-rpc-user"),
    avatar: document.getElementById("acd-rpc-avatar"),
    uname: document.getElementById("acd-rpc-uname"),
    uid: document.getElementById("acd-rpc-uid"),
    copyid: document.getElementById("acd-rpc-copyid"),
  };
  let rpcState = { enabled: true, configured: false, connected: false, clientId: "", lastError: "", user: null, discordId: "" };
  rpcEls.avatar.addEventListener("error", () => { rpcEls.avatar.style.display = "none"; });

  function renderRpcUser() {
    const u = rpcState.user;
    // The main process auto-fetches the signed-in Discord account from the
    // READY event, so the id appears as soon as Discord is connected.
    if (u && u.id) {
      rpcEls.user.hidden = false;
      rpcEls.uname.textContent = u.displayName || u.username || u.tag || ("user-" + String(u.id).slice(-4));
      rpcEls.uid.textContent = "Discord ID " + u.id;
      const src = u.avatarUrl || "";
      if (src) {
        if (rpcEls.avatar.getAttribute("src") !== src) {
          rpcEls.avatar.style.display = "";
          rpcEls.avatar.src = src;
        }
      } else {
        rpcEls.avatar.removeAttribute("src");
        rpcEls.avatar.style.display = "none";
      }
    } else {
      rpcEls.user.hidden = true;
    }
  }

  function renderRpc(next) {
    if (next && typeof next === "object") rpcState = Object.assign({}, rpcState, next);
    const enabled = rpcState.enabled !== false;
    rpcEls.toggle.setAttribute("aria-pressed", enabled ? "true" : "false");
    if (document.activeElement !== rpcEls.client && rpcEls.client.value !== (rpcState.clientId || "")) {
      rpcEls.client.value = rpcState.clientId || "";
    }
    renderRpcUser();
    let text = "Off";
    let cls = "";
    if (enabled) {
      if (rpcState.connected) {
        const who = rpcState.user && rpcState.user.displayName ? " as " + rpcState.user.displayName : "";
        text = "Connected" + who + " \u2014 friends see your activity";
        cls = "on";
      } else if (!rpcState.configured) {
        text = "Paste your Discord Application ID below";
        cls = "err";
      } else {
        text = rpcState.lastError || "Waiting for Discord\u2026";
        cls = "err";
      }
    }
    rpcEls.dot.className = "acd-rpc-dot" + (cls ? " " + cls : "");
    rpcEls.status.textContent = text;
  }

  rpcEls.copyid.addEventListener("click", async () => {
    const id = (rpcState.user && rpcState.user.id) || rpcState.discordId || "";
    if (!id) return;
    try {
      await navigator.clipboard.writeText(id);
      showToast("Copied Discord ID " + id, 3000);
    } catch {
      showToast("Discord ID: " + id, 6000);
    }
  });

  async function refreshRpc() {
    const statusFn = updateApi("discordStatus");
    if (!hasIPC || !statusFn) return;
    try { renderRpc(await statusFn()); } catch {}
  }

  rpcEls.toggle.addEventListener("click", async () => {
    const cfgFn = updateApi("discordConfig");
    if (!hasIPC || !cfgFn) return;
    const next = !(rpcState.enabled !== false);
    try {
      renderRpc(await cfgFn({ enabled: next }));
      showToast(next ? "Discord activity enabled" : "Discord activity hidden", 2600);
    } catch {}
  });

  async function saveRpcClientId() {
    const cfgFn = updateApi("discordConfig");
    if (!hasIPC || !cfgFn) return;
    const raw = String(rpcEls.client.value || "").trim();
    const digits = raw.replace(/[^\d]/g, "");
    if (raw && !/^\d{15,25}$/.test(digits)) {
      showToast("Application ID is a 17-20 digit number from the Discord developer portal.", 6000);
      return;
    }
    try {
      const st = await cfgFn({ clientId: digits });
      renderRpc(st);
      rpcEls.client.blur();
      showToast(digits ? "Discord Application ID saved" : "Discord Application ID cleared", 3000);
    } catch (err) {
      showToast("Could not save Discord Application ID", 4000);
    }
  }
  rpcEls.save.addEventListener("click", saveRpcClientId);
  rpcEls.client.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveRpcClientId(); }
  });
  rpcEls.portal.addEventListener("click", () => {
    const openFn = updateApi("discordOpenPortal");
    if (openFn) openFn().catch(() => {});
    else openExternal("https://discord.com/developers/applications");
  });

  const onDiscordFn = updateApi("onDiscordStatus");
  if (hasIPC && onDiscordFn) onDiscordFn((st) => renderRpc(st));
  refreshRpc();

  // Report what the user is doing so Discord shows it under the Arcode app.
  function detectActivity() {
    const url = String(location.hash || "") + String(location.pathname || "");
    const inSettings = /settings/i.test(url);
    const inSession = /session/i.test(url);
    let title = "";
    const selectors = [
      '[data-slot="session-header"] input',
      'main [data-component="inline-input"]',
      'main h1',
      'header h1',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (!el || el.offsetParent === null) continue;
      const value = String(el.value || el.textContent || "").trim();
      if (value && value.length <= 80) { title = value; break; }
    }
    let details = "Browsing Arcode";
    let state = "Open Source workspace";
    if (inSettings) {
      details = "Settings";
      state = "Arcode Open Source";
    } else if (inSession) {
      details = title || "In a chat";
      state = "Arcode Open Source";
    } else if (title) {
      details = title;
    }
    return { details, state };
  }

  let lastActivityJson = "";
  function reportActivity(force) {
    const sendFn = updateApi("discordActivity");
    if (!hasIPC || !sendFn) return;
    const act = detectActivity();
    const json = JSON.stringify(act);
    if (!force && json === lastActivityJson) return;
    lastActivityJson = json;
    Promise.resolve(sendFn(act)).catch(() => {});
  }
  reportActivity(true);
  setInterval(() => reportActivity(false), 5000);

  render();
  if (hasIPC && window.electron.setAuto) window.electron.setAuto(autoRotate).catch(() => {});
  console.log("[toolbar] ready");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
