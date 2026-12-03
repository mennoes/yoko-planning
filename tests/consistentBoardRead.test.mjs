import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source.slice(source.indexOf('const boardReads ='), source.indexOf('const STANDARD_FIELDS')), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function harness({ signature, groups, items, userId = () => 'menno' }) {
  const cache = new Map(), writes = [], api = {}
  const db = {
    rpc: async () => ({ data: await signature() }),
    from: () => ({ select() { return this }, eq() { return this }, is() { return this }, async order() { return { data: await groups() } } }),
  }
  runInNewContext(code, {
    exports: api, supabase: db, getCurrentUserId: userId,
    localStorage: { getItem: key => cache.get(key) ?? null, setItem: (key, value) => { cache.set(key, value); writes.push([key, value]) } },
    key: b => b, dirtyKey: b => b + '-dirty', pulledKey: b => b + '-pulled', writeLastSync() {},
    window: { dispatchEvent() {} }, CustomEvent: class {}, readBoardItems: items,
    isGoogleDbRow: () => false, rowToItem: r => r, isEmptyNieuwItem: () => false,
  })
  return { pull: api.pullBoardFromRemote, cache, writes }
}

test('a concurrent group move never publishes a mixture of old groups and newer items', async () => {
  let version = 'before', group = 'old'
  const { pull, cache, writes } = harness({
    signature: () => version,
    groups: () => [{ id: group }],
    items: () => {
      version = 'after'
      group = 'new'
      return [{ id: 'item', group_id: group, status: 'Done' }]
    },
  })
  assert.equal(await pull('agenda'), true)
  assert.equal(JSON.parse(cache.get('agenda'))[0].items[0].status, 'Done')
  assert.ok(writes.every(([, raw]) => JSON.parse(raw)[0].id === 'new'))
})

test('an agenda changing throughout both attempts keeps the last confirmed cache', async () => {
  let version = 0, reads = 0
  const { pull, cache, writes } = harness({
    signature: () => String(version),
    groups: () => [],
    items: () => { version++; reads++; return [] },
  })
  cache.set('agenda', 'previous')
  assert.equal(await pull('agenda'), false)
  assert.equal(reads, 2)
  assert.equal(writes.length, 0)
  assert.equal(cache.get('agenda'), 'previous')
})

test('a realtime event during an earlier read checks the server again even without the optional signature RPC', async () => {
  let reads = 0, started, release
  const waiting = new Promise(resolve => { started = resolve })
  const hold = new Promise(resolve => { release = resolve })
  const { pull, cache } = harness({
    signature: () => null,
    groups: () => [{ id: 'group' }],
    items: async () => {
      const current = ++reads
      if (current === 1) { started(); await hold }
      return [{ id: 'item', group_id: 'group', status: current === 1 ? 'Open' : 'Done' }]
    },
  })
  const first = pull('agenda')
  await waiting
  const second = pull('agenda', { afterInFlight: true })
  release()
  await Promise.all([first, second])
  assert.equal(JSON.parse(cache.get('agenda'))[0].items[0].status, 'Done')
  assert.equal(reads, 2)
})

test('an old session finishing after an account switch never publishes its agenda', async () => {
  let account = 'first'
  const { pull, writes } = harness({
    signature: () => 'version', userId: () => account, groups: () => [],
    items: () => { account = 'next'; return [] },
  })
  assert.equal(await pull('agenda'), false)
  assert.equal(writes.length, 0)
})
