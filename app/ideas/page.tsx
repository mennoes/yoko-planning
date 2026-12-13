'use client'
import { useCategories } from '@/components/useCategories'

import { FormEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useProfile } from '@/components/ProfileContext'
import { IconClose, IconComment, IconFilter, IconIdea } from '@/components/Icon'
import { PortalDropdown } from '@/components/DateRangeCell'
import { addIdeaComment, loadAllComments, onCommentsUpdate, type CommentReply } from '@/lib/commentsStore'
import { UserAvatar } from '@/components/UserAvatar'
import {
  createIdea, deleteIdea, loadIdeas, onIdeasChange, pullIdeas,
  subscribeRemoteIdeas, updateIdea,
  type IdeaCategory, type IdeaItem,
} from '@/lib/ideasStore'
import styles from './ideas.module.css'

const CATEGORIES: Array<{ value: IdeaCategory; label: string; short: string }> = [
  { value: 'Socials', label: 'Socials', short: 'Idee voor een social' },
  { value: 'inspiratie', label: 'Inspiratie', short: 'Iets om te onthouden' },
  { value: 'tussendoor', label: 'Als je tijd hebt', short: 'Lekker tussendoor' },
  { value: 'experiment', label: 'Experiment', short: 'Gewoon eens proberen' },
  { value: 'verbetering', label: 'Kan slimmer', short: 'Een verbetering' },
]

const COLORS = ['#fff0a8', '#ffd1bd', '#cce9db', '#dce5ff', '#ead7f0', '#f8d3df']
type CategoryFilter = 'all' | IdeaCategory
type StatusFilter = 'active' | 'doing' | 'done'
type NotePosition = { x: number; y: number }
type NotePositions = Record<string, NotePosition>
type CanvasView = { x: number; y: number; zoom: number }
type IdeaMedia = {
  href: string
  previewUrl: string
  kind: 'image' | 'video'
  label: string
  playable: boolean
}
const POSITIONS_KEY = 'yoko-ideas-positions-v1'
const VIEW_KEY = 'yoko-ideas-canvas-view-v1'
const DEFAULT_VIEW: CanvasView = { x: 0, y: 0, zoom: 1 }

