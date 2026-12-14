import type { BoardGroup } from './boards'

export const storyTitle = 'Show! Dont tell'

export type RenderStory = {
  usedDropboxDate?: boolean
  matchedGroup?: {board:string; id:string; name:string}
  key: string; board: string; itemId: string; subId?: string; project: string; title: string; standalone?:boolean
  owners: string[]; done: boolean; status?: string; attached: number; kind: 'image' | 'video'; link: string; preview: string; fileId?: string; widescreen?: boolean
}

export type ExportFile = { id: string; name: string; path_display: string; server_modified: string; renderedAt?:string|null; rev?:string; standalone?:boolean; seriesTitle?:string; matchedProject?:string; matchedGroup?:RenderStory['matchedGroup']; dimensions?: {width:number; height:number} }

export function dropboxPath(path:string){
  return 'https://www.dropbox.com/home'+path.split('/').map(encodeURIComponent).join('/')
}

// The nearest explicit format wins: a filename overrides its parent folder.
function widescreen(path:string, dimensions?:ExportFile['dimensions']){
  if(dimensions && dimensions.width>0 && dimensions.height>0)
    return dimensions.width*9===dimensions.height*16
  const match=Array.from(path.matchAll(/(?:^|[^\d])(\d{1,5})\s*[x×:]\s*(\d{1,5})(?!\d)/gi)).pop()
  return match ? Number(match[1])>0 && Number(match[1])*9===Number(match[2])*16 : undefined
}
// Do not mistake aspect ratios (9x16), episode numbers or carousel positions
// for versions. Without an explicit version, use the actual filename.
const versionPattern = /(?:^|[\s._(-])v(?:ersion|ersie)?[\s._-]*(\d+(?:\.\d+)*)(?=$|[\s._)-])/i
export function shortRenderLabel(filename: string) {
  const version = filename.replace(/\.[a-z0-9]+$/i,'').match(versionPattern)
  return version ? 'v' + version[1] : filename
}
function originalFamily(name:string) {
  const stem=name.replace(/\.[a-z0-9]+$/i,'')
  // Numbered copies of the same stock asset, not separate shots or episodes.
  const asset=stem.match(/^(.+[_ -]\d{6,})(?:-\s*\d{0,3}|\s+\(\d+\))?$/)
  if(asset)return 'asset:'+asset[1].toLowerCase()
  return versionPattern.test(stem) ? stem.replace(versionPattern,' ').toLowerCase().replace(/[\s._-]+/g,' ').trim() : null
}
export function renderFamily(name:string) {
  const family=originalFamily(name)
  if(!family || family.startsWith('asset:'))return family
  // Production notes after a version don't identify a separate deliverable.
  // Keep language, format, episode and cut identifiers intact.
  const stem=name.replace(/\.[a-z0-9]+$/i,'')
  const version=versionPattern.exec(stem)
  if(!version || !version.index)return family
  const suffix=stem.slice(version.index+version[0].length).toLowerCase()
    .replace(/[\s._()\-]+/g,' ').trim()
  if(!/^(?:(?:alleen|met|zonder|only|with|without) )?(?:sound ?design|audio ?mix|color ?grade|colour ?grade|grading|final|definitief)$/.test(suffix))return family
  return stem.slice(0,version.index).toLowerCase().replace(/[\s._-]+/g,' ').trim() || family
}
export type StudioProject = { status?: string; board: string; itemId: string; project: string; owners: string[]; done: boolean; start?: string | null; end?: string | null }

export const storyLifetime = 30 * 86400000
// Folder results and the automatic scan can finish in either order.
// Prefer the current revision; at equal timestamps keep the latest feed metadata.
export function latestExports(files:ExportFile[]){
  const byId=new Map<string,ExportFile>()
  for(const file of files){
    const time=Date.parse(file.server_modified)
    if(!Number.isFinite(time))continue
    const previous=byId.get(file.id)
    if(!previous || time>=Date.parse(previous.server_modified))byId.set(file.id,file)
  }
  return [...byId.values()]
}

// A presentation key only, not a permission or a playback credential.
// Avoid putting filenames, paths or private links in storage object names.
export function videoKey(s:RenderStory,family=renderFamily(s.title)){
  const folder=s.fileId?s.link.slice(0,s.link.lastIndexOf('/')):s.subId
  const identity=JSON.stringify([s.board,s.standalone?null:s.itemId,s.kind,folder,
    family===null || s.kind!=='video'?s.key:family])
  let a=2166136261,b=5381
  for(let i=0;i<identity.length;i++){
    const c=identity.charCodeAt(i)
    a=Math.imul(a^c,16777619)
    b=Math.imul(b,33)^c
  }
  return [a,b].map(n=>(n>>>0).toString(16).padStart(8,'0')).join('')
}

