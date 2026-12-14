import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
const js = ts.transpileModule(readFileSync(new URL('../lib/renderStories.ts',import.meta.url),'utf8'),{ compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022} }).outputText
const exports = {}
runInNewContext(js,{exports,URL})
const project = {project:'Documentaire: Dolfijnen Marineland', board:'studio', itemId:'a',owners:['m'],done:false}
const file = {id:'id:test',path_display:'/Documentaire/04 Marineland/03 Exports/client/v01.mp4',name:'v01.mp4',server_modified:'2026-12-10T12:23:44Z'}
test('Nat Geo: geluidsversies staan onder dezelfde video, zonder formaten of andere films te mengen',()=>{
  const names=['V001','V002','V003_sounddesign','V003_alleen sounddesign'].map(v=>'NatGeo x Google Pixel_'+v+'.mp4')
  const batch=names.map((name,i)=>({...file,id:name,name,path_display:'/Explainer.nl/04 Hearst 3x casevideos/03 Exports/Nat Geo/'+name,
    renderedAt:'2026-12-14T1'+i+':00:00Z'}))
  const stories=exports.exportStories(batch,[{...project,project:'Hearst – 3 casevideo’s'}])
  const now=Date.parse('2026-12-14T15:00:00Z')
  const {posts,versions}=exports.storyCarousel(stories,{},now)
  assert.deepEqual(Array.from(posts[0].renders,r=>r.title),[names[3]])
  assert.deepEqual(Array.from(versions.get(exports.videoKey(posts[0].renders[0])),r=>r.title),names.slice().reverse())
  for(const suffix of ['9x16','NL','cutdown','intro'])
    assert.notEqual(exports.renderFamily('Film_v02_'+suffix+'.mp4'),exports.renderFamily('Film_v01.mp4'))
  const old=exports.videoKey(stories.find(r=>r.title===names[2]),'natgeo x google pixel sounddesign')
  assert.equal(exports.storyCarousel(stories,{[old]:now},now).posts[0].renders.length,1)
  assert.equal([...exports.storyCarousel(stories,{[old]:now},now).versions.values()][0].length,3)
})
test('a reviewed export opens its chosen project even when the file name is unrelated',()=>{
  const linked={...file,standalone:true,matchedProject:JSON.stringify(['studio','a'])}
  const [story]=exports.exportStories([linked],[project])
  assert.equal(story.itemId,'a')
  assert.equal(story.board,'studio')
  assert.ok(!story.standalone)
  assert.ok(exports.exportStories([linked],[])[0].standalone)
})
test('een afbeelding verbergen laat de andere renders in hetzelfde project staan',()=>{
  const [video]=exports.exportStories([file],[project])
  const image={...video,key:'image',fileId:'image',kind:'image',title:'sheet v01.jpg'}
  const other={...image,key:'other',fileId:'other',title:'sheet v02.jpg'}
  assert.equal(exports.storyCarousel([video,image,other],{},video.attached).posts[0].renders.length,3)
  const hidden={[exports.videoKey(image)]:video.attached}
  const {posts}=exports.storyCarousel([video,image,other],hidden,video.attached)
  assert.deepEqual(new Set(posts[0].renders),new Set([video,other]))
})
test('16:9 opent eerst bij gelijke tijd, zonder versies kwijt te raken',()=>{
  const make=(name,attached,dimensions)=>{
    const [story]=exports.exportStories([{...file,id:name,name,dimensions,path_display:file.path_display.replace('v01.mp4',name)}],[project])
    return {...story,attached}
  }
  for(const name of ['16x9 v2.mp4','16:9 v2.mp4','1920×1080.mp4','16x9/cut.mp4','cut.mp4']){
    const wide=make(name,5,name==='cut.mp4'?{width:3840,height:2160}:undefined)
    const portrait=make('16x9/9x16.mp4',5)
    const other={...portrait,itemId:'other',attached:4}
    const posts=exports.projectPosts([portrait,other,wide,make('16x9 v1.mp4',1),make('16x9.webm',3)],6)
    assert.equal(posts[0].renders[0],wide)
    assert.equal(posts[0].renders[1],portrait)
    assert.equal(posts[0].renders.length,4)
  }
})
test('korte versielabels verzinnen geen nummer voor 9x16 of een aflevering',()=>{
  for(const [name,label] of [['Graphic v03.mp4','v03'],['PRE version-02.mp4','v02'],['cut versie 2.1.mp4','v2.1'],['PRE main 9x16 pre.mp4','PRE main 9x16 pre.mp4'],['S05 E10.mov','S05 E10.mov']])
    assert.equal(exports.shortRenderLabel(name),label)
})
test('Hearst: apostrof, aantallen en submappen, maar geen andere opdracht of dubbele match',()=>{
  const name='NatGeo x Google Pixel_V001.mp4'
  const path='/Explainer.nl/04 Hearst 3x casevideos/03 Exports/Nat Geo/'+name
  const match=(folder,titles)=>exports.exportStories([{...file,name,path_display:folder}],titles.map((title,i)=>({...project,itemId:String(i),project:title})))
  const titles=['Hearst – 3 casevideo’s',"Hearst – 3 casevideo's",'Hearst case-videos']
  for(const title of titles){
    assert.equal(match(path,[title,'Hearst campagne']).at(0)?.project,title)
    assert.equal(match(path.replace('3x casevideos','campagne'),[title]).length,0)
  }
  assert.equal(match(path,titles).length,0)
})
test('Booking heeft één carrousel met drie losse renders en versies per render',()=>{
  const names=['Person + graphics.mp4','Motion 01 _ Occupancy · ADR · RevPAR _ 1080p _ 55s.mp4','B1.4.03 Rough cut v01 · mentor.mp4','B1.4.03 Rough cut v02 · mentor.mp4']
  const files=names.map((name,i)=>({...file,id:String(i),name,standalone:true,seriesTitle:'Booking Skills Academy',
    path_display:'/Booking/03 Build/03 Exports/'+(i>=2?'Edit person/':'')+name}))
  const {posts,versions}=exports.storyCarousel(exports.exportStories(files,[]),{},Date.parse(file.server_modified))
  assert.equal(posts.length,1)
  assert.equal(posts[0].renders.length,3)
  assert.ok(posts[0].renders.every(r=>r.project==='Booking Skills Academy'))
  assert.equal(versions.get(exports.videoKey(posts[0].renders.find(r=>r.title===names[3]))).length,2)
})
test('herkent een uniek project boven Build maar niet alleen een klant of een dubbel project',()=>{
  const clip={...file,path_display:'/Documentaire/Marineland/03 Build/Exports/v01.mp4'}
  assert.equal(exports.exportStories([clip],[project]).length,1)
  assert.equal(exports.exportStories([clip],[project,{...project,itemId:'other'}]).length,0)
  assert.equal(exports.exportStories([clip],[{...project,project:'Documentaire'}]).length,0)
})
test('een goedgekeurde losse export krijgt geen fictieve agendakoppeling',()=>{
  const [story]=exports.exportStories([{...file,standalone:true}],[])
  assert.equal(story.standalone,true)
  assert.equal(story.project,'Documentaire: Marineland')
  assert.equal(story.fileId,file.id)
  assert.equal(story.kind,'video')
})
test('stockvarianten binnen een project: renderdatum eerst, andere asset blijft apart',()=>{
  const files=['-','- 2','-2','-3'].map((suffix,i)=>{
    const name='Squad_Of_Police_fhd_2390108'+suffix+'.mp4'
    return {...file,id:String(i),standalone:true,name,path_display:'/PinkFloyd/02_Animals/03 Exports/From Monoliet/'+name,renderedAt:'2026-12-10T10:0'+[0,1,3,2][i]+':00Z'}
  })
  const {posts,versions}=exports.storyCarousel(exports.exportStories(files,[]),{},Date.parse(file.server_modified))
  assert.equal(posts.length,1)
  assert.equal(posts[0].renders.length,1)
  assert.equal(posts[0].renders[0].project,'Pink Floyd: Animals')
  assert.deepEqual(Array.from([...versions.values()][0],r=>r.key),['2','3','1','0'])
  assert.notEqual(exports.renderFamily(files[0].name),exports.renderFamily('Squad_Of_Police_fhd_2390109-.mp4'))
})
test('nieuwste revisie bepaalt de projectvolgorde en staat bovenaan de versies',()=>{
  const newest={...file,name:'v2.mp4',server_modified:'2026-12-12T10:00:00Z'}
  const earlier={...file,id:'earlier',name:'v1.mp4'}
  const other={...file,id:'other',path_display:'/Studio/Ander voorbeeld/Exports/clip.mp4',server_modified:'2026-12-11T09:00:00Z'}
  for(const batch of [[newest,other,earlier,file],[file,earlier,other,newest]]){
    const stories=exports.exportStories(exports.latestExports(batch),[project,{...project,itemId:'b',project:'Ander voorbeeld'}])
    const posts=exports.projectPosts(stories,Date.parse(newest.server_modified))
    assert.deepEqual(Array.from(posts,p=>p.renders[0].itemId),['a','b'])
    assert.deepEqual(Array.from(posts[0].renders,r=>r.title),['v2.mp4','v1.mp4'])
  }
})
test('Hearst: 15 bestanden worden drie video’s met eigen versies, ook bij identieke datums',()=>{
  const make=(folder,title,time)=>({...file,id:title,name:title,server_modified:time,
    path_display:'/Explainer.nl/04 Hearst 3x casevideos/03 Exports/'+folder+'/'+title})
  const batch=[make('Nat Geo','NatGeo x Google Pixel_V001.mp4','2026-12-11T07:22:20Z')]
  for(let i=5;i<=11;i++){
    batch.push(make('Cosmo','Cosmo - EXTRA Gum v'+String(i).padStart(2,'0')+'.mp4','2026-12-01T07:23:08Z'))
    batch.push(make('ELLE','ELLE - Philips Lumea v'+String(i).padStart(2,'0')+'.mp4','2026-12-01T07:23:47Z'))
  }
  const stories=exports.exportStories(batch,[{...project,project:'Hearst – 3 casevideo’s'}])
  const now=Date.parse('2026-12-12T12:00:00Z')
  const {posts,versions}=exports.storyCarousel(stories,{},now)
  assert.deepEqual(Array.from(posts[0].renders,r=>r.title),[batch[0].name,'ELLE - Philips Lumea v11.mp4','Cosmo - EXTRA Gum v11.mp4'])
  const id=exports.videoKey(posts[0].renders[1])
  assert.deepEqual(Array.from(versions.get(id),r=>exports.shortRenderLabel(r.title)),['v11','v10','v09','v08','v07','v06','v05'])
  const hidden={[id]:now}
  assert.equal(exports.storyCarousel(stories,hidden,now).posts[0].renders.length,2)
  const next={...posts[0].renders[1],key:'new',fileId:'new',title:'ELLE - Philips Lumea v12.mp4',attached:now+1}
  const after=exports.storyCarousel([...stories,next],hidden,now+1)
  assert.equal(after.posts[0].renders[0],next)
  assert.equal(after.versions.get(id).length,1)
})
test('recente echte export in geneste exportmap hoort bij het unieke planningitem',()=>{
  const [s]=exports.exportStories([file],[project])
  assert.equal(s.itemId,'a'); assert.equal(s.attached,Date.parse(file.server_modified)); assert.equal(s.title,'v01.mp4')
  assert.equal(s.fileId,file.id); assert.equal(s.preview,'')
})
test('geen onzekere toeschrijving, bronbestanden of oude exportmappen',()=>{
  assert.equal(exports.exportStories([file],[project,{...project,itemId:'b'}]).length,0)
  for (const dir of ['Footage','03 Exports/old','Proxies/Exports']) assert.equal(exports.exportStories([{...file,path_display:file.path_display.replace('03 Exports',dir)}],[project]).length,0)
})
test('gekoppelde previews accepteren alleen Dropbox-bestanden en behouden de toegangssleutel',()=>{
  for(const u of ['https://dropbox.com.bad.example/s/a/b.mp4','https://dropbox.com/scl/fo/key/folder.mp4','http://dropbox.com/s/a/b.mp4','https://dropbox.com/s/a/doc.pdf']) assert.equal(exports.dropboxRender(u),null)
  assert.equal(exports.dropboxRender('https://www.dropbox.com/scl/fi/abc/test.MOV?rlkey=x&dl=0'),null)
  const m=exports.dropboxRender('https://www.dropbox.com/scl/fi/abc/test.mp4?rlkey=x&dl=0')
  assert.equal(m.kind,'video'); assert.match(m.preview,/rlkey=x&raw=1/)
})

