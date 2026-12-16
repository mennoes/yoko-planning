import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { supabaseAdmin } from './supabaseAdmin'
import { readMovieDate } from './renderDate'
import { nextStoryRefresh } from './storySchedule'
import { folderVersions, recentExports, latestCursor, changesSince, type DropboxChange } from './dropboxStoriesClient'
import { storyLifetime, exportStories, projectFolder, storyCarousel, videoKey, type ExportFile, type StudioProject } from './renderStories'

const bucket = 'studio-stories-private'
const filename = 'connection.bin'
const clientId = process.env.NEXT_PUBLIC_DROPBOX_STORIES_APP_KEY
type Connection = { refresh:string; folders:string[]; revision:string; automaticSince?:number; allDropbox?:boolean }
type Pending = Connection & { actor:string; expires:number }
function key(){
  const k=Buffer.from(process.env.STUDIO_STORIES_KEY?.trim() || '', 'hex')
  if(k.length!==32) throw Error('configuration')
  return k
}
export function seal(value:unknown, purpose:string){
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key(),iv)
  cipher.setAAD(Buffer.from(purpose))
  return Buffer.concat([iv,cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]).toString('base64url')
}
export function unseal<T>(value:string,purpose:string):T{
  const bytes=Buffer.from(value,'base64url')
  const decipher=createDecipheriv('aes-256-gcm',key(),bytes.subarray(0,12))
  decipher.setAAD(Buffer.from(purpose))
  decipher.setAuthTag(bytes.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString())
}

export async function readConnection(){
  const storage=supabaseAdmin!.storage
  const {data,error}=await storage.from(bucket).download(filename)
  if(error){
    const {data:buckets,error:listError}=await storage.listBuckets()
    if(listError) throw listError
    if(!buckets.some(b=>b.name===bucket)) return null
    const list=await storage.from(bucket).list('',{search:filename})
    if(!list.error && !list.data.length) return null
    throw error
  }
  return unseal<Connection>(await data.text(),'connection')
}
export async function saveConnection(connection:Connection){
  // Verify offline access and folder visibility before replacing a working connection.
  await catalog(connection)
  const storage=supabaseAdmin!.storage
  const {data,error}=await storage.listBuckets()
  if(error) throw error
  const existing=data.find(b=>b.name===bucket)
  if(existing?.public) throw Error('bucket')
  if(!existing){
    const created=await storage.createBucket(bucket,{public:false})
    if(created.error)throw created.error
  }
  const upload=await storage.from(bucket).upload(filename,Buffer.from(seal(connection,'connection')),{upsert:true,contentType:'application/octet-stream',cacheControl:'0'})
  if(upload.error)throw upload.error
}
async function oauth(fields:Record<string,string>){
  if(!clientId) throw Error('configuration')
  const r=await fetch('https://api.dropboxapi.com/oauth2/token',{method:'POST',cache:'no-store',
    body:new URLSearchParams({...fields,client_id:clientId})})
  if(!r.ok)throw Error('oauth')
  const token=await r.json()
  if(!token.access_token)throw Error('oauth')
  return token
}
export const folderOf=(path:string)=>path.slice(0,path.lastIndexOf('/'))
export function allowed(f:ExportFile,folders:string[]){
  return !!f?.path_display && !!f.id && !!f.name && f.path_display.endsWith('/'+f.name) &&
    /\.(mp4|webm|m4v|png|jpe?g|webp|gif|avif)$/i.test(f.name) &&
    folders.includes(folderOf(f.path_display)) && Number.isFinite(Date.parse(f.server_modified))
}

