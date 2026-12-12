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
  let stored, moved=false
  const db={
    auth:{getUser:async id=>({data:{user:id==='bad'?null:{id,app_metadata:{team_role:'team',accounts_access:true,accounts_admin:id==='admin'}}}})},
    from:()=>({select(){return this},eq(){return this},maybeSingle(){return {data:{user_id:'ok'}}}}),
    storage:{listBuckets:async()=>({data:[]}),createBucket:async()=>({}),from:()=>({
      upload:async(_,data)=>{stored=data;return {}},download:async()=>stored?{data:new Blob([stored])}:{error:true},
      remove:async()=>{stored=null;return {}}
    })}
  }
  const modules={'node:crypto':crypto,supabaseAdmin:{supabaseAdmin:db},dropboxStoriesClient:{
    folderVersions:async()=>[video,{...video,id:'other',path_display:'/Private/Exports/'+video.name}]
  }}
  function load(name,file){
    const src=readFileSync(new URL('../'+file,import.meta.url),'utf8')
    const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
    const exports={}
    runInNewContext(js,{exports,process:{env},Buffer,require:n=>modules[n.split('/').pop()],URLSearchParams,Response,AbortSignal,
      fetch:async url=>Response.json(url.endsWith('/token')?{access_token:'access',expires_in:3600}:
        {metadata:moved?{...video,path_display:'/Private/'+video.name}:video,link:'https://example.test/clip'})})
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
    assert.equal((await request(viewer,'stream',{id:'id:one'})).status,200)
    assert.equal((await request(viewer,'stream',{id:'other'})).status,404)
    assert.equal((await request(viewer,'disconnect')).status,403)
  }
  move()
  assert.notEqual((await request('phone','stream',{id:'id:one'})).status,200)
  assert.equal((await request('admin','disconnect')).status,200)
  assert.equal((await request('phone','feed')).status,409)
})