test('bundelt voor de limiet en slaat MOV over zonder de MP4 te verdringen',()=>{
  const [base] = exports.exportStories([file],[project])
  const renders = Array.from({length:18},(_,i)=>({...base, key:'v'+i,fileId:'id:'+i,title:'v'+i+'.mp4',attached:i+1}))
  const master = {...base,key:'master',fileId:'id:master',title:'master.mov',attached:24}
  const posts = exports.projectPosts([...renders,master,renders[0],{...renders[0],board:'ander'}],25)
  assert.equal(posts.length,2)
  assert.equal(posts[0].renders.length,18)
  assert.equal(posts[0].renders[0].title,'v17.mp4')
  assert.equal(exports.exportStories([{...file,name:'v2.MOV'}],[project]).length,0)
  const clips=exports.storyCarousel([{...master,title:'cut v2.MOV'},{...renders[0],title:'cut v1.mp4'}],{},25)
  assert.equal(clips.posts[0].renders[0].title,'cut v1.mp4')
  assert.equal([...clips.versions.values()].flat().length,1)
  assert.equal(posts[1].renders[0].board,'ander')
})
test('nieuwste eerst, ook bij portret; grens van 30 dagen geldt ook voor gelinkte renders',()=>{
  const [base]=exports.exportStories([file],[project])
  const now=Date.now(), cutoff=now-30*86400000
  const stories=[cutoff-1,cutoff,now,0].map((attached,i)=>({...base,attached,fileId:undefined,preview:String(i),widescreen:i!==2}))
  const [post]=exports.projectPosts(stories,now)
  assert.deepEqual(Array.from(post.renders,r=>r.attached),[now,cutoff])
})
test('projectmap bepaalt item, geen match op alleen klant of misleidende bestandsnaam',()=>{
  const match=(path,names)=>exports.exportStories([{...file,path_display:path}],names.map((name,i)=>({...project,itemId:String(i),project:name})))[0]?.project
  assert.equal(match('/Medialogica/Marineland Antibes/Exports/Rewind Youtube restyle.mp4',['Medialogica Dolfinarium Marineland','Medialogica Rewind Youtube restyle']),'Medialogica Dolfinarium Marineland')
  assert.equal(match('/Medialogica/Onbekend/Exports/a.mp4',['Medialogica']),undefined)
  const kerst='/UvNL/Hey U (Q&A)/S02/S02E06 Kerst/03 Exports/Kerst-v1.mp4'
  assert.equal(match(kerst,['HEY U S02 E06 (God/geloof)']),undefined)
  assert.equal(match(kerst,['HEY U S02 E06 (God/geloof)','HEY U S02 E06 (Kerst)']),'HEY U S02 E06 (Kerst)')
  const shows=['UvNL S05 E10 Mensen','UvVL S05 E10 Mensen','UvNL S05 E11 Mensen']
  assert.equal(match('/UvNL/S5_E10_Mensen/03 Exports/v1.mp4',shows),shows[0])
  assert.equal(match('/UvNL/S5_E10_Mensen/03 Exports/S05E11.mp4',shows),undefined)
  assert.equal(exports.exportStories([{...file,matchedProject:'wrong'}],[project]).length,0)
})