async function plannerProjects(){
  const projects:StudioProject[]=[]
  for(let offset=0;;offset+=500){
    const {data,error}=await supabaseAdmin!.from('board_items').select('id,board_id,name,source')
      .is('deleted_at',null).order('id').range(offset,offset+499)
    if(error)throw error
    for(const row of data)if(row.name && row.source!=='google')projects.push({
      board:row.board_id,itemId:row.id,project:row.name,owners:[],done:false})
    if(data.length<500)return projects
  }
}
export async function prepare(actor:string,code:string,verifier:string,signal:AbortSignal){
  const token=await oauth({grant_type:'authorization_code',code,code_verifier:verifier,
    redirect_uri:'https://yoko-planning.vercel.app/dropbox/stories'})
  if(!token.refresh_token)throw Error('offline')
  const [files,projects]=await Promise.all([recentExports(token.access_token,signal),plannerProjects()])
  const matching=new Set(exportStories(files,projects).map(s=>s.fileId))
  const folders=[...new Set(files.filter(f=>matching.has(f.id)).map(f=>folderOf(f.path_display)))].sort()
  const pending:Pending={actor,expires:Date.now()+900000,refresh:token.refresh_token,folders,revision:randomBytes(16).toString('hex')}
  return {folders,ticket:seal(pending,'pending')}
}
export function activate(actor:string,ticket:string,selection:string[]):Connection{
  const p=unseal<Pending>(ticket,'pending')
  if(p.actor!==actor || p.expires<=Date.now() || !Array.isArray(selection) || !selection.length ||
    selection.some(f=>!p.folders.includes(f)))throw Error('selection')
  return {refresh:p.refresh,folders:[...new Set(selection)],revision:p.revision}
}

let access:{revision:string;token:Promise<string>;until:number}|undefined
async function getAccess(c:Connection):Promise<string>{
  if(access?.revision===c.revision && access.until>Date.now())return access.token
  const token=oauth({grant_type:'refresh_token',refresh_token:c.refresh}).then(t=>{
    if(access?.token===token)access.until=Date.now()+1000*(t.expires_in-120)
    return t.access_token as string
  })
  access={revision:c.revision,token,until:Date.now()+30000}
  token.catch(()=>{if(access?.token===token)access=undefined})
  return token
}

// Start the private Dropbox handshake while the approved list is loading.
// No file request or temporary URL is issued until playback is authorized.
export function preparePlayback(c:Connection){
  void getAccess(c).catch(()=>{}) // A failed warmup must not block Home.
}
let cached:{revision:string;until:number;files:Promise<ExportFile[]>}|undefined
async function selectedFiles(c:Connection,token:string,signal:AbortSignal){
  const folders=[...c.folders]
  const files:ExportFile[]=[]
  let succeeded=0
  await Promise.all(Array.from({length:Math.min(5,folders.length)},async()=>{
    while(folders.length){
      const path=folders.shift()!
      try{
        const results=await folderVersions(token,{path_display:path+'/',name:'',id:'',server_modified:''},signal)
        files.push(...results.filter(f=>allowed(f,c.folders)))
        succeeded++
      }catch(error){
        if(signal.aborted)throw Error('timeout')
        if(c.automaticSince && error instanceof Error && error.message==='folder-missing')succeeded++
      }
    }
  }))
  if(!succeeded && !c.automaticSince)throw Error('folders')
  return {files,complete:succeeded===c.folders.length}
}
async function load(c:Connection){
  const files=(await indexed(c)).filter(f=>allowed(f,c.folders))
  const since=c.automaticSince
  if(!since)return files
  // Do not leak new unmatched filenames through the older manual feed,
  // versions or id-only stream endpoints. Approved extras travel via discover.
  const incoming=await respectSkips(c,files.filter(f=>!excluded.test(f.path_display) && !approvedSeries(f)))
  const matches=new Map(exportStories(incoming,await plannerProjects()).map(s=>[s.fileId,JSON.stringify([s.board,s.itemId])]))
  return incoming.filter(f=>matches.has(f.id) || (!f.rev && Date.parse(f.server_modified)<since))
    .map(f=>({...f,matchedProject:matches.get(f.id)}))
}
export async function catalog(c:Connection){
  if(!cached || cached.revision!==c.revision || cached.until<=Date.now()){
    const files=load(c)
    cached={revision:c.revision,until:Math.min(nextStoryRefresh(),Date.now()+120000),files}
    files.catch(()=>{if(cached?.files===files)cached=undefined})
  }
  return cached.files
}
export function roots(c:Connection){
  return [...new Set(c.folders.filter(p=>p.split('/').length>=3).map(p=>'/'+p.split('/')[1]))].sort()
}
export function automatic(c:Connection,enabled:boolean,allDropbox=false):Connection{
  const since=allDropbox===!!c.allDropbox?c.automaticSince:undefined
  return {...c, revision:randomBytes(16).toString('hex'), allDropbox:enabled && allDropbox, automaticSince:enabled?(since??Date.now()):undefined}
}

