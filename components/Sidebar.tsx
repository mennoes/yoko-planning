'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useProfile } from './ProfileContext'
import {
  loadSections, saveSections, reconcileAgendaSections,
  setAgendaHidden,
  type NavItem, type SidebarSection,
} from '@/lib/navStore'
import { loadRecentPages, savePage, loadDocFolders, saveDocFolders, type PageDoc, type DocFolder } from '@/lib/pagesStore'
import { requiresAuth, supabase } from '@/lib/supabase'
import {
  startGoogleOAuth, fetchGoogleCalendars, updateGoogleCalendar,
  disconnectGoogle, syncGoogleNow, cleanupGoogleDuplicates, importBoardsFromBundle,
  type GoogleConnection, type GoogleCalAvailable,
} from '@/lib/googleClient'
import { pullBoardFromRemote, BOARD_NAMES, moveItemToBoard, loadGroups, saveGroups, loadTrash, restoreTrashItem, type TrashItem } from '@/lib/boardStore'
import type { BoardGroup } from '@/lib/boards'
import {
  createBoard, defaultColumnsForNewBoard, pullBoardsFromRemote,
  getBoards, getBoardConfig, renameBoard, onBoardsRegistryUpdate, hasConfirmedBoardRegistry,
} from '@/lib/boardsRegistry'
import { VacationButton } from './VacationButton'
import {
  IconHome, IconAgenda, IconCheckList, IconClose, IconSettings,
  IconArrowUp, IconArrowDown, IconSun, IconMoon, IconAuto, IconLogoutOutline,
  IconDocument, IconFolder, IconFolderOpen, IconSort, IconRefresh, IconActivity,
  IconSearch, IconHourglass, IconIdea,
} from './Icon'
import { UserAvatar } from './UserAvatar'
import { useUndo } from './UndoContext'
import { NotificationBell } from './NotificationBell'
import { AgendaSnapshotPreview, type AgendaSnapshotSummary } from './AgendaSnapshotPreview'
import { isOnDemoRoute, notifyDemoBlocked } from '@/lib/demoFixtures'
import {
  type ThemePreference as Theme,
  applyThemePreference, getThemePreference, setThemePreference,
} from '@/lib/theme'

// ─── Main nav defaults ────────────────────────────────────────────────────────
const MAIN_ICONS: Record<string, React.ComponentType<{ size?: number }>> = {
  '/':         IconHome,
  '/planning': IconHourglass,
  '/todos':    IconCheckList,
  '/ideas':    IconIdea,
}
const DEFAULT_MAIN = [
  { id: 'home',     href: '/',         label: 'Home' },
  { id: 'planning', href: '/planning', label: 'Planning' },
  { id: 'todos',    href: '/todos',    label: "To do's" },
  { id: 'ideas',    href: '/ideas',    label: 'Ideeën' },
]
type MainNavItem = typeof DEFAULT_MAIN[number]

const PALETTE = [
  '#579bfc','#0086c0','#9c7ee8','#784bd1','#e2445c','#bb3354',
  '#ff642e','#ff7a00','#ffcb00','#00c875','#037f4c','#ff5ac4','#9aadbd',
]

const THEMES: { value: Theme; Icon: React.ComponentType<{ size?: number }>; label: string }[] = [
  { value: 'auto',  Icon: IconAuto, label: 'Automatisch op zon' },
  { value: 'light', Icon: IconSun,  label: 'Licht'  },
  { value: 'dark',  Icon: IconMoon, label: 'Donker' },
]
function applyTheme(t: Theme) {
  applyThemePreference(t)
}
/** Initieel thema: automatisch op zon als nog niks expliciet gekozen is. */
function initialTheme(): Theme {
  return getThemePreference()
}

// ─── Generic drag-to-reorder ──────────────────────────────────────────────────
function useReorder<T>(items: T[], setItems: (items: T[]) => void) {
  const dragIdx = useRef<number | null>(null)
  function onDragStart(i: number) { dragIdx.current = i }
  function onDragOver(e: React.DragEvent, i: number) {
    e.preventDefault()
    if (dragIdx.current === null || dragIdx.current === i) return
    const next = [...items]
    const [moved] = next.splice(dragIdx.current, 1)
    next.splice(i, 0, moved)
    dragIdx.current = i
    setItems(next)
  }
  function onDragEnd() { dragIdx.current = null }
  return { onDragStart, onDragOver, onDragEnd }
}

// ─── Documenten / pages section (dynamic from pagesStore) ────────────────────
function PageLink({ p, active }: { p: PageDoc; active: boolean }) {
  return (
    <Link href={`/pages/${p.id}`}
      style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '6px 10px 6px 28px',
        borderRadius: 6, marginBottom: 1,
        color: 'var(--text-primary)',
        background: active ? 'var(--control-active)' : 'transparent',
        textDecoration: 'none', fontSize: 14, fontWeight: active ? 600 : 500, minWidth: 0,
      }}
      onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'var(--bg-hover)' }}
      onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent' }}
    >
      <span style={{ fontSize: 13, flexShrink: 0 }}>{p.emoji || '📄'}</span>
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {p.title || 'Naamloos'}
      </span>
    </Link>
  )
}

function DocSubfolder({ folder, pages, pathname, onAddDoc, onRename, onDelete }: {
  folder: DocFolder; pages: PageDoc[]; pathname: string
  onAddDoc: (folderId: string) => void
  onRename: (folderId: string, name: string) => void
  onDelete: (folderId: string) => void
}) {
  const [open, setOpen] = useState(true)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(folder.name)
  return (
    <div style={{ marginTop: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px 4px 14px', cursor: 'pointer' }}
        onClick={e => { if ((e.target as HTMLElement).closest('button,input')) return; setOpen(o => !o) }}
        onMouseEnter={e => { e.currentTarget.querySelectorAll<HTMLElement>('.subf-act').forEach(b => (b.style.opacity = '1')) }}
        onMouseLeave={e => { e.currentTarget.querySelectorAll<HTMLElement>('.subf-act').forEach(b => (b.style.opacity = '0')) }}>
        <IconFolder size={13} style={{ color: 'var(--text-muted)' }} />
        {editing ? (
          <input autoFocus value={draft}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => { onRename(folder.id, draft.trim() || folder.name); setEditing(false) }}
            onKeyDown={e => { if (e.key === 'Enter') { onRename(folder.id, draft.trim() || folder.name); setEditing(false) } if (e.key === 'Escape') { setDraft(folder.name); setEditing(false) } }}
            style={{ background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 4, padding: '1px 6px', color: 'var(--text-primary)', fontSize: 13, outline: 'none', flex: 1, minWidth: 0 }} />
        ) : (
          <span onDoubleClick={() => { setDraft(folder.name); setEditing(true) }}
            style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {folder.name}
          </span>
        )}
        <button className="subf-act" onClick={e => { e.stopPropagation(); onAddDoc(folder.id) }} title="Document hierin toevoegen"
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1, padding: '0 3px', opacity: 0, flexShrink: 0 }}>+</button>
        <button className="subf-act" onClick={e => { e.stopPropagation(); if (confirm(`Map "${folder.name}" verwijderen?`)) onDelete(folder.id) }} title="Map verwijderen"
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 13, lineHeight: 1, padding: '0 3px', opacity: 0, flexShrink: 0 }}
          onMouseEnter={e => (e.currentTarget.style.color = 'var(--red, #C9483D)')}
          onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>×</button>
      </div>
      {open && (
        <div>
          {pages.length === 0 ? (
            <div style={{ padding: '4px 10px 4px 28px', fontSize: 11.5, color: 'var(--text-muted)', fontStyle: 'italic' }}>Leeg</div>
          ) : pages.map(p => (
            <PageLink key={p.id} p={p} active={pathname === `/pages/${p.id}`} />
          ))}
        </div>
      )}
    </div>
  )
}

