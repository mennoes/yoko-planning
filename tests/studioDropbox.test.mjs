import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import crypto from 'node:crypto'
import ts from 'typescript'
import {nextStoryRefresh} from '../lib/storySchedule.ts'

test('initial search continues past six video pages until the 30-day cutoff',async()=>{
  const src=readFileSync(new URL('../lib/dropboxStoriesClient.ts',import.meta.url),'utf8')
  const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const exports={}
  runInNewContext(js,{exports,process:{env:{}},require:()=>({storyLifetime:30*86400000}),fetch:async(_,options)=>{
    const {query,cursor}=JSON.parse(options.body)
    if(query && query!=='mp4')return Response.json({matches:[],has_more:false})
    const page=Number(cursor||1)
    assert.ok(page<=8)
    const metadata={'.tag':'file',id:String(page),name:'Clip.mp4',path_display:'/Booking/Exports/Clip.mp4',
      server_modified:new Date(Date.now()-page*4*86400000).toISOString()}
    return Response.json({matches:[{metadata:{metadata}}],has_more:true,cursor:String(page+1)})
  }})
  const files=await exports.recentExports('token',new AbortController().signal)
  assert.equal(files.length,7)
  assert.equal(files.at(-1).id,'7')
})
test('three daily Amsterdam checks, including both daylight-saving changes',()=>{
  for(const [now,next] of [
    ['2026-12-12T07:59:59Z','2026-12-12T08:00:00Z'],
    ['2026-12-12T08:00:00Z','2026-12-12T12:00:00Z'],
    ['2026-12-12T12:00:00Z','2026-12-12T16:30:00Z'],
    ['2026-03-28T16:30:00Z','2026-03-29T07:00:00Z'],
    ['2026-10-24T15:30:00Z','2026-10-25T08:00:00Z'],
  ])assert.equal(nextStoryRefresh(Date.parse(now)),Date.parse(next))
})