const excluded=/(?:^|[\s._/-])(?:priv[eé]|private|personal|vertrouwelijk|confidential|nda|internal|intern|archive|archief|oud|old|tests?|drafts?|concepten?|wip|proxies|proxy|cache|footage|assets|aangeleverd|raw|autosave)(?:$|[\s._/-])/i
function eligible(c:Connection,f:ExportFile){
  const dir=folderOf(f.path_display)
  // automaticSince records opt-in; newly discovered folders use the same rolling window as Home.
  return !!c.automaticSince && Date.parse(f.server_modified)>=Date.now()-storyLifetime
    && allowed(f,[dir]) && !excluded.test(f.path_display)
    && (c.allDropbox || roots(c).some(root=>dir.startsWith(root+'/')))
    && /^\/[^/]+\/(?:[^/]+\/)*(?:\d+[\s._-]*)?(?:exports?|renders?|outputs?)(?:\/[^/]+)*$/i.test(dir)
}
type Index = {cursors:string[];files:ExportFile[];refreshAt?:number}
function retain(c:Connection,f:ExportFile){
  return Date.parse(f.server_modified)>=Date.now()-storyLifetime && (allowed(f,c.folders)||eligible(c,f))
}
function applyChange(c:Connection,files:Map<string,ExportFile>,entry:DropboxChange){
  const path=entry.path_lower
  if(!path)throw Error('missing path')
  if(entry['.tag']==='deleted'){
    for(const key of files.keys())if(key===path || key.startsWith(path+'/'))files.delete(key)
    return
  }
  if(entry['.tag']!=='file')return
  const {id,name,path_display,server_modified,rev}=entry
  if(!id || !name || !path_display || !server_modified)throw Error('incomplete file')
  files.delete(path)
  const file={id,name,path_display,server_modified,rev,renderedAt:entry.media_info?.metadata?.time_taken}
  if(retain(c,file))files.set(path,file)
}

