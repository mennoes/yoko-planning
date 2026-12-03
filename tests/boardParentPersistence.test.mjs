import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const store = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')

test('board parent exists before board groups are persisted', () => {
  const snapshotStart = store.indexOf('async function pushBoardSnapshot')
  const snapshot = store.slice(snapshotStart, store.indexOf('// Upsert items', snapshotStart))
  assert.match(snapshot, /ensureBoardParentExists\(boardName\)/)
  assert.ok(
    snapshot.indexOf('ensureBoardParentExists(boardName)') < snapshot.indexOf("from('board_groups').upsert"),
    'parent check must happen before the group upsert',
  )
})

test('existing board settings are not overwritten by the parent safeguard', () => {
  const helperStart = store.indexOf('async function ensureBoardParentExists')
  const helper = store.slice(helperStart, store.indexOf('async function pushBoardSnapshot', helperStart))
  assert.match(helper, /from\('boards'\)/)
  assert.match(helper, /if \(data\?\.length\) return 'ready'/)
  assert.match(helper, /return 'retired'/)
  assert.doesNotMatch(helper, /upsertBoard\(/)
})

test('stale writes for a retired board are kept as a local backup, not sent online', () => {
  assert.match(store, /if \(parentState === 'retired'\) \{\s*discardRetiredBoardCache\(boardName\)\s*return true/)
  const cleanupStart = store.indexOf('function discardRetiredBoardCache')
  const cleanup = store.slice(cleanupStart, store.indexOf('async function pushBoardSnapshot', cleanupStart))
  assert.match(cleanup, /if \(pending && contents\) localStorage\.setItem\(/)
  assert.match(cleanup, /localStorage\.removeItem\(key\(boardName\)\)/)
  assert.match(cleanup, /localStorage\.removeItem\(pulledKey\(boardName\)\)/)
  assert.match(cleanup, /localStorage\.removeItem\(dirtyKey\(boardName\)\)/)
})
