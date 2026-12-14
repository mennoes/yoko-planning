'use client'
import { useCategories } from '@/components/useCategories'
import { completeLinkedTask, completionTargetForProject } from '@/lib/personalCompletionClient'
import { completionState } from '@/lib/personalCompletion'
import { loadGroups, pullBoardFromRemote } from '@/lib/boardStore'
import { getBoardIds } from '@/lib/boardsRegistry'

import { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useProfile } from '@/components/ProfileContext'
import { useTeam } from '@/components/TeamContext'
import { useTeamGroups } from '@/components/useTeamGroups'
import { useMemberPopup } from '@/components/MemberPopup'
import { UserAvatar } from '@/components/UserAvatar'
import { useUndo } from '@/components/UndoContext'
import { useIsMobile } from '@/lib/useIsMobile'
import { isTeamMetadataId } from '@/lib/teamMemberIdentity'
import { currentMemberFirst } from '@/lib/currentMemberFirst'
import { IconCheckList, IconComment } from '@/components/Icon'
import { MemberWeeklyTodos } from '@/components/MemberWeeklyTodos'
import { TodoTeamProjects } from '@/components/TodoTeamProjects'
import { isIdeaTodoSection } from '@/lib/todoTeamProjects'
import initialData from '@/data/todos.json'
import teamData    from '@/data/team.json'
import { BOARD_COLORS } from '@/lib/workload'
import { getWeekStart, groupsToProjects, type Project } from '@/lib/workload'
import { loadCapacities, onCapacitiesChange, pullCapacities } from '@/lib/capacitiesStore'
import type { BoardGroup } from '@/lib/boards'
import { TextWithItemRefs } from '@/components/ItemRefChip'
import {
  loadAllTodoProjects,
  loadDoneTodoProjectKeys,
  loadMyOpenProjects,
  mergeMemberTodoItems,
} from '@/lib/todoProjectSeed'
import {
  loadCommentsFor, loadAllComments, saveComment, onCommentsUpdate,
  newCommentId, toggleReaction, type CommentThread,
} from '@/lib/commentsStore'
import { createNotification } from '@/lib/notificationsStore'
import { MentionTextarea } from '@/components/MentionTextarea'
import { ReactionRow } from '@/components/ReactionRow'

import {
  loadSections as loadTodoSections,
  saveSections as saveTodoSections,
  onTodosUpdate,
  pullFromRemote as pullTodos,
  pushToRemote   as pushTodos,
  subscribeRemoteTodos,
  markItemDeleted,
  mergeSections,
  type Section, type TodoItem, type ProjectLink,
} from '@/lib/todosStore'

// Member-id-set wordt op render uit teamData getrokken — extras (Manuel,
// freelancers etc) worden bij boot in teamData.members gemerged, dus een
// statische Set bij module-load mist die. Functie + Set in elke compute,
// goedkoop genoeg.
const memberIdSet = () => new Set(teamData.members.map(m => m.id))

function loadWorkloadProjects(): Project[] {
  // Geen seed-fallback meer: data/boards/*.json stond in de browserbundel
  // (~200 KB) terwijl de echte inhoud toch uit Supabase komt.
  return getBoardIds().flatMap(boardId => groupsToProjects(
    boardId,
    loadGroups(boardId, []),
  ))
}