async function refreshIndex(c:Connection){
  const refreshAt=nextStoryRefresh()
  const signal=AbortSignal.timeout(45000)
  const store=supabaseAdmin!.storage.from(bucket)
  const path='recent-exports.bin'
  const purpose='recent-exports:'+c.revision
  const scopes=c.automaticSince ? (c.allDropbox ? [''] : roots(c)) : c.folders
  let state:Index|undefined
  try{
    const {data}=await store.download(path)
    if(data)state=unseal<Index>(await data.text(),purpose)
  }catch{ /* Different connection or unavailable cache: bootstrap again. */ }
  const current=(index:Index)=>index.files.filter(f=>retain(c,f) && (!f.renderedAt || Date.parse(f.renderedAt)>=Date.now()-storyLifetime))
  if(state?.refreshAt===refreshAt)return current(state)
  const token=await getAccess(c)
  async function seed(){
    // Take the cursor first so changes during the initial listing are replayed.
    const cursors=await Promise.all(scopes.map(root=>latestCursor(token,root,!!c.automaticSince,signal))).catch(()=>[])
    const [selected,recent]=await Promise.all([
      selectedFiles(c,token,signal),
      c.automaticSince ? recentExports(token,signal) : [],
    ])
    const files=[...recent.filter(f=>eligible(c,f) && !c.folders.includes(folderOf(f.path_display))),...selected.files]
    return {cursors:selected.complete?cursors:[],files:files.filter(f=>retain(c,f))}
  }
  async function advance(base:Index){
    const files=new Map(base.files.filter(f=>retain(c,f)).map(f=>[f.path_display.toLowerCase(),{...f}]))
    const cursors=await Promise.all(base.cursors.map(async cursor=>{
      for(;;){
        const page=await changesSince(token,cursor,signal)
        if(!page.cursor || typeof page.has_more!=='boolean')throw Error('incomplete page')
        for(const entry of page.entries)applyChange(c,files,entry)
        cursor=page.cursor
        if(!page.has_more)break
      }
      return cursor
    }))
    return {cursors,files:[...files.values()].sort((a,b)=>Date.parse(b.server_modified)-Date.parse(a.server_modified))}
  }
  let next:Index
  try{
    next=await advance(state??await seed())
  }catch(error){
    if(!(error instanceof Error) || !['cursor-reset','folder-missing'].includes(error.message))throw error
    next=await advance(await seed())
  }
  // Existing checkpoints may lack dates. Backfill in bounded batches; never
  // block the entire feed on one unreadable or offline revision.
  const pending=next.files.filter(f=>f.renderedAt===undefined && f.rev && /\.(mp4|m4v)$/i.test(f.name)).slice(0,40)
  const budget=AbortSignal.timeout(8000)
  await Promise.all(Array.from({length:Math.min(5,pending.length)},async()=>{
    while(pending.length && !budget.aborted && !signal.aborted){
      const file=pending.shift()!
      try{file.renderedAt=await readMovieDate(token,file.rev!,AbortSignal.any([signal,budget]))}
      catch{ /* transient failure: recheck on a later refresh */ }
    }
  }))
  // Persist the filtered metadata and cursors together, never a partial page.
  next.refreshAt=refreshAt
  if(next.cursors.length && JSON.stringify(next)!==JSON.stringify(state)){
    const {error}=await store.upload(path,Buffer.from(seal(next,purpose)),{upsert:true,contentType:'application/octet-stream',cacheControl:'0'})
    if(error)console.warn('Dropbox Stories: controlepunt niet opgeslagen')
  }
  return current(next)
}
let indexCache:{revision:string;until:number;files:Promise<ExportFile[]>}|undefined
function indexed(c:Connection){
  if(!indexCache || indexCache.revision!==c.revision || indexCache.until<=Date.now()){
    const files=refreshIndex(c)
    indexCache={revision:c.revision,until:Math.min(nextStoryRefresh(),Date.now()+120000),files}
    files.catch(()=>{if(indexCache?.files===files)indexCache=undefined})
  }
  return indexCache.files
}
// Explicitly approved delivery locations, not the entire client's Dropbox.
function approvedSeries(file:ExportFile){
  if(/^\/Booking\/03 Build\/03 Exports(?:\/Edit person)?$/i.test(folderOf(file.path_display))
    && /\.(?:mp4|m4v|webm)$/i.test(file.name))return 'Booking Skills Academy'
}
async function plannerGroups(){
  const groups:NonNullable<ExportFile['matchedGroup']>[]=[]
  for(let offset=0;;offset+=500){
    const {data,error}=await supabaseAdmin!.from('board_groups').select('id,board_id,name')
      .is('deleted_at',null).order('id').range(offset,offset+499)
    if(error)throw error
    for(const row of data)if(row.name)groups.push({board:row.board_id,id:row.id,name:row.name})
    if(data.length<500)return groups
  }
}
async function scan(c:Connection){
  const [files,projects,groups]=await Promise.all([indexed(c),plannerProjects(),plannerGroups()])
  const candidates=await respectSkips(c,files.filter(f=>eligible(c,f)))
  const matches=new Map(exportStories(candidates.filter(f=>!approvedSeries(f)),projects).map(s=>[s.fileId,JSON.stringify([s.board,s.itemId])]))
  const matched=candidates.filter(f=>matches.has(f.id) && !c.folders.includes(folderOf(f.path_display)))
    .map(f=>playable(c,{...f,matchedProject:matches.get(f.id)}))
  const unmatched=candidates.filter(f=>!matches.has(f.id) && f.rev && f.renderedAt &&
    Date.parse(f.renderedAt)>=Date.now()-storyLifetime && Date.parse(f.renderedAt)<=Date.now()+300000)
    .sort((a,b)=>Date.parse(b.renderedAt!)-Date.parse(a.renderedAt!))
  return {matched,unmatched,projects,groups}
}
export function playable(c:Connection,file:ExportFile){
  return {...file,proof:seal({file,revision:c.revision,expires:Date.now()+3600000},'export')}
}
let discovery:{revision:string;until:number;files:ReturnType<typeof scan>}|undefined
async function scanned(c:Connection){
  if(!c.automaticSince)return {matched:[],unmatched:[],projects:[],groups:[]}
  if(!discovery || discovery.revision!==c.revision || discovery.until<=Date.now()){
    const files=scan(c)
    discovery={revision:c.revision,until:Math.min(nextStoryRefresh(),Date.now()+240000),files}
    files.catch(()=>{if(discovery?.files===files)discovery=undefined})
  }
  return discovery.files
}