export function storyCarousel(stories:RenderStory[],hidden:Record<string,number>,now=Date.now()){
  const versions=new Map<string,RenderStory[]>()
  for(const s of stories){
    if(/\.mov$/i.test(s.title))continue
    const id=videoKey(s)
    const previous=originalFamily(s.title)
    const oldKey=previous?.startsWith('asset:')?videoKey({...s,board:'studio-exports',standalone:true},null):videoKey(s,previous)
    if(s.attached<=Math.max(hidden[id]??0,hidden[oldKey]??0,0) || s.attached<now-storyLifetime)continue
    const group=versions.get(id)??[]
    if(!group.some(v=>v.key===s.key))group.push(s)
    versions.set(id,group)
  }
  const latest=Array.from(versions.values(),group=>{
    group.sort((a,b)=>b.attached-a.attached ||
      shortRenderLabel(b.title).localeCompare(shortRenderLabel(a.title),'en',{numeric:true}))
    return group[0]
  })
  return {posts:projectPosts(latest,now),versions}
}

export function projectPosts(stories: RenderStory[], now=Date.now()) {
  const groups = new Map<string, { key: string; renders: RenderStory[]; seen: Set<string> }>()
  const recent = stories.filter(s=>s.attached>0 && s.attached>=now-storyLifetime && !/\.mov$/i.test(s.title))
  for (const story of recent.sort((a,b) => b.attached - a.attached ||
    Number(!!b.widescreen)-Number(!!a.widescreen) ||
    a.key.localeCompare(b.key))) {
    const key = JSON.stringify([story.board, story.itemId])
    const group = groups.get(key) ?? { key, renders: [], seen: new Set<string>() }
    const file = story.fileId || story.preview
    if (group.seen.has(file)) continue
    group.renders.push(story)
    group.seen.add(file)
    groups.set(key, group)
  }
  return [...groups.values()].slice(0,40).map(({key,renders})=>({key,renders}))
}
const words = (s:string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  .replace(/([a-z])['’‘ʼ](?=[a-z])/g,'$1')
  .replace(/\bcase[\s_-]*videos?\b/g,'casevideos')
  .replace(/[^a-z0-9]+/g,' ').replace(/\bs0*(\d+) *e0*(\d+)\b/g,'s$1e$2')
  .replace(/\bhey u\b/g,'heyu').trim().split(/\s+/)
const episode = /^s\d+e\d+$/
const series = new Set(['uvnl','uvvl','heyu'])
const generic = new Set('animatie animaties animation graphics ontwerp productie project projecten video videos casevideos edit versie final output export exports render renders voor van met een het the and studio'.split(' '))

export function projectFolder(path:string){
  const parts=path.split('/').filter(Boolean)
  const boundary=parts.findIndex(p=>/^(?:\d+[\s._-]*)?(?:exports?|renders?|outputs?)$/i.test(p))
  if(boundary<1)return
  const folders=parts.slice(0,boundary)
  const clean=(s:string)=>s.replace(/^\d{1,3}[\s._-]+/,'').replace(/_+/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').trim()
  while(folders.length>1 && /^(build|productie|production|post[ -]?production|montage|edit)$/i.test(clean(folders.at(-1)!)))folders.pop()
  const names=folders.map(clean).filter(n=>n && !/^(projecten|projects|klanten|clients|done)$/i.test(n))
  const title=[...new Set([names[0],names.at(-1)].filter(Boolean))].join(': ')
  return title?{title,id:folders.join('/').toLowerCase(),specific:names.length>1}:undefined
}

export function exportStories(files: ExportFile[], projects: StudioProject[]): RenderStory[] {
  const index = projects.map(p => {
    const terms=words(p.project)
    return { p, caseVideos:terms.includes('casevideos'), keys: [...new Set(terms.filter(w => w.length >= 3 && !generic.has(w)))] }
  })
  const result: RenderStory[] = []
  for (const file of files) {
    const parts = file.path_display.split('/').filter(Boolean)
    if(parts.some(s => /^(?:old|oud|archive|archief|cache|autosave|proxies)$/i.test(s)))continue
    const kind = /\.(mp4|webm|m4v)$/i.test(file.name) ? 'video' : /\.(png|jpe?g|webp|gif|avif)$/i.test(file.name) ? 'image' : null
    if (!kind || !Number.isFinite(Date.parse(file.server_modified))) continue
    const rendered = Date.parse(file.renderedAt ?? '')
    const timing = Number.isFinite(rendered)
      ? { attached: rendered }
      : { attached: Date.parse(file.server_modified), usedDropboxDate: true }
    if(file.standalone){
      const linked=file.matchedProject && projects.find(p=>JSON.stringify([p.board,p.itemId])===file.matchedProject)
      if(linked){
        result.push({...linked,key:file.id,fileId:file.id,title:file.name,kind,preview:'',
          widescreen:widescreen(file.path_display,file.dimensions),...timing,link:dropboxPath(file.path_display)})
        continue
      }
      const folder=projectFolder(file.path_display)
      const group=file.matchedGroup
      result.push({board:'studio-exports',matchedGroup:group,itemId:group?JSON.stringify(['group',group.board,group.id]):file.seriesTitle ? 'series:'+file.seriesTitle : folder?'folder:'+folder.id:file.id,
        project:file.seriesTitle || folder?.title || file.name.replace(/\.[^.]+$/,''),
        standalone:true,owners:[],done:false,key:file.id,fileId:file.id,title:file.name,kind,preview:'',
        ...timing,link:dropboxPath(file.path_display)})
      continue
    }
    const boundary=parts.findIndex(p=>/^(?:\d+[\s._-]*)?(?:exports?|renders?|outputs?)$/i.test(p))
    if(boundary<1 || boundary===parts.length-1)continue
    const path=parts.slice(0,boundary)
    // A production phase is not a project. Never fall back to the client alone.
    while(path.length>2 && /^(?:\d+[\s._-]*)?(?:build|productie|production|post[ -]?production|montage|edit)$/i.test(path.at(-1)!))path.pop()
    const viaParent=path.length<boundary
    const folder=new Set(words(path.join(' ')))
    const nearest=new Set(words(path.at(-1) ?? ''))
    const tokens=new Set(words(parts.join(' ')))
    const episodes=[...tokens].filter(t=>episode.test(t))
    if(episodes.length>1)continue
    const family=[...words(path.join(' '))].reverse().find(t=>series.has(t))
    const topic=(k:string)=>k.length>=3 && !generic.has(k) && !series.has(k) &&
      !episode.test(k) && !/^\d+$/.test(k) && !['aflevering','episode','over','hoe','wat','waarom'].includes(k)
    const folderTopic=[...nearest].filter(topic)
    const matches=index.flatMap(({p,keys,caseVideos})=>{
      // When only a client name remains, require the same deliverable too.
      if(keys.length===1 && caseVideos && !nearest.has('casevideos'))return []
      const code=keys.find(k=>episode.test(k))
      const show=keys.find(k=>series.has(k))
      if((show && family && show!==family) || (episodes.length && code!==episodes[0]))return []
      const hits=keys.filter(k=>folder.has(k))
      const local=hits.filter(k=>nearest.has(k))
      if(viaParent && (hits.length<2 || !local.some(topic)))return []
      // A client folder alone is not evidence for a new project underneath it.
      if(!local.length || (code && !folder.has(code)))return []
      // An episode can be renumbered. Don't trust its number over conflicting titles.
      if(code && folderTopic.length && keys.some(topic) && !local.some(topic))return []
      const identified=code && show && show===family
      const exact=hits.length===keys.length
      if(!identified && !(hits.length>=2 && hits.length/keys.length>=2/3) &&
        !(keys.length===1 && exact && keys[0].length>=5))return []
      return [{p,local:local.length,hits:hits.length,exact:Number(exact)}]
    }).sort((a,b)=>b.local-a.local || b.hits-a.hits || b.exact-a.exact)
    const [best,second]=matches
    if(!best || (second && best.local===second.local && best.hits===second.hits && best.exact===second.exact))continue
    if(file.matchedProject && file.matchedProject!==JSON.stringify([best.p.board,best.p.itemId]))continue
    result.push({ ...best.p, key: file.id, fileId: file.id, title: file.name, kind, preview: '', widescreen:widescreen(file.path_display,file.dimensions),
      ...timing, link: 'https://www.dropbox.com/home' + parts.map(s => '/' + encodeURIComponent(s)).join('') })
  }
  return result
}

// Only file links already attached to this planning item, never a personal
// Dropbox directory or an arbitrary URL that happens to end in ".mp4".
export function dropboxRender(raw: string) {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || !['dropbox.com', 'www.dropbox.com'].includes(url.host) || url.username || url.password) return null
    const match = url.pathname.match(/^\/(?:s|scl\/fi)\/[^/]+\/([^/]+)$/)
    if (!match) return null
    const filename = decodeURIComponent(match[1])
    const kind = /\.(mp4|webm|m4v)$/i.test(filename) ? 'video' as const
      : /\.(png|jpe?g|gif|webp|avif)$/i.test(filename) ? 'image' as const : null
    if (!kind) return null
    url.searchParams.delete('dl')
    url.searchParams.set('raw', '1')
    return { kind, filename, preview: url.href }
  } catch { return null }
}

export function collectRenderStories(board: string, groups: BoardGroup[]): RenderStory[] {
  const result: RenderStory[] = []
  for (const group of groups) for (const item of group.items) {
    for (const row of [item, ...(item.subitems ?? [])]) {
      for (const link of row.links ?? []) {
        const media = dropboxRender(link.url)
        if (!media) continue
        const stamp = /^l-([a-z0-9]+)-/i.exec(link.id)?.[1]
        result.push({ key: JSON.stringify([board, item.id, row.id, link.id]), board, itemId: item.id,
          subId: row === item ? undefined : row.id, project: item.name, title: link.label?.trim() || media.filename,
          owners: (row.ownerIds?.length ? row.ownerIds : item.ownerIds).filter(id => id && id !== 'unassigned'),
          status: row.status, done: row.status === 'Done', attached: stamp ? parseInt(stamp, 36) : 0,
          kind: media.kind, link: link.url, preview: media.preview,
          widescreen:widescreen(media.filename) ?? widescreen(link.label ?? '') })
      }
    }
  }
  return result
}
