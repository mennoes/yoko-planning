import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

test('idea comments reach a second client independently, with no phantom on failed insert', async () => {
  const rows = []
  const db = { from(table) {
    assert.equal(table, 'comments')
    return {
      insert(row) {
        if (row.thread[0].body === 'offline') return { error: new Error('offline') }
        rows.push({ ...row, version: '1', created_at: row.thread[0].createdAt })
        return { error: null }
      },
      delete(){return {eq(field,account){
        assert.equal(field,'author_id')
        return {eq(key,id){
          const index=rows.findIndex(r=>r.author_id===account && r[key]===id)
          if(index>=0)rows.splice(index,1)
          return {error:null}
        }}
      }}},
      select() { return { order() { return this }, range() { return { data: rows } },
        in(field,ids) { return { data:rows.filter(row=>ids.includes(row[field])) } } } },
    }
  } }
  const source = readFileSync(new URL('../lib/commentsStore.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  function client(userId) {
    const exports = {}, store = new Map()
    runInNewContext(code, { exports, crypto, require: name => name === './sync' ? { getCurrentUserId: async () => userId } : { supabase: db },
      window: { dispatchEvent() {} }, CustomEvent: class {}, localStorage: { getItem: k => store.get(k), setItem: (k,v) => store.set(k,v) } })
    return exports
  }
  const a = client('u1'), b = client('u2')
  const author = { memberId: 'menno', name: 'Menno' }
  await Promise.all([a.addIdeaComment('one', author, 'Hallo'), b.addIdeaComment('one', { memberId: 'odette', name: 'Odette' }, 'Ja!')])
  assert.notEqual(rows[0].id, rows[1].id)
  assert.equal(rows[0].context_kind, 'idea')
  assert.equal(rows[0].author_id, 'u1')
  assert.equal(await b.pullCommentsAll(), true)
  assert.deepEqual(Array.from(b.loadCommentsFor('idea:one'), c => c.thread[0].author).sort(), ['Menno', 'Odette'])
  await assert.rejects(b.addIdeaComment('two', author, 'offline'), /offline/)
  assert.equal(b.loadCommentsFor('idea:two').length, 0)
  await a.addRenderComment('studio-render:one',author,'Mooi ritme!')
  assert.equal(await b.pullCommentsAll(),true)
  assert.equal(b.loadCommentsFor('studio-render:one')[0].thread[0].body,'Mooi ritme!')
  assert.equal(b.loadCommentsFor('studio-render:two').length,0)
  await assert.rejects(a.addRenderComment('studio-render:two',author,'offline'),/offline/)
  assert.equal(a.loadCommentsFor('studio-render:two').length,0)
  await a.applaudPost('studio-applause:one','menno','Menno')
  await a.applaudPost('studio-applause:two','menno','Menno')
  await b.applaudPost('studio-applause:one','odette','Odette')
  await b.pullCommentsAll()
  assert.equal(b.loadCommentsFor('studio-applause:one').length,2)
  assert.equal(b.loadCommentsFor('studio-applause:two').length,1)
  assert.equal(b.loadCommentsFor('studio-render:one').length,1)
  await a.applaudPost('studio-story:project','menno','Menno')
  await a.withdrawApplause('studio-applause:one','menno','studio-story:project')
  await b.pullCommentsAll()
  assert.equal(b.loadCommentsFor('studio-story:project').length,0)
  assert.deepEqual(Array.from(b.loadCommentsFor('studio-applause:one'),r=>r.thread[0].authorId),['odette'])
  assert.equal(b.loadCommentsFor('studio-applause:two').length,1)
  await a.applaudPost('studio-applause:one','menno','Menno')
  await b.pullCommentsAll()
  assert.equal(b.loadCommentsFor('studio-applause:one').length,2)
})

test('render replies notify owners and tags once, excluding self and unassigned', async()=>{
  const source=readFileSync(new URL('../lib/notificationsStore.ts',import.meta.url),'utf8')
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const exports={}, rows=[]
  const supabase={from(table){
    assert.equal(table,'notifications')
    return {insert(batch){rows.push(...batch);return {error:null}}}
  }}
  runInNewContext(code,{exports,require:()=>({supabase})})
  const tags=exports.extractMentions('@Anne-Fleur check @Menno @Odette!',[
    {name:'Anne-Fleur',id:'af'},{name:'Menno',id:'menno'},{name:'Odette',id:'odette'},
  ])
  await exports.notifyRenderReply('menno',['menno','odette','vincent','unassigned'],tags,'abc','test')
  assert.deepEqual(rows.map(r=>[r.recipient_id,r.kind]),[['odette','mention'],['vincent','comment'],['af','mention']])
  assert.ok(rows.every(r=>r.href==='/#story-reply-abc' && r.actor_id==='menno'))
})

test('parallel opens share a read, idle checks omit bodies and a single edit fetches one thread', async () => {
  const row = id => ({ id, version: '1', context_id: 'test', thread: [], created_at: '2026-11-24' })
  let rows = [row('a'), row('b')]
  const reads = []
  const db = { from: () => ({ select(columns) {
    return {
      order() { return this },
      range() { reads.push(columns); return { data: rows.map(r => columns.startsWith('*') ? { ...r } : { id: r.id, version: r.version }) } },
      in(_, ids) { reads.push([...ids]); return { data: rows.filter(r => ids.includes(r.id)) } },
    }
  } }) }
  const source = readFileSync(new URL('../lib/commentsStore.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}, store = new Map()
  runInNewContext(code, { exports, require: name => name === './sync' ? { getCurrentUserId: async () => 'user' } : { supabase: db },
    window: { dispatchEvent() {} }, CustomEvent: class {}, localStorage: { getItem: k => store.get(k), setItem: (k,v) => store.set(k,v) } })
  await Promise.all([exports.pullCommentsAll(), exports.pullCommentsAll()])
  await exports.pullCommentsAll()
  rows = [{ ...row('b'), version: '2', quote: 'edited' }]
  await exports.pullCommentsAll()
  assert.deepEqual(reads, ['*,version:xmin','id,version:xmin','id,version:xmin',['b']])
  assert.equal(exports.loadAllComments().length, 1)
  assert.equal(exports.loadComment('b').quote, 'edited')
})

test('opening a phone with an obsolete personal Done never uploads that event to an empty server', async () => {
  const source = readFileSync(new URL('../lib/commentsStore.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const old = [{ id: 'old', contextId: 'board-item:x', thread: [{ personalCompletion: { done: true } }] }]
  const bytes = JSON.stringify(old)
  const store = new Map([['yoko-comments', bytes]])
  const db = { from() { return { select() { return this }, order() { return this }, range: async () => ({ data: [] }) } } }
  const api = {}
  runInNewContext(code, { exports: api, require: name => name === './sync' ? { getCurrentUserId: async () => 'user' } : { supabase: db },
    window: { dispatchEvent() {} }, CustomEvent: class {}, localStorage: { getItem: k => store.get(k), setItem: (k,v) => store.set(k,v) } })
  assert.equal(await api.pullCommentsAll(), true)
  assert.equal(store.get('yoko-comments'), '[]')
  assert.ok([...store].some(([key, value]) => key.startsWith('yoko-comments-unverified-') && value === bytes))

  const full = {}
  runInNewContext(code, { exports: full, require: name => name === './sync' ? { getCurrentUserId: async () => 'user' } : { supabase: db },
    window: { dispatchEvent() {} }, CustomEvent: class {}, localStorage: { getItem: k => k === 'yoko-comments' ? bytes : null,
      setItem() { throw Error('quota') } } })
  assert.equal(await full.pullCommentsAll(), true)
  assert.equal(full.loadAllComments().length, 0)
})
