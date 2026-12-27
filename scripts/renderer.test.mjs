// Run from a source checkout with node --test scripts/renderer.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { summarize, tail } from './renderer-startup.mjs'
import { i as visibleTree, o as diffStatus, t as indexPaths } from '../src/desktop/out/renderer/assets/tree-model-DCFbEdTu.js'

const assets = new URL('../src/desktop/out/renderer/assets/', import.meta.url)
const read = name => readFileSync(new URL(name, assets), 'utf8').replaceAll('\r\n', '\n')
const main = read('main-CfpkwrXc.js')
const route = read('route-CAvLsT-L.js')
const file = read('file-DF6O6Tag.js')

// Load only the local helper under test, without initializing the desktop app.
// A renamed or ambiguous bundle anchor should fail the test on an upgrade.
function between(source, start, end) {
  const i = source.indexOf(start)
  assert.ok(i >= 0, start)
  assert.equal(source.lastIndexOf(start), i, start)
  const j = source.indexOf(end, i + start.length)
  assert.ok(j > i && j - i < 12000, end)
  return source.slice(i, j)
}

test('session descendants preserve breadth-first order and terminate on cycles', () => {
  const code = between(main, 'function W$(e,t){', 'function Isn(')
  const descendants = Function(code + ';return W$')()
  const rows = [['a', 'root'], ['b', 'root'], ['c', 'a'], ['root', 'c']]
    .map(([id, parentID]) => ({ id, parentID }))
  assert.deepEqual(descendants(rows, 'root'), ['root', 'a', 'b', 'c'])
  assert.deepEqual(descendants(rows, 'b'), ['b'])
  assert.deepEqual(descendants(rows, ''), [])
})

test('pagination stops if the server repeats a cursor', async () => {
  const code = between(main, 'async function le(e){let page=', 'function A(e)')
  const pages = [
    { data: [1, 2], cursor: { next: 'abc' } },
    { data: [3, 4], cursor: { next: 'abc' } }
  ]
  const list = Function('t', 'dq', code + ';return le')(
    () => ({ session: { list: async () => pages.shift() } }), 2
  )
  await assert.rejects(list({}), /Repeated session page cursor/)
  assert.equal(pages.length, 0)
  pages.push({ data: [1], cursor: { next: 'ignored' } })
  assert.deepEqual(await list({}), [1])
})

test('the Markdown cache evicts the oldest entry and skips oversized input', () => {
  const cache = new Map()
  const code = between(main, 'function Dqn(e,t){', 'var Oqn=')
  const put = Function('C7', 'dqn', 'let arMdUnits=0;' + code + ';return Dqn')(cache, 2)
  for (const key of ['a', 'b', 'a', 'c']) put(key, { raw: key })
  assert.deepEqual([...cache.keys()], ['a', 'c'])
  put('big', { raw: 'x'.repeat(8388609) })
  assert.deepEqual([...cache.keys()], ['a', 'c'])
})

test('one elapsed timer is shared and paused while hidden', () => {
  const code = between(route, 'function arElapsed(', 'function cR(e)')
  const listeners = new Set()
  const timers = new Set()
  const doc = {
    hidden: false,
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn)
  }
  const subscribe = Function('document', 'setInterval', 'clearInterval', code + ';return arElapsed')(
    doc, fn => { timers.add(fn); return fn }, fn => timers.delete(fn)
  )
  const dispose = Array.from({ length: 100 }, () => subscribe(() => {}))
  assert.equal(timers.size, 1)
  assert.equal(listeners.size, 1)
  doc.hidden = true
  listeners.forEach(fn => fn())
  assert.equal(timers.size, 0)
  doc.hidden = false
  listeners.forEach(fn => fn())
  assert.equal(timers.size, 1)
  dispose.forEach(fn => fn())
  assert.equal(timers.size + listeners.size, 0)
})

test('directory aliases are deduplicated without losing the first spelling', () => {
  const result = indexPaths(['a\\b\\', 'a/b/', '/a/b/x', 'a/b/x', 'a/b', 'a/b/y', ''])
  assert.deepEqual(result.paths, ['a/b/', 'a/b/x', 'a/b', 'a/b/y'])
  assert.deepEqual([...result.directories], ['a', 'a/b'])
  assert.equal(result.originalByPath.get('a/b/x'), '/a/b/x')
  assert.equal(result.total, 5)
  const entries = { '': [{ path: 'dir', type: 'directory' }], dir: [{ path: 'dir/x' }, { path: 'dir', type: 'directory' }] }
  assert.deepEqual(visibleTree(key => entries[key], () => true).paths, ['dir/', 'dir/x'])
})

test('Git annotations override ignored entries and keep merged map order', () => {
  const merged = state => new Map([...Array.from(state.ignored, k => [k, 'ignored']), ...state.kinds])
  const states = []
  for (let i = 0; i < 16; i++) {
    const keys = ['z', 'a', 'b', 'x']
    const ignored = new Set(keys.filter((_, j) => i & (1 << j)))
    const kinds = new Map(keys.toReversed().filter((_, j) => i & (1 << j)).map(k => [k, i % 2 ? 'modified' : 'added']))
    states.push({ ignored, kinds })
  }
  for (const prev of states) for (const next of states) {
    const a = merged(prev)
    const b = merged(next)
    const remove = [...a.keys()].filter(k => !b.has(k))
    const set = [...b].filter(([k, v]) => a.get(k) !== v).map(([path, status]) => ({ path, status }))
    assert.deepEqual(diffStatus(prev, next), { remove, set })
  }
})

