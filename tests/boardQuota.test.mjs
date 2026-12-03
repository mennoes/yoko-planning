import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
function runtime(initial) {
  const entries = new Map(Object.entries(initial)), messages = [], events = [], writes = []
  let blocked
  const storage = {
    getItem: k => entries.get(k) ?? null,
    setItem(k, v) {
      if (k === blocked) throw new DOMException('storage quota exceeded', 'QuotaExceededError')
      entries.set(k,v)
    },
    removeItem: k => entries.delete(k),
  }
  const exports = {}
  const ctx = { exports, localStorage: storage, getCurrentUserId: async () => 'user', emitBoardSaveStatus: s => messages.push(s),
    key: b => b, dirtyKey: b => b + '-dirty', pulledKey: b => b + '-pulled', dirtySessionKey: b => b + '-session',
    window: { dispatchEvent: e => events.push(e.type) }, CustomEvent: class { constructor(type) { this.type = type } },
    lastLocalWriteAt: {}, pushBoardToRemote: async (...args) => { writes.push(args); return true },
    writeLastSync() {}, readBoardItems: async () => [],
    supabase: { rpc: async () => ({ data: 'stable-version' }), from: () => ({ select() { return this }, eq() { return this }, is() { return this }, order() { return { data: [] } } }) } }
  const load = (start, end) => runInNewContext(ts.transpileModule(source.slice(source.indexOf(start), source.indexOf(end)), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, ctx)
  return { entries, events, writes, messages, block: k => { blocked = k }, load, api: exports }
}

for (const failingKey of ['test', 'test-dirty']) {
  test('full storage rejects edit without erasing earlier offline work: '+failingKey, () => {
    const initial = { test: '[{"id":"earlier-edit"}]', 'test-dirty': '123', 'test-pulled': '[]' }
    const t = runtime(initial)
    t.load('const localUserEdits', '// ─── Remote sync')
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
  test('full storage never marks an uninstalled remote result fresh: '+failingKey, async () => {
    const initial = { test: '[{"id":"old"}]', 'test-pulled': '[{"id":"old"}]' }
    const t = runtime(initial)
    t.load('const boardReads =', 'const STANDARD_FIELDS')
    t.block(failingKey)
    assert.equal(await t.api.pullBoardFromRemote('test'), false)
    assert.equal(t.messages.at(-1).cacheReadError, true)
    assert.deepEqual(Object.fromEntries(t.entries), initial)
    t.block(undefined)
    assert.equal(await t.api.pullBoardFromRemote('test'), true)
    assert.equal(t.entries.get('test'), '[]', 'same server signature still reads and installs the new version')
  })
}