// Keep decisions separate from the Dropbox credentials. A marker authorizes
// exactly one revision at one path, never a folder or a future replacement.
function marker(c:Connection,f:ExportFile,action:'review'|'show'|'skip'){
  return createHmac('sha256',key()).update(JSON.stringify([action,c.revision,f.id,f.rev,f.path_display,f.server_modified])).digest('hex')
}
async function markerNames(prefix:string){
  const names=new Set<string>()
  for(let offset=0;;offset+=500){
    const {data,error}=await supabaseAdmin!.storage.from(bucket).list(prefix,
      {limit:500,offset,sortBy:{column:'name',order:'asc'}})
    if(error)throw error
    for(const entry of data)names.add(entry.name)
    if(data.length<500)return names
  }
}
const decisions=(c:Connection)=>markerNames('reviews/'+c.revision)
// A stronger folder match must not override a decision on this exact revision.
async function respectSkips(c:Connection, files:ExportFile[]){
  if(!files.some(f=>f.rev))return files
  const seen=await decisions(c)
  return files.filter(f=>!f.rev || !seen.has(marker(c,f,'skip')))
}
const personalHides=(userId:string)=>'dismissed-videos/'+userId
export async function hiddenVideos(userId?:string){
  const hidden:Record<string,number>={}
  // Keep old studio-wide removals private. New dismissals only affect the signed-in viewer.
  const lists=await Promise.all(['hidden-videos',...(userId?[personalHides(userId)]:[])].map(markerNames))
  for(const list of lists)for(const name of list){
    if(!/^[a-f0-9]{16}-\d{13}$/.test(name))continue
    const [id,time]=name.split('-')
    if(Number(time)>=Date.now()-storyLifetime)hidden[id]=Math.max(hidden[id]??0,Number(time))
  }
  return hidden
}
export async function hideVideo(id:string,userId:string){
  const until=Date.now()
  const {error}=await supabaseAdmin!.storage.from(bucket).upload(personalHides(userId)+'/'+id+'-'+until,
    Buffer.from('1'),{upsert:false,contentType:'application/octet-stream'})
  if(error)throw error
  return until
}
const projectId=(p:StudioProject)=>JSON.stringify([p.board,p.itemId])
const projectHash=(id:string)=>createHmac('sha256',key()).update('project:'+id).digest('hex')
async function classified(c:Connection){
  const {matched,unmatched,projects,groups}=await scanned(c)
  const seen=unmatched.length?await decisions(c):new Set<string>()
  const links=new Map<string,string>()
  for(const name of seen){
    const [show,target]=name.split('.')
    if(target)links.set(show,target)
  }
  const ids=new Map(links.size?projects.map(p=>[projectHash(projectId(p)),projectId(p)] as const):[])
  const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,'')
  const titles=new Map<string,string|null>()
  for(const p of projects){
    const title=normalize(p.project)
    titles.set(title,titles.has(title)?null:projectId(p))
  }
  const rows=unmatched.filter(f=>!seen.has(marker(c,f,'skip'))).map(file=>{
    const show=marker(c,file,'show')
    const target=links.get(show)
    const seriesTitle=approvedSeries(file)
    const shared=!!seriesTitle || seen.has(show) || !!target
    // A folder title can organize an approved clip, never authorize a new one.
    const folder=projectFolder(file.path_display)
    const title=seriesTitle || (folder?.specific?folder.title:undefined)
    // Booking is delivered via Itorium (internal board id: dienjaar).
    // Resolve only shared files; never use a group to grant playback access.
    const booking=seriesTitle==='Booking Skills Academy'
    const matchedProject=target?ids.get(target):shared && title && !booking?titles.get(normalize(title)) ?? undefined:undefined
    const candidates=shared && !target && !matchedProject && title ? groups.filter(g=>
      booking ? g.board==='dienjaar' && normalize(g.name)==='skillsacademy' :
        normalize(g.name)===normalize(title) && !titles.has(normalize(title))) : []
    const matchedGroup=candidates.length===1?candidates[0]:undefined
    return {file,shared,matchedProject,matchedGroup,seriesTitle,loose:target==='loose'}
  })
  return {matched,rows}
}
export async function discover(c:Connection){
  const {matched,rows}=await classified(c)
  return [...matched,...rows.filter(r=>r.shared).map(({file,seriesTitle,matchedProject,matchedGroup})=>
    playable(c,{...file,standalone:true,seriesTitle,matchedProject,matchedGroup}))]
}
// Folder hints are private context for the reviewer, never permission to publish.
function reviewContext(path:string){
  const parts=folderOf(path).split('/').filter(Boolean).map(s=>s.replace(/^\d+[\s._-]+/,''))
  const boundary=parts.findIndex(s=>/^(?:exports?|renders?|outputs?)$/i.test(s))
  const meaningful=parts.slice(0,boundary).filter(s=>! /^(?:build|projecten|projects|klanten|clients|done|productie|production)$/i.test(s))
  return [...new Set([meaningful[0],meaningful.at(-1)].filter(Boolean))].join(' · ')
}
async function pendingReviews(c:Connection,includeShared=false){
  const {rows,matched}=await classified(c)
  const hidden=includeShared?await hiddenVideos():{}
  const pending=rows.filter(r=>{
    if(!r.shared)return true
    if(!includeShared || r.matchedProject || r.matchedGroup || r.loose)return false
    const [story]=exportStories([{...r.file,standalone:true,seriesTitle:r.seriesTitle}],[])
    return story && story.attached>(hidden[videoKey(story)]??0)
  })
    .map(r=>({...r.file,shared:r.shared}))
  return {pending,alreadyLinked:(key:string,project:string)=>
    matched.some(f=>f.matchedProject===project && marker(c,f,'review')===key) ||
    rows.some(r=>r.shared && r.matchedProject===project && marker(c,r.file,'review')===key)}
}
export async function reviewPreview(c:Connection,key:string,signal:AbortSignal){
  const file=(await pendingReviews(c,true)).pending.find(f=>marker(c,f,'review')===key)
  if(!file || !eligible(c,file))return null
  // Recheck the live path and revision without issuing a team playback proof.
  return temporaryLink(c,{...file,standalone:true},signal)
}
export async function reviewExports(c:Connection,choice?:{key:string;show:boolean;project?:string;removeShared?:boolean},includeShared=false){
  const {pending,alreadyLinked}=await pendingReviews(c,includeShared)
  // Another reviewer or the automatic matcher may have resolved this exact revision.
  if(choice && !(choice.show && choice.project && alreadyLinked(choice.key,choice.project))){
    const f=pending.find(file=>marker(c,file,'review')===choice.key)
    if(!f || !eligible(c,f))return null
    if(!choice.show && !!f.shared!==!!choice.removeShared)return null
    if(choice.project!==undefined){
      if(!choice.show || typeof choice.project!=='string')return null
      if(!(await plannerProjects()).some(p=>projectId(p)===choice.project))return 'missing_project'
    }
    // Keep folder names and project IDs out of storage keys. Permission stays
    // scoped to this file revision, even when the project is later renamed.
    const name=choice.show?marker(c,f,'show')+'.'+(choice.project?projectHash(choice.project):'loose'):marker(c,f,'skip')
    const {error}=await supabaseAdmin!.storage.from(bucket).upload('reviews/'+c.revision+'/'+name,
      Buffer.from('1'),{upsert:false,contentType:'application/octet-stream'})
    if(error)throw error
  }
  return pending.map(f=>({key:marker(c,f,'review'),shared:f.shared,name:f.name,path:f.path_display,modified:f.renderedAt!,suggestion:approvedSeries(f)||reviewContext(f.path_display)}))
    .filter(row=>row.key!==choice?.key)
}
export function verified(c:Connection,id:string,proof:string){
  try{
    const p=unseal<{file:ExportFile;revision:string;expires:number}>(proof,'export')
    if(p.revision===c.revision && p.expires>Date.now() && p.file.id===id &&
      (allowed(p.file,c.folders) || eligible(c,p.file)))return p.file
  }catch{return undefined}
}

