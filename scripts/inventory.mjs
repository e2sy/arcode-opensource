#!/usr/bin/env node
// Prints a one-page inventory of the shipped source tree: file counts, sizes,
// top-level areas, and the largest files. Useful for release notes and audits.
//
// Usage:
//   node scripts/inventory.mjs [--root <dir>] [--top <n>] [--json]

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let top = 12
let json = false
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--root' && args[i + 1]) root = path.resolve(args[++i])
  else if (args[i] === '--top' && args[i + 1]) top = Math.max(1, Number(args[++i]) || 12)
  else if (args[i] === '--json') json = true
  else if (args[i] === '--help' || args[i] === '-h') {
    console.log('usage: node scripts/inventory.mjs [--root <dir>] [--top <n>] [--json]')
    process.exit(0)
  } else { console.error('unknown argument: ' + args[i]); process.exit(2) }
}

const SKIP = new Set(['.git', 'node_modules'])

function walk(dir, base = dir, out = []) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP.has(e.name)) continue
      walk(path.join(dir, e.name), base, out)
    } else if (e.isFile()) {
      const abs = path.join(dir, e.name)
      const stat = fs.statSync(abs)
      out.push({ path: path.relative(base, abs).split(path.sep).join('/'), bytes: stat.size })
    }
  }
  return out
}

const files = walk(root)
const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0)
const byExt = new Map()
for (const f of files) {
  const ext = path.extname(f.path).toLowerCase() || '(none)'
  const entry = byExt.get(ext) ?? { ext, count: 0, bytes: 0 }
  entry.count++
  entry.bytes += f.bytes
  byExt.set(ext, entry)
}
const areas = new Map()
for (const f of files) {
  const area = f.path.split('/').slice(0, 2).join('/')
  const entry = areas.get(area) ?? { area, count: 0, bytes: 0 }
  entry.count++
  entry.bytes += f.bytes
  areas.set(area, entry)
}
const largest = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, top)

const report = {
  root,
  files: files.length,
  bytes: totalBytes,
  megabytes: Number((totalBytes / 1024 / 1024).toFixed(1)),
  byExtension: [...byExt.values()].sort((a, b) => b.bytes - a.bytes),
  byArea: [...areas.values()].sort((a, b) => b.bytes - a.bytes).slice(0, top),
  largest,
}

if (json) {
  console.log(JSON.stringify(report, null, 2))
} else {
  const mb = (n) => (n / 1024 / 1024).toFixed(1)
  console.log('Arcode source inventory')
  console.log(`root: ${root}`)
  console.log(`files: ${report.files}  total: ${report.megabytes} MB`)
  console.log('')
  console.log('By area:')
  for (const a of report.byArea) console.log(`  ${String(a.count).padStart(6)} files  ${mb(a.bytes).padStart(8)} MB  ${a.area}`)
  console.log('')
  console.log('By extension:')
  for (const e of report.byExtension.slice(0, 10)) console.log(`  ${String(e.count).padStart(6)} files  ${mb(e.bytes).padStart(8)} MB  ${e.ext}`)
  console.log('')
  console.log(`Largest ${largest.length} files:`)
  for (const f of largest) console.log(`  ${mb(f.bytes).padStart(8)} MB  ${f.path}`)
}
