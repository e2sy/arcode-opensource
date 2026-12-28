# Arcode Android — Feature Parity Report

Source of truth inspected: `https://github.com/e2sy/arcode-opensource.git` (commit `f698924`).
Application ID: `com.arcode.mobile` (open-source, activation-free edition).

| Area | Original Desktop Feature | Android Status | Notes |
| --- | --- | --- | --- |
| Branding & Icon | `arcode` name, `#111114` `ae` icon mark | Implemented and tested (build) | Reused authentic PNG assets from `src/desktop/resources/icons/` |
| Themes (36 total) | `oc-2` + 35 built-in light/dark themes | Implemented and tested (build) | Exact hex seeds extracted verbatim from `src/desktop/out/renderer/assets/*.js` |
| Typography | Inter + JetBrains Mono | Implemented and tested (build) | Bundled locally in `res/font/` |
| Sidebar & Sessions | New session, search, pin, rename, delete, workspace switcher | Implemented and tested (build) | Room-backed persistent sessions surviving restarts |
| AI Streaming | OpenCode Native (52 models incl. `deepseek-v4.1-flash-free`, `deepseek-v4-flash-free`), DeepSeek, OpenAI, Gemini, Anthropic, OpenRouter (+ free models), Ollama, Localhost/Termux, Custom | Implemented and tested (build) | Real OkHttp SSE streaming; exact model catalog from `packaging/egress-bridge.mjs`; zero mock responses |
| Local AI Mode (Offline) | On-device LiteRT-LM (`litertlm-android:0.18.0`) — Gemma 3 1B IT (~584 MB), Qwen3 0.6B (~614 MB), Qwen3 1.7B (~1.63 GB), Gemma 4 E2B IT (~2.58 GB), Qwen2.5-Coder 3B (~3.4 GB) + SAF `.litertlm`/`.task` import | Implemented and tested (build) | Zero login or API key; resumable HTTPS download into `filesDir/litert_models/`; single-thread executor with GPU→CPU fallback & session continuation |
| Cloud Quota Handling & Auto Fallback | Structured `AiErrorClassifier`, cooldowns, dedupe, **Auto Local Fallback** pill beside **Auto reset** | Implemented and tested (build + unit tests) | Distinguishes cloud `"Free usage limit reached"` from Arcode local counter; prevents retry loops & duplicate messages; single-hop fallback |
| Local Endpoint Discovery | Auto-probe Ollama (`127.0.0.1:11434`), Termux OpenCode (`127.0.0.1:4096`), and custom localhost OpenAI-compat servers | Implemented and tested (build) | Real HTTP health checks & automatic model discovery (never fake Connected) |
| OpenCode Server Mode | Authenticated `/api/*` server (`stock-engine-service.js`) | Requires external runtime | Connects to local Termux `opencode serve` or private remote server with Basic Auth |
| Embedded OpenCode Binary | `opencode-cli.exe` / desktop Electron runtime | Unsupported with technical explanation | Windows EXE / desktop Electron binary cannot run natively inside an unrooted Android sandbox |
| Agent Selection | Build, Plan, Review, Debug, Docs | Implemented and tested (build) | Distinct system prompts + read-only Plan mode |
| Tool Calling & Approval | `list_files`, `read_file`, `write_file`, `edit_file`, `search_files` | Implemented and tested (build) | Gated by Allow Once / Always / Deny dialog + path traversal guard + undo snapshots |
| Local Usage Limits & Auto-Reset Toolbar | `docs/USAGE-LIMITS.md` + `infinite-toolbar.js` bottom reset/auto-reset bar | Implemented and tested (build) | Room ledger using `ceil(chars/4)` estimate, manual reset, auto-reset toggle, daily countdown; separate from upstream provider quotas |
| File Manager | Tree, CRUD, cut/copy/paste, rename, delete confirm, project search, ZIP import/export, SAF folder open | Implemented and tested (build) | Includes Zip Slip path protection |
| Code Editor | Multi-tab, syntax highlight, line numbers, find/replace, undo/redo, auto-save, unsaved confirm | Implemented and tested (build) | Pure-Compose highlighter driven by active theme tokens |
| Terminal | Multi-tab ANSI shell, history, interrupt, font size, `ESC\|TAB\|CTRL\|ALT\|SHIFT\|↑\|↓\|←\|→` | Implemented and tested (build) | Real local Android `sh` (`ProcessBuilder`), non-root; Termux recommended for `opencode`/`git`/`node` CLI |
| Git & Diff Viewer | Init, clone, status, branches, stage/unstage, commit, pull, push, history, unified & side-by-side diff, restore confirm | Implemented and tested (build) | Powered by real JGit `5.13.3` pure-Java library + Keystore GitHub PAT |
| Document Preview | PDF, Images, Markdown, HTML (sandboxed), JSON | Implemented and tested (build) | Native `PdfRenderer` + Compose Markdown + sandboxed WebView (no JS bridge) |
| Office Previews | DOCX, XLSX, PPTX | Partially implemented | Read-only preview via native OOXML ZIP/XML parsers; binary WASM round-trip editing (35MB desktop WASM bundles) not bundled in APK |
| Security | Keystore-encrypted API keys, no backup of secrets, loopback-only cleartext | Implemented and tested (build) | `AES/GCM/NoPadding` hardware Keystore + `network_security_config.xml` |
| Adaptive Layouts | Portrait drawer + bottom nav; landscape/tablet persistent sidebar | Implemented and tested (build) | Edge-to-edge insets, `imePadding()`, `BackHandler` |
| Network Proxy / Egress Shield / Freebuff | Standard HTTP proxy vs. desktop `tor`/`wireproxy.exe`/`freebuff.exe` & quota-bypass rotation | Partially implemented (proxy only) | Standard user-configured HTTP proxy routing supported on Direct API client. Automated IP/WARP/Tor rotation to bypass upstream quotas, jailbreak automation, and Windows-only `freebuff.exe` are excluded |
| CI APK Workflow | GitHub Actions APK builder & Pre-release publisher | Implemented and tested (build) | `.github/workflows/build-android.yml` builds/verifies APKs (`apksigner`, `SHA256SUMS.txt`, ARM64 native libs) and publishes GitHub Pre-releases on `v*` tag push or manual dispatch |
| Preview vs Physical-Device QA | Cloud preview (streaming emulator) vs physical ARM64 Android phone | Partially verified (build + JVM/Robolectric tests) | Preview container shares cloud IP (may trigger upstream `"Free usage limit reached"`) and lacks ADB; physical ARM64 devices support full LiteRT-LM CPU/GPU offline inference after downloading a `.litertlm` model |