function PagesSectionItems({ pathname }: { pathname: string }) {
  const router = useRouter()
  const [pages, setPages] = useState<PageDoc[]>([])
  const [folders, setFolders] = useState<DocFolder[]>([])
  const [addingFolder, setAddingFolder] = useState(false)
  const [folderDraft, setFolderDraft] = useState('')

  useEffect(() => {
    function refresh() { setPages(loadRecentPages()); setFolders(loadDocFolders()) }
    refresh()
    window.addEventListener('storage', refresh)
    window.addEventListener('yoko-pages-update', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('yoko-pages-update', refresh)
    }
  }, [])

  function createNewIn(folderId: string | null) {
    if (isOnDemoRoute()) { notifyDemoBlocked(); return }
    const id  = Date.now().toString()
    const now = new Date().toISOString()
    savePage({ id, title: '', content: '', emoji: '📄', createdAt: now, updatedAt: now, folderId })
    router.push(`/pages/${id}`)
  }
  function addFolder() {
    const name = folderDraft.trim()
    if (!name) { setAddingFolder(false); return }
    const next: DocFolder = { id: Date.now().toString(), name }
    saveDocFolders([...folders, next])
    setFolderDraft(''); setAddingFolder(false)
  }
  function renameFolder(id: string, name: string) {
    saveDocFolders(folders.map(f => f.id === id ? { ...f, name } : f))
  }
  function deleteFolder(id: string) {
    // Move pages back to root before removing folder
    for (const p of pages.filter(p => p.folderId === id)) {
      savePage({ ...p, folderId: null })
    }
    saveDocFolders(folders.filter(f => f.id !== id))
  }

  const looseDocs = pages.filter(p => !p.folderId)

  return (
    <div style={{ marginTop: 2, paddingBottom: 6 }}>
      {folders.map(f => (
        <DocSubfolder key={f.id} folder={f}
          pages={pages.filter(p => p.folderId === f.id)}
          pathname={pathname}
          onAddDoc={createNewIn}
          onRename={renameFolder}
          onDelete={deleteFolder} />
      ))}

      {looseDocs.length > 0 && (
        <div style={{ marginTop: folders.length > 0 ? 6 : 0 }}>
          {looseDocs.map(p => (
            <PageLink key={p.id} p={p} active={pathname === `/pages/${p.id}`} />
          ))}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, paddingLeft: 14, paddingRight: 10, paddingBottom: 2 }}>
        {addingFolder ? (
          <input autoFocus value={folderDraft}
            onChange={e => setFolderDraft(e.target.value)}
            onBlur={addFolder}
            onKeyDown={e => { if (e.key === 'Enter') addFolder(); if (e.key === 'Escape') { setFolderDraft(''); setAddingFolder(false) } }}
            placeholder="Mapnaam…"
            style={{ flex: 1, background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 5, padding: '4px 8px', color: 'var(--text-primary)', fontSize: 12, outline: 'none', boxSizing: 'border-box' }} />
        ) : (
          <>
            <button onClick={() => createNewIn(null)} title="Nieuw document"
              style={tinyAddBtn}
              onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text-primary)' }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-muted)' }}>
              <IconDocument size={12} /> doc
            </button>
            <button onClick={() => { setFolderDraft(''); setAddingFolder(true) }} title="Nieuwe submap"
              style={tinyAddBtn}
              onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text-primary)' }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-muted)' }}>
              <IconFolder size={12} /> map
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// ─── Single section ───────────────────────────────────────────────────────────
function SectionBlock({
  section, allSections, setAllSections, pathname, onDelete,
  editOrder, isFirstSection, isLastSection, onMoveSection,
  showToast, onNavigate,
}: {
  section:        SidebarSection
  allSections:    SidebarSection[]
  setAllSections: (s: SidebarSection[]) => void
  pathname:       string
  onDelete:       () => void
  editOrder:      boolean
  isFirstSection: boolean
  isLastSection:  boolean
  onMoveSection:  (dir: -1 | 1) => void
  showToast:      (message: string) => void
  onNavigate?:   () => void
}) {
  const router = useRouter()
  // Items met visibleTo (bv. de Budget-pagina) alleen tonen aan de
  // toegestane member-ID's. Puur UX-filter — de echte afscherming zit
  // server-side in de Supabase RLS-policy van de onderliggende data.
  const { profile } = useProfile()
  const visibleItems = section.items.filter(i => !i.visibleTo || (profile && i.visibleTo.includes(profile.memberId)))

  // All sections are collapsible. Standaard ingeklapt — gebruikers willen
  // niet dat hun zorgvuldig dichtgeklapte secties (zoals Agenda's) elke
  // navigatie weer openploppen. We bewaren de open/dicht-staat per sectie
  // in localStorage zodat het op-mobile-én-desktop blijft hangen.
  const openStorageKey = `yoko-sidebar-section-open-${section.id}`
  const [open, setOpenRaw] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    const v = localStorage.getItem(openStorageKey)
    return v === '1'
  })
  function setOpen(next: boolean | ((prev: boolean) => boolean)) {
    setOpenRaw(prev => {
      const v = typeof next === 'function' ? next(prev) : next
      if (typeof window !== 'undefined') {
        // Opening the menu must still work when the offline cache is full.
        try { localStorage.setItem(openStorageKey, v ? '1' : '0') } catch {}
      }
      return v
    })
  }
  const [renameError, setRenameError] = useState<{ id: string; message: string } | null>(null)
  const [boardItemDragging, setBoardItemDragging] = useState(false)
  const [boardDropTarget, setBoardDropTarget] = useState<string | null>(null)
  useEffect(() => {
    if (section.type !== 'projects') return
    let resetTimer: ReturnType<typeof setTimeout> | null = null
    const resetBoardDrag = () => {
      if (resetTimer) clearTimeout(resetTimer)
      resetTimer = null
      setBoardItemDragging(false)
      setBoardDropTarget(null)
    }
    const onStart = () => {
      if (resetTimer) clearTimeout(resetTimer)
      setBoardItemDragging(true)
      setBoardDropTarget(null)
      // Een ingeklapte agendalijst toont geen drop-targets. Zodra een
      // bord-item wordt opgepakt, klappen we daarom Agenda's open.
      setOpen(true)
      // Vang ook browser-drags op die zonder dragend/drop eindigen.
      resetTimer = setTimeout(resetBoardDrag, 30_000)
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') resetBoardDrag()
    }
    const onVisibilityChange = () => {
      if (document.hidden) resetBoardDrag()
    }
    window.addEventListener('yoko-board-item-drag-start', onStart)
    window.addEventListener('yoko-board-item-drag-end', resetBoardDrag)
    window.addEventListener('dragend', resetBoardDrag, true)
    window.addEventListener('drop', resetBoardDrag, true)
    window.addEventListener('blur', resetBoardDrag)
    window.addEventListener('keyup', onEscape)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      if (resetTimer) clearTimeout(resetTimer)
      window.removeEventListener('yoko-board-item-drag-start', onStart)
      window.removeEventListener('yoko-board-item-drag-end', resetBoardDrag)
      window.removeEventListener('dragend', resetBoardDrag, true)
      window.removeEventListener('drop', resetBoardDrag, true)
      window.removeEventListener('blur', resetBoardDrag)
      window.removeEventListener('keyup', onEscape)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  // setOpen is bewust lokaal; listeners hoeven alleen bij een ander
  // sectietype opnieuw geregistreerd te worden.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section.type])
  const [addingItem,    setAddingItem]    = useState(false)
  const [newLabel,      setNewLabel]      = useState('')
  const [editName,      setEditName]      = useState(false)
  const [nameDraft,     setNameDraft]     = useState(section.name)
  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  const [agendaManagerOpen, setAgendaManagerOpen] = useState(false)
  const addInputRef = useRef<HTMLInputElement>(null)

  const { onDragStart, onDragOver, onDragEnd } = useReorder(section.items, items => {
    const updated = allSections.map(s => s.id === section.id ? { ...s, items } : s)
    setAllSections(updated)
    saveSections(updated)
  })

  // Geen auto-open op route-change: de gebruiker bepaalt zelf of een sectie
  // openstaat. Wel scrollen-naar-actief blijft via de bestaande mechanismes.

  useEffect(() => {
    if (addingItem) setTimeout(() => addInputRef.current?.focus(), 50)
  }, [addingItem])

  function updateItems(items: NavItem[]) {
    const updated = allSections.map(s => s.id === section.id ? { ...s, items } : s)
    setAllSections(updated)
    saveSections(updated)
  }
  function moveItem(idx: number, dir: -1 | 1) {
    const next = idx + dir
    if (next < 0 || next >= section.items.length) return
    const items = [...section.items]
    items[idx] = items[next]; items[next] = section.items[idx]
    updateItems(items)
  }
  function saveName(name: string) {
    const updated = allSections.map(s => s.id === section.id ? { ...s, name } : s)
    setAllSections(updated)
    saveSections(updated)
  }
  function renameItem(id: string, label: string) {
    if (section.type === 'projects') {
      const item = section.items.find(i => i.id === id)
      const boardId = item?.href.startsWith('/projects/') ? item.href.slice('/projects/'.length) : ''
      if (!boardId) {
        // Geen bord achter dit menu-item: dan valt er ook niets te
        // bewaren in de database en zou de naam na een refresh terugkomen.
        setRenameError({ id, message: 'Dit menu-item hoort niet bij een agenda.' })
        setEditingItemId(id)
        return
      }
      setRenameError(null)
      void renameBoard(boardId, label).catch(() => 'Geen verbinding met de server.').then(reason => {
        if (!reason) { showToast(`Agenda hernoemd naar '${label}'.`); return }
        // De reden blijft staan onder het invoerveld. Een toast was te
        // makkelijk te missen: je zag de naam terugspringen zonder uitleg.
        setRenameError({ id, message: reason })
        setEditingItemId(id)
        showToast(`Naam niet opgeslagen. ${reason}`)
      })
    } else updateItems(section.items.map(i => i.id === id ? { ...i, label } : i))
  }
  function removeItem(id: string) {
    const item = section.items.find(i => i.id === id)
    updateItems(section.items.filter(i => i.id !== id))
    if (section.type === 'projects' && item) {
      setAgendaHidden(item.href.startsWith('/projects/') ? item.href.slice('/projects/'.length) : '', true)
      showToast(`'${item.label}' verborgen. Herstel via … naast Agenda's.`)
    }
  }
  function restoreAgenda(board: { id: string; name: string; color: string }) {
    setAgendaHidden(board.id, false)
    if (section.items.some(item => item.href === `/projects/${board.id}`)) return
    updateItems([...section.items, {
      id: `agenda_${board.id}_${Date.now()}`,
      label: board.name,
      href: `/projects/${board.id}`,
      color: board.color,
    }])
    showToast(`'${board.name}' staat weer bij Agenda's.`)
  }
  async function addItem() {
    const lbl = newLabel.trim()
    if (!lbl) { setAddingItem(false); return }
    const slug  = lbl.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
    const href  = section.type === 'projects' ? `/projects/${slug}` : `/${slug}`
    const color = PALETTE[section.items.length % PALETTE.length]

    // Voor Agenda's: registreer ook het bord in de boards-registry (Supabase
    // + cache). Default-kolom-set van yoko, eigen kleur, lege eerste groep.
    if (section.type === 'projects') {
      const cfg = {
        id:      slug,
        name:    lbl,
        emoji:   '📋',
        color,
        columns: defaultColumnsForNewBoard(),
      }
      if (!slug || BOARD_NAMES.includes(slug)) { alert('Deze agenda bestaat al, of de naam is ongeldig.'); return }
      const saved = await createBoard(cfg, section.items.length).catch(() => false)
      if (!saved) { alert('De agenda is niet opgeslagen. Controleer je verbinding en probeer opnieuw.'); return }
      // Een lege eerste groep zodat de tabel niet helemaal leeg start.
      saveGroups(slug, [{
        id: `g_${slug}_${Date.now()}`,
        name: 'Lopende projecten',
        color,
        collapsed: false,
        items: [],
      }], { newlyCreated: true })
      // Push naar Supabase + refresh van de registry op de achtergrond.
      void pullBoardsFromRemote()
    }

    updateItems([...section.items, {
      id: Date.now().toString(), label: lbl, href,
      ...(section.type === 'projects' ? { color } : { icon: '📄' }),
    }])
    setNewLabel('')
    setAddingItem(false)
  }

  return (
    <div style={{ marginBottom: 1 }}>
      {/* Section header — flat, in dezelfde stijl als de hoofdnav-items
          (Home / Planning / To do's). Folder-icoon + naam, klik om in/uit
          te klappen. Sub-items vallen er gewoon onder. */}
      <div onClick={e => {
        const t = e.target as HTMLElement
        if (t.closest('button') || t.closest('input')) return
        const nextOpen = !open
        setOpen(nextOpen)
        if (nextOpen && section.type === 'projects' && !onNavigate) {
          // Desktop: Agenda's toont meteen het Yoko-bord. Op mobiel blijft
          // de drawer juist open en klapt alleen de lijst uit; de gebruiker
          // kiest daar expliciet een agenda. In de publieke demo bestaat
          // Yoko niet; daar opent desktop het eerste fictieve bord.
          const destination = visibleItems.find(item => item.id === 'yoko' || item.href === '/projects/yoko')
            ?? visibleItems[0]
          if (destination) {
            router.push(destination.href)
          }
        }
      }}
        style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '11px 12px', borderRadius: 8, cursor: 'pointer',
          color: 'var(--text-primary)', fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em' }}
        onMouseEnter={e => {
          e.currentTarget.style.background = 'var(--bg-hover)'
          e.currentTarget.querySelectorAll<HTMLElement>('.sec-del,.sec-more,.sec-toggle-hint').forEach(b => (b.style.opacity = '1'))
        }}
        onMouseLeave={e => {
          e.currentTarget.style.background = 'transparent'
          e.currentTarget.querySelectorAll<HTMLElement>('.sec-del,.sec-more,.sec-toggle-hint').forEach(b => (b.style.opacity = '0'))
        }}>
        <span style={{ color: 'var(--text-primary)', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
          {section.type === 'projects'
            ? <IconAgenda size={22} />
            : (open ? <IconFolderOpen size={22} /> : <IconFolder size={22} />)}
        </span>

        {editName ? (
          <input autoFocus value={nameDraft}
            onChange={e => setNameDraft(e.target.value)}
            onBlur={() => { saveName(nameDraft.trim() || section.name); setEditName(false) }}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') { saveName(nameDraft.trim() || section.name); setEditName(false) } }}
            style={{ background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 4, padding: '2px 6px', color: 'var(--text-primary)', fontSize: 16, fontWeight: 600, letterSpacing: '-0.02em', outline: 'none', flex: 1, minWidth: 0 }}
          />
        ) : (
          <span onDoubleClick={() => { setNameDraft(section.name); setEditName(true) }} title="Dubbelklik om naam te bewerken"
            style={{ flex: 1, cursor: 'text', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {section.name}
          </span>
        )}

        {!editOrder && section.type !== 'projects' && (
          <button onClick={() => { setOpen(true); setAddingItem(true) }} title="Toevoegen"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1, padding: '0 2px', flexShrink: 0 }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-secondary)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>+</button>
        )}

        {!editOrder && section.type === 'projects' && (
          <button onClick={() => { setOpen(true); setAddingItem(true) }} title="Agenda toevoegen"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1, padding: '0 2px', flexShrink: 0 }}>+</button>
        )}

        {!editOrder && section.type === 'projects' && (
          <button
            className="sec-more"
            onClick={() => setAgendaManagerOpen(true)}
            title="Agenda's beheren en herstellen"
            aria-label="Agenda's beheren en herstellen"
            style={{
              width: 24, height: 24, borderRadius: 6,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: 'transparent', border: 'none', cursor: 'pointer',
              color: 'var(--text-muted)', fontSize: 19, lineHeight: 1,
              padding: 0, opacity: 0, flexShrink: 0,
              transition: 'opacity 0.15s, background 0.15s, color 0.15s',
            }}
            onMouseEnter={e => { e.currentTarget.style.background = 'var(--control-hover)'; e.currentTarget.style.color = 'var(--text-primary)' }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-muted)' }}
          >…</button>
        )}

        {editOrder && (
          <>
            <button onClick={() => onMoveSection(-1)} disabled={isFirstSection} title="Omhoog"
              style={reorderArrowBtn(isFirstSection)}><IconArrowUp size={14} /></button>
            <button onClick={() => onMoveSection(1)} disabled={isLastSection} title="Omlaag"
              style={reorderArrowBtn(isLastSection)}><IconArrowDown size={14} /></button>
          </>
        )}

        {!editOrder && section.type === 'folder' && (
          <button className="sec-del" onClick={onDelete} title="Map verwijderen"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 13, lineHeight: 1, padding: '0 2px', opacity: 0, flexShrink: 0 }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--red, #e2445c)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>×</button>
        )}

        {/* Toggle affordance — visible on hover */}
        {!editOrder && section.type !== 'projects' && (
          <span className="sec-toggle-hint"
            style={{ width: 18, height: 18, borderRadius: 5,
              background: 'var(--bg-card)', border: '1px solid var(--border-light)',
              color: 'var(--text-muted)', fontSize: 12, lineHeight: 1, fontWeight: 700,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              opacity: 0, flexShrink: 0, transition: 'opacity 0.15s' }}>
            {open ? '−' : '+'}
          </span>
        )}
      </div>

      {open && section.type === 'pages' && (
        <PagesSectionItems pathname={pathname} />
      )}

      {open && section.type !== 'pages' && (
        <div style={{ marginTop: 2 }}>
          {visibleItems.map((item) => {
            // Echte index in section.items (niet in de gefilterde lijst) —
            // anders reordenen drag-handlers het verkeerde item zodra een
            // gebruiker items ziet die NA een voor-hen-verborgen item
            // (zoals Budget) in de array staan.
            const idx = section.items.findIndex(i => i.id === item.id)
            const active  = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href))
            // De naam van een agenda is gedeeld (boards.name in Supabase);
            // het menu bewaart per apparaat alleen een kopie. Hernoemde een
            // collega iets, dan stond hier nog de oude naam tot de
            // reconcile-en-opslaan-ronde eroverheen was. Lees 'm daarom bij
            // het tekenen rechtstreeks uit de registry.
            const boardIdVoorLabel = section.type === 'projects' && item.href.startsWith('/projects/')
              ? item.href.slice('/projects/'.length)
              : null
            const label = (boardIdVoorLabel ? getBoardConfig(boardIdVoorLabel)?.name : null) ?? item.label
            const editing = editingItemId === item.id
            // Een /projects/<board> link mag een item-drop accepteren —
            // dat verplaatst het board-item van zijn bron-bord hierheen.
            const targetBoardId = section.type === 'projects' && item.href.startsWith('/projects/')
              ? item.href.replace('/projects/', '')
              : null
            const isBoardDropTarget = targetBoardId !== null && boardDropTarget === targetBoardId
            return (
              <div key={item.id} draggable
                onDragStart={() => onDragStart(idx)}
                onDragOver={e => {
                  // Twee verschillende drags kunnen hier landen: sidebar-eigen
                  // reordering (useReorder) of een board-item dat van een
                  // BoardTable komt. Voor het tweede zetten we expliciet
                  // 'copy/move' modus en lichten de rij op.
                  if (targetBoardId && e.dataTransfer.types.includes('application/x-yoko-item')) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    setBoardDropTarget(targetBoardId)
                    return
                  }
                  onDragOver(e, idx)
                }}
                onDragLeave={() => setBoardDropTarget(current => current === targetBoardId ? null : current)}
                onDrop={async e => {
                  setBoardDropTarget(null)
                  if (!targetBoardId) return
                  const raw = e.dataTransfer.getData('application/x-yoko-item')
                  if (!raw) return
                  e.preventDefault()
                  try {
                    const data = JSON.parse(raw) as { itemId: string; fromBoard?: string }
                    if (!data.itemId || !data.fromBoard || data.fromBoard === targetBoardId) return
                    // Snapshot alle boards voor fallback; moveItemToBoard
                    // gebruikt deze als-localStorage-leeg fallback.
                    const fallback: Record<string, BoardGroup[]> = {}
                    for (const b of BOARD_NAMES) fallback[b] = loadGroups(b, [])
                    const res = await moveItemToBoard(data.itemId, data.fromBoard, targetBoardId, fallback)
                    if (!res.ok) showToast(res.message ?? 'Verplaatsen mislukt')
                    else showToast(`Verplaatst naar ${item.label}`)
                  } catch {}
                  finally {
                    setBoardItemDragging(false)
                    window.dispatchEvent(new CustomEvent('yoko-board-item-drag-end'))
                  }
                }}
                onDragEnd={onDragEnd}
                style={{
                  position: 'relative', display: 'flex', alignItems: 'center', cursor: 'grab', borderRadius: 6,
                  transition: 'background 0.12s, outline-color 0.12s',
                  // targetBoardId is null voor alles wat geen agenda is
                  // (Team, Budget, Accounts…). Zonder de null-check was
                  // `boardDropTarget === targetBoardId` dus null === null,
                  // en kregen al die rijen permanent de blauwe
                  // 'laat hier los'-markering zonder dat er iets gesleept
                  // werd.
                  background: isBoardDropTarget ? 'rgba(88,150,255,0.18)' : undefined,
                  outline: isBoardDropTarget
                    ? '2px solid rgba(88,150,255,0.85)'
                    : boardItemDragging && targetBoardId && !active
                      ? '1px dashed var(--border-strong)'
                      : '1px solid transparent',
                  outlineOffset: '-2px',
                }}
                onMouseEnter={e => { e.currentTarget.querySelectorAll<HTMLElement>('.row-action').forEach(b => (b.style.opacity = '1')) }}
                onMouseLeave={e => { e.currentTarget.querySelectorAll<HTMLElement>('.row-action').forEach(b => (b.style.opacity = '0')) }}
              >
                {editing ? (
                  <div style={{ flex: 1, margin: '2px 4px 2px 14px', minWidth: 0 }}>
                    <input autoFocus defaultValue={label}
                      onBlur={e => { const v = e.target.value.trim(); if (v) renameItem(item.id, v); setEditingItemId(null) }}
                      onKeyDown={e => { if (e.key === 'Enter') { const v = e.currentTarget.value.trim(); if (v) renameItem(item.id, v); setEditingItemId(null) } if (e.key === 'Escape') { setRenameError(null); setEditingItemId(null) } }}
                      style={{ width: '100%', background: 'var(--bg-base)', border: `1px solid ${renameError?.id === item.id ? 'var(--red, #C9483D)' : 'var(--accent)'}`, borderRadius: 4, padding: '3px 7px', color: 'var(--text-primary)', fontSize: 13, outline: 'none', boxSizing: 'border-box' }}
                    />
                    {renameError?.id === item.id && (
                      <div role="alert" style={{ marginTop: 3, fontSize: 11, lineHeight: 1.35, color: 'var(--red, #C9483D)' }}>
                        {renameError.message}
                      </div>
                    )}
                  </div>
                ) : (
                  <Link href={item.href}
                    onClick={e => { if (editOrder) e.preventDefault() }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8, flex: 1,
                      padding: '9px 10px 9px 22px',
                      borderRadius: 6, marginBottom: 1,
                      color: 'var(--text-primary)',
                      background: active ? 'var(--control-active)' : 'transparent',
                      textDecoration: 'none', fontSize: 16, fontWeight: active ? 600 : 500, minWidth: 0,
                    }}
                    onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'var(--bg-hover)' }}
                    onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent' }}
                  >
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                  </Link>
                )}

                {editOrder && !editing && (
                  <>
                    <button onClick={e => { e.stopPropagation(); moveItem(idx, -1) }} disabled={idx === 0}
                      title="Omhoog" style={reorderArrowBtn(idx === 0)}><IconArrowUp size={14} /></button>
                    <button onClick={e => { e.stopPropagation(); moveItem(idx, 1) }} disabled={idx === section.items.length - 1}
                      title="Omlaag" style={reorderArrowBtn(idx === section.items.length - 1)}><IconArrowDown size={14} /></button>
                  </>
                )}

                {!editOrder && !editing && <button className="row-action" onClick={e => { e.stopPropagation(); setEditingItemId(item.id) }} title="Naam wijzigen"
                  style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 11, padding: '2px 3px', opacity: 0, flexShrink: 0 }}>✎</button>}
                {!editOrder && !editing && <button className="row-action" onClick={() => removeItem(item.id)} title={section.type === 'projects' ? 'Uit menu verbergen' : 'Verwijderen'}
                  style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 14, lineHeight: 1, padding: '2px 4px', opacity: 0, flexShrink: 0 }}
                  onMouseEnter={e => (e.currentTarget.style.color = 'var(--red, #e2445c)')}
                  onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>×</button>}
              </div>
            )
          })}

          {addingItem && (
            <div style={{ padding: '4px 10px 4px 14px' }}>
              <input ref={addInputRef} value={newLabel}
                onChange={e => setNewLabel(e.target.value)}
                onBlur={() => { if (!newLabel.trim()) setAddingItem(false) }}
                onKeyDown={e => { if (e.key === 'Enter') addItem(); if (e.key === 'Escape') { setNewLabel(''); setAddingItem(false) } }}
                placeholder="Naam…"
                style={{ width: '100%', background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 4, padding: '4px 8px', color: 'var(--text-primary)', fontSize: 13, outline: 'none', boxSizing: 'border-box' }}
              />
            </div>
          )}
        </div>
      )}

      {agendaManagerOpen && section.type === 'projects' && (
        <AgendaManagerModal
          items={section.items}
          onClose={() => setAgendaManagerOpen(false)}
          onHide={removeItem}
          onRestore={restoreAgenda}
          onCreate={() => {
            setAgendaManagerOpen(false)
            setOpen(true)
            setAddingItem(true)
          }}
        />
      )}
    </div>
  )
}