// No originals, temporary links, or credentials in the Mac's work queue.
export async function proxyJobs(c:Connection,signal:AbortSignal){
  const [manual,extra,projects,hidden]=await Promise.all([catalog(c),discover(c),plannerProjects(),hiddenVideos()])
  const files=[...manual,...extra]
  const {posts}=storyCarousel(exportStories(files,projects),hidden)
  const sources=posts.flatMap(p=>p.renders).filter(r=>r.kind==='video')
    .map(r=>files.find(f=>f.id===r.fileId)).filter((f):f is ExportFile=>!!f?.rev && /\.(mp4|m4v)$/i.test(f.name))
  const token=await getAccess(c)
  const jobs:{path:string;hash:string;expires:number}[]=[]
  for(let i=0;i<sources.length;i+=5){
    await Promise.all(sources.slice(i,i+5).map(async file=>{
      const response=await fetch('https://api.dropboxapi.com/2/files/get_metadata',{method:'POST',signal,cache:'no-store',
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({path:file.id})})
      if(!response.ok)return
      const m=await response.json()
      if(m.id!==file.id || m.rev!==file.rev || m.path_display!==file.path_display || !/^[a-f0-9]{64}$/.test(m.content_hash))return
      const expires=Date.parse(file.renderedAt || file.server_modified)+storyLifetime
      if(expires>Date.now())jobs.push({path:file.path_display,hash:m.content_hash,expires})
    }))
  }
  return jobs.sort((a,b)=>b.expires-a.expires)
}

