import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const table = readFileSync(new URL('../components/BoardTable.tsx', import.meta.url), 'utf8')
const sidebar = readFileSync(new URL('../components/Sidebar.tsx', import.meta.url), 'utf8')
const store = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
const groupMove = readFileSync(new URL('../lib/groupMove.ts', import.meta.url), 'utf8')
const moveStore = store.slice(store.indexOf('export async function moveItemToBoard'), store.indexOf('// ─── Patch one item'))

test('Google meetings expose a clear cross-agenda drag affordance', () => {
  assert.match(table, /yoko-board-item-drag-start/)
  assert.match(table, /Sleep deze Google-meeting naar een andere agenda links/)
  assert.match(table, /item\.source === 'google' \? 0\.7 : 0/)
})

test("Agenda's opens automatically and exposes destination rows while dragging", () => {
  assert.match(sidebar, /window\.addEventListener\('yoko-board-item-drag-start', onStart\)/)
  assert.match(sidebar, /setOpen\(true\)/)
  assert.match(sidebar, /boardDropTarget === targetBoardId/)
  assert.doesNotMatch(sidebar, />\s*hierheen\s*</i)
})

test('agenda drag affordance always clears after drop, cancel or interrupted drag', () => {
  assert.match(sidebar, /window\.addEventListener\('dragend', resetBoardDrag, true\)/)
  assert.match(sidebar, /window\.addEventListener\('drop', resetBoardDrag, true\)/)
  assert.match(sidebar, /window\.addEventListener\('blur', resetBoardDrag\)/)
  assert.match(sidebar, /event\.key === 'Escape'/)
  assert.match(sidebar, /document\.addEventListener\('visibilitychange', onVisibilityChange\)/)
})

test('moved Google meetings land in a Meetings group', () => {
  assert.match(store, /movedItem\.source === 'google' \? tgtGroups\.findIndex\(isMeetingsGroup\) : 0/)
  assert.match(store, /name:\s+movedItem\.source === 'google' \? 'Meetings' : 'Lopende projecten'/)
  assert.match(store, /updatedTarget\.find\(group => group\.id === targetGroupId\)/)
})

test('manual Google moves are persisted as placement locks', () => {
  assert.match(store, /googlePlacementLocked: true/)
  assert.match(store, /movePatch\.extra = \{ \.\.\.extra, googlePlacementLocked: true \}/)
  assert.match(table, /prepareItemForGroupMove\(rawItem, targetGroup\.name\)/)
  assert.match(groupMove, /googlePlacementLocked: true/)
})

test('moving to an existing agenda does not rewrite all board metadata', () => {
  assert.match(moveStore, /\.from\('boards'\)[\s\S]{0,100}\.select\('id'\)\.eq\('id', targetBoard\)\.maybeSingle\(\)/)
  assert.match(moveStore, /if \(!remoteTarget\) \{\s*return \{ ok: false/)
  assert.doesNotMatch(moveStore, /upsertBoard\(|createBoard\(/)
})

test('a failed move uses the sidebar toast instead of a blocking browser alert', () => {
  assert.match(sidebar, /if \(!res\.ok\) showToast\(res\.message \?\? 'Verplaatsen mislukt'\)/)
  assert.doesNotMatch(sidebar, /if \(!res\.ok\) alert\(/)
})

test('an item can be nested into a parent in another group', () => {
  assert.doesNotMatch(table, /if \(data\.fromGroupId !== group\.id\) return/)
})
