// Per mounted viewer/session. Never persist temporary Dropbox URLs.
type Playback = {link:string;original?:string}
export function storyPreviewCache(resolve: (id: string, signal: AbortSignal) => Promise<Playback>) {
  const entries = new Map<string,{url:Promise<Playback>; until:number; controller:AbortController}>()
  return {
    get(id:string, revision?:number) {
      const key = JSON.stringify([id,revision])
      const old = entries.get(key)
      if (old && old.until > Date.now()) return old.url
      entries.delete(key)
      const controller = new AbortController()
      const url = resolve(id, controller.signal).catch(error => {
        if (entries.get(key)?.controller === controller) entries.delete(key)
        throw error
      })
      entries.set(key,{url, controller, until:Date.now()+10*60_000})
      if (entries.size > 24) entries.delete(entries.keys().next().value!)
      return url
    },
    clear() {
      for (const entry of entries.values()) entry.controller.abort()
      entries.clear()
    },
  }
}
