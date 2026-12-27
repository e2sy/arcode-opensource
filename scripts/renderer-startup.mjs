// Read one desktop log directory without printing paths, message text or URLs.
// Usage: node scripts/renderer-startup.mjs <directory containing main.log>
import { open } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Buffer } from 'node:buffer'

const byteLimit = 512 * 1024

export async function tail(file) {
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Expected a regular log file')
    const offset = Math.max(0, stat.size - byteLimit)
    const bytes = Buffer.alloc(Math.min(stat.size, byteLimit))
    let length = 0
    while (length < bytes.length) {
      const n = await handle.read(bytes, length, bytes.length - length, offset + length)
      if (!n.bytesRead) break
      length += n.bytesRead
    }
    const raw = bytes.toString('utf8', 0, length)
    const boundary = offset ? raw.indexOf('\n') + 1 : 0
    const text = offset && !boundary ? '' : raw.slice(boundary)
    return { text, partial: offset > 0 || length !== bytes.length }
  } finally {
    await handle.close()
  }
}

export function summarize(main, renderer) {
  const summary = {
    service: 'unknown',
    starts: 0,
    failures: 0,
    lastStartToReadySeconds: null,
    exitedBeforeListening: /Server process exited before listening/i.test(main) ||
      /Server process exited before listening/i.test(renderer ?? ''),
    cacheError: /Unable to move the cache|Unable to create cache|Gpu Cache Creation failed/i.test(main),
    fatalRendererError: renderer == null ? null : /fatal renderer error/i.test(renderer),
    gpuExits: 0
  }
  // The log timestamps are local wall times with second precision.
  // Compare their fields without applying the reader's time zone.
  let start
  for (const row of main.split(/\r?\n/)) {
    const event = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)[^\]]*\].*?v2 CLI background service (starting|ready|failed)\b/i.exec(row)
    if (!event) continue
    const time = Date.parse(event[1].replace(' ', 'T') + 'Z')
    summary.service = event[2].toLowerCase()
    if (summary.service === 'starting') {
      start = time
      summary.starts++
      summary.lastStartToReadySeconds = null
    } else if (summary.service === 'failed') {
      summary.failures++
      summary.lastStartToReadySeconds = null
      start = undefined
    } else if (start != null) {
      if (time >= start) summary.lastStartToReadySeconds = (time - start) / 1000
      start = undefined
    }
  }
  for (const match of main.matchAll(/child process gone\s*\{([^}]{1,1024})\}/gi)) {
    if (/\btype:\s*['"]GPU['"]/i.test(match[1])) summary.gpuExits++
  }
  return summary
}

async function inspect(dir) {
  const main = await tail(join(dir, 'main.log'))
  let renderer
  try {
    renderer = await tail(join(dir, 'renderer.log'))
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  return {
    partial: main.partial || !!renderer?.partial,
    ...summarize(main.text, renderer?.text)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/renderer-startup.mjs <one desktop log directory>')
    process.exitCode = 2
  } else {
    try {
      console.log(JSON.stringify(await inspect(process.argv[2]), null, 2))
    } catch {
      console.error('Could not read the desktop logs')
      process.exitCode = 1
    }
  }
}
