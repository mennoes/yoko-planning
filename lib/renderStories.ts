import type { BoardGroup } from './boards'

export type RenderStory = {
  key: string; board: string; itemId: string; subId?: string; project: string; title: string
  owners: string[]; done: boolean; status?: string; attached: number; kind: 'image' | 'video'; link: string; preview: string; fileId?: string
}

export type ExportFile = { id: string; name: string; path_display: string; server_modified: string }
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
  // Keep the post ordered by its latest export, but lead with a browser-friendly
  // video when the newest file is a master MOV that may only decode as audio.
  return [...groups.values()].slice(0,40).map(({key,renders}) => {
    if (/\.mov$/i.test(renders[0].title)) {
      const playable = renders.findIndex(r => /\.(mp4|webm|m4v)$/i.test(r.title))
      if (playable > 0) renders.unshift(...renders.splice(playable,1))
    }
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
    result.push({ ...matches[0].p, key: file.id, fileId: file.id, title: file.name, kind, preview: '',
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
          kind: media.kind, link: link.url, preview: media.preview })
      }
    }
  }
  return result
}
