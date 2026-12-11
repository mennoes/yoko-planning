'use client'
import { useState, useEffect, useMemo, useRef } from 'react'
import { useTeam } from './TeamContext'
import { UserAvatar } from './UserAvatar'
import { connectDropbox, disconnectDropbox, dropboxConfigured, recentExports, renderToken, streamUrl } from '@/lib/dropboxStoriesClient'
import { exportStories, type ExportFile, type RenderStory, type StudioProject } from '@/lib/renderStories'
import css from './renderStories.module.css'

export function RenderStories({ linked, projects, viewer, open }: { linked: RenderStory[]; projects: StudioProject[]; viewer: string
  open: (s: {board: string; itemId: string; subId?: string}) => void }) {
  const { allMembers } = useTeam()
  const [files, setFiles] = useState<ExportFile[]>([])
  const [token, setToken] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [selected, select] = useState<string | null>(null)
  const [reload, retry] = useState(0)
  const [media, setMedia] = useState<{ key: string; src: string } | null>(null)
  const [broken, setBroken] = useState<string | null>(null)
  const start = useRef<{x: number; y: number} | null>(null)
  useEffect(() => { setToken(renderToken(viewer)) }, [viewer])
  useEffect(() => {
    if (!token) return
    const ac = new AbortController()
    let running = false
    async function update() {
      if (running || document.hidden) return
      running = true
      try {
        const found = await recentExports(token!, ac.signal)
        if (!ac.signal.aborted) { setFiles(found); setNotice('') }
      } catch (e) {
        if (ac.signal.aborted) return
        if (e instanceof Error && e.message === 'expired') { disconnectDropbox(); setFiles([]); setToken(null); setNotice('Verbind Dropbox opnieuw.') }
        else setNotice('Dropbox is nu niet bereikbaar.')
      } finally { running = false }
    }
    void update()
    const timer = window.setInterval(update, 5 * 60000)
    document.addEventListener('visibilitychange', update)
    return () => { ac.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', update) }
  }, [token, reload])
  const stories = useMemo(() => {
    const ordered = [...exportStories(files, projects), ...linked].sort((a,b) => Number(!!b.fileId) - Number(!!a.fileId) || b.attached - a.attached)
    const seen = new Set<string>()
    return ordered.filter(s => {
      const key = s.fileId ?? s.preview
      if (seen.has(key)) return false
      seen.add(key); return true
    }).slice(0, 15)
  }, [files, projects, linked])
  const i = Math.max(0, stories.findIndex(s => s.key === selected))
  const today = new Date().toLocaleDateString('sv-SE')
  const from = new Date(Date.now() - 7 * 86400000).toLocaleDateString('sv-SE')
  const working = useMemo(() => projects.filter(p => p.done ? p.end && p.end >= from && p.end <= today
    : p.start && p.start <= today && p.end && p.end >= today)
    .sort((a,b) => Number(a.done) - Number(b.done) || (b.start ?? '').localeCompare(a.start ?? '')).slice(0,8), [projects, today, from])
  const j = Math.max(0, working.findIndex(p => JSON.stringify([p.board,p.itemId]) === selected))
  const fallback = !stories.length ? working[j] : undefined
  const story = stories[i]
  const id = story?.fileId
  useEffect(() => {
    if (!id || !token) return
    const ac = new AbortController()
    void streamUrl(token, id, ac.signal).then(src => { if (!ac.signal.aborted) setMedia({ key: id, src }) })
      .catch(() => { if (!ac.signal.aborted) setBroken(id) })
    return () => ac.abort()
  }, [id, token, reload])
  function move(delta: number) {
    if (stories.length > 1) select(stories[(i + delta + stories.length) % stories.length].key)
    else if (fallback && working.length > 1) {
      const p = working[(j + delta + working.length) % working.length]
      select(JSON.stringify([p.board,p.itemId]))
    }
  }
  const src = story && (id ? media?.key === id && media.src : story.preview)
  const names = story?.owners.map(id => allMembers.find(m => m.id === id)?.name || id).join(' · ')
  return <section className={css.card} aria-label="Studio stories" aria-roledescription="carrousel">
    <header><h2>Studio stories</h2>{(story || fallback) && <span>{(story ? i : j) + 1} / {story ? stories.length : working.length}</span>}</header>
    {story ? <>
      <div className={css.stage} onTouchStart={e => { start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY } }}
        onTouchEnd={e => { const p = start.current; start.current = null; if (!p) return
          const dx = e.changedTouches[0].clientX - p.x, dy = e.changedTouches[0].clientY - p.y
          if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) move(dx < 0 ? 1 : -1) }}>
        {broken === story.key ? <a href={story.link} rel="noreferrer" target="_blank">Bekijk de export in Dropbox ↗</a>
          : src ? story.kind === 'video' ? <video key={story.key} src={src} controls playsInline preload="metadata" onError={() => setBroken(story.key)} />
            : <img key={story.key} src={src} alt={story.title} onError={() => setBroken(story.key)} />
          : <span>Preview laden…</span>}
      </div>
      <div className={css.caption} aria-live="polite">
        <small>{story.done ? 'Afgerond' : 'In de planning'}{story.attached > 0 ? ' · ' + (id ? 'Export ' : 'Gekoppeld ') + new Date(story.attached).toLocaleDateString('nl-NL', {day:'numeric', month:'short'}) : ''}</small>
        <button className={css.project} onClick={() => open(story)}>{story.project} ↗</button>
        <a className={css.file} href={story.link} target="_blank" rel="noreferrer">{story.title}</a>
        {names && <div className={css.people}>{story.owners.slice(0,3).map(id => <UserAvatar key={id} memberId={id} size={24} />)}<span>Team: {names}</span></div>}
      </div>
    </> : fallback ? <div className={css.projectStory}>
      <small>{fallback.done ? 'Recent afgerond' : 'Nu in productie'} · {fallback.board}</small>
      <button className={css.project} onClick={() => open(fallback)}>{fallback.project} ↗</button>
      <div className={css.people}>{fallback.owners.slice(0,3).map(id => <UserAvatar key={id} memberId={id} size={32} />)}
        <span>{fallback.owners.map(id => allMembers.find(m => m.id === id)?.name || id).join(' · ') || 'Nog niet toegewezen'}</span></div>
      <small>Uit de planning · geen renderpreview</small>
    </div> : <div className={css.empty}><strong>Laatste exports</strong><p>{token ? 'Nog geen recente exports gevonden die eenduidig bij een planningitem horen.' : 'Hier verschijnen de nieuwste renders uit de projectmappen, met het team dat eraan werkt.'}</p></div>}
    <footer>
      {token ? <button onClick={() => { setBroken(null); retry(n => n + 1) }}>Ververs</button>
        : dropboxConfigured ? <button onClick={() => { void connectDropbox(viewer).catch(() => setNotice('Verbinden met Dropbox is niet gelukt.')) }}>Verbind Dropbox</button>
        : <small>Automatische Dropbox-feed nog niet verbonden</small>}
      {(stories.length > 1 || (fallback && working.length > 1)) && <div className={css.nav}><button aria-label="Vorige story" onClick={() => move(-1)}>←</button><button aria-label="Volgende story" onClick={() => move(1)}>→</button></div>}
    </footer>{notice && <small role="status">{notice}</small>}
  </section>
}