function ideaMedia(text: string): IdeaMedia | null {
  const matches = text.match(/https?:\/\/[^\s<>"']+/gi) ?? []
  for (const rawMatch of matches) {
    const href = rawMatch.replace(/[),.;!?]+$/, '')
    try {
      const url = new URL(href)
      const host = url.hostname.toLowerCase().replace(/^www\./, '')
      const path = url.pathname

      const youtubeId = host === 'youtu.be'
        ? path.split('/').filter(Boolean)[0]
          : (host === 'youtube.com' || host.endsWith('.youtube.com'))
          ? url.searchParams.get('v') ?? path.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]
          : null
      if (youtubeId && /^[\w-]{6,20}$/.test(youtubeId)) {
        return { href, previewUrl: `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`, kind: 'image', label: 'YouTube', playable: true }
      }

      const vimeoId = (host === 'vimeo.com' || host.endsWith('.vimeo.com')) ? path.match(/\/(?:video\/)?(\d+)/)?.[1] : null
      if (vimeoId) {
        return { href, previewUrl: `https://vumbnail.com/${vimeoId}.jpg`, kind: 'image', label: 'Vimeo', playable: true }
      }

      const loomId = (host === 'loom.com' || host.endsWith('.loom.com')) ? path.match(/\/(?:share|embed)\/([\w-]+)/)?.[1] : null
      if (loomId) {
        return { href, previewUrl: `https://cdn.loom.com/sessions/thumbnails/${loomId}-with-play.gif`, kind: 'image', label: 'Loom', playable: true }
      }

      const driveId = host === 'drive.google.com' ? path.match(/\/file\/d\/([^/]+)/)?.[1] : null
      if (driveId) {
        return { href, previewUrl: `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1000`, kind: 'image', label: 'Afbeelding', playable: false }
      }

      if (/\.(?:mp4|webm|mov|m4v)(?:$|[?#])/i.test(href)) {
        return { href, previewUrl: href, kind: 'video', label: 'Video', playable: true }
      }
      if (/\.(?:avif|gif|jpe?g|png|svg|webp)(?:$|[?#])/i.test(href)
        || /^(?:images\.unsplash\.com|i\.imgur\.com|images\.pexels\.com)$/.test(host)) {
        return { href, previewUrl: href, kind: 'image', label: /\.gif$/i.test(path) ? 'GIF' : 'Afbeelding', playable: false }
      }
    } catch {}
  }
  return null
}

function IdeaMediaPreview({ text, compact = false }: { text: string; compact?: boolean }) {
  const media = useMemo(() => ideaMedia(text), [text])
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (!media) return null
  if (failedUrl === media.previewUrl) return (
    <a href={media.href} target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()}>
      {media.label} openen ↗
    </a>
  )
  if (media.kind === 'video' && !compact) return (
    <video className={styles.mediaVideo} src={media.previewUrl} controls playsInline preload="none"
      aria-label="Video bij dit idee" onClick={event => event.stopPropagation()} onError={() => setFailedUrl(media.previewUrl)} />
  )
  return (
    <a className={`${styles.mediaPreview} ${compact ? styles.compactMediaPreview : ''}`}
      href={media.href} target="_blank" rel="noopener noreferrer"
      onClick={event => event.stopPropagation()} aria-label={`${media.label} openen`}>
      {media.kind === 'video' ? (
        <video src={media.previewUrl} muted playsInline preload="metadata" onError={() => setFailedUrl(media.previewUrl)} />
      ) : (
        // Externe ideeënlinks komen van veel verschillende hosts; een gewone
        // img kan ze tonen zonder iedere host vooraf in Next te configureren.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={media.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(media.previewUrl)} />
      )}
      {media.playable && <span className={styles.mediaPlay} aria-hidden>▶</span>}
      <span className={styles.mediaLabel}>{media.label} ↗</span>
    </a>
  )
}

function relativeDate(value: string) {
  const days = Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000)
  if (days <= 0) return 'vandaag'
  if (days === 1) return 'gisteren'
  if (days < 7) return `${days} dagen geleden`
  return new Date(value).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
}

function IdeaAuthor({ id, name, createdAt }: { id: string | null; name: string | null; createdAt: string }) {
  const label = name || 'Onbekend'
  const initials = label.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase() || '?'
  return (
    <span className={styles.noteAuthor} title={`Ingevoerd door ${label} · ${relativeDate(createdAt)}`} aria-label={`Ingevoerd door ${label}`}>
      {id
        ? <UserAvatar memberId={id} size={22} />
        : <span className={styles.authorFallback} aria-hidden>{initials}</span>}
    </span>
  )
}

function IdeaDiscussion({ idea, replies, close }: { idea: IdeaItem; replies: CommentReply[]; close: () => void }) {
  const { profile } = useProfile()
  const dialog = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => { dialog.current?.showModal() }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!profile || sending || !text.trim()) return
    setSending(true)
    setError(false)
    try {
      await addIdeaComment(idea.id, profile, text)
      setText('')
    } catch {
      setError(true)
    } finally {
      setSending(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="discussion-title" className={styles.discussion}
      onCancel={event => { if (sending) event.preventDefault() }} onClose={close}
      onClick={event => { if (event.target === event.currentTarget && !sending && !text) dialog.current?.close() }}>
      <header style={{ background: idea.color }}>
        <div><small>Reacties · {replies.length}</small><h2 id="discussion-title">{idea.title}</h2></div>
        <button type="button" disabled={sending} onClick={() => dialog.current?.close()} aria-label="Reacties sluiten"><IconClose size={20} /></button>
      </header>
      <div className={styles.replies} aria-live="polite">
        {!replies.length && <p>Wat vind je van dit idee?</p>}
        {replies.map(reply => (
          <article key={reply.id}>
            {reply.authorId && <UserAvatar memberId={reply.authorId} size={30} />}
            <div><strong>{reply.author}</strong> <time dateTime={reply.createdAt}>{relativeDate(reply.createdAt)}</time>
              <p>{reply.body}</p>
            </div>
          </article>
        ))}
      </div>
      <form onSubmit={submit}>
        <textarea aria-label="Je reactie" placeholder="Schrijf een reactie…" value={text} readOnly={sending}
          onChange={event => setText(event.target.value)} maxLength={2000} rows={3} />
        {error && <p role="alert">Niet geplaatst. Controleer je verbinding en probeer opnieuw.</p>}
        <div><span>{profile ? `Als ${profile.name}` : 'Log in om te reageren'}</span>
          <button type="submit" disabled={!profile || sending || !text.trim()}>{sending ? 'Plaatsen…' : 'Plaats reactie'}</button>
        </div>
      </form>
    </dialog>
  )
}

export default function IdeasPage() {
  const { profile } = useProfile()
  const [ideas, setIdeas] = useState<IdeaItem[]>([])
  const [discussionId, setDiscussionId] = useState<string | null>(null)
  const discussion = ideas.find(idea => idea.id === discussionId)
  const [replies, setReplies] = useState(new Map<string, CommentReply[]>())
  useEffect(() => {
    function refresh() {
      const byIdea = new Map<string, CommentReply[]>()
      for (const comment of loadAllComments()) {
        if (!comment.contextId.startsWith('idea:')) continue
        const id = comment.contextId.slice(5)
        if (!byIdea.has(id)) byIdea.set(id, [])
        byIdea.get(id)!.push(...comment.thread)
      }
      for (const list of byIdea.values()) list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      setReplies(byIdea)
    }
    refresh()
    return onCommentsUpdate(refresh)
  }, [])
  const folds = useCategories('ideas')
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filterButton = useRef<HTMLButtonElement>(null)
  const filterCount = Number(categoryFilter !== 'all') + Number(statusFilter !== 'active')
  const [composerOpen, setComposerOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [goal, setGoal] = useState('')
  const [creatingGoal, setCreatingGoal] = useState(false)
  const [newGoal, setNewGoal] = useState('')
  const [category, setCategory] = useState<IdeaCategory>('inspiratie')
  const [creatingCategory, setCreatingCategory] = useState(false)
  const [newCategory, setNewCategory] = useState('')
  const [color, setColor] = useState(COLORS[0])
  const [editing, setEditing] = useState<IdeaItem | null>(null)
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const [positions, setPositions] = useState<NotePositions>({})
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [canvasView, setCanvasView] = useState<CanvasView>(DEFAULT_VIEW)
  const [panning, setPanning] = useState(false)
  const [saving, setSaving] = useState(false)
  const boardRef = useRef<HTMLDivElement>(null)
  const canvasViewRef = useRef<CanvasView>(DEFAULT_VIEW)

  useEffect(() => {
    if (location.hash !== '#maak-social') return
    try {
      const raw = sessionStorage.getItem('yoko-social-draft')
      if (!raw) return
      const draft = JSON.parse(raw)
      if (typeof draft.title !== 'string' || typeof draft.body !== 'string') return
      setTitle(draft.title.slice(0,120)); setBody(draft.body); setCategory('Socials'); setComposerOpen(true)
      sessionStorage.removeItem('yoko-social-draft')
    } catch { /* The ordinary idea composer remains available. */ }
  }, [])

  function persistCanvasView(next: CanvasView) {
    canvasViewRef.current = next
    setCanvasView(next)
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(next)) } catch {}
  }

  function focusNote(ideaId: string) {
    const viewport = boardRef.current
    const note = viewport?.querySelector<HTMLElement>(`[data-idea-id="${CSS.escape(ideaId)}"]`)
    if (!viewport || !note) return
    const viewportRect = viewport.getBoundingClientRect()
    const noteRect = note.getBoundingClientRect()
    persistCanvasView({
      ...canvasView,
      x: canvasView.x + viewportRect.left + viewportRect.width / 2 - (noteRect.left + noteRect.width / 2),
      y: canvasView.y + viewportRect.top + viewportRect.height / 2 - (noteRect.top + noteRect.height / 2),
    })
  }

  useEffect(() => {
    const refresh = () => setIdeas(loadIdeas())
    refresh()
    pullIdeas().then(refresh).catch(() => {})
    const stopLocal = onIdeasChange(refresh)
    const stopRemote = subscribeRemoteIdeas()
    return () => { stopLocal(); stopRemote() }
  }, [])

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(POSITIONS_KEY) ?? '{}') as NotePositions
      if (stored && typeof stored === 'object') setPositions(stored)
      const savedView = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') as CanvasView | null
      if (savedView && Number.isFinite(savedView.x) && Number.isFinite(savedView.y) && Number.isFinite(savedView.zoom)) {
        const restored = { x: savedView.x, y: savedView.y, zoom: Math.max(.45, Math.min(1.8, savedView.zoom)) }
        canvasViewRef.current = restored
        setCanvasView(restored)
      }
    } catch {}
  }, [])

  // Chrome maakt trackpad-pinch tot een ctrl+wheel-event. React registreert
  // wheel op sommige browsers passief, waardoor preventDefault niets doet en
  // de hele site inzoomt. Deze expliciet niet-passieve listener houdt het
  // gebaar binnen het ideeëncanvas en zoomt rond de aanwijzer.
  useEffect(() => {
    const viewport = boardRef.current
    if (!viewport) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const current = canvasViewRef.current
      if (event.ctrlKey || event.metaKey) {
        const rect = viewport.getBoundingClientRect()
        const pointerX = event.clientX - rect.left
        const pointerY = event.clientY - rect.top
        const nextZoom = Math.max(.45, Math.min(1.8, current.zoom * Math.exp(-event.deltaY * .005)))
        const ratio = nextZoom / current.zoom
        persistCanvasView({
          x: pointerX - (pointerX - current.x) * ratio,
          y: pointerY - (pointerY - current.y) * ratio,
          zoom: nextZoom,
        })
        return
      }
      persistCanvasView({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY })
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [])

  // Een suggestie op Home kan rechtstreeks naar een specifiek idee linken.
  // Open geen bewerkvenster ongevraagd: breng de kaart rustig in beeld.
  useEffect(() => {
    const ideaId = new URLSearchParams(window.location.search).get('idea')
    if (!ideaId || !ideas.some(idea => idea.id === ideaId)) return
    setCategoryFilter('all')
    setStatusFilter('active')
    folds.setClosed(ideas.find(i=>i.id===ideaId)!.category,false)
    setHighlighted(ideaId)
    const scrollTimer = window.setTimeout(() => focusNote(ideaId), 30)
    const clearTimer = window.setTimeout(() => setHighlighted(null), 2600)
    return () => { window.clearTimeout(scrollTimer); window.clearTimeout(clearTimer) }
  }, [ideas])

  const visible = useMemo(() => {
    return ideas
      .filter(idea => {
        const categoryMatches = categoryFilter === 'all' || idea.category === categoryFilter
        const statusMatches = statusFilter === 'active' ? idea.status !== 'done' : idea.status === statusFilter
        return categoryMatches && statusMatches
      })
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'doing' ? -1 : 1
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      })
  }, [ideas, categoryFilter, statusFilter])

  const categoryOptions = useMemo(() => {
    const known = new Set(CATEGORIES.map(item => item.value))
    const custom = [...new Set(ideas.map(idea => idea.category.trim()).filter(Boolean))]
      .filter(value => !known.has(value))
      .sort((a, b) => a.localeCompare(b, 'nl'))
      .map(value => ({ value, label: value, short: 'Eigen categorie' }))
    return [...CATEGORIES, ...custom]
  }, [ideas])

  const goalOptions = useMemo(() => [...new Set(ideas.map(idea => idea.goal?.trim()).filter(Boolean) as string[])]
    .sort((a, b) => a.localeCompare(b, 'nl')), [ideas])

  const visibleSections = useMemo(() => categoryOptions
    .map(option => ({ ...option, ideas: visible.filter(idea => idea.category === option.value) }))
    .filter(section => section.ideas.length > 0), [categoryOptions, visible])

  const openCount = ideas.filter(idea => idea.status === 'open').length
  const doingCount = ideas.filter(idea => idea.status === 'doing').length
  const doneCount = ideas.filter(idea => idea.status === 'done').length

  async function addIdea(event: FormEvent) {
    event.preventDefault()
    const selectedCategory = creatingCategory ? newCategory.trim() : category
    const selectedGoal = creatingGoal ? newGoal.trim() : goal
    if (!title.trim() || !selectedCategory || saving) return
    folds.setClosed(selectedCategory,false)
    setSaving(true)
    await createIdea({
      title,
      body,
      goal: selectedGoal,
      category: selectedCategory,
      color,
      authorId: profile?.memberId ?? null,
      authorName: profile?.name ?? null,
    })
    setTitle('')
    setBody('')
    setGoal('')
    setCreatingGoal(false)
    setNewGoal('')
    setCategory('inspiratie')
    setCreatingCategory(false)
    setNewCategory('')
    setColor(COLORS[Math.floor(Math.random() * COLORS.length)])
    setSaving(false)
    setComposerOpen(false)
    setCategoryFilter('all')
    setStatusFilter('active')
  }

  async function claim(idea: IdeaItem) {
    await updateIdea(idea.id, {
      status: 'doing',
      claimedBy: profile?.memberId ?? null,
      claimedName: profile?.name ?? 'Iemand',
    })
  }

  function addToCategory(value: IdeaCategory) {
    setCategory(value)
    setCreatingCategory(false)
    setNewCategory('')
    setComposerOpen(true)
    window.setTimeout(() => document.querySelector<HTMLInputElement>(`.${styles.composerFields} input`)?.focus(), 0)
  }

  function addCategory() {
    setFiltersOpen(false)
    setCreatingCategory(true)
    setNewCategory('')
    setComposerOpen(true)
    window.setTimeout(() => document.getElementById('new-idea-category')?.focus(), 0)
  }

  function surpriseMe() {
    const options = ideas.filter(idea => idea.status === 'open')
    if (!options.length) return
    const chosen = options[Math.floor(Math.random() * options.length)]
    setCategoryFilter('all')
    setStatusFilter('active')
    folds.setClosed(chosen.category,false)
    setHighlighted(chosen.id)
    window.setTimeout(() => focusNote(chosen.id), 30)
    window.setTimeout(() => setHighlighted(null), 2600)
  }

  function removeIdea(idea: IdeaItem) {
    if (!window.confirm(`Weet je zeker dat je ‘${idea.title}’ van de ideeënmuur wilt verwijderen?`)) return
    setEditing(current => current?.id === idea.id ? null : current)
    if (categoryFilter === idea.category && !ideas.some(other => other.id !== idea.id && other.category === idea.category)) {
      setCategoryFilter('all')
    }
    void deleteIdea(idea.id)
  }

  function finishEditing(draft: IdeaItem): Promise<void> {
    // Sluit direct en alleen wanneer dit nog steeds dezelfde post-it is.
    // updateIdea schrijft eerst naar de lokale cache en bevestigt daarna
    // online, dus een klik op het canvas voelt meteen klaar zonder invoer
    // kwijt te raken.
    setEditing(current => current?.id === draft.id ? null : current)
    if (!draft.title.trim()) return Promise.resolve()
    return updateIdea(draft.id, {
      title: draft.title.trim(),
      body: draft.body.trim(),
      goal: draft.goal.trim(),
      category: draft.category,
      color: draft.color,
    })
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault()
    if (!editing) return
    await finishEditing(editing)
  }

  function persistPositions(next: NotePositions) {
    setPositions(next)
    try { localStorage.setItem(POSITIONS_KEY, JSON.stringify(next)) } catch {}
  }

  function startCanvasPan(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 && event.button !== 1) return
    const target = event.target as HTMLElement
    if (target.closest('article, button, input, textarea, select, label')) return
    if (editing) void finishEditing(editing)
    event.preventDefault()
    const startX = event.clientX
    const startY = event.clientY
    const start = canvasView
    let latest = start
    setPanning(true)
    const onMove = (moveEvent: PointerEvent) => {
      latest = { ...start, x: start.x + moveEvent.clientX - startX, y: start.y + moveEvent.clientY - startY }
      setCanvasView(latest)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      persistCanvasView(latest)
      setPanning(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
    window.addEventListener('pointercancel', onUp, { once: true })
  }

  function zoomCanvas(factor: number) {
    const viewport = boardRef.current
    if (!viewport) return
    const nextZoom = Math.max(.45, Math.min(1.8, canvasView.zoom * factor))
    const centerX = viewport.clientWidth / 2
    const centerY = viewport.clientHeight / 2
    const ratio = nextZoom / canvasView.zoom
    persistCanvasView({
      x: centerX - (centerX - canvasView.x) * ratio,
      y: centerY - (centerY - canvasView.y) * ratio,
      zoom: nextZoom,
    })
  }

  function startNoteDrag(event: ReactPointerEvent<HTMLButtonElement>, ideaId: string) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const start = positions[ideaId] ?? { x: 0, y: 0 }
    const startX = event.clientX
    const startY = event.clientY
    let latest = start
    setDraggingId(ideaId)

    const onMove = (moveEvent: PointerEvent) => {
      latest = {
        x: Math.round(start.x + (moveEvent.clientX - startX) / canvasView.zoom),
        y: Math.round(start.y + (moveEvent.clientY - startY) / canvasView.zoom),
      }
      setPositions(current => ({ ...current, [ideaId]: latest }))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      persistPositions({ ...positions, [ideaId]: latest })
      setDraggingId(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
    window.addEventListener('pointercancel', onUp, { once: true })
  }

  function moveWithKeys(event: React.KeyboardEvent, ideaId: string) {
    const step = event.shiftKey ? 30 : 10
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    if (!dx && !dy) return
    event.preventDefault()
    const current = positions[ideaId] ?? { x: 0, y: 0 }
    persistPositions({ ...positions, [ideaId]: { x: current.x + dx, y: current.y + dy } })
  }

  return (
    <main className={styles.page}>
      <header className={styles.hero}>
        <div>
          <div className={styles.titleRow}><IconIdea size={30} /><h1>Ideeën</h1></div>
          <p>Inspiratie, experimenten en ideeën voor als je ruimte hebt.</p>
        </div>
        <div className={styles.heroActions}>
          <button ref={filterButton} type="button" className={styles.filterButton}
            aria-label="Filter" aria-expanded={filtersOpen} title="Ideeën filteren"
            onClick={() => setFiltersOpen(open => !open)}>
            <IconFilter size={17} /><span>Filter</span>
            {filterCount > 0 && <strong>{filterCount}</strong>}
          </button>
          {filtersOpen && (
            <PortalDropdown anchor={filterButton} onClose={() => setFiltersOpen(false)}>
              <section className={styles.filterPanel} aria-label="Ideeën filteren">
                <label>
                  <span>Categorie</span>
                  <select autoFocus value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
                    <option value="all">Alles</option>
                    {categoryOptions.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Status</span>
                  <select value={statusFilter} onChange={event => setStatusFilter(event.target.value as StatusFilter)}>
                    <option value="active">Open en bezig ({openCount + doingCount})</option>
                    <option value="doing">Wordt opgepakt ({doingCount})</option>
                    <option value="done">Klaar ({doneCount})</option>
                  </select>
                </label>
                <div>
                  <button type="button" onClick={addCategory}>+ Categorie</button>
                  <button type="button" disabled={!filterCount} onClick={() => {
                    setCategoryFilter('all')
                    setStatusFilter('active')
                  }}>Wis filters</button>
                </div>
              </section>
            </PortalDropdown>
          )}
          <button className={styles.surpriseButton} type="button" onClick={surpriseMe} disabled={openCount === 0}>
            <span aria-hidden>✦</span> Verras me
          </button>
          <button className={styles.addButton} type="button" onClick={() => setComposerOpen(true)}>
            + Nieuw idee
          </button>
        </div>
      </header>

      {composerOpen && (
        <form className={styles.composer} onSubmit={addIdea}>
          <button className={styles.closeButton} type="button" onClick={() => setComposerOpen(false)} aria-label="Sluiten"><IconClose size={19} /></button>
          <div className={styles.composerIntro}>
            <span>Plak iets op de muur</span>
            <small>Ruw mag. Het hoeft nog geen plan te zijn.</small>
          </div>
          <div className={styles.composerFields}>
            <input autoFocus value={title} onChange={event => setTitle(event.target.value)} placeholder="Wat is het idee?" maxLength={120} />
            <textarea value={body} onChange={event => setBody(event.target.value)} placeholder="Een toelichting of link naar een foto, GIF of filmpje (optioneel)" rows={3} />
            <small className={styles.mediaHint}>Plak een medialink in je tekst om die op het kaartje te tonen.</small>
            <IdeaMediaPreview text={body} compact />
          </div>
          <div className={styles.composerOptions}>
            <label className={styles.goalControl}>Draagt bij aan
              <select value={creatingGoal ? '__new_goal__' : goal} onChange={event => {
                if (event.target.value === '__new_goal__') {
                  setCreatingGoal(true)
                  window.setTimeout(() => document.getElementById('new-idea-goal')?.focus(), 0)
                } else {
                  setCreatingGoal(false)
                  setNewGoal('')
                  setGoal(event.target.value)
                }
              }}>
                <option value="">Nog geen doel</option>
                {goalOptions.map(value => <option key={value} value={value}>{value}</option>)}
                <option value="__new_goal__">＋ Nieuw doel toevoegen…</option>
              </select>
              {creatingGoal && (
                <input id="new-idea-goal" className={styles.newCategoryInput} value={newGoal}
                  onChange={event => setNewGoal(event.target.value)}
                  placeholder="Bijvoorbeeld: meer eigen werk" maxLength={70} />
              )}
            </label>
            <label className={styles.categoryControl}>Soort
              <select value={creatingCategory ? '__new__' : category} onChange={event => {
                if (event.target.value === '__new__') {
                  setCreatingCategory(true)
                  window.setTimeout(() => document.getElementById('new-idea-category')?.focus(), 0)
                } else {
                  setCreatingCategory(false)
                  setNewCategory('')
                  setCategory(event.target.value)
                }
              }}>
                {categoryOptions.map(item => <option key={item.value} value={item.value}>{item.label} — {item.short}</option>)}
                <option value="__new__">＋ Eigen categorie toevoegen…</option>
              </select>
              {creatingCategory && (
                <input id="new-idea-category" className={styles.newCategoryInput} value={newCategory}
                  onChange={event => setNewCategory(event.target.value)}
                  placeholder="Naam van categorie" maxLength={40} />
              )}
            </label>
            <fieldset>
              <legend>Kleur</legend>
              <div className={styles.swatches}>
                {COLORS.map(value => <button key={value} type="button" aria-label={`Kleur ${value}`} className={color === value ? styles.selectedSwatch : ''} style={{ background: value }} onClick={() => setColor(value)} />)}
              </div>
            </fieldset>
            <button className={styles.pinButton} type="submit" disabled={!title.trim() || (creatingCategory && !newCategory.trim()) || saving}>{saving ? 'Plakken…' : 'Op de muur'}</button>
          </div>
        </form>
      )}

      <div data-testid="ideas-canvas" className={`${styles.canvasViewport} ${panning ? styles.panning : ''}`} ref={boardRef}
        onPointerDown={startCanvasPan}>
        <div className={styles.canvasHint}>Sleep de lege ruimte om rond te kijken · Sleep een categorienaam om de groep te verplaatsen</div>
        {visible.length === 0 ? (
          <div className={styles.empty}>
            <div className={styles.emptyNotes} aria-hidden>
              <span>podcastvorm?</span><span>klein experiment</span><span>ooit eens maken</span>
            </div>
            <h2>{statusFilter === 'done' ? 'Nog niets afgerond' : 'Hier is nog alle ruimte.'}</h2>
            <p>Plak het eerste idee op de muur. Een halve gedachte is ook welkom.</p>
            {statusFilter !== 'done' && <button type="button" onClick={() => setComposerOpen(true)}>+ Eerste idee</button>}
          </div>
        ) : (
          <div className={styles.board} style={{ transform: `translate(${canvasView.x}px, ${canvasView.y}px) scale(${canvasView.zoom})` }}>
          {visibleSections.map((section, laneIndex) => {
          const laneId = `category:${section.value}`
          const offset = positions[laneId] ?? { x: 0, y: 0 }
          return (
          <section className={styles.categoryLane} key={section.value} aria-labelledby={`idea-category-${laneIndex}`}
            style={{ translate: `${offset.x}px ${offset.y}px`, zIndex: draggingId === laneId || section.ideas.some(i => i.id === draggingId) ? 5 : undefined }}>
            <header className={styles.categoryHeading}>
              {folds.button(section.value,section.label)}
              <h2 id={`idea-category-${laneIndex}`}>
                <button type="button" className={styles.laneHandle} aria-label={`Categorie ${section.label} verplaatsen`}
                  title="Sleep de hele categorie of gebruik de pijltjestoetsen"
                  onPointerDown={event => startNoteDrag(event, laneId)}
                  onKeyDown={event => moveWithKeys(event, laneId)}>
                  <span aria-hidden>⠿</span>
                  <span>{section.label}<small>{section.ideas.length} {section.ideas.length === 1 ? 'idee' : 'ideeën'}</small></span>
                </button>
              </h2>
              <button type="button" onClick={() => addToCategory(section.value)} title={`Idee toevoegen aan ${section.label}`} aria-label={`Idee toevoegen aan ${section.label}`}>+</button>
            </header>
            <div className={styles.categoryNotes} style={{display:folds.closed(section.value)?'none':undefined}}>
          {section.ideas.map(idea => {
          const index = visible.findIndex(entry => entry.id === idea.id)
          const comments = replies.get(idea.id) ?? []
          return (
          <article
            key={idea.id}
            data-idea-id={idea.id}
            className={`${styles.note} ${idea.status === 'doing' ? styles.doing : ''} ${highlighted === idea.id ? styles.highlighted : ''} ${draggingId === idea.id ? styles.dragging : ''}`}
            style={{
              '--note-color': editing?.id === idea.id ? editing.color : idea.color,
              '--tilt': `${[-1.2, .7, -.4, 1.1, -.8][index % 5]}deg`,
              '--note-x': `${positions[idea.id]?.x ?? 0}px`,
              '--note-y': `${positions[idea.id]?.y ?? 0}px`,
            } as React.CSSProperties}
          >
            <button
              className={styles.dragHandle}
              type="button"
              aria-label={`${idea.title} verplaatsen`}
              title="Sleep om deze post-it te verplaatsen"
              onPointerDown={event => startNoteDrag(event, idea.id)}
              onClick={event => { event.preventDefault(); event.stopPropagation() }}
              onKeyDown={event => moveWithKeys(event, idea.id)}
            ><span /><span /><span /><span /><span /><span /></button>
            <button type="button" className={styles.removeNote} aria-label={`Verwijder ${idea.title}`}
              title="Idee verwijderen" onClick={() => removeIdea(idea)}>
              <IconClose size={18} />
            </button>
            {editing?.id === idea.id ? (
              <form className={styles.inlineEditor} onSubmit={saveEdit} onClick={event => event.stopPropagation()}>
                <label className={styles.inlineField}>
                  <span>Idee</span>
                  <textarea autoFocus value={editing.title} onChange={event => setEditing({ ...editing, title: event.target.value })}
                    maxLength={120} rows={3} aria-label="Titel van het idee" />
                </label>
                <label className={styles.inlineField}>
                  <span>Doel</span>
                  <textarea value={editing.goal} onChange={event => setEditing({ ...editing, goal: event.target.value })}
                    placeholder="Waarom willen we dit doen?" maxLength={70} rows={2} aria-label="Doel van het idee" />
                </label>
                <label className={`${styles.inlineField} ${styles.optionalField}`}>
                  <span>Notitie</span>
                  <textarea value={editing.body} onChange={event => setEditing({ ...editing, body: event.target.value })}
                    placeholder="Eventuele extra context" rows={3} aria-label="Notitie bij het idee" />
                </label>
                <IdeaMediaPreview text={editing.body} compact />
                <div className={styles.inlineMeta}>
                  <select value={editing.category} onChange={event => setEditing({ ...editing, category: event.target.value as IdeaCategory })} aria-label="Categorie">
                    {categoryOptions.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                  <div className={styles.inlineSwatches} aria-label="Kleur">
                    {COLORS.map(value => <button key={value} type="button" aria-label={`Kleur ${value}`}
                      className={editing.color === value ? styles.selectedSwatch : ''} style={{ background: value }}
                      onClick={() => setEditing({ ...editing, color: value })} />)}
                  </div>
                </div>
                <div className={styles.inlineActions}>
                  <button type="button" onClick={() => setEditing(null)}>Annuleer</button>
                  <button className={styles.inlineSave} type="submit">Bewaar</button>
                </div>
              </form>
            ) : (
              <div className={styles.noteMain}>
                <button className={styles.noteContent} type="button" onClick={() => setEditing({ ...idea })} aria-label={`${idea.title} in de post-it bewerken`}>
                  <h2>{idea.title}</h2>
                  {idea.goal && <div className={styles.noteGoal} title={`Doel: ${idea.goal}`}><span>Doel</span><strong>{idea.goal}</strong></div>}
                </button>
                <IdeaMediaPreview text={idea.body} />
              </div>
            )}
            <footer className={styles.noteFooter}>
              <IdeaAuthor id={idea.authorId} name={idea.authorName} createdAt={idea.createdAt} />
              <div className={styles.noteTools} aria-label="Idee-acties">
                <button type="button" className={styles.commentButton} aria-label={`Reacties op ${idea.title} (${comments.length})`}
                  title={comments.length ? [...new Set(comments.map(reply => reply.author))].join(', ') : 'Reageer op dit idee'}
                  onClick={() => setDiscussionId(idea.id)}>
                  <IconComment size={17} />{comments.length > 0 && comments.length}
                </button>
                {editing?.id !== idea.id && <button type="button" onClick={() => setEditing({ ...idea })} title="Bewerk in deze post-it" aria-label="Bewerk in deze post-it">✎</button>}
                {idea.status === 'open' && <button className={styles.claimButton} type="button" onClick={() => claim(idea)} title="Steek je hand op en pak dit idee" aria-label="Ik pak dit idee op">
                  <span aria-hidden>✋</span>
                </button>}
                {idea.status === 'doing' && <div className={styles.claimedState} title={`Opgepakt door ${idea.claimedName ?? 'iemand'}`} aria-label={`Opgepakt door ${idea.claimedName ?? 'iemand'}`}>
                  {idea.claimedBy ? <UserAvatar memberId={idea.claimedBy} size={26} /> : <span className={styles.claimFallback} aria-hidden>?</span>}
                  {profile?.memberId === idea.claimedBy && <button type="button" onClick={() => updateIdea(idea.id, { status: 'done' })} title="Markeer als klaar" aria-label="Markeer als klaar">✓</button>}
                </div>}
                {idea.status === 'done' && <button className={styles.doneReturn} type="button" onClick={() => updateIdea(idea.id, { status: 'open', claimedBy: null, claimedName: null })} title="Terug op de muur" aria-label="Terug op de muur">↩</button>}
              </div>
            </footer>
          </article>
          )})}
            </div>
          </section>
          )})}
          </div>
        )}
        <div className={styles.canvasControls} aria-label="Canvasweergave">
          <button type="button" onClick={() => zoomCanvas(1 / 1.15)} aria-label="Uitzoomen">−</button>
          <button className={styles.zoomValue} type="button" onClick={() => persistCanvasView(DEFAULT_VIEW)} title="Herstel beeld">{Math.round(canvasView.zoom * 100)}%</button>
          <button type="button" onClick={() => zoomCanvas(1.15)} aria-label="Inzoomen">+</button>
        </div>
      </div>

      {discussion && <IdeaDiscussion idea={discussion} replies={replies.get(discussion.id) ?? []} close={() => setDiscussionId(null)} />}
    </main>
  )
}