function app(proxySize=0){
  const env={STUDIO_STORIES_KEY:crypto.randomBytes(32).toString('hex'),NEXT_PUBLIC_DROPBOX_STORIES_APP_KEY:'app'}
  const folder='/Studio/Project/Exports'
  if(proxySize)env.STORY_WORKER_SHA256='c'.repeat(64)
  const video={id:'id:one',path_display:folder+'/Clip v2.mp4',name:'Clip v2.mp4',server_modified:new Date(Date.now()-10000).toISOString(),
    ...(proxySize?{content_hash:'a'.repeat(64),size:1000,rev:'sourceRev'}:{})}
  // Already in Dropbox before automatic discovery was enabled.
  const fresh={...video,id:'id:fresh',path_display:'/Studio/Nieuw avontuur/03 Exports/'+video.name,server_modified:new Date(Date.now()-86400000).toISOString()}
  let stored, checkpoint, moved=false, listings=0
  const changes=[]
  let slot=1
  const markers=new Set()
  const loose={...fresh,id:'loose',rev:'a',path_display:folder+'/Other.mp4',name:'Other.mp4',server_modified:new Date(Date.now()+5000).toISOString()}
  let replacement=false, newUpload=false
  const db={
    auth:{getUser:async id=>({data:{user:id==='bad'?null:{id,email:id==='admin'?'menno@studioyoko.nl':id.startsWith('vincent')?'vincent@studioyoko.nl':'other@example.org',email_confirmed_at:id==='vincent-unverified'?null:'confirmed',app_metadata:{team_role:'team',accounts_access:true,accounts_admin:['admin','anotherAdmin'].includes(id)}}}})},
    from:table=>({select(){return this},eq(){return this},is(){return this},order(){return this},
      range(){return {data:table==='board_groups'?[
        {id:'skills',board_id:'dienjaar',name:'Skills Academy'},
        {id:'other',board_id:'yoko',name:'Skills Academy'}
      ]:[{id:'p',board_id:'b',name:'Nieuw avontuur'}]}},maybeSingle(){return {data:{user_id:'ok'}}}}),
    storage:{listBuckets:async()=>({data:[]}),createBucket:async()=>({}),from:()=>({
      list:async prefix=>({data:[...markers].filter(k=>k.startsWith(prefix+'/')).map(k=>({name:k.split('/').pop()}))}),
      upload:async(path,data)=>{if(path==='connection.bin')stored=data;else if(path==='recent-exports.bin')checkpoint=data;else markers.add(path);return {}},
      download:async path=>{const bytes=path==='connection.bin'?stored:checkpoint;return bytes?{data:new Blob([bytes])}:{error:true}},
      remove:async()=>{stored=null;return {}}
    })}
  }
  const modules={'node:crypto':crypto,supabaseAdmin:{supabaseAdmin:db},dropboxStoriesClient:{
    latestCursor:async()=>{listings++;return 'start'},
    changesSince:async(_,cursor)=>changes.length?changes.shift()(cursor):{cursor,has_more:false,entries:[]},
    recentExports:async()=>[fresh,loose,{...loose,id:'private',path_display:'/Studio/Private/Exports/'+video.name},{...loose,id:'before',server_modified:fresh.server_modified},{...fresh,id:'old',server_modified:'2020-01-01'},...['/Other/Nieuw avontuur/Exports','/Studio/Nieuw avontuur/Archief/Exports','/Studio/Onbekend/Exports','/Studio/Nieuw avontuur/Private/Exports','/Studio/Nieuw avontuur/Bron'].map(path=>({...fresh,id:path,path_display:path+'/'+video.name}))],
    folderVersions:async()=>[video,...(newUpload?[loose]:[]),{...video,id:'expired',name:'Clip v1.mp4',path_display:folder+'/Clip v1.mp4',
      server_modified:new Date(Date.now()-31*86400000).toISOString()},{...video,id:'other',path_display:'/Private/Exports/'+video.name}]
  }}
  function load(name,file){
    const src=readFileSync(new URL('../'+file,import.meta.url),'utf8')
    const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
    const exports={}
    runInNewContext(js,{exports,process:{env},Buffer,Error,require:n=>modules[n.split('/').pop()],URLSearchParams,Response,AbortSignal,
      fetch:async (url,options)=>Response.json(url.endsWith('/token')?{access_token:'access',expires_in:3600}:
        JSON.parse(options.body).path==='/Yoko Stories Proxies/'+'a'.repeat(64)+'.mp4'?
          {metadata:{path_display:JSON.parse(options.body).path,size:proxySize},link:'https://example.test/proxy'}:
        {metadata:moved?{...video,id:JSON.parse(options.body).path,path_display:'/Private/'+video.name}:JSON.parse(options.body).path===loose.id?{...loose,rev:replacement?'b':'a'}:JSON.parse(options.body).path===fresh.id?fresh:video,link:'https://example.test/clip'})})
    modules[name]=exports
    return exports
  }
  modules.storySchedule={nextStoryRefresh:()=>slot}
  modules.renderDate={readMovieDate:async(_,rev)=>rev==='a'?loose.server_modified:rev==='old'?new Date(Date.now()-180*86400000).toISOString():null}
  load('accountAccess','lib/accountAccess.ts')
  load('renderStories','lib/renderStories.ts')
  const server=load('studioDropbox','lib/studioDropbox.ts')
  const {POST}=load('route','app/api/studio-stories/route.ts')
  const request=(id,action,params={})=>POST(new Request('https://example.test/api/studio-stories',{method:'POST',
    headers:id?{authorization:'Bearer '+id}:{},body:JSON.stringify({action,...params})}))
  const pending={actor:'admin',expires:Date.now()+60000,refresh:'private-refresh-secret',folders:[folder],revision:'rev'}
  return {markers,changes,advance:()=>slot++,listings:()=>listings,checkpoint:()=>checkpoint,restart:()=>load('studioDropbox','lib/studioDropbox.ts'),
    request,folder,ticket:server.seal(pending,'pending'),stored:()=>stored,move:()=>{moved=true},replace:()=>{replacement=true},incoming:()=>{newUpload=true}}
}
test('only smaller proxies of accessible sources are served, with original fallback',async()=>{
  for(const size of [100,1200]){
    const a=app(size)
    await a.request('admin','activate',{ticket:a.ticket,folders:[a.folder]})
    const result=await (await a.request('phone','stream',{id:'id:one'})).json()
    assert.equal(result.link,size===100?'https://example.test/proxy':'https://example.test/clip')
    if(size===100)assert.equal(result.original,'https://example.test/clip')
    a.move()
    assert.notEqual((await a.request('phone','stream',{id:'id:one'})).status,200)
  }
})
test('Booking Skills Academy shares only approved export locations and keeps other proposals private',async()=>{
  const a=app()
  await a.request('admin','activate',{ticket:a.ticket,folders:[a.folder]})
  await a.request('admin','automatic',{enabled:true,allDropbox:true})
  const paths=[
    '/Booking/03 Build/03 Exports/Person + graphics.mp4',
    '/Booking/03 Build/03 Exports/Motion 01 _ Occupancy · ADR · RevPAR _ 1080p _ 55s.mp4',
    '/Booking/03 Build/03 Exports/Edit person/B1.4.03 Rough cut v01 · mentor.mp4',
    '/Studio/Skills Academy/03 Build/Exports/Cut.mp4',
    '/Booking/Archief/Exports/Cut.mp4','/Booking/Exports/test.mp4','/Booking/Aangeleverd/Exports/Cut.mp4',
    '/Booking/Exports/Expired.mp4','/Studio/Project/Exports/PrivateReview.mp4',
    '/Booking/03 Build/03 Exports/Other project/Teaser.mp4',
    '/Booking/03 Build/03 Exports/Private cut.mp4',
    '/Booking/03 Build/03 Exports/Old.mp4',
    '/Booking/03 Build/03 Exports/Edit person/test.mp4',
  ]
  const entries=paths.map((path_display,i)=>({
    '.tag':'file',id:'file:'+i,name:path_display.split('/').pop(),path_display,path_lower:path_display.toLowerCase(),rev:'rev'+i,
    server_modified:new Date(Date.now()-86400000).toISOString(),
    media_info:{metadata:{time_taken:new Date(Date.now()-(i===7?31:4+i)*86400000).toISOString()}},
  }))
  a.changes.push(()=>({cursor:'end',has_more:false,entries}))
  a.advance()
  const server=a.restart(), c=await server.readConnection()
  const pending=await server.reviewExports(c)
  assert.deepEqual(Array.from(pending,f=>f.path),[paths[3],paths[8],paths[9]])
  assert.deepEqual(Array.from(pending,f=>f.suggestion),['Studio · Skills Academy','Studio · Project','Booking'])
  assert.equal((await server.catalog(c)).some(f=>paths.includes(f.path_display)),false)
  const shared=(await server.discover(c)).filter(f=>paths.includes(f.path_display))
  assert.deepEqual(Array.from(shared,f=>f.path_display),paths.slice(0,3))
  assert.ok(shared.every(f=>f.standalone && f.seriesTitle==='Booking Skills Academy' && f.proof))
  assert.ok(shared.every(f=>f.matchedGroup?.board==='dienjaar' && f.matchedGroup.id==='skills' && !f.matchedProject))
  assert.deepEqual(Array.from(await server.reviewExports(c,undefined,true),f=>f.path),[paths[3],paths[8],paths[9]])
  await server.reviewExports(c,{key:pending[0].key,show:true})
  await server.reviewExports(c,{key:pending[1].key,show:false})
  assert.deepEqual(Array.from((await server.discover(c)).filter(f=>f.standalone),f=>f.path_display),paths.slice(0,4))
  assert.equal((await server.reviewExports(c)).length,1)
})
test('a Dropbox update is not a new render: old and undated videos never enter review',async()=>{
  const a=app()
  await a.request('admin','activate',{ticket:a.ticket,folders:[a.folder]})
  await a.request('admin','automatic',{enabled:true,allDropbox:true})
  const server=a.restart()
  const before=await server.readConnection()
  const entries=['old','unknown','a'].map(rev=>{
    const name=rev+'.mp4',path_display='/UvNL/Done/NEWS/03 Exports/'+name
    return {'.tag':'file',id:'file:'+rev,name,path_display,path_lower:path_display.toLowerCase(),rev,server_modified:new Date(Date.now()+30000).toISOString()}
  })
  a.changes.push(()=>({cursor:'end',has_more:false,entries}))
  a.advance()
  const pending=await server.reviewExports(before)
  assert.deepEqual(Array.from(pending,f=>f.name),['a.mp4'])
  assert.notEqual(pending[0].modified,entries[2].server_modified)
})
test('cold starts resume the saved cursor, retry incomplete pages and remove moved exports',async()=>{
  const a=app()
  await a.request('admin','activate',{ticket:a.ticket,folders:[a.folder]})
  await a.request('admin','automatic',{enabled:true,allDropbox:true})
  const initial=a.listings()
  const base=a.checkpoint()
  const file={'.tag':'file',id:'img',rev:'1',name:'Nieuw avontuur.png',server_modified:new Date().toISOString(),
    path_display:'/Studio/Nieuw avontuur/Exports/Nieuw avontuur.png'}
  file.path_lower=file.path_display.toLowerCase()
  const read=async()=>{const server=a.restart();return server.discover(await server.readConnection())}
  const page=cursor=>{assert.equal(cursor,'start');return {cursor:'second',entries:[file],has_more:true}}
  a.changes.push(page,()=>{throw Error('offline')})
  await read()
  assert.equal(a.changes.length,2,'a fresh server reuses the shared snapshot before the next check')
  a.advance()
  await assert.rejects(read(),/offline/)
  assert.equal(a.checkpoint(),base)
  a.changes.push(page,cursor=>{assert.equal(cursor,'second');return {cursor:'end',entries:[],has_more:false}})
  assert.equal((await read())[0].id,'img')
  assert.equal(a.checkpoint().includes('Nieuw avontuur'),false)
  a.changes.push(cursor=>{assert.equal(cursor,'end');return {cursor:'updated',has_more:false,entries:[{...file,rev:'2'}]}})
  a.advance()
  assert.deepEqual(Array.from((await read()).filter(f=>f.id==='img'),f=>f.rev),['2'])
  a.changes.push(cursor=>{assert.equal(cursor,'updated');return {cursor:'moved',has_more:false,entries:[
    {'.tag':'deleted',path_lower:'/studio/nieuw avontuur/exports'},
    {...file,path_display:'/Private/Exports/'+file.name,path_lower:'/private/exports/'+file.name.toLowerCase()},
  ]}})
  a.advance()
  assert.equal((await read()).some(f=>f.id==='img'),false)
  assert.equal(a.listings(),initial)
  a.changes.push(()=>{throw Error('cursor-reset')})
  a.advance()
  assert.ok((await read()).some(f=>f.id==='id:fresh'))
  assert.equal(a.listings(),initial+1)
})
test('alleen admin kan een al gedeelde suggestie expliciet uit de feed verwijderen',async()=>{
  const {request,folder,ticket,incoming,markers}=app()
  await request('admin','activate',{ticket,folders:[folder]})
  incoming()
  await request('admin','automatic',{enabled:true})
  const review=async()=> (await (await request('admin','review',{includeShared:true})).json()).pending
  const [{key}]=await review()
  await request('admin','decide',{key,show:true})
  // Previously approved before project linking existed.
  const approval=[...markers].find(k=>k.endsWith('.loose'))
  markers.delete(approval)
  markers.add(approval.slice(0,-6))
  assert.equal((await review())[0].shared,true)
  const skip={key,show:false,includeShared:true}
  assert.equal((await request('admin','decide',skip)).status,409)
  skip.removeShared=true
  assert.equal((await request('vincent','decide',skip)).status,403)
  assert.equal((await request('admin','decide',skip)).status,200)
  assert.deepEqual(await review(),[])
  const {files}=await (await request('phone','discover')).json()
  assert.ok(!files.some(f=>f.id==='loose'))
})
test('Vincent can link a private suggestion to an existing planner project without admin access',async()=>{
  const {request,folder,ticket,incoming}=app()
  await request('admin','activate',{ticket,folders:[folder]})
  incoming()
  await request('admin','automatic',{enabled:true})
  const status=await (await request('vincent','status')).json()
  assert.equal(status.reviewer,true)
  assert.equal(status.admin,false)
  assert.equal((await request('vincent-unverified','review')).status,403)
  const {pending}=await (await request('vincent','review',{includeShared:true})).json()
  const {key}=pending[0]
  assert.equal((await request('vincent','reviewPreview',{key})).status,200)
  assert.equal((await request('vincent','decide',{key,show:true,project:'missing'})).status,422)
  const project=JSON.stringify(['b','p'])
  assert.equal((await request('vincent','decide',{key,show:true,project})).status,200)
  const retry=await request('admin','decide',{key,show:true,project,includeShared:true})
  assert.equal(retry.status,200)
  assert.deepEqual((await retry.json()).pending,[])
  const conflict=await request('admin','decide',{key,show:true,project:'other',includeShared:true})
  assert.equal(conflict.status,409)
  assert.equal((await conflict.json()).error,'stale_review')
  assert.deepEqual((await (await request('admin','review',{includeShared:true})).json()).pending,[])
  const {files}=await (await request('phone','discover')).json()
  assert.equal(files.find(f=>f.id==='loose').matchedProject,project)
})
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
  assert.equal((await request('admin','reviewPreview',{key})).status,200)
  assert.equal((await request('admin','reviewPreview',{key:'fake'})).status,404)
  for(const user of ['phone','anotherAdmin']){
    assert.equal((await request(user,'reviewPreview',{key})).status,403)
    assert.equal((await request(user,'review')).status,403)
    assert.equal((await request(user,'decide',{key,show:true})).status,403)
  }
  assert.equal((await request('admin','decide',{key:'fake',show:true})).status,409)
  assert.equal((await list()).some(f=>f.id==='loose'),false)
  assert.equal((await request('admin','decide',{key,show})).status,200)
  assert.deepEqual(await review(),[])
  assert.equal((await request('admin','reviewPreview',{key})).status,404)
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
test('hiding a video persists for the authenticated viewer only, including admins',async()=>{
  const {request,folder,ticket}=app()
  await request('admin','activate',{ticket,folders:[folder]})
  const key='0123456789abcdef'
  assert.equal((await request('bad','hideVideo',{key})).status,401)
  assert.equal((await request('admin','hideVideo',{key:'../other'})).status,400)
  for(const viewer of ['admin','phone']){
    const {until}=await (await request(viewer,'hideVideo',{key,userId:'desktop'})).json()
    assert.ok(until)
    assert.equal((await (await request(viewer,'status')).json()).hidden[key],until)
    assert.equal((await (await request('desktop','status')).json()).hidden[key],undefined)
  }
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