function AgendaManagerModal({ items, onClose, onHide, onRestore, onCreate }: {
  items: NavItem[]
  onClose: () => void
  onHide: (id: string) => void
  onRestore: (board: { id: string; name: string; color: string }) => void
  onCreate: () => void
}) {
  const [tab, setTab] = useState<'agendas' | 'history' | 'trash'>('agendas')
  const [snapshots, setSnapshots] = useState<AgendaSnapshotSummary[]>([])
  const [previewSnapshot, setPreviewSnapshot] = useState<AgendaSnapshotSummary | null>(null)
  const [trash, setTrash] = useState<TrashItem[]>([])
  useEffect(() => {
    if (tab !== 'history' || !supabase) return
    void supabase.from('board_snapshots').select('id, board_id, snapshot_at, trigger')
      .order('snapshot_at', { ascending: false }).limit(40)
      .then(({ data }) => setSnapshots((data ?? []) as typeof snapshots))
  }, [tab])
  async function restoreSnapshot(snapshot: AgendaSnapshotSummary): Promise<boolean> {
    if (!supabase || !window.confirm(`Agenda terugzetten naar ${new Date(snapshot.snapshot_at).toLocaleString('nl-NL')}? De huidige versie wordt eerst bewaard.`)) return false
    const session = await supabase.auth.getSession()
    const token = session.data.session?.access_token
    if (!token) return false
    const response = await fetch('/api/snapshots/restore', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: snapshot.id }),
    })
    if (!response.ok) { window.alert('Herstellen mislukt. Probeer opnieuw.'); return false }
    await pullBoardFromRemote(snapshot.board_id).catch(() => {})
    window.alert(`'${getBoardConfig(snapshot.board_id)?.name ?? snapshot.board_id}' is hersteld.`)
    return true
  }
  if (typeof document === 'undefined') return null
  const boards = getBoards()
  const visibleBoardIds = new Set(items
    .map(item => item.href.startsWith('/projects/') ? item.href.slice('/projects/'.length) : '')
    .filter(Boolean))
  const hiddenBoards = boards.filter(board => !visibleBoardIds.has(board.id))

  return createPortal(
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 10020, background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(2px)' }} />
      <div role="dialog" aria-modal="true" aria-label="Agenda's beheren" style={{
        position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
        zIndex: 10021, width: 'min(560px, calc(100vw - 28px))', maxHeight: 'min(720px, calc(100vh - 28px))',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
        background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 14,
        boxShadow: '0 24px 70px rgba(0,0,0,0.35)',
      }}>
        <div style={{ padding: '18px 20px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 750, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>Agenda&apos;s beheren</h2>
            <p style={{ margin: '4px 0 0', fontSize: 12.5, lineHeight: 1.45, color: 'var(--text-muted)' }}>
              Verbergen haalt alleen de snelkoppeling weg. De agenda en projecten blijven bewaard.
            </p>
          </div>
          <button onClick={onClose} aria-label="Sluiten" style={{ width: 30, height: 30, border: 0, borderRadius: 7, background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 22, lineHeight: 1 }}>×</button>
        </div>

        <div style={{ overflowY: 'auto', padding: '16px 20px 20px' }}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 18, flexWrap: 'wrap' }}>
            <button onClick={() => setTab('agendas')} style={agendaActionStyle(tab === 'agendas')}>Agenda&apos;s</button>
            <button onClick={() => setTab('history')} style={agendaActionStyle(tab === 'history')}>Versiegeschiedenis</button>
            <button onClick={() => { setTab('trash'); void loadTrash().then(setTrash) }} style={agendaActionStyle(tab === 'trash')}>Papierbak</button>
          </div>

          {tab === 'agendas' && <>
          <button onClick={onCreate} style={{ ...agendaActionStyle(true), marginBottom: 16 }}>+ Nieuwe agenda</button>
          <div style={agendaSectionLabel}>Zichtbaar in menu</div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', marginBottom: 20 }}>
            {items.length === 0 ? (
              <div style={{ padding: 14, fontSize: 13, color: 'var(--text-muted)' }}>Geen agenda&apos;s zichtbaar.</div>
            ) : items.map((item, index) => (
              <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderBottom: index < items.length - 1 ? '1px solid var(--border-light)' : 'none' }}>
                <span style={{ width: 9, height: 9, borderRadius: 3, background: item.color ?? 'var(--accent)', flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)', fontSize: 13.5, fontWeight: 600 }}>{item.label}</span>
                <Link href={item.href} onClick={onClose} style={{ ...agendaLinkStyle, padding: '6px 9px' }}>Open</Link>
                <button onClick={() => onHide(item.id)} style={agendaActionStyle(false)}>Verberg</button>
              </div>
            ))}
          </div>

          <div style={agendaSectionLabel}>Verborgen agenda&apos;s</div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
            {hiddenBoards.length === 0 ? (
              <div style={{ padding: 14, fontSize: 13, color: 'var(--text-muted)' }}>Geen verborgen agenda&apos;s.</div>
            ) : hiddenBoards.map((board, index) => (
              <div key={board.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderBottom: index < hiddenBoards.length - 1 ? '1px solid var(--border-light)' : 'none' }}>
                <span style={{ width: 9, height: 9, borderRadius: 3, background: board.color, flexShrink: 0 }} />
                <span style={{ flex: 1, color: 'var(--text-primary)', fontSize: 13.5, fontWeight: 600 }}>{board.name}</span>
                <button onClick={() => onRestore(board)} style={agendaActionStyle(true)}>Herstel in menu</button>
              </div>
            ))}
          </div>
          </>}

          {tab === 'history' && <><div style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 9, background: 'var(--bg-base)', color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.45 }}>
            Open altijd eerst een voorbeeld. Herstellen kan pas vanuit het grote, alleen-lezen venster.
          </div><div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
            {snapshots.length === 0 ? <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 13 }}>Geen versies gevonden.</div> : snapshots.map((snap, index) => (
              <div key={snap.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr auto auto', gap: 10, padding: '10px 12px', borderBottom: index < snapshots.length - 1 ? '1px solid var(--border-light)' : 'none', alignItems: 'center' }}>
                <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>{getBoardConfig(snap.board_id)?.name ?? snap.board_id}</strong>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{new Date(snap.snapshot_at).toLocaleString('nl-NL')}</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{snap.trigger}</span>
                <button onClick={() => setPreviewSnapshot(snap)} style={agendaActionStyle(true)}>Voorbeeld</button>
              </div>
            ))}
          </div></>}

          {tab === 'trash' && <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
            {trash.length === 0 ? <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 13 }}>De papierbak is leeg.</div> : trash.map((entry, index) => (
              <div key={entry.id} style={{ display: 'flex', gap: 10, padding: '10px 12px', borderBottom: index < trash.length - 1 ? '1px solid var(--border-light)' : 'none', alignItems: 'center' }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{getBoardConfig(entry.boardId)?.name ?? entry.boardId}</span>
                <button onClick={() => { void restoreTrashItem(entry.id).then(() => loadTrash().then(setTrash)) }} style={agendaActionStyle(true)}>Herstel</button>
              </div>
            ))}
          </div>}
        </div>
      </div>
      {previewSnapshot && <AgendaSnapshotPreview snapshot={previewSnapshot} onClose={() => setPreviewSnapshot(null)} onRestore={restoreSnapshot} />}
    </>,
    document.body,
  )
}