// Onthoud welke project-id's de gebruiker zelf uit z'n auto-seed-lijst
// heeft gegooid, zodat ze niet bij elke pageload terugkomen. Per-device
// (localStorage). Mark-as-done in plaats van verwijderen voorkomt dit
// óók — alleen 'kruisje'-deletes belanden hier.
const REMOVED_KEY = 'yoko-todos-removed-projects'
function loadRemovedProjectIds(): Set<string> {
  if (typeof window === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(REMOVED_KEY)
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch { return new Set() }
}
function saveRemovedProjectIds(ids: Set<string>): void {
  if (typeof window === 'undefined') return
  try { localStorage.setItem(REMOVED_KEY, JSON.stringify([...ids])) } catch {}
}
function markProjectRemoved(board: string, itemId: string): void {
  const s = loadRemovedProjectIds()
  s.add(`${board}:${itemId}`)
  saveRemovedProjectIds(s)
}

// Oude cache-key — werd vóór '26 gebruikt om "ooit gezien" te tracken,
// maar dat blokkeerde óók opnieuw-gewenste projecten. Migration onder
// in TodosPage zet de niet-meer-aanwezige IDs over naar removed en
// gooit deze key weg, zodat alle huidige non-Google projecten weer
// vanzelf in je todo-lijst verschijnen.
const LEGACY_SEEDED_KEY = 'yoko-todos-seeded-projects'

// Onthoud welke seed-text-items de gebruiker heeft verwijderd zodat de
// seed-restore-effect ze niet meteen weer terugschuift. Per device, op
// `${sectionId}|${normText}`. Geldt voor de gehardcodeerde items in
// socials/reminders/kansen — zonder dit komt 'Polarsteps (renderbot)'
// terug elke render.
const REMOVED_SEED_KEY = 'yoko-todos-removed-seed-items'
function normSeedText(text: string): string { return text.trim().toLowerCase() }
function loadRemovedSeedItems(): Set<string> {
  if (typeof window === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(REMOVED_SEED_KEY)
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch { return new Set() }
}
function markSeedItemRemoved(sectionId: string, text: string): void {
  if (typeof window === 'undefined') return
  const s = loadRemovedSeedItems()
  s.add(`${sectionId}|${normSeedText(text)}`)
  try { localStorage.setItem(REMOVED_SEED_KEY, JSON.stringify([...s])) } catch {}
}
function fmtRelative(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (diff < 1)    return 'zojuist'
  if (diff < 60)   return `${diff}m geleden`
  if (diff < 1440) return `${Math.floor(diff / 60)}u geleden`
  return new Date(iso).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
}

const INITIAL_SECTIONS: Section[] = initialData.sections as Section[]
const loadSections = () => loadTodoSections(INITIAL_SECTIONS)
const saveSections = (s: Section[]) => saveTodoSections(s)

// ─── Member avatar ─────────────────────────────────────────────────────────────
function MemberAvatar({ memberId, size = 28 }: { memberId: string; size?: number }) {
  const { showMember } = useMemberPopup()
  return (
    <span
      style={{ display: 'inline-flex', flexShrink: 0, cursor: 'pointer' }}
      onClick={e => showMember(memberId, e)} title="Klik voor profiel"
    >
      <UserAvatar memberId={memberId} size={size} />
    </span>
  )
}

// ─── Reorder arrow button style ───────────────────────────────────────────────
function reorderArrowBtn(disabled: boolean): React.CSSProperties {
  return {
    background: 'var(--bg-hover)', border: '1px solid var(--border)',
    color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontSize: 12, fontWeight: 700, lineHeight: 1,
    padding: '4px 9px', borderRadius: 5, flexShrink: 0,
    opacity: disabled ? 0.4 : 1,
    minHeight: 28, minWidth: 28,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  }
}

// ─── Todo card ─────────────────────────────────────────────────────────────────
const MoveTodoContext = createContext<(item: TodoItem, from: string, to: string) => void>(() => {})

function TodoCard({
  section, isMember, onUpdate, allProjects, doneProjectKeys,
  editOrder, isFirstCard, isLastCard, onMoveCard,
  onDeleteSection, onDragStartCard, onDropOnCard, displayTitle, hideAvatar, compact,
}: {
  section: Section
  isMember: boolean
  onUpdate: (s: Section, prev?: Section) => void
  allProjects: ProjectLink[]
  doneProjectKeys: Set<string>
  editOrder: boolean
  isFirstCard: boolean
  isLastCard: boolean
  onMoveCard: (dir: -1 | 1) => void
  // Verwijderen wordt aangeboden voor niet-member secties (handmatig
  // aangemaakte categorieën). Member-secties horen bij een teamlid en
  // blijven staan.
  onDeleteSection?: () => void
  // Drag-reorder van secties zelf — onDragStartCard fired bij grijpen van
  // de handle, onDropOnCard wordt door de pagina afgehandeld.
  onDragStartCard?: () => void
  onDropOnCard?: () => void
  displayTitle?: string
  hideAvatar?: boolean
  /** Smalle kolom: kleinere kop, minder lucht. Naast elkaar op de
   *  To do's-pagina telt elke pixel hoogte voor alle kolommen tegelijk. */
  compact?: boolean
}) {
  const { profile: actingProfile } = useProfile()
  const moveTodo = useContext(MoveTodoContext)
  const [itemDropHover, setItemDropHover] = useState(false)
  const pendingToggle = useRef(new Set<string>())
  const [newText, setNewText] = useState('')
  const [editId,  setEditId]  = useState<string | null>(null)
  const [editTxt, setEditTxt] = useState('')
  const [pickerIdx, setPickerIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  // Onthouden welk item we slepen — gevuld door TodoRow.onDragStart en
  // door TodoRow.onDropOnIdx weer leeggemaakt. We gebruiken een ref omdat
  // dataTransfer in sommige browsers (Firefox) tijdens dragover de
  // payload nog niet leesbaar maakt; een ref blijft binnen 't tabblad.
  const dragFromRef = useRef<number | null>(null)
  const [popPos, setPopPos] = useState<{ top: number; left: number; width: number } | null>(null)
  const { members: liveForSection } = useTeam()
  const member = liveForSection.find(m => m.id === section.id) ?? teamData.members.find(m => m.id === section.id)
  const { showMember } = useMemberPopup()

  // Slash-picker: when the user types "/", the input becomes a project search.
  // The text after the slash filters the list. Selecting a project adds a
  // todo that's linked to it (visible as a chip on the row).
  const isSearchMode  = newText.startsWith('/')
  const searchTerm    = isSearchMode ? newText.slice(1).trim().toLowerCase() : ''
  const matches       = isSearchMode
    ? allProjects.filter(p => !searchTerm || p.name.toLowerCase().includes(searchTerm)).slice(0, 8)
    : []
  useEffect(() => { setPickerIdx(0) }, [newText])

  // Bereken popup-positie op basis van het input-veld zodat de dropdown
  // niet door overflow:hidden van de kaart wordt geclipt.
  useEffect(() => {
    if (!isSearchMode || !inputRef.current) { setPopPos(null); return }
    const compute = () => {
      const r = inputRef.current?.getBoundingClientRect()
      if (!r) return
      setPopPos({ top: r.bottom + 4, left: r.left, width: r.width })
    }
    compute()
    window.addEventListener('resize', compute)
    window.addEventListener('scroll', compute, true)
    return () => {
      window.removeEventListener('resize', compute)
      window.removeEventListener('scroll', compute, true)
    }
  }, [isSearchMode])

  function moveItem(idx: number, dir: -1 | 1) {
    const next = idx + dir
    if (next < 0 || next >= section.items.length) return
    const items = [...section.items]
    items[idx] = items[next]; items[next] = section.items[idx]
    onUpdate({ ...section, items })
  }
  // Splice-based reorder voor drag-and-drop — verplaats item van fromIdx
  // naar toIdx, alle items ertussen schuiven netjes op. Geen swap zoals
  // bij de up/down-knoppen, dus je kunt een item meerdere posities ineens
  // verschuiven.
  function moveItemTo(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx) return
    if (fromIdx < 0 || fromIdx >= section.items.length) return
    if (toIdx   < 0 || toIdx   >  section.items.length) return
    const items = [...section.items]
    const [picked] = items.splice(fromIdx, 1)
    items.splice(toIdx > fromIdx ? toIdx - 1 : toIdx, 0, picked)
    onUpdate({ ...section, items })
  }

  async function toggle(id: string) {
    const item = section.items.find(i => i.id === id)
    if (!item || pendingToggle.current.has(id)) return
    const target = item.projectRef ? completionTargetForProject(item.projectRef) : null
    if (isMember && target?.ownerIds.includes(section.id)) {
      if (actingProfile?.memberId !== section.id) {
        window.alert('Alleen dit teamlid kan zijn of haar persoonlijke taak afronden. De gezamenlijke status kun je in het item wijzigen.')
        return
      }
      pendingToggle.current.add(id)
      try { await completeLinkedTask(item.projectRef, section.id, !item.done) }
      catch (err) { window.alert(err instanceof Error ? err.message : 'Opslaan mislukt.') }
      finally { pendingToggle.current.delete(id) }
      return
    }
    const prev = { ...section, items: [...section.items] }
    onUpdate({ ...section, items: section.items.map(i => i.id === id ? { ...i, done: !i.done } : i) }, prev)
  }
  function add() {
    if (!newText.trim()) return
    const prev = { ...section, items: [...section.items] }
    onUpdate({ ...section, items: [...section.items, { id: Date.now().toString(), text: newText.trim(), done: false }] }, prev)
    setNewText('')
  }
  function addLinked(p: ProjectLink) {
    const prev = { ...section, items: [...section.items] }
    onUpdate({ ...section, items: [...section.items, {
      id: Date.now().toString(), text: p.name, done: false,
      projectRef: { board: p.board, itemId: p.itemId, name: p.name },
    }]}, prev)
    setNewText('')
  }
  function remove(id: string) {
    // Verwijdert de user een aan-een-project-gekoppelde todo, dan onthouden
    // we dat zodat de auto-seed 'm niet bij elke pageload terugbrengt.
    const target = section.items.find(i => i.id === id)
    if (!target) return
    // Expliciet gemarkeerd zodat pushToRemote 'm mag wissen op Supabase —
    // zie lib/todosStore.ts voor waarom dit veiliger is dan een impliciete
    // diff tegen de lokale array.
    markItemDeleted(id)
    if (target.projectRef) {
      markProjectRemoved(target.projectRef.board, target.projectRef.itemId)
    } else {
      // Plain-text items uit de gehardcodeerde seed (socials/reminders/
      // kansen) tracken we ook — anders schuift de seed-restore-effect
      // ze direct weer terug. Geldt ook voor menno's e.a. seed-items.
      markSeedItemRemoved(section.id, target.text)
      // Belangrijk: als de plain-text per ongeluk dezelfde naam heeft
      // als een board-project waar de eigenaar van deze sectie aan
      // gekoppeld is, zou de auto-seed 'm meteen als project-versie
      // terugbrengen. Mark ook alle matchende projecten als verwijderd
      // zodat dat niet gebeurt. Case-insensitive vergelijking op de
      // volledige tekst; partial matches negeren we (anders frustreert
      // een gedeelde naam-fragment per ongeluk andere projecten).
      const txt = target.text.trim().toLowerCase()
      if (txt) {
        for (const p of allProjects) {
          if (p.name.trim().toLowerCase() === txt) {
            markProjectRemoved(p.board, p.itemId)
          }
        }
      }
    }
    const prev = { ...section, items: [...section.items] }
    onUpdate({ ...section, items: section.items.filter(i => i.id !== id) }, prev)
  }
  function saveEdit(id: string) {
    if (!editTxt.trim()) return
    const prev = { ...section, items: [...section.items] }
    onUpdate({ ...section, items: section.items.map(i => i.id === id ? { ...i, text: editTxt } : i) }, prev)
    setEditId(null)
  }

  // Gekoppelde todo's waarvan het project op Done staat (of voorbij is)
  // halen we VOLLEDIG uit de lijst — niet in open én niet in 'afgerond',
  // gewoon weg. Handmatig afgevinkte todo-notes blijven wel in 'afgerond'.
  const completionComments = isMember ? loadAllComments() : []
  const isAutoDone = (i: TodoItem) => {
    if (!i.projectRef) return false
    if (doneProjectKeys.has(`${i.projectRef.board}:${i.projectRef.itemId}`)) return true
    if (!isMember) return false
    const target = completionTargetForProject(i.projectRef)
    return !!target && !!completionState(completionComments, target, section.id)?.done
  }
  const visible = section.items.filter(i => !isAutoDone(i))
  const open    = visible.filter(i => !i.done)
  const done    = visible.filter(i =>  i.done)

  // Splits open-items per WEEK gebaseerd op de start-datum van 't
  // gekoppelde project. Geen projectRef of geen datum → 'Deze week'
  // (= prioritair, los werk). Andere items belanden in een bucket per
  // ISO-week-startdatum. Alleen voor member-secties; een Ideeën-sectie
  // hoeft geen week-indeling.
  const todayDate = new Date()
  todayDate.setHours(0, 0, 0, 0)
  // ISO-weekstart helper (maandag 00:00 lokaal)
  const weekStartOf = (d: Date): Date => {
    const x = new Date(d); x.setHours(0, 0, 0, 0)
    const dow = (x.getDay() + 6) % 7  // ma=0, zo=6
    x.setDate(x.getDate() - dow)
    return x
  }
  const isoWeekOf = (d: Date): number => {
    const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
    const dayNum = (x.getUTCDay() + 6) % 7
    x.setUTCDate(x.getUTCDate() - dayNum + 3)
    const firstThursday = new Date(Date.UTC(x.getUTCFullYear(), 0, 4))
    const diff = (x.getTime() - firstThursday.getTime()) / 86400000
    return 1 + Math.round((diff - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7)
  }
  const thisWeekStart = weekStartOf(todayDate)
  const projectDates = new Map<string, { start: string | null; end: string | null }>()
  const childDatesByParent = new Map<string, Array<{ start: string | null; end: string | null; status: string | null }>>()
  for (const p of allProjects) {
    const key = `${p.board}:${p.itemId}`
    projectDates.set(key, { start: p.startDate ?? null, end: p.endDate ?? null })
    if (p.googleSeriesId) continue
    const marker = p.itemId.lastIndexOf('__si')
    if (marker > 0) {
      const parentKey = `${p.board}:${p.itemId.slice(0, marker)}`
      const children = childDatesByParent.get(parentKey) ?? []
      children.push({ start: p.startDate ?? null, end: p.endDate ?? p.startDate ?? null, status: p.status ?? null })
      childDatesByParent.set(parentKey, children)
    }
  }
  // Per item: welke week-start hoort 'ie bij?
  // - geen projectRef of geen datum → deze week
  // - start < deze week → loopt nog, dus deze week
  // - anders → week van de startdatum
  const weekStartIsoForItem = (i: TodoItem): string => {
    const tIso = thisWeekStart.toISOString().slice(0, 10)
    if (!i.projectRef) return tIso
    const projectKey = `${i.projectRef.board}:${i.projectRef.itemId}`
    const d = projectDates.get(projectKey)
    // Bij een langlopend hoofdproject zijn de concrete subitems leidend.
    // Pak het eerste subitem dat deze week of later nog speelt; zo belandt
    // een oud gestart project niet automatisch eeuwig onder 'Deze week'.
    const relevantChild = (childDatesByParent.get(projectKey) ?? [])
      .filter(child => (child.status ?? '').toLowerCase() !== 'done' && (!child.end || child.end >= tIso))
      .sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))[0]
    if (relevantChild?.start) {
      const childStart = new Date(relevantChild.start)
      if (!Number.isNaN(childStart.getTime())) {
        const childWeek = weekStartOf(childStart)
        return childWeek.getTime() < thisWeekStart.getTime() ? tIso : childWeek.toISOString().slice(0, 10)
      }
    }
    if (!d?.start) return tIso
    const s = new Date(d.start)
    if (Number.isNaN(s.getTime())) return tIso
    const ws = weekStartOf(s)
    return ws.getTime() < thisWeekStart.getTime() ? tIso : ws.toISOString().slice(0, 10)
  }
  const showWeekSplit = isMember
  type WeekBucket = { iso: string; label: string; items: TodoItem[] }
  const weekBuckets: WeekBucket[] = (() => {
    if (!showWeekSplit) return [{ iso: '', label: '', items: open }]
    const map = new Map<string, TodoItem[]>()
    for (const it of open) {
      if (it.projectRef) {
        const projectKey = `${it.projectRef.board}:${it.projectRef.itemId}`
        const children = childDatesByParent.get(projectKey)
        // Een hoofdproject mét geplande subitems, maar zonder één open
        // subitem vanaf deze week, heeft nu geen concrete todo en blijft weg.
        if (children && children.length > 0) {
          const hasRelevantChild = children.some(child =>
            (child.status ?? '').toLowerCase() !== 'done' &&
            (!child.end || child.end >= thisWeekStart.toISOString().slice(0, 10)))
          if (!hasRelevantChild) continue
        }
      }
      const k = weekStartIsoForItem(it)
      const arr = map.get(k) ?? []
      arr.push(it); map.set(k, arr)
    }
    const out: WeekBucket[] = []
    const thisIso = thisWeekStart.toISOString().slice(0, 10)
    const sorted = [...map.keys()].sort()
    for (const iso of sorted) {
      const d = new Date(iso)
      const wk = isoWeekOf(d)
      const mEnd = new Date(d); mEnd.setDate(mEnd.getDate() + 4)
      const fmt = (x: Date) => x.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
      const label = iso === thisIso
        ? `Deze week · W${wk}`
        : `W${wk} · ${fmt(d)} – ${fmt(mEnd)}`
      out.push({ iso, label, items: map.get(iso) ?? [] })
    }
    return out
  })()
  // Hoeveel weken vooruit zit een bucket? Wordt gebruikt voor de
  // "default-collapsed"-regel: alles vanaf 2 weken vooruit klapt
  // standaard in zodat de huidige week + volgende week direct zichtbaar
  // zijn en de rest pas op klik openvouwt.
  const weeksFromThis = (iso: string): number => {
    if (!iso) return 0
    const d = new Date(iso)
    return Math.round((d.getTime() - thisWeekStart.getTime()) / (7 * 86400000))
  }

  // Editable header — handmatige (niet-member) secties: klik op emoji of
  // titel om te bewerken. Member-secties tonen avatar + member-naam zoals
  // voorheen.
  const [editTitle, setEditTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(section.title)
  const [editEmoji, setEditEmoji] = useState(false)
  const [emojiDraft, setEmojiDraft] = useState(section.emoji)
  const folds = useCategories('todo-card:'+section.id)
  const [headerHover, setHeaderHover] = useState(false)
  function commitTitle() {
    const next = titleDraft.trim() || section.title
    if (next !== section.title) onUpdate({ ...section, title: next })
    setEditTitle(false)
  }
  function commitEmoji() {
    const next = (emojiDraft || section.emoji).slice(0, 4)
    if (next !== section.emoji) onUpdate({ ...section, emoji: next })
    setEditEmoji(false)
  }

  return (
    <div
      data-todo-section={section.id}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setItemDropHover(false) }}
      onDragOver={e => {
        if (e.dataTransfer.types.includes('application/x-yoko-todo')) {
          e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setItemDropHover(true); return
        }
        if (!onDropOnCard) return
        if (!e.dataTransfer.types.includes('application/x-yoko-todo-section')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }}
      onDrop={e => {
        setItemDropHover(false)
        const todoRaw = e.dataTransfer.getData('application/x-yoko-todo')
        if (todoRaw) {
          e.preventDefault(); e.stopPropagation()
          try {
            const payload = JSON.parse(todoRaw)
            if (payload.item?.id && typeof payload.sectionId === 'string' && payload.sectionId !== section.id) moveTodo(payload.item, payload.sectionId, section.id)
          } catch {}
          return
        }
        if (!onDropOnCard) return
        const raw = e.dataTransfer.getData('application/x-yoko-todo-section')
        if (!raw) return
        e.preventDefault()
        onDropOnCard()
      }}
      style={{ background: 'var(--bg-card)', borderRadius: 12, border: '1px solid var(--border)', outline: itemDropHover ? '2px solid var(--accent)' : undefined, overflow: 'hidden' }}>
      {/* Header */}
      <div
        className={folds.header('items')}
        onMouseEnter={() => setHeaderHover(true)}
        onMouseLeave={() => setHeaderHover(false)}
        style={{ padding: compact ? '8px 12px 7px' : '13px 16px 11px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: compact ? 7 : 9 }}>
        {folds.button('items',displayTitle || section.title)}
        {/* Drag-handle voor section-reorder — verschijnt bij hover op
            de header zodat 't een rustige standaard-view blijft. */}
        {onDragStartCard && (
          <span
            draggable
            onDragStart={e => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('application/x-yoko-todo-section', section.id)
              onDragStartCard()
            }}
            title="Sleep om volgorde van secties te wijzigen"
            style={{ cursor: 'grab', userSelect: 'none', flexShrink: 0,
              color: 'var(--text-muted)', fontSize: 16, lineHeight: 1,
              padding: '2px 4px', borderRadius: 5,
              opacity: headerHover ? 1 : 0, transition: 'opacity 0.12s' }}>⠿</span>
        )}
        {isMember && member && !hideAvatar ? (
          <MemberAvatar memberId={section.id} size={28} />
        ) : displayTitle ? (
          // Een kaart met een vaste titel ('Aanvullingen') heeft geen
          // eigen emoji; die stond er bij elke collega als los poppetje.
          null
        ) : editEmoji ? (
          <input autoFocus value={emojiDraft}
            onChange={e => setEmojiDraft(e.target.value)}
            onBlur={commitEmoji}
            onKeyDown={e => { if (e.key === 'Enter') commitEmoji(); if (e.key === 'Escape') { setEmojiDraft(section.emoji); setEditEmoji(false) } }}
            style={{ width: 32, padding: '2px 4px', fontSize: 17, textAlign: 'center', borderRadius: 4, border: '1px solid var(--accent)', background: 'var(--bg-base)', color: 'var(--text-primary)', outline: 'none' }} />
        ) : (
          <span onClick={() => { setEmojiDraft(section.emoji); setEditEmoji(true) }}
            title="Klik om emoji aan te passen"
            style={{ fontSize: compact ? 13 : 17, cursor: 'pointer', padding: '0 4px', borderRadius: 4 }}>
            {section.emoji || '📋'}
          </span>
        )}
        <h2 style={{ fontSize: compact && isMember ? 12.5 : 17, fontWeight: 700, color: compact && isMember ? 'var(--text-secondary)' : 'var(--text-primary)', margin: 0, flex: 1, letterSpacing: '-0.01em', minWidth: 0, textTransform: compact && isMember ? 'uppercase' : 'none' }}>
          {displayTitle ? (
            <span>{displayTitle}</span>
          ) : isMember && member ? (
            <span onClick={e => showMember(section.id, e)}
              title="Klik voor profiel"
              style={{ cursor: 'pointer' }}
              onMouseEnter={e => (e.currentTarget.style.color = 'var(--accent)')}
              onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-primary)')}>
              {section.title}
            </span>
          ) : editTitle ? (
            <input autoFocus value={titleDraft}
              onChange={e => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={e => { if (e.key === 'Enter') commitTitle(); if (e.key === 'Escape') { setTitleDraft(section.title); setEditTitle(false) } }}
              style={{ width: '100%', padding: '3px 6px', fontSize: 18, fontWeight: 700, borderRadius: 4, border: '1px solid var(--accent)', background: 'var(--bg-base)', color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box' }} />
          ) : (
            <span onClick={() => { setTitleDraft(section.title); setEditTitle(true) }}
              title="Klik om titel aan te passen"
              style={{ cursor: 'pointer', display: 'inline-block', padding: '1px 2px', borderRadius: 4 }}>
              {section.title}
            </span>
          )}
        </h2>
        {/* Verplaats-knoppen + delete: alleen bij hover op de header
            zodat 'r geen UI-ruis is in de standaard-view. */}
        {!editOrder && !isFirstCard && headerHover && (
          <button onClick={() => onMoveCard(-1)} title="Verplaats naar links"
            style={{ background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-secondary)',
              fontSize: 14, lineHeight: 1, padding: '4px 6px', borderRadius: 4, flexShrink: 0 }}>◀</button>
        )}
        {!editOrder && !isLastCard && headerHover && (
          <button onClick={() => onMoveCard(1)} title="Verplaats naar rechts"
            style={{ background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-secondary)',
              fontSize: 14, lineHeight: 1, padding: '4px 6px', borderRadius: 4, flexShrink: 0 }}>▶</button>
        )}
        {onDeleteSection && !editOrder && headerHover && (
          <button onClick={() => {
            if (confirm(`Sectie '${section.title}' verwijderen (incl. ${section.items.length} items)?`)) onDeleteSection()
          }} title="Sectie verwijderen"
            style={{ background: 'none', border: 'none', cursor: 'pointer',
              color: '#e2445c',
              fontSize: 17, lineHeight: 1, padding: '2px 6px', borderRadius: 4, flexShrink: 0 }}>×</button>
        )}
        {editOrder ? (
          <>
            <button onClick={() => onMoveCard(-1)} disabled={isFirstCard} title="Omhoog"
              style={reorderArrowBtn(isFirstCard)}>↑</button>
            <button onClick={() => onMoveCard(1)} disabled={isLastCard} title="Omlaag"
              style={reorderArrowBtn(isLastCard)}>↓</button>
          </>
        ) : open.length > 0 && headerHover && (
          <span style={{ fontSize: 11, color: 'var(--text-muted)', background: 'var(--bg-hover)', borderRadius: 10, padding: '1px 7px' }}>{open.length}</span>
        )}
      </div>

      {/* Open items — per-week buckets als compacte inline sub-headers.
          Items renderen we als "subitems" onder hun week-label, met
          krappere rij-padding zodat de lijst dicht op elkaar staat.
          Buckets ≥2 weken vooruit klappen standaard in (clickable). */}
      <ul style={{ listStyle: 'none', padding: '4px 0 0', margin: 0 }}>
        {showWeekSplit ? weekBuckets.map(bucket => {
          const id = 'week:'+bucket.iso
          const future = weeksFromThis(bucket.iso)>=2
          // Is dit de énige bucket en gaat 'ie over de huidige week, dan
          // zegt 'Deze week · W42' niets extra's: de weekkiezer bovenaan
          // staat al op die week. Pas zodra er meerdere weken in de kaart
          // zitten heb je het label nodig om ze uit elkaar te houden.
          const hideLabel = weekBuckets.length === 1 && weeksFromThis(bucket.iso) <= 0
          const expanded = hideLabel || !folds.closed(id,future)
          return (
            <li key={bucket.iso || 'now'} style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              <div
                style={{
                  ...weekHeaderStyle,
                  display: hideLabel ? 'none' : 'flex', alignItems: 'center', gap: 5,
                }}
              >
                {folds.button(id,bucket.label,bucket.label,future)}
                <span style={{ fontWeight: 500, opacity: 0.7 }}>· {bucket.items.length}</span>
              </div>
              {expanded && (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {bucket.items.map(item => {
                    const itemIdx = section.items.findIndex(i => i.id === item.id)
                    const openIdx = open.findIndex(i => i.id === item.id)
                    return (
                      <TodoRow key={item.id} item={item} memberId={section.id} isMember={isMember}
                        editing={editId === item.id} editTxt={editTxt}
                        editOrder={editOrder}
                        compact
                        isFirstItem={openIdx === 0}
                        isLastItem={openIdx === open.length - 1}
                        onMoveUp={() => moveItem(itemIdx, -1)}
                        onMoveDown={() => moveItem(itemIdx, 1)}
                        onToggle={() => toggle(item.id)}
                        onRemove={() => remove(item.id)}
                        onEditStart={() => { setEditId(item.id); setEditTxt(item.text) }}
                        onEditChange={setEditTxt}
                        onEditSave={() => saveEdit(item.id)}
                        onEditCancel={() => setEditId(null)}
                        dragIdx={itemIdx}
                        onDragStart={(from) => { dragFromRef.current = from }}
                        onDropOnIdx={(target) => {
                          const from = dragFromRef.current
                          if (from == null) return
                          dragFromRef.current = null
                          moveItemTo(from, target)
                        }}
                        onDragEnd={() => { dragFromRef.current = null }}
                      />
                    )
                  })}
                </ul>
              )}
            </li>
          )
        }) : open.map(item => {
          const itemIdx = section.items.findIndex(i => i.id === item.id)
          const openIdx = open.findIndex(i => i.id === item.id)
          return (
            <TodoRow key={item.id} item={item} memberId={section.id} isMember={isMember}
              editing={editId === item.id} editTxt={editTxt}
              editOrder={editOrder}
              isFirstItem={openIdx === 0}
              isLastItem={openIdx === open.length - 1}
              onMoveUp={() => moveItem(itemIdx, -1)}
              onMoveDown={() => moveItem(itemIdx, 1)}
              onToggle={() => toggle(item.id)}
              onRemove={() => remove(item.id)}
              onEditStart={() => { setEditId(item.id); setEditTxt(item.text) }}
              onEditChange={setEditTxt}
              onEditSave={() => saveEdit(item.id)}
              onEditCancel={() => setEditId(null)}
              dragIdx={itemIdx}
              onDragStart={(from) => { dragFromRef.current = from }}
              onDropOnIdx={(target) => {
                const from = dragFromRef.current
                if (from == null) return
                dragFromRef.current = null
                moveItemTo(from, target)
              }}
              onDragEnd={() => { dragFromRef.current = null }}
            />
          )
        })}
      </ul>

      {/* Done items (collapsed) */}
      {done.length > 0 && (
        <details style={{ padding: '0 0 4px' }}>
          <summary style={{ listStyle: 'none', padding: '5px 16px', fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer', userSelect: 'none' }}>
            ✓ {done.length} afgerond
          </summary>
          <ul style={{ listStyle: 'none', padding: '2px 0', margin: 0 }}>
            {done.map(item => (
              <TodoRow key={item.id} item={item} memberId={section.id} isMember={isMember}
                editing={false} editTxt=""
                dragIdx={section.items.findIndex(i => i.id === item.id)} onDragStart={() => {}}
                editOrder={false} isFirstItem={true} isLastItem={true}
                onMoveUp={() => {}} onMoveDown={() => {}}
                onToggle={() => toggle(item.id)} onRemove={() => remove(item.id)}
                onEditStart={() => {}} onEditChange={() => {}} onEditSave={() => {}} onEditCancel={() => {}}
              />
            ))}
          </ul>
        </details>
      )}

      {/* Add — type "/" to pick an existing project from any agenda */}
      <div style={{ padding: '6px 16px 12px', position: 'relative' }}>
        <input ref={inputRef}
          value={newText}
          onChange={e => setNewText(e.target.value)}
          onKeyDown={e => {
            if (isSearchMode) {
              if (e.key === 'Enter')      { const p = matches[pickerIdx]; if (p) addLinked(p) }
              else if (e.key === 'ArrowDown') { e.preventDefault(); setPickerIdx(i => Math.min(matches.length - 1, i + 1)) }
              else if (e.key === 'ArrowUp')   { e.preventDefault(); setPickerIdx(i => Math.max(0, i - 1)) }
              else if (e.key === 'Escape')    setNewText('')
            } else if (e.key === 'Enter') {
              add()
            }
          }}
          placeholder="+ Voeg toe of typ / om een project te koppelen"
          style={{ width: '100%', background: 'transparent', border: 'none', borderBottom: '1px solid transparent', color: 'var(--text-muted)', fontSize: 14.3, padding: '4px 0', outline: 'none', boxSizing: 'border-box' }}
          onFocus={e => { e.currentTarget.style.borderBottomColor = 'var(--border)'; e.currentTarget.style.color = 'var(--text-secondary)' }}
          onBlur={e => {
            e.currentTarget.style.borderBottomColor = 'transparent'
            e.currentTarget.style.color = 'var(--text-muted)'
            // Wegklikken bevestigt een gewone checklistregel. Slash-
            // zoeken blijft een expliciete projectkeuze, zodat tekst als
            // "/huisstijl" nooit per ongeluk als losse taak wordt bewaard.
            if (!isSearchMode) add()
          }}
        />
        {isSearchMode && popPos && typeof document !== 'undefined' && createPortal(
          <div style={{
            position: 'fixed', top: popPos.top, left: popPos.left, width: popPos.width,
            zIndex: 9100,
            background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8,
            boxShadow: '0 12px 32px rgba(0,0,0,0.18), 0 1px 4px rgba(0,0,0,0.08)',
            maxHeight: 280, overflowY: 'auto', padding: 4,
          }}>
            {matches.length === 0 ? (
              <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>Geen matches</div>
            ) : matches.map((p, i) => (
              <button key={`${p.board}__${p.itemId}`}
                onMouseDown={e => { e.preventDefault(); addLinked(p) }}
                onMouseEnter={() => setPickerIdx(i)}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center', gap: 8,
                  padding: '6px 10px', borderRadius: 5, textAlign: 'left',
                  background: i === pickerIdx ? 'var(--bg-hover)' : 'transparent',
                  border: 'none', cursor: 'pointer', fontSize: 13,
                  color: 'var(--text-primary)',
                }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: BOARD_COLORS[p.board] ?? '#888', flexShrink: 0 }} />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                <span style={{ fontSize: 10.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0 }}>{p.board}</span>
              </button>
            ))}
          </div>,
          document.body
        )}
      </div>
    </div>
  )
}

const weekHeaderStyle: React.CSSProperties = {
  fontSize: 10, fontWeight: 600, color: 'var(--text-muted)',
  textTransform: 'uppercase', letterSpacing: '0.06em',
  padding: '5px 14px 2px', listStyle: 'none',
  userSelect: 'none',
}

function TodoRow({ item, isMember, memberId, editing, editTxt, editOrder, isFirstItem, isLastItem, onMoveUp, onMoveDown, onToggle, onRemove, onEditStart, onEditChange, onEditSave, onEditCancel, dragIdx, onDragStart, onDropOnIdx, onDragEnd, compact }: {
  item: TodoItem; isMember: boolean; memberId: string
  editing: boolean; editTxt: string
  editOrder: boolean
  isFirstItem: boolean
  isLastItem: boolean
  onMoveUp: () => void; onMoveDown: () => void
  onToggle: () => void; onRemove: () => void
  onEditStart: () => void; onEditChange: (v: string) => void; onEditSave: () => void; onEditCancel: () => void
  // Drag-and-drop reorder (optioneel — alleen open items binnen één
  // sectie gebruiken dit; voor afgeronde items blijven de props weg).
  dragIdx?: number          // de globale item-index op de sectie
  onDragStart?: (idx: number) => void
  onDropOnIdx?: (targetIdx: number) => void
  onDragEnd?:   () => void
  // Compact: tightere rij-padding voor de week-bucket-weergave waarin
  // items als "subitems" onder een week-header staan.
  compact?: boolean
}) {
  const { members: liveForRow } = useTeam()
  const member = liveForRow.find(m => m.id === memberId) ?? teamData.members.find(m => m.id === memberId)
  const color  = member?.color ?? 'var(--accent)'
  // Drop-positie wordt afgeleid uit de cursor-Y t.o.v. het midden van de
  // rij: boven 't midden → invoegen ervóór, eronder → invoegen erna. Zo
  // kun je een item óók onder de laatste regel laten landen.
  const [dropPos, setDropPos] = useState<'before' | 'after' | null>(null)
  // Drag-reorder werkt in álle secties (algemeen én persoonlijk). De
  // isMember-gate was te beperkend — gebruikers wilden ook in Ideeën,
  // Komend en eigen categorieën items kunnen schuiven.
  const draggable = !editing && !editOrder && typeof dragIdx === 'number' && !!onDragStart

  // Comment count badge — refreshes when the threads change.
  const [commentCount, setCommentCount] = useState(0)
  const [showComments, setShowComments] = useState(false)
  useEffect(() => {
    const refresh = () => {
      const threads = loadCommentsFor('todo:' + item.id)
      setCommentCount(threads.reduce((s, t) => s + t.thread.length, 0))
    }
    refresh()
    return onCommentsUpdate(refresh)
  }, [item.id])

  return (
    <li
      onDragOver={e => {
        if (!onDropOnIdx) return
        if (!e.dataTransfer.types.includes('application/x-yoko-todo')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const r = e.currentTarget.getBoundingClientRect()
        setDropPos(e.clientY < r.top + r.height / 2 ? 'before' : 'after')
      }}
      onDragLeave={() => setDropPos(null)}
      onDrop={e => {
        const dp = dropPos
        setDropPos(null)
        if (!onDropOnIdx || typeof dragIdx !== 'number') return
        const raw = e.dataTransfer.getData('application/x-yoko-todo')
        if (!raw) return
        try {
          const payload = JSON.parse(raw)
          if (payload.sectionId !== e.currentTarget.closest('[data-todo-section]')?.getAttribute('data-todo-section')) return
        } catch { return }
        e.preventDefault()
        e.stopPropagation()
        onDropOnIdx(dp === 'after' ? dragIdx + 1 : dragIdx)
      }}
      onDragEnd={() => { setDropPos(null); onDragEnd?.() }}
      style={{ display: 'flex', alignItems: 'flex-start', gap: 6,
        padding: compact ? '1px 14px 1px 22px' : '2px 14px', position: 'relative',
        borderTop:    dropPos === 'before' ? '3px solid var(--accent)' : '3px solid transparent',
        borderBottom: dropPos === 'after'  ? '3px solid var(--accent)' : '3px solid transparent',
        transition: 'border-color 0.08s' }}
      onMouseEnter={e => {
        const btn = e.currentTarget.querySelector<HTMLElement>('.del-btn'); if (btn) { btn.style.opacity = '1'; btn.style.color = 'var(--red, #e2445c)' }
        const h   = e.currentTarget.querySelector<HTMLElement>('.drag-handle'); if (h) h.style.opacity = '1'
      }}
      onMouseLeave={e => {
        const btn = e.currentTarget.querySelector<HTMLElement>('.del-btn'); if (btn) { btn.style.opacity = '0.5'; btn.style.color = 'var(--text-muted)' }
        const h   = e.currentTarget.querySelector<HTMLElement>('.drag-handle'); if (h) h.style.opacity = '0.35'
      }}
    >
      {draggable && (
        <span
          draggable
          className="drag-handle"
          title="Sleep om te verplaatsen"
          onDragStart={e => {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('application/x-yoko-todo', JSON.stringify({ item, sectionId: e.currentTarget.closest('[data-todo-section]')?.getAttribute('data-todo-section') }))
            // Gebruik de hele rij als drag-image i.p.v. alleen het icoontje,
            // anders ziet de gebruiker bij 't slepen alleen een puntjes-glyph.
            const li = e.currentTarget.closest('li')
            if (li) e.dataTransfer.setDragImage(li, 20, 12)
            onDragStart?.(dragIdx!)
          }}
          onDragEnd={() => onDragEnd?.()}
          style={{
            cursor: 'grab', userSelect: 'none', flexShrink: 0,
            color: 'var(--text-muted)', fontSize: 16, lineHeight: 1,
            padding: '2px 2px', marginTop: 1,
            opacity: 0.35, transition: 'opacity 0.12s',
          }}
        >⠿</span>
      )}
      <button onClick={onToggle} style={{ width: 16, height: 16, minWidth: 16, borderRadius: 4, border: item.done ? 'none' : '2px solid var(--border)', background: item.done ? color : 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 2, padding: 0, flexShrink: 0 }}>
        {item.done && <svg width="10" height="8" viewBox="0 0 10 8" fill="none"><path d="M1 4L3.5 6.5L9 1" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
      </button>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {editing ? (
          <input autoFocus value={editTxt} onChange={e => onEditChange(e.target.value)}
            onBlur={onEditSave}
            onKeyDown={e => { if (e.key === 'Enter') onEditSave(); if (e.key === 'Escape') onEditCancel() }}
            style={{ width: '100%', background: 'var(--bg-hover)', border: '1px solid var(--accent)', borderRadius: 4, padding: '2px 6px', color: 'var(--text-primary)', fontSize: 16, outline: 'none' }} />
        ) : (
          <span
            onClick={editOrder ? undefined : onEditStart}
            onDoubleClick={editOrder ? undefined : onEditStart}
            title={editOrder ? undefined : 'Klik om te bewerken'}
            style={{ fontSize: 16, color: item.done ? 'var(--text-muted)' : 'var(--text-secondary)', textDecoration: item.done ? 'line-through' : 'none', cursor: editOrder ? 'default' : 'text', lineHeight: 1.25, flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
            {(() => {
              const lines = (item.text ?? '').split('\n')
              const main = lines[0] ?? ''
              const rest = lines.slice(1)
              return (
                <>
                  <TextWithItemRefs text={main} compact />
                  {rest.map((line, i) => (
                    <span key={i} style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500, lineHeight: 1.2 }}>{line}</span>
                  ))}
                </>
              )
            })()}
          </span>
        )}
        {item.projectRef && (
          <Link href={`/projects/${item.projectRef.board}`}
            title={`Open ${item.projectRef.board}-agenda`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5,
              padding: '1px 7px', borderRadius: 10,
              background: (BOARD_COLORS[item.projectRef.board] ?? '#888') + '22',
              border: `1px solid ${BOARD_COLORS[item.projectRef.board] ?? '#888'}55`,
              fontSize: 10.5, fontWeight: 700, color: 'var(--text-secondary)',
              textTransform: 'uppercase', letterSpacing: '0.04em',
              textDecoration: 'none', flexShrink: 0 }}>
            <span style={{ width: 6, height: 6, borderRadius: 2, background: BOARD_COLORS[item.projectRef.board] ?? '#888' }} />
            {item.projectRef.board}
          </Link>
        )}
      </div>
      {!editOrder && (
        <button onClick={() => setShowComments(true)}
          title={commentCount > 0 ? `${commentCount} opmerking${commentCount === 1 ? '' : 'en'}` : 'Plaats opmerking'}
          style={commentCount > 0 ? {
            // Met opmerkingen → felle 'pill' zodat je 'm in de lijst herkent
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '2px 9px', borderRadius: 999,
            background: 'var(--accent-light)',
            border: '1px solid var(--accent)',
            color: 'var(--text-primary)',
            fontSize: 11.5, fontWeight: 700,
            cursor: 'pointer', flexShrink: 0, lineHeight: 1,
          } : {
            // Geen opmerkingen → discrete iconen-knop alleen op hover prominent
            background: 'none', border: 'none', cursor: 'pointer',
            color: 'var(--text-muted)',
            fontSize: 12, padding: '2px 5px', borderRadius: 6, flexShrink: 0,
            display: 'inline-flex', alignItems: 'center', gap: 3,
            opacity: 0.45,
          }}>
          <IconComment size={commentCount > 0 ? 14 : 16} strokeWidth={1.7} />
          {commentCount > 0 && <span style={{ minWidth: 8, textAlign: 'center' }}>{commentCount}</span>}
        </button>
      )}
      {editOrder ? (
        <>
          <button onClick={onMoveUp} disabled={isFirstItem} title="Omhoog" style={reorderArrowBtn(isFirstItem)}>↑</button>
          <button onClick={onMoveDown} disabled={isLastItem} title="Omlaag" style={reorderArrowBtn(isLastItem)}>↓</button>
        </>
      ) : (
        <button className="del-btn" onClick={onRemove}
          aria-label="Verwijder"
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer',
            fontSize: 16, lineHeight: 1, padding: '4px 8px', borderRadius: 6,
            opacity: 0.5, flexShrink: 0,
            minWidth: 28, minHeight: 28,
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
      )}
      {showComments && <TodoCommentModal todoId={item.id} todoText={item.text} onClose={() => setShowComments(false)} />}
    </li>
  )
}

// ─── Comment thread modal ─────────────────────────────────────────────────────
function TodoCommentModal({ todoId, todoText, onClose }: {
  todoId: string; todoText: string; onClose: () => void
}) {
  const { profile } = useProfile()
  const [threads, setThreads] = useState<CommentThread[]>([])
  const [newReply, setNewReply] = useState('')
  const [mentionIds, setMentionIds] = useState<string[]>([])

  useEffect(() => {
    const refresh = () => setThreads(loadCommentsFor('todo:' + todoId))
    refresh()
    return onCommentsUpdate(refresh)
  }, [todoId])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const thread = threads[0]
  const replies = thread?.thread ?? []

  function addReply() {
    const body = newReply.trim()
    if (!body) return
    const reply = {
      id:        newCommentId(),
      author:    profile?.name ?? 'Iemand',
      authorId:  profile?.memberId,
      body,
      createdAt: new Date().toISOString(),
    }
    if (thread) {
      saveComment({ ...thread, thread: [...thread.thread, reply] })
    } else {
      saveComment({
        id:        newCommentId(),
        contextId: 'todo:' + todoId,
        quote:     todoText,
        thread:    [reply],
        resolved:  false,
        createdAt: new Date().toISOString(),
      })
    }
    // Notificatie per @mention. We sturen 'm naar elke unieke member_id
    // die in de tekst voorkwam (de afzender wordt automatisch overgeslagen
    // in createNotification).
    for (const rid of mentionIds) {
      createNotification({
        recipientId: rid,
        actorId:     profile?.memberId ?? null,
        kind:        'mention',
        contextKind: 'todo',
        contextId:   todoId,
        href:        '/todos',
        body:        body.length > 90 ? body.slice(0, 90) + '…' : body,
      }).catch(() => {})
    }
    setNewReply('')
    setMentionIds([])
  }

  if (typeof document === 'undefined') return null
  return createPortal(
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 9000, backdropFilter: 'blur(4px)' }} />
      <div onClick={e => e.stopPropagation()} style={{
        position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
        width: 'min(440px, 92vw)', maxHeight: '80vh', zIndex: 9001,
        background: 'var(--bg-card)', borderRadius: 12, border: '1px solid var(--border)',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
        boxShadow: '0 20px 60px rgba(0,0,0,0.4)',
      }}>
        <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>Opmerkingen</div>
          <div style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 600, lineHeight: 1.3 }}>{todoText}</div>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '10px 16px' }}>
          {replies.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic', margin: '8px 0' }}>Nog geen opmerkingen.</p>
          ) : replies.map(r => (
            <div key={r.id} style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 2 }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{r.author}</strong>
                <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{fmtRelative(r.createdAt)}</span>
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.45 }}>
                <TextWithItemRefs text={r.body} compact />
              </div>
              {profile?.memberId && thread && (
                <ReactionRow
                  reactions={r.reactions}
                  currentMemberId={profile.memberId}
                  onToggle={emoji => {
                    const updatedReply = toggleReaction(r, emoji, profile.memberId!)
                    saveComment({
                      ...thread,
                      thread: thread.thread.map(x => x.id === r.id ? updatedReply : x),
                    })
                  }}
                />
              )}
            </div>
          ))}
        </div>
        <div style={{ padding: '10px 16px 12px', borderTop: '1px solid var(--border)', display: 'flex', gap: 6 }}>
          <MentionTextarea
            value={newReply}
            onChange={setNewReply}
            onMentionsChange={setMentionIds}
            onSubmit={addReply}
            placeholder="Schrijf een opmerking… (typ @ om iemand te taggen, Cmd+Enter om te plaatsen)"
            rows={2}
          />
          <button onClick={addReply} disabled={!newReply.trim()}
            style={{ padding: '8px 14px', borderRadius: 6, border: 'none',
              background: newReply.trim() ? 'var(--accent)' : 'var(--bg-hover)',
              color: newReply.trim() ? '#000' : 'var(--text-muted)',
              fontSize: 12.5, fontWeight: 700, cursor: newReply.trim() ? 'pointer' : 'not-allowed',
              alignSelf: 'flex-end' }}>
            Plaats
          </button>
        </div>
      </div>
    </>,
    document.body,
  )
}

