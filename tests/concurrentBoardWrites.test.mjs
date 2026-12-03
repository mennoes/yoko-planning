import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const compile = name => ts.transpileModule(readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const storeCode = compile('boardStore')
const helpers = {}
for (const name of ['boardRowMerge', 'googleMeetingHistory']) {
  const exports = {}
  runInNewContext(compile(name), { exports, require: () => ({}) })
  helpers['./' + name] = exports
}
const original = { id: 'item', group_id: 'g', board_id: 'yoko', name: 'Poster', status: '', start_date: '2026-03-04',
  updated_at: '2026-02-01T10:00:00.000Z', owner_ids: [], extra: {}, deleted_at: null }
const group = patch => [{ id: 'g', name: 'Projecten', items: [{ id: 'item', name: 'Poster', status: '', startDate: '2026-03-04', ownerIds: [], ...patch }] }]
const storage = () => {
  const entries = new Map()
  return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) }
}

// Two independent JS documents, localStorage and sessionStorage, backed by
// one fake PostgREST database with real conditional write semantics.
function server() {
  return { row: structuredClone(original), fetched: 0, rejected: 0, writes: 0, revision: 0, beforeWrite: null, afterRead: null,
    group: { id: 'g', board_id: 'yoko', name: 'Projecten', color: null, collapsed: null, position: 40, deleted_at: null } }
}
function device(db, baseline = true) {
  let onSaved
  const localStorage = storage()
  const sessionStorage = storage()
  const cache = JSON.stringify(group({}))
  localStorage.setItem('yoko-board-yoko', cache)
  if (baseline) localStorage.setItem('yoko-board-yoko-pulled', cache)
  const client = {
    from(table) {
      let action = 'read', value
      const filters = []
      const q = {
        select() { return q }, limit() { return q }, in() { return q }, order() { return q },
        eq(field, expected) { filters.push([field, expected]); return q },
        is(field, expected) { filters.push([field, expected]); return q },
        update(v) { action = 'update'; value = v; return q },
        insert(v) { action = 'insert'; value = v; return q },
        upsert(v) { action = 'upsert'; value = Array.isArray(v) ? v[0] : v; return q },
        async then(resolve, reject) {
          try {
            if (table === 'boards') return resolve({ data: [{ id: 'yoko' }], error: null })
            if (table === 'board_groups') {
              const matches = () => db.group && filters.every(([key, val]) => (db.group[key] ?? null) === val)
              if (action === 'read') return resolve({ data: matches() ? [structuredClone(db.group)] : [], error: null })
              await db.beforeWrite?.()
              if (action === 'update' && !matches()) return resolve({ data: [], error: null })
              db.group = { ...db.group, ...value }
              db.writes++
              return resolve({ data: [structuredClone(db.group)], error: null })
            }
            assert.equal(table, 'board_items')
            if (action === 'read') {
              const rows = db.row ? [structuredClone(db.row)] : []
              db.fetched++
              await db.afterRead?.()
              return resolve({ data: rows, error: null })
            }
            await db.beforeWrite?.()
            if (action === 'update' && (!db.row || filters.some(([field, expected]) => (db.row[field] ?? null) !== expected))) {
              db.rejected++
              return resolve({ data: [], error: null })
            }
            if (action === 'insert' && db.row) return resolve({ data: null, error: { code: '23505', message: 'duplicate' } })
            db.row = { ...db.row, ...structuredClone(value), updated_at: new Date(Date.UTC(2026, 2, 1, 0, 0, ++db.revision)).toISOString() }
            db.writes++
            return resolve({ data: [structuredClone(db.row)], error: null })
          } catch (e) { reject(e) }
        },
      }
      return q
    },
  }
  const exports = {}
  runInNewContext(storeCode, {
    exports, localStorage, sessionStorage, setTimeout: () => 0, window: { dispatchEvent() {}, localStorage }, CustomEvent: class {},
    require: name => helpers[name] ?? {
      './supabase': { supabase: client }, './sync': { getCurrentUserId: async () => 'menno' },
      './boardSaveStatus': { emitBoardSaveStatus: s => { if (s.state !== 'saving') onSaved?.(s) } },
    }[name] ?? {},
  })
  return (patch, groupPatch) => new Promise(resolve => {
    onSaved = resolve
    exports.saveGroups('yoko', group(patch).map(g => ({ ...g, ...groupPatch })))
  })
}

test('desktop Done and mobile timeline, read at the same revision, both survive', async () => {
  const db = server()
  let release
  const firstReads = new Promise(resolve => { release = resolve })
  db.afterRead = () => { if (db.fetched === 2) release(); return firstReads }
  const [desktop, mobile] = await Promise.all([device(db)({ status: 'Done' }), device(db)({ startDate: '2026-03-11' })])
  assert.equal(desktop.state, 'saved')
  assert.equal(mobile.state, 'saved')
  assert.equal(db.rejected, 1, 'stale server revision was rejected, not written')
  assert.equal(db.fetched, 3, 'loser re-read the winning write')
  assert.equal(db.row.status, 'Done')
  assert.equal(db.row.start_date, '2026-03-11')
})

for (const change of ['hard-delete', 'soft-delete', 'move']) {
  test('a ' + change + ' after the online check cannot be reversed by a stale tab', async () => {
    const db = server()
    db.beforeWrite = () => {
      db.beforeWrite = null
      if (change === 'hard-delete') db.row = null
      else if (change === 'soft-delete') db.row.deleted_at = '2026-03-02T09:00:00Z'
      else db.row.board_id = 'vlaanderen'
    }
    assert.equal((await device(db)({ status: 'Done' })).state, 'saved')
    assert.equal(db.rejected, 1)
    assert.equal(db.writes, 0, 'no late write, including insert or upsert')
    if (change === 'hard-delete') assert.equal(db.row, null)
    else if (change === 'soft-delete') assert.ok(db.row.deleted_at)
    else assert.equal(db.row.board_id, 'vlaanderen')
  })
}

test('a change from an unverified old cache cannot reinsert an absent item or group', async () => {
  const db = server()
  db.row = null
  db.group = null
  const status = await device(db, false)({ status: 'Done' }, { name: 'Oud' })
  assert.equal(status.state, 'error')
  assert.equal(db.writes, 0)
})

test('a group rename arriving after a group deletion cannot resurrect it', async () => {
  const db = server()
  db.beforeWrite = () => { db.group = null }
  await device(db)({}, { name: 'Nieuw' })
  assert.equal(db.group, null)
  assert.equal(db.writes, 0)
})

test('a local group color change preserves a concurrent rename, including a NULL old color', async () => {
  const db = server()
  db.beforeWrite = () => { db.group.name = 'Collega' }
  await device(db)({}, { color: '#ffffff' })
  assert.equal(db.group.color, '#ffffff')
  assert.equal(db.group.name, 'Collega')
})
