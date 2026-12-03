import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
function runtime(initial) {
  const entries = new Map(Object.entries(initial)), messages = [], events = [], writes = []
  let blocked, user = 'user'
  const storage = {
    getItem: k => entries.get(k) ?? null,
    setItem(k, v) {
      if (k === blocked) throw new DOMException('storage quota exceeded', 'QuotaExceededError')
      entries.set(k,v)
    },
    removeItem: k => entries.delete(k),
  }
  const exports = {}
  const ctx = { exports, localStorage: storage, getCurrentUserId: async () => user, knownSyncUserId: () => user, emitBoardSaveStatus: s => messages.push(s),
    key: b => b, dirtyKey: b => b + '-dirty', pulledKey: b => b + '-pulled', dirtySessionKey: b => b + '-session',
    window: { dispatchEvent: e => events.push(e.type) }, CustomEvent: class { constructor(type) { this.type = type } },
    lastLocalWriteAt: {}, pushBoardToRemote: async (...args) => { writes.push(args); return true },
    writeLastSync() {}, readBoardItems: async () => [], isEmptyNieuwItem: () => false, dedupeSubitems: s => s,
    supabase: { rpc: async () => ({ data: 'stable-version' }), from: () => ({ select() { return this }, eq() { return this }, is() { return this }, order() { return { data: [] } } }) } }
  const load = (start, end) => runInNewContext(ts.transpileModule(source.slice(source.indexOf(start), source.indexOf(end)), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, ctx)
  load('const boardReads =', 'const STANDARD_FIELDS')
  load('export function loadGroups', '// Only edits')
  load('const localUserEdits', '// ─── Remote sync')
  return { entries, events, writes, messages, block: k => { blocked = k }, switchUser: id => { user = id }, api: exports }
}

for (const failingKey of ['test', 'test-dirty']) {
  test('full storage rejects edit without erasing earlier offline work: '+failingKey, () => {
    const initial = { test: '[{"id":"earlier-edit"}]', 'test-dirty': '123', 'test-pulled': '[]' }
    const t = runtime(initial)
    t.block(failingKey)
    t.api.saveGroups('test', [{ id: 'later-edit' }])
    assert.deepEqual(Object.fromEntries(t.entries), initial)
    assert.equal(t.messages.at(-1).state, 'error')
    assert.equal(t.messages.at(-1).retryable, false)
    assert.deepEqual(t.events, ['yoko-board-update'])
    assert.deepEqual(t.writes, [])
  })
}

for (const failingKey of ['test', 'test-pulled']) {
  test('full storage displays the verified online result without blessing the stale disk or overwriting it: '+failingKey, async () => {
    const initial = { test: '[{"id":"old","items":[]}]', 'test-pulled': '[{"id":"old","items":[]}]' }
    const t = runtime(initial)
    t.block(failingKey)
    assert.equal(await t.api.pullBoardFromRemote('test'), true)
    assert.equal(JSON.stringify(t.api.loadGroups('test', [])), '[]')
    assert.deepEqual(t.events, ['yoko-board-update'])
    assert.deepEqual(t.messages, [])
    t.api.saveGroups('test', [{id: 'background'}], { background: true })
    t.api.saveGroups('test', [{id: 'manual'}])
    assert.equal(t.messages.at(-1).state, 'error')
    assert.deepEqual(t.writes, [])
    assert.deepEqual(Object.fromEntries(t.entries), initial)
    t.block(undefined)
    assert.equal(await t.api.pullBoardFromRemote('test'), true)
    assert.equal(t.entries.get('test'), '[]', 'same server signature still reads and installs the new version')
  })
}

test('a legacy pending draft that cannot be backed up remains intact and is never replayed', async () => {
  const initial = { test: '[{"id":"local-draft","items":[]}]', 'test-dirty': '123' }
  const t = runtime(initial)
  t.block('test-unverified-123')
  assert.equal(await t.api.pullBoardFromRemote('test'), true)
  assert.equal(JSON.stringify(t.api.loadGroups('test', [])), '[]')
  t.api.saveGroups('test', [{ id: 'local-draft' }])
  assert.deepEqual(t.writes, [])
  assert.deepEqual(Object.fromEntries(t.entries), initial)
})

test('a sibling-tab edit or account switch takes precedence over a tab-only snapshot', async () => {
  for (const change of ['sibling','account']) {
    const raw = '[{"id":"disk","items":[]}]'
    const t = runtime({ test: raw, 'test-pulled': raw })
    t.block('test')
    await t.api.pullBoardFromRemote('test')
    assert.equal(t.api.loadGroups('test', []).length, 0)
    if (change === 'sibling') t.entries.set('test-dirty', '123')
    else t.switchUser('different')
    assert.equal(t.api.loadGroups('test', [])[0].id, 'disk')
  }
})
