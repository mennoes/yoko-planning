import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import crypto from 'node:crypto'
import ts from 'typescript'

function app(){
  const env={STUDIO_STORIES_KEY:crypto.randomBytes(32).toString('hex'),NEXT_PUBLIC_DROPBOX_STORIES_APP_KEY:'app'}
  const folder='/Studio/Project/Exports'
  const video={id:'id:one',path_display:folder+'/Clip v2.mp4',name:'Clip v2.mp4',server_modified:new Date().toISOString()}
  // Already in Dropbox before automatic discovery was enabled.
  const fresh={...video,id:'id:fresh',path_display:'/Studio/Nieuw avontuur/03 Exports/'+video.name,server_modified:new Date(Date.now()-86400000).toISOString()}
  let stored, moved=false
  const db={
    auth:{getUser:async id=>({data:{user:id==='bad'?null:{id,app_metadata:{team_role:'team',accounts_access:true,accounts_admin:id==='admin'}}}})},
    from:()=>({select(){return this},eq(){return this},is(){return this},order(){return this},
      range(){return {data:[{id:'p',board_id:'b',name:'Nieuw avontuur'}]}},maybeSingle(){return {data:{user_id:'ok'}}}}),
    storage:{listBuckets:async()=>({data:[]}),createBucket:async()=>({}),from:()=>({
      upload:async(_,data)=>{stored=data;return {}},download:async()=>stored?{data:new Blob([stored])}:{error:true},
      remove:async()=>{stored=null;return {}}
    })}
  }
  const modules={'node:crypto':crypto,supabaseAdmin:{supabaseAdmin:db},dropboxStoriesClient:{
    recentExports:async()=>[fresh,{...fresh,id:'old',server_modified:'2020-01-01'},...['/Other/Nieuw avontuur/Exports','/Studio/Nieuw avontuur/Archief/Exports','/Studio/Onbekend/Exports','/Studio/Nieuw avontuur/Private/Exports','/Studio/Nieuw avontuur/Bron'].map(path=>({...fresh,id:path,path_display:path+'/'+video.name}))],
    folderVersions:async()=>[video,{...video,id:'expired',name:'Clip v1.mp4',path_display:folder+'/Clip v1.mp4',
      server_modified:new Date(Date.now()-31*86400000).toISOString()},{...video,id:'other',path_display:'/Private/Exports/'+video.name}]
  }}
  function load(name,file){
    const src=readFileSync(new URL('../'+file,import.meta.url),'utf8')
    const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
    const exports={}
    runInNewContext(js,{exports,process:{env},Buffer,require:n=>modules[n.split('/').pop()],URLSearchParams,Response,AbortSignal,
      fetch:async (url,options)=>Response.json(url.endsWith('/token')?{access_token:'access',expires_in:3600}:
        {metadata:moved?{...video,id:JSON.parse(options.body).path,path_display:'/Private/'+video.name}:JSON.parse(options.body).path===fresh.id?fresh:video,link:'https://example.test/clip'})})
    modules[name]=exports
    return exports
  }
  load('accountAccess','lib/accountAccess.ts')
  load('renderStories','lib/renderStories.ts')
  const server=load('studioDropbox','lib/studioDropbox.ts')
  const {POST}=load('route','app/api/studio-stories/route.ts')
  const request=(id,action,params={})=>POST(new Request('https://example.test/api/studio-stories',{method:'POST',
    headers:id?{authorization:'Bearer '+id}:{},body:JSON.stringify({action,...params})}))
  const pending={actor:'admin',expires:Date.now()+60000,refresh:'private-refresh-secret',folders:[folder],revision:'rev'}
  return {request,folder,ticket:server.seal(pending,'pending'),stored:()=>stored,move:()=>{moved=true}}
}
test('admin consent is required; two planner logins can play only approved exports without Dropbox login',async()=>{
  const {request,folder,ticket,stored,move}=app()
  const selection={ticket,folders:[folder]}
  assert.equal((await request(null,'feed')).status,401)
  assert.equal((await request('bad','stream',{id:'id:one'})).status,401)
  assert.equal((await request('viewer','activate',selection)).status,403)
  assert.notEqual((await request('admin','activate',{ticket,folders:['/Private']})).status,200)
  assert.notEqual((await request('admin','activate',{...selection,ticket:'xx'+ticket})).status,200)
  assert.equal((await request('admin','activate',selection)).status,200)
  assert.equal(stored().includes('private-refresh-secret'),false)
  for(const viewer of ['desktop','phone']){
    const feed=await (await request(viewer,'feed')).json()
    assert.deepEqual(feed.files.map(f=>f.id),['id:one'])
    const versions=await (await request(viewer,'versions',{id:'id:one'})).json()
    assert.deepEqual(versions.files.map(f=>f.id),['id:one'])
    const proof=feed.files[0].proof
    assert.ok(proof)
    assert.equal((await request(viewer,'stream',{id:'id:one',proof})).status,200)
    assert.equal((await request(viewer,'stream',{id:'other',proof})).status,404)
    assert.equal((await request(viewer,'stream',{id:'id:one'})).status,200)
    assert.equal((await request(viewer,'stream',{id:'other'})).status,404)
    assert.equal((await request(viewer,'disconnect')).status,403)
  }
  move()
  assert.notEqual((await request('phone','stream',{id:'id:one'})).status,200)
  assert.equal((await request('admin','disconnect')).status,200)
  assert.equal((await request('phone','feed')).status,409)
})
test('automatic projects: scoped opt-in, authenticated playback, move and revocation',async()=>{
  const {request,folder,ticket,move}=app()
  await request('admin','activate',{ticket,folders:[folder]})
  const list=async()=> (await (await request('phone','discover')).json()).files
  assert.deepEqual(await list(),[])
  assert.equal((await request('phone','automatic',{enabled:true})).status,403)
  assert.equal((await request('admin','automatic',{enabled:true})).status,200)
  const files=await list()
  assert.deepEqual(files.map(f=>f.id),['id:fresh'])
  const {id,proof}=files[0]
  assert.equal((await request('desktop','stream',{id,proof})).status,200)
  assert.equal((await request('desktop','stream',{id:'other',proof})).status,404)
  move()
  assert.notEqual((await request('phone','stream',{id,proof})).status,200)
  await request('admin','automatic',{enabled:false})
  assert.deepEqual(await list(),[])
  assert.equal((await request('phone','stream',{id,proof})).status,404)
})
test('whole Dropbox allows new clients but still requires a matched export',async()=>{
  const {request,folder,ticket}=app()
  await request('admin','activate',{ticket,folders:[folder]})
  await request('admin','automatic',{enabled:true,allDropbox:true})
  const {files}=await (await request('phone','discover')).json()
  assert.deepEqual(files.map(f=>f.id),['id:fresh','/Other/Nieuw avontuur/Exports'])
})