test('deep paths can be expanded without recursive calls', () => {
  const code = between(main, 'function fIn(e,t,folders=false)', 'function pIn(')
  const flatten = Function(code + ';return fIn')()
  const children = new Map()
  for (let i = 0; i < 20000; i++) children.set(i, [{ file: i + 1 }])
  children.set(20000, [{ file: 1 }, { file: 'end' }])
  const rows = flatten([{ file: 0 }], children)
  assert.equal(rows.length, 20002)
  assert.equal(rows.at(-1).file, 'end')
})

test('bulk terminal removal preserves references for unaffected rows', () => {
  const code = between(main, 'function q6(e,t){', 'function J6(')
  const omit = Function(code + ';return q6')()
  const sessions = Object.fromEntries(Array.from({ length: 128 }, (_, i) => ['s' + i, { i }]))
  for (const count of [0, 1, 31, 32, 33, 128]) {
    const ids = Object.keys(sessions).slice(0, count)
    const next = omit(sessions, ids)
    assert.deepEqual(Object.keys(next), Object.keys(sessions).slice(count))
    for (const key of Object.keys(next)) assert.equal(next[key], sessions[key])
  }
})

class Text {
  constructor(value) {
    this.nodeValue = value
    this.length = value.length
    this.parentElement = { closest: () => null }
  }
}

class Line {
  constructor(value) {
    this.textContent = value
    this.firstChild = this.lastChild = new Text(value)
  }
  closest() { return { getAttribute: () => 'part' } }
}

function fixture(value) {
  const line = new Line(value)
  const root = { querySelectorAll: () => [line] }
  const ranges = []
  const document = {
    createTreeWalker() {
      const nodes = [line.firstChild]
      return { nextNode: () => nodes.pop() }
    },
    createRange() {
      const range = {
        setStart(node, offset) { assert.ok(offset <= node.length); this.start = offset },
        setEnd(node, offset) { assert.ok(offset <= node.length); this.end = offset }
      }
      ranges.push(range)
      return range
    }
  }
  return { root, document, ranges }
}

test('file search maps expanded lowercase text back to UTF-16 offsets', () => {
  const code = between(file, 'P=(e,t)=>{\nlet n=t.toLowerCase()', ',ee=e=>{let t=e.startContainer')
  const { root, document } = fixture('İ🙂Ab')
  const search = Function('document', 'HTMLElement', 'Text', 'const ' + code + ';return P')(document, Line, Text)
  assert.deepEqual(search(root, 'ab').map(r => [r.start, r.end]), [[3, 5]])
})

test('timeline seek allocates only the requested range and supports Unicode', () => {
  const code = between(route, 'function SO(e,t,n,r,only=false)', 'function CO(')
  const { root, document, ranges } = fixture('İ🙂' + 'AB '.repeat(1000))
  const search = Function('document', 'NodeFilter', '_O', 'vO', code + ';return SO')(document, {}, '', '')
  const target = search(root, 'ab', 'part', 999, true)
  assert.deepEqual(target.active.map(r => [r.start, r.end]), [[3000, 3002]])
  assert.equal(ranges.length, 1)
  assert.equal(search(root, '', 'part', 0).hits.length, 0)
  const all = search(root, 'ab', 'part', 999)
  assert.equal(all.hits.length, 999)
  assert.deepEqual(all.active.map(r => r.start), [3000])
})

test('renderer failures remain visible even when the service reports ready', () => {
  const lines = [
    '[2001-01-01 23:59:57.321] v2 CLI background service starting',
    '[2001-01-01 23:59:58.300] v2 CLI background service failed',
    '[2001-01-01 23:59:59.431] v2 CLI background service starting',
    '[2001-01-02 00:00:07.050] v2 CLI background service ready',
    "child process gone {\n type: 'GPU', reason: 'killed'\n}",
    "child process gone { type: 'Utility' }",
    'Unable to create cache'
  ].join('\r\n')
  assert.deepEqual(summarize(lines, 'fatal renderer error\nServer process exited before listening'), {
    service: 'ready',
    starts: 2,
    failures: 1,
    lastStartToReadySeconds: 8,
    exitedBeforeListening: true,
    cacheError: true,
    fatalRendererError: true,
    gpuExits: 1
  })
  assert.equal(summarize(lines).fatalRendererError, null)
  assert.equal(summarize('', '').lastStartToReadySeconds, null)
})

test('the log reader bounds long lines and drops a truncated leading record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'renderer-log-test-'))
  const filename = join(dir, 'fixture.log')
  try {
    await writeFile(filename, 'a'.repeat(600000))
    assert.deepEqual(await tail(filename), { text: '', partial: true })
    await writeFile(filename, 'á'.repeat(300000) + '\r\né🙂')
    assert.deepEqual(await tail(filename), { text: 'é🙂', partial: true })
  } finally {
    await unlink(filename).catch(err => { if (err.code !== 'ENOENT') throw err })
    await rmdir(dir)
  }
})
