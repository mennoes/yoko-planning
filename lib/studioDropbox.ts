import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { supabaseAdmin } from './supabaseAdmin'
import { folderVersions, recentExports } from './dropboxStoriesClient'
import { exportStories, type ExportFile, type StudioProject } from './renderStories'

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
    /\.(mp4|mov|webm|m4v|png|jpe?g|webp|gif|avif)$/i.test(f.name) &&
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

let access:{revision:string;token:string;until:number}|undefined
async function getAccess(c:Connection):Promise<string>{
  if(access?.revision===c.revision && access.until>Date.now())return access.token
  const t=await oauth({grant_type:'refresh_token',refresh_token:c.refresh})
  access={revision:c.revision,token:t.access_token,until:Date.now()+1000*(t.expires_in-120)}
  return access.token
}
let cached:{revision:string;until:number;files:Promise<ExportFile[]>}|undefined
async function load(c:Connection){
  const token=await getAccess(c)
  const folders=[...c.folders]
  const files:ExportFile[]=[]
  const signal=AbortSignal.timeout(45000)
  let succeeded=0
  await Promise.all(Array.from({length:Math.min(5,folders.length)},async()=>{
    while(folders.length){
      const path=folders.shift()!
      try{
        const results=await folderVersions(token,{path_display:path+'/',name:'',id:'',server_modified:''},signal)
        files.push(...results.filter(f=>allowed(f,c.folders)))
        succeeded++
      }catch{if(signal.aborted)throw Error('timeout')}
    }
  }))
  if(!succeeded)throw Error('folders')
  return files
}
export async function catalog(c:Connection){
  if(!cached || cached.revision!==c.revision || cached.until<Date.now()){
    const files=load(c)
    cached={revision:c.revision,until:Date.now()+120000,files}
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
  return !!c.automaticSince && Date.parse(f.server_modified)>=Math.max(c.automaticSince,Date.now()-90*86400000)
    && allowed(f,[dir]) && !c.folders.includes(dir) && !excluded.test(f.path_display)
    && (c.allDropbox || roots(c).some(root=>dir.startsWith(root+'/')))
    && /^\/[^/]+\/(?:[^/]+\/)*(?:\d+[\s._-]*)?(?:exports?|renders?|outputs?)(?:\/[^/]+)*$/i.test(dir)
}
async function scan(c:Connection){
  const token=await getAccess(c)
  const [files,projects]=await Promise.all([recentExports(token,AbortSignal.timeout(40000)),plannerProjects()])
  const candidates=files.filter(f=>eligible(c,f))
  // Require the project folder itself to match, not just a generic filename.
  const folderMatches=new Map(exportStories(candidates.map(f=>({...f,name:'_.mp4',path_display:folderOf(f.path_display)+'/_.mp4'})),projects)
    .map(s=>[s.fileId,s.itemId]))
  const matches=new Set(exportStories(candidates,projects).filter(s=>folderMatches.get(s.fileId)===s.itemId).map(s=>s.fileId))
  return candidates.filter(f=>matches.has(f.id)).map(f=>playable(c,f))
}
export function playable(c:Connection,file:ExportFile){
  return {...file,proof:seal({file,revision:c.revision,expires:Date.now()+3600000},'export')}
}
let discovery:{revision:string;until:number;files:ReturnType<typeof scan>}|undefined
export async function discover(c:Connection){
  if(!c.automaticSince)return []
  if(!discovery || discovery.revision!==c.revision || discovery.until<=Date.now()){
    const files=scan(c)
    discovery={revision:c.revision,until:Date.now()+240000,files}
    files.catch(()=>{if(discovery?.files===files)discovery=undefined})
  }
  return discovery.files
}
export function verified(c:Connection,id:string,proof:string){
  try{
    const p=unseal<{file:ExportFile;revision:string;expires:number}>(proof,'export')
    if(p.revision===c.revision && p.expires>Date.now() && p.file.id===id &&
      (allowed(p.file,c.folders) || eligible(c,p.file)))return p.file
  }catch{return undefined}
}

export async function temporaryLink(c:Connection,file:ExportFile,signal:AbortSignal){
  const id=file.id
  const token=await getAccess(c)
  const r=await fetch('https://api.dropboxapi.com/2/files/get_temporary_link',{method:'POST',signal,cache:'no-store',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({path:id})})
  if(!r.ok)throw Error('preview')
  const {metadata,link}=await r.json()
  if(metadata?.id!==id || metadata.path_display!==file.path_display || !link ||
    !(allowed(metadata,c.folders) || (metadata.server_modified===file.server_modified && eligible(c,metadata))))throw Error('moved')
  return link as string
}
