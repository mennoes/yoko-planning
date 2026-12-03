import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source.slice(source.indexOf('export async function persistItemNesting'),source.indexOf('type BoardChannel =')), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const sourceItem = { id: 's', name: 'Test', status: 'Open' }
const sub = { id: 'sub', name: 'Test', source: 'google', sourceItemId: 's', status: 'Open' }
function scenario({ nesting, intervene = () => {} }) {
  const rows = new Map(), writes = []
  rows.set('p', { id: 'p', board_id: 'b', group_id: 'g', updated_at: '1', deleted_at: null, subitems: nesting ? [] : [structuredClone(sub)] })
  rows.set('s', { ...sourceItem, board_id: 'b', group_id: 'g', updated_at: '1', deleted_at: nesting ? null : 'old' })
  const db = { auth: { getSession: async () => ({ data: {} }) }, from() {
    const filters = []; let patch, insert = false
    const q = { eq(k,v) { filters.push([k,v]); return q }, is(k,v) { return q.eq(k,v) }, select() { return q },
      update(v) { patch = v; return q }, insert(v) { insert = true; patch = v; return q },
      single() { return exec(true) }, maybeSingle() { return exec(true) }, then(ok, bad) { return exec(false).then(ok,bad) } }
    async function exec(single) {
      const id = insert ? patch.id : filters.find(([k]) => k === 'id')[1]
      if (patch) intervene({ id, rows, patch })
      if (insert && rows.has(id)) return { error: { code:'23505' }, data:null }
      const row = rows.get(id)
      const match = row && filters.every(([k,v]) => row[k] === v)
      if (patch && (match || insert)) {
        rows.set(id, { ...row, ...structuredClone(patch), updated_at:'2' })
        writes.push(id)
      }
      return { data: match || insert ? (single ? structuredClone(rows.get(id)) : [structuredClone(rows.get(id))]) : single ? null : [], error:null }
    }
    return q
  } }
  const exports = {}
  runInNewContext(code, { exports, supabase: db, getCurrentUserId:async ()=>'user', lastLocalWriteAt:{}, deletedByColumnSupported:true,
    sameConfirmedValue:(a,b) => JSON.stringify(a) === JSON.stringify(b),
    rowToItem: r => ({ id:r.id, name:r.name, status:r.status }),
    itemToRow:(b,g,_position,item) => ({ ...item,group_id:g,board_id:b }) })
  return { rows, writes, run: () => nesting
    ? exports.persistItemNesting('b','s','p',sub,sourceItem,'g')
    : exports.persistGoogleSubitemPromotion('b','p','g','sub',{ ...sourceItem, source:'google' },sub) }
}

test('nesting a stale/edited source or into a disappeared target never deletes the source', async () => {
  const stale = scenario({ nesting:true }); stale.rows.get('s').status='Done'
  assert.equal(await stale.run(),false); assert.deepEqual(stale.writes,[])
  const gone = scenario({ nesting:true, intervene: ({id,rows}) => { if (id==='p') rows.delete('p') } })
  assert.equal(await gone.run(),false); assert.deepEqual(gone.writes,[]); assert.equal(gone.rows.get('s').deleted_at,null)
  const race = scenario({ nesting:true, intervene: ({id,rows}) => { if (id==='s') Object.assign(rows.get('s'),{ status:'Done',updated_at:'3' }) } })
  assert.equal(await race.run(),false); assert.deepEqual(race.writes,['p']); assert.equal(race.rows.get('s').status,'Done')
})
test('promotion preserves a modified subitem, active canonical row or concurrent sibling', async () => {
  const stale = scenario({}); stale.rows.get('p').subitems[0].status = 'Done'
  assert.equal(await stale.run(),false); assert.deepEqual(stale.writes,[])
  const active = scenario({}); active.rows.get('s').deleted_at = null
  assert.equal(await active.run(),false); assert.deepEqual(active.writes,[])
  const race = scenario({ intervene: ({id,rows}) => { if (id==='p') { rows.get('p').subitems.push({id:'sibling'}); rows.get('p').updated_at='3' } } })
  assert.equal(await race.run(),false); assert.deepEqual(race.writes,['s']); assert.equal(race.rows.get('p').subitems.length,2)
})
test('confirmed nesting and promotion update the destination before removing the source', async () => {
  const nested = scenario({ nesting:true }); assert.equal(await nested.run(),true); assert.deepEqual(nested.writes,['p','s'])
  const promoted = scenario({}); assert.equal(await promoted.run(),true); assert.deepEqual(promoted.writes,['s','p'])
})