test('een carrousel opent met de nieuwste export en bewaart de laatste versie per video',()=>{
  const clip=(name,hour)=>({...file,id:name,name,path_display:file.path_display.replace('v01.mp4',name),
    renderedAt:'2026-12-10T'+hour+':00:00Z'})
  const batch=[clip('Intro v1.mp4',10),clip('Outro v2.mp4',11),clip('Intro v2.mp4',12),clip('Outro v1.mp4',10)]
  for(const files of [batch,[...batch].reverse()]){
    const {posts,versions}=exports.storyCarousel(exports.exportStories(files,[project]),{},Date.parse(file.server_modified))
    assert.equal(posts.length,1)
    assert.deepEqual(Array.from(posts[0].renders,r=>r.title),['Intro v2.mp4','Outro v2.mp4'])
    for(const video of posts[0].renders)assert.equal(versions.get(exports.videoKey(video)).length,2)
  }
})

test('datum per render volgt de gekozen versie met herkenbare Dropbox-terugval',()=>{
  const renderedAt='2026-12-10T11:00:00Z'
  for(const extra of [{},{standalone:true},{standalone:true,matchedProject:JSON.stringify([project.board,project.itemId])}]){
    const [render]=exports.exportStories([{...file,...extra,renderedAt}],[project])
    assert.equal(render.attached,Date.parse(renderedAt))
    assert.ok(!render.usedDropboxDate)
    for(const missing of [undefined,null,'','invalid']){
      const [fallback]=exports.exportStories([{...file,...extra,renderedAt:missing}],[project])
      assert.equal(fallback.attached,Date.parse(file.server_modified))
      assert.equal(fallback.usedDropboxDate,true)
    }
  }
})