const agendaSectionLabel: React.CSSProperties = {
  marginBottom: 7, color: 'var(--text-muted)', fontSize: 10.5, fontWeight: 750,
  textTransform: 'uppercase', letterSpacing: '0.07em',
}

const agendaLinkStyle: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  padding: '8px 11px', borderRadius: 7, border: '1px solid var(--border)',
  background: 'var(--bg-card)', color: 'var(--text-secondary)',
  fontSize: 12, fontWeight: 650, textDecoration: 'none', whiteSpace: 'nowrap',
}

function agendaActionStyle(primary: boolean): React.CSSProperties {
  return {
    padding: primary ? '8px 11px' : '6px 9px', borderRadius: 7,
    border: '1px solid ' + (primary ? 'var(--accent)' : 'var(--border)'),
    background: primary ? 'var(--accent)' : 'transparent',
    color: primary ? '#fff' : 'var(--text-secondary)',
    fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
  }
}

// ─── Settings popup ───────────────────────────────────────────────────────────
function SettingsPopup({ onClose, profile, openEdit, theme, setTheme, signOut }: {
  onClose: () => void
  profile: ReturnType<typeof useProfile>['profile']
  openEdit: () => void
  theme: Theme
  setTheme: (t: Theme) => void
  signOut: () => void
}) {
  if (typeof document === 'undefined') return null
  return createPortal(
    <>
      {/* Click-away backdrop, no dimming — Vercel-style popover */}
      <div onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'transparent' }} />
      <div style={{
        position: 'fixed', bottom: 12, left: 12,
        zIndex: 10001, background: 'var(--bg-card)',
        border: '1px solid var(--border)', borderRadius: 12,
        padding: '6px', width: 290, maxWidth: '92vw',
        maxHeight: '88vh', overflowY: 'auto',
        boxShadow: '0 14px 40px rgba(0,0,0,0.25), 0 2px 6px rgba(0,0,0,0.1)',
      }}>
        {/* Profile header */}
        <button onClick={openEdit}
          style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, background: 'transparent', border: 'none', borderRadius: 8, padding: '8px 10px', cursor: 'pointer', textAlign: 'left' }}>
          {profile ? (
            <UserAvatar memberId={profile.memberId} size={32} />
          ) : (
            <span style={{ width: 32, height: 32, borderRadius: '50%', flexShrink: 0, background: 'var(--overlay-medium)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: 'var(--text-muted)' }}>?</span>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {profile?.name ?? 'Profiel instellen'}
            </div>
            {profile && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Bewerk profiel →</div>}
          </div>
        </button>

        <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />

        {/* Inline theme row — small Vercel-style 3-button toggle */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px' }}>
          <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>Thema</span>
          <div style={{ display: 'flex', alignItems: 'center', background: 'var(--overlay-faint)', border: '1px solid var(--border-light)', borderRadius: 999, padding: 2, gap: 0 }}>
            {THEMES.map(t => {
              const on = theme === t.value
              return (
                <button key={t.value} onClick={() => setTheme(t.value)} title={t.label}
                  style={{ width: 26, height: 22, borderRadius: 999, border: 'none',
                    background: on ? 'var(--bg-card)' : 'transparent',
                    color: on ? 'var(--text-primary)' : 'var(--text-muted)',
                    cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    boxShadow: on ? '0 1px 2px rgba(0,0,0,0.1)' : 'none', padding: 0 }}>
                  <t.Icon size={13} />
                </button>
              )
            })}
          </div>
        </div>

        <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />

        {/* Google Calendar — opens a right-side drawer. Sync-knop staat
            er direct naast zodat 'ie logisch bij dezelfde context hoort
            (was eerder onderaan tussen thema/instellingen). */}
        {requiresAuth && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 6px' }}>
            <div style={{ flex: 1, minWidth: 0 }}><GoogleCalendarMenuRow inline /></div>
            <SyncButton />
          </div>
        )}

        {requiresAuth && profile && (
          <>
            <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />
            <VacationButton variant="row" />
          </>
        )}

        {/* Activiteitenlogboek — discreet ergens in settings ipv in de
            hoofdnav want het is geen dagelijks-gebruik-feature. */}
        <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />
        <Link href="/activity" onClick={onClose}
          style={{ width: '100%', padding: '8px 10px', borderRadius: 8,
            background: 'transparent', color: 'var(--text-secondary)',
            fontSize: 13, textDecoration: 'none',
            display: 'flex', alignItems: 'center', gap: 8 }}
          onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
          onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
          <IconActivity size={14} /> Activiteitenlogboek
        </Link>

        {requiresAuth && <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />}

        {/* Sign out */}
        {requiresAuth && (
          <button onClick={() => { onClose(); signOut() }}
            style={{ width: '100%', padding: '8px 10px', borderRadius: 8,
              border: 'none', background: 'transparent',
              color: 'var(--red)', fontSize: 13, fontWeight: 500, cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left' }}>
            <IconLogoutOutline size={14} /> Uitloggen
          </button>
        )}
      </div>
    </>,
    document.body
  )
}

// ─── Quick Google sync button (footer) ───────────────────────────────────────
// ─── Import XLSX bundle into Supabase ────────────────────────────────────────
function ImportBundleButton() {
  const [busy, setBusy] = useState(false)
  const [msg,  setMsg]  = useState<string | null>(null)
  async function go() {
    if (busy) return
    if (!confirm('Importeer alle agenda-data uit de bundle naar Supabase? Dit overschrijft handmatige rijen op alle boards (Google-synced items blijven staan).')) return
    setBusy(true); setMsg(null)
    const r = await importBoardsFromBundle()
    if (!r || !r.ok) { setMsg('Import mislukt: ' + (r?.error ?? 'unknown')); setBusy(false); return }
    const stats = r.stats ?? {}
    const totals = Object.entries(stats).map(([b, s]) => `${b}: ${s.items}+${s.subitems}sub`).join(' · ')
    setMsg('Geïmporteerd — ' + totals)
    // Pull every board so the UI reflects the fresh data
    const { pullBoardFromRemote, BOARD_NAMES } = await import('@/lib/boardStore')
    await Promise.all(BOARD_NAMES.map(b => pullBoardFromRemote(b)))
    setBusy(false)
    setTimeout(() => setMsg(null), 6000)
  }
  return (
    <div style={{ padding: '0 6px 4px' }}>
      <button onClick={go} disabled={busy}
        style={{ width: '100%', padding: '8px 10px', borderRadius: 8,
          border: '1px solid var(--border)', background: 'var(--bg-hover)',
          color: 'var(--text-secondary)', fontSize: 12, fontWeight: 600, cursor: busy ? 'wait' : 'pointer',
          display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left' }}>
        📥 {busy ? 'Importeren…' : 'Importeer XLSX naar Supabase'}
      </button>
      {msg && <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-muted)', padding: '0 4px' }}>{msg}</div>}
    </div>
  )
}

function SyncButton() {
  const [busy,    setBusy]    = useState(false)
  const [flash,   setFlash]   = useState<'ok' | 'err' | null>(null)

  async function go() {
    if (busy) return
    setBusy(true); setFlash(null)
    try {
      const results = await syncGoogleNow()
      // Always force-pull every board after sync — realtime broadcast can lag
      // a second or two, and the user explicitly asked for an immediate refresh.
      await Promise.all(BOARD_NAMES.map(b => pullBoardFromRemote(b)))
      const errs = results.filter(r => r.error)
      if (errs.length > 0) setFlash('err'); else setFlash('ok')
    } finally {
      setBusy(false)
      setTimeout(() => setFlash(null), 1800)
    }
  }

  const color = flash === 'ok' ? '#1e8a4e' : flash === 'err' ? '#C4453A' : 'var(--text-secondary)'
  return (
    <button onClick={go} disabled={busy}
      title={busy ? 'Synchroniseren…' : 'Sync Google Calendar nu (auto elke 5 min)'}
      style={{ width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: 8, background: 'transparent', border: '1px solid var(--border-light)',
        color, cursor: busy ? 'wait' : 'pointer', flexShrink: 0,
        transform: busy ? 'rotate(180deg)' : undefined, transition: 'transform 0.6s ease, color 0.2s' }}>
      <IconRefresh size={16} />
    </button>
  )
}

// ─── Settings → Google Calendar row + drawer ──────────────────────────────────
function GoogleCalendarMenuRow({ inline }: { inline?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}
        style={{
          width: inline ? '100%' : 'calc(100% - 12px)',
          margin: inline ? 0 : '0 6px',
          padding: '8px 10px', borderRadius: 8,
          background: 'transparent', border: 'none', cursor: 'pointer',
          display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left',
          color: 'var(--text-primary)', fontSize: 13, fontWeight: 500,
        }}
        onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
        <span style={{ fontSize: 14 }}>📅</span>
        <span style={{ flex: 1 }}>Google Calendar</span>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>›</span>
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <>
          <div onClick={() => setOpen(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 10010, background: 'rgba(0,0,0,0.4)' }} />
          <div style={{ position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(420px, 92vw)', zIndex: 10011,
            background: 'var(--bg-card)', borderLeft: '1px solid var(--border)',
            display: 'flex', flexDirection: 'column', boxShadow: '-12px 0 32px rgba(0,0,0,0.25)' }}>
            <div style={{ padding: '14px 18px 12px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Google Calendar</h3>
              <button onClick={() => setOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 22, color: 'var(--text-muted)', lineHeight: 1, padding: '0 4px' }}>×</button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px' }}>
              <GoogleConnector />
            </div>
          </div>
        </>,
        document.body
      )}
    </>
  )
}

// ─── Google Calendar connector (in Settings popup) ───────────────────────────
function GoogleConnector() {
  const [loaded,      setLoaded]      = useState(false)
  const [connections, setConnections] = useState<GoogleConnection[]>([])
  const [available,   setAvailable]   = useState<GoogleCalAvailable[]>([])
  const [busy,        setBusy]        = useState(false)
  const [msg,         setMsg]         = useState<{ text: string; ok: boolean } | null>(null)

  async function reload() {
    const r = await fetchGoogleCalendars()
    setConnections(r.connections)
    setAvailable(r.available)
    setLoaded(true)
  }

  async function runSync() {
    const results = await syncGoogleNow()
    // Refresh local cache voor ÁLLE borden — events worden via routing-regels
    // over meerdere borden verdeeld, niet alleen het fallback-bord van de
    // kalender. Anders zou een sync wel goed naar Supabase schrijven, maar
    // de UI zou pas bij een page-reload het volledige resultaat tonen.
    await Promise.all(BOARD_NAMES.map(b => pullBoardFromRemote(b)))

    const errs = results.filter(r => r.error)
    if (errs.length > 0) {
      setMsg({ text: `Sync fout: ${errs[0].error}`, ok: false })
    } else if (results.length > 0) {
      const tot = results.reduce((s, r) => s + r.added + r.updated, 0)
      setMsg({ text: `${tot} events gesynchroniseerd`, ok: true })
    }
    return results
  }

  useEffect(() => {
    reload()
    // Surface ?google=connected / ?google=error from the OAuth callback
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search)
      const status = sp.get('google')
      if (status === 'connected') {
        setMsg({ text: 'Google Calendar verbonden — synchroniseren…', ok: true })
        runSync().then(() => reload())
      } else if (status === 'error') {
        setMsg({ text: `Verbinden mislukt: ${sp.get('msg') ?? ''}`, ok: false })
      }
      if (status) {
        sp.delete('google'); sp.delete('msg'); sp.delete('board')
        const q = sp.toString()
        window.history.replaceState({}, '', window.location.pathname + (q ? '?' + q : ''))
      }
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function connect() {
    setBusy(true); setMsg(null)
    try { await startGoogleOAuth(null) }
    catch (e) { setMsg({ text: String(e), ok: false }); setBusy(false) }
  }

  async function setBoard(calendarId: string, boardId: string) {
    setBusy(true)
    await updateGoogleCalendar(calendarId, { boardId: boardId || null })
    await runSync()
    await reload()
    setBusy(false)
  }

  async function setCalendar(oldCalendarId: string, newCalendarId: string) {
    setBusy(true)
    await updateGoogleCalendar(oldCalendarId, { newCalendarId })
    await runSync()
    await reload()
    setBusy(false)
  }

  async function disconnect(calendarId: string) {
    if (!confirm('Verbinding met Google Calendar verbreken?')) return
    setBusy(true)
    await disconnectGoogle(calendarId)
    await reload()
    setBusy(false)
  }

  const boards = getBoards().map(b => ({ id: b.id, label: b.name }))

  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>
        Google Calendar
      </div>

      {!loaded ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Laden…</div>
      ) : connections.length === 0 ? (
        <button onClick={connect} disabled={busy}
          style={{ width: '100%', padding: '10px 12px', borderRadius: 8,
            border: '1px solid var(--border)', background: 'var(--bg-hover)',
            color: 'var(--text-secondary)', fontSize: 13, fontWeight: 500,
            cursor: busy ? 'wait' : 'pointer', textAlign: 'left' }}>
          Verbind Google Calendar
          <span style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', fontWeight: 400, marginTop: 2 }}>
            Trekt afspraken automatisch in een gekozen bord, leest enkel.
          </span>
        </button>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {connections.map(c => (
            <div key={c.calendarId} style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-hover)' }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.calendarName ?? c.calendarId}
              </div>

              {available.length > 0 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
                  Kalender:
                  <select value={c.calendarId} disabled={busy}
                    onChange={e => setCalendar(c.calendarId, e.target.value)}
                    style={{ flex: 1, padding: '5px 7px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 12 }}>
                    {available.map(a => <option key={a.id} value={a.id}>{a.summary}{a.primary ? ' (primary)' : ''}</option>)}
                  </select>
                </label>
              )}

              <div style={{ padding: '6px 8px', borderRadius: 5,
                background: 'var(--bg-base)', color: 'var(--text-muted)',
                fontSize: 11, marginBottom: 8, lineHeight: 1.35 }}>
                Events worden via routing-regels automatisch over álle borden
                verdeeld ({boards.map(b => b.label).join(', ')}).
                {boards.some(b => b.id === 'dienjaar') && ' Een organisator of deelnemer met een @itorium.org-adres koppelt een meeting aan Itorium, tenzij de meeting al handmatig is geplaatst.'}
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={async () => { setBusy(true); await runSync(); await reload(); setBusy(false) }} disabled={busy}
                  style={{ flex: 1, padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)', fontSize: 11, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
                  Sync nu
                </button>
                <button onClick={() => disconnect(c.calendarId)} disabled={busy}
                  style={{ flex: 1, padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--red)', fontSize: 11, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
                  Ontkoppel
                </button>
              </div>
              {c.lastSyncAt && (
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 6 }}>
                  Laatst gesynchroniseerd: {new Date(c.lastSyncAt).toLocaleString('nl-NL')}
                </div>
              )}
            </div>
          ))}
          <button onClick={async () => { setBusy(true); await runSync(); await reload(); setBusy(false) }} disabled={busy}
            style={{ padding: '9px', borderRadius: 7,
              border: '1px solid var(--accent)',
              background: 'var(--accent)', color: '#fff',
              fontSize: 12, fontWeight: 700, cursor: busy ? 'wait' : 'pointer' }}>
            ↻ Sync alle borden nu
          </button>
          <button onClick={async () => {
              if (!confirm('Handmatige rijen met dezelfde naam als een Google-event naar de papierbak verplaatsen? (Bijv. duplicaten van vóór de Google koppeling.)\n\nRijen met al gemaakte uren blijven staan.')) return
              setBusy(true)
              const r = await cleanupGoogleDuplicates()
              await Promise.all((connections.map(c => c.boardId).filter(Boolean) as string[]).map(b => import('@/lib/boardStore').then(m => m.pullBoardFromRemote(b))))
              setMsg(r
                ? { text: `${r.deleted} dubbelen naar papierbak${r.keptForHours ? ` · ${r.keptForHours} bewaard om uren` : ''}`, ok: true }
                : { text: 'Opschonen mislukt', ok: false })
              setBusy(false)
            }} disabled={busy}
            style={{ padding: '7px', borderRadius: 7, border: '1px solid var(--border)', background: 'transparent', color: 'var(--red)', fontSize: 12, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
            🧹 Opschonen — dubbelen naar papierbak
          </button>
          <button onClick={connect} disabled={busy}
            style={{ padding: '7px', borderRadius: 7, border: '1px dashed var(--border)', background: 'transparent', color: 'var(--text-muted)', fontSize: 12, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
            + Extra Google account koppelen
          </button>
        </div>
      )}

      {msg && (
        <div style={{ marginTop: 8, padding: '7px 10px', borderRadius: 6, fontSize: 12,
          background: msg.ok ? 'rgba(0,200,117,0.12)' : 'rgba(196,69,58,0.12)',
          color: msg.ok ? '#037f4c' : '#C4453A' }}>
          {msg.text}
        </div>
      )}
    </div>
  )
}

// ─── Password setter (in Settings popup) ─────────────────────────────────────
function PasswordSetter() {
  const [open,    setOpen]    = useState(false)
  const [pw,      setPw]      = useState('')
  const [pw2,     setPw2]     = useState('')
  const [busy,    setBusy]    = useState(false)
  const [msg,     setMsg]     = useState<{ text: string; ok: boolean } | null>(null)

  async function save() {
    if (!supabase) return
    if (pw.length < 6) { setMsg({ text: 'Minimaal 6 tekens.', ok: false }); return }
    if (pw !== pw2)    { setMsg({ text: 'Wachtwoorden komen niet overeen.', ok: false }); return }
    setBusy(true); setMsg(null)
    const { error } = await supabase.auth.updateUser({ password: pw })
    setBusy(false)
    if (error) { setMsg({ text: error.message, ok: false }); return }
    setMsg({ text: 'Wachtwoord opgeslagen.', ok: true })
    setPw(''); setPw2('')
    setTimeout(() => { setMsg(null); setOpen(false) }, 1500)
  }

  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>Wachtwoord</div>
      {!open ? (
        <button onClick={() => setOpen(true)}
          style={{ width: '100%', padding: '10px 12px', borderRadius: 8,
            border: '1px solid var(--border)', background: 'var(--bg-hover)',
            color: 'var(--text-secondary)', fontSize: 13, fontWeight: 500, cursor: 'pointer', textAlign: 'left' }}>
          Stel een wachtwoord in
          <span style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', fontWeight: 400, marginTop: 2 }}>
            Zo kan je ook met email + wachtwoord inloggen, geen mail nodig.
          </span>
        </button>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input type="password" autoFocus value={pw} onChange={e => setPw(e.target.value)}
            placeholder="Nieuw wachtwoord (min 6 tekens)" style={pwInputStyle} />
          <input type="password" value={pw2} onChange={e => setPw2(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && save()}
            placeholder="Herhaal wachtwoord" style={pwInputStyle} />
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => { setOpen(false); setPw(''); setPw2(''); setMsg(null) }}
              style={{ flex: 1, padding: '8px', borderRadius: 7, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
              Annuleer
            </button>
            <button onClick={save} disabled={busy}
              style={{ flex: 2, padding: '8px', borderRadius: 7, border: 'none', background: 'var(--accent)', color: '#000', fontSize: 12, fontWeight: 700, cursor: busy ? 'wait' : 'pointer' }}>
              {busy ? 'Opslaan…' : 'Opslaan'}
            </button>
          </div>
          {msg && (
            <div style={{ padding: '7px 10px', borderRadius: 6, fontSize: 12,
              background: msg.ok ? 'rgba(0,200,117,0.12)' : 'rgba(196,69,58,0.12)',
              color: msg.ok ? '#037f4c' : '#C4453A' }}>
              {msg.text}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const pwInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 7,
  border: '1px solid var(--border)', background: 'var(--bg-base)',
  color: 'var(--text-primary)', fontSize: 13, outline: 'none', boxSizing: 'border-box',
}

const tinyAddBtn: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4,
  background: 'transparent', border: 'none',
  color: 'var(--text-muted)', fontSize: 11, fontWeight: 500,
  padding: '3px 7px', borderRadius: 5, cursor: 'pointer',
  textTransform: 'lowercase', letterSpacing: '0.02em',
}

// ─── Reorder arrow button style ───────────────────────────────────────────────
function reorderArrowBtn(disabled: boolean): React.CSSProperties {
  return {
    background: 'var(--bg-hover)', border: '1px solid var(--border)',
    color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontSize: 12, fontWeight: 700, lineHeight: 1,
    padding: '2px 7px', borderRadius: 4, flexShrink: 0,
    opacity: disabled ? 0.4 : 1,
    minHeight: 26, minWidth: 26,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  }
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────
const DEFAULT_SIDEBAR_W = 248
const MIN_SIDEBAR_W     = 200
const MAX_SIDEBAR_W     = 400
const COLLAPSED_SIDEBAR_W = 68

export default function Sidebar({
  isMobile = false,
  open     = true,
  onClose,
  onOpenSearch,
}: {
  isMobile?:     boolean
  open?:         boolean
  onClose?:      () => void
  onOpenSearch?: () => void
} = {}) {
  const pathname              = usePathname()
  const demoRoute             = pathname.startsWith('/demo')
  // Demo pages reuse the production sidebar links. Normalise the route so
  // active navigation keeps the same visual hierarchy in both environments.
  const navigationPathname    = pathname.startsWith('/demo') ? pathname.slice(5) || '/' : pathname
  const { profile, openEdit, signOut } = useProfile()
  const { showToast }         = useUndo()
  const [theme,       setTheme]       = useState<Theme>('light')
  const [sections,    setSectionsRaw] = useState<SidebarSection[]>([])
  const [hydrated,    setHydrated]    = useState(false)
  const [width,       setWidth]       = useState(DEFAULT_SIDEBAR_W)
  const [preferredCollapsed, setPreferredCollapsed] = useState(false)
  const [planningExpanded, setPlanningExpanded] = useState(false)
  const onPlanning = !isMobile && navigationPathname === '/planning'
  const collapsed = onPlanning ? !planningExpanded : preferredCollapsed
  useEffect(() => {
    if (!onPlanning) setPlanningExpanded(false)
  }, [onPlanning])
  const [mainNav,     setMainNavRaw]  = useState<MainNavItem[]>(DEFAULT_MAIN)
  const [editingMainId, setEditingMainId] = useState<string | null>(null)
  const [addingFolder,  setAddingFolder]  = useState(false)
  const [folderName,    setFolderName]    = useState('')
  const [editOrder,     setEditOrder]     = useState(false)
  const [settingsOpen,  setSettingsOpen]  = useState(false)
  const [collapsedTip,  setCollapsedTip]  = useState<{ label: string; top: number } | null>(null)
  const resizingRef   = useRef(false)
  const folderInputRef = useRef<HTMLInputElement>(null)

  const { onDragStart: mainDS, onDragOver: mainDO, onDragEnd: mainDE } = useReorder(mainNav, items => {
    setMainNavRaw(items)
    localStorage.setItem('sidebar-main-nav', JSON.stringify(items))
  })

  const { onDragStart: secDS, onDragOver: secDO, onDragEnd: secDE } = useReorder(sections, updated => {
    setSectionsRaw(updated)
    saveSections(updated)
  })

  useEffect(() => {
    function onNavUpdate() {
      const base = loadSections()
      setSectionsRaw(demoRoute ? base : reconcileAgendaSections(base, getBoards(), hasConfirmedBoardRegistry()))
    }
    onNavUpdate()
    window.addEventListener('yoko-nav-update', onNavUpdate)
    const unsubscribe = demoRoute ? undefined : onBoardsRegistryUpdate(onNavUpdate)
    return () => {
      window.removeEventListener('yoko-nav-update', onNavUpdate)
      unsubscribe?.()
    }
  }, [demoRoute])

  useEffect(() => {
    const init = initialTheme()
    setTheme(init); applyTheme(init)
    const savedW = parseInt(localStorage.getItem('sidebar-width') ?? '')
    if (!isNaN(savedW)) setWidth(Math.max(MIN_SIDEBAR_W, Math.min(MAX_SIDEBAR_W, savedW)))
    setPreferredCollapsed(localStorage.getItem('sidebar-collapsed') === 'true')
    try {
      const savedMain = localStorage.getItem('sidebar-main-nav')
      if (savedMain) {
        const parsed = JSON.parse(savedMain) as MainNavItem[]
        if (DEFAULT_MAIN.every(d => parsed.some(p => p.href === d.href))) {
          // Een oude standaardnaam kan in localStorage blijven hangen en
          // anders de nieuwe productnaam voor altijd overschrijven. Alleen
          // de bekende oude default migreren; eigen hernoemingen blijven.
          const reconciled = parsed.map(item =>
            item.href === '/planning' && item.label === 'Werklast'
              ? { ...item, label: 'Planning' }
              : item)
          setMainNavRaw(reconciled)
          localStorage.setItem('sidebar-main-nav', JSON.stringify(reconciled))
        }
      }
    } catch {}
    setHydrated(true)
  }, [])

  useEffect(() => {
    if (addingFolder) setTimeout(() => folderInputRef.current?.focus(), 50)
  }, [addingFolder])

  function setSections(s: SidebarSection[]) { setSectionsRaw(s); saveSections(s) }

  function renameMainItem(id: string, label: string) {
    const next = mainNav.map(i => i.id === id ? { ...i, label } : i)
    setMainNavRaw(next)
    localStorage.setItem('sidebar-main-nav', JSON.stringify(next))
  }

  function addFolder() {
    const name = folderName.trim()
    if (!name) { setAddingFolder(false); return }
    const newSection: SidebarSection = { id: Date.now().toString(), name, type: 'folder', items: [] }
    setSections([...sections, newSection])
    setFolderName('')
    setAddingFolder(false)
  }

  function deleteSection(id: string) {
    setSections(sections.filter(s => s.id !== id))
  }

  function moveMainNav(idx: number, dir: -1 | 1) {
    const next = idx + dir
    if (next < 0 || next >= mainNav.length) return
    const items = [...mainNav]
    items[idx] = items[next]; items[next] = mainNav[idx]
    setMainNavRaw(items)
    localStorage.setItem('sidebar-main-nav', JSON.stringify(items))
  }

  function moveSection(idx: number, dir: -1 | 1) {
    const next = idx + dir
    if (next < 0 || next >= sections.length) return
    const updated = [...sections]
    updated[idx] = updated[next]; updated[next] = sections[idx]
    setSections(updated)
  }

  function cycleTheme() {
    const idx  = THEMES.findIndex(t => t.value === theme)
    const next = THEMES[(idx + 1) % THEMES.length].value
    setTheme(next); setThemePreference(next)
  }

  function toggleCollapsed() {
    setCollapsedTip(null)
    if (onPlanning) {
      setPlanningExpanded(expanded => !expanded)
      return
    }
    setPreferredCollapsed(!preferredCollapsed)
    localStorage.setItem('sidebar-collapsed', String(!preferredCollapsed))
  }

  function showCollapsedTip(e: React.MouseEvent<HTMLElement> | React.FocusEvent<HTMLElement>, label: string) {
    const rect = e.currentTarget.getBoundingClientRect()
    setCollapsedTip({ label, top: rect.top + rect.height / 2 })
  }

  const agendaSectionIndex = sections.findIndex(section => section.type === 'projects')
  const agendaSection = agendaSectionIndex >= 0 ? sections[agendaSectionIndex] : null
  const todosIndex = mainNav.findIndex(item => item.href === '/todos')
  const mainNavBeforeTodos = todosIndex >= 0 ? mainNav.slice(0, todosIndex) : mainNav
  const mainNavFromTodos = todosIndex >= 0 ? mainNav.slice(todosIndex) : []
  const collapsedAgendaHref = agendaSection?.items.find(item => item.id === 'yoko')?.href
    ?? agendaSection?.items[0]?.href
    ?? '/projects/yoko'

  function renderMainNavItem(item: MainNavItem, idx: number) {
    const active = navigationPathname === item.href
    const editing = editingMainId === item.id
    return (
      <div key={item.id} draggable={!editOrder}
        onDragStart={() => mainDS(idx)}
        onDragOver={e => mainDO(e, idx)}
        onDragEnd={mainDE}
        style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 1, position: 'relative' }}
        onMouseEnter={e => { e.currentTarget.querySelectorAll<HTMLElement>('.mn-action').forEach(b => (b.style.opacity = '1')) }}
        onMouseLeave={e => { e.currentTarget.querySelectorAll<HTMLElement>('.mn-action').forEach(b => (b.style.opacity = '0')) }}
      >
        {editing ? (
          <input autoFocus defaultValue={item.label}
            onBlur={e => { const v = e.target.value.trim(); if (v) renameMainItem(item.id, v); setEditingMainId(null) }}
            onKeyDown={e => { if (e.key === 'Enter') { const v = e.currentTarget.value.trim(); if (v) renameMainItem(item.id, v); setEditingMainId(null) } if (e.key === 'Escape') setEditingMainId(null) }}
            style={{ flex: 1, margin: '1px 4px', background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 4, padding: '5px 8px', color: 'var(--text-primary)', fontSize: 13.5, outline: 'none', boxSizing: 'border-box' }}
          />
        ) : (
          <Link href={item.href}
            onClick={e => { if (editOrder) e.preventDefault() }}
            style={{
              display: 'flex', alignItems: 'center', gap: 11, flex: 1,
              padding: '11px 12px', borderRadius: 8,
              color: 'var(--text-primary)',
              background: active ? 'var(--control-active)' : 'transparent',
              textDecoration: 'none', fontSize: 18, fontWeight: active ? 800 : 600,
              letterSpacing: '-0.02em',
              borderLeft: '3px solid transparent',
              paddingLeft: 12,
            }}
            onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'var(--bg-hover)' }}
            onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent' }}
          >
            {(() => { const NavIcon = MAIN_ICONS[item.href]; return NavIcon ? <NavIcon size={22} /> : null })()}
            <span>{item.label}</span>
          </Link>
        )}
        {editOrder && !editing && (
          <>
            <button onClick={() => moveMainNav(idx, -1)} disabled={idx === 0} title="Omhoog"
              style={reorderArrowBtn(idx === 0)}><IconArrowUp size={14} /></button>
            <button onClick={() => moveMainNav(idx, 1)} disabled={idx === mainNav.length - 1} title="Omlaag"
              style={reorderArrowBtn(idx === mainNav.length - 1)}><IconArrowDown size={14} /></button>
          </>
        )}
        {!editOrder && !editing && (
          <button className="mn-action" onClick={e => { e.preventDefault(); e.stopPropagation(); setEditingMainId(item.id) }}
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 11, padding: '2px 5px', opacity: 0, flexShrink: 0, position: 'absolute', right: 0 }}>✎</button>
        )}
      </div>
    )
  }

  function onResizeMouseDown(e: React.MouseEvent) {
    e.preventDefault()
    resizingRef.current = true
    const startX = e.clientX, startW = width
    function onMove(ev: MouseEvent) {
      if (!resizingRef.current) return
      setWidth(Math.max(MIN_SIDEBAR_W, Math.min(MAX_SIDEBAR_W, startW + ev.clientX - startX)))
    }
    function onUp() {
      resizingRef.current = false
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      setWidth(w => { localStorage.setItem('sidebar-width', String(w)); return w })
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  const containerStyle: React.CSSProperties = isMobile
    ? {
        width: 'min(88vw, 340px)', minWidth: 'min(88vw, 340px)', maxWidth: 'min(88vw, 340px)',
        position: 'fixed', top: 0, left: 0, height: '100dvh',
        transform: open ? 'translateX(0)' : 'translateX(-105%)',
        transition: 'transform 0.24s cubic-bezier(.22,.8,.24,1)',
        // Stay above planning overlays and floating action buttons while open.
        zIndex: 9500, display: 'flex', alignItems: 'stretch',
        boxShadow: open ? '14px 0 36px rgba(0,0,0,0.24)' : 'none',
      }
    : {
        width: collapsed ? COLLAPSED_SIDEBAR_W : width,
        minWidth: collapsed ? COLLAPSED_SIDEBAR_W : width,
        maxWidth: collapsed ? COLLAPSED_SIDEBAR_W : width,
        flexShrink: 0,
        position: 'sticky', top: 0, height: '100vh',
        display: 'flex', alignItems: 'stretch', transition: 'width 0.18s ease, min-width 0.18s ease, max-width 0.18s ease',
      }

  if (!isMobile && collapsed) {
    return (
      <div style={containerStyle}>
        <aside aria-label="Ingeklapt menu" style={{ flex: 1, minWidth: 0, background: 'var(--bg-sidebar)', borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', alignItems: 'center', height: '100vh', overflow: 'hidden' }}>
          <div style={{ width: '100%', minHeight: 74, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <button onClick={toggleCollapsed} aria-label="Menu uitklappen"
              onMouseEnter={e => showCollapsedTip(e, 'Menu uitklappen')} onMouseLeave={() => setCollapsedTip(null)}
              onFocus={e => showCollapsedTip(e, 'Menu uitklappen')} onBlur={() => setCollapsedTip(null)}
              style={{ width: 38, height: 38, borderRadius: 9, border: '1px solid var(--border-light)', background: 'var(--bg-hover)', color: 'var(--sup-yellow)', cursor: 'pointer', fontSize: 27, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>›</button>
          </div>
          <nav aria-label="Hoofdnavigatie" style={{ width: '100%', padding: '8px 8px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 0', minHeight: 0, overflowY: 'auto' }}>
            {mainNavBeforeTodos.map(item => {
              const active = navigationPathname === item.href
              const NavIcon = MAIN_ICONS[item.href]
              return <Link key={item.id} href={item.href} aria-label={item.label}
                className={`sidebar-collapsed-action${active ? ' is-active' : ''}`}
                onMouseEnter={e => showCollapsedTip(e, item.label)} onMouseLeave={() => setCollapsedTip(null)}
                onFocus={e => showCollapsedTip(e, item.label)} onBlur={() => setCollapsedTip(null)}
                style={{ height: 44, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}>
                <span className="sidebar-collapsed-icon">{NavIcon ? <NavIcon size={22} /> : null}</span>
              </Link>
            })}
            <Link href={collapsedAgendaHref} aria-label="Agenda's"
              className={`sidebar-collapsed-action${navigationPathname.startsWith('/projects/') ? ' is-active' : ''}`}
              onMouseEnter={e => showCollapsedTip(e, "Agenda's")} onMouseLeave={() => setCollapsedTip(null)}
              onFocus={e => showCollapsedTip(e, "Agenda's")} onBlur={() => setCollapsedTip(null)}
              style={{ height: 44, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}>
              <span className="sidebar-collapsed-icon"><IconAgenda size={22} /></span>
            </Link>
            {mainNavFromTodos.map(item => {
              const active = navigationPathname === item.href
              const NavIcon = MAIN_ICONS[item.href]
              return <Link key={item.id} href={item.href} aria-label={item.label}
                className={`sidebar-collapsed-action${active ? ' is-active' : ''}`}
                onMouseEnter={e => showCollapsedTip(e, item.label)} onMouseLeave={() => setCollapsedTip(null)}
                onFocus={e => showCollapsedTip(e, item.label)} onBlur={() => setCollapsedTip(null)}
                style={{ height: 44, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}>
                <span className="sidebar-collapsed-icon">{NavIcon ? <NavIcon size={22} /> : null}</span>
              </Link>
            })}
            {onOpenSearch && <button onClick={onOpenSearch} aria-label="Zoeken"
              className="sidebar-collapsed-action"
              onMouseEnter={e => showCollapsedTip(e, 'Zoeken (⌘K)')} onMouseLeave={() => setCollapsedTip(null)}
              onFocus={e => showCollapsedTip(e, 'Zoeken (⌘K)')} onBlur={() => setCollapsedTip(null)}
              style={{ height: 44, borderRadius: 9, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><span className="sidebar-collapsed-icon"><IconSearch size={20} /></span></button>}
          </nav>
          <div style={{ width: '100%', padding: '10px 8px', boxSizing: 'border-box', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <NotificationBell />
            {profile?.memberId ? (demoRoute
              ? <button onClick={openEdit} aria-label="Mijn profiel" title="Mijn profiel" style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer' }}><UserAvatar memberId={profile.memberId} size={32} /></button>
              : <Link href={`/profile/${profile.memberId}`} aria-label="Mijn profiel" title="Mijn profiel"><UserAvatar memberId={profile.memberId} size={32} /></Link>) : null}
            <button onClick={cycleTheme} aria-label="Thema wijzigen" title={`Thema: ${(THEMES.find(t => t.value === theme) ?? THEMES[0]).label}`}
              style={{ width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'transparent', border: '1px solid var(--border-light)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              {(() => { const T = (THEMES.find(t => t.value === theme) ?? THEMES[0]).Icon; return <T size={17} /> })()}
            </button>
            <button onClick={() => setSettingsOpen(true)} aria-label="Instellingen" title="Instellingen"
              style={{ width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'transparent', border: '1px solid var(--border-light)', color: 'var(--text-secondary)', cursor: 'pointer' }}><IconSettings size={17} /></button>
          </div>
        </aside>
        {settingsOpen && <SettingsPopup onClose={() => setSettingsOpen(false)} profile={profile}
          openEdit={() => { setSettingsOpen(false); openEdit() }} theme={theme}
          setTheme={(t) => { setTheme(t); setThemePreference(t) }} signOut={signOut} />}
        {collapsedTip && typeof document !== 'undefined' && createPortal(
          <div role="tooltip" className="sidebar-collapsed-tooltip"
            style={{ left: COLLAPSED_SIDEBAR_W + 10, top: collapsedTip.top }}>
            {collapsedTip.label}
          </div>,
          document.body,
        )}
      </div>
    )
  }

  return (
    <div style={containerStyle}>
      <aside aria-label={isMobile ? 'Mobiel menu' : undefined} style={{ flex: 1, minWidth: 0, background: 'var(--bg-sidebar)', borderRight: '1px solid var(--border)', borderRadius: isMobile ? '0 18px 18px 0' : undefined, display: 'flex', flexDirection: 'column', height: isMobile ? '100dvh' : '100vh', overflow: 'hidden' }}
        onClick={e => {
          if (!isMobile || !onClose || editOrder) return
          const target = e.target as HTMLElement
          if (target.closest('a')) onClose()
        }}
      >

        {/* Mobile close button (top-right inside drawer) */}
        {isMobile && onClose && (
          <>
            <button onClick={() => setSettingsOpen(true)} aria-label="Instellingen" title="Instellingen"
              style={{ position: 'absolute', top: 12, right: 48, zIndex: 5,
                width: 32, height: 32, borderRadius: 8,
                background: 'var(--bg-hover)', border: '1px solid var(--border-light)',
                color: 'var(--text-primary)',
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                padding: 0 }}>
              <IconSettings size={16} />
            </button>
            <button onClick={onClose} aria-label="Menu sluiten"
              style={{ position: 'absolute', top: 12, right: 12, zIndex: 5,
                width: 32, height: 32, borderRadius: 8,
                background: 'var(--bg-hover)', border: '1px solid var(--border-light)',
                color: 'var(--text-primary)',
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                padding: 0 }}>
              <IconClose size={16} />
            </button>
          </>
        )}

        {/* Logo + my-avatar header */}
        <div style={{ padding: isMobile ? '20px 88px 16px 18px' : '20px 18px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexShrink: 0 }}>
          <Link href="/"
            onClick={e => { if (editOrder) e.preventDefault() }}
            style={{ textDecoration: 'none', display: 'block', minWidth: 0 }}
            onMouseEnter={e => (e.currentTarget.style.opacity = '0.8')}
            onMouseLeave={e => (e.currentTarget.style.opacity = '1')}>
            <svg width="116" height="21" viewBox="0 0 323 57" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ display: 'block', color: 'var(--sup-yellow)' }}>
              <path d="M28.1953 0L38.8008 21.0498L49.3555 0H77.5508L53.1279 37.75V57H24.4229V37.75L0 0H28.1953ZM126.141 0C142.252 0 155.305 12.75 155.254 28.5C155.254 44.25 142.252 57 126.141 57H100.749C84.6885 56.9998 71.6357 44.2498 71.6357 28.5C71.6357 12.7502 84.6375 0.000245086 100.749 0H126.141ZM191.607 28.4004L211.34 0H243.104L223.78 28.9004L243.104 57H211.34L191.607 28.4004V57H161.22V0H191.607V28.4004ZM293.887 0C309.947 1.6438e-05 323 12.75 323 28.5C323 44.25 309.998 57 293.887 57H268.495C252.434 56.9999 239.382 44.2499 239.382 28.5C239.382 12.7501 252.383 0.000120154 268.495 0H293.887ZM128.792 4.9502C122.113 0.850233 110.08 7.85003 101.974 20.5498C93.8668 33.2498 92.7446 46.9 99.4238 51C106.103 55.1 118.136 48.1003 126.243 35.4004C134.35 22.7004 135.471 9.0502 128.792 4.9502ZM296.487 4.9502C289.808 0.850206 277.775 7.84987 269.668 20.5498C261.561 33.2498 260.44 46.9 267.119 51C273.798 55.0996 285.831 48.1 293.938 35.4004C302.044 22.7006 303.217 9.05043 296.487 4.9502Z" fill="currentColor"/>
            </svg>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--sup-yellow)', letterSpacing: '0.3em', textTransform: 'uppercase', marginTop: 8 }}>PLANNING</div>
          </Link>
          {!isMobile && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button onClick={toggleCollapsed} aria-label="Menu inklappen" title="Menu inklappen"
                style={{ width: 28, height: 28, borderRadius: 7, background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20 }}>‹</button>
              {onOpenSearch && (
                <button onClick={onOpenSearch} aria-label="Zoeken" title="Zoeken (⌘K)"
                  style={{
                    width: 28, height: 28, borderRadius: 7,
                    background: 'transparent', border: 'none', cursor: 'pointer',
                    color: 'var(--text-secondary)', padding: 0,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    flexShrink: 0,
                  }}
                  onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)' }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}>
                  <IconSearch size={15} />
                </button>
              )}
              <NotificationBell />
            </div>
          )}
        </div>

        {isMobile && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: '10px 12px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
            {onOpenSearch && (
              <button onClick={onOpenSearch} aria-label="Zoeken"
                style={{ height: 36, borderRadius: 9, border: '1px solid var(--border-light)', background: 'var(--bg-card)', color: 'var(--text-secondary)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', fontSize: 13, fontWeight: 600 }}>
                <IconSearch size={18} />Zoeken
              </button>
            )}
            <NotificationBell label="Meldingen" />
          </div>
        )}

        {/* Nav */}
        <nav style={{ padding: '8px 8px', flex: '1 1 0', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>

          {/* Main nav */}
          {mainNavBeforeTodos.map(item => renderMainNavItem(item, mainNav.indexOf(item)))}

          {hydrated && agendaSection && (
            <div draggable={!editOrder}
              onDragStart={() => secDS(agendaSectionIndex)}
              onDragOver={e => secDO(e, agendaSectionIndex)}
              onDragEnd={secDE}
            >
              <SectionBlock
                section={agendaSection}
                allSections={sections}
                setAllSections={setSections}
                pathname={navigationPathname}
                onDelete={() => deleteSection(agendaSection.id)}
                editOrder={editOrder}
                isFirstSection={agendaSectionIndex === 0}
                isLastSection={agendaSectionIndex === sections.length - 1}
                onMoveSection={dir => moveSection(agendaSectionIndex, dir)}
                showToast={showToast}
                onNavigate={isMobile ? onClose : undefined}
              />
            </div>
          )}

          {mainNavFromTodos.map(item => renderMainNavItem(item, mainNav.indexOf(item)))}

          {/* Dynamic sections — draggable */}
          {hydrated && sections.map((section, idx) => section.type !== 'projects' && (
            <div key={section.id} draggable={!editOrder}
              onDragStart={() => secDS(idx)}
              onDragOver={e => secDO(e, idx)}
              onDragEnd={secDE}
            >
              <SectionBlock
                section={section}
                allSections={sections}
                setAllSections={setSections}
                pathname={navigationPathname}
                onDelete={() => deleteSection(section.id)}
                editOrder={editOrder}
                isFirstSection={idx === 0}
                isLastSection={idx === sections.length - 1}
                onMoveSection={dir => moveSection(idx, dir)}
                showToast={showToast}
                onNavigate={isMobile ? onClose : undefined}
              />
            </div>
          ))}

          {/* Add folder */}
          <div style={{ marginTop: 10, padding: '0 8px' }}>
            {addingFolder ? (
              <input ref={folderInputRef} value={folderName}
                onChange={e => setFolderName(e.target.value)}
                onBlur={() => { if (!folderName.trim()) setAddingFolder(false) }}
                onKeyDown={e => { if (e.key === 'Enter') addFolder(); if (e.key === 'Escape') { setFolderName(''); setAddingFolder(false) } }}
                placeholder="Mapnaam…"
                style={{ width: '100%', background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 6, padding: '5px 10px', color: 'var(--text-primary)', fontSize: 12, outline: 'none', boxSizing: 'border-box' }}
              />
            ) : (
              <button onClick={() => setAddingFolder(true)}
                style={{ background: 'none', border: '1px dashed var(--border)', borderRadius: 6, color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12, padding: '5px 10px', width: '100%', textAlign: 'left' }}
                onMouseEnter={e => { e.currentTarget.style.color = 'var(--text-secondary)'; e.currentTarget.style.borderColor = 'var(--text-muted)' }}
                onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.borderColor = 'var(--border)' }}>
                + Nieuwe map
              </button>
            )}
          </div>
        </nav>

        {/* Reorder toggle — small, just above footer */}
        <div style={{ padding: '4px 12px 6px', flexShrink: 0 }}>
          <button onClick={() => setEditOrder(o => !o)}
            title={editOrder ? 'Klaar met sorteren' : 'Volgorde aanpassen'}
            style={{ display: 'flex', alignItems: 'center', gap: 6,
              background: 'none', border: 'none',
              color: editOrder ? 'var(--accent)' : 'var(--text-muted)',
              cursor: 'pointer', fontSize: 11, fontWeight: 500,
              padding: '4px 6px', borderRadius: 4 }}
            onMouseEnter={e => (e.currentTarget.style.color = editOrder ? 'var(--accent)' : 'var(--text-secondary)')}
            onMouseLeave={e => (e.currentTarget.style.color = editOrder ? 'var(--accent)' : 'var(--text-muted)')}>
            <IconSort size={12} />
            {editOrder ? 'Klaar' : 'Volgorde'}
          </button>
        </div>

        {/* Footer — profile + theme + settings */}
        <div style={{ padding: '10px 12px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {profile?.memberId && demoRoute ? (
            // /demo: geen echte profielpagina — klik opent meteen de
            // edit-modal (zelfde als de 'Profiel instellen'-knop), zodat
            // een bezoeker z'n eigen naam/foto/avatar kan aanpassen.
            <button onClick={openEdit} title="Mijn demo-profiel bewerken"
              style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, background: 'none', border: 'none', cursor: 'pointer', borderRadius: 8, padding: '6px 8px', textAlign: 'left' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
              <UserAvatar memberId={profile.memberId} size={32} />
              <span style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {profile.name}
              </span>
            </button>
          ) : profile?.memberId ? (
            <Link href={`/profile/${profile.memberId}`} title="Mijn profiel"
              style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, background: 'none', border: 'none', cursor: 'pointer', borderRadius: 8, padding: '6px 8px', textAlign: 'left', textDecoration: 'none' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
              <UserAvatar memberId={profile.memberId} size={32} />
              <span style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {profile.name}
              </span>
            </Link>
          ) : (
            <button onClick={openEdit} title="Profiel instellen"
              style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, background: 'none', border: 'none', cursor: 'pointer', borderRadius: 8, padding: '6px 8px', textAlign: 'left' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
              <span style={{ width: 32, height: 32, borderRadius: '50%', flexShrink: 0, background: 'var(--overlay-medium)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: 'var(--text-muted)' }}>?</span>
              <span style={{ fontSize: 14, color: 'var(--text-muted)', fontWeight: 500 }}>Profiel instellen</span>
            </button>
          )}

          <button onClick={cycleTheme} title={`Thema: ${(THEMES.find(t => t.value === theme) ?? THEMES[0]).label}`}
            style={{ width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'transparent', border: '1px solid var(--border-light)', color: 'var(--text-secondary)', cursor: 'pointer', flexShrink: 0 }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-primary)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-secondary)')}>
            {(() => { const T = (THEMES.find(t => t.value === theme) ?? THEMES[0]).Icon; return <T size={17} /> })()}
          </button>

          <button onClick={() => setSettingsOpen(true)} title="Instellingen"
            style={{ width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'transparent', border: '1px solid var(--border-light)', color: 'var(--text-secondary)', cursor: 'pointer', flexShrink: 0 }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-primary)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-secondary)')}>
            <IconSettings size={17} />
          </button>
        </div>
      </aside>

      {settingsOpen && (
        <SettingsPopup
          onClose={() => setSettingsOpen(false)}
          profile={profile}
          openEdit={() => { setSettingsOpen(false); openEdit() }}
          theme={theme}
          setTheme={(t) => { setTheme(t); setThemePreference(t) }}
          signOut={signOut}
        />
      )}

      {/* Resize handle (desktop only) */}
      {!isMobile && (
        <div onMouseDown={onResizeMouseDown} title="Sleep om breedte aan te passen"
          style={{ width: 5, cursor: 'col-resize', flexShrink: 0, background: 'transparent', transition: 'background 0.15s' }}
          onMouseEnter={e => (e.currentTarget.style.background = 'var(--accent)')}
          onMouseLeave={e => (e.currentTarget.style.background = 'transparent')} />
      )}
    </div>
  )
}