// ─── Page ──────────────────────────────────────────────────────────────────────
export default function TodosPage() {
  const folds = useCategories('todo-people')
  const { pushUndo } = useUndo()
  const isMobile     = useIsMobile()
  const { profile: currentProfile } = useProfile()
  const { members: liveTeam } = useTeam()
  const { groups: teamGroups, sections: teamSections, moveGroupBefore: moveTeamGroupBefore } = useTeamGroups()
  // Welke chip je nu versleept, en waar hij boven hangt. De ref is wat
  // telt tijdens het slepen: state is er pas na een render, en dragover
  // en drop kunnen in dezelfde tick volgen.
  const chipSleepRef = useRef<string | null>(null)
  const [chipSleep, setChipSleep] = useState<string | null>(null)
  const [chipDoel, setChipDoel] = useState<string | null>(null)
  const [sections, setSections] = useState<Section[]>([])
  const [hydrated, setHydrated] = useState(false)
  const [syncReady, setSyncReady] = useState(false)
  const [syncError, setSyncError] = useState(false)
  useEffect(() => {
    const handler = (e: Event) => setSyncError(!!(e as CustomEvent).detail?.error)
    window.addEventListener('yoko-todos-sync', handler)
    return () => window.removeEventListener('yoko-todos-sync', handler)
  }, [])
  const [editOrder, setEditOrder] = useState(false)
  const [memberVisibility, setMemberVisibility] = useState<Record<string, boolean>>({})
  // Mobiel: paginatitel en knoppen vreten verticale ruimte. Alles wat
  // geen weeknavigatie is, verhuist naar dit menu.
  const [pageMenuOpen, setPageMenuOpen] = useState(false)
  useEffect(() => {
    if (!pageMenuOpen) return
    // Eén tik of scroll buiten het menu sluit 'm weer.
    const close = (event: Event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-todos-page-menu]')) return
      setPageMenuOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      window.removeEventListener('scroll', close, true)
    }
  }, [pageMenuOpen])
  const [selectedTeamGroupIds, setSelectedTeamGroupIds] = useState<string[]>([])
  const [groupFilterReady, setGroupFilterReady] = useState(false)
  const groupFilterChosen = useRef(false)
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('todos-member-visibility') ?? '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) setMemberVisibility(saved)
    } catch {}
  }, [])
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('todos-visible-team-groups') ?? 'null')
      if (Array.isArray(saved) && saved.length > 0 && saved.every(id => typeof id === 'string')) {
        groupFilterChosen.current = true
        setSelectedTeamGroupIds(saved)
      }
    } catch {}
    setGroupFilterReady(true)
  }, [])
  function toggleMember(id: string, visible: boolean) {
    const next = { ...memberVisibility, [id]: visible }
    setMemberVisibility(next)
    localStorage.setItem('todos-member-visibility', JSON.stringify(next))
  }
  const [allProjects, setAllProjects] = useState<ProjectLink[]>([])
  const [doneProjectKeys, setDoneProjectKeys] = useState<Set<string>>(new Set())
  const [workloadProjects, setWorkloadProjects] = useState<Project[]>([])
  const [weekOffset, setWeekOffset] = useState(0)
  const [capacities, setCapacities] = useState<Record<string, number>>(() => loadCapacities())

  useEffect(() => {
    const refresh = () => setCapacities(loadCapacities())
    refresh()
    void pullCapacities().then(refresh)
    return onCapacitiesChange(refresh)
  }, [])

  useEffect(() => {
    setSections(loadSections())
    setAllProjects(loadAllTodoProjects())
    setDoneProjectKeys(loadDoneTodoProjectKeys())
    setWorkloadProjects(loadWorkloadProjects())
    setHydrated(true)

    // De agenda's zijn de bron van waarheid. Trek ze eerst vers binnen,
    // zodat een elders afgevinkt item niet door een oude local cache op de
    // To do-pagina blijft staan.
    void Promise.all(getBoardIds().map(boardId => pullBoardFromRemote(boardId).catch(() => false))).then(() => {
      setAllProjects(loadAllTodoProjects())
      setDoneProjectKeys(loadDoneTodoProjectKeys())
      setWorkloadProjects(loadWorkloadProjects())
    })

    pullTodos().then(remote => {
      if (remote !== null) { setSections(remote); setSyncReady(true) }
    }).catch(() => {})

    const offRemote = subscribeRemoteTodos()
    const offEvent  = onTodosUpdate(() => setSections(loadSections()))
    const onBoardUpdate = () => {
      setAllProjects(loadAllTodoProjects())
      setDoneProjectKeys(loadDoneTodoProjectKeys())
      setWorkloadProjects(loadWorkloadProjects())
    }
    window.addEventListener('yoko-board-update', onBoardUpdate)
    const offComments = onCommentsUpdate(onBoardUpdate)
    return () => {
      offRemote(); offEvent(); offComments()
      window.removeEventListener('yoko-board-update', onBoardUpdate)
    }
  }, [])

  // ── Per-member secties auto-seeden voor yoko-crew leden ───────────────────
  // Wanneer een nieuw lid via /team-admin als 'yoko' wordt toegevoegd
  // (bv. Manuel), willen we automatisch een eigen sectie in de To do's
  // zonder dat er handmatig iets gedaan hoeft te worden. Loopt na de
  // initiële sections-load zodat we de live state aanvullen i.p.v.
  // overschrijven.
  useEffect(() => {
    if (!hydrated || !syncReady || sections.length === 0) return
    if (liveTeam.length === 0) return
    const existing = new Set(sections.map(s => s.id))
    const toAdd: Section[] = []
    // Sectie-id's die de user expliciet heeft verwijderd; niet meer
    // auto-seeden, ook al staat 't lid nog in liveTeam.
    let deletedIds: Set<string> = new Set()
    try {
      const raw = localStorage.getItem('yoko-todos-deleted-sections')
      if (raw) deletedIds = new Set(JSON.parse(raw) as string[])
    } catch {}
    for (const m of liveTeam) {
      if (isTeamMetadataId(m.id)) continue
      if (m.hidden) continue
      if (m.id === 'unassigned') continue
      if (existing.has(m.id)) continue
      if (deletedIds.has(m.id)) continue
      // Yoko-crew (kind 'yoko' of nog niet gezet) -> altijd seeden.
      // Freelancers -> alleen als ze actief werk hebben in de planning,
      //   anders puilt de personal-row uit van inactive freelancers.
      if (m.kind === 'freelance') {
        const hasWork = loadMyOpenProjects(m.id).length > 0
        if (!hasWork) continue
      }
      toAdd.push({ id: m.id, title: m.name, emoji: '👤', items: [] })
    }
    if (toAdd.length === 0) return
    const next = [...sections, ...toAdd]
    setSections(next)
    saveTodoSections(next)
    pushTodos(next).catch(() => {})
  }, [hydrated, syncReady, liveTeam, sections])

  // Initial fixtures are not restored after startup: absence can be an intentional deletion.

  // ── Auto-seed open Monday-projecten per yoko-crew lid ──────────────────────
  // Voor ELKE yoko-crew sectie rollen automatisch hun toegewezen niet-
  // Google, niet-Done, niet-past-due project-items binnen — zo zie je
  // ook bij Odette/Vincent/etc. hun projecten staan, niet alleen bij
  // jezelf. De 'removed'-cache blijft per-device (jij verwijdert iets
  // uit jouw weergave; bij anderen blijft 't staan tot ze 't zelf
  // kruisjes).
  useEffect(() => {
    if (!hydrated || !syncReady || sections.length === 0 || allProjects.length === 0) return

    // Legacy-cache één keer schoonmaken (zie vorige iteratie).
    if (typeof window !== 'undefined') {
      try { localStorage.removeItem(LEGACY_SEEDED_KEY) } catch {}
    }

    const removed = loadRemovedProjectIds()
    let next = sections
    let changed = false

    for (const section of sections) {
      // Skip niet-member secties (komend, ideeen, socials, etc.).
      const isMemberSection =
        liveTeam.some(m => m.id === section.id && m.kind === 'yoko' && !m.hidden) ||
        // Fallback: hardcoded YOKO_IDS voor leden die nog niet in de
        // team_members tabel staan (pre-migratie).
        ['menno','vincent','odette','anne-fleur','kars'].includes(section.id)
      if (!isMemberSection) continue

      const memberProjects = loadMyOpenProjects(section.id)
      const existingItemIds = new Set(
        section.items
          .map(i => i.projectRef?.itemId)
          .filter((x): x is string => !!x)
      )
      const toAdd = memberProjects.filter(p => {
        if (sections.some(s => s.items.some(i => i.projectRef?.board === p.board && i.projectRef.itemId === p.itemId && i.projectRef.movedFromSections?.includes(section.id)))) return false
        const key = `${p.board}:${p.itemId}`
        if (removed.has(key))              return false
        if (existingItemIds.has(p.itemId)) return false
        return true
      })
      if (toAdd.length === 0) continue

      const newItems: TodoItem[] = toAdd.map(p => ({
        id: `auto-${section.id}-${p.board}-${p.itemId}`,
        text: p.name,
        done: false,
        projectRef: { board: p.board, itemId: p.itemId, name: p.name },
      }))
      next = next.map(s => s.id === section.id ? { ...s, items: [...s.items, ...newItems] } : s)
      changed = true
    }

    if (!changed) return
    setSections(next)
    saveTodoSections(next)
  }, [currentProfile?.memberId, hydrated, syncReady, sections, allProjects, liveTeam])

  // ── Dedup: duplicate todo's binnen één sectie opruimen ─────────────────────
  // Kan ontstaan door 1) de oude pull/merge-bug (al gefixt, maar bestaande
  // duplicaten bleven staan) of 2) twee tabbladen/toestellen die
  // onafhankelijk hetzelfde project auto-seeden vóórdat ze elkaars
  // toevoeging hebben gepulled — elk met een eigen unieke auto-${...}-id,
  // dus de existingItemIds-check in de auto-seed hierboven kan dat niet
  // voorkomen. Dedup is per SECTIE (niet globaal): hetzelfde project mag
  // legitiem in de secties van meerdere eigenaars staan, dat is geen bug.
  // Bij een duplicaat houden we de EERSTE aan (blijft z'n huidige positie/
  // volgorde behouden) en nemen we 'done: true' over als een van de
  // duplicaten al was afgevinkt — zo verlies je nooit een bevestigde
  // toggle door de opruiming zelf.
  useEffect(() => {
    if (!hydrated || sections.length === 0) return
    let changed = false
    const next = sections.map(s => {
      if (isIdeaTodoSection(s)) return s
      const byKey = new Map<string, TodoItem>()
      const order: string[] = []
      for (const item of s.items) {
        const key = item.projectRef
          ? `pr:${item.projectRef.board}:${item.projectRef.itemId}`
          : `tx:${item.text.trim().toLowerCase()}`
        const existing = byKey.get(key)
        if (!existing) {
          byKey.set(key, item)
          order.push(key)
        } else {
          changed = true
          markItemDeleted(item.id)
          if (item.done && !existing.done) byKey.set(key, { ...existing, done: true })
        }
      }
      const deduped = order.map(k => byKey.get(k)!)
      if (deduped.length === s.items.length) return s
      return { ...s, items: deduped }
    })
    if (!changed) return
    setSections(next)
    saveTodoSections(next)
  }, [hydrated, sections])

  function updateSection(updated: Section, prev?: Section) {
    const next = sections.map(s => s.id === updated.id ? updated : s)
    setSections(next)
    saveSections(next)
    if (prev) {
      pushUndo(() => {
        const reverted = sections.map(s => s.id === prev.id ? prev : s)
        setSections(reverted)
        saveSections(reverted)
      })
    }
  }

  function moveTodo(item: TodoItem, from: string, to: string) {
    if (from === to || !sections.some(s => s.id === to) || !sections.some(s => s.id === from)) return
    const stored = sections.find(s => s.id === from)?.items.find(i => i.id === item.id) ?? item
    const moved = { ...stored, ...(stored.projectRef ? { projectRef: {
      ...stored.projectRef, movedFromSections: [...new Set([...(stored.projectRef.movedFromSections ?? []), from])].filter(id => id !== to),
    } } : {}) }
    const before = sections
    const next = sections.map(s => ({ ...s, items: [
      ...s.items.filter(i => i.id !== item.id), ...(s.id === to ? [moved] : []),
    ] }))
    setSections(next); saveSections(next)
    pushUndo(() => { setSections(before); saveSections(before) }, 'Taak verplaatst')
  }

  function moveCard(sectionId: string, dir: -1 | 1) {
    const idx = sections.findIndex(s => s.id === sectionId)
    if (idx < 0) return
    const target = sections[idx]
    const isMember = memberIdSet().has(target.id)
    // Find neighbour within the same group (general vs personal)
    const groupIndices = sections
      .map((s, i) => ({ i, member: memberIdSet().has(s.id) }))
      .filter(x => x.member === isMember && !isIdeaTodoSection(sections[x.i]) && sections[x.i] !== upcoming)
      .map(x => x.i)
    const posInGroup = groupIndices.indexOf(idx)
    const nextPos    = posInGroup + dir
    if (nextPos < 0 || nextPos >= groupIndices.length) return
    const swapWith = groupIndices[nextPos]
    const next = [...sections]
    next[idx] = sections[swapWith]; next[swapWith] = target
    setSections(next)
    saveSections(next)
  }

  // Drag-reorder van secties: ref houdt bij wélke sectie we slepen, drop op
  // een andere sectie verschuift hem ervóór (positie van target).
  const dragSectionRef = useRef<string | null>(null)
  function dropSectionOn(targetId: string) {
    const from = dragSectionRef.current
    dragSectionRef.current = null
    if (!from || from === targetId) return
    const next = [...sections]
    const fromIdx = next.findIndex(s => s.id === from)
    const toIdx   = next.findIndex(s => s.id === targetId)
    if (fromIdx < 0 || toIdx < 0) return
    const [moved] = next.splice(fromIdx, 1)
    // Cross-block detectie: sleep je een algemene sectie OP een persoonlijke
    // (of andersom), dan stempelen we 't kind-flag zodat de getroffen
    // sectie in 't andere blok terechtkomt. memberIdSet().has(s.id) blijft
    // de impliciete fallback voor teamleden zonder expliciete kind-flag.
    const target = sections[toIdx]
    const movedIsPersonal  = isPersonalSection(moved)
    const targetIsPersonal = isPersonalSection(target)
    let adjusted = moved
    if (movedIsPersonal && !targetIsPersonal) {
      adjusted = { ...moved, kind: 'general' as const }
    } else if (!movedIsPersonal && targetIsPersonal) {
      adjusted = { ...moved, kind: 'personal' as const }
    }
    next.splice(toIdx, 0, adjusted)
    setSections(next)
    saveSections(next)
  }

  function addSection() {
    const title = prompt('Naam van de nieuwe sectie?')?.trim()
    if (!title) return
    const id = `cat_${Date.now().toString(36)}`
    const fresh: Section = { id, title, emoji: '📋', items: [] }
    // Plaats 'm tussen general en personal — net na de laatste niet-member
    // sectie zodat-ie meteen bovenaan staat in 't 'algemeen' blok.
    const lastGeneralIdx = sections.map((s, i) => memberIdSet().has(s.id) ? -1 : i).reduce((m, i) => i > m ? i : m, -1)
    const insertAt = lastGeneralIdx + 1
    const next = [...sections.slice(0, insertAt), fresh, ...sections.slice(insertAt)]
    setSections(next)
    saveSections(next)
  }

  function deleteSection(id: string) {
    if (memberIdSet().has(id)) return  // hard-coded seed-leden beschermen
    const next = sections.filter(s => s.id !== id)
    setSections(next)
    saveSections(next)
    // Onthoud dat de gebruiker deze sectie expliciet heeft verwijderd
    // — anders zou de auto-seed-loop hieronder 'm bij elke refresh
    // weer terugbrengen omdat het id in liveTeam staat.
    try {
      const raw = localStorage.getItem('yoko-todos-deleted-sections')
      const set = new Set<string>(raw ? JSON.parse(raw) : [])
      set.add(id)
      localStorage.setItem('yoko-todos-deleted-sections', JSON.stringify([...set]))
    } catch {}
  }

  // 'Persoonlijk' = sectie hoort bij een teamlid (id matched in seed OF
  // liveTeam) ÓF de gebruiker heeft 'm expliciet als personal gemarkeerd
  // via een drag naar de persoonlijk-rij. liveTeam meenemen is cruciaal
  // voor leden die alleen in team_members staan (zoals Manuel) — anders
  // zouden ze als 'algemeen' bovenaan blijven hangen.
  const liveTeamIds = new Set(liveTeam.map(m => m.id))
  const isPersonalSection = (s: Section) =>
    s.kind === 'personal'
    || (s.kind !== 'general' && (memberIdSet().has(s.id) || liveTeamIds.has(s.id)))
  const shared = sections.filter(s => !isPersonalSection(s) && !isIdeaTodoSection(s))
  const upcoming = shared.find(s => s.title.trim().toLowerCase() === 'komend')
  const general = shared.filter(s => s !== upcoming)
  // Persoonlijke secties verbergen voor inactieve freelancers: anders
  // staat de hele freelancers-lijst altijd onderaan ook als ze nu geen
  // werk hebben. Yoko-crew (kind 'yoko' of nog niet gezet) tonen we
  // altijd. Sectie met items > 0 tonen we sowieso (gebruiker heeft er
  // actief iets in zitten).
  const personalSections = currentMemberFirst(
    sections.filter(isPersonalSection),
    currentProfile?.memberId,
  )
  const personalBase = personalSections
    .map(s => ({ ...s, items: mergeMemberTodoItems(s.items, s.id) }))
    .filter(s => {
      if (typeof memberVisibility[s.id] === 'boolean') return memberVisibility[s.id]
      if (s.items.length > 0) return true
      const m = liveTeam.find(lt => lt.id === s.id)
      if (!m) return true
      if (m.kind !== 'freelance') return true
      return loadMyOpenProjects(s.id).length > 0
    })

  const customGroupByMember = new Map<string, string>()
  for (const group of [...teamGroups].sort((a, b) => a.position - b.position)) {
    for (const memberId of group.memberIds) {
      if (!customGroupByMember.has(memberId)) customGroupByMember.set(memberId, `custom:${group.id}`)
    }
  }
  function teamGroupIdForMember(memberId: string): string {
    const custom = customGroupByMember.get(memberId)
    if (custom) return custom
    const member = liveTeam.find(candidate => candidate.id === memberId)
    if (member?.inactive) return 'base:inactive'
    if (member?.kind === 'freelance') return 'base:freelance'
    if (member?.kind === 'unassigned') return 'base:unassigned'
    return 'base:yoko'
  }

  const personalMemberIds = new Set(personalSections.map(section => section.id))
  const usedTeamGroupIds = new Set([...personalMemberIds].map(teamGroupIdForMember))
  // Eén volgorde voor de hele app: dezelfde lijst als het venster
  // 'Mensen & capaciteit' op de planning. Hier stond een eigen
  // volgorde — eerst je eigen teams, dan de vaste blokken op een vaste
  // plek — en die kon dus niet overeenkomen met wat je daar instelde.
  const sectieChip: Record<string, { id: string; naam: string }> = {
    __yoko__:      { id: 'base:yoko',       naam: 'Studio Yoko' },
    __freelance__: { id: 'base:freelance',  naam: 'Freelancers' },
    __inactive__:  { id: 'base:inactive',   naam: 'Inactief' },
    __overig__:    { id: 'base:unassigned', naam: 'Niet toegewezen' },
  }
  const teamFilterOptions = teamSections
    .map(section => {
      const vast = sectieChip[section.id]
      return vast
        ? { id: vast.id, name: vast.naam, color: section.color, sectionId: section.id }
        : { id: `custom:${section.id}`, name: section.name, color: section.color, sectionId: section.id }
    })
    .filter(option => usedTeamGroupIds.has(option.id))

  useEffect(() => {
    if (!groupFilterReady || groupFilterChosen.current || teamFilterOptions.length === 0) return
    const ownGroup = currentProfile?.memberId ? teamGroupIdForMember(currentProfile.memberId) : null
    const initial = ownGroup && teamFilterOptions.some(group => group.id === ownGroup)
      ? [ownGroup]
      : [teamFilterOptions[0].id]
    setSelectedTeamGroupIds(initial)
  }, [groupFilterReady, currentProfile?.memberId, teamFilterOptions.map(group => group.id).join('|')])

  const selectedTeamGroupSet = new Set(selectedTeamGroupIds)
  const personal = groupFilterReady
    ? personalBase.filter(section => selectedTeamGroupSet.has(teamGroupIdForMember(section.id)))
    : []

  function updateTeamGroupFilter(next: string[]) {
    groupFilterChosen.current = true
    setSelectedTeamGroupIds(next)
    localStorage.setItem('todos-visible-team-groups', JSON.stringify(next))
  }

  function toggleTeamGroupFilter(groupId: string) {
    const next = new Set(selectedTeamGroupIds)
    if (next.has(groupId)) {
      if (next.size === 1) return
      next.delete(groupId)
    }
    else next.add(groupId)
    updateTeamGroupFilter([...next])
  }

  const visibleWeekStart = new Date(getWeekStart(new Date()))
  visibleWeekStart.setDate(visibleWeekStart.getDate() + weekOffset * 7)
  const visibleWeekEnd = new Date(visibleWeekStart)
  visibleWeekEnd.setDate(visibleWeekEnd.getDate() + 4)
  const weekRange = `${visibleWeekStart.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })} – ${visibleWeekEnd.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })}`

  // De week hoort bij de persoonlijke kolommen: alleen die veranderen
  // mee. Boven in de paginakop stond 'ie los van waar je 'm voor
  // gebruikt, met de algemene secties ertussen.
  const weekNav = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
      <button onClick={() => setWeekOffset(offset => offset - 1)} title="Vorige week"
        style={{ width: 32, height: 32, borderRadius: 7, border: '1px solid var(--border-light)', background: 'var(--bg-card)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 17 }}>‹</button>
      <button onClick={() => setWeekOffset(0)} title="Naar deze week"
        style={{ minWidth: 138, height: 32, padding: '0 10px', borderRadius: 7, border: weekOffset === 0 ? '1px solid var(--accent)' : '1px solid var(--border-light)', background: weekOffset === 0 ? 'var(--accent-light)' : 'var(--bg-card)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 11.5, fontWeight: 700 }}>
        {weekOffset === 0 ? `Deze week · ${weekRange}` : weekOffset === -1 ? `Vorige week · ${weekRange}` : weekOffset === 1 ? `Volgende week · ${weekRange}` : weekRange}
      </button>
      <button onClick={() => setWeekOffset(offset => offset + 1)} title="Volgende week"
        style={{ width: 32, height: 32, borderRadius: 7, border: '1px solid var(--border-light)', background: 'var(--bg-card)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 17 }}>›</button>
    </div>
  )

  function memberCapacity(memberId: string): number {
    return capacities[memberId]
      ?? liveTeam.find(member => member.id === memberId)?.weeklyCapacity
      ?? teamData.members.find(member => member.id === memberId)?.weeklyCapacity
      ?? 40
  }

  function extrasOnly(section: Section): Section {
    return { ...section, items: section.items.filter(item => !item.projectRef) }
  }

  function updateExtras(original: Section, updated: Section, previous?: Section) {
    const linked = original.items.filter(item => !!item.projectRef)
    const previousFull = previous
      ? { ...original, items: [...linked, ...previous.items] }
      : undefined
    updateSection({ ...original, items: [...linked, ...updated.items] }, previousFull)
  }

  const teamGroupPicker = (
    <div data-todo-team-group-filter style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', minWidth: 0 }}>
      {teamFilterOptions.map(group => {
        const selected = selectedTeamGroupSet.has(group.id)
        const count = personalBase.filter(section => teamGroupIdForMember(section.id) === group.id).length
        return <button key={group.id} type="button" aria-pressed={selected}
          title={(selected && selectedTeamGroupSet.size === 1
            ? `Klik om alle groepen weer te tonen · shift-klik om '${group.name}' los te zetten`
            : `Klik om alleen '${group.name}' te tonen · shift-klik om 'm erbij te zetten`)
            + ' · sleep om de volgorde te veranderen (geldt ook op de planning)'}
          // Verslepen verandert de volgorde van de secties, en die is
          // gedeeld met de planning: wat je hier verschuift staat daar
          // ook anders.
          draggable
          onDragStart={event => {
            chipSleepRef.current = group.sectionId
            setChipSleep(group.sectionId)
            event.dataTransfer.effectAllowed = 'move'
            // Firefox start geen sleep zonder data.
            event.dataTransfer.setData('text/plain', group.sectionId)
          }}
          onDragOver={event => {
            const bron = chipSleepRef.current
            if (!bron || bron === group.sectionId) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setChipDoel(group.sectionId)
          }}
          onDragLeave={() => setChipDoel(doel => doel === group.sectionId ? null : doel)}
          onDrop={event => {
            event.preventDefault()
            const bron = chipSleepRef.current ?? event.dataTransfer.getData('text/plain')
            chipSleepRef.current = null
            setChipSleep(null); setChipDoel(null)
            if (!bron || bron === group.sectionId) return
            void moveTeamGroupBefore(bron, group.sectionId)
          }}
          onDragEnd={() => { chipSleepRef.current = null; setChipSleep(null); setChipDoel(null) }}
          onClick={event => {
            // Klikken = springen naar één groep; dat is wat je meestal
            // bedoelt. Erbij zetten doe je met shift (of cmd/ctrl).
            if (event.shiftKey || event.metaKey || event.ctrlKey) { toggleTeamGroupFilter(group.id); return }
            // Nog een keer op de enige actieve groep = weer alles tonen.
            if (selected && selectedTeamGroupSet.size === 1) {
              updateTeamGroupFilter(teamFilterOptions.map(option => option.id))
              return
            }
            updateTeamGroupFilter([group.id])
          }}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 9px', border: 0, borderRadius: 8,
            background: selected ? 'var(--text-primary)' : 'var(--bg-hover)', color: selected ? 'var(--bg-card)' : 'var(--text-secondary)',
            fontSize: 11.5, fontWeight: 700, cursor: chipSleep ? 'grabbing' : 'pointer',
            opacity: chipSleep === group.sectionId ? 0.4 : 1,
            boxShadow: chipDoel === group.sectionId ? 'inset 3px 0 0 0 var(--accent)' : undefined }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: group.color }} />
          {group.name}<span style={{ opacity: 0.58 }}>{count}</span>
        </button>
      })}
      <button type="button" onClick={() => updateTeamGroupFilter(teamFilterOptions.map(group => group.id))}
        style={{ padding: '6px 9px', border: 0, borderRadius: 8, background: 'transparent', color: 'var(--text-muted)', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
        Alles
      </button>
    </div>
  )

  // De personen stonden achter een dichtgeklapte 'Personen tonen /
  // verbergen'. Je moest dus eerst iets openklappen om te zien wie er
  // überhaupt zijn. Nu staat de rij er altijd; aangevinkt is zichtbaar.
  const peoplePicker = (
    // Eén regel die nooit afbreekt, met een vaste hoogte. Dat is wat het
    // verspringen bij het wisselen van groep veroorzaakte: een groep met
    // meer mensen liet deze rij naar twee regels lopen, en alles eronder
    // schoof dus een regel omlaag. Past 'ie niet, dan scroll je 'm
    // horizontaal — de hoogte blijft hoe dan ook gelijk.
    <div data-todo-people-filter
      style={{ display: 'flex', flexWrap: 'nowrap', gap: 14, margin: '0 0 18px',
        height: 34, alignItems: 'center', overflowX: 'auto', overflowY: 'hidden' }}>
      {personalSections.filter(section => selectedTeamGroupSet.has(teamGroupIdForMember(section.id))).map(s => {
        const zichtbaar = personal.some(p => p.id === s.id)
        const naam = liveTeam.find(m => m.id === s.id)?.name ?? s.title
        return (
          <label key={s.id}
            title={zichtbaar ? `${naam} verbergen` : `${naam} tonen`}
            style={{ display: 'flex', gap: 7, alignItems: 'center', cursor: 'pointer',
              flexShrink: 0, opacity: zichtbaar ? 1 : 0.45 }}>
            <input type="checkbox" checked={zichtbaar} onChange={e => toggleMember(s.id, e.target.checked)} />
            <MemberAvatar memberId={s.id} size={30} />
            <span style={{ fontSize: 14, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{naam}</span>
          </label>
        )
      })}
    </div>
  )
  if (!hydrated) return null

  return (
    <MoveTodoContext.Provider value={moveTodo}>
    <div style={{ maxWidth: 1900, padding: isMobile ? '60px 16px 60px' : '44px 36px 80px' }}>
      {/* Mobiel: geen paginakop. Het menu zegt al waar je bent, en de
          titel + losse knoppen kostten een kwart scherm. Alleen de
          weeknavigatie blijft staan; de rest zit achter '…'. */}
      {isMobile ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 14 }}>
          <button onClick={() => setWeekOffset(offset => offset - 1)} aria-label="Vorige week"
            style={{ width: 34, height: 34, borderRadius: 8, border: '1px solid var(--border-light)', background: 'var(--bg-card)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 17, flexShrink: 0 }}>‹</button>
          <button onClick={() => setWeekOffset(0)}
            style={{ flex: 1, minWidth: 0, height: 34, padding: '0 8px', borderRadius: 8, border: weekOffset === 0 ? '1px solid var(--accent)' : '1px solid var(--border-light)', background: weekOffset === 0 ? 'var(--accent-light)' : 'var(--bg-card)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {weekRange}
          </button>
          <button onClick={() => setWeekOffset(offset => offset + 1)} aria-label="Volgende week"
            style={{ width: 34, height: 34, borderRadius: 8, border: '1px solid var(--border-light)', background: 'var(--bg-card)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 17, flexShrink: 0 }}>›</button>
          <div data-todos-page-menu style={{ position: 'relative', flexShrink: 0 }}>
            <button onClick={() => setPageMenuOpen(open => !open)} aria-label="Meer opties" aria-expanded={pageMenuOpen}
              style={{ width: 34, height: 34, borderRadius: 8, border: '1px solid var(--border-light)', background: editOrder ? 'var(--accent)' : 'var(--bg-card)', color: editOrder ? '#fff' : 'var(--text-primary)', cursor: 'pointer', fontSize: 17, lineHeight: 1 }}>⋯</button>
            {pageMenuOpen && (
              <>
                {/* Een los overlay-div bleek onder de kaarten te vallen
                    (stacking context verderop in de pagina), dus sluiten
                    doen we met een document-listener — werkt ongeacht
                    waar je tikt en ook bij scrollen. */}
                <div style={{ position: 'absolute', top: 38, right: 0, zIndex: 41, minWidth: 190,
                  background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10,
                  boxShadow: '0 10px 30px rgba(0,0,0,0.3)', overflow: 'hidden' }}>
                  <button onClick={() => { setPageMenuOpen(false); addSection() }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', padding: '11px 14px', background: 'none', border: 'none', color: 'var(--text-primary)', fontSize: 13.5, cursor: 'pointer' }}>
                    + Nieuwe sectie
                  </button>
                  <button onClick={() => { setPageMenuOpen(false); setEditOrder(order => !order) }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', padding: '11px 14px', background: 'none', border: 'none', borderTop: '1px solid var(--border-light)', color: 'var(--text-primary)', fontSize: 13.5, cursor: 'pointer' }}>
                    {editOrder ? 'Klaar met sorteren' : 'Volgorde aanpassen'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 32 }}>
        <h1 style={{ fontSize: isMobile ? 24 : 32, fontWeight: 700, color: 'var(--text-primary)', margin: 0, letterSpacing: '-0.03em', flex: 1, display: 'flex', alignItems: 'center', gap: 12 }}>
          <IconCheckList size={isMobile ? 22 : 28} />
          To do&apos;s
        </h1>
        <button onClick={addSection}
          title="Nieuwe sectie aanmaken"
          style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)',
            background: 'var(--bg-card)', color: 'var(--text-secondary)',
            fontSize: 12, fontWeight: 600, cursor: 'pointer', flexShrink: 0 }}
          onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
          onMouseLeave={e => (e.currentTarget.style.background = 'var(--bg-card)')}>
          + Nieuwe sectie
        </button>
        <button onClick={() => setEditOrder(o => !o)}
          style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)',
            background: editOrder ? 'var(--accent)' : 'var(--bg-card)',
            color: editOrder ? '#fff' : 'var(--text-secondary)',
            fontSize: 12, fontWeight: 600, cursor: 'pointer', flexShrink: 0 }}>
          {editOrder ? 'Klaar' : 'Volgorde'}
        </button>
      </div>
      )}

      {syncError && <p role="alert">Wijzigingen zijn nog niet online opgeslagen. We proberen het opnieuw zodra verbinding mogelijk is.</p>}
      <TodoTeamProjects>
        {upcoming && <TodoCard key={upcoming.id} section={upcoming} isMember={false} compact
          onUpdate={updateSection} allProjects={allProjects} doneProjectKeys={doneProjectKeys}
          editOrder={editOrder} isFirstCard isLastCard onMoveCard={() => {}}
          onDeleteSection={() => deleteSection(upcoming.id)} />}
      </TodoTeamProjects>
      {isMobile ? (() => {
        // Op mobiel: alle persoonlijke kaarten stacken we volledig onder
        // elkaar (eigen kaart bovenaan). De horizontale scroll-rij die
        // hier eerder stond werkte averechts — Odette's kaart viel af aan
        // de rechterkant, gebruikers moesten extra swipen om collega's
        // te zien. Stacking is voorspelbaarder en matched het desktop-
        // gedrag dichter.
        return (
          <>
            {/* Geen 'Persoonlijk'-kop: er staat niets boven om van te
                scheiden, en de namen zeggen 't al. */}
            {teamGroupPicker}
            {peoplePicker}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 22, marginBottom: 28 }}>
              {personal.map((section, index) => {
                const member = liveTeam.find(item => item.id === section.id)
                const additions = extrasOnly(section)
                return <section key={section.id}>
                  <div className={folds.header(section.id)} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 9 }}>
                    {folds.button(section.id,member?.name ?? section.title)}
                    <MemberAvatar memberId={section.id} size={34} />
                    <div><strong style={{ color: 'var(--text-primary)', fontSize: 16 }}>{member?.name ?? section.title}</strong><div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{memberCapacity(section.id)}u per week</div></div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10 }}>
                    {/* compact: zonder de kop 'To do's · uit Agenda &
                        Planning', die bij elke collega opnieuw stond. */}
                    <MemberWeeklyTodos compact memberId={section.id} projects={workloadProjects} capacity={memberCapacity(section.id)} weekOffset={weekOffset} />
                    <TodoCard section={additions} isMember={true} compact
                      displayTitle="Aanvullingen" hideAvatar
                      onUpdate={(updated, previous) => updateExtras(section, updated, previous)}
                      allProjects={allProjects} doneProjectKeys={doneProjectKeys}
                      editOrder={editOrder} isFirstCard={index === 0} isLastCard={index === personal.length - 1}
                      onMoveCard={dir => moveCard(section.id, dir)} />
                  </div>
                </section>
              })}
            </div>

            {general.length > 0 && personal.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
                <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Algemeen</span>
                <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12 }}>
              {general.map((s, i) => (
                <TodoCard key={s.id} section={s} isMember={false} onUpdate={updateSection} compact
                  allProjects={allProjects}
                  doneProjectKeys={doneProjectKeys}
                  editOrder={editOrder}
                  isFirstCard={i === 0}
                  isLastCard={i === general.length - 1}
                  onMoveCard={dir => moveCard(s.id, dir)}
                  onDeleteSection={() => deleteSection(s.id)}
                  onDragStartCard={() => { dragSectionRef.current = s.id }}
                  onDropOnCard={() => dropSectionOn(s.id)} />
              ))}
            </div>
          </>
        )
      })() : (() => {
        // Desktop: overige algemene kaarten boven personal.
        // Wat niet in de eerste regel past wrapt vanzelf naar de tweede.
        // De algemene rij telde zijn kolommen op basis van het AANTAL
        // PERSONEN. Stonden er meer algemene secties dan personen, dan
        // wrapte de rest naar een tweede regel. Nu bepaalt het aantal
        // secties zelf de kolommen: altijd één regel, en past 't niet op
        // 't scherm dan scroll je horizontaal.
        const generalCols = Math.max(1, general.length)
        // Smaller dan de 340px van hiervoor: zo passen er meer naast
        // elkaar vóór de scrollbar nodig is.
        const COL_MIN = 250
        const rowStyle = {
          display: 'grid',
          gridTemplateColumns: `repeat(${generalCols}, minmax(${COL_MIN}px, 1fr))`,
          gap: 12,
          alignItems: 'start',
          overflowX: 'auto' as const,
          paddingBottom: 6,
        }
        return (
          <>
            {general.length > 0 && <div style={{ ...rowStyle, marginBottom: 28 }}>
              {general.map((s, i) => (
                <TodoCard key={s.id} section={s} isMember={false} onUpdate={updateSection} compact
                  allProjects={allProjects}
                  doneProjectKeys={doneProjectKeys}
                  editOrder={editOrder}
                  isFirstCard={i === 0}
                  isLastCard={i === general.length - 1}
                  onMoveCard={dir => moveCard(s.id, dir)}
                  onDeleteSection={() => deleteSection(s.id)}
                  onDragStartCard={() => { dragSectionRef.current = s.id }}
                  onDropOnCard={() => dropSectionOn(s.id)} />
              ))}
            </div>}
            {/* Kop van de persoonlijke sectie: de week staat links, want
                alleen deze kolommen veranderen ermee, en de groepen staan
                er direct naast. Eerder stond hier het woord 'Persoonlijk'
                met de week helemaal rechts en de groepen op een eigen
                regel eronder — drie regels voor wat op één past. */}
            {/* Let op de voorwaarde: personalBase, niet personal. Kies je
                een groep waar niemand in zit, dan is personal leeg — en
                met `personal.length > 0` verdween de hele balk, inclusief
                de knop waarmee je een andere groep kiest. Je zat dan vast
                op een leeg scherm. */}
            {personalBase.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginBottom: 16 }}>
                {weekNav}
                {teamGroupPicker}
                <div style={{ flex: 1, minWidth: 24, height: 1, background: 'var(--border)' }} />
              </div>
            )}

            {peoplePicker}
            <div
              data-personal-todo-grid
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${personal.length}, minmax(270px, 1fr))`,
                gap: 12,
                alignItems: 'start',
                overflowX: 'auto',
                paddingBottom: 8,
              }}>
              {personal.map((section, index) => {
                const member = liveTeam.find(item => item.id === section.id)
                const additions = extrasOnly(section)
                return <section key={section.id} data-personal-todo-column data-member-id={section.id} style={{ minWidth: 0 }}>
                  <div className={folds.header(section.id)} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    {folds.button(section.id,member?.name ?? section.title)}
                    <MemberAvatar memberId={section.id} size={32} />
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ color: 'var(--text-primary)', fontSize: 16, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{member?.name ?? section.title}</strong>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 1 }}>{memberCapacity(section.id)}u per week</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <MemberWeeklyTodos compact memberId={section.id} projects={workloadProjects} capacity={memberCapacity(section.id)} weekOffset={weekOffset} />
                    <TodoCard section={additions} isMember={true} compact
                      displayTitle="Aanvullingen" hideAvatar
                      onUpdate={(updated, previous) => updateExtras(section, updated, previous)}
                      allProjects={allProjects} doneProjectKeys={doneProjectKeys}
                      editOrder={editOrder} isFirstCard={index === 0} isLastCard={index === personal.length - 1}
                      onMoveCard={dir => moveCard(section.id, dir)}
                      onDragStartCard={() => { dragSectionRef.current = section.id }}
                      onDropOnCard={() => dropSectionOn(section.id)} />
                  </div>
                </section>
              })}
            </div>
          </>
        )
      })()}
    </div>
    </MoveTodoContext.Provider>
  )
}
