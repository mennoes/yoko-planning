import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function load(name, deps = {}) {
  const src = readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8')
  const exports = {}
  const code = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, key => deps[key] ?? {})
  return exports
}
const { planningDay, startEditedTimelines, applyAutoStatus } = load('autoStatus', {
  './itemDatums': load('itemDatums'),
  './boardStore': {
    loadGroups: () => [{items:[{ id:'p', subitems:[{ id:'s', startDate:planningDay() }] }]}],
    saveGroups: (_, groups) => {
      assert.equal(groups[0].items[0].status, 'Working on...')
      assert.equal(groups[0].items[0].subitems[0].status, 'Working on...')
    },
    pushBoardToRemote: async () => true,
  },
  './workloadCategory': { loadCategoryOverrides: () => ({}), isVrijTitle: () => false },
  './doneAutoMove': { autoMoveDoneItems: g => g },
})
const today = '2026-12-11'
const edit = (item, old) => startEditedTimelines([{items: old ? [old] : []}], [{items:[item]}], today)[0].items[0]
test('Nederlandse dag begint om lokale middernacht', () => {
  assert.equal(planningDay(new Date('2026-12-10T23:00Z')), today)
  assert.equal(planningDay(new Date('2026-06-10T22:00Z')), '2026-06-11')
})
test('actieve periode start direct, ook bij slepen en bij afgeleide hoofdperiode', () => {
  const parent = { id:'p', status:'Not started', subitems:[{id:'a', startDate:'2026-12-14'}, {id:'b', startDate:'2026-12-14'}] }
  const result = edit({...parent, subitems:[{id:'a', startDate:today}, parent.subitems[1]]}, parent)
  assert.equal(result.status, 'Working on...')
  assert.equal(result.subitems[0].status, 'Working on...')
  assert.equal(result.subitems[1].status, undefined)
  assert.equal(edit({id:'i',startDate:'2026-12-09',endDate:today}).status, 'Working on...')
})
test('handmatige keuzes, losse edits en niet-actieve periodes blijven staan', () => {
  for (const status of ['Done','Stuck','Doorlopend']) {
    assert.equal(edit({status,startDate:today}).status, status)
  }
  for (const startDate of [null,'2026-12-09','2026-12-14']) assert.equal(edit({startDate}).status, undefined)
  assert.equal(edit({id:'i',startDate:today,status:''},{id:'i',startDate:today,status:'Done'}).status, '')
  assert.equal(edit({subitems:[{status:'Done',startDate:today}]}).status, undefined)
})
test('periodieke controle start hoofditem en subitem', async () => {
  assert.equal((await applyAutoStatus(['test'])).changed, 2)
})
