import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const exports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../lib/boardUndo.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports })
const { revertBoardChange } = exports
const plain = value => JSON.parse(JSON.stringify(value))

const item = (id, extra = {}) => ({ id, name: id, ownerIds: [], status: '', startDate: null, endDate: null, estHours: 0, ...extra })
const board = (...groups) => groups.map(([id, ...items]) => ({ id, name: id, color: '#000', collapsed: false, items }))

test('ongedaan maken draait alleen het eigen veld terug en laat de wijziging van een collega staan', () => {
  const before = board(['g', item('a', { startDate: '2026-12-01' }), item('b')])
  const after = board(['g', item('a', { startDate: '2026-12-08' }), item('b')])
  // Intussen zette een collega b op Done en gaf a een notitie.
  const current = board(['g', item('a', { startDate: '2026-12-08', notes: 'van collega' }), item('b', { status: 'Done' })])

  const [group] = plain(revertBoardChange(current, before, after))

  assert.equal(group.items[0].startDate, '2026-12-01')
  assert.equal(group.items[0].notes, 'van collega')
  assert.equal(group.items[1].status, 'Done')
})

test('een verwijderd item komt terug op zijn plek, een toegevoegd item verdwijnt, nieuwe items van collega\'s blijven', () => {
  const before = board(['g', item('a'), item('b'), item('c')])
  const afterDelete = board(['g', item('a'), item('c')])
  const current = board(['g', item('a'), item('c'), item('nieuw-van-collega')])
  assert.equal(plain(revertBoardChange(current, before, afterDelete))[0].items.map(i => i.id).join(), 'a,b,c,nieuw-van-collega')

  const afterAdd = board(['g', item('a'), item('b'), item('c'), item('kopie')])
  const currentAdd = board(['g', item('a'), item('b'), item('c'), item('kopie'), item('nieuw-van-collega')])
  assert.equal(plain(revertBoardChange(currentAdd, before, afterAdd))[0].items.map(i => i.id).join(), 'a,b,c,nieuw-van-collega')
})

test('een naar Done verplaatst item gaat terug naar zijn groep; subitems worden per stuk hersteld', () => {
  const sub = (id, status = '') => ({ id, name: id, status, ownerIds: [], startDate: null, endDate: null })
  const before = board(['werk', item('a', { subitems: [sub('s1'), sub('s2')] })], ['done'])
  const after = board(['werk'], ['done', item('a', { status: 'Done', subitems: [sub('s1', 'Done'), sub('s2')] })])
  const current = board(['werk'], ['done', item('a', { status: 'Done', subitems: [sub('s1', 'Done'), sub('s2', 'Stuck'), sub('s3')] })])

  const result = plain(revertBoardChange(current, before, after))

  assert.equal(result[0].items[0].id, 'a')
  assert.equal(result[1].items.length, 0)
  assert.equal(result[0].items[0].status, '')
  assert.equal(result[0].items[0].subitems.map(s => `${s.id}:${s.status}`).join(), 's1:,s2:Stuck,s3:')
})

test('geen enkele undo schrijft nog een hele oude agenda terug', () => {
  const table = readFileSync(new URL('../components/BoardTable.tsx', import.meta.url), 'utf8')
  const planning = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(table, /pushUndo\(\(\) ?=> ?on(Change|UpdateGroup)\(snapshot\)/)
  assert.doesNotMatch(planning, /pushUndo\([^\n]*\n?\s*saveGroups\(boardName, (before|groupsBefore)\)/)
  assert.doesNotMatch(planning, /saveGroups\(board, ?before\)/)
})

test('conflicten gebruiken de databaseklok, niet die van de computers', () => {
  const store = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
  const migration = readFileSync(new URL('../supabase/0046_board_items_server_updated_at.sql', import.meta.url), 'utf8')
  assert.match(store, /remoteUpdatedAt > pendingSince \+ serverClockOffset\(\)/)
  assert.match(migration, /new\.updated_at := now\(\)/)
  assert.match(migration, /before insert or update on public\.board_items/)
})

test('opslagraces: saves in serie, late read wist niets, offline edits blijven staan', () => {
  const output = execFileSync(process.execPath, ['scripts/test-board-save-races.cjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
  })
  assert.match(output, /PASS/)
})