export async function temporaryLink(c:Connection,file:ExportFile,signal:AbortSignal){
  const id=file.id
  const token=await getAccess(c)
  const r=await fetch('https://api.dropboxapi.com/2/files/get_temporary_link',{method:'POST',signal,cache:'no-store',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({path:id})})
  if(!r.ok)throw Error('preview')
  const {metadata,link}=await r.json()
  if(metadata?.id!==id || metadata.path_display!==file.path_display || !link ||
    (file.rev && metadata.rev!==file.rev) ||
    (file.standalone && (!file.rev || metadata.rev!==file.rev || !eligible(c,metadata))) ||
    !(allowed(metadata,c.folders) || (metadata.server_modified===file.server_modified && eligible(c,metadata))))throw Error('moved')
  // Always validate the live original first, including its rev and folder.
  if(process.env.STORY_WORKER_SHA256 && /\.(mp4|m4v)$/i.test(file.name) && /^[a-f0-9]{64}$/.test(metadata.content_hash)){
    const path='/Yoko Stories Proxies/'+metadata.content_hash+'.mp4'
    try {
      const preview=await fetch('https://api.dropboxapi.com/2/files/get_temporary_link',{method:'POST',
        signal:AbortSignal.any([signal,AbortSignal.timeout(1200)]),cache:'no-store',
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({path})})
      if(preview.ok){
        const result=await preview.json()
        if(result.metadata?.path_display===path && result.link && result.metadata.size>0 && result.metadata.size<metadata.size)
          return {link:result.link as string,original:link as string}
      }
    } catch { /* Offline Mac, missing proxy or delayed sync: use source. */ }
  }
  return {link:link as string}
}
