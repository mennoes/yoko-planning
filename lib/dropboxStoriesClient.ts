import { storyLifetime, type ExportFile } from './renderStories'

// Personal previews are only used by the local, unauthenticated demo.
const appKey = process.env.NEXT_PUBLIC_DROPBOX_STORIES_APP_KEY
export const dropboxConfigured = Boolean(appKey)
const authKey = 'yoko-render-auth'
const attemptKey = 'yoko-render-pkce'
const destination = () => location.origin + '/dropbox/stories'
const encode = (a: Uint8Array) => btoa(String.fromCharCode(...a)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_')
export function disconnectDropbox() { sessionStorage.removeItem(authKey); sessionStorage.removeItem(attemptKey) }
export function renderToken(viewer: string): string | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(authKey) || 'null')
    return s?.viewer === viewer && s.expires > Date.now() ? s.token : null
  } catch { return null }
}
export async function connectDropbox(viewer: string) {
  if (!appKey || !viewer) throw new Error('Dropbox niet ingesteld')
  const verifier = encode(crypto.getRandomValues(new Uint8Array(48)))
  const state = encode(crypto.getRandomValues(new Uint8Array(24)))
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  sessionStorage.setItem(attemptKey, JSON.stringify({ viewer, verifier, state, at: Date.now() }))
  const params = new URLSearchParams({ client_id: appKey, response_type: 'code', state, redirect_uri: destination(),
    code_challenge_method: 'S256', code_challenge: challenge, scope: 'files.metadata.read files.content.read', token_access_type: 'offline', force_reapprove:'true' })
  location.assign('https://www.dropbox.com/oauth2/authorize?' + params)
}
export async function finishDropbox() {
  const params = new URLSearchParams(location.search)
  const attempt = JSON.parse(sessionStorage.getItem(attemptKey) || 'null')
  sessionStorage.removeItem(attemptKey)
  if (!appKey || !attempt || attempt.state !== params.get('state') || !params.get('code') || Date.now() - attempt.at > 600000) throw new Error('Geen geldige koppeling')
  history.replaceState(null, '', location.pathname)
  return {code:params.get('code')!,verifier:attempt.verifier as string}
}
async function rpc(token: string, method: string, body: unknown, signal: AbortSignal) {
  const res = await fetch('https://api.dropboxapi.com/2/files/' + method, { method: 'POST', signal, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (res.status === 409 && method.startsWith('list_folder')) {
    const body = await res.json()
    if (body.error?.['.tag'] === 'reset') throw new Error('cursor-reset')
    if (body.error?.path?.['.tag'] === 'not_found') throw new Error('folder-missing')
  }
  if (!res.ok) throw new Error(res.status === 401 ? 'expired' : 'failed')
  return res.json()
}
export async function latestCursor(token:string, path:string, recursive:boolean, signal:AbortSignal):Promise<string>{
  const {cursor}=await rpc(token,'list_folder/get_latest_cursor',{path,recursive,include_deleted:true},signal)
  if(!cursor)throw Error('missing cursor')
  return cursor
}
export type DropboxChange = {'.tag':'file'|'deleted'|'folder';path_lower:string;media_info?:{metadata?:{time_taken?:string}}} & Partial<ExportFile>
export function changesSince(token:string,cursor:string,signal:AbortSignal):Promise<{
  entries:DropboxChange[];cursor:string;has_more:boolean
}>{
  return rpc(token,'list_folder/continue',{cursor},signal)
}
export async function recentExports(token: string, signal: AbortSignal, firstVideos?: (files:ExportFile[])=>void): Promise<ExportFile[]> {
  // Search actual files by recency, not modification dates of their parent
  // folders (which would miss a fresh version deep in a long-running project).
  const cutoff = Date.now() - storyLifetime
  const batches = await Promise.all(['mp4','png','jpg','webm','jpeg','webp','m4v','gif','avif'].map(async ext => {
    const files: ExportFile[] = []
    let response = await rpc(token, 'search_v2', { query: ext, options: { filename_only: true, file_extensions: [ext],
      order_by: 'last_modified_time', max_results: 100 } }, signal)
    const cursors = new Set<string>()
    for (let page = 0; ; page++) {
      for (const m of response.matches || []) {
        const f = m.metadata?.metadata
        if (f?.['.tag'] === 'file' && f.path_display && f.server_modified) files.push({
          id: f.id, name: f.name, rev:f.rev, path_display: f.path_display, server_modified: f.server_modified,
          dimensions:f.media_info?.metadata?.dimensions,
          renderedAt:f.media_info?.metadata?.time_taken,
        })
      }
      if (ext==='mp4' && page===0 && !signal.aborted) firstVideos?.(files.filter(f=>Date.parse(f.server_modified)>=cutoff))
      if (!response.has_more || (files.length && Date.parse(files[files.length - 1].server_modified) < cutoff)) break
      if (!response.cursor || cursors.has(response.cursor)) throw Error('incomplete Dropbox search')
      cursors.add(response.cursor)
      response = await rpc(token, 'search/continue_v2', { cursor: response.cursor }, signal)
    }
    return files.filter(f => Date.parse(f.server_modified) >= cutoff)
  }))
  return batches.flat()
}
export async function folderVersions(token:string, file:ExportFile, signal:AbortSignal) {
  const path=file.path_display.slice(0,file.path_display.lastIndexOf('/'))
  const files:ExportFile[]=[]
  let page=await rpc(token,'list_folder',{path,recursive:false},signal)
  while (!signal.aborted) {
    for (const f of page.entries ?? []) {
      if (f['.tag']==='file' && f.path_display && f.server_modified && f.id)
        files.push({id:f.id,name:f.name,rev:f.rev,path_display:f.path_display,server_modified:f.server_modified,dimensions:f.media_info?.metadata?.dimensions,
          renderedAt:f.media_info?.metadata?.time_taken})
    }
    if (!page.has_more || !page.cursor) break
    page=await rpc(token,'list_folder/continue',{cursor:page.cursor},signal)
  }
  return files
}
export async function streamUrl(token: string, id: string, signal: AbortSignal): Promise<string> {
  return (await rpc(token, 'get_temporary_link', { path: id }, signal)).link
}
