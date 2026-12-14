import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
const exports={}
runInNewContext(ts.transpileModule(readFileSync(new URL('../lib/changeDeadline.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports})
const change=exports.changeDeadline
const groups=[{id:'g',items:[{id:'p',startDate:'2026-11-09',endDate:'2026-11-20',deadline:'2026-11-20',estHours:80,ownerIds:['m'],subitems:[{id:'a',startDate:'2026-11-09',endDate:'2026-11-11',deadline:'2026-11-12',estHours:24},{id:'b',deadline:'2026-11-15'}]}]}]
const plain=x=>JSON.parse(JSON.stringify(x))
test('weekend deadlines never reschedule the parent or any subitem',()=>{
 for(const date of ['2026-12-05','2026-12-06']) for(const sub of [undefined,'a'])
   assert.equal(change(groups,'p',sub,date),groups)
})
test('parent deadline changes without changing any planning or steps',()=>{
 const result=plain(change(groups,'p',undefined,'2026-11-25'))
 const expected=plain(groups);expected[0].items[0].deadline='2026-11-25'
 assert.deepEqual(result,expected)
})
test('subitem deadline changes only the selected step',()=>{
 const result=plain(change(groups,'p','a','2026-11-16'))
 const expected=plain(groups);expected[0].items[0].subitems[0].deadline='2026-11-16'
 assert.deepEqual(result,expected)
 assert.equal(groups[0].items[0].subitems[0].deadline,'2026-11-12')
})
test('missing targets cannot change another deadline',()=>{
 assert.deepEqual(plain(change(groups,'missing',undefined,'2026-11-25')),groups)
 assert.deepEqual(plain(change(groups,'p','missing','2026-11-25')),groups)
})
test('Google deadlines get an override so synchronization preserves them',()=>{
 const input=plain(groups);input[0].items[0].source='google'
 assert.equal(change(input,'p','a','2026-11-16')[0].items[0].subitems[0].deadlineOverride,true)
 assert.equal(change(input,'p',undefined,'2026-11-16')[0].items[0].deadlineOverride,true)
})

test('planning detail saves, replaces and clears a subitem deadline after reordering and reopening', () => {
  const page = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')
  assert.match(page, /<DatumVeld deadlineOnly value=\{\(rawItem\?\.deadline[\s\S]{1,160}onChange=\{iso => onDeadlineChange\(project, iso\)\}/)
  assert.match(page, /<DetailPanel [^>]*onDeadlineChange=\{handleDeadlineChange\}/)
  const source = page.slice(page.indexOf('function currentSubIndex('), page.indexOf('function resumeBoardRefresh('))
    + page.slice(page.indexOf('function handleDeadlineChange('), page.indexOf('function handleDetailUpdate('))
  let saved = plain(groups)
  saved[0].items[0].subitems.reverse()
  saved[0].items[0].subitems[1].deadline = null
  let writes = 0
  const context = {
    allGroups: { studio: groups }, latestGroups: () => plain(saved), changeDeadline: change,
    saveGroups: (board, next) => { assert.equal(board, 'studio'); saved = plain(next); writes++ },
    setAllGroups() {}, logItemActivity() {}, pushUndo() {}, boardUndo() {},
  }
  runInNewContext(ts.transpileModule(source, {compilerOptions: {target:ts.ScriptTarget.ES2022}}).outputText, context)
  const project = { board: 'studio', id: 'studio__p__si0', completionParentItemId: 'p', completionSubitemId: 'a' }
  for (const date of ['2027-01-13', '2027-01-14', null]) {
    const expected = plain(saved)
    expected[0].items[0].subitems[1].deadline = date
    context.handleDeadlineChange(project, date)
    assert.deepEqual(saved, expected)
    context.allGroups.studio = plain(saved)
  }
  context.handleDeadlineChange({...project, completionSubitemId:'deleted'}, '2027-01-13')
  context.handleDeadlineChange(project, '2027-01-16')
  assert.equal(writes, 3)
})
