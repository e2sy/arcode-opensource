// arcode-open-source: egress bridge host
//
// Runs packaging/egress-bridge.mjs inside a bounded Electron app.
//
// Why: the service shim used to start the bridge with
// `electron.exe bridge.mjs` plus ELECTRON_RUN_AS_NODE=1. Builds with the
// RunAsNode fuse disabled ignore that variable, so the child became a full
// Arcode window, which started the service again - a fork bomb that spawned
// hundreds of Electron processes. Giving Electron a real app directory keeps
// the process bounded: this app only hosts the bridge HTTP server and its
// engine child.
import { app } from 'electron'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
// Dynamic import() on Windows rejects bare drive-letter paths with
// ERR_UNSUPPORTED_ESM_URL_SCHEME; always hand the loader a file:// URL.
const bridge = pathToFileURL(path.resolve(here, '..', 'egress-bridge.mjs')).href

// Single instance of the bridge host; the bridge itself also locks per state
// file, so a second host exits instead of spawning another engine.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('window-all-closed', () => {})
  app.whenReady().then(async () => {
    try {
      const { main } = await import(bridge)
      await main()
    } catch (err) {
      console.error('[egress-bridge] ' + (err?.stack ?? err))
      app.exit(1)
    }
  }).catch((err) => {
    console.error('[egress-bridge] ' + (err?.stack ?? err))
    app.exit(1)
  })
}
