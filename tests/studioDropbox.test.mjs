import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import crypto from 'node:crypto'
import ts from 'typescript'

function app(){
  const env={STUDIO_STORIES_KEY:crypto.randomBytes(32).toString('hex'),NEXT_PUBLIC_DROPBOX_STORIES_APP_KEY:'app'}
  const folder='/Studio/Project/Exports'
  const video={id:'id:one',path_display:folder+'/Clip v2.mp4',name:'Clip v2.mp4',server_modified:new Date(Date.now()-10000).toISOString()}
  // Already in Dropbox before automatic discovery was enabled.
  const fresh={...video,id:'id:fresh',path_display:'/Studio/Nieuw avontuur/03 Exports/'+video.name,server_modified:new Date(Date.now()-86400000).toISOString()}
  let stored, moved=false
  const markers=new Set()
  const loose={...fresh,id:'loose',rev:'a',path_display:folder+'/Other.mp4',name:'Other.mp4',server_modified:new Date(Date.now()+5000).toISOString()}
  let replacement=false, newUpload=false
  const db={
    auth:{getUser:async id=>({data:{user:id==='bad'?null:{id,email:id==='admin'?'menno@studioyoko.nl':'other@example.org',email_confirmed_at:'confirmed',app_metadata:{team_role:'team',accounts_access:true,accounts_admin:['admin','anotherAdmin'].includes(id)}}}})},
    from:()=>({select(){return this},eq(){return this},is(){return this},order(){return this},
      range(){return {data:[{id:'p',board_id:'b',name:'Nieuw avontuur'}]}},maybeSingle(){return {data:{user_id:'ok'}}}}),
    storage:{listBuckets:async()=>({data:[]}),createBucket:async()=>({}),from:()=>({
      list:async prefix=>({data:[...markers].filter(k=>k.startsWith(prefix+'/')).map(k=>({name:k.split('/').pop()}))}),
      upload:async(path,data)=>{if(path==='connection.bin')stored=data;else markers.add(path);return {}},download:async()=>stored?{data:new Blob([stored])}:{error:true},
      remove:async()=>{stored=null;return {}}
    })}
  }
  const modules={'node:crypto':crypto,supabaseAdmin:{supabaseAdmin:db},dropboxStoriesClient:{
    recentExports:async()=>[fresh,loose,{...loose,id:'private',path_display:'/Studio/Private/Exports/'+video.name},{...loose,id:'before',server_modified:fresh.server_modified},{...fresh,id:'old',server_modified:'2020-01-01'},...['/Other/Nieuw avontuur/Exports','/Studio/Nieuw avontuur/Archief/Exports','/Studio/Onbekend/Exports','/Studio/Nieuw avontuur/Private/Exports','/Studio/Nieuw avontuur/Bron'].map(path=>({...fresh,id:path,path_display:path+'/'+video.name}))],
    folderVersions:async()=>[video,...(newUpload?[loose]:[]),{...video,id:'expired',name:'Clip v1.mp4',path_display:folder+'/Clip v1.mp4',
      server_modified:new Date(Date.now()-31*86400000).toISOString()},{...video,id:'other',path_display:'/Private/Exports/'+video.name}]
  }}
  function load(name,file){
    const src=readFileSync(new URL('../'+file,import.meta.url),'utf8')
    const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
    const exports={}
    runInNewContext(js,{exports,process:{env},Buffer,require:n=>modules[n.split('/').pop()],URLSearchParams,Response,AbortSignal,
      fetch:async (url,options)=>Response.json(url.endsWith('/token')?{access_token:'access',expires_in:3600}:
        {metadata:moved?{...video,id:JSON.parse(options.body).path,path_display:'/Private/'+video.name}:JSON.parse(options.body).path===loose.id?{...loose,rev:replacement?'b':'a'}:JSON.parse(options.body).path===fresh.id?fresh:video,link:'https://example.test/clip'})})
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
  return {request,folder,ticket:server.seal(pending,'pending'),stored:()=>stored,move:()=>{moved=true},replace:()=>{replacement=true},incoming:()=>{newUpload=true}}
}
for(const show of [true,false])test('private review of a new unmatched revision: '+(show?'approve':'skip'),async()=>{
  const {request,folder,ticket,replace,incoming}=app()
  await request('admin','activate',{ticket,folders:[folder]})
  incoming()
  await request('admin','automatic',{enabled:true})
  const list=async()=> (await (await request('phone','discover')).json()).files
  const review=async()=> (await (await request('admin','review')).json()).pending
  const pending=await review()
  assert.equal(pending.length,1)
  assert.match(pending[0].path,/Other.mp4/)
  assert.equal((await request('phone','stream',{id:'loose'})).status,404)
  assert.deepEqual((await (await request('phone','feed')).json()).files.map(f=>f.id),['id:one'])
  const key=pending[0].key
  for(const user of ['phone','anotherAdmin']){
    assert.equal((await request(user,'review')).status,403)
    assert.equal((await request(user,'decide',{key,show:true})).status,403)
  }
  assert.equal((await request('admin','decide',{key:'fake',show:true})).status,409)
  assert.equal((await list()).some(f=>f.id==='loose'),false)
  assert.equal((await request('admin','decide',{key,show})).status,200)
  assert.deepEqual(await review(),[])
  const file=(await list()).find(f=>f.id==='loose')
  assert.equal(!!file,show)
  if(show){
    assert.equal(file.standalone,true)
    assert.equal((await request('phone','stream',file)).status,200)
    replace()
    assert.notEqual((await request('phone','stream',file)).status,200)
  }
})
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
test('only admins hide a video for all viewers, without removing Dropbox files',async()=>{
  const {request,folder,ticket}=app()
  await request('admin','activate',{ticket,folders:[folder]})
  const key='0123456789abcdef'
  assert.equal((await request('phone','hideVideo',{key})).status,403)
  assert.equal((await request('admin','hideVideo',{key:'../other'})).status,400)
  const {until}=await (await request('admin','hideVideo',{key})).json()
  assert.ok(until)
  const status=await (await request('phone','status')).json()
  assert.equal(status.hidden[key],until)
  assert.equal(status.connected,true)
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
