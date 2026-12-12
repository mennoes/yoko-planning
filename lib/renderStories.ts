import type { BoardGroup } from './boards'

export type RenderStory = {
  key: string; board: string; itemId: string; subId?: string; project: string; title: string
  owners: string[]; done: boolean; status?: string; attached: number; kind: 'image' | 'video'; link: string; preview: string; fileId?: string; widescreen?: boolean
}

export type ExportFile = { id: string; name: string; path_display: string; server_modified: string; dimensions?: {width:number; height:number} }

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
export function renderFamily(name:string) {
  const stem=name.replace(/\.[a-z0-9]+$/i,'')
  return versionPattern.test(stem) ? stem.replace(versionPattern,' ').toLowerCase().replace(/[\s._-]+/g,' ').trim() : null
}
export type StudioProject = { status?: string; board: string; itemId: string; project: string; owners: string[]; done: boolean; start?: string | null; end?: string | null }

export function projectPosts(stories: RenderStory[]) {
  const groups = new Map<string, { key: string; renders: RenderStory[]; seen: Set<string> }>()
  for (const story of [...stories].sort((a,b) => b.attached - a.attached || a.key.localeCompare(b.key))) {
    const key = JSON.stringify([story.board, story.itemId])
    const group = groups.get(key) ?? { key, renders: [], seen: new Set<string>() }
    const file = story.fileId || story.preview
    if (group.seen.has(file)) continue
    group.renders.push(story)
    group.seen.add(file)
    groups.set(key, group)
  }
  // Promote just the opening render. Project order and the rest stay chronological.
  return [...groups.values()].slice(0,40).map(({key,renders}) => {
    const wide=renders.filter(r=>r.widescreen)
    const options=wide.length ? wide : renders
    const first=options[0]
    const lead=/\.mov$/i.test(first.title)
      ? options.find(r=>/\.(mp4|webm|m4v)$/i.test(r.title)) ?? first
      : first
    if(lead!==renders[0])renders.unshift(...renders.splice(renders.indexOf(lead),1))
    return {key,renders}
  })
}
const words = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\bs(\d+)[\s._-]*e(\d+)\b/g,'s$1e$2').replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
const generic = new Set('animatie animaties animation graphics ontwerp productie project projecten video videos casevideos edit versie final output export exports render renders voor van met een het the and studio'.split(' '))

export function exportStories(files: ExportFile[], projects: StudioProject[]): RenderStory[] {
  const index = projects.map(p => ({ p, keys: [...new Set(words(p.project).filter(w => w.length >= 3 && !generic.has(w)))] }))
  const result: RenderStory[] = []
  for (const file of files) {
    const parts = file.path_display.split('/').filter(Boolean)
    if (!parts.slice(0, -1).some(s => /^(?:\d+[\s._-]*)?(?:exports?|renders?|outputs?)$/i.test(s)) ||
        parts.some(s => /^(?:old|oud|archive|archief|cache|autosave|proxies)$/i.test(s))) continue
    const kind = /\.(mp4|mov|webm|m4v)$/i.test(file.name) ? 'video' : /\.(png|jpe?g|webp|gif|avif)$/i.test(file.name) ? 'image' : null
    if (!kind || !Number.isFinite(Date.parse(file.server_modified))) continue
    const tokens = new Set(words(parts.join(' ')))
    const episodes = [...tokens].filter(t=>/^s\d+e\d+$/.test(t))
    const matches = index.map(({p, keys}) => ({ p, keys, hits: keys.filter(k => tokens.has(k)).length }))
      .filter(({keys})=>!episodes.length || keys.every(k=>!/^s\d+e\d+$/.test(k) || episodes.every(e=>e===k)))
      .filter(({keys, hits}) => (hits >= 2 && hits / keys.length >= 2 / 3) ||
        (keys.length === 1 && hits === 1 && keys[0].length >= 5))
      .sort((a,b) => b.hits - a.hits)
    if (!matches.length || matches[0].hits === matches[1]?.hits) continue
    result.push({ ...matches[0].p, key: file.id, fileId: file.id, title: file.name, kind, preview: '', widescreen:widescreen(file.path_display,file.dimensions),
      attached: Date.parse(file.server_modified), link: 'https://www.dropbox.com/home' + parts.map(s => '/' + encodeURIComponent(s)).join('') })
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
    const kind = /\.(mp4|mov|webm|m4v)$/i.test(filename) ? 'video' as const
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
