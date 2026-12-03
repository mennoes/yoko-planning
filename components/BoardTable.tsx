'use client'

import { useState, useEffect, useRef, useMemo, createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
// Note: bewust GEEN useSearchParams uit next/navigation — die zet de hele
// pagina in CSR-bailout en breekt `next build` voor de dynamische
// /projects/[slug] route. We zijn 'use client', dus window.location is
// veilig.
import teamData from '@/data/team.json'
import type { BoardItem, BoardGroup, ColumnDef, ColumnType, SubItem } from '@/lib/boards'
import { setBoardColumns, getBoards, getBoardConfig } from '@/lib/boardsRegistry'
import { useProfile }     from './ProfileContext'
import { useTeamPhotos }  from './TeamPhotosContext'
import { useTeam }        from './TeamContext'
import { UserAvatar }     from './UserAvatar'
import { DatumVeld }      from './DatumVeld'
import {
  DateRangeCell as GedeeldeDateRangeCell, RangeCalendar, PortalDropdown,
  editInput, fmtDate, fmtRange, pushRecentPeriod,
} from './DateRangeCell'
import { ItemHistory }    from './ItemHistory'
import { LinksRow }       from './LinksRow'
import { useUndo }        from './UndoContext'
import Link from 'next/link'
import { GoogleBadge }    from './GoogleBadge'
import { IconComment, IconSearch, IconActivity, IconHistory, IconSpark } from './Icon'
import { BoardTrashDrawer } from './BoardTrashDrawer'
import { createNotification } from '@/lib/notificationsStore'
import { logItemActivity, logItemCreated } from '@/lib/itemActivity'
import { changeDeadline } from '@/lib/changeDeadline'
import BoardTimeline from './BoardTimeline'
import {
  loadCommentsFor, saveComment, newCommentId, onCommentsUpdate,
  toggleReaction, type CommentThread,
} from '@/lib/commentsStore'
import { addRule as addSubitemRule } from '@/lib/subitemRules'
import { loadGroups, saveGroups, boardUndo, restoreTrashItem, subscribeRemoteBoard, softDeleteItem, hardDeleteItems, softDeleteGroup, pullBoardFromRemote, markItemInProgress, isItemInProgress, purgeNieuwItemPlaceholders, moveItemToBoard, persistItemNesting, persistGoogleSubitemPromotion } from '@/lib/boardStore'
import { routeOmdenkenNow } from '@/lib/googleClient'
import { supabase } from '@/lib/supabase'
import { MentionTextarea } from './MentionTextarea'
import { ReactionRow }     from './ReactionRow'
import { useIsMobile }     from '@/lib/useIsMobile'
import { DistributionPie } from './DistributionPie'
import { normalizeOwnerHours, rebalanceOwnerHours, scaleOwnerHours, commonOwnerIds, inheritParentOwners } from '@/lib/ownerHours'
import { autoMoveDoneItems } from '@/lib/doneAutoMove'
import { itemDatums, subitemsGevenPeriode } from '@/lib/itemDatums'
import { BoardActivityDrawer } from './BoardActivityDrawer'
import { BoardRecoveryDrawer } from './BoardRecoveryDrawer'
import { PersonalCompletionSection } from './PersonalCompletionSection'
import { ItemPlanner } from './ItemPlanner'
import { useCompletedOwners } from './useCompletedOwners'
import type { CompletionTarget } from '@/lib/personalCompletion'
import { inferWeekPlanning, isoWeekNumber } from '@/lib/weekPlanning'
import { materializeFilteredBoardItem } from '@/lib/materializeFilteredBoardItem'
import { boardItemMatchesPeriod } from '@/lib/boardPeriodFilter'
import { boardItemToNestedSubitem } from '@/lib/nestBoardItem'
import { relevantOwnerRollup, relevantOwnerHours } from '@/lib/relevantOwners'
import { startTouchItemDrag } from '@/lib/touchItemDrag'
import { visibleRecurringSubitems } from '@/lib/recurringMeetingWindow'
import { mergeDetailPatch } from '@/lib/boardItemPatch'
import { sortSubitems, type AgendaSort } from '@/lib/sortSubitems'
import { moveTimelineItem } from '@/lib/moveTimelineItem'
import { splitCompletedArchive } from '@/lib/completedArchive'
import { googleMeetingArchiveCutoff, isPastGoogleMeeting } from '@/lib/googleMeetingArchive'
import { itemRollupHours } from '@/lib/itemHours'
import { prepareItemForGroupMove } from '@/lib/groupMove'
import { suggestSubitemPlans, type SuggestedDateRange, type SuggestedSubitemPlan } from '@/lib/subitemDateSuggestions'
import { MASTER_PLANNING_SHEET_URL } from '@/lib/masterPlanningSync'

import { OwnersCell, OwnerUsageCtx, MemberAvatar, ownerHoursDrafts } from './OwnersCell'
const PERSONAL_STATUS_KEY = '__personalStatus'
const isPersonalColumn = (key: string) => key === PERSONAL_STATUS_KEY
const ITEM_EXPANSION_KEY_PREFIX = 'yoko-board-item-expanded-v1:'

function loadRememberedItemExpansion(itemId: string): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(`${ITEM_EXPANSION_KEY_PREFIX}${itemId}`) === '1'
  } catch {
    return false
  }
}

function rememberItemExpansion(itemId: string, expanded: boolean): void {
  if (typeof window === 'undefined') return
  try {
    const key = `${ITEM_EXPANSION_KEY_PREFIX}${itemId}`
    if (expanded) window.localStorage.setItem(key, '1')
    else window.localStorage.removeItem(key)
  } catch {
    // localStorage kan geblokkeerd of vol zijn. De agenda blijft dan gewoon
    // werken; alleen de voorkeur kan niet tussen bezoeken worden onthouden.
  }
}

type MasterPlanningSyncResult = {
  ok: boolean
  added?: string[]
  updated?: Array<{ name: string; fields: string[] }>
  error?: string
}

function MasterPlanningControls({ menu = false }: { menu?: boolean }) {
  const [state, setState] = useState<'idle' | 'syncing' | 'success' | 'error'>('idle')
  const [summary, setSummary] = useState('')

  async function syncPlanning() {
    if (state === 'syncing') return
    setState('syncing')
    setSummary('')
    try {
      if (!supabase) throw new Error('Yoko is niet met de database verbonden.')
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Log opnieuw in om de planning bij te werken.')
      const response = await fetch('/api/maintenance/sync-masterplanning', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      const result = await response.json() as MasterPlanningSyncResult
      if (!response.ok || !result.ok) {
        if (response.status === 403) throw new Error('Alleen een teambeheerder kan de masterplanning synchroniseren.')
        throw new Error(result.error || 'Synchroniseren is mislukt.')
      }
      await pullBoardFromRemote('nederland')
      const added = result.added?.length ?? 0
      const updated = result.updated?.length ?? 0
      const message = added || updated ? `${added} toegevoegd · ${updated} bijgewerkt` : 'Alles is al actueel'
      setSummary(message)
      setState('success')
      window.setTimeout(() => setState('idle'), 7000)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Synchroniseren is mislukt.'
      setSummary(message)
      setState('error')
    }
  }

  const buttonLabel = state === 'syncing' ? 'Planning bijwerken…'
    : state === 'success' ? `✓ ${summary}`
    : state === 'error' ? 'Opnieuw proberen'
    : 'Planning bijwerken'
  const baseStyle: React.CSSProperties = menu
    ? { display: 'flex', width: '100%', boxSizing: 'border-box', alignItems: 'center', gap: 7, padding: '9px 12px', background: 'none', border: 'none', color: 'var(--text-primary)', fontSize: 14, fontWeight: 500, textAlign: 'left' }
    : { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 10px', background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', fontSize: 12, fontWeight: 600 }

  return (
    <div aria-label="Masterplanning" style={{ position: 'relative', display: menu ? 'block' : 'inline-flex', alignItems: 'stretch', borderRadius: 6, overflow: 'hidden' }}>
      <button type="button" onClick={syncPlanning} disabled={state === 'syncing'}
        title={state === 'error' ? summary : 'Haal wijzigingen uit de masterplanning op en werk Producties bij'}
        className="yoko-control-button"
        style={{ ...baseStyle, cursor: state === 'syncing' ? 'wait' : 'pointer', borderRadius: menu ? 6 : '6px 0 0 6px', opacity: state === 'syncing' ? .65 : 1 }}>
        <span aria-hidden>↻</span> {buttonLabel}
      </button>
      <a href={MASTER_PLANNING_SHEET_URL} target="_blank" rel="noreferrer"
        title="Open de masterplanning in Google Sheets" aria-label="Open masterplanning in Google Sheets"
        className="yoko-control-button"
        style={{ ...baseStyle, width: menu ? '100%' : undefined, textDecoration: 'none', cursor: 'pointer',
          borderRadius: menu ? 6 : '0 6px 6px 0', borderLeft: menu ? undefined : 0 }}>
        <span aria-hidden>↗</span> {menu ? 'Open Sheet' : 'Sheet'}
      </a>
      {state === 'error' && <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>{summary}</span>}
    </div>
  )
}

// Cache van het lopende profiel zodat helpers buiten een hook ook de
// actor-id kunnen meegeven aan een notification.
let currentActorId: string | null = null
function setCurrentActor(id: string | null) { currentActorId = id }

// Notificeer alle owners (behalve de actor zelf) wanneer de status van
// een item verandert + log in de item-geschiedenis.
function notifyOwnersOfStatusChange(item: BoardItem, fromStatus: string, toStatus: string, boardOverride?: string) {
  if (fromStatus === toStatus) return
  logItemActivity(item.id, 'zette status', `${fromStatus || '—'} → ${toStatus || '—'}`,
    { field: 'status', before: fromStatus, after: toStatus, boardId: boardOverride, itemName: item.name }).catch(() => {})
  const owners = (item.ownerIds ?? []).filter(id => id && id !== 'unassigned')
  for (const rid of owners) {
    if (rid === currentActorId) continue
    createNotification({
      recipientId: rid,
      actorId:     currentActorId,
      kind:        'comment',
      contextKind: 'board_item',
      contextId:   item.id,
      href:        boardOverride ? `/projects/${boardOverride}` : undefined,
      body:        `Status: ${toStatus || '—'} (was ${fromStatus || '—'}) · ${item.name}`,
    }).catch(() => {})
  }
}

// ─── Status opties ────────────────────────────────────────────────────────────
const STATUS_OPTIONS = [
  { label: '',              color: ''        },
  { label: 'Working on...', color: '#ff7b24' },
  { label: 'Done',          color: '#00c875' },
  { label: 'Stuck',         color: '#e2445c' },
  { label: 'Not started',   color: '#808080' },
  { label: 'Doorlopend',    color: '#579bfc' },
]

// ─── Groep kleurenpalet ───────────────────────────────────────────────────────
const PALETTE = [
  '#579bfc','#0086c0','#9c7ee8','#784bd1','#e2445c','#bb3354','#ff642e',
  '#ff7a00','#ffcb00','#cab641','#00c875','#037f4c','#ff5ac4','#9aadbd',
]

// ─── Groep context (kleur) ────────────────────────────────────────────────────
/** Waar staat deze rij? De kleur gebruikten we al; de namen erbij, zodat
 *  het item-venster kan zeggen in welke agenda en groep je zit. */
const GroupCtx = createContext<{ color: string; boardName?: string; groupName?: string }>({ color: '#579bfc' })

/** Hoe groot de tekst in een cel is, als factor. In een rij 1; in het
 *  item-venster ruimer, want daar is plek zat en moet je het kunnen
 *  lezen. De cellen zijn gedeeld, dus dit scheelt een prop door elke
 *  laag heen. */
const CelSchaalCtx = createContext(1)

/** De gedeelde datumcel, met de groepskleur en tekstgrootte van dit bord. */
function DateRangeCell(props: {
  startDate: string | null; endDate: string | null
  onChange: (s: string | null, e: string | null) => void
  suggestedRange?: SuggestedDateRange
}) {
  const { color } = useContext(GroupCtx)
  const schaal = useContext(CelSchaalCtx)
  return <GedeeldeDateRangeCell {...props} color={color} fontScale={schaal} />
}
function useCelFont() {
  const schaal = useContext(CelSchaalCtx)
  return (basis: number) => Math.round(basis * schaal * 10) / 10
}

// ─── Datum helpers ────────────────────────────────────────────────────────────



// ─── Portal-dropdown (ontsnapt aan overflow: hidden van de tabel) ─────────────

type MobileCreateValues = {
  groupId?: string
  name: string
  ownerIds: string[]
  status: string
  startDate: string | null
  endDate: string | null
  deadline: string | null
  estHours: number
  notes: string
}

// Op een smal scherm is een brede, halflege tabelrij geen prettig formulier.
// Deze sheet verzamelt daarom eerst de belangrijkste itemvelden en voegt de
// rij pas na bevestigen aan het bord toe.
function MobileCreateItemSheet({ kind, groups, onClose, onCreate }: {
  kind: 'item' | 'subitem'
  groups?: BoardGroup[]
  onClose: () => void
  onCreate: (values: MobileCreateValues) => void
}) {
  const { members: liveTeam } = useTeam()
  const [name, setName] = useState('')
  const [ownerIds, setOwnerIds] = useState<string[]>([])
  const [status, setStatus] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [deadline, setDeadline] = useState('')
  const [estHours, setEstHours] = useState('')
  const [notes, setNotes] = useState('')
  const defaultGroupId = groups?.find(group => !group.name.toLowerCase().trim().startsWith('done'))?.id ?? groups?.[0]?.id ?? ''
  const [groupId, setGroupId] = useState(defaultGroupId)
  const inferredWeekKey = useRef('')

  const team = useMemo(() => {
    const seen = new Set<string>()
    const result: Array<{ id: string; name: string; color?: string }> = []
    for (const member of liveTeam) {
      if (member.hidden || member.id === 'unassigned') continue
      seen.add(member.id)
      result.push(member)
    }
    for (const member of teamData.members) {
      if (seen.has(member.id) || member.id === 'unassigned') continue
      seen.add(member.id)
      result.push(member)
    }
    return result
  }, [liveTeam])

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  useEffect(() => {
    const inferred = inferWeekPlanning(name)
    if (!inferred) {
      inferredWeekKey.current = ''
      return
    }
    const key = `${inferred.year}-${inferred.week}`
    if (inferredWeekKey.current === key) return
    inferredWeekKey.current = key
    setStartDate(inferred.startDate)
    setEndDate(inferred.endDate)
    setEstHours(String(inferred.estHours))
  }, [name])

  if (typeof document === 'undefined') return null
  const fieldStyle: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box', border: '1px solid var(--border-strong)',
    borderRadius: 10, background: 'var(--bg-base)', color: 'var(--text-primary)',
    padding: '11px 12px', fontSize: 16, outline: 'none', minHeight: 44,
  }
  const labelStyle: React.CSSProperties = {
    display: 'grid', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)',
  }
  const title = kind === 'item' ? 'Nieuw item' : 'Nieuw subitem'

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const cleanName = name.trim()
    if (!cleanName) return
    onCreate({
      ...(groupId ? { groupId } : {}),
      name: cleanName, ownerIds, status,
      startDate: startDate || null, endDate: endDate || null,
      deadline: deadline || null,
      estHours: Math.max(0, Number(estHours) || 0),
      notes: notes.trim(),
    })
  }

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title}
      style={{ position: 'fixed', inset: 0, zIndex: 12000, display: 'flex', alignItems: 'flex-end' }}>
      <button type="button" aria-label="Sluiten" onClick={onClose}
        style={{ position: 'absolute', inset: 0, border: 0, background: 'rgba(11, 18, 32, 0.52)' }} />
      <form onSubmit={submit} style={{
        position: 'relative', width: '100%', maxHeight: '92dvh', overflowY: 'auto',
        WebkitOverflowScrolling: 'touch', background: 'var(--bg-card)',
        borderRadius: '20px 20px 0 0', boxShadow: '0 -16px 50px rgba(0,0,0,0.28)',
        padding: '10px 18px calc(18px + env(safe-area-inset-bottom))',
      }}>
        <div aria-hidden style={{ width: 42, height: 4, borderRadius: 4, background: 'var(--border-strong)', margin: '0 auto 12px' }} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, color: 'var(--text-primary)' }}>{title}</h2>
            <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--text-muted)' }}>Vul in wat je nodig hebt; je kunt dit later altijd aanpassen.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Sluiten"
            style={{ border: 0, background: 'var(--bg-hover)', color: 'var(--text-secondary)', borderRadius: 20, width: 36, height: 36, fontSize: 22 }}>×</button>
        </div>

        <div style={{ display: 'grid', gap: 15 }}>
          {kind === 'item' && groups && groups.length > 1 && (
            <label style={labelStyle}>Groep
              <select value={groupId} onChange={e => setGroupId(e.target.value)} style={fieldStyle}>
                {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>
            </label>
          )}

          <label style={labelStyle}>Naam
            <input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder={title} style={fieldStyle} />
          </label>

          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 7 }}>
            <legend style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 7 }}>Owners</legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
              {team.map(member => {
                const selected = ownerIds.includes(member.id)
                return <button key={member.id} type="button"
                  onClick={() => setOwnerIds(ids => selected ? ids.filter(id => id !== member.id) : [...ids, member.id])}
                  aria-pressed={selected}
                  style={{ border: `1px solid ${selected ? (member.color ?? 'var(--accent)') : 'var(--border-strong)'}`, background: selected ? `${member.color ?? '#579bfc'}24` : 'var(--bg-base)', color: 'var(--text-primary)', borderRadius: 999, padding: '8px 11px', fontSize: 13, fontWeight: selected ? 700 : 500 }}>
                  {selected ? '✓ ' : ''}{member.name}
                </button>
              })}
            </div>
          </fieldset>

          <label style={labelStyle}>Status
            <select value={status} onChange={e => setStatus(e.target.value)} style={fieldStyle}>
              <option value="">Geen status</option>
              {STATUS_OPTIONS.filter(option => option.label).map(option => <option key={option.label} value={option.label}>{option.label}</option>)}
            </select>
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={labelStyle}>Startdatum
              <DatumVeld value={startDate} ariaLabel="Startdatum" onChange={v => setStartDate(v ?? '')} style={fieldStyle} />
            </label>
            <label style={labelStyle}>Einddatum
              <DatumVeld min={startDate || undefined} value={endDate} ariaLabel="Einddatum" onChange={v => setEndDate(v ?? '')} style={fieldStyle} />
            </label>
          </div>

          <label style={labelStyle}>Geschatte uren
            <input type="number" min="0" step="0.25" inputMode="decimal" value={estHours} onChange={e => setEstHours(e.target.value)} placeholder="0" style={fieldStyle} />
          </label>

          {kind === 'item' && <>
            <label style={labelStyle}>Deadline
              <DatumVeld value={deadline} ariaLabel="Deadline" onChange={v => setDeadline(v ?? '')} style={fieldStyle} />
            </label>
            <label style={labelStyle}>Beschrijving
              <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={4} placeholder="Korte briefing of omschrijving…" style={{ ...fieldStyle, resize: 'vertical' }} />
            </label>
          </>}
        </div>

        <div style={{ position: 'sticky', bottom: 0, display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 10, paddingTop: 18, background: 'var(--bg-card)' }}>
          <button type="button" onClick={onClose} style={{ minHeight: 46, borderRadius: 10, border: '1px solid var(--border-strong)', background: 'var(--bg-base)', color: 'var(--text-primary)', fontWeight: 700 }}>Annuleren</button>
          <button type="submit" disabled={!name.trim()} style={{ minHeight: 46, borderRadius: 10, border: 0, background: name.trim() ? 'var(--accent)' : 'var(--bg-hover)', color: name.trim() ? '#111' : 'var(--text-muted)', fontWeight: 800 }}>Aanmaken</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

// ─── Generieke bewerkbare cel (single-click) ──────────────────────────────────
// Custom est-cel voor items met subitems (of pro-rated). Subitems zijn de
// uitsplitsing van het hoofdtotaal: zodra zij uren hebben tonen we hun som;
// bij uitsluitend 0u-placeholders blijft de parentwaarde leidend.
function EstHoursSummedCell({ own, ownEdit, subsSum, totalValue, isProrated, onChange }: {
  own:        number    // huidige display-waarde van item.estHours (kan pro-rated zijn)
  ownEdit?:   number    // waarde die in de input verschijnt (= origineel)
  subsSum:    number    // som van subitem.estHours (kan pro-rated zijn)
  totalValue?: number
  isProrated?: boolean
  onChange: (v: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft,   setDraft]   = useState('')
  // Waar de cel mee begon. Klik je erin en weer weg zonder iets te
  // typen, dan hoort er niets te gebeuren — en dat ging mis: bij een
  // item met subitems staat er 0 op het hoofditem, dus begon het veld
  // leeg en schreef het bij het wegklikken een 0 terug. Daarmee
  // verdween het getal én de hele urenverdeling.
  const [beginDraft, setBeginDraft] = useState('')
  const celFont = useCelFont()
  const editV = ownEdit ?? own
  function start() {
    const begin = editV ? String(editV) : ''
    setDraft(begin); setBeginDraft(begin); setEditing(true)
  }
  function save()  {
    setEditing(false)
    if (draft === beginDraft) return
    onChange(parseFloat(draft) || 0)
  }
  const round = (n: number) => Math.round(n * 10) / 10
  const total = round(totalValue ?? (subsSum > 0 ? subsSum : own))
  if (editing) return (
    <input autoFocus type="number" value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false) }}
      style={editInput} />
  )
  return (
    <div onClick={start}
      title={isProrated
        ? `Periode-fractie · klik om de echte item-uren te wijzigen (${editV}u)`
        : (subsSum > 0 ? `${subsSum}u uit subitems` : `${own}u op het hoofditem`)}
      style={{
        padding: '0 4px', cursor: 'pointer', fontSize: celFont(13),
        color: total > 0 ? 'var(--text-secondary)' : 'var(--text-muted)',
        fontStyle: isProrated ? 'italic' : 'normal',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        userSelect: 'none', width: '100%',
      }}>
      {total > 0 ? total : '—'}
    </div>
  )
}

// Cell die in pro-rated mode 't eerlijk-verdeelde display-getal toont,
// maar bij klik de ECHTE (originele) waarde in de input zet zodat de
// gebruiker tegen z'n eigen invoer schrijft en niet tegen de
// pro-rated-fractie. Buiten pro-rated mode = gewone numeric cell.
function ProRatableNumberCell({ displayValue, editValue, isProrated, onChange }: {
  displayValue: number
  editValue:    number
  isProrated:   boolean
  onChange: (v: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft,   setDraft]   = useState('')
  // Zie EstHoursSummedCell: erin klikken en weer weg is geen wijziging.
  const [beginDraft, setBeginDraft] = useState('')
  function start() {
    const begin = editValue ? String(editValue) : ''
    setDraft(begin); setBeginDraft(begin); setEditing(true)
  }
  function save()  {
    setEditing(false)
    if (draft === beginDraft) return
    onChange(parseFloat(draft) || 0)
  }
  const round = (n: number) => Math.round(n * 10) / 10
  if (editing) return (
    <input autoFocus type="number" value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false) }}
      style={editInput} />
  )
  return (
    <div onClick={start}
      title={isProrated ? `Periode-fractie van ${editValue}u — klik om de echte uren te wijzigen` : undefined}
      style={{ padding: '0 4px', cursor: 'pointer', fontSize: 13,
        color: displayValue ? 'var(--text-secondary)' : 'var(--text-muted)',
        fontStyle: isProrated ? 'italic' : 'normal',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        userSelect: 'none', width: '100%' }}>
      {displayValue ? round(displayValue) : '—'}
    </div>
  )
}

function EditableCell({
  value, inputType, onChange, suggestedValue, suggestionTitle,
}: {
  value:     string | number | null | undefined
  inputType: 'text' | 'number' | 'date' | 'url'
  onChange:  (v: string | number | null) => void
  suggestedValue?: string | null
  suggestionTitle?: string
}) {
  const [editing, setEditing] = useState(false)
  const [draft,   setDraft]   = useState('')
  // Zie EstHoursSummedCell: erin klikken en weer weg is geen wijziging,
  // dus schrijven we dan ook niets.
  const [beginDraft, setBeginDraft] = useState('')
  const celFont = useCelFont()

  function start() {
    const begin = value?.toString() ?? ''
    setDraft(begin); setBeginDraft(begin); setEditing(true)
  }
  function save()  {
    setEditing(false)
    if (draft === beginDraft) return
    if (inputType === 'number') onChange(parseFloat(draft) || 0)
    else if (inputType === 'date') onChange(draft || null)
    else onChange(draft)
  }

  const display = inputType === 'date' ? fmtDate(value as string) : value

  if (editing && inputType === 'date') return (
    <DatumVeld autoFocus value={draft || null}
      onChange={gekozen => { onChange(gekozen); setDraft(gekozen ?? '') }}
      onBlur={() => setEditing(false)}
      style={editInput} />
  )
  if (editing) return (
    <input autoFocus
      type={inputType === 'url' ? 'text' : inputType}
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false) }}
      style={editInput}
    />
  )

  if (!display && inputType === 'date' && suggestedValue) return (
    <button type="button" onClick={() => onChange(suggestedValue)}
      title={suggestionTitle ?? 'Gebruik deze voorgestelde datum'}
      style={{ width: '100%', minWidth: 0, border: 0, background: 'transparent', padding: '0 4px',
        color: 'var(--accent)', cursor: 'pointer', fontSize: celFont(11.5), fontWeight: 650,
        textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      Suggestie · {fmtDate(suggestedValue)}
    </button>
  )

  return (
    <div onClick={start} style={{
      padding: '0 4px', cursor: 'pointer', fontSize: celFont(13),
      color: display ? 'var(--text-secondary)' : 'var(--text-muted)',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      userSelect: 'none', width: '100%',
    }} title={display?.toString() ?? ''}>
      {display?.toString() || '—'}
    </div>
  )
}

// ─── Status cel ───────────────────────────────────────────────────────────────
function StatusCell({ value, onChange, disabled = false, ariaLabel, menuLabel, extraContent }: {
  value: string
  onChange: (v: string) => void
  disabled?: boolean
  ariaLabel?: string
  menuLabel?: string
  extraContent?: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [triggerWidth, setTriggerWidth] = useState(120)
  const [hover, setHover] = useState(false)
  const celFont = useCelFont()
  const btnRef = useRef<HTMLButtonElement>(null)
  const opt = STATUS_OPTIONS.find(s => s.label === value) ?? STATUS_OPTIONS[0]

  return (
    <div style={{ width: '100%', height: '100%' }}>
      {/* Vol-cel status-tag: vult de hele rij-cel met de status-kleur
          zodat de kolom in één oogopslag visueel scant. Geen rond pilletje
          meer met witruimte eromheen. */}
      <button ref={btnRef} disabled={disabled} aria-label={ariaLabel} aria-expanded={open && !disabled} onClick={event => { setTriggerWidth(event.currentTarget.getBoundingClientRect().width); setOpen(o => !o) }}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          position: 'relative',
          width: '100%', height: '100%',
          padding: '0 10px', borderRadius: 0, cursor: disabled ? 'default' : 'pointer', border: 'none', opacity: disabled ? 0.6 : 1,
          background: opt.color || 'var(--overlay-medium)',
          color: opt.color ? '#fff' : 'var(--text-muted)',
          fontSize: celFont(12.5), fontWeight: opt.color ? 600 : 400, lineHeight: 1.15,
          whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', justifyContent: 'center',
          overflow: 'hidden', textOverflow: 'ellipsis',
        }}>
        {value || '—'}
        {/* Monday-stijl hover-driehoekje in de rechterbovenhoek: signaleert
            'klikbaar — verander mij'. CSS-driehoek via transparente borders. */}
        {hover && (
          <span aria-hidden style={{
            position: 'absolute', top: 0, right: 0,
            width: 0, height: 0, pointerEvents: 'none',
            borderTop: '10px solid rgba(255,255,255,0.55)',
            borderLeft: '10px solid transparent',
          }} />
        )}
      </button>

      {open && !disabled && (
        <PortalDropdown anchor={btnRef} onClose={() => setOpen(false)}>
          <div style={{
            background: 'var(--bg-card)', border: '1px solid var(--border)',
            borderRadius: 8, padding: 4, boxSizing: 'border-box',
            width: extraContent ? Math.max(220, triggerWidth + 30) : 168, maxWidth: 'calc(100vw - 24px)',
            '--personal-status-width': `${triggerWidth}px`,
            boxShadow: '0 8px 28px rgba(0,0,0,0.4)',
          } as React.CSSProperties}>
            {menuLabel && <div style={{ padding: '6px 10px 5px', fontSize: 10.5, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>{menuLabel}</div>}
            {STATUS_OPTIONS.map(o => (
              <button key={o.label || '_'} onClick={() => { onChange(o.label); setOpen(false) }} style={{
                display: 'flex', alignItems: 'center', gap: 8,
                width: '100%', padding: '7px 10px', borderRadius: 4,
                background: 'transparent', border: 'none',
                color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 13, textAlign: 'left',
              }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, flexShrink: 0, background: o.color || 'var(--border)' }} />
                {o.label || '(geen status)'}
              </button>
            ))}
            {extraContent && <div onClick={event => event.stopPropagation()} style={{ marginTop: 5, padding: '10px 10px 8px', borderTop: '1px solid var(--border-light)', background: 'var(--overlay-faint)', borderRadius: 6 }}>
              {extraContent}
            </div>}
          </div>
        </PortalDropdown>
      )}
    </div>
  )
}

// ─── Share-knop ───────────────────────────────────────────────────────────────
// Toggle-button die een PortalDropdown opent met de publieke share-URL en
// een copy-knop. Alleen op borden waar de server `/api/share/[board]` data
// voor teruggeeft (whitelist daar parallel). De popup legt ook uit wat
// een externe lezer NIET ziet — zo weet de gebruiker waar 'ie tegenover
// staat voordat-ie de link verstuurt.
function ShareButton({ boardId, groups }: { boardId: string; groups: BoardGroup[] }) {
  const [open, setOpen]     = useState(false)
  const [copied, setCopied] = useState(false)
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(() => new Set(groups.map(group => group.id)))
  const previousAvailableGroupIds = useRef<Set<string>>(new Set())
  const btnRef = useRef<HTMLButtonElement>(null)
  const shareableGroups = useMemo(() => groups.filter(group => group.items.length > 0), [groups])
  const allSelected = shareableGroups.length > 0 && shareableGroups.every(group => selectedGroupIds.has(group.id))
  const selectedCount = shareableGroups.filter(group => selectedGroupIds.has(group.id)).length
  const baseUrl = (() => {
    const base = typeof window !== 'undefined' ? `${window.location.origin}/share/${boardId}` : `/share/${boardId}`
    if (allSelected) return base
    const ids = shareableGroups.filter(group => selectedGroupIds.has(group.id)).map(group => group.id)
    return ids.length > 0 ? `${base}?groups=${encodeURIComponent(ids.join(','))}` : base
  })()

  const [signedLink, setSignedLink] = useState<{ base: string; url: string } | null>(null)
  const [shareError, setShareError] = useState('')
  const legacyShare = ['nederland', 'vlaanderen', 'pnp'].includes(boardId)
  const url = legacyShare ? baseUrl : signedLink?.base === baseUrl ? signedLink.url : ''
  useEffect(() => {
    if (!open || legacyShare) return
    let cancelled = false
    setShareError('')
    async function prepare() {
      try {
        const session = await supabase?.auth.getSession()
        const token = session?.data.session?.access_token
        if (!token) throw new Error('Log opnieuw in om te delen.')
        const scope = new URL(baseUrl, window.location.origin).searchParams.get('groups') ?? ''
        const response = await fetch(`/api/share/${boardId}`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ groups: scope }),
        })
        const result = await response.json()
        if (!response.ok || !result.token) throw new Error(result.error ?? 'Deellink maken mislukt')
        if (!cancelled) setSignedLink({ base: baseUrl, url: baseUrl + (baseUrl.includes('?') ? '&' : '?') + 'token=' + result.token })
      } catch (error) { if (!cancelled) setShareError(error instanceof Error ? error.message : 'Deellink maken mislukt') }
    }
    void prepare()
    return () => { cancelled = true }
  }, [open, legacyShare, baseUrl, boardId])

  useEffect(() => {
    const previousAvailable = previousAvailableGroupIds.current
    const available = new Set(shareableGroups.map(group => group.id))
    setSelectedGroupIds(previous => {
      const next = new Set([...previous].filter(id => available.has(id)))
      // Nieuwe groepen standaard meenemen zolang de gebruiker nog de
      // volledige selectie deelt; zo verdwijnen ze niet stil uit de link.
      const hadAllPrevious = previousAvailable.size === 0 || [...previousAvailable].every(id => previous.has(id))
      if (hadAllPrevious) available.forEach(id => next.add(id))
      return next
    })
    previousAvailableGroupIds.current = available
  }, [shareableGroups])

  function toggleGroup(id: string) {
    setSelectedGroupIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setCopied(false)
  }

  async function copy() {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {}
  }

  return (
    <>
      <button ref={btnRef} onClick={() => setOpen(o => !o)} className={open ? 'yoko-primary-button' : 'yoko-control-button'}
        title="Deel: genereer een publieke read-only link"
        aria-label="Deel"
        style={{ padding: '7px 9px', borderRadius: 6, fontSize: 12, fontWeight: 600,
          background: open ? 'var(--accent-light)' : 'var(--bg-card)',
          border: `1px solid ${open ? 'var(--accent)' : 'var(--border)'}`,
          color: open ? 'var(--accent)' : 'var(--text-secondary)',
          cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        {/* Standaard share-icoon: box met pijl-omhoog uit de bovenkant. */}
        <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
          <polyline points="16 6 12 2 8 6" />
          <line x1="12" y1="2" x2="12" y2="15" />
        </svg>
      </button>
      {open && (
        <PortalDropdown anchor={btnRef} onClose={() => setOpen(false)}>
          <div style={{
            background: 'var(--bg-card)', border: '1px solid var(--border)',
            borderRadius: 10, padding: 14, width: 340,
            boxShadow: '0 12px 32px rgba(0,0,0,0.32)',
          }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>
              Deelbare read-only link
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.4 }}>
              Iedereen met deze URL kan de gekozen groepen zonder login bekijken.
              Interne notities, contactgegevens en deadlines worden niet getoond.
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 7 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)' }}>
                  Groepen · {selectedCount} geselecteerd
                </span>
                <button type="button"
                  onClick={() => {
                    setSelectedGroupIds(allSelected ? new Set() : new Set(shareableGroups.map(group => group.id)))
                    setCopied(false)
                  }}
                  style={{ border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 11, fontWeight: 700, padding: 0 }}>
                  {allSelected ? 'Deselecteer alles' : 'Selecteer alles'}
                </button>
              </div>
              <div style={{ maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, padding: 6,
                border: '1px solid var(--border-light)', borderRadius: 8, background: 'var(--bg-base)' }}>
                {shareableGroups.map(group => {
                  const checked = selectedGroupIds.has(group.id)
                  return (
                    <label key={group.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 7px', borderRadius: 6,
                      background: checked ? group.color + '18' : 'transparent', cursor: 'pointer', fontSize: 12,
                      color: checked ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                      <input type="checkbox" checked={checked} onChange={() => toggleGroup(group.id)}
                        style={{ accentColor: group.color, cursor: 'pointer' }} />
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: group.color, flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: checked ? 650 : 500 }}>
                        {group.name}
                      </span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>{group.items.length}</span>
                    </label>
                  )
                })}
              </div>
              {selectedCount === 0 && (
                <div style={{ color: 'var(--red)', fontSize: 11, marginTop: 6 }}>Kies minimaal één groep.</div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
              <input readOnly value={url}
                onFocus={e => e.currentTarget.select()}
                style={{ flex: 1, padding: '6px 10px', borderRadius: 6,
                  border: '1px solid var(--border-light)', background: 'var(--bg-base)',
                  color: 'var(--text-primary)', fontSize: 11.5, outline: 'none', fontFamily: 'inherit' }} />
              <button onClick={copy} disabled={selectedCount === 0 || !url}
                style={{ padding: '6px 14px', borderRadius: 6, border: 'none',
                  background: copied ? 'var(--accent)' : 'var(--bg-hover)',
                  color: copied ? '#fff' : 'var(--text-primary)',
                  fontSize: 11.5, fontWeight: 700, cursor: selectedCount === 0 ? 'not-allowed' : 'pointer', flexShrink: 0,
                  opacity: selectedCount === 0 ? 0.45 : 1,
                  transition: 'background 0.15s' }}>
                {copied ? '✓ Gekopieerd' : 'Kopieer'}
              </button>
            </div>
            {shareError && <p role="alert">{shareError}</p>}
            {!url && !shareError && <p>Deellink wordt gemaakt…</p>}
            <a href={selectedCount > 0 && url ? url : undefined} target="_blank" rel="noopener noreferrer"
              style={{ fontSize: 11, color: 'var(--text-muted)', textDecoration: 'underline', cursor: 'pointer' }}>
              Open in nieuwe tab →
            </a>
          </div>
        </PortalDropdown>
      )}
    </>
  )
}

// ─── Owners cel ───────────────────────────────────────────────────────────────
// ─── Kalender helpers ─────────────────────────────────────────────────────────




// ─── Kalender range picker ────────────────────────────────────────────────────
// Recent gekozen periodes (max 6) blijven persistent in localStorage zodat
// 'n gebruiker met één klik een vaak gebruikte range terug kan halen.


// ─── DateRange cel — pill + calendar picker ───────────────────────────────────

// ─── URL cel ──────────────────────────────────────────────────────────────────
function UrlCell({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft,   setDraft]   = useState('')

  if (editing) return (
    <input autoFocus type="text" value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => { onChange(draft); setEditing(false) }}
      onKeyDown={e => { if (e.key === 'Enter') { onChange(draft); setEditing(false) } if (e.key === 'Escape') setEditing(false) }}
      style={editInput} />
  )

  if (!value) return (
    <span onClick={() => { setDraft(''); setEditing(true) }}
      style={{ fontSize: 13, color: 'var(--text-muted)', cursor: 'pointer' }}>—</span>
  )

  return (
    <a href={value} target="_blank" rel="noopener noreferrer"
      style={{ fontSize: 12, color: 'var(--blue)', textDecoration: 'none', whiteSpace: 'nowrap' }}
      onDoubleClick={e => { e.preventDefault(); setDraft(value); setEditing(true) }}>
      {value.replace(/^https?:\/\//, '')}
    </a>
  )
}

// ─── Effective hours/days helpers ─────────────────────────────────────────────
// Days are always derived from hours at 8h/day.
/** Breedte van het item-venster, bewaard per apparaat. */
const DETAIL_BREEDTE_KEY = 'yoko-item-detail-breedte'

export function effectiveHours(item: BoardItem): number {
  // Subitems zijn de uitsplitsing van het hoofdtotaal. Een parent van 88u
  // met subitems van 80u en 8u blijft dus 88u, geen 176u. Een parentwaarde
  // blijft alleen de fallback voor lege/0u-placeholder-subitems.
  const visibleSubs = visibleRecurringSubitems(item.source, item.subitems ?? [])
  return itemRollupHours(item, visibleSubs)
}
export function effectiveDays(item: BoardItem): number {
  return Math.round((effectiveHours(item) / 8) * 10) / 10
}

/** '· 42u' achter een ingeklapte kop, zodat je ziet hoeveel werk erin zit
 *  zonder 'm open te hoeven klappen. Leeg bij 0 uur: dan is het alleen
 *  ruis. */
export function urenLabel(uren: number): string {
  const afgerond = Math.round(uren * 10) / 10
  return afgerond > 0 ? ` · ${afgerond}u` : ''
}

// ─── Pro-rated hours/days in een datum-window ────────────────────────────────
// Wanneer de gebruiker een periode-filter zet, wil het totaal alléén de uren
// optellen die binnen dat window vallen — niet de volledige itemduur. We
// pro-raten lineair: als een item 28 mrt – 24 mei (58 dagen, 20u) loopt en
// het filter is 1–31 mei, dan tellen we 24/58 × 20 ≈ 8.3u mee.
//
// Items met subitems behandelen we per subitem (zelfde pro-ratie). Items
// zonder timeline (geen startDate/endDate) tellen volledig mee — daar kunnen
// we geen window-overlap berekenen, maar ze horen wel bij het filter
// (anders waren ze niet in de result-set beland).
function daysInclusive(startISO: string | null | undefined, endISO: string | null | undefined): number {
  if (!startISO) return 0
  const start = Date.parse(startISO)
  const end   = endISO ? Date.parse(endISO) : start
  if (Number.isNaN(start) || Number.isNaN(end)) return 0
  return Math.max(1, Math.round((end - start) / 86400000) + 1)
}
function overlapDays(
  startISO: string | null | undefined, endISO: string | null | undefined,
  fromTs: number | null, untilTs: number | null,
): number {
  if (!startISO) return 0
  const start = Date.parse(startISO)
  const end   = endISO ? Date.parse(endISO) : start
  if (Number.isNaN(start) || Number.isNaN(end)) return 0
  const lo = fromTs  != null ? Math.max(start, fromTs)  : start
  const hi = untilTs != null ? Math.min(end,   untilTs) : end
  if (hi < lo) return 0
  return Math.round((hi - lo) / 86400000) + 1
}
// ─── Cel dispatcher ───────────────────────────────────────────────────────────
function Cell({ item, col, onUpdate, statusExtra, avatarSize }: {
  item: BoardItem; col: ColumnDef; onUpdate: (u: Partial<BoardItem>) => void; statusExtra?: React.ReactNode
  avatarSize?: number
}) {
  const celFont = useCelFont()
  const rolledOwnerTotal = Number(item.__relevantOwnerHoursTotal)
  if (col.type === 'owners')    return <OwnersCell value={item.ownerIds} avatarSize={avatarSize}
    ownerHours={item.ownerHours}
    totalHours={Number.isFinite(rolledOwnerTotal) ? rolledOwnerTotal : effectiveHours(item)}
    distributionFromSubitems={item.__ownerHoursUitSubitems === true}
    readOnly={item.__ownerHoursUitSubitems === true}
    onDistributionChange={hours => onUpdate({
      ownerHours: hours,
      ...(item.source === 'google' ? { ownerIdsLocked: true } : {}),
    })}
    onChange={(v, distribution) => {
    // ownerIds én ownerHours samen consistent houden: verwijderde owner
    // mag geen stale uren-entry achterlaten (anders telt ie zomaar weer
    // mee zodra je 'm later opnieuw toevoegt of bij periode-pro-rate).
    // Voor Google-items: ownerIdsLocked-flag aanzetten zodat de Google-
    // sync de owners niet bij elke pass terugzet naar de attendee-set.
    const isGoogleItem = item.source === 'google'
    const lockPatch = isGoogleItem ? { ownerIdsLocked: true } as Partial<BoardItem> : {}
    if (item.ownerHours && Object.keys(item.ownerHours).length > 0) {
      const active = new Set(v)
      const cleaned: Record<string, number> = {}
      for (const [oid, hrs] of Object.entries(item.ownerHours)) {
        if (active.has(oid)) cleaned[oid] = hrs
      }
      const hasAny = Object.keys(cleaned).length > 0
      onUpdate({ ownerIds: v, ownerHours: distribution ?? (hasAny ? cleaned : undefined), ...lockPatch })
    } else {
      onUpdate({ ownerIds: v, ownerHours: distribution, ...lockPatch })
    }
  }} />
  if (col.type === 'status')    return <StatusCell value={item.status} menuLabel="Status project" extraContent={statusExtra} onChange={v => {
    onUpdate({ status: v })
    notifyOwnersOfStatusChange(item, item.status, v)
  }} />
  if (col.type === 'daterange') {
    // Heeft het item zelf een periode, dan blijft die staan — ook als er
    // later een kort subitem bij komt. Maak je 'm leeg, dan volgt hij
    // weer de subitems (vroegste t/m laatste datum). De ↺-knop doet dat
    // leegmaken in één klik.
    // Alleen zinvol als de subitems zélf datums hebben. Staan er wel
    // subitems onder maar zonder periode, dan valt er niets terug te
    // vallen: de ↺ zou de datums leeghalen en er niets voor terugzetten.
    const hasSubsForDates = subitemsGevenPeriode(item)
    const overridden = hasSubsForDates && !item.__datumsUitSubitems && !!(item.startDate || item.endDate)
    const hint = !hasSubsForDates ? undefined : overridden
      ? 'Eigen periode — blijft staan, ook als de subitems korter lopen. Klik ↺ om de periode leeg te maken en weer de subitems te volgen.'
      : 'Automatisch overgenomen van de subitems (vroegste t/m laatste datum). Kies hier een eigen periode om dit vast te zetten.'
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 2, width: '100%' }} title={hint}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <DateRangeCell startDate={item.startDate} endDate={item.endDate}
            onChange={(s, e) => onUpdate(hasSubsForDates
              ? (s || e
                  ? { startDate: s, endDate: e, datesOverride: true }
                  : { startDate: null, endDate: null, datesOverride: false })
              : { startDate: s, endDate: e })} />
        </div>
        {overridden && (
          <button onClick={e => { e.stopPropagation(); onUpdate({ startDate: null, endDate: null, datesOverride: false }) }}
            title="Periode leegmaken — volgt dan weer de subitems"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 13, padding: '2px 4px', flexShrink: 0, lineHeight: 1 }}>
            ↺
          </button>
        )}
      </div>
    )
  }
  if (col.type === 'url')       return <UrlCell       value={(item[col.key] as string) ?? ''} onChange={v => onUpdate({ [col.key]: v })} />

  const hasSubs = (item.subitems?.length ?? 0) > 0

  // estHours: ook bij subitems én bij actief periode-filter is 't veld
  // bewerkbaar. De subitems vormen de uitsplitsing van het hoofdtotaal;
  // alleen wanneer zij allemaal 0u zijn tonen we de parentwaarde.
  if (col.key === 'estHours' && hasSubs) {
    // Bij actief periode-filter zijn item.estHours en subitem.estHours
    // pro-rated. We tonen 't pro-rated totaal in de cel maar geven de
    // edit-input de ECHTE eigen waarde uit __originalEstHours zodat
    // typen tegen de echte uren werkt, niet tegen de fractie.
    const ownOrig = (item as { __originalEstHours?: number }).__originalEstHours
    const isProrated = typeof ownOrig === 'number'
    const ownEditValue = isProrated ? ownOrig! : (Number(item.estHours) || 0)
    const subsDisplaySum = (item.subitems ?? []).reduce((s, si) => s + (Number(si.estHours) || 0), 0)
    const isGoogleSeries = item.source === 'google'
    if (isGoogleSeries) {
      const total = Math.round(subsDisplaySum * 10) / 10
      return (
        <span
          title="Som van de losse Google-afspraken; de hoofdrij telt niet apart mee"
          style={{ fontSize: celFont(13), color: total > 0 ? 'var(--text-secondary)' : 'var(--text-muted)' }}
        >
          {total > 0 ? total : '—'}
        </span>
      )
    }
    const ownDisplay = Number(item.estHours) || 0
    return (
      <EstHoursSummedCell
        own={ownDisplay}
        ownEdit={ownEditValue}
        subsSum={subsDisplaySum}
        totalValue={effectiveHours(item)}
        isProrated={isProrated}
        onChange={v => onUpdate({ estHours: v })}
      />
    )
  }
  // dagen: always computed from estHours (or sum of subs), read-only.
  if (col.key === 'dagen') {
    const days = effectiveDays(item)
    return <span title="Auto: uren ÷ 8" style={{ fontSize: celFont(13), color: 'var(--text-muted)' }}>{days || ''}</span>
  }

  return (
    <EditableCell
      value={item[col.key] as string | number | null}
      inputType={col.type === 'currency' ? 'number' : col.type as 'text' | 'number' | 'date'}
      onChange={v => onUpdate({ [col.key]: col.type === 'currency' ? (v as number) : v })}
    />
  )
}

// ─── Subitem grid template ────────────────────────────────────────────────────

// Converteer een SubItem naar een BoardItem-shape zodat we ItemDetailDrawer
// kunnen hergebruiken voor subitem-details. Velden die SubItem niet heeft
// (deadline, dagen, notes) blijven leeg.
function subitemAsItem(s: SubItem): BoardItem {
  return {
    id:           s.id,
    name:         s.name,
    ownerIds:     s.ownerIds ?? [],
    status:       s.status ?? '',
    startDate:    s.startDate ?? null,
    endDate:      s.endDate ?? null,
    deadline:     null,
    estHours:     s.estHours ?? 0,
    dagen:        0,
    source:       s.source,
    externalLink: s.externalLink ?? null,
    echtGewerkt:  s.echtGewerkt,
    ownerHours:   s.ownerHours,
  } as BoardItem
}

// ─── Subitem rij ──────────────────────────────────────────────────────────────
function SubItemRow({ subitem, cols, gridTemplate, rail, selected, onToggleSelect, isLast, parentItemId, fromGroupId, parentExternalLink, onOpenDetail, defaultEditName, suggestedPlan, colWidths, onResizeCol, onUpdate, onDelete, onReorderBefore }: {
  subitem: SubItem; cols: ColumnDef[]; gridTemplate: string
  rail?: string
  selected?: boolean
  onToggleSelect?: () => void
  isLast?: boolean
  // Voor drag-to-unnest: we slepen de subitem naar een andere groep waar
  // 'ie als top-level item belandt. Bewaar parent + bron-groep in
  // dataTransfer zodat de drop-handler de juiste oudere kan strippen.
  parentItemId?: string
  fromGroupId?: string
  // Master-link van de recurring parent — fallback wanneer de subitem
  // zelf nog geen per-instance externalLink heeft (oude data).
  parentExternalLink?: string | null
  // Klik op naam → open detail-drawer met alle info, comments etc. De G-knop
  // links blijft naar Google leiden voor wie alleen het event wil openen.
  onOpenDetail?: () => void
  // Net-aangemaakt subitem? Start dan meteen in edit-mode voor de naam.
  defaultEditName?: boolean
  suggestedPlan?: SuggestedSubitemPlan
  // Column-resize: gebruiker kan vanuit subitem-rijen kolommen verbreden/
  // versmallen, niet alleen vanaf de sticky header bovenaan.
  colWidths?: Record<string, number>
  onResizeCol?: (key: string, width: number) => void
  onUpdate: (u: Partial<SubItem>) => void; onDelete: () => void
  onReorderBefore?: (draggedId: string, targetId: string) => void
}) {
  const isMobile = useIsMobile()
  const { profile } = useProfile()
  const [hover,     setHover]     = useState(false)
  const [editName,  setEditName]  = useState(!!defaultEditName)
  const [nameDraft, setNameDraft] = useState(defaultEditName ? '' : subitem.name)
  const [commentCount, setCommentCount] = useState(0)
  useEffect(() => {
    const refresh = () => setCommentCount(loadCommentsFor('board-item:' + subitem.id).reduce((sum, thread) => sum + thread.thread.length, 0))
    refresh()
    return onCommentsUpdate(refresh)
  }, [subitem.id])

  const cellBorder: React.CSSProperties = {
    borderLeft: '1px solid var(--border)', height: '100%', flex: 1, minWidth: 0,
    display: 'flex', alignItems: 'center', padding: '3px 8px', overflow: 'hidden',
  }

  // Render one subitem cell per parent column key. Columns the subitem
  // doesn't carry data for (deadline, dagen, custom fields) stay empty so
  // the row stays visually aligned with the parent grid.
  function renderCol(c: ColumnDef) {
    switch (c.key) {
      case PERSONAL_STATUS_KEY:
        return <div aria-hidden style={{ flex: 1, alignSelf: 'stretch', background: 'var(--bg-base)', borderLeft: '3px double var(--border-strong)', opacity: 0.72 }} />
      case 'owner':
      case 'ownerIds':
        return <div style={cellBorder}><OwnersCell value={subitem.ownerIds ?? []}
          ownerHours={subitem.ownerHours}
          totalHours={Number(subitem.estHours) || 0}
          onDistributionChange={hours => onUpdate({
            ownerHours: hours,
            ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_'))
              ? { ownerIdsLocked: true }
              : {}),
          })}
          onChange={(v, distribution) => onUpdate({
            ownerIds: v,
            ownerHours: distribution,
            ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_'))
              ? { ownerIdsLocked: true }
              : {}),
          })} /></div>
      case 'status':
        // Status: cell-border zonder padding/center zodat de status-tag
        // de volledige rij-hoogte van het subitem vult (visueel hetzelfde
        // gedrag als bij top-level items). alignSelf:stretch overruled
        // de alignItems:center van de grid-row zodat de pill écht uitvult.
        return <div style={{ borderLeft: '1px solid var(--border)', display: 'flex', alignItems: 'stretch', alignSelf: 'stretch', overflow: 'hidden', flex: 1, minWidth: 0 }}>
          <StatusCell value={subitem.status} menuLabel="Status project" extraContent={parentItemId && new Set((subitem.ownerIds ?? []).filter(id => id && id !== 'unassigned')).size > 1 && !!profile?.memberId && (subitem.ownerIds ?? []).includes(profile.memberId) ? <PersonalCompletionSection
            target={{ parentItemId, subitemId: subitem.id }} ownerIds={subitem.ownerIds ?? []} status={subitem.status}
            onAllDone={() => onUpdate({
              status: 'Done',
              ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_'))
                ? { statusOverride: 'done' as const }
                : {}),
            })}
            renderStatus={(value, onChange, disabled) => <StatusCell value={value} onChange={onChange} disabled={disabled} ariaLabel="Jouw status" />} /> : null} onChange={v => onUpdate({
            status: v,
            ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_'))
              ? { statusOverride: v === 'Done' ? 'done' as const : 'active' as const }
              : {}),
          })} />
        </div>
      case 'timeline':
        return <div style={cellBorder}><DateRangeCell startDate={subitem.startDate} endDate={subitem.endDate} suggestedRange={suggestedPlan} onChange={(s,e) => onUpdate({
          startDate: s, endDate: e,
          ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_')) ? { datesOverride: true } : {}),
        })} /></div>
      case 'estHours': {
        // Pro-rated mode: cel toont eerlijk-verdeelde uren (subitem.estHours
        // is dan al pro-rated door de filter-map). Bij klik krijgt de
        // gebruiker een input met de ECHTE waarde (__originalEstHours)
        // zodat 'r ie die kan aanpassen — geen pro-rated overschrijf-bug.
        const orig = (subitem as { __originalEstHours?: number }).__originalEstHours
        const isProrated = typeof orig === 'number'
        return (
          <div style={cellBorder}>
            <ProRatableNumberCell
              displayValue={subitem.estHours ?? 0}
              editValue={isProrated ? orig! : (subitem.estHours ?? 0)}
              isProrated={isProrated}
              onChange={v => onUpdate({
                estHours: Number(v) || 0,
                ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_')) ? { hoursOverride: true } : {}),
              })}
            />
          </div>
        )
      }
      case 'echtGewerkt':
        return <div style={cellBorder}><EditableCell value={subitem.echtGewerkt ?? null} inputType="number" onChange={v => onUpdate({ echtGewerkt: v != null ? (v as number) : undefined })} /></div>
      case 'deadline':
        return <div style={cellBorder}><EditableCell value={subitem.deadline ?? null} inputType="date"
          suggestedValue={suggestedPlan?.deadline}
          suggestionTitle={suggestedPlan
            ? `${Math.round(suggestedPlan.effortDays * 10) / 10} werkdagen voor deze stap · ${suggestedPlan.availableDays} werkdagen beschikbaar${suggestedPlan.isTight ? ' · planning is krap' : ''}`
            : undefined}
          onChange={v => onUpdate({ deadline: (v as string) || null })} /></div>
      case 'dagen': {
        // Zelfde gedrag als bij top-level items: altijd afgeleid van
        // estHours ÷ 8, nooit los invulbaar. Zonder deze case viel 'dagen'
        // door naar de generieke number-fallback hieronder, die een eigen
        // subitem.dagen-veld liet typen dat nergens mee synchroniseerde —
        // 'estHours' en 'dagen' liepen daardoor uit elkaar.
        const days = Math.round(((subitem.estHours ?? 0) / 8) * 10) / 10
        return <div style={cellBorder}><span title="Auto: uren ÷ 8" style={{ fontSize: 13, color: 'var(--text-muted)' }}>{days || ''}</span></div>
      }
      default:
        // Generieke fallback voor custom kolommen (text/url/date/number)
        // op subitems — schrijft naar dezelfde key zodat 't keysynced
        // is met top-level items en de Column-manager.
        if (c.type === 'date')   return <div style={cellBorder}><EditableCell value={(subitem as Record<string, unknown>)[c.key] as string | null ?? null} inputType="date"   onChange={v => onUpdate({ [c.key]: (v as string) || null } as Partial<SubItem>)} /></div>
        if (c.type === 'number') return <div style={cellBorder}><EditableCell value={(subitem as Record<string, unknown>)[c.key] as number | null ?? null} inputType="number" onChange={v => onUpdate({ [c.key]: v as number } as Partial<SubItem>)} /></div>
        if (c.type === 'url')    return <div style={cellBorder}><UrlCell      value={(subitem as Record<string, unknown>)[c.key] as string ?? ''}                  onChange={v => onUpdate({ [c.key]: v } as Partial<SubItem>)} /></div>
        return <div style={cellBorder}><EditableCell value={(subitem as Record<string, unknown>)[c.key] as string ?? ''} inputType="text" onChange={v => onUpdate({ [c.key]: v } as Partial<SubItem>)} /></div>
    }
  }

  const [isDraggingMe, setIsDraggingMe] = useState(false)
  const rowBg = isDraggingMe ? 'var(--accent-light)' : (selected ? 'var(--accent-light)' : (hover ? 'var(--overlay-hover)' : 'var(--bg-card)'))
  const stickyBg = isMobile ? 'var(--bg-card)' : rowBg
  return (
    <div
      data-subitem-id={subitem.id}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('application/x-yoko-subitem')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }}
      onDrop={e => {
        const raw = e.dataTransfer.getData('application/x-yoko-subitem')
        if (!raw || !onReorderBefore || !parentItemId) return
        try {
          const data = JSON.parse(raw) as { subitemId?: string; parentItemId?: string }
          if (data.parentItemId !== parentItemId || !data.subitemId || data.subitemId === subitem.id) return
          e.preventDefault()
          e.stopPropagation()
          onReorderBefore(data.subitemId, subitem.id)
        } catch {}
      }}
      onDragEnd={() => {
        setIsDraggingMe(false)
        window.dispatchEvent(new CustomEvent('yoko-subitem-drag-end'))
      }}
      style={{
      position: 'relative',
      display: 'grid', gridTemplateColumns: gridTemplate,
      alignItems: 'center', minHeight: 44,
      borderBottom: '1px solid var(--border)',
      background: rowBg,
      opacity:    isDraggingMe ? 0.5 : 1,
      transform:  isDraggingMe ? 'scale(0.985)' : 'none',
      transition: 'background 0.1s, opacity 0.1s, transform 0.1s',
      cursor: 'default',
    }}
      onMouseEnter={e => {
        setHover(true)
        const h = e.currentTarget.querySelector<HTMLElement>('.subitem-grip')
        if (h) h.style.opacity = '1'
      }}
      onMouseLeave={e => {
        setHover(false)
        const h = e.currentTarget.querySelector<HTMLElement>('.subitem-grip')
        if (h) h.style.opacity = '0'
      }}>
      {!editName && parentItemId && fromGroupId && (
        <span draggable
          className="subitem-grip"
          title="Sleep om subitem te verplaatsen"
          onDragStart={e => {
            e.stopPropagation()
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('application/x-yoko-subitem', JSON.stringify({
              subitemId: subitem.id, parentItemId, fromGroupId,
            }))
            setIsDraggingMe(true)
            window.dispatchEvent(new CustomEvent('yoko-subitem-drag-start', { detail: { subitemId: subitem.id, name: subitem.name } }))
          }}
          style={{
            position: 'absolute', left: 3, top: '50%', transform: 'translateY(-50%)',
            width: 18, height: 28,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'grab', userSelect: 'none',
            // Zelfde contrast-fix als de row-grip hierboven: tegen de
            // achtergrond was text-secondary zonder eigen vlak nauwelijks
            // te zien.
            color: 'var(--text-primary)', fontSize: 14, fontWeight: 700, lineHeight: 1,
            opacity: hover ? 1 : 0.45, transition: 'opacity 0.12s, background 0.12s',
            zIndex: 5, borderRadius: 4,
            background: 'var(--bg-hover)',
            border: '1px solid var(--border-strong)',
          }}>⠿</span>
      )}
      {/* Eerste kolom: checkbox links, daarna ruimte, dan de tree-connector
          (verticale lijn + horizontale elbow) helemaal rechts. Eerder zat de
          checkbox tegen de lijn aan; nu staan ze duidelijk gescheiden. */}
      <div style={{ display: 'flex', alignItems: 'center', height: '100%', position: isMobile ? 'sticky' : 'relative', left: isMobile ? -16 : undefined, zIndex: isMobile ? 9 : undefined, background: stickyBg, padding: '0 0 0 23px',
        borderLeft: isMobile ? `4px solid ${rail ?? 'var(--accent)'}` : undefined,
        boxSizing: 'border-box' }}>
        {onToggleSelect && (
          <input type="checkbox" checked={!!selected} onChange={onToggleSelect}
            onClick={e => e.stopPropagation()}
            style={{ accentColor: 'var(--accent)', cursor: 'pointer', width: 13, height: 13,
              opacity: selected || hover ? 1 : 0.4, transition: 'opacity 0.15s', flexShrink: 0, zIndex: 1 }} />
        )}
        {/* Boom-connector: verticale lijn helemaal rechts, niet over de
            checkbox heen. Top-half altijd zichtbaar; bottom-half verbergen
            op laatste rij. */}
        <div aria-hidden style={{ position: 'absolute', right: 4, top: 0, bottom: isLast ? '50%' : 0, width: 2, background: rail ?? 'var(--accent)' }} />
        <div aria-hidden style={{ position: 'absolute', right: 0, top: '50%', width: 6, height: 2, background: rail ?? 'var(--accent)' }} />
      </div>
      <div style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 6, minWidth: 0,
        position: isMobile ? 'sticky' : 'relative', left: isMobile ? 24 : undefined,
        zIndex: isMobile ? 8 : undefined, background: stickyBg,
        boxShadow: isMobile ? '3px 0 7px rgba(0,0,0,0.08)' : undefined }}>
        {/* Google-link badge. Drie bronnen om het te detecteren:
            - subitem.source === 'google' (set bij handmatige nesting)
            - subitem.externalLink aanwezig (zelfde)
            - id-prefix 'si_g_' (gegenereerd door de googleSync voor
              recurring instances). Die laatste vangt oude rijen op
              die nog geen source/externalLink-veld hebben gekregen.
            Fallback wanneer externalLink ontbreekt: bouw een day-jump
            URL met de startDate zodat de badge altijd klikbaar is — open
            Google Calendar op de juiste datum, ook al weten we 't
            specifieke event-id niet. */}
        {(subitem.source === 'google' || subitem.externalLink || subitem.id?.startsWith('si_g_')) && (() => {
          const fallback = subitem.startDate
            ? (() => {
                const d = new Date(subitem.startDate)
                if (Number.isNaN(d.getTime())) return undefined
                return `https://calendar.google.com/calendar/u/0/r/day/${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
              })()
            : undefined
          return <GoogleBadge href={subitem.externalLink ?? fallback} size={13} />
        })()}
        {editName ? (
          <input autoFocus value={nameDraft}
            onChange={e => setNameDraft(e.target.value)}
            onBlur={() => { onUpdate({
              name: nameDraft,
              ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_')) ? { nameOverride: true } : {}),
            }); setEditName(false) }}
            onKeyDown={e => {
              if (e.key === 'Enter') { onUpdate({
                name: nameDraft,
                ...((subitem.source === 'google' || !!subitem.externalLink || subitem.id.startsWith('si_g_')) ? { nameOverride: true } : {}),
              }); setEditName(false) }
              if (e.key === 'Escape') setEditName(false)
            }}
            style={{ ...editInput, flex: 1 }} />
        ) : (
          <>
            {/* De naam zelf is het primaire bewerkvlak. Details hebben hun
                eigen ↗-knop; zo vereist hernoemen geen klein potlooddoel. */}
            <span
                  onClick={() => { setNameDraft(subitem.name); setEditName(true) }}
                  title="Klik om naam aan te passen"
                  style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 500,
                    cursor: 'text',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                  {subitem.name}
            </span>
            {onOpenDetail && (
              <button onClick={e => { e.stopPropagation(); onOpenDetail() }}
                title="Reageren op dit subitem" aria-label="Reacties op subitem"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, border: 0, borderRadius: 999, background: commentCount ? 'var(--accent-light)' : 'transparent', color: commentCount ? 'var(--accent)' : 'var(--text-muted)', cursor: 'pointer', padding: '3px 6px', fontSize: 11, flexShrink: 0 }}>
                <IconComment size={13} />{commentCount > 0 ? commentCount : ''}
              </button>
            )}
            {hover && onOpenDetail && (
              <button onClick={e => { e.stopPropagation(); onOpenDetail() }}
                title="Details openen"
                aria-label="Details openen"
                style={{ background: 'none', border: 'none', cursor: 'pointer',
                  color: 'var(--text-muted)', padding: '2px 6px', fontSize: 13, lineHeight: 1,
                  borderRadius: 4, flexShrink: 0 }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                ↗
              </button>
            )}
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onDelete() }}
              title="Subitem verwijderen"
              aria-label={`Subitem ${subitem.name} verwijderen`}
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                width: 24, height: 24, padding: 0, flexShrink: 0,
                border: 'none', borderRadius: 5, background: 'transparent',
                color: hover ? 'var(--danger, #c4453a)' : 'var(--text-muted)',
                cursor: 'pointer', fontSize: 18, lineHeight: 1,
                opacity: hover ? 1 : 0.65,
                transition: 'color 0.12s, background 0.12s, opacity 0.12s',
              }}
              onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)' }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
            >
              ×
            </button>
            {subitem.meetLink && (
              <a href={subitem.meetLink} target="_blank" rel="noopener noreferrer"
                onClick={e => e.stopPropagation()}
                title={subitem.startTime ? `Open Google Meet (${subitem.startTime})` : 'Open Google Meet voor deze meeting'}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 3,
                  padding: '2px 7px 2px 6px', borderRadius: 5,
                  background: '#00ac47', color: '#fff',
                  fontSize: 11, fontWeight: 500, lineHeight: 1.3,
                  flexShrink: 0, textDecoration: 'none', marginLeft: 6,
                  boxShadow: '0 1px 1px rgba(0,0,0,0.08)',
                }}>
                Meet
                {subitem.startTime && (
                  <span style={{ fontSize: 10.5, opacity: 0.9, fontWeight: 600 }}>
                    @ {subitem.startTime}
                  </span>
                )}
                <span style={{ fontSize: 10, opacity: 0.85 }}>↗</span>
              </a>
            )}
          </>
        )}
      </div>
      {cols.map(c => (
        <div key={c.key} style={{ alignSelf: 'stretch', display: 'flex', minWidth: 0, position: 'relative' }}>
          {renderCol(c)}
          {onResizeCol && (
            <div
              title="Kolom breder/smaller slepen"
              style={{ position: 'absolute', top: 0, right: -3, width: 6, height: '100%', cursor: 'col-resize', zIndex: 3 }}
              onClick={e => e.stopPropagation()}
              onMouseDown={e => {
                e.preventDefault(); e.stopPropagation()
                const startX = e.clientX
                const startW = (colWidths && colWidths[c.key]) ?? c.width
                function onMove(ev: MouseEvent) { onResizeCol!(c.key, startW + ev.clientX - startX) }
                function onUp() {
                  document.removeEventListener('mousemove', onMove)
                  document.removeEventListener('mouseup', onUp)
                }
                document.addEventListener('mousemove', onMove)
                document.addEventListener('mouseup', onUp)
              }}
            />
          )}
        </div>
      ))}
      {/* Actiekolom blijft bestaan voor uitlijning met parent-rijen. De
          verwijderknop staat bewust naast de subitemnaam: in brede Agenda-
          tabellen stond deze kolom vaak buiten beeld. */}
      <div style={{ borderLeft: '1px solid var(--border)', height: '100%' }} />
    </div>
  )
}

// ─── Subitems sectie ──────────────────────────────────────────────────────────
// Welke id's moeten we onthouden wanneer iemand een Google-subitem
// weggooit? Niet alleen die van het subitem zelf.
//
// Een meeting die je handmatig onder een project nestte krijgt een eigen
// subitem-id; de Google-kant bewaart z'n oorspronkelijke id in
// `sourceItemId`. De server bouwt de verse subitems op uit Google en
// vergelijkt die met de tombstone-lijst op de Google-id — dus een
// tombstone met alléén het subitem-id herkende hij niet, en het subitem
// kwam bij de eerstvolgende sync gewoon weer terug. Voor de gebruiker
// zag dat eruit als "verwijderen werkt niet".
function dismissTombstones(
  existing: string[] | undefined,
  subitem: { id?: string; sourceItemId?: string } | undefined,
  id: string,
): string[] {
  return [...new Set([...(existing ?? []), id, ...(subitem?.sourceItemId ? [subitem.sourceItemId] : [])])]
}

function SubItemsSection({ agendaSort, subitems, cols, gridTemplate, accentColor, selectedIds, onToggleSelect, parentItemId, parentOwnerIds, emptyOwnerCount, onInheritParentOwners, parentStartDate, parentEndDate, parentDeadline, fromGroupId, parentExternalLink, onOpenDetail, colWidths, onResizeCol, dismissedInstanceIds, onUpdate }: {
  agendaSort?: AgendaSort
  subitems: SubItem[]; cols: ColumnDef[]; gridTemplate: string
  accentColor?: string
  selectedIds?: Set<string>
  onToggleSelect?: (id: string) => void
  parentItemId?: string
  parentOwnerIds?: string[]
  emptyOwnerCount?: number
  onInheritParentOwners?: () => void
  parentStartDate?: string | null
  parentEndDate?: string | null
  parentDeadline?: string | null
  fromGroupId?: string
  parentExternalLink?: string | null
  onOpenDetail?: (sub: SubItem) => void
  colWidths?: Record<string, number>
  onResizeCol?: (key: string, width: number) => void
  // IDs van eerder verwijderde Google-instances (recurring) — zie deleteOne.
  dismissedInstanceIds?: string[]
  onUpdate: (u: SubItem[], itemPatch?: { dismissedInstanceIds?: string[] }) => void
}) {
  const selectedSubs = subitems.filter(sub => selectedIds?.has(`sub:${sub.id}`))
  const allSelected = subitems.length > 0 && selectedSubs.length === subitems.length
  function selectAll() {
    for (const sub of subitems) {
      if (allSelected || !selectedIds?.has(`sub:${sub.id}`)) onToggleSelect?.(`sub:${sub.id}`)
    }
  }
  function assignSelectedOwners(ownerIds: string[]) {
    onUpdate(subitems.map(sub => selectedIds?.has(`sub:${sub.id}`) ? {
      ...sub, ownerIds, ownerHours: normalizeOwnerHours(ownerIds, Number(sub.estHours) || 0, sub.ownerHours),
      ...((sub.source === 'google' || !!sub.externalLink || sub.id.startsWith('si_g_'))
        ? { ownerIdsLocked: true } : {}),
    } : sub))
  }
  const isMobile = useIsMobile()
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false)
  const { members: sortingMembers } = useTeam()
  const parentSortKey = JSON.stringify(agendaSort ?? null)
  const [localSort, setLocalSort] = useState<{parent:string;value:AgendaSort}|null>(null)
  const sortBy = localSort?.parent === parentSortKey ? localSort.value : agendaSort ?? null
  function toggleSort(key: string) {
    const next: AgendaSort = sortBy?.key === key
      ? sortBy.dir === 'asc' ? {key,dir:'desc'} : null
      : {key,dir:'asc'}
    setLocalSort({parent:parentSortKey,value:next})
  }
  const sortedSubitems = useMemo(() => sortSubitems(subitems, sortBy, id =>
    sortingMembers.find(member => member.id === id)?.name ?? teamData.members.find(member => member.id === id)?.name ?? id
  ), [subitems, sortBy, sortingMembers])
  const suggestedPlans = useMemo(
    () => suggestSubitemPlans(parentStartDate, parentEndDate, parentDeadline, subitems),
    [parentStartDate, parentEndDate, parentDeadline, subitems],
  )
  function updateOne(id: string, u: Partial<SubItem>) {
    // Bulk-bewustzijn: als deze subitem in een grotere selectie zit, pas de
    // wijziging op alle geselecteerde subitems binnen dit item toe. Zo kun
    // je alle subitems aanvinken en met één klik op 'Done' alles meenemen.
    const bulk = !!selectedIds && selectedIds.size > 1 && selectedIds.has(`sub:${id}`)
    onUpdate(subitems.map(s => {
      if (bulk ? selectedIds!.has(`sub:${s.id}`) : s.id === id) return { ...s, ...u }
      return s
    }))
  }
  function reorderOne(draggedId: string, targetId: string) {
    const from = subitems.findIndex(s => s.id === draggedId)
    const to = subitems.findIndex(s => s.id === targetId)
    if (from < 0 || to < 0 || from === to) return
    const next = [...subitems]
    const [moved] = next.splice(from, 1)
    const nextTarget = next.findIndex(s => s.id === targetId)
    next.splice(Math.max(0, nextTarget), 0, moved)
    onUpdate(next)
  }
  function deleteOne(id: string) {
    const deleted  = subitems.find(s => s.id === id)
    const filtered = subitems.filter(s => s.id !== id)
    // ALTIJD een tombstone, ook voor handmatige subitems. Twee kanten
    // zetten een verwijderd subitem anders terug:
    //   1. de Google-sync bouwt instances opnieuw op uit de events die
    //      Google nog teruggeeft;
    //   2. preserveStoredHistory (lib/googleMeetingHistory) plakt bij
    //      ÉLKE bord-save elk al opgeslagen subitem met een datum in het
    //      verleden terug op de rij. Dat beschermt gemaakte uren tegen een
    //      stale tab of een sync-rebuild, en de tombstone-lijst is de
    //      enige uitweg die die regel kent.
    // Alleen Google-subitems van een tombstone voorzien betekende dus dat
    // een handmatig subitem met een datum in het verleden niet weg te
    // krijgen was: weg uit beeld, en na een refresh gewoon weer terug.
    onUpdate(filtered, { dismissedInstanceIds: dismissTombstones(dismissedInstanceIds, deleted, id) })
    // Vastleggen in de geschiedenis van het hoofditem. Een subitem is geen
    // eigen rij in board_items, dus het belandt nooit in de prullenbak —
    // zonder deze regel is er achteraf geen enkel spoor van wie 't wanneer
    // heeft weggegooid.
    // Geen naam? Dan niets erachter zetten. Een rauwe id ('1791466688562')
    // in het logboek zegt niemand iets en ziet eruit als een fout.
    if (parentItemId) void logItemActivity(parentItemId, 'verwijderde subitem', deleted?.name?.trim() || undefined)
  }
  const [justCreatedSubId, setJustCreatedSubId] = useState<string | null>(null)
  function addOne() {
    if (isMobile) {
      setMobileCreateOpen(true)
      return
    }
    const id = Date.now().toString()
    const inheritedOwners = [...new Set((parentOwnerIds ?? []).filter(ownerId => ownerId && ownerId !== 'unassigned'))]
    onUpdate([...subitems, { id, name: 'Nieuw subitem', ownerIds: inheritedOwners, status: '', startDate: null, endDate: null, estHours: 0 }])
    // Onthoud de net-aangemaakte id zodat de rij meteen in edit-mode
    // staat en de gebruiker direct kan typen i.p.v. de placeholder
    // 'Nieuw subitem' apart te moeten aanklikken.
    setJustCreatedSubId(id)
    setTimeout(() => setJustCreatedSubId(prev => prev === id ? null : prev), 5000)
  }
  function createMobileSubitem(values: MobileCreateValues) {
    const id = Date.now().toString()
    const inheritedOwners = [...new Set((parentOwnerIds ?? []).filter(ownerId => ownerId && ownerId !== 'unassigned'))]
    onUpdate([...subitems, {
      id, name: values.name, ownerIds: values.ownerIds.length > 0 ? values.ownerIds : inheritedOwners, status: values.status,
      startDate: values.startDate, endDate: values.endDate,
      deadline: values.deadline, estHours: values.estHours,
    }])
    setMobileCreateOpen(false)
  }
  const rail = accentColor ?? 'var(--accent)'
  const hdrCell: React.CSSProperties = { padding: '6px 8px', fontSize: 11.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', borderLeft: '1px solid var(--border)' }

  // Subitem-only header labels per known column key. Falls back to the
  // parent column label so custom columns get something sensible.
  const headerLabelFor = (key: string, fallback: string) => {
    if (key === 'owner')       return 'Owner'
    if (key === 'status')      return 'Status'
    if (key === 'timeline')    return 'Timeline'
    if (key === 'estHours')    return 'Est.'
    if (key === 'echtGewerkt') return 'Echt gewerkt'
    return fallback
  }

  // Monday-stijl: subitems leven in een eigen 'sub-card' met ruimte aan
  // de linkerkant voor de connector-lijn, witruimte boven en onder, en
  // een eigen lichte achtergrond. Eindigt onder met de '+ subitem' actie.
  return (
    <div style={{ background: 'var(--bg-base)', padding: '14px 24px 14px 48px', position: 'relative' }}>
      {/* Connector-lijn van de parent-rij naar de subitem-block — zacht
          gekleurde verticale lijn, gevolgd door een ronde 'turn' rechts. */}
      <div aria-hidden style={{ position: 'absolute', left: 32, top: 0, bottom: 14, width: 2, background: rail, opacity: 0.55 }} />
      <div style={{
        background: 'var(--bg-card)', borderRadius: 10,
        border: '1px solid var(--border-strong)', overflow: 'hidden',
      }}>
        <div style={{ display: 'grid', gridTemplateColumns: gridTemplate, background: 'transparent', borderBottom: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <input type="checkbox" aria-label="Alle subitems selecteren"
              checked={allSelected} disabled={!onToggleSelect || subitems.length === 0}
              ref={node => { if (node) node.indeterminate = selectedSubs.length > 0 && !allSelected }}
              onChange={selectAll} style={{ accentColor: rail, cursor: 'pointer' }} />
          </div>
          <div style={{ position: 'relative', display: 'flex' }}>
            <button onClick={() => toggleSort('name')} style={{ flex: 1, border: 0, background: 'none', cursor: 'pointer', padding: '8px 12px', textAlign: 'left', fontSize: 11.5, fontWeight: 600, color: sortBy?.key === 'name' ? 'var(--text-primary)' : 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Subitem {sortBy?.key === 'name' ? (sortBy.dir === 'asc' ? '▲' : '▼') : ''}
            </button>
            {onResizeCol && <div title="Subitemnaam breder/smaller slepen" style={{ position: 'absolute', top: 0, right: -3, width: 6, height: '100%', cursor: 'col-resize', zIndex: 3 }}
              onMouseDown={e => {
                e.preventDefault(); e.stopPropagation()
                const startX = e.clientX; const startW = colWidths?.name ?? 200
                const onMove = (event: MouseEvent) => onResizeCol('name', startW + event.clientX - startX)
                const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
                document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp)
              }} />}
          </div>
          {cols.map(c => (
            <div key={c.key} style={{ ...hdrCell, position: 'relative', whiteSpace: 'nowrap', ...(isPersonalColumn(c.key) ? { borderLeft: '3px double var(--border-strong)', background: 'var(--bg-base)' } : {}) }}>
              <button disabled={isPersonalColumn(c.key)} onClick={() => toggleSort(c.key)} style={{ border: 0, padding: 0, background: 'none', cursor: isPersonalColumn(c.key) ? 'default' : 'pointer', color: sortBy?.key === c.key ? 'var(--text-primary)' : 'inherit', font: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit' }}>
                {headerLabelFor(c.key, c.label)} {sortBy?.key === c.key ? (sortBy.dir === 'asc' ? '▲' : '▼') : ''}
              </button>
              {(c.key === 'owner' || c.key === 'ownerIds') && selectedSubs.length > 0 && (
                <div style={{ marginTop: 6 }}>
                  <OwnersCell value={commonOwnerIds(selectedSubs)}
                    triggerLabel={`Wijzig owners (${selectedSubs.length})`}
                    avatarSize={24} onChange={assignSelectedOwners} />
                </div>
              )}
              {(c.key === 'owner' || c.key === 'ownerIds') && selectedSubs.length === 0 && (parentOwnerIds ?? []).some(ownerId => ownerId && ownerId !== 'unassigned') && (emptyOwnerCount ?? 0) > 0 && onInheritParentOwners && (
                <button type="button" onClick={event => { event.stopPropagation(); onInheritParentOwners() }}
                  aria-label={`Neem owners over voor ${emptyOwnerCount} lege subitems`}
                  title={`Vul ${emptyOwnerCount} lege subitem${emptyOwnerCount === 1 ? '' : 's'} met de owners van het hoofditem`}
                  style={{ display: 'block', marginTop: 5, padding: '3px 6px', border: '1px solid var(--border)', borderRadius: 5,
                    background: 'var(--bg-hover)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 10.5,
                    fontWeight: 700, lineHeight: 1.2, textTransform: 'none', letterSpacing: 0, whiteSpace: 'nowrap' }}>
                  ↓ Neem over
                </button>
              )}
              {onResizeCol && (
                <div
                  title="Kolom breder/smaller slepen"
                  style={{ position: 'absolute', top: 0, right: -3, width: 6, height: '100%', cursor: 'col-resize', zIndex: 3 }}
                  onClick={e => e.stopPropagation()}
                  onMouseDown={e => {
                    e.preventDefault(); e.stopPropagation()
                    const startX = e.clientX
                    const startW = (colWidths && colWidths[c.key]) ?? c.width
                    function onMove(ev: MouseEvent) { onResizeCol!(c.key, startW + ev.clientX - startX) }
                    function onUp() {
                      document.removeEventListener('mousemove', onMove)
                      document.removeEventListener('mouseup', onUp)
                    }
                    document.addEventListener('mousemove', onMove)
                    document.addEventListener('mouseup', onUp)
                  }}
                />
              )}
            </div>
          ))}
          <div style={{ borderLeft: '1px solid var(--border)' }} />
        </div>
        <SubitemRows subitems={sortedSubitems} cols={cols} gridTemplate={gridTemplate}
          rail={rail}
          suggestedPlans={suggestedPlans}
          selectedIds={selectedIds} onToggleSelect={onToggleSelect}
          parentItemId={parentItemId} fromGroupId={fromGroupId} parentExternalLink={parentExternalLink}
          onOpenDetail={onOpenDetail}
          justCreatedSubId={justCreatedSubId}
          colWidths={colWidths} onResizeCol={onResizeCol}
          updateOne={updateOne} deleteOne={deleteOne} reorderOne={reorderOne} />
        {/* Som-rij voor de subitems van dit item — dezelfde stijl als de
            groep-som onderaan de hoofdtabel. Toont alleen wanneer 'r
            ten minste 1 subitem is. */}
        {subitems.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: gridTemplate, borderTop: '1px solid var(--border)', background: 'var(--overlay-faint)' }}>
            <div />
            <div style={{ padding: '5px 14px', fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Som</div>
            {cols.map(col => {
              const sumHours = subitems.reduce((s, si) => s + (Number(si.estHours) || 0), 0)
              const sumDagen = Math.round(sumHours / 8 * 10) / 10
              return (
                <div key={col.key} style={{ padding: '5px 8px', fontSize: 11, color: 'var(--text-muted)', borderLeft: '1px solid var(--border)', fontWeight: 600 }}>
                  {col.key === 'estHours' ? `${sumHours}u` : col.key === 'dagen' ? sumDagen : ''}
                </div>
              )
            })}
            <div style={{ borderLeft: '1px solid var(--border)' }} />
          </div>
        )}
        <div style={{ padding: '8px 12px 8px 56px' }}>
          <button onClick={addOne} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12.5, padding: 0 }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-secondary)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>
            + Voeg subitem toe
          </button>
        </div>
      </div>
      {mobileCreateOpen && <MobileCreateItemSheet kind="subitem" onClose={() => setMobileCreateOpen(false)} onCreate={createMobileSubitem} />}
    </div>
  )
}

// Subitem-rijen met Done-subgroep collapse. Active eerst (vroegste datum
// bovenaan), daarna een inklapbare "Done (N)" sectie.
function SubitemRows({ subitems, cols, gridTemplate, rail, suggestedPlans, selectedIds, onToggleSelect, parentItemId, fromGroupId, parentExternalLink, onOpenDetail, justCreatedSubId, colWidths, onResizeCol, updateOne, deleteOne, reorderOne }: {
  subitems: SubItem[]; cols: ColumnDef[]; gridTemplate: string; rail: string
  suggestedPlans?: Record<string, SuggestedSubitemPlan>
  selectedIds?: Set<string>; onToggleSelect?: (id: string) => void
  parentItemId?: string
  fromGroupId?: string
  // Master-link van de recurring parent — gebruiken we als fallback voor
  // subitems die nog geen eigen externalLink hebben (oude rows van vóór
  // de per-instance link werd opgeslagen).
  parentExternalLink?: string | null
  onOpenDetail?: (sub: SubItem) => void
  // Id van een net-aangemaakte subitem — die rij start meteen in edit-mode.
  justCreatedSubId?: string | null
  // Column-resize doorgegeven van BoardGroupSection zodat subitem-rijen
  // ook een drag-handle per cel kunnen renderen.
  colWidths?: Record<string, number>
  onResizeCol?: (key: string, width: number) => void
  updateOne: (id: string, u: Partial<SubItem>) => void
  deleteOne: (id: string) => void
  reorderOne: (draggedId: string, targetId: string) => void
}) {
  const [doneOpen, setDoneOpen] = useState(false)
  const cutoff = googleMeetingArchiveCutoff(new Date())
  const isDone = (s: SubItem) => s.status === 'Done' || isPastGoogleMeeting(s, cutoff)
  const active = subitems.filter(s => !isDone(s))
  const done   = subitems.filter(isDone)
  // 'Laatste' = bepaalt of de verticale connector na deze rij doorloopt.
  // Wanneer Done bestaat is de Done-header de laatste; anders de laatste
  // actieve rij. Bij geopende Done is de laatste done-rij de finale.
  const lastActiveIdx = active.length - 1
  const hasDone = done.length > 0
  const lastDoneIdx  = done.length - 1
  return (
    <>
      {active.map((sub, idx) => (
        <SubItemRow key={sub.id} subitem={sub} cols={cols} gridTemplate={gridTemplate}
          rail={rail}
          suggestedPlan={suggestedPlans?.[sub.id]}
          selected={selectedIds?.has(`sub:${sub.id}`) ?? false}
          onToggleSelect={onToggleSelect ? () => onToggleSelect(`sub:${sub.id}`) : undefined}
          isLast={!hasDone && idx === lastActiveIdx}
          parentItemId={parentItemId} fromGroupId={fromGroupId} parentExternalLink={parentExternalLink}
          onOpenDetail={onOpenDetail ? () => onOpenDetail(sub) : undefined}
          defaultEditName={sub.id === justCreatedSubId}
          colWidths={colWidths} onResizeCol={onResizeCol}
          onUpdate={u => updateOne(sub.id, u)} onDelete={() => deleteOne(sub.id)}
          onReorderBefore={reorderOne} />
      ))}
      {hasDone && (
        <>
          <button
            type="button"
            onClick={e => { e.preventDefault(); e.stopPropagation(); setDoneOpen(o => !o) }}
            onPointerDown={e => e.stopPropagation()}
            style={{
              width: '100%', textAlign: 'left',
              background: 'var(--overlay-faint)', border: 'none',
              borderBottom: '1px solid var(--border)',
              padding: 0, cursor: 'pointer',
              // Zelfde kolomraster als de subitem-rijen eronder, zodat het
              // urentotaal recht onder de Est-kolom staat in plaats van
              // achter de tekst te bungelen.
              display: 'grid', gridTemplateColumns: gridTemplate, alignItems: 'center',
              fontSize: 11.5, fontWeight: 700, color: 'var(--text-muted)',
              textTransform: 'uppercase', letterSpacing: '0.05em',
              position: 'relative',
            }}>
            {/* Tree-connector voor de Done-header: verticale lijn + elbow.
                Eindigt hier wanneer Done dicht is, loopt door wanneer open. */}
            <span aria-hidden style={{ position: 'absolute', left: 36 - 4 - 2, top: 0, bottom: doneOpen ? 0 : '50%', width: 2, background: rail }} />
            <span aria-hidden style={{ position: 'absolute', left: 36 - 4, top: '50%', width: 6, height: 2, background: rail }} />
            <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingRight: 2 }}>
              <span style={{ fontSize: 9, lineHeight: 1, display: 'inline-block', width: 10 }}>{doneOpen ? '▼' : '▶'}</span>
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px 7px 6px',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <span style={{ width: 9, height: 9, borderRadius: 2, background: '#00c875', flexShrink: 0 }} />
              Done ({done.length})
            </span>
            {cols.map(col => {
              const uren = done.reduce((som, sub) => som + (Number(sub.estHours) || 0), 0)
              return (
                <span key={col.key} style={{ padding: '7px 8px', borderLeft: '1px solid var(--border-light)', textTransform: 'none' }}>
                  {col.key === 'estHours' && uren > 0 ? `${Math.round(uren * 10) / 10}u`
                    : col.key === 'dagen' && uren > 0 ? Math.round((uren / 8) * 10) / 10 : ''}
                </span>
              )
            })}
            <span />
          </button>
          {doneOpen && done.map((sub, idx) => (
            <SubItemRow key={sub.id} subitem={sub} cols={cols} gridTemplate={gridTemplate}
              rail={rail}
              suggestedPlan={suggestedPlans?.[sub.id]}
              selected={selectedIds?.has(`sub:${sub.id}`) ?? false}
              onToggleSelect={onToggleSelect ? () => onToggleSelect(`sub:${sub.id}`) : undefined}
              isLast={idx === lastDoneIdx}
              parentItemId={parentItemId} fromGroupId={fromGroupId} parentExternalLink={parentExternalLink}
              onOpenDetail={onOpenDetail ? () => onOpenDetail(sub) : undefined}
              colWidths={colWidths} onResizeCol={onResizeCol}
              onUpdate={u => updateOne(sub.id, u)} onDelete={() => deleteOne(sub.id)}
              onReorderBefore={reorderOne} />
          ))}
        </>
      )}
    </>
  )
}

// ─── Notes preview cel ──────────────────────────────────────────────────────
// Klik → inline-textarea om de notitie direct in de kolom te bewerken.
// Klik op het '↗'-pijltje rechts opent alsnog het detail-drawer voor lange
// notities. Strippen we de HTML-tags die uit oudere imports (Google-
// beschrijvingen) kunnen komen, anders zie je <p>…</p> letterlijk in de cel.
function NotesPreview({ value, onOpen, onSave }: {
  value: string
  onOpen: () => void
  onSave: (next: string) => void
}) {
  const plain = (value ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>\s*<p[^>]*>/gi, ' · ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft]     = useState(plain)
  const taRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (editing) setDraft(plain) }, [editing, plain])
  function commit() {
    setEditing(false)
    const next = draft.trim()
    if (next !== plain) onSave(next)
  }
  function cancel() {
    setEditing(false)
    setDraft(plain)
  }
  if (editing) {
    return (
      <textarea
        ref={taRef}
        autoFocus
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onClick={e => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); cancel() }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit() }
        }}
        rows={2}
        placeholder="Notitie…"
        style={{
          width: '100%', resize: 'none', border: '1px solid var(--accent)',
          borderRadius: 4, background: 'var(--bg-base)', color: 'var(--text-primary)',
          fontSize: 13, padding: '3px 5px', outline: 'none', fontFamily: 'inherit',
          lineHeight: 1.35,
        }}
      />
    )
  }
  return (
    <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
      <div onClick={e => { e.stopPropagation(); setEditing(true) }}
        title={plain || 'Klik om notitie toe te voegen'}
        style={{
          cursor: 'text', fontSize: 13, padding: '0 4px',
          color: plain ? 'var(--text-secondary)' : 'var(--text-muted)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          flex: 1, minWidth: 0, userSelect: 'none',
        }}>
        {plain || '—'}
      </div>
      <button
        onClick={e => { e.stopPropagation(); onOpen() }}
        title="Open in detail-paneel"
        style={{
          background: 'none', border: 'none', cursor: 'pointer',
          color: 'var(--text-muted)', fontSize: 12, lineHeight: 1,
          padding: '2px 4px', borderRadius: 3, flexShrink: 0, opacity: 0.6,
        }}
        onMouseEnter={e => (e.currentTarget.style.opacity = '1')}
        onMouseLeave={e => (e.currentTarget.style.opacity = '0.6')}
      >↗</button>
    </div>
  )
}

// ─── Item rij ─────────────────────────────────────────────────────────────────
type OpenItemRequest = { id: string; subitemId?: string }
function BoardRow({ agendaSort, item, cols, gridTemplate, subGridTemplate, subColWidths, onResizeSubCol, selected, accentColor, onToggleSelect, selectedIds, onToggleSubitem, groupId, reorderMode, isFirst, isLast, onMoveUp, onMoveDown, colWidths, onResizeCol, onUpdate, onDelete, defaultEditName, openRequest, onCloseRequest }: {
  agendaSort?: AgendaSort
  item: BoardItem; cols: ColumnDef[]; gridTemplate: string
  openRequest?: OpenItemRequest | null; onCloseRequest?: () => void
  // Subitem-tabel gebruikt eigen breedtes zodat resizen daar de parent-
  // rij niet meeverandert.
  subGridTemplate?: string
  subColWidths?:    Record<string, number>
  onResizeSubCol?:  (key: string, width: number) => void
  selected: boolean
  accentColor?: string
  selectedIds?: Set<string>
  onToggleSubitem?: (id: string) => void
  // Voor subitem-drag-to-unnest: subitems moeten weten welke parent + groep
  // ze verlaten zodat de drop-handler kan opruimen.
  groupId?: string
  onToggleSelect: () => void
  reorderMode: boolean
  isFirst: boolean
  isLast: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  // Column-resize via subitem-cellen — geven we door zodat de gebruiker
  // niet hoeft te scrollen naar de sticky header bovenin.
  colWidths?: Record<string, number>
  onResizeCol?: (key: string, width: number) => void
  onUpdate: (u: Partial<BoardItem>) => void; onDelete: () => void
  // Wanneer true initialiseert de rij in name-edit-modus. Wordt door
  // 'Voeg item toe' gezet zodat de gebruiker direct kan typen zonder
  // eerst nog eens op de naam te hoeven klikken.
  defaultEditName?: boolean
}) {
  const isMobile = useIsMobile()
  const { profile } = useProfile()
  const { members: liveTeam } = useTeam()
  const [hover,     setHover]     = useState(false)
  const [itemColorPicker, setItemColorPicker] = useState(false)
  const itemColorBtnRef = useRef<HTMLButtonElement>(null)
  const [editName,  setEditName]  = useState(!!defaultEditName)
  const [nameDraft, setNameDraft] = useState(item.name)
  const [expanded, setExpandedState] = useState(() => loadRememberedItemExpansion(item.id))
  const allSubitems = item.subitems ?? []
  const subitems    = visibleRecurringSubitems(item.source, allSubitems)
  const hasSubitems = subitems.length > 0

  function setExpanded(next: boolean | ((current: boolean) => boolean)) {
    setExpandedState(current => {
      const value = typeof next === 'function' ? next(current) : next
      rememberItemExpansion(item.id, value)
      return value
    })
  }

  function saveItemName() {
    const inferred = defaultEditName ? inferWeekPlanning(nameDraft) : null
    onUpdate({
      name: nameDraft,
      ...(inferred ? {
        startDate: inferred.startDate,
        endDate: inferred.endDate,
        estHours: inferred.estHours,
        dagen: inferred.estHours / 8,
      } : {}),
    })
    setEditName(false)
  }

  // Voor recurring Google-events: bereken de link naar de éérstvolgende
  // instance (of de laatste als alles voorbij is). We gebruiken 'm zowel
  // voor 't Google-badge naast de naam als voor de naam-klik zelf op
  // Google-parents, zodat één klik op de hoofd-rij direct in Google
  // Calendar opent op het juiste moment.
  const googleHref: string | undefined = (() => {
    if (item.source !== 'google') return undefined
    const today = new Date().toISOString().slice(0, 10)
    const upcoming = subitems
      .filter(s => s.externalLink)
      .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''))
    const next = upcoming.find(s => (s.startDate ?? '') >= today) ?? upcoming[upcoming.length - 1]
    return next?.externalLink ?? item.externalLink ?? undefined
  })()

  // Tijdstip naast de Meet-knop. Voor recurring meetings: tijd van de
  // EERSTVOLGENDE instance (of de laatste als alles voorbij is). Voor
  // single-events: het eigen item.startTime. Format: HH:MM zonder seconden.
  const nextMeetingTime: string | null = (() => {
    if (item.source !== 'google') return null
    const today = new Date().toISOString().slice(0, 10)
    const subs = subitems
      .filter(s => s.startTime)
      .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''))
    if (subs.length > 0) {
      const next = subs.find(s => (s.startDate ?? '') >= today) ?? subs[subs.length - 1]
      return next?.startTime ?? null
    }
    return (item as { startTime?: string | null }).startTime ?? null
  })()

  // Comments per board-item — leeft naast 'journal' in de DetailPanel,
  // maar bereikbaar via een knop direct op de rij.
  const [commentCount, setCommentCount] = useState(0)
  const [showDetail, setShowDetail] = useState(false)
  // Subitem-detail: zelfde drawer als parent items, maar voor één subitem.
  const [openSub, setOpenSub] = useState<SubItem | null>(null)
  // Vanuit een subitem kun je het hoofditem bekijken zonder je plek kwijt
  // te raken. Dezelfde drawer wisselt van inhoud; terug brengt je exact bij
  // het subitem waar je vandaan kwam.
  const [showParentFromSub, setShowParentFromSub] = useState(false)
  useEffect(() => {
    const refresh = () => {
      const threads = loadCommentsFor('board-item:' + item.id)
      setCommentCount(threads.reduce((s, t) => s + t.thread.length, 0))
    }
    refresh()
    return onCommentsUpdate(refresh)
  }, [item.id])

  // ?drawer=<itemId> in de URL = deeplink vanuit een andere view (bv. de
  // werkdruk-widget op de homepage) die direct het detail wil openen
  // wanneer deze rij rendert. Lees één keer op mount en wis de param uit
  // de URL zodat ie niet bij elke pageload opnieuw triggert.
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!openRequest) return
    if (openRequest.id !== item.id) { setShowDetail(false); setOpenSub(null); return }
    const params = new URLSearchParams(window.location.search)
    const wantId = openRequest.id
    if (wantId && wantId === item.id) {
      const sub = item.subitems?.find(s => s.id === openRequest.subitemId)
      if (sub) { setExpanded(true); setOpenSub(sub) }
      else setShowDetail(true)
      params.delete('drawer')
      params.delete('subitem')
      const qs = params.toString()
      const next = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
      window.history.replaceState(null, '', next)
    }
  }, [item.id, openRequest])

  // Auto-rollup: als parent een veld leeg laat én er zijn subitems, dan
  // afleiden uit subitems. Hours doen we al verderop in de Cell-dispatcher
  // (read-only sum). Hier: timeline + owners.
  //
  // Timeline: zie lib/itemDatums.ts. Heeft het item zelf datums, dan
  // gelden die; maak je ze leeg, dan volgt hij weer de subitems. Eerder
  // won de subitem-rollup altijd, en dan kaapte één kort subitem de
  // periode die je zelf op de klus had gezet.
  let effectiveItem: BoardItem = allSubitems.length === subitems.length
    ? item
    : { ...item, subitems }
  if (hasSubitems) {
    const updates: Partial<BoardItem> = {}
    const rollup = itemDatums({ ...item, subitems })
    if (rollup.bron === 'subitems') {
      updates.startDate = rollup.startDate
      updates.endDate   = rollup.endDate
      // De datumcel moet verderop nog kunnen zien dat deze datums geleend
      // zijn. Zonder dit vlaggetje leest hij de rollup terug als 'eigen
      // periode' en biedt hij een ↺ aan die niets heeft om leeg te maken.
      updates.__datumsUitSubitems = true
    }
    // Owner-rollup: alle eigenaren over subitems verzamelen en samenvoegen
    // met de parent eigen ownerIds. Voorheen vulden we alleen aan wanneer
    // de parent helemaal leeg was; daardoor zag je niet de Yoko-collega's
    // die aan bv. instances van een Google recurring-meeting waren
    // toegevoegd. Display-only: een klik op de owner-cel schrijft alleen
    // naar de parent's ownerIds, subitem-owners blijven onaangeraakt.
    const activeMemberIds = new Set(liveTeam.filter(member => !member.hidden && !member.inactive).map(member => member.id))
    const ownerRollup = relevantOwnerRollup(item, activeMemberIds, new Date(), 35)
    // De hoofdregel toont owners van actuele/relevante subitems. Staat daar
    // niemand (bv. alles op Done), dan de eigen owners van het hoofditem en
    // anders alsnog die van de subitems — een lege owner-cel terwijl de
    // subitems wél eigenaren hebben, helpt niemand. Historische owners
    // blijven als metadata beschikbaar.
    updates.ownerIds = ownerRollup.displayOwnerIds
    updates.__relevantOwnerIds = ownerRollup.displayOwnerIds
    updates.__historicalOwnerIds = ownerRollup.historicalOwnerIds
    // Subitems zijn altijd de bron voor de parent-verdeling. Een oude,
    // handmatig opgeslagen ownerHours-map op het hoofditem mag de rollup
    // nooit overrulen. Expliciete subitem-ownerHours blijven behouden;
    // alleen subitems zonder verdeling vallen terug op gelijke shares.
    const rolled = relevantOwnerHours(ownerRollup.displaySubitems)
    // Geen subitem-verdeling (de hoofdregel valt terug op z'n eigen
    // eigenaren)? Dan blijft de handmatige verdeling van het hoofditem
    // staan in plaats van 'm weg te gooien.
    updates.ownerHours = Object.keys(rolled).length > 0 ? rolled : item.ownerHours
    // Komt de verdeling uit de subitems, dan valt er op de hoofdregel
    // niets aan te slepen: die uren worden bij de volgende render weer
    // opgeteld uit de subitems. De cel laat 'm daarom alleen zien, net
    // als het detailvenster al deed.
    updates.__ownerHoursUitSubitems = Object.keys(rolled).length > 0
    updates.__relevantOwnerHoursTotal = ownerRollup.displaySubitems.length > 0
      ? ownerRollup.displaySubitems.reduce((sum, sub) => sum + (Number(sub.estHours) || 0), 0)
      : undefined
    // Status NIET auto-rollen. Done subitems blijven gewoon in het
    // parent-item zichtbaar; pas wanneer jij het item zelf op Done zet
    // verhuist 't naar de Done-groep. Voorkomt dat een item ongewenst
    // wegspringt zodra de laatste subitem klaar is.
    if (Object.keys(updates).length > 0) effectiveItem = { ...effectiveItem, ...updates }
  }

  const personalTarget: CompletionTarget = { parentItemId: item.id }
  const effectiveOwners = [...new Set(effectiveItem.ownerIds.filter(id => id && id !== 'unassigned'))]

  const rowBg = selected ? 'var(--accent-light)' : (hover ? 'var(--overlay-hover)' : 'var(--bg-card)')
  const stickyBg = isMobile ? 'var(--bg-card)' : rowBg

  return (
    <>
      <div style={{
        display: 'grid', gridTemplateColumns: gridTemplate,
        alignItems: 'center', minHeight: 44,
        // Rij-onderlijn iets prominenter dan border-light maar nog steeds
        // zachter dan de groep-rand zelf.
        borderBottom: expanded ? 'none' : '1px solid var(--border)',
        background: rowBg,
        transition: 'background 0.1s',
      }}
        onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>

        {/* Selection checkbox */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', paddingLeft: 16,
          position: isMobile ? 'sticky' : 'relative', left: isMobile ? -16 : undefined,
          zIndex: isMobile ? 9 : undefined, background: stickyBg,
          borderLeft: isMobile ? `4px solid ${accentColor}` : undefined,
          boxSizing: 'border-box' }}>
          <input type="checkbox" checked={selected} onChange={onToggleSelect}
            onClick={e => e.stopPropagation()}
            style={{ accentColor: 'var(--accent)', cursor: 'pointer', width: 15, height: 15,
              opacity: selected || hover ? 1 : 0.5, transition: 'opacity 0.15s' }} />
        </div>

        <div style={{ padding: '6px 14px 6px 4px', display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, cursor: 'pointer',
          position: isMobile ? 'sticky' : 'relative', left: isMobile ? 24 : undefined,
          zIndex: isMobile ? 8 : undefined, background: stickyBg,
          boxShadow: isMobile ? '3px 0 7px rgba(0,0,0,0.08)' : undefined }}
          onClick={e => {
            // Klik op een 'leeg' deel van de title-cel (tussen checkbox en
            // titel of net naast de pill-knoppen) opent 't detail-drawer.
            // Inner buttons en de naam-span doen stopPropagation, dus daar
            // bubbelt 't niet naartoe.
            if (editName) return
            const tgt = e.target as HTMLElement
            if (tgt.closest('button, a, input, [data-no-detail]')) return
            setShowDetail(true)
          }}>
          <button onClick={e => { e.stopPropagation(); setExpanded(x => !x) }}
            title={hasSubitems ? `${subitems.length} subitems` : 'Subitems toevoegen'}
            style={{
              background: 'none', border: 'none', padding: '3px 4px', cursor: 'pointer',
              fontSize: 13, lineHeight: 1,
              color: hasSubitems ? (expanded ? 'var(--text-primary)' : 'var(--text-secondary)') : hover ? 'rgba(122,132,160,0.4)' : 'transparent',
              flexShrink: 0, width: isMobile ? 18 : 22, textAlign: 'center', transition: 'color 0.1s',
            }}>{expanded ? '▼' : '▶'}</button>

          {/* Subitem-count badge weggehaald — de '5'-pill voegde visuele
              ruis toe. Het chevron-icoon laat al genoeg zien dat er
              subitems onder zitten. */}

          <button ref={itemColorBtnRef}
            data-no-detail
            onClick={e => { e.stopPropagation(); setItemColorPicker(open => !open) }}
            title={item.color ? 'Itemkleur wijzigen' : 'Eigen itemkleur instellen'}
            aria-label={`Kleur van ${item.name || 'item'} wijzigen`}
            style={{
              width: 13, height: 13, borderRadius: 4, flexShrink: 0, padding: 0,
              background: item.color ?? accentColor ?? '#9aadbd', cursor: 'pointer',
              border: item.color ? '2px solid transparent' : '1px dashed var(--text-muted)',
              boxShadow: item.color ? '0 0 0 1px rgba(0,0,0,0.08)' : 'none',
            }} />
          {itemColorPicker && (
            <PortalDropdown anchor={itemColorBtnRef} onClose={() => setItemColorPicker(false)}>
              <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, padding: 10, boxShadow: '0 8px 28px rgba(0,0,0,0.4)' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 700, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Itemkleur</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 5 }}>
                  {PALETTE.map(color => (
                    <button key={color} aria-label={`Kies kleur ${color}`}
                      onClick={() => { onUpdate({ color }); setItemColorPicker(false) }}
                      style={{ width: 24, height: 24, borderRadius: 5, background: color,
                        border: item.color === color ? '3px solid var(--text-primary)' : '2px solid transparent',
                        cursor: 'pointer', padding: 0 }} />
                  ))}
                </div>
                <button onClick={() => { onUpdate({ color: undefined }); setItemColorPicker(false) }}
                  style={{ marginTop: 9, width: '100%', padding: '6px 8px', borderRadius: 6,
                    border: '1px solid var(--border-light)', background: 'var(--bg-hover)',
                    color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                  Gebruik groepskleur
                </button>
              </div>
            </PortalDropdown>
          )}

          {item.source === 'google' && !isMobile && <GoogleBadge href={googleHref} />}
          {typeof item.meetLink === 'string' && item.meetLink && !isMobile && (
            <a href={item.meetLink} target="_blank" rel="noopener noreferrer"
              onClick={e => e.stopPropagation()}
              title={nextMeetingTime ? `Open Google Meet (${nextMeetingTime})` : 'Open Google Meet'}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                padding: '2px 8px 2px 6px', borderRadius: 5,
                background: '#00ac47', color: '#fff',
                fontSize: 11, fontWeight: 500, lineHeight: 1.3,
                flexShrink: 0, textDecoration: 'none',
                boxShadow: '0 1px 1px rgba(0,0,0,0.08)',
              }}>
              Meet
              {nextMeetingTime && (
                <span style={{ fontSize: 10.5, opacity: 0.9, fontWeight: 600 }}>
                  @ {nextMeetingTime}
                </span>
              )}
              <span style={{ fontSize: 10, opacity: 0.85 }}>↗</span>
            </a>
          )}

          {editName && item.source !== 'google' ? (
            <input autoFocus value={nameDraft}
              onChange={e => setNameDraft(e.target.value)}
              onFocus={e => e.currentTarget.select()}
              onBlur={saveItemName}
              onKeyDown={e => {
                if (e.key === 'Enter') saveItemName()
                if (e.key === 'Escape') setEditName(false)
              }}
              style={{ ...editInput, flex: 1 }} />
          ) : (
            <>
              <span
                onClick={e => {
                  e.stopPropagation()
                  if (item.source === 'google') {
                    setShowDetail(true)
                    return
                  }
                  setNameDraft(item.name)
                  setEditName(true)
                }}
                title={item.source === 'google' ? 'Details openen' : 'Klik om naam aan te passen'}
                style={{ fontSize: 14.5, color: 'var(--text-primary)', fontWeight: 500,
                  cursor: item.source === 'google' ? 'pointer' : 'text',
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                {item.name}
              </span>
              {(hover || isMobile) && (
                <button
                  onClick={e => { e.stopPropagation(); setShowDetail(true) }}
                  title="Details openen"
                  aria-label="Details openen"
                  style={{ background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-muted)', padding: '2px 6px', fontSize: 14, lineHeight: 1,
                    borderRadius: 4, flexShrink: 0 }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                  ↗
                </button>
              )}
            </>
          )}

          {typeof item.meetLink === 'string' && item.meetLink && isMobile && (
            <a href={item.meetLink} target="_blank" rel="noopener noreferrer"
              onClick={e => e.stopPropagation()}
              title={nextMeetingTime ? `Open Google Meet (${nextMeetingTime})` : 'Open Google Meet'}
              aria-label={nextMeetingTime ? `Open Google Meet om ${nextMeetingTime}` : 'Open Google Meet'}
              style={{
                width: 26, height: 26, borderRadius: 6,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                background: '#00ac47', color: '#fff', textDecoration: 'none',
                fontSize: 13, fontWeight: 700, lineHeight: 1, flexShrink: 0,
              }}>
              ↗
            </a>
          )}

          {/* Comments-knop — opent het detail-drawer en scrolt naar opmerkingen.
              Felle pill bij ≥1 opmerking, anders een subtiele outline-icon. */}
          <button onClick={(e) => { e.stopPropagation(); setShowDetail(true) }}
            title={commentCount > 0 ? `${commentCount} opmerking${commentCount === 1 ? '' : 'en'}` : 'Plaats opmerking'}
            style={commentCount > 0 ? {
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: isMobile ? '3px 7px' : '4px 11px', borderRadius: 999,
              background: 'var(--accent)',
              border: '1px solid var(--accent)',
              color: '#000',
              fontSize: 13, fontWeight: 700,
              cursor: 'pointer', flexShrink: 0, lineHeight: 1,
            } : {
              background: 'var(--bg-card)',
              border: '1px solid var(--border)',
              cursor: 'pointer',
              color: 'var(--accent)',
              padding: isMobile ? '3px 5px' : '4px 8px', borderRadius: 999, flexShrink: 0,
              display: 'inline-flex', alignItems: 'center', gap: 4,
              opacity: 1, transition: 'background 0.15s, color 0.15s',
            }}
            onMouseEnter={e => {
              if (commentCount === 0) {
                e.currentTarget.style.background = 'var(--accent-light)'
              }
            }}
            onMouseLeave={e => {
              if (commentCount === 0) {
                e.currentTarget.style.background = 'var(--bg-card)'
              }
            }}>
            <IconComment size={isMobile ? 18 : 22} strokeWidth={1.8} />
            {commentCount > 0 && <span style={{ minWidth: 8, textAlign: 'center' }}>{commentCount}</span>}
          </button>
        </div>

        {cols.map(col => {
          const personal = isPersonalColumn(col.key)
          const shared = effectiveOwners.length > 1
          return <div key={col.key} style={{
            padding: '4px 8px',
            borderLeft: personal ? '3px double var(--border-strong)' : '1px solid var(--border-strong)',
            height: '100%', display: 'flex', alignItems: 'center', overflow: 'hidden',
            background: personal && !shared ? 'var(--bg-base)' : undefined,
            backgroundImage: personal && shared ? 'repeating-linear-gradient(135deg, transparent 0 8px, var(--overlay-faint) 8px 10px)' : undefined,
          }}>
            {col.key === 'notes' ? (
              // Notes is een vrije-tekst-veld. Inline-editable via klik op
              // de tekst; '↗' opent het detail-drawer met een groot
              // textarea + eventuele opmerkingen ernaast voor lange teksten.
              <NotesPreview value={item.notes ?? ''}
                onOpen={() => setShowDetail(true)}
                onSave={next => onUpdate({ notes: next })} />
            ) : (
              <Cell item={effectiveItem} col={col} onUpdate={onUpdate}
                statusExtra={col.key === 'status' && shared && !!profile?.memberId && effectiveOwners.includes(profile.memberId) ? <PersonalCompletionSection
                  target={personalTarget} ownerIds={effectiveOwners} status={effectiveItem.status}
                  onAllDone={() => {
                    onUpdate({ status: 'Done' })
                    notifyOwnersOfStatusChange(effectiveItem, effectiveItem.status, 'Done')
                  }}
                  renderStatus={(value, onChange, disabled) => <StatusCell value={value} onChange={onChange} disabled={disabled} ariaLabel="Jouw status" />} /> : undefined} />
            )}
          </div>
        })}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', borderLeft: '1px solid var(--border-strong)', height: '100%', gap: 2 }}>
          {reorderMode ? (
            <>
              <button onClick={onMoveUp} disabled={isFirst} title="Omhoog"
                style={{ background: isFirst ? 'transparent' : 'var(--bg-hover)', border: '1px solid var(--border-light)', borderRadius: 4, color: isFirst ? 'var(--text-muted)' : 'var(--text-primary)', cursor: isFirst ? 'not-allowed' : 'pointer', fontSize: 11, fontWeight: 700, padding: '1px 4px', opacity: isFirst ? 0.4 : 1 }}>↑</button>
              <button onClick={onMoveDown} disabled={isLast} title="Omlaag"
                style={{ background: isLast ? 'transparent' : 'var(--bg-hover)', border: '1px solid var(--border-light)', borderRadius: 4, color: isLast ? 'var(--text-muted)' : 'var(--text-primary)', cursor: isLast ? 'not-allowed' : 'pointer', fontSize: 11, fontWeight: 700, padding: '1px 4px', opacity: isLast ? 0.4 : 1 }}>↓</button>
            </>
          ) : (hover || isMobile) && item.source !== 'google' ? (
            // Op touch bestaat hover niet; zonder deze uitzondering was het
            // kruisje op telefoon en tablet nooit te zien.
            <button onClick={onDelete} title="Verwijderen" aria-label={`${item.name || 'Item'} verwijderen`}
              style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: isMobile ? 20 : 17, lineHeight: 1, padding: isMobile ? '6px 10px' : '2px 6px', borderRadius: 3 }}>×</button>
          ) : null}
        </div>
      </div>

      {expanded && (
        <SubItemsSection agendaSort={agendaSort} subitems={subitems} cols={cols} gridTemplate={subGridTemplate ?? gridTemplate}
          accentColor={accentColor}
          selectedIds={selectedIds}
          onToggleSelect={onToggleSubitem}
          parentItemId={item.id}
          parentOwnerIds={item.ownerIds}
          emptyOwnerCount={allSubitems.filter(subitem => !(subitem.ownerIds ?? []).some(ownerId => ownerId && ownerId !== 'unassigned')).length}
          onInheritParentOwners={() => onUpdate({ subitems: inheritParentOwners(allSubitems, item.ownerIds) })}
          parentStartDate={item.startDate} parentEndDate={item.endDate} parentDeadline={item.deadline} fromGroupId={groupId}
          parentExternalLink={item.externalLink ?? null}
          onOpenDetail={sub => setOpenSub(sub)}
          colWidths={subColWidths ?? colWidths} onResizeCol={onResizeSubCol ?? onResizeCol}
          dismissedInstanceIds={item.dismissedInstanceIds as string[] | undefined}
          onUpdate={(updated, patch) => {
            // Occurrences beyond the eight-week display window stay stored
            // until their owner's next Google sync prunes them. Never let an
            // edit/delete inside the visible subset accidentally erase those
            // hidden rows.
            const visibleIds = new Set(subitems.map(subitem => subitem.id))
            const hidden = allSubitems.filter(subitem => !visibleIds.has(subitem.id))
            onUpdate({ subitems: [...updated, ...hidden], ...(patch ?? {}) })
          }} />
      )}
      {showDetail && !openSub && (
        <ItemDetailDrawer item={effectiveItem} cols={cols} accentColor={item.color ?? accentColor}
          onUpdate={onUpdate} onClose={() => { setShowDetail(false); if (openRequest?.id === item.id) onCloseRequest?.() }} />
      )}
      {openSub && showParentFromSub && (
        <ItemDetailDrawer key={`parent-from-${openSub.id}`} item={effectiveItem} cols={cols} accentColor={item.color ?? accentColor}
          navigationAction={{ label: `Terug naar ${openSub.name}`, direction: 'back', onClick: () => setShowParentFromSub(false) }}
          onUpdate={onUpdate}
          onClose={() => { setOpenSub(null); setShowParentFromSub(false); if (openRequest?.id === item.id) onCloseRequest?.() }} />
      )}
      {openSub && !showParentFromSub && (
        <ItemDetailDrawer
          key={`subitem-${openSub.id}`}
          item={{ ...subitemAsItem(openSub), ownerIds: (openSub.ownerIds ?? []).some(id => id && id !== 'unassigned') ? openSub.ownerIds : item.ownerIds }}
          parentItemId={item.id}
          parentStatus={item.status}
          parentName={item.name}
          navigationAction={{ label: `Bekijk hoofditem: ${item.name}`, direction: 'up', onClick: () => setShowParentFromSub(true) }}
          cols={cols}
          accentColor={item.color ?? accentColor}
          onUpdate={u => {
            // Vertaal BoardItem-update terug naar SubItem-update; alleen
            // velden die SubItem ook kent landen in de array.
            const subFields: Partial<SubItem> = {}
            if ('name'        in u) subFields.name        = u.name as string
            if ('ownerIds'    in u) subFields.ownerIds    = u.ownerIds as string[]
            if ('status'      in u) subFields.status      = u.status as string
            if ('startDate'   in u) subFields.startDate   = u.startDate as string | null
            if ('endDate'     in u) subFields.endDate     = u.endDate as string | null
            if ('estHours'    in u) subFields.estHours    = u.estHours as number
            if ('echtGewerkt' in u) subFields.echtGewerkt = u.echtGewerkt as number | undefined
            if ('ownerHours'  in u) subFields.ownerHours  = u.ownerHours as Record<string, number> | undefined
            const nextSubs = (item.subitems ?? []).map(s => s.id === openSub.id ? { ...s, ...subFields } : s)
            onUpdate({ subitems: nextSubs })
            setOpenSub(prev => prev ? { ...prev, ...subFields } : prev)
          }}
          onClose={() => { setOpenSub(null); setShowParentFromSub(false); if (openRequest?.id === item.id) onCloseRequest?.() }} />
      )}
    </>
  )
}

// ─── Dedup modal: dubbele items opsporen + opruimen ──────────────────────────
function DedupModal({ groups, onClose, onDelete }: {
  groups: BoardGroup[]
  onClose: () => void
  onDelete: (idsToDelete: Set<string>) => void
}) {
  // Groepeer alle items op naam (case-insensitive, trimmed). Sets met
  // meer dan 1 entry = potentiële duplicaten.
  const dupGroups = useMemo(() => {
    const byName = new Map<string, BoardItem[]>()
    for (const g of groups) for (const i of g.items) {
      const key = (i.name ?? '').trim().toLowerCase()
      if (!key) continue
      if (!byName.has(key)) byName.set(key, [])
      byName.get(key)!.push(i)
    }
    return [...byName.values()].filter(arr => arr.length > 1)
  }, [groups])

  // Per duplicate-set: welk item houden we? Default = eerste (meestal de
  // oudste, of de Google-versie als er een is).
  const [keep, setKeep] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {}
    for (const arr of dupGroups) {
      // Voorkeur: Google-item houden als er één bij zit, anders het eerste
      const preferred = arr.find(i => i.source === 'google') ?? arr[0]
      out[(arr[0].name ?? '').trim().toLowerCase()] = preferred.id
    }
    return out
  })

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const toDelete = new Set<string>()
  for (const arr of dupGroups) {
    const key = (arr[0].name ?? '').trim().toLowerCase()
    const keepId = keep[key]
    for (const i of arr) if (i.id !== keepId) toDelete.add(i.id)
  }

  if (typeof document === 'undefined') return null
  return createPortal(
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 9000 }} />
      <div onClick={e => e.stopPropagation()} style={{
        position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
        width: 'min(620px, 92vw)', maxHeight: '85vh', zIndex: 9001,
        background: 'var(--bg-card)', borderRadius: 12, border: '1px solid var(--border)',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
        boxShadow: '0 20px 60px rgba(0,0,0,0.4)',
      }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>🧹 Schoonmaken</h3>
            <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-muted)' }}>
              {dupGroups.length === 0
                ? 'Geen duplicaten gevonden — alles is uniek.'
                : `${dupGroups.length} naam${dupGroups.length === 1 ? '' : 'en'} komen meerdere keren voor. Kies per groep welk item je wil houden, de rest wordt verwijderd.`}
            </p>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 18, lineHeight: 1, padding: '0 4px' }}>×</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 20px' }}>
          {dupGroups.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: '40px 0' }}>👌 Niks te doen.</p>
          ) : dupGroups.map((arr) => {
            const key = (arr[0].name ?? '').trim().toLowerCase()
            return (
              <div key={key} style={{ marginBottom: 16, border: '1px solid var(--border-light)', borderRadius: 8 }}>
                <div style={{ padding: '8px 12px', background: 'var(--overlay-faint)', borderBottom: '1px solid var(--border)', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                  &ldquo;{arr[0].name}&rdquo; <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>· {arr.length}× gevonden</span>
                </div>
                {arr.map(i => {
                  const isKept = keep[key] === i.id
                  return (
                    <label key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderTop: '1px solid var(--border-light)', cursor: 'pointer',
                      background: isKept ? 'var(--accent-light)' : 'transparent' }}>
                      <input type="radio" name={`dup-${key}`} checked={isKept}
                        onChange={() => setKeep(prev => ({ ...prev, [key]: i.id }))}
                        style={{ accentColor: 'var(--accent)' }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                          {i.source === 'google' && <span style={{ width: 14, height: 14, borderRadius: 3, background: 'var(--sup-yellow)', color: '#000', fontSize: 9, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>G</span>}
                          {i.name}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                          {i.startDate ? `${i.startDate} → ${i.endDate ?? i.startDate}` : 'geen datums'} · {i.estHours ?? 0}u
                          {i.ownerIds && i.ownerIds.length > 0 && ` · ${i.ownerIds.filter(o => o !== 'unassigned').map(o => teamData.members.find(m => m.id === o)?.name?.split(' ')[0] ?? o).join(', ')}`}
                        </div>
                      </div>
                      <span style={{ fontSize: 10.5, fontWeight: 700, color: isKept ? 'var(--accent)' : 'var(--text-muted)' }}>
                        {isKept ? 'BEHOUDEN' : 'verwijderen'}
                      </span>
                    </label>
                  )
                })}
              </div>
            )
          })}
        </div>

        {dupGroups.length > 0 && (
          <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              {toDelete.size} item{toDelete.size === 1 ? '' : 's'} worden verwijderd.
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={onClose} style={{ padding: '8px 14px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', fontSize: 12.5, cursor: 'pointer' }}>Annuleer</button>
              <button onClick={() => onDelete(toDelete)} disabled={toDelete.size === 0}
                style={{ padding: '8px 16px', borderRadius: 6, border: 'none',
                  background: toDelete.size > 0 ? '#e2445c' : 'var(--bg-hover)',
                  color: toDelete.size > 0 ? '#fff' : 'var(--text-muted)',
                  fontSize: 12.5, fontWeight: 700, cursor: toDelete.size > 0 ? 'pointer' : 'not-allowed' }}>
                Verwijder {toDelete.size}
              </button>
            </div>
          </div>
        )}
      </div>
    </>,
    document.body,
  )
}

// ─── Item-detail drawer ─ rechts-uitschuivend paneel met info + groot ──────
// commentaar-veld, zoals Monday's item-modal. Klik op item-naam = open.
// Verdeel-pie voor de detail-drawer. Toont per eigenaar 'n segment in de
// kleur van die persoon en laat je via drag de uren-verdeling tussen
// aangrenzende segmenten verschuiven. Lokale 'live'-state tijdens 't slepen,
// DB-write pas op release.
function OwnerDistributionSection({ item, owners, total, onUpdate, completionTarget, uitSubitems, nietVerdeeld = 0 }: {
  item: BoardItem; owners: string[]; total: number
  onUpdate: (u: Partial<BoardItem>) => void
  completionTarget: CompletionTarget
  /** De uren komen uit de subitems. Dan valt hier niets te verslepen:
   *  wat je hier typt wordt bij de eerstvolgende render overschreven
   *  door de optelsom van de subitems. */
  uitSubitems?: boolean
  /** Uren die bij geen enkele eigenaar horen — een subitem zonder
   *  eigenaar bijvoorbeeld. Zonder dit zou de taart minder tellen dan
   *  het uren-veld ernaast, zonder te zeggen waarom. */
  nietVerdeeld?: number
}) {
  const isMobile = useIsMobile()
  const { getPhoto } = useTeamPhotos()
  const { members: liveTeam } = useTeam()
  const completedOwners = useCompletedOwners(completionTarget, owners)
  const ownersKey  = owners.join(',')
  const valuesKey  = JSON.stringify(item.ownerHours ?? {})
  const [live, setLive] = useState<Record<string, number>>(() => {
    const next = uitSubitems ? Object.fromEntries(owners.map(id => [id, item.ownerHours?.[id] ?? 0]))
      : normalizeOwnerHours(owners, total, item.ownerHours)
    return next
  })
  const [hourDrafts, setHourDrafts] = useState<Record<string, string>>(() => ownerHoursDrafts(owners, live))
  useEffect(() => {
    const next = uitSubitems ? Object.fromEntries(owners.map(id => [id, item.ownerHours?.[id] ?? 0]))
      : normalizeOwnerHours(owners, total, item.ownerHours)
    setLive(next)
    setHourDrafts(ownerHoursDrafts(owners, next))
  }, [item.id, ownersKey, total, valuesKey, uitSubitems])

  const round1 = (n: number) => Math.round(n * 10) / 10

  const segments = owners.map(oid => {
    const m = liveTeam.find(x => x.id === oid) ?? teamData.members.find(x => x.id === oid)
    return {
      id:        oid,
      value:     live[oid] ?? 0,
      color:     m?.color ?? '#9aa3ad',
      label:     m?.name ?? oid,
      avatarUrl: m ? getPhoto(m.id) : null,
      initials:  m?.name?.slice(0, 1).toUpperCase() ?? '?',
    }
  })

  const commitOwnerHours = (next: Record<string, number>) => {
    const active = new Set(owners)
    const cleaned: Record<string, number> = {}
    for (const [oid, hrs] of Object.entries(next)) {
      if (active.has(oid)) cleaned[oid] = hrs
    }
    setLive(cleaned)
    setHourDrafts(ownerHoursDrafts(owners, cleaned))
    onUpdate({
      ownerIds: owners,
      ownerHours: Object.keys(cleaned).length > 0 ? cleaned : undefined,
      ...(item.source === 'google' ? { ownerIdsLocked: true } : {}),
    })
  }
  const previewTypedHours = (ownerId: string, raw: string) => {
    setHourDrafts(prev => ({ ...prev, [ownerId]: raw }))
    if (raw.trim() === '') return
    const parsed = Number(raw.replace(',', '.'))
    if (!Number.isFinite(parsed)) return
    const next = rebalanceOwnerHours(owners, live, total, ownerId, parsed)
    setLive(next)
    setHourDrafts({ ...ownerHoursDrafts(owners, next), [ownerId]: raw })
  }
  const commitTypedHours = (ownerId: string) => {
    const parsed = Number((hourDrafts[ownerId] ?? '').replace(',', '.'))
    if (!Number.isFinite(parsed)) {
      setHourDrafts(ownerHoursDrafts(owners, live))
      return
    }
    commitOwnerHours(rebalanceOwnerHours(owners, live, total, ownerId, parsed))
  }

  return (
    <div data-testid="compact-owner-distribution" style={{ marginTop: isMobile ? 6 : 8, paddingTop: isMobile ? 6 : 8, borderTop: '1px solid var(--border-light)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 10 }}>
        <DistributionPie
          segments={segments}
          total={total}
          size={isMobile ? 60 : 68}
          interactive={!uitSubitems}
          showAvatars
          innerLabel={`${round1(total)}u`}
          onChange={next => { setLive(next); setHourDrafts(ownerHoursDrafts(owners, next)) }}
          onCommit={commitOwnerHours}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
          {owners.map(oid => {
            const m = liveTeam.find(x => x.id === oid) ?? teamData.members.find(x => x.id === oid)
            if (!m) return null
            const val = live[oid] ?? 0
            const pct = total > 0 ? Math.round((val / total) * 100) : 0
            return (
              <div key={oid} style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: isMobile ? 23 : 26, fontSize: isMobile ? 12 : 12.5 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: m.color ?? '#9aa3ad', flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-primary)' }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</span>
                  {completedOwners.has(oid) && (
                    <span aria-label={`${m.name} is klaar`} title={`${m.name} heeft de eigen taak afgerond`}
                      style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px', borderRadius: 10,
                        background: 'rgba(0, 200, 117, 0.14)', color: 'var(--green, #00c875)', fontSize: 10, fontWeight: 700 }}>
                      ✓ Klaar
                    </span>
                  )}
                </span>
                {uitSubitems ? (
                  <span style={{ flexShrink: 0, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                    {round1(val)}u · {pct}%
                  </span>
                ) : (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  <input type="text" inputMode="decimal" aria-label={`Uren voor ${m.name}`}
                    value={hourDrafts[oid] ?? String(round1(val))}
                    onFocus={event => event.currentTarget.select()}
                    onChange={event => previewTypedHours(oid, event.target.value)}
                    onBlur={() => commitTypedHours(oid)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') {
                        setHourDrafts(ownerHoursDrafts(owners, live))
                        event.currentTarget.blur()
                      }
                    }}
                    style={{ width: 48, height: 26, boxSizing: 'border-box', padding: '2px 5px', borderRadius: 6,
                      border: '1px solid var(--border)', background: 'var(--bg-base)', color: 'var(--text-primary)',
                      font: 'inherit', fontVariantNumeric: 'tabular-nums', textAlign: 'right', outline: 'none' }} />
                  <span style={{ color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>u · {pct}%</span>
                </label>
                )}
              </div>
            )
          })}
          {nietVerdeeld > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 26, fontSize: 12.5, color: 'var(--text-muted)' }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--border-strong)', flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0 }}>Nog niemand</span>
              <span style={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                {round1(nietVerdeeld)}u · {total > 0 ? Math.round(nietVerdeeld / total * 100) : 0}%
              </span>
            </div>
          )}
        </div>
      </div>
      <div style={{ marginTop: isMobile ? 4 : 7, fontSize: 10.5, color: 'var(--text-muted)' }}>
        {uitSubitems ? 'Verdeling opgeteld uit de subitems' : 'Sleep de taart of vul uren per owner in'}
      </div>
    </div>
  )
}


/** The same editable drawer can open from Home without changing routes. */
export function LinkedItemDetailDrawer({ boardId, parentItemId, subitemId, onClose }: {
  boardId: string; parentItemId: string; subitemId?: string; onClose: () => void
}) {
  const [groups, setGroups] = useState(() => loadGroups(boardId, []))
  const [showParent, setShowParent] = useState(false)
  const { pushUndo } = useUndo()
  const { members: liveTeam } = useTeam()
  useEffect(() => setShowParent(false), [boardId, parentItemId, subitemId])
  useEffect(() => {
    const refresh = () => setGroups(loadGroups(boardId, []))
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ boardName: string }>).detail
      if (!detail || detail.boardName === boardId) refresh()
    }
    window.addEventListener('yoko-board-update', changed)
    const stop = subscribeRemoteBoard(boardId)
    void pullBoardFromRemote(boardId).then(refresh)
    return () => { window.removeEventListener('yoko-board-update', changed); stop() }
  }, [boardId])
  const config = getBoardConfig(boardId)
  const group = groups.find(group => group.items.some(item => item.id === parentItemId))
  const parent = group?.items.find(item => item.id === parentItemId)
  const sub = subitemId ? parent?.subitems?.find(sub => sub.id === subitemId) : undefined
  const shownSub = sub && !showParent ? sub : undefined
  const dates = parent ? itemDatums(parent) : null
  const activeIds = new Set(liveTeam.filter(member => !member.hidden && !member.inactive).map(member => member.id))
  const item = shownSub ? {
    ...subitemAsItem(shownSub), ...shownSub, source: shownSub.source ?? parent?.source,
    ownerIds: shownSub.ownerIds?.some(id => id && id !== 'unassigned') ? shownSub.ownerIds : parent!.ownerIds,
    externalLink: shownSub.externalLink ?? parent!.externalLink,
  } : parent ? { ...parent,
    ...(dates?.bron === 'subitems' ? { startDate: dates.startDate, endDate: dates.endDate, __datumsUitSubitems: true } : {}),
    ...(parent.subitems?.length ? { ownerIds: relevantOwnerRollup(parent, activeIds).displayOwnerIds } : {}),
  } : undefined
  const agendaHref = `/projects/${encodeURIComponent(boardId)}?focus=${encodeURIComponent(parentItemId)}`
  if (!config || !group || !item || (subitemId && !sub)) return createPortal(
    <div role="dialog" aria-label="Itemdetails" style={{ position: 'fixed', right: 0, top: 0, bottom: 0, width: 'min(480px, 96vw)', zIndex: 9001, padding: 24, background: 'var(--bg-card)', boxShadow: '-12px 0 40px rgba(0,0,0,.25)' }}>
      <button onClick={onClose}>Sluiten</button><p>Dit item is niet meer beschikbaar.</p><Link href={agendaHref}>Open agenda →</Link>
    </div>, document.body)
  function update(patch: Partial<BoardItem>) {
    // Read the latest snapshot, so updates from another open view are retained.
    const latest = loadGroups(boardId, [])
    const previous = latest.flatMap(group => group.items).find(item => item.id === parentItemId)
    if (!previous || (shownSub && !previous.subitems?.some(sub => sub.id === shownSub.id))) return
    const next = latest.map(group => ({ ...group, items: group.items.map(item => {
      if (item.id !== parentItemId) return item
      if (!shownSub) return mergeDetailPatch(item, patch)
      return { ...item, subitems: item.subitems?.map(sub => sub.id === shownSub.id
        ? { ...sub, ...mergeDetailPatch({ ...subitemAsItem(sub), ...sub, externalLink: sub.externalLink ?? undefined, source: sub.source ?? item.source }, patch) } as SubItem : sub) }
    }) }))
    saveGroups(boardId, next)
    pushUndo(boardUndo(boardId, latest), 'Item bijgewerkt')
  }
  return <GroupCtx.Provider value={{ color: group.color, boardName: config.name, groupName: group.name }}>
    <ItemDetailDrawer key={shownSub ? `subitem-${shownSub.id}` : `parent-${parentItemId}`}
      item={item} cols={config.columns.filter(col => !col.hidden)} accentColor={group.color}
      parentItemId={shownSub ? parentItemId : undefined} parentName={shownSub ? parent?.name : undefined}
      parentStatus={shownSub ? parent?.status : undefined} agendaHref={agendaHref}
      navigationAction={subitemId && sub ? (shownSub
        ? { label: `Bekijk hoofditem: ${parent?.name ?? 'Hoofditem'}`, direction: 'up', onClick: () => setShowParent(true) }
        : { label: `Terug naar ${sub.name}`, direction: 'back', onClick: () => setShowParent(false) }) : undefined}
      onUpdate={update} onClose={onClose} />
  </GroupCtx.Provider>
}

function ItemDetailDrawer({ item, cols, accentColor, onUpdate, onClose, parentItemId, parentStatus, parentName, agendaHref, navigationAction }: {
  agendaHref?: string
  item: BoardItem; cols: ColumnDef[]; accentColor?: string
  parentItemId?: string; parentStatus?: string
  /** De naam van het hoofditem, als dit venster een subitem toont. */
  parentName?: string
  navigationAction?: { label: string; direction: 'up' | 'back'; onClick: () => void }
  onUpdate: (u: Partial<BoardItem>) => void
  onClose: () => void
}) {
  const isMobile = useIsMobile()
  const itemId   = item.id
  const itemText = item.name
  const { profile } = useProfile()
  const { members: liveTeam } = useTeam()
  const [threads, setThreads] = useState<CommentThread[]>([])
  const [newReply, setNewReply] = useState('')
  const [mentionIds, setMentionIds] = useState<string[]>([])
  const [editName, setEditName] = useState(false)
  const [nameDraft, setNameDraft] = useState(item.name)
  const [descriptionDraft, setDescriptionDraft] = useState(item.notes ?? '')

  useEffect(() => {
    const refresh = () => setThreads(loadCommentsFor('board-item:' + itemId))
    refresh()
    return onCommentsUpdate(refresh)
  }, [itemId])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape' && !editName) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, editName])

  // In dit venster kijk je naar de héle klus. De rij in de lijst rolt de
  // uren op over wat er de komende vijf weken loopt — nuttig om te zien
  // wie er nú op zit, maar hier staan de ringen om de avatars naast het
  // uren-veld en de taart, en die moeten hetzelfde zeggen.
  const volledig = useMemo(() => {
    const subs = visibleRecurringSubitems(item.source, item.subitems ?? [])
    const totaal = effectiveHours(item)
    if (subs.length === 0) return { verdeling: item.ownerHours ?? {}, totaal, uitSubitems: false }
    return { verdeling: relevantOwnerHours(subs), totaal, uitSubitems: true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item])
  const vensterItem: BoardItem = volledig.uitSubitems && Object.keys(volledig.verdeling).length > 0
    // Ook hier geldt: deze uren komen uit de subitems, dus de owner-kaart
    // in dit venster laat exact dezelfde mensen zien als de verdeling en
    // laat je er niet aan sleuren. Eerder kon boven bijvoorbeeld drie
    // owners staan terwijl de taart er vijf verantwoordde.
    ? { ...item, ownerIds: Object.keys(volledig.verdeling), ownerHours: volledig.verdeling, __relevantOwnerHoursTotal: volledig.totaal, __ownerHoursUitSubitems: true }
    : item

  // De agenda is de belangrijkste herkomst. Groep en eventueel hoofditem
  // zijn de onderliggende locatie en krijgen daarom minder nadruk.
  const { boardName, groupName } = useContext(GroupCtx)
  const locatieDelen = [groupName, parentName].filter((deel): deel is string => !!deel)

  const thread = threads.find(t => !t.thread.some(r => r.personalCompletion))
  const replies = threads.flatMap(t => t.thread).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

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
        contextId: 'board-item:' + itemId,
        quote:     itemText,
        thread:    [reply],
        resolved:  false,
        createdAt: new Date().toISOString(),
      })
    }
    for (const rid of mentionIds) {
      createNotification({
        recipientId: rid,
        actorId:     profile?.memberId ?? null,
        kind:        'mention',
        contextKind: 'board_item',
        contextId:   itemId,
        href:        undefined,
        body:        body.length > 90 ? body.slice(0, 90) + '…' : body,
      }).catch(() => {})
    }
    setNewReply('')
    setMentionIds([])
  }

  function deleteReply(replyId: string) {
    const ownerThread = threads.find(t => t.thread.some(r => r.id === replyId && !r.personalCompletion))
    if (!ownerThread) return
    saveComment({ ...ownerThread, thread: ownerThread.thread.filter(r => r.id !== replyId) })
  }

  // Breedte van dit venster. Een voorkeur van de gebruiker, dus bewaard —
  // niet iets dat je bij elk item opnieuw wilt instellen.
  const [breedte, setBreedte] = useState(880)
  useEffect(() => {
    try {
      const bewaard = Number(localStorage.getItem(DETAIL_BREEDTE_KEY))
      if (Number.isFinite(bewaard) && bewaard >= 420) setBreedte(Math.min(bewaard, 1400))
    } catch {}
  }, [])
  function startBreedteSleep(event: React.PointerEvent) {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startBreedte = breedte
    let laatste = startBreedte
    const beweeg = (move: PointerEvent) => {
      // Het venster zit rechts vast, dus naar links slepen maakt breder.
      laatste = Math.max(420, Math.min(1400, startBreedte + (startX - move.clientX)))
      setBreedte(laatste)
    }
    const los = () => {
      window.removeEventListener('pointermove', beweeg)
      window.removeEventListener('pointerup', los)
      try { localStorage.setItem(DETAIL_BREEDTE_KEY, String(Math.round(laatste))) } catch {}
    }
    window.addEventListener('pointermove', beweeg)
    window.addEventListener('pointerup', los)
  }

  const accent = accentColor ?? '#579bfc'
  const isGoogle = item.source === 'google'
  const propertyCols = cols.filter(col => !isPersonalColumn(col.key) && col.key !== 'notes')
  // Planning staat bij planning; team en uren vormen samen één logisch blok.
  // Daardoor zweven Owners, Est time en Verdeling niet meer als drie losse
  // kaarten door het venster.
  const planningPropertyKeys = new Set(['status', 'timeline', 'deadline'])
  const primaryPropertyKeys = new Set(['ownerIds', 'status', 'timeline', 'deadline', 'estHours'])
  const planningPropertyCols = propertyCols.filter(col => planningPropertyKeys.has(col.key))
  const secondaryPropertyCols = propertyCols.filter(col => !primaryPropertyKeys.has(col.key))
  const ownerColumn = propertyCols.find(col => col.key === 'ownerIds')
  const estHoursColumn = propertyCols.find(col => col.key === 'estHours')
  const detailSubitems = parentItemId ? [] : visibleRecurringSubitems(item.source, item.subitems ?? [])
  const detailSubitemHours = Math.round(detailSubitems.reduce((sum, sub) => sum + (Number(sub.estHours) || 0), 0) * 10) / 10

  const activeOwnerIds = new Set(liveTeam.filter(member => !member.hidden).map(member => member.id))
  const distributionOwners = (volledig.uitSubitems && Object.keys(volledig.verdeling).length > 0
    ? Object.keys(volledig.verdeling)
    : item.ownerIds ?? []
  ).filter(id => id && id !== 'unassigned' && activeOwnerIds.has(id))
  const distributedHours = distributionOwners.reduce((sum, id) => sum + (Number(volledig.verdeling[id]) || 0), 0)
  const showDistribution = distributionOwners.length >= 2 && volledig.totaal > 0

  function updateDetailSubitem(subitemId: string, patch: Partial<BoardItem>) {
    const next = (item.subitems ?? []).map(sub => sub.id === subitemId
      ? { ...sub, ...patch, id: sub.id } as SubItem
      : sub)
    onUpdate({ subitems: next })
  }

  const propertyCard = (col: ColumnDef) => (
    <div key={col.key} style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 3 : 5,
      minWidth: 0, padding: isMobile ? '7px 8px' : '8px 10px', borderRadius: 8, background: 'var(--bg-card)',
      border: '1px solid var(--border-light)' }}>
      <span style={{ fontSize: isMobile ? 10 : 11, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
        {col.key === 'status' ? 'Status' : col.key === 'timeline' ? 'Timeline' : col.label}
      </span>
      <div style={{ minHeight: isMobile ? 27 : 30, display: 'flex', alignItems: 'center', fontSize: isMobile ? 13.5 : 14.5 }}>
        <Cell item={vensterItem} col={col} onUpdate={onUpdate} avatarSize={32} />
      </div>
      {col.key === 'status' && <PersonalCompletionSection
        key={item.id}
        target={{ parentItemId: parentItemId ?? item.id, ...(parentItemId ? { subitemId: item.id } : {}) }}
        ownerIds={item.ownerIds} status={parentStatus === 'Done' ? 'Done' : item.status}
        onAllDone={() => {
          onUpdate({ status: 'Done' })
          notifyOwnersOfStatusChange(item, item.status, 'Done')
        }}
        renderStatus={(value, onChange, disabled) => <StatusCell value={value} onChange={onChange} disabled={disabled} ariaLabel="Jouw status" />} />}
    </div>
  )

  if (typeof document === 'undefined') return null
  return createPortal(
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 9000 }} />
      {/* Compacte velden met dezelfde schaal in het hele detailvenster. */}
      <CelSchaalCtx.Provider value={isMobile ? 0.9 : 1}>
      <div role="dialog" aria-label="Itemdetails" aria-modal="true" onClick={e => e.stopPropagation()} style={{
        position: 'fixed', top: 0, right: 0, bottom: 0,
        width: isMobile ? '100vw' : `min(${breedte}px, 96vw)`, zIndex: 9001,
        background: 'var(--bg-base)', borderLeft: '1px solid var(--border)',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
        boxShadow: '-12px 0 40px rgba(0,0,0,0.35)',
      }}>
        {/* Sleepgreep op de linkerrand: trek het venster breder of smaller.
            De keuze blijft bewaard, want het is een voorkeur en geen
            instelling die je per item opnieuw wilt maken. */}
        <div onPointerDown={startBreedteSleep}
          title="Sleep om het venster breder of smaller te maken"
          style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 6,
            cursor: 'ew-resize', zIndex: 2 }} />
        {/* Header */}
        <div style={{
          padding: isMobile ? '11px 12px 9px' : '15px 18px 12px', borderBottom: '1px solid var(--border)',
          display: 'flex', alignItems: 'flex-start', gap: isMobile ? 8 : 11,
          background: 'var(--bg-card)',
        }}>
          <div style={{ width: 5, alignSelf: 'stretch', borderRadius: 3, background: accent, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ marginBottom: isMobile ? 5 : 8, display: 'flex', alignItems: 'center', gap: isMobile ? 6 : 8, minWidth: 0, flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--text-muted)', fontSize: 10, fontWeight: 850, textTransform: 'uppercase', letterSpacing: '0.1em', flexShrink: 0 }}>Agenda</span>
              {agendaHref ? (
                <Link href={agendaHref} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 8px', borderRadius: 6,
                  background: `color-mix(in srgb, ${accent} 18%, var(--bg-hover))`, color: 'var(--text-primary)',
                  fontSize: isMobile ? 13.5 : 14.5, lineHeight: 1.2, fontWeight: 800, textDecoration: 'none' }}>
                  {boardName}<span aria-hidden style={{ fontSize: 12 }}>↗</span>
                </Link>
              ) : <strong style={{ color: 'var(--text-primary)', fontSize: 15 }}>{boardName}</strong>}
              {isGoogle && <span style={{ background: 'var(--sup-yellow)', color: '#000', fontSize: 9, fontWeight: 800, padding: '1px 5px', borderRadius: 3, flexShrink: 0 }}>GOOGLE</span>}
              {locatieDelen.length > 0 && (
                <span title={locatieDelen.join('  ›  ')}
                  style={{ color: 'var(--text-secondary)', fontSize: 12.5, fontWeight: 600,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                  {locatieDelen.join('  ›  ')}
                </span>
              )}
            </div>
            {navigationAction && (
              <button type="button" data-testid="detail-parent-navigation" onClick={navigationAction.onClick}
                aria-label={navigationAction.label}
                style={{
                  width: '100%', minHeight: isMobile ? 40 : 42, margin: `0 0 ${isMobile ? 6 : 8}px`, padding: isMobile ? '6px 9px' : '7px 10px',
                  display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left',
                  border: `1px solid color-mix(in srgb, ${accent} 40%, var(--border-light))`, borderRadius: 8,
                  background: `color-mix(in srgb, ${accent} 10%, var(--bg-card))`, color: 'var(--text-primary)',
                  cursor: 'pointer', font: 'inherit', fontSize: isMobile ? 12.5 : 13.5, fontWeight: 750, lineHeight: 1.2,
                }}>
                <span aria-hidden style={{ color: accent, fontSize: 17, lineHeight: 1, flexShrink: 0 }}>
                  {navigationAction.direction === 'back' ? '←' : '↑'}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {navigationAction.label}
                </span>
              </button>
            )}
            {editName && !isGoogle ? (
              <input autoFocus value={nameDraft}
                onChange={e => setNameDraft(e.target.value)}
                onBlur={() => { onUpdate({ name: nameDraft }); setEditName(false) }}
                onKeyDown={e => {
                  if (e.key === 'Enter') { onUpdate({ name: nameDraft }); setEditName(false) }
                  if (e.key === 'Escape') { setNameDraft(item.name); setEditName(false) }
                }}
                style={{ ...editInput, fontSize: isMobile ? 19 : 21, fontWeight: 700, width: '100%' }} />
            ) : (
              <h2 onClick={() => { if (!isGoogle) { setNameDraft(item.name); setEditName(true) } }}
                title={isGoogle ? 'Bewerk in Google Calendar' : 'Klik om te bewerken'}
                style={{ margin: 0, fontSize: isMobile ? 19 : 21, fontWeight: 700, color: 'var(--text-primary)',
                  cursor: isGoogle ? 'default' : 'text', lineHeight: 1.22, letterSpacing: '-0.01em' }}>
                {item.name}
              </h2>
            )}
          </div>
          <button onClick={onClose} title="Sluiten (Esc)"
            style={{ background: 'var(--bg-hover)', border: '1px solid var(--border-light)', borderRadius: 8,
              cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 20, lineHeight: 1,
              width: 32, height: 32, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
        </div>

        {/* Body: properties + comments */}
        <div style={{ flex: 1, overflowY: 'auto', padding: isMobile ? '9px 10px 14px' : '14px 18px 18px' }}>
          {/* Eén compacte samenvatting. Links staat wanneer/waar de klus
              zit; rechts staan owners, totaaluren en hun verdeling bij
              elkaar. Op een smaller venster vallen de blokken vanzelf
              onder elkaar. */}
          <div data-testid="item-detail-summary" style={{
            display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 330px), 1fr))',
            gap: isMobile ? 6 : 8, alignItems: 'start', marginBottom: isMobile ? 9 : 12,
          }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: isMobile ? 5 : 7, alignItems: 'start' }}>
              {planningPropertyCols.map(propertyCard)}
            </div>

            {(ownerColumn || estHoursColumn) && (
              <section data-testid="item-team-hours" style={{
                minWidth: 0, padding: isMobile ? '7px 8px' : '9px 11px', borderRadius: 9,
                background: 'var(--bg-card)', border: '1px solid var(--border-light)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: isMobile ? 4 : 7 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                    Team &amp; uren
                  </span>
                  <strong style={{ color: 'var(--text-primary)', fontSize: 15, fontVariantNumeric: 'tabular-nums' }}>
                    {Math.round(volledig.totaal * 10) / 10}u
                  </strong>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, 1fr) minmax(72px, auto)', gap: isMobile ? 6 : 9, alignItems: 'start' }}>
                  {ownerColumn && (
                    <div style={{ minWidth: 0 }}>
                      <div style={{ marginBottom: 4, fontSize: 10.5, fontWeight: 750, color: 'var(--text-muted)' }}>Owners</div>
                      <div style={{ minHeight: isMobile ? 29 : 32, display: 'flex', alignItems: 'center' }}>
                        <Cell item={vensterItem} col={ownerColumn} onUpdate={onUpdate} avatarSize={isMobile ? 27 : 30} />
                      </div>
                    </div>
                  )}
                  {estHoursColumn && (
                    <div style={{ minWidth: 88 }}>
                      <div style={{ marginBottom: 4, fontSize: 10.5, fontWeight: 750, color: 'var(--text-muted)' }}>Est time</div>
                      <div style={{ minHeight: isMobile ? 29 : 32, display: 'flex', alignItems: 'center', fontSize: isMobile ? 13 : 14 }}>
                        <Cell item={vensterItem} col={estHoursColumn} onUpdate={onUpdate} />
                      </div>
                    </div>
                  )}
                </div>
                {showDistribution && (
                  <OwnerDistributionSection
                    item={volledig.uitSubitems ? { ...item, ownerHours: volledig.verdeling } : item}
                    owners={distributionOwners}
                    total={volledig.totaal}
                    uitSubitems={volledig.uitSubitems}
                    nietVerdeeld={Math.max(0, Math.round((volledig.totaal - distributedHours) * 10) / 10)}
                    onUpdate={onUpdate}
                    completionTarget={{ parentItemId: parentItemId ?? item.id, ...(parentItemId ? { subitemId: item.id } : {}) }}
                  />
                )}
              </section>
            )}
          </div>

          {detailSubitems.length > 0 && (
            <section data-testid="item-detail-subitems" style={{
              marginBottom: 16, borderRadius: 10, overflow: 'hidden',
              background: 'var(--bg-card)', border: '1px solid var(--border-light)',
            }}>
              <div style={{ padding: '9px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderBottom: '1px solid var(--border-light)' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 7 }}>
                  <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>Subitems</strong>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{detailSubitems.length}</span>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                  {detailSubitemHours}u totaal
                </span>
              </div>
              <div>
                {detailSubitems.map((sub, index) => {
                  const ownerIds = (sub.ownerIds ?? []).filter(id => id && id !== 'unassigned')
                  const statusOption = STATUS_OPTIONS.find(option => option.label === sub.status) ?? STATUS_OPTIONS[0]
                  return (
                    <div key={sub.id} data-subitem-id={sub.id} style={{
                      display: 'flex', flexWrap: 'wrap', gap: '6px 12px', alignItems: 'center', minHeight: 48, padding: '6px 12px',
                      borderTop: index === 0 ? 'none' : '1px solid var(--border-light)',
                      opacity: sub.status === 'Done' ? 0.72 : 1,
                    }}>
                      <div style={{ minWidth: 170, flex: '1 1 220px', display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ width: 3, height: 28, borderRadius: 2, background: statusOption.color || accent, flexShrink: 0 }} />
                        <span title={sub.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13.5, fontWeight: 650, color: 'var(--text-primary)' }}>
                          {sub.name}
                        </span>
                      </div>
                      <div title={ownerIds.map(id => liveTeam.find(member => member.id === id)?.name ?? teamData.members.find(member => member.id === id)?.name ?? id).join(', ')}
                        style={{ display: 'flex', alignItems: 'center', minWidth: 86, flex: '0 1 112px' }}>
                        {ownerIds.length === 0 ? (
                          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Geen owner</span>
                        ) : ownerIds.slice(0, 4).map((ownerId, ownerIndex) => (
                          <span key={ownerId} style={{ marginLeft: ownerIndex === 0 ? 0 : -7, display: 'inline-flex', borderRadius: '50%', border: '2px solid var(--bg-card)' }}>
                            <UserAvatar memberId={ownerId} size={27} />
                          </span>
                        ))}
                        {ownerIds.length > 4 && <span style={{ marginLeft: 5, fontSize: 10.5, color: 'var(--text-muted)' }}>+{ownerIds.length - 4}</span>}
                      </div>
                      <span title={fmtRange(sub.startDate, sub.endDate)} style={{ minWidth: 105, flex: '0 1 135px', fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {sub.startDate ? fmtRange(sub.startDate, sub.endDate) : 'Geen timeline'}
                      </span>
                      <div style={{ height: 30, width: 104, flexShrink: 0 }}>
                        <StatusCell value={sub.status ?? ''} onChange={status => updateDetailSubitem(sub.id, { status })} ariaLabel={`Status van ${sub.name}`} />
                      </div>
                      <strong style={{ width: 48, flexShrink: 0, textAlign: 'right', fontSize: 12.5, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                        {Math.round((Number(sub.estHours) || 0) * 10) / 10}u
                      </strong>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {secondaryPropertyCols.length > 0 && (
            <details style={{ margin: '-8px 0 18px' }}>
              <summary style={{ width: 'fit-content', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 12.5, fontWeight: 700 }}>
                Meer gegevens ({secondaryPropertyCols.length})
              </summary>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 10, marginTop: 10 }}>
                {secondaryPropertyCols.map(propertyCard)}
              </div>
            </details>
          )}

          <div style={{ marginBottom: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                Bestanden
              </div>
              <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
            </div>
            <LinksRow links={item.links} onChange={links => onUpdate({ links })} readonly={isGoogle} />
          </div>

          <div style={{ marginBottom: 24 }}>
            <label htmlFor={`item-description-${item.id}`} style={{ display: 'block', marginBottom: 8, fontSize: 12.5, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
              Beschrijving
            </label>
            <textarea
              id={`item-description-${item.id}`}
              value={descriptionDraft}
              onChange={event => setDescriptionDraft(event.target.value)}
              onBlur={() => {
                if (descriptionDraft !== (item.notes ?? '')) onUpdate({ notes: descriptionDraft })
              }}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  event.currentTarget.blur()
                }
              }}
              placeholder="Voeg een korte briefing of omschrijving toe…"
              rows={3}
              style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: 78, padding: '11px 12px', borderRadius: 8, border: '1px solid var(--border-light)', background: 'var(--bg-card)', color: 'var(--text-primary)', font: 'inherit', fontSize: 15, lineHeight: 1.5, outline: 'none' }}
            />
          </div>

          {/* Chronologische opmerkingen bij het item. */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                Opmerkingen
              </div>
              <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                {replies.length} {replies.length === 1 ? 'opmerking' : 'opmerkingen'}
              </span>
            </div>

            {replies.length === 0 ? (
              <p style={{ fontSize: 14.5, color: 'var(--text-muted)', fontStyle: 'italic', margin: '10px 0 16px' }}>Nog geen opmerkingen. Wees de eerste!</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 14 }}>
                {replies.map(r => {
                  const mine = !!profile?.memberId && r.authorId === profile.memberId
                  return (
                    <div key={r.id} style={{
                      position: 'relative',
                      background: 'var(--bg-card)', border: '1px solid var(--border-light)',
                      borderRadius: 10, padding: '12px 14px',
                    }}
                      onMouseEnter={e => { const btn = e.currentTarget.querySelector<HTMLElement>('.cmt-del'); if (btn) btn.style.opacity = '1' }}
                      onMouseLeave={e => { const btn = e.currentTarget.querySelector<HTMLElement>('.cmt-del'); if (btn) btn.style.opacity = '0' }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                        <strong style={{ fontSize: 14.5, color: 'var(--text-primary)' }}>{r.author}</strong>
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {new Date(r.createdAt).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      <div style={{ fontSize: 15, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.55 }}>
                        {r.body}
                      </div>
                      {profile?.memberId && (
                        <ReactionRow
                          reactions={r.reactions}
                          currentMemberId={profile.memberId}
                          onToggle={emoji => {
                            const updatedReply = toggleReaction(r, emoji, profile.memberId!)
                            const ownerThread = threads.find(t => t.thread.some(x => x.id === r.id))
                            if (!ownerThread) return
                            saveComment({
                              ...ownerThread,
                              thread: ownerThread.thread.map(x => x.id === r.id ? updatedReply : x),
                            })
                          }}
                        />
                      )}
                      {mine && !r.personalCompletion && (
                        <button className="cmt-del" onClick={() => deleteReply(r.id)}
                          title="Verwijder opmerking"
                          style={{ position: 'absolute', top: 8, right: 8, background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 15, padding: '2px 6px', borderRadius: 4, opacity: 0, transition: 'opacity 0.15s' }}
                          onMouseEnter={e => (e.currentTarget.style.color = 'var(--red, #e2445c)')}
                          onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>
                          ×
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            <div>
              <MentionTextarea
                value={newReply}
                onChange={setNewReply}
                onMentionsChange={setMentionIds}
                onSubmit={addReply}
                placeholder="Schrijf een opmerking… (typ @ om iemand te taggen, ⌘+Enter om te plaatsen)"
                rows={2}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                <button onClick={addReply} disabled={!newReply.trim()}
                  style={{ padding: '8px 16px', borderRadius: 6, border: 'none',
                    background: newReply.trim() ? 'var(--accent)' : 'var(--bg-hover)',
                    color: newReply.trim() ? '#000' : 'var(--text-muted)',
                    fontSize: 14, fontWeight: 700, cursor: newReply.trim() ? 'pointer' : 'not-allowed' }}>
                  Plaats opmerking
                </button>
              </div>
            </div>
          </div>

          {/* Geschiedenis onderaan: wie het aanmaakte en wat er sindsdien
              is veranderd. Het venster op /planning liet dit al zien; hier
              stond je met een item dat je niet herkent zonder enig spoor. */}
          <div style={{ marginTop: 22 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                Geschiedenis
              </div>
              <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
            </div>
            {/* Wijzigingen aan een subitem worden op het hoofditem
                bijgehouden, dus daar kijken we — en we zeggen het erbij,
                anders lijkt het alsof er dingen bij staan die niet over
                dit subitem gaan. */}
            {parentItemId && (
              <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--text-muted)' }}>
                Van het hele item{parentName ? ` '${parentName}'` : ''} — wijzigingen aan subitems worden daar bijgehouden.
              </p>
            )}
            <ItemHistory itemId={parentItemId ?? item.id}
              createdAt={typeof item.createdAt === 'string' ? item.createdAt : undefined} />
          </div>
        </div>
      </div>
      </CelSchaalCtx.Provider>
    </>,
    document.body,
  )
}

// ─── Groep ────────────────────────────────────────────────────────────────────
function BoardGroupSection({ boardId, group, cols, allColumns, accentColor, colWidths, gridTemplate, subGridTemplate, subColWidths, onResizeSubCol, selectedIds, onToggleSelect, sortBy, onToggleSort, reorderMode, onMoveColumn, onUpdateGroup, onMoveItemHere, onMoveItemsHere, onMoveItemToGroup, onNestItem, onReparentSubitem, onUnnestSubitemHere, onDeleteGroup, onResizeCol, openRequest, onCloseRequest, onPlanItem }: {
  boardId: string
  openRequest?: OpenItemRequest | null; onCloseRequest?: () => void
  group: BoardGroup; cols: ColumnDef[]; colWidths: Record<string, number>; gridTemplate: string
  subGridTemplate?: string
  subColWidths?:    Record<string, number>
  onResizeSubCol?:  (key: string, width: number) => void
  selectedIds: Set<string>
  onToggleSelect: (id: string) => void
  /** Alle kolommen van dit bord (ook verborgen) — voor het plusje dat
   *  de kolommenlijst opent. */
  allColumns: ColumnDef[]
  accentColor: string
  sortBy: { key: string; dir: 'asc' | 'desc' } | null
  onToggleSort: (key: string) => void
  reorderMode: boolean
  onMoveColumn: (sourceKey: string, targetKey: string, side: 'before' | 'after') => void
  onUpdateGroup: (g: BoardGroup) => void
  onMoveItemHere: (itemId: string, fromGroupId: string) => void
  onMoveItemToGroup: (itemId: string, fromGroupId: string, toGroupId: string) => void
  onMoveItemsHere: (itemIds: string[]) => void
  onNestItem:     (sourceId: string, fromGroupId: string, targetId: string) => void
  onReparentSubitem: (subitemId: string, fromParentId: string, fromGroupId: string, toParentId: string) => void
  onUnnestSubitemHere: (subitemId: string, parentItemId: string, fromGroupId: string, toGroupId: string) => void
  onDeleteGroup: () => void
  onResizeCol: (key: string, width: number) => void
  /** Opent het venster dat een item met subitems uitschrijft, met deze
   *  groep al gekozen. */
  onPlanItem?: () => void
}) {
  const isMobile = useIsMobile()
  const [toonPlanKnop, setToonPlanKnop] = useState(false)
  // Vasthouden-om-te-slepen op touch; zie lib/touchItemDrag.
  const longPressTimer = useRef<number | undefined>(undefined)
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false)
  const [dropHover, setDropHover] = useState(false)
  const [columnDrop, setColumnDrop] = useState<{ key: string; side: 'before' | 'after' } | null>(null)
  const [pressedColumnKey, setPressedColumnKey] = useState<string | null>(null)
  const [editingColumnKey, setEditingColumnKey] = useState<string | null>(null)
  const [columnLabelDraft, setColumnLabelDraft] = useState('')
  useEffect(() => {
    const releaseColumn = () => setPressedColumnKey(null)
    window.addEventListener('mouseup', releaseColumn)
    window.addEventListener('blur', releaseColumn)
    return () => {
      window.removeEventListener('mouseup', releaseColumn)
      window.removeEventListener('blur', releaseColumn)
    }
  }, [])
  // 'Ghost mode': zodra ergens op het bord een subitem versleept wordt,
  // krijgt elke groep een opvallende drop-zone-stijl zodat de gebruiker
  // direct ziet WAAR 'ie kan loslaten. Reset bij dragend.
  const [subDragName, setSubDragName] = useState<string | null>(null)
  useEffect(() => {
    function onStart(e: Event) {
      const ce = e as CustomEvent<{ name?: string }>
      setSubDragName(ce.detail?.name ?? 'Subitem')
    }
    function onEnd() { setSubDragName(null); setDropHover(false) }
    window.addEventListener('yoko-subitem-drag-start', onStart)
    window.addEventListener('yoko-subitem-drag-end',   onEnd)
    return () => {
      window.removeEventListener('yoko-subitem-drag-start', onStart)
      window.removeEventListener('yoko-subitem-drag-end',   onEnd)
    }
  }, [])
  const { pushUndo, showToast } = useUndo()
  // Collapsed-state komt rechtstreeks uit de group-data (gestored in
  // localStorage + Supabase via boardStore). Toggle persisteert via
  // onUpdateGroup, dus refresh onthoudt je keuze.
  const collapsed = (group.collapsed ?? false) && !group.items.some(i => i.id === openRequest?.id)
  const toggleCollapsed = () => onUpdateGroup({ ...group, collapsed: !collapsed })
  const [headerHover,  setHeaderHover]  = useState(false)
  const [editName,     setEditName]     = useState(false)
  const [nameDraft,    setNameDraft]    = useState(group.name)
  const [colorPicker,  setColorPicker]  = useState(false)
  const colorBtnRef  = useRef<HTMLButtonElement>(null)
  const dragRowRef   = useRef<number | null>(null)

  function saveName() {
    onUpdateGroup({ ...group, name: nameDraft })
    setEditName(false)
  }

  function startColumnRename(column: ColumnDef) {
    setEditingColumnKey(column.key)
    setColumnLabelDraft(column.label)
  }

  function finishColumnRename(column: ColumnDef, save: boolean) {
    const nextLabel = columnLabelDraft.trim()
    if (save && nextLabel && nextLabel !== column.label) {
      setBoardColumns(boardId, allColumns.map(current =>
        current.key === column.key ? { ...current, label: nextLabel } : current,
      ))
    }
    setEditingColumnKey(null)
    setColumnLabelDraft('')
  }

  function updateItem(itemId: string, updates: Partial<BoardItem>) {
    // Multi-select: als het item in een groter selectie zit, pas de
    // wijziging op alle geselecteerde items binnen deze groep toe. Cross-
    // group bulk (zelden gebruikt) blijft per-groep.
    const bulk = selectedIds.size > 1 && selectedIds.has(itemId)
    const updatesForItem = (current: BoardItem): Partial<BoardItem> => {
      if (!('ownerIds' in updates) || !current.subitems?.length) return updates
      const inherited = inheritParentOwners(current.subitems, updates.ownerIds ?? [])
      return inherited.some((subitem, index) => subitem !== current.subitems![index])
        ? { ...updates, subitems: inherited }
        : updates
    }
    // Snapshot voor undo — alleen bij geen-bulk en als er daadwerkelijk
    // iets verandert. Subitem-edits (onUpdate met subitems-array) doen we
    // ook mee, anders is een uren-correctie niet terug te draaien.
    // De hele, ongefilterde agenda van vlak vóór deze wijziging: basis voor
    // een 'ongedaan maken' dat alleen deze ene wijziging terugdraait.
    const boardBefore = loadGroups(boardId, [])
    onUpdateGroup({
      ...group,
      items: group.items.map(i => {
        if (!(bulk ? selectedIds.has(i.id) : i.id === itemId)) return i
        return mergeDetailPatch(i, updatesForItem(i))
      }),
    })
    const affectedItems = group.items.filter(i => bulk ? selectedIds.has(i.id) : i.id === itemId)
    if ('startDate' in updates || 'endDate' in updates) {
      for (const before of affectedItems) {
        const after = mergeDetailPatch(before, updatesForItem(before))
        if (before.startDate === after.startDate && before.endDate === after.endDate) continue
        void logItemActivity(before.id, 'wijzigde de timeline',
          `${before.startDate ?? '—'} – ${before.endDate ?? '—'} → ${after.startDate ?? '—'} – ${after.endDate ?? '—'}`,
          {
            field: 'startDate', boardId, itemName: before.name,
            before: { startDate: before.startDate, endDate: before.endDate },
            after: { startDate: after.startDate, endDate: after.endDate },
          })
      }
    }
    if ('subitems' in updates && Array.isArray(updates.subitems)) {
      for (const parent of affectedItems) {
        const nextById = new Map(updates.subitems.map(sub => [sub.id, sub]))
        for (const before of parent.subitems ?? []) {
          const after = nextById.get(before.id)
          if (!after) continue
          if (before.startDate !== after.startDate || before.endDate !== after.endDate) {
            void logItemActivity(parent.id, 'wijzigde de timeline',
              `${before.name}: ${before.startDate ?? '—'} – ${before.endDate ?? '—'} → ${after.startDate ?? '—'} – ${after.endDate ?? '—'}`,
              {
                field: 'startDate', boardId, itemName: `${parent.name} › ${before.name}`,
                before: { startDate: before.startDate, endDate: before.endDate },
                after: { startDate: after.startDate, endDate: after.endDate },
              })
          }
          if (before.status !== after.status) {
            void logItemActivity(parent.id, 'zette status',
              `${before.name}: ${before.status || '—'} → ${after.status || '—'}`,
              {
                field: 'status', boardId, itemName: `${parent.name} › ${before.name}`,
                before: before.status, after: after.status,
              })
          }
        }
      }
    }
    // Toast + undo. Cell-handlers zelf zijn silent, dus we maken hier per
    // type een leesbare regel.
    const item = group.items.find(i => i.id === itemId)
    const target = bulk
      ? `${group.items.filter(g => selectedIds.has(g.id)).length} items`
      : (item ? `'${item.name}'` : 'Item')
    let label = ''
    if ('status' in updates) {
      label = `${target} → ${updates.status || '(geen status)'}`
      showToast(label)
    } else if ('ownerIds' in updates) {
      const next = (updates.ownerIds ?? []).filter(id => id !== 'unassigned')
      const names = next.map(id => teamData.members.find(m => m.id === id)?.name?.split(' ')[0] ?? id)
      label = names.length === 0 ? `${target} niet meer toegewezen` : `${target} → ${names.join(', ')}`
      showToast(label)
    } else if ('startDate' in updates || 'endDate' in updates) {
      label = `Datums bijgewerkt op ${target}`
      showToast(label)
    } else if ('estHours' in updates) {
      label = `${target} → ${Number(updates.estHours) || 0}u`
    } else if ('dagen' in updates) {
      label = `${target} → ${Number(updates.dagen) || 0} dagen`
    } else if ('name' in updates) {
      label = `${target} hernoemd`
    } else if ('subitems' in updates) {
      label = `Subitem bijgewerkt`
    } else {
      label = `${target} bijgewerkt`
    }
    // Niet bij bulk — daar is undo via BulkActionBar al iets aparts.
    if (!bulk) pushUndo(boardUndo(boardId, boardBefore), label)
  }
  function deleteItem(itemId: string) {
    const removed = group.items.find(i => i.id === itemId)
    const idx = group.items.findIndex(i => i.id === itemId)
    // Even bevestigen. Het kruisje zit vlak naast de rij-inhoud en een
    // misklik kostte eerder meteen een item (terug te halen uit de
    // papierbak, maar dat moet je dan wel weten). Lege 'Nieuw item'-
    // placeholders slaan we over: daar valt niets aan kwijt te raken.
    if (removed && !isEmptyPlaceholder(removed)) {
      const subs = removed.subitems?.length ?? 0
      const extra = subs > 0 ? ` Inclusief ${subs} subitem${subs === 1 ? '' : 's'}.` : ''
      const confirmed = window.confirm(
        `'${removed.name || 'Naamloos item'}' verwijderen?${extra}\n\nJe kunt 'm terughalen uit de papierbak.`,
      )
      if (!confirmed) return
    }
    const snapshot = { ...group, items: [...group.items] }
    const boardBefore = loadGroups(boardId, [])
    onUpdateGroup({ ...group, items: group.items.filter(i => i.id !== itemId) })
    // Lege 'Nieuw item' placeholders: hard-delete (atomair, geen prullenbak —
    // er staat niks in om te herstellen). Echte items: soft-delete via de
    // prullenbak zodat herstel mogelijk blijft. Het verschil is essentieel:
    // soft-delete heeft een korte async-window waarin een realtime-pull de
    // rij kan terughalen voor deleted_at gezet is; voor 'Nieuw item'-rijen
    // was dat de oorzaak van 'blijft terugkomen'.
    // Mislukt de opslag, dan zetten we de rij meteen terug. Eerder bleef
    // 'ie uit beeld tot de volgende refresh 'm alsnog terughaalde — dan
    // lijkt verwijderen te werken terwijl er niets is opgeslagen.
    const restoreOnFailure = (ok: boolean) => {
      if (ok) return
      onUpdateGroup(snapshot)
    }
    if (removed && isEmptyPlaceholder(removed)) {
      hardDeleteItems([itemId]).then(restoreOnFailure).catch(() => restoreOnFailure(false))
    } else {
      softDeleteItem(itemId, boardId).then(restoreOnFailure).catch(() => restoreOnFailure(false))
    }
    const undoDelete = boardUndo(boardId, boardBefore)
    pushUndo(() => {
      undoDelete()
      // Online staat de rij in de papierbak; daar moet 'ie ook weer uit.
      restoreTrashItem(itemId).then(() => pullBoardFromRemote(boardId)).catch(() => {})
    }, removed ? `'${removed.name}' verwijderd` : 'Item verwijderd')
    void idx
  }
  function moveItem(itemId: string, dir: -1 | 1) {
    const idx = group.items.findIndex(i => i.id === itemId)
    const next = idx + dir
    if (idx < 0 || next < 0 || next >= group.items.length) return
    const items = [...group.items]
    items[idx] = items[next]; items[next] = group.items[idx]
    onUpdateGroup({ ...group, items })
  }

  // Sorted view of items — does not mutate saved order
  function sortValue(item: BoardItem, key: string): string | number | null {
    if (key === 'name')      return item.name?.toLowerCase() ?? ''
    if (key === 'ownerIds') {
      const id = item.ownerIds?.[0]
      const m  = id ? teamData.members.find(t => t.id === id) : null
      return (m?.name ?? '~').toLowerCase()
    }
    if (key === 'status')    return STATUS_OPTIONS.findIndex(o => o.label === item.status)
    if (key === 'estHours' || key === 'dagen' || key === 'nummers') return Number(item[key] ?? 0)
    if (key === 'startDate' || key === 'endDate' || key === 'deadline' || key === 'uitzenddag' || key === 'timeline') {
      const dKey = key === 'timeline' ? 'startDate' : key
      let v = item[dKey] as string | null
      // Sorteren op exact de datum die in de Timeline-kolom staat — en die
      // kolom gebruikt itemDatums. Deden we dat hier niet, dan stond een
      // rij op een onnavolgbare plek: je zag 21 okt staan terwijl er op
      // een heel andere datum gesorteerd werd.
      if (dKey === 'startDate' || dKey === 'endDate') {
        const datums = itemDatums(item)
        v = dKey === 'startDate' ? datums.startDate : datums.endDate
      }
      // null laten doorvallen — de outer sort gooit null altijd onderaan,
      // ongeacht asc/desc. (MAX_SAFE_INTEGER zou items zonder datum in DESC
      // bovenaan zetten, wat raar oogt.)
      return v ? new Date(v).getTime() : null
    }
    const v = item[key]
    if (v == null) return ''
    return typeof v === 'number' ? v : String(v).toLowerCase()
  }
  const renderItems = sortBy
    ? [...group.items].sort((a, b) => {
        const av = sortValue(a, sortBy.key)
        const bv = sortValue(b, sortBy.key)
        if (av === null && bv === null) return 0
        if (av === null) return 1
        if (bv === null) return -1
        if (av < bv) return sortBy.dir === 'asc' ? -1 : 1
        if (av > bv) return sortBy.dir === 'asc' ? 1 : -1
        return 0
      })
    : group.items
  // Opkomend-subsectie: items met startDate > vandaag + 4 weken bundelen
  // we in een client-side inklapbaar 'Opkomend (N)'-blok binnen dezelfde
  // groep, zodat de hoofd-lijst zich richt op wat op korte termijn speelt
  // maar verre-toekomst-events niet verdwenen zijn.
  //
  // BELANGRIJK: dezelfde subitem-rollup als BoardRow's effectiveItem
  // (verderop) — anders blijft een item met subitems in Opkomend hangen
  // omdat we naar de STALE parent.startDate keken i.p.v. de vroegste
  // actieve subitem-datum die ook in de Timeline-kolom getoond wordt.
  // Zonder deze rollup zag je een item met subitems al binnen 4 weken
  // (via de subitem-datum in de UI) maar bleef 't toch onder Opkomend
  // staan omdat de parent's eigen veld nooit werd bijgewerkt.
  const effectiveStartDateOf = (i: BoardItem): string | null => {
    const subs = i.subitems
    if (subs && subs.length > 0) {
      const activeSubs = subs.filter(s => s.status !== 'Done')
      const dateSubs   = activeSubs.length > 0 ? activeSubs : subs
      const subStarts  = dateSubs.map(s => s.startDate).filter(Boolean) as string[]
      if (subStarts.length > 0) return [...subStarts].sort()[0]
    }
    return i.startDate ?? null
  }
  const OPKOMEND_THRESHOLD_MS = 28 * 86400000
  const opkomendCutoff = Date.now() + OPKOMEND_THRESHOLD_MS
  const isOpkomendItem = (i: BoardItem): boolean => {
    const s = effectiveStartDateOf(i)
    if (!s) return false
    const t = Date.parse(s)
    return Number.isFinite(t) && t > opkomendCutoff
  }
  // Afgerond-subsectie: Done-items blijven in hun eigen groep (worden niet
  // meer naar een aparte Done-groep verplaatst — zie lib/doneAutoMove.ts),
  // maar bundelen we hier client-side in hetzelfde soort inklapbare blok
  // als Opkomend, zodat de hoofd-lijst niet dichtslibt met afgeronde
  // items. Een groep die zelf al 'Done'-achtig heet (bv. 'Done S09') is
  // per definitie een archief-groep — daar juist NIET verbergen, anders
  // toont die groep standaard niks.
  const isDoneGroup = group.name.toLowerCase().trim().startsWith('done')
  const now = new Date()
  const cutoff = googleMeetingArchiveCutoff(now)
  const isDone = (i: BoardItem) => i.status === 'Done' || isPastGoogleMeeting(i, cutoff)
  const currentItems  = renderItems.filter(i => i.id === openRequest?.id || (!isOpkomendItem(i) && (isDoneGroup || !isDone(i))))
  const doneItems     = isDoneGroup ? [] : renderItems.filter(i => i.id !== openRequest?.id && !isOpkomendItem(i) && isDone(i))
  const opkomendItems = renderItems.filter(i => i.id !== openRequest?.id && isOpkomendItem(i))
  const { recent: recentDoneItems, older: olderDoneItems } = splitCompletedArchive(doneItems, item => itemDatums(item).endDate, now, !sortBy)
  const [olderDoneOpen, setOlderDoneOpen] = useState(false)
  const [opkomendOpen, setOpkomendOpen] = useState(false)
  const [doneOpen, setDoneOpen] = useState(false)
  // Onthoud welk item zojuist via 'Voeg item toe' is aangemaakt zodat de
  // bijbehorende rij direct in name-edit-modus opent (autoFocus + select).
  // Wordt na het eerste render geconsumeerd zodat een refresh of nieuwe
  // toevoeging niet stiekem een willekeurig ander item in edit triggert.
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null)
  useEffect(() => {
    if (justCreatedId == null) return
    // Defer een tick zodat de nieuwe BoardRow z'n editName-state heeft
    // kunnen initialiseren vanuit defaultEditName=true.
    const t = setTimeout(() => setJustCreatedId(null), 50)
    return () => clearTimeout(t)
  }, [justCreatedId])

  // Detect een rij die in z'n geheel een 'Nieuw item'-placeholder is —
  // geen door de user ingevulde data. Wordt gebruikt om stilletjes
  // opgebouwde stapels lege rijen op te ruimen.
  const isEmptyPlaceholder = (i: BoardItem) =>
    (i.name ?? '').trim() === 'Nieuw item' &&
    (!i.ownerIds || i.ownerIds.length === 0) &&
    !(i.status ?? '').trim() &&
    !i.startDate && !i.endDate && !i.deadline &&
    !(Number(i.estHours) || 0) && !(Number(i.dagen) || 0) &&
    !(i.notes ?? '').trim() &&
    (!i.subitems || i.subitems.length === 0) &&
    !i.source && !i.contactpersoon && !i.framelink

  // Lege 'Nieuw item'-placeholders die niet net door deze user zijn
  // aangemaakt zijn vergeten/ongebruikte rijen. Hard-delete ze atomair
  // zodat ze niet terugkomen via een race tussen soft-delete en de
  // defensieve pull op AppShell-mount. Effect re-fired op group.items
  // zodat een late pull-back ook opgeruimd wordt.
  //
  // BELANGRIJK: bescherming via isItemInProgress (60s-window, boardStore),
  // NIET via justCreatedId. justCreatedId reset al na 50ms (zie de
  // useEffect hierboven — die is puur voor de defaultEditName-flits zodat
  // BoardRow in edit-mode opent) — een user die iets langzamer typt dan
  // 50ms zag zijn kersverse 'Nieuw item'-rij dan alweer hard-deleted
  // voordat hij een naam had kunnen intikken.
  const pruningRef = useRef(false)
  useEffect(() => {
    if (pruningRef.current) return
    const empties = group.items.filter(i => isEmptyPlaceholder(i) && i.id !== justCreatedId && !isItemInProgress(i.id))
    if (empties.length === 0) return
    pruningRef.current = true
    const ids = empties.map(it => it.id)
    ;(async () => {
      try {
        await hardDeleteItems(ids)
        onUpdateGroup({ ...group, items: group.items.filter(i => !ids.includes(i.id)) })
      } finally {
        pruningRef.current = false
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.items, justCreatedId])

  function addItem() {
    if (isMobile) {
      setMobileCreateOpen(true)
      return
    }
    const newId = Date.now().toString()
    // Bescherm de net-aangemaakte rij tegen de loadGroups-filter (die
    // standaard lege 'Nieuw item'-rijen uitfiltert). Anders verdwijnt
    // de zojuist gemaakte rij na de yoko-board-update event-roundtrip.
    markItemInProgress(newId)
    // Vóór 't aanmaken alle openstaande lege placeholders hard-deleten
    // zodat een onbedoelde dubbele klik niet een rits 'Nieuw item' rijen
    // geeft. Fire-and-forget hier — de UI hoeft niet te wachten.
    const existingEmpties = group.items.filter(isEmptyPlaceholder)
    if (existingEmpties.length > 0) {
      hardDeleteItems(existingEmpties.map(it => it.id)).catch(() => {})
    }
    const cleanedItems = group.items.filter(i => !isEmptyPlaceholder(i))
    onUpdateGroup({ ...group, items: [...cleanedItems, {
      id: newId, name: 'Nieuw item', ownerIds: [], status: '',
      startDate: null, endDate: null, deadline: null, estHours: 0, dagen: 0,
    }] })
    void logItemCreated(newId, 'Nieuw item', boardId)
    setJustCreatedId(newId)
  }

  function createMobileItem(values: MobileCreateValues) {
    const newId = Date.now().toString()
    const existingEmpties = group.items.filter(isEmptyPlaceholder)
    if (existingEmpties.length > 0) hardDeleteItems(existingEmpties.map(item => item.id)).catch(() => {})
    const cleanedItems = group.items.filter(item => !isEmptyPlaceholder(item))
    onUpdateGroup({ ...group, items: [...cleanedItems, {
      id: newId, name: values.name, ownerIds: values.ownerIds, status: values.status,
      startDate: values.startDate, endDate: values.endDate, deadline: values.deadline,
      estHours: values.estHours, dagen: Math.round(values.estHours / 8 * 10) / 10,
      ...(values.notes ? { notes: values.notes } : {}),
    }] })
    void logItemCreated(newId, values.name, boardId)
    setMobileCreateOpen(false)
  }

  const totHours = group.items.reduce((s, i) => s + effectiveHours(i), 0)
  const totDagen = Math.round((totHours / 8) * 10) / 10

  // Cross-group drag-and-drop. Een item kan vanuit een andere groep hier
  // gedropt worden — we accepteren alleen onze eigen dataTransfer type
  // zodat externe drags (afbeeldingen e.d.) genegeerd worden.
  function onContainerDragOver(e: React.DragEvent) {
    if (
      !e.dataTransfer.types.includes('application/x-yoko-item') &&
      !e.dataTransfer.types.includes('application/x-yoko-subitem')
    ) return
    e.preventDefault()
    if (!dropHover) setDropHover(true)
  }
  function onContainerDragLeave(e: React.DragEvent) {
    // alleen weghalen als we de container echt verlaten, niet bij child-overgangen
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropHover(false)
  }
  function onContainerDrop(e: React.DragEvent) {
    setDropHover(false)
    // Top-level item(s) naar deze groep
    const rawItem = e.dataTransfer.getData('application/x-yoko-item')
    if (rawItem) {
      e.stopPropagation()
      try {
        const data = JSON.parse(rawItem) as { itemId: string; fromGroupId: string; itemIds?: string[] }
        // Multi-select drag: alle geselecteerde items naar deze groep.
        // Zonder de selectie was ie tegen z'n eigen drop in eerdere versie
        // niks aan 't doen — daar viel ie terug op alleen het gegrepen item.
        if (data.itemIds && data.itemIds.length > 1) {
          e.preventDefault()
          onMoveItemsHere(data.itemIds)
        } else if (data.itemId && data.fromGroupId && data.fromGroupId !== group.id) {
          e.preventDefault()
          onMoveItemHere(data.itemId, data.fromGroupId)
        }
      } catch {}
      return
    }
    // Subitem uit een ander item → un-nesten naar deze groep als top-level item
    const rawSub = e.dataTransfer.getData('application/x-yoko-subitem')
    if (rawSub) {
      try {
        const { subitemId, parentItemId, fromGroupId } = JSON.parse(rawSub) as { subitemId: string; parentItemId: string; fromGroupId: string }
        if (subitemId && parentItemId && fromGroupId) {
          e.preventDefault()
          onUnnestSubitemHere(subitemId, parentItemId, fromGroupId, group.id)
        }
      } catch {}
    }
    setSubDragName(null)
  }

  // Visual states bij subitem-drag:
  //  - subDragName !== null = ergens op het bord wordt iets gesleept
  //    → álle groepen krijgen een subtiele animerende stippel-rand
  //      ("hier kan je loslaten")
  //  - dropHover = je hovert nú boven deze groep → opvallend accent
  // Waar staan deze rijen? Het item-venster leest dit om te laten zien in
  // welke agenda en groep je zit.
  const groupContext = useMemo(
    () => ({
      color: group.color,
      boardName: getBoards().find(board => board.id === boardId)?.name ?? boardId,
      groupName: group.name,
    }),
    [group.color, group.name, boardId],
  )

  const isDropTarget = !!subDragName
  return (
    <GroupCtx.Provider value={groupContext}>
      <div style={{
        marginBottom: 18, borderRadius: 14, position: 'relative',
        // Eigen rondingen + kader maakt 't visueel minder hoekig en geeft
        // duidelijker een 'card per groep'-gevoel.
        border: `1px solid var(--border)`,
        overflow: isMobile ? 'visible' : 'hidden',
        outline: dropHover
          ? `3px solid ${group.color}`
          : isDropTarget
            ? `2px dashed ${group.color}88`
            : '2px dashed transparent',
        outlineOffset: -2,
        background: dropHover ? group.color + '12' : 'transparent',
        transition: 'outline 0.12s, background 0.12s',
      }}
        onDragOver={onContainerDragOver}
        onDragLeave={onContainerDragLeave}
        onDrop={onContainerDrop}>
        {/* Drop-indicator: 'Laat los om hier te plaatsen' verschijnt prominent
            in het midden zodra je boven deze groep zweeft tijdens een drag. */}
        {dropHover && subDragName && (
          <div style={{
            position: 'absolute', top: 4, right: 4, zIndex: 30,
            display: 'inline-flex', alignItems: 'center', gap: 6,
            padding: '6px 12px', borderRadius: 999,
            background: group.color, color: '#fff',
            fontSize: 12, fontWeight: 700, letterSpacing: '0.02em',
            boxShadow: '0 4px 14px rgba(0,0,0,0.25)',
            pointerEvents: 'none',
          }}>
            <span style={{ fontSize: 14, lineHeight: 1 }}>↓</span>
            <span>Verplaats &lsquo;{subDragName}&rsquo; naar {group.name}</span>
          </div>
        )}

        {/* Groep header — Monday-stijl: geen balk, geen achtergrond, alleen
            chevron + gekleurde naam + telling. De gekleurde linker-strip
            zit alleen op de inhoud (rijen) eronder. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 6px',
          position: isMobile ? 'sticky' : 'relative', left: isMobile ? -16 : undefined,
          width: isMobile ? '100vw' : undefined, boxSizing: 'border-box',
          zIndex: isMobile ? 12 : undefined, background: 'var(--bg-base)' }}
          onMouseEnter={() => setHeaderHover(true)} onMouseLeave={() => setHeaderHover(false)}>

          {/* Drag-handle voor group-reorder. Groot, altijd zichtbaar en met
              eigen hover-vlak zodat 't duidelijk is dat je hier kunt grijpen.
              Alleen dit element initieert de drag; klikken op andere header-
              elementen (kleur, naam, ×) blijft gewoon werken. */}
          <span
            draggable
            onDragStart={e => {
              e.stopPropagation()
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('application/x-yoko-group', JSON.stringify({ groupId: group.id, fromBoard: boardId }))
              // Broadcast: parent dimt de gesleepte groep zodat duidelijk
              // is welke je vasthoudt.
              window.dispatchEvent(new CustomEvent('yoko-group-drag-start', { detail: { groupId: group.id } }))
            }}
            onDragEnd={() => window.dispatchEvent(new CustomEvent('yoko-group-drag-end'))}
            title="Sleep om groep-volgorde te wijzigen"
            style={{ cursor: 'grab',
              display: isMobile ? 'none' : 'flex',
              color: 'var(--text-secondary)',
              fontSize: 20, lineHeight: 1, padding: '6px 8px', borderRadius: 6,
              flexShrink: 0, userSelect: 'none',
              background: headerHover ? 'var(--bg-hover)' : 'transparent',
              transition: 'background 0.12s, color 0.12s',
            }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-primary)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-secondary)')}
          >
            ⠿
          </span>

          <button onClick={toggleCollapsed} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 3px', fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
            {collapsed ? '▶' : '▼'}
          </button>

          <button ref={colorBtnRef} onClick={e => { e.stopPropagation(); setColorPicker(o => !o) }}
            title="Kleur wijzigen"
            style={{ width: 14, height: 14, borderRadius: 3, background: group.color, border: 'none', cursor: 'pointer', flexShrink: 0, padding: 0 }} />

          {colorPicker && (
            <PortalDropdown anchor={colorBtnRef} onClose={() => setColorPicker(false)}>
              <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, padding: 10, boxShadow: '0 8px 28px rgba(0,0,0,0.4)' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Groepskleur</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 5 }}>
                  {PALETTE.map(c => (
                    <button key={c} onClick={() => { onUpdateGroup({ ...group, color: c }); setColorPicker(false) }} style={{
                      width: 24, height: 24, borderRadius: 5, background: c,
                      border: group.color === c ? '3px solid var(--text-primary)' : '2px solid transparent',
                      cursor: 'pointer', padding: 0,
                    }} />
                  ))}
                </div>
              </div>
            </PortalDropdown>
          )}

          {editName ? (
            <input autoFocus value={nameDraft}
              onChange={e => setNameDraft(e.target.value)}
              onBlur={saveName}
              onKeyDown={e => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') { setEditName(false); setNameDraft(group.name) } }}
              style={{ ...editInput, fontSize: 14, fontWeight: 700, color: group.color, background: 'transparent', border: '1px solid ' + group.color, width: isMobile ? 130 : 160 }}
            />
          ) : (
            <span onClick={() => { setNameDraft(group.name); setEditName(true) }}
              title={group.name}
              style={{ fontSize: 14, fontWeight: 700, color: group.color, cursor: 'text',
                flex: isMobile ? 1 : undefined, minWidth: 0,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {group.name}
            </span>
          )}

          <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>
            {group.items.length} items
          </span>

          {!editName && (
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
              <button onClick={e => {
                  e.stopPropagation()
                  const count = group.items.length
                  if (count > 0 && !confirm(`Groep '${group.name}' verwijderen met ${count} item${count === 1 ? '' : 's'}?`)) return
                  onDeleteGroup()
                }}
                title="Verwijder groep"
                style={{ background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-muted)', cursor: 'pointer', fontSize: isMobile ? 16 : 12, padding: isMobile ? '2px 8px' : '3px 9px', borderRadius: 6, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                onMouseEnter={e => { e.currentTarget.style.color = 'var(--red)'; e.currentTarget.style.borderColor = 'var(--red)' }}
                onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.borderColor = 'var(--border)' }}>
                × {!isMobile && 'Verwijder'}
              </button>
            </div>
          )}
        </div>

        {/* Voortgangsbalk */}
        {group.items.length > 0 && (() => {
          const total   = group.items.length
          const done    = group.items.filter(i => i.status === 'Done').length
          const working = group.items.filter(i => i.status === 'Working on...').length
          const stuck   = group.items.filter(i => i.status === 'Stuck').length
          const pct     = Math.round(done / total * 100)
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 14px 6px' }}>
              <div style={{ flex: 1, height: 3, borderRadius: 2, background: 'var(--overlay-medium)', overflow: 'hidden', display: 'flex' }}>
                <div style={{ width: `${done / total * 100}%`, background: 'var(--green)', transition: 'width 0.3s' }} />
                <div style={{ width: `${working / total * 100}%`, background: '#ff7b24', transition: 'width 0.3s' }} />
                <div style={{ width: `${stuck / total * 100}%`, background: 'var(--red)', transition: 'width 0.3s' }} />
              </div>
              <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600, flexShrink: 0, minWidth: 28 }}>{pct}%</span>
            </div>
          )
        })()}

        {!collapsed && (
          <div style={{ borderLeft: isMobile ? undefined : `4px solid ${group.color}` }}>
            {/* Kolom headers — sticky bovenaan zodat ze in beeld blijven
                tijdens scroll door lange lijsten (Monday-stijl). */}
            <div style={{ display: 'grid', gridTemplateColumns: gridTemplate,
              background: 'var(--bg-card)', borderBottom: '1px solid var(--border)',
              position: 'sticky', top: 0, zIndex: 5 }}>
              <div aria-hidden style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                position: isMobile ? 'sticky' : 'relative', left: isMobile ? -16 : undefined,
                zIndex: isMobile ? 8 : undefined, background: 'var(--bg-card)',
                borderLeft: isMobile ? `4px solid ${group.color}` : undefined,
                boxSizing: 'border-box' }} />
              <div style={{ position: isMobile ? 'sticky' : 'relative', left: isMobile ? 24 : undefined,
                zIndex: isMobile ? 7 : undefined, display: 'flex', background: 'var(--bg-card)',
                boxShadow: isMobile ? '3px 0 7px rgba(0,0,0,0.08)' : undefined }}>
                <button onClick={() => onToggleSort('name')}
                  style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 5, background: 'none', border: 'none', cursor: 'pointer', padding: '6px 14px', fontSize: 12, fontWeight: 600, color: sortBy?.key === 'name' ? 'var(--text-primary)' : 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', textAlign: 'left' }}>
                  Item
                  {sortBy?.key === 'name' && (
                    <span style={{ fontSize: 11, color: 'var(--accent)' }}>{sortBy.dir === 'asc' ? '▲' : '▼'}</span>
                  )}
                </button>
                <div title="Sleep om Item-kolom te verbreden of versmallen"
                  style={{ position: 'absolute', top: 0, right: 0, width: 6, height: '100%', cursor: 'col-resize', zIndex: 2 }}
                  onClick={e => e.stopPropagation()}
                  onMouseDown={e => {
                    e.preventDefault(); e.stopPropagation()
                    const startX = e.clientX
                    const startW = colWidths['name'] ?? 200
                    function onMove(ev: MouseEvent) { onResizeCol('name', startW + ev.clientX - startX) }
                    function onUp() {
                      document.removeEventListener('mousemove', onMove)
                      document.removeEventListener('mouseup', onUp)
                    }
                    document.addEventListener('mousemove', onMove)
                    document.addEventListener('mouseup', onUp)
                  }} />
              </div>
              {cols.map(col => (
                <div key={col.key}
                  onDragOver={event => {
                    if (!event.dataTransfer.types.includes('application/x-yoko-column')) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    const rect = event.currentTarget.getBoundingClientRect()
                    setColumnDrop({ key: col.key, side: event.clientX < rect.left + rect.width / 2 ? 'before' : 'after' })
                  }}
                  onDragLeave={event => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setColumnDrop(current => current?.key === col.key ? null : current)
                    }
                  }}
                  onDrop={event => {
                    event.preventDefault()
                    const sourceKey = event.dataTransfer.getData('application/x-yoko-column')
                    const side = columnDrop?.key === col.key ? columnDrop.side : 'before'
                    setColumnDrop(null)
                    if (sourceKey && sourceKey !== col.key) onMoveColumn(sourceKey, col.key, side)
                  }}
                  style={{ position: 'relative', padding: '0 8px', fontSize: 12, fontWeight: 600, color: sortBy?.key === col.key ? 'var(--text-primary)' : 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', borderLeft: isPersonalColumn(col.key) ? '3px double var(--border-strong)' : '1px solid var(--border-strong)', userSelect: 'none', cursor: 'default', display: 'flex', alignItems: 'stretch', gap: 4, whiteSpace: 'nowrap', backgroundColor: columnDrop?.key === col.key ? 'var(--accent-light)' : undefined, backgroundImage: isPersonalColumn(col.key) ? 'repeating-linear-gradient(135deg, transparent 0 8px, var(--overlay-faint) 8px 10px)' : undefined, boxShadow: columnDrop?.key === col.key ? `inset ${columnDrop.side === 'before' ? '4px' : '-4px'} 0 0 var(--accent)` : undefined, transition: 'background-color 0.12s, box-shadow 0.12s' }}>
                  {editingColumnKey === col.key ? (
                    <input autoFocus value={columnLabelDraft}
                      aria-label={`Nieuwe naam voor kolom ${col.label}`}
                      onChange={event => setColumnLabelDraft(event.target.value)}
                      onBlur={() => finishColumnRename(col, true)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                        if (event.key === 'Escape') finishColumnRename(col, false)
                      }}
                      onMouseDown={event => event.stopPropagation()}
                      style={{ minWidth: 0, width: `${Math.max(7, columnLabelDraft.length + 1)}ch`, margin: '3px 0', padding: '2px 5px', border: '1px solid var(--accent)', borderRadius: 4, background: 'var(--bg-base)', color: 'var(--text-primary)', font: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit', outline: 'none' }} />
                  ) : (
                    <button type="button" draggable={false}
                      title={`${col.label} hernoemen`}
                      aria-label={`Kolom ${col.label} hernoemen`}
                      onClick={() => startColumnRename(col)}
                      onMouseDown={event => event.stopPropagation()}
                      style={{ alignSelf: 'center', minWidth: 0, padding: '3px 0', border: 0, background: 'transparent', color: 'inherit', cursor: 'text', font: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {col.label}
                    </button>
                  )}
                  {!isPersonalColumn(col.key) && (
                    <button type="button" onClick={() => onToggleSort(col.key)}
                      title={sortBy?.key === col.key ? `Sorteervolgorde van ${col.label} omdraaien` : `Sorteren op ${col.label}`}
                      aria-label={sortBy?.key === col.key ? `Sorteer ${col.label} ${sortBy.dir === 'asc' ? 'aflopend' : 'oplopend'}` : `Sorteer op ${col.label}`}
                      style={{ alignSelf: 'center', padding: '3px 2px', border: 0, background: 'transparent', color: sortBy?.key === col.key ? 'var(--accent)' : 'var(--text-muted)', opacity: sortBy?.key === col.key ? 1 : .45, cursor: 'pointer', fontSize: 11 }}>
                      {sortBy?.key === col.key ? (sortBy.dir === 'asc' ? '▲' : '▼') : '↕'}
                    </button>
                  )}
                  {!isMobile && <span aria-hidden draggable={!isMobile}
                    title={`Sleep ${col.label} om de kolom te verplaatsen`}
                    data-testid={`kolom-sleephandvat-${col.key}`}
                    onMouseDown={() => { if (!isMobile) setPressedColumnKey(col.key) }}
                    onDragStart={event => {
                      setPressedColumnKey(col.key)
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('application/x-yoko-column', col.key)
                    }}
                    onDragEnd={() => {
                      setColumnDrop(null)
                      setPressedColumnKey(null)
                    }}
                    style={{ flex: 1, minWidth: 12, cursor: 'grab', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', color: 'var(--text-muted)', fontSize: 11, letterSpacing: -2, paddingRight: 3 }}>
                    <span style={{ opacity: pressedColumnKey === col.key ? 1 : 0, transition: 'opacity 0.1s' }}>⠿</span>
                  </span>}
                  <div
                    title="Kolom breder/smaller slepen"
                    style={{ position: 'absolute', top: 0, right: 0, width: 6, height: '100%', cursor: 'col-resize', zIndex: 2 }}
                    onClick={e => e.stopPropagation()}
                    onMouseDown={e => {
                      e.preventDefault(); e.stopPropagation()
                      const startX = e.clientX
                      const startW = colWidths[col.key] ?? col.width
                      function onMove(ev: MouseEvent) { onResizeCol(col.key, startW + ev.clientX - startX) }
                      function onUp() {
                        document.removeEventListener('mousemove', onMove)
                        document.removeEventListener('mouseup', onUp)
                      }
                      document.addEventListener('mousemove', onMove)
                      document.addEventListener('mouseup', onUp)
                    }}
                  />
                </div>
              ))}
              {/* De lege kolom rechts was ongebruikte ruimte; daar zit nu het
                  plusje om een kolom toe te voegen, op de plek waar je 'm
                  zoekt. */}
              <div style={{ borderLeft: '1px solid var(--border)', display: 'flex', alignItems: 'stretch' }}>
                <ColumnManagerButton boardId={boardId} columns={allColumns} color={accentColor} plus />
              </div>
            </div>

            {(() => {
              // De rijen zijn verdeeld over drie emmers (lopend, opkomend,
              // done), dus de index in zo'n emmer is niet de index in
              // group.items — en die laatste heeft de drag & drop nodig.
              // Dit was een findIndex per rij: O(n²) over de groep bij élke
              // render. Eén map per groep is O(n).
              const itemIndexById = new Map(group.items.map((i, idx) => [i.id, idx]))
              const renderRow = (item: BoardItem) => {
              const realIdx = itemIndexById.get(item.id) ?? -1
              return (
              <div key={item.id} data-item-id={item.id}
                // Rijen buiten beeld niet laten doorrekenen door de browser.
                // Van de 176 rijen op dit bord staan er 17 in beeld; de rest
                // kostte wel volledige layout bij elke wijziging. De browser
                // onthoudt per rij de echt gemeten hoogte ('auto'), 45px is
                // alleen de schatting tot een rij één keer in beeld is
                // geweest — dat is de rijhoogte (minHeight 44 + rand).
                style={{ position: 'relative', contentVisibility: 'auto', containIntrinsicSize: 'auto 45px' }}
                onMouseEnter={e => {
                  const hs = e.currentTarget.querySelectorAll<HTMLElement>('.row-grip')
                  hs.forEach(h => { h.style.opacity = '1' })
                }}
                onMouseLeave={e => {
                  const hs = e.currentTarget.querySelectorAll<HTMLElement>('.row-grip')
                  hs.forEach(h => { h.style.opacity = '0' })
                }}
                onDragOver={e => {
                  const hasItem    = e.dataTransfer.types.includes('application/x-yoko-item')
                  const hasSubitem = e.dataTransfer.types.includes('application/x-yoko-subitem')
                  // Subitem-drag heeft geen dragRowRef (komt uit een
                  // andere component-context) — voor die drag toch
                  // nest-zone outline tonen zolang muis in 't middelste
                  // gedeelte van de row staat.
                  if (hasSubitem) {
                    // De hele rij telt, niet alleen de middelste helft.
                    // Eerder accepteerde de rij een subitem alleen in de
                    // middelste 50%; liet je 'm iets hoger of lager los,
                    // dan ving de groep eronder de drop op en werd het
                    // subitem een los item bovenaan het bord. Dat zag
                    // eruit alsof het verdwenen was.
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    e.currentTarget.style.outline = '2px dashed var(--accent)'
                    e.currentTarget.style.outlineOffset = '-2px'
                    return
                  }
                  if (hasItem && dragRowRef.current === null) return
                  if (dragRowRef.current === null || dragRowRef.current === realIdx) {
                    e.currentTarget.style.outline = ''
                    return
                  }
                  // Drop-zone-detectie: middelste 50% van de rij = nest;
                  // bovenste/onderste 25% = reorder. Geeft een natuurlijke
                  // "drop on item" vs "drop between items" gesture zonder
                  // dat je een modifier-key hoeft te kennen.
                  const r = e.currentTarget.getBoundingClientRect()
                  const y = e.clientY - r.top
                  const nestZone = y > r.height * 0.25 && y < r.height * 0.75
                  if (nestZone) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    e.currentTarget.style.outline = '2px dashed var(--accent)'
                    e.currentTarget.style.outlineOffset = '-2px'
                    return
                  }
                  e.currentTarget.style.outline = ''
                  // Bij actieve sort zou handmatig reorderen toch onzichtbaar
                  // zijn — sla within-group reorder over.
                  if (sortBy) return
                  e.preventDefault()
                  const next = [...group.items]
                  const [moved] = next.splice(dragRowRef.current, 1)
                  next.splice(realIdx, 0, moved)
                  dragRowRef.current = realIdx
                  onUpdateGroup({ ...group, items: next })
                }}
                onDragLeave={e => { e.currentTarget.style.outline = '' }}
                onDrop={e => {
                  e.currentTarget.style.outline = ''
                  // Een gesleept SUBitem hoort altijd bij deze rij, waar je
                  // 'm ook loslaat. De zone-check hieronder gold ook voor
                  // subitems, dus liet je er één net boven of onder het
                  // midden los, dan viel de drop door naar de groep en werd
                  // het subitem een los item bovenaan het bord. Precies het
                  // 'opeens weg'-gedrag.
                  const rawSubFirst = e.dataTransfer.getData('application/x-yoko-subitem')
                  if (rawSubFirst) {
                    e.preventDefault()
                    e.stopPropagation()
                    try {
                      const data = JSON.parse(rawSubFirst) as { subitemId: string; parentItemId: string; fromGroupId: string }
                      if (!data.subitemId || !data.parentItemId) return
                      // Terugleggen op de eigen ouder: niets doen, maar wel
                      // hier stoppen zodat de groep er geen los item van maakt.
                      if (data.parentItemId === item.id) return
                      onReparentSubitem(data.subitemId, data.parentItemId, data.fromGroupId, item.id)
                    } catch {}
                    return
                  }
                  const r = e.currentTarget.getBoundingClientRect()
                  const y = e.clientY - r.top
                  const nestZone = y > r.height * 0.25 && y < r.height * 0.75
                  if (!nestZone) return
                  // Top-level item gesleept op dit item -> nest 'm hieronder.
                  const rawItem = e.dataTransfer.getData('application/x-yoko-item')
                  if (rawItem) {
                    try {
                      const data = JSON.parse(rawItem) as { itemId: string; fromGroupId: string; fromBoard?: string }
                      if (!data.itemId || data.itemId === item.id) return
                      if (data.fromBoard && data.fromBoard !== boardId) return
                      e.preventDefault()
                      e.stopPropagation()
                      onNestItem(data.itemId, data.fromGroupId, item.id)
                    } catch {}
                    return
                  }
                }}
                onDragEnd={() => {
                  dragRowRef.current = null
                  window.dispatchEvent(new CustomEvent('yoko-board-item-drag-end'))
                }}>
                {/* Eén vaste drag-handle bij de hoofdregel. `top: 50%` van de
                    volledige wrapper liet de greep bij uitklappen halverwege
                    het subitemblok springen. */}
                {!reorderMode && (() => {
                  const startDrag = (e: React.DragEvent) => {
                    dragRowRef.current = realIdx
                    e.dataTransfer.effectAllowed = 'move'
                    const isMulti = selectedIds.has(item.id) && selectedIds.size > 1
                    const itemIds = isMulti ? Array.from(selectedIds) : [item.id]
                    e.dataTransfer.setData('application/x-yoko-item', JSON.stringify({
                      itemId: item.id, fromGroupId: group.id, fromBoard: boardId,
                      itemIds,
                    }))
                    const row = e.currentTarget.parentElement
                    if (row) e.dataTransfer.setDragImage(row, 20, 12)
                    window.dispatchEvent(new CustomEvent('yoko-board-item-drag-start', {
                      detail: { itemId: item.id, name: item.name, fromBoard: boardId, isGoogle: item.source === 'google' },
                    }))
                  }
                  const gripBase: React.CSSProperties = {
                    position: 'absolute', top: 10,
                    width: 14, height: 24,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    cursor: 'grab', userSelect: 'none',
                    // text-primary i.p.v. text-secondary + een steviger rand:
                    // tegen de lichte bg-hover-achtergrond was het ⠿-icoon in
                    // text-secondary nauwelijks te onderscheiden.
                    color: 'var(--text-primary)', fontSize: 14, fontWeight: 700, lineHeight: 1,
                    opacity: item.source === 'google' ? 0.7 : 0,
                    transition: 'opacity 0.12s, background 0.12s',
                    zIndex: 5, borderRadius: 4,
                    background: 'var(--bg-hover)',
                    border: '1px solid var(--border-strong)',
                    pointerEvents: 'auto',
                  }
                  // Touch kent geen HTML5-drag: houd de greep even vast en
                  // sleep dan met je vinger. Midden op een andere rij =
                  // subitem worden, ergens in een andere groep = verhuizen.
                  const startTouchDrag = (event: React.PointerEvent) => {
                    if (event.pointerType === 'mouse') return
                    const native = event.nativeEvent
                    const startX = event.clientX, startY = event.clientY
                    const stopWatching = () => {
                      window.clearTimeout(longPressTimer.current)
                      window.removeEventListener('pointermove', watch)
                      window.removeEventListener('pointerup', stopWatching)
                      window.removeEventListener('pointercancel', stopWatching)
                    }
                    // Scrollen mag gewoon: beweeg je voor de tijd om, dan
                    // was het geen sleepactie.
                    const watch = (move: PointerEvent) => {
                      if (Math.abs(move.clientX - startX) > 10 || Math.abs(move.clientY - startY) > 10) stopWatching()
                    }
                    window.addEventListener('pointermove', watch)
                    window.addEventListener('pointerup', stopWatching)
                    window.addEventListener('pointercancel', stopWatching)
                    longPressTimer.current = window.setTimeout(() => {
                      stopWatching()
                      navigator.vibrate?.(12)
                      startTouchItemDrag(native, {
                        label: item.name,
                        sourceItemId: item.id,
                        sourceGroupId: group.id,
                        onDrop: target => {
                          if (target.kind === 'nest') onNestItem(item.id, group.id, target.itemId)
                          else onMoveItemToGroup(item.id, group.id, target.groupId)
                        },
                      })
                    }, 280)
                  }
                  return (
                    <span draggable
                      className="row-grip"
                      title={item.source === 'google'
                        ? 'Sleep deze Google-meeting naar een andere agenda links'
                        : 'Sleep om te verplaatsen tussen groepen of agenda’s'}
                      aria-label={`Sleep ${item.name} naar een andere groep of onder een ander item`}
                      onDragStart={startDrag}
                      onPointerDown={startTouchDrag}
                      onContextMenu={event => { if (isMobile) event.preventDefault() }}
                      style={{
                        ...gripBase,
                        left: 4,
                        // Op touch is de greep altijd zichtbaar (er is geen
                        // hover) en groter, zodat je 'm met een vinger raakt.
                        ...(isMobile
                          ? { opacity: 1, width: 24, height: 34, fontSize: 16, touchAction: 'none' as const }
                          : {}),
                      }}>⠿</span>
                  )
                })()}
                <BoardRow agendaSort={sortBy} item={item} cols={cols} gridTemplate={gridTemplate} groupId={group.id}
                  openRequest={openRequest} onCloseRequest={onCloseRequest}
                  subGridTemplate={subGridTemplate}
                  subColWidths={subColWidths}
                  onResizeSubCol={onResizeSubCol}
                  selected={selectedIds.has(item.id)}
                  accentColor={group.color}
                  onToggleSelect={() => onToggleSelect(item.id)}
                  selectedIds={selectedIds}
                  onToggleSubitem={onToggleSelect}
                  reorderMode={reorderMode}
                  isFirst={realIdx === 0}
                  isLast={realIdx === group.items.length - 1}
                  defaultEditName={item.id === justCreatedId}
                  colWidths={colWidths} onResizeCol={onResizeCol}
                  onMoveUp={() => moveItem(item.id, -1)}
                  onMoveDown={() => moveItem(item.id, 1)}
                  onUpdate={u => updateItem(item.id, u)} onDelete={() => deleteItem(item.id)} />
              </div>
              )
              }
              /** Kop boven een ingeklapt blok (Opkomend / Afgerond). Op
               *  desktop volgt hij hetzelfde kolomraster als de rijen, zodat
               *  het urentotaal recht onder de Est-kolom staat in plaats van
               *  los achter de tekst te bungelen. */
              function bucketKop(kleur: string, label: string, items: BoardItem[], open: boolean, toggle: () => void, nested = false) {
                const uren  = items.reduce((som, i) => som + effectiveHours(i), 0)
                const dagen = Math.round((uren / 8) * 10) / 10
                const basis: React.CSSProperties = {
                  width: isMobile ? '100vw' : '100%', textAlign: 'left',
                  background: isMobile ? 'var(--bg-card)' : 'var(--overlay-faint)', border: 'none',
                  borderBottom: '1px solid var(--border)', cursor: 'pointer',
                  fontSize: 11.5, fontWeight: 700, color: 'var(--text-muted)',
                  textTransform: 'uppercase', letterSpacing: '0.05em',
                  position: isMobile ? 'sticky' : 'relative', left: isMobile ? -16 : undefined,
                  zIndex: isMobile ? 10 : undefined,
                  borderLeft: isMobile ? `4px solid ${group.color}` : undefined,
                  boxSizing: 'border-box',
                }
                const klik = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); toggle() }
                const titel = (
                  <>
                    <span style={{ fontSize: 9, lineHeight: 1, display: 'inline-block', width: 10 }}>
                      {open ? '▼' : '▶'}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: kleur }} />
                      {label} ({items.length})
                    </span>
                  </>
                )
                // Mobiel is er geen kolomraster om op uit te lijnen; daar
                // blijft het totaal gewoon achter de tekst staan.
                if (isMobile) return (
                  <button type="button" onClick={klik} aria-expanded={open}
                    style={{ ...basis, padding: nested ? '9px 14px 9px 52px' : '9px 14px 9px 32px', display: 'flex', alignItems: 'center', gap: 10 }}>
                    {titel}{urenLabel(uren)}
                  </button>
                )
                return (
                  <button type="button" onClick={klik} aria-expanded={open}
                    style={{ ...basis, display: 'grid', gridTemplateColumns: gridTemplate, alignItems: 'center', padding: 0 }}>
                    {/* De pijl hoort in de selectiekolom, zoals hij stond; de
                        naam begint in de naamkolom. Zo verschuift er niets
                        links terwijl de uren rechts wel uitlijnen. */}
                    <span style={{ display: 'flex', alignItems: 'center', paddingLeft: 32 }}>
                      <span style={{ fontSize: 9, lineHeight: 1, display: 'inline-block', width: 10 }}>{open ? '▼' : '▶'}</span>
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, padding: nested ? '9px 14px 9px 24px' : '9px 14px 9px 4px',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: kleur, flexShrink: 0 }} />
                      {label} ({items.length})
                    </span>
                    {/* textTransform none op de getallen: de kop staat in
                        kapitalen, en '485.5U' leest raar naast de '485.5u'
                        van de Som-rij eronder. */}
                    {cols.map(col => (
                      <span key={col.key} style={{ padding: '9px 8px', borderLeft: '1px solid var(--border-light)', textTransform: 'none' }}>
                        {col.key === 'estHours' ? (uren > 0 ? `${Math.round(uren * 10) / 10}u` : '')
                          : col.key === 'dagen' ? (dagen > 0 ? dagen : '') : ''}
                      </span>
                    ))}
                    <span />
                  </button>
                )
              }

              return (
                <>
                  {currentItems.map(renderRow)}
                  {opkomendItems.length > 0 && (
                    <>
                      {bucketKop(group.color, 'Opkomend', opkomendItems, opkomendOpen, () => setOpkomendOpen(o => !o))}
                      {opkomendOpen && opkomendItems.map(renderRow)}
                    </>
                  )}
                  {doneItems.length > 0 && (
                    <>
                      {bucketKop('var(--green)', 'Afgerond', doneItems, doneOpen, () => setDoneOpen(o => !o))}
                      {doneOpen && <>
                        {recentDoneItems.map(renderRow)}
                        {olderDoneItems.length > 0 && <>
                          {bucketKop('var(--text-muted)', 'Ouder dan 2 maanden', olderDoneItems, olderDoneOpen, () => setOlderDoneOpen(o => !o), true)}
                          {olderDoneOpen && olderDoneItems.map(renderRow)}
                        </>}
                      </>}
                    </>
                  )}
                </>
              )
            })()}

            <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)',
              position: isMobile ? 'sticky' : 'relative', left: isMobile ? -16 : undefined,
              width: isMobile ? '100vw' : undefined,
              zIndex: isMobile ? 10 : undefined, background: 'var(--bg-card)',
              borderLeft: isMobile ? `4px solid ${group.color}` : undefined,
              boxSizing: 'border-box' }}>
              {/* Naast de gewone regel het vonkje: dezelfde plek waar je
                  een item begint, maar dan met subitems en datums in één
                  keer. Verschijnt zodra je hier bent met de muis, zodat
                  het niet altijd staat te schreeuwen. */}
              <span onMouseEnter={() => setToonPlanKnop(true)} onMouseLeave={() => setToonPlanKnop(false)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                <button onClick={addItem} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 13, padding: 0 }}
                  onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-secondary)')}
                  onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>
                  + Voeg item toe
                </button>
                {onPlanItem && (
                  <button onClick={onPlanItem} aria-label="Item met subitems aanmaken"
                    title="Item met subitems, datums en uren in één keer"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5,
                      border: '1px solid var(--border-light)', borderRadius: 7, padding: '3px 9px 3px 7px',
                      background: 'var(--bg-hover)', color: 'var(--accent)', cursor: 'pointer',
                      fontSize: 11.5, fontWeight: 650, lineHeight: 1.6,
                      opacity: toonPlanKnop ? 1 : 0, transition: 'opacity 0.14s',
                      pointerEvents: toonPlanKnop ? 'auto' : 'none' }}>
                    <IconSpark size={13} />
                    <span style={{ color: 'var(--text-secondary)' }}>met subitems</span>
                  </button>
                )}
              </span>
            </div>

            {mobileCreateOpen && <MobileCreateItemSheet kind="item" onClose={() => setMobileCreateOpen(false)} onCreate={createMobileItem} />}

            {group.items.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: gridTemplate, borderBottom: '2px solid var(--border)', background: 'var(--overlay-faint)' }}>
                <div style={{ position: isMobile ? 'sticky' : 'relative', left: isMobile ? -16 : undefined,
                  zIndex: isMobile ? 9 : undefined, background: isMobile ? 'var(--bg-card)' : 'var(--overlay-faint)',
                  borderLeft: isMobile ? `4px solid ${group.color}` : undefined,
                  boxSizing: 'border-box' }} />
                <div style={{ padding: '5px 14px', fontSize: 11, color: 'var(--text-muted)', fontWeight: 600,
                  position: isMobile ? 'sticky' : 'relative', left: isMobile ? 24 : undefined,
                  zIndex: isMobile ? 8 : undefined, background: isMobile ? 'var(--bg-card)' : 'var(--overlay-faint)',
                  boxShadow: isMobile ? '3px 0 7px rgba(0,0,0,0.08)' : undefined }}>Som</div>
                {cols.map(col => (
                  <div key={col.key} style={{ padding: '5px 8px', fontSize: 11, color: 'var(--text-muted)', borderLeft: '1px solid var(--border)', fontWeight: 600 }}>
                    {col.key === 'estHours' ? `${totHours}u` : col.key === 'dagen' ? totDagen : ''}
                  </div>
                ))}
                <div style={{ borderLeft: '1px solid var(--border)' }} />
              </div>
            )}
          </div>
        )}
      </div>
    </GroupCtx.Provider>
  )
}

// Auto-move Done items → de helper-functie zit nu in lib/doneAutoMove.ts
// zodat zowel deze UI-laag als de auto-status sweep 'm gebruiken.

// ─── Kolom-manager knop ─ popup om kolommen te (de)activeren, herordenen, toevoegen ──
const AVAILABLE_COLUMNS: ColumnDef[] = [
  { key: 'ownerIds',       label: 'Owner',          type: 'owners',    width: 90  },
  { key: 'status',         label: 'Status',         type: 'status',    width: 145 },
  { key: 'timeline',       label: 'Timeline',       type: 'daterange', width: 175 },
  { key: 'deadline',       label: 'Deadline',       type: 'date',      width: 105 },
  { key: 'estHours',       label: 'Est Time',       type: 'number',    width: 85  },
  { key: 'dagen',          label: 'Dagen',          type: 'number',    width: 70  },
  { key: 'notes',          label: 'Beschrijving',   type: 'text',      width: 160 },
  { key: 'contactpersoon', label: 'Contactpersoon', type: 'text',      width: 160 },
  { key: 'framelink',      label: 'Frame link',     type: 'url',       width: 110 },
  { key: 'uitzenddag',     label: 'Uitzenddag',     type: 'date',      width: 105 },
  { key: 'nummers',        label: 'Nummers',        type: 'currency',  width: 110 },
]

/** Personal status now lives inside the shared Status menu. Strip the retired
 * personal columns from older layouts without touching their status data. */
// Kolommen die in de praktijk leeg bleven (geteld over alle agenda's:
// uitzenddag 0 items, frame link 2, nummers 1). Ze stonden wel in elke
// rij en in elk itemvenster ruimte in te nemen. De waarden blijven in de
// database staan; wie zo'n veld tóch nodig heeft maakt een eigen kolom.
const RETIRED_COLUMN_KEYS = new Set(['uitzenddag', 'framelink', 'nummers'])

function completeColumnLayout(columns: ColumnDef[]): ColumnDef[] {
  return columns
    .filter(column => column.key !== '__personalTimeline' && column.key !== PERSONAL_STATUS_KEY)
    .filter(column => !RETIRED_COLUMN_KEYS.has(column.key))
    .map(column => column.key === 'notes' ? { ...column, label: 'Beschrijving' } : column)
}

function ColumnManagerButton({ boardId, columns, color, menu = false, plus = false, filterControl }: {
  boardId: string
  columns: ColumnDef[]
  color:   string
  menu?:   boolean
  filterControl?: ReactNode
  /** Het plusje in de lege kolom rechts in de tabel: opent dezelfde
   *  kolommenlijst, maar meteen op 'toevoegen'. */
  plus?:   boolean
}) {
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [customLabel, setCustomLabel] = useState('')
  const [customType, setCustomType] = useState<ColumnType>('text')
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  // Lokale werk-set, gesynchroniseerd met de prop. Mutaties commit'ten
  // direct naar setBoardColumns zodat de tabel meteen meebeweegt en de
  // wijziging via Supabase rondgaat.
  const [list, setList] = useState<ColumnDef[]>(() => completeColumnLayout(columns))
  const dragIndex = useRef<number | null>(null)
  useEffect(() => { setList(completeColumnLayout(columns)) }, [columns])

  function commit(next: ColumnDef[]) {
    setList(next)
    setBoardColumns(boardId, next)
  }
  function toggleVisible(key: string) { commit(list.map(c => c.key === key ? { ...c, hidden: !c.hidden } : c)) }
  function renameColumn(key: string, label: string) {
    const nextLabel = label.trim()
    const current = list.find(column => column.key === key)
    if (!current || !nextLabel || nextLabel === current.label) return
    commit(list.map(column => column.key === key ? { ...column, label: nextLabel } : column))
  }
  function moveTo(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return
    const next = [...list]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    commit(next)
  }
  function removeCustom(key: string, label: string) {
    if (!key.startsWith('custom_')) return
    if (!window.confirm(`Kolom '${label}' verwijderen? Bestaande waarden blijven in de items bewaard, maar zijn niet meer zichtbaar.`)) return
    commit(list.filter(column => column.key !== key))
  }
  function add(col: ColumnDef)   { commit([...list, col]) }
  function addCustom() {
    const label = customLabel.trim()
    if (!label) return
    const slug = label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'kolom'
    let key = `custom_${slug}`
    let suffix = 2
    while (list.some(col => col.key === key)) key = `custom_${slug}_${suffix++}`
    const width = customType === 'date' ? 110 : customType === 'number' || customType === 'currency' ? 90 : customType === 'url' ? 130 : 160
    add({ key, label, type: customType, width })
    setCustomLabel('')
    setCustomType('text')
  }

  const usedKeys = new Set(list.map(c => c.key))
  const addable  = AVAILABLE_COLUMNS.filter(c => !usedKeys.has(c.key))

  return (
    <>
      {plus ? (
        <button ref={btnRef}
          onClick={() => { setOpen(open => !open); setAdding(true) }}
          title="Kolom toevoegen"
          aria-label="Kolom toevoegen"
          style={{
            width: '100%', height: '100%', minHeight: 28,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'none', border: 'none', cursor: 'pointer',
            color: open ? 'var(--text-primary)' : 'var(--text-muted)',
            fontSize: 16, lineHeight: 1, padding: 0,
          }}
          onMouseEnter={event => { event.currentTarget.style.color = 'var(--text-primary)' }}
          onMouseLeave={event => { event.currentTarget.style.color = open ? 'var(--text-primary)' : 'var(--text-muted)' }}>
          +
        </button>
      ) : (
      <button ref={btnRef} onClick={() => setOpen(o => !o)} className={open ? 'yoko-primary-button' : 'yoko-control-button'}
        title="Kolommen beheren en de volgorde van Status, Timeline en andere kolommen wijzigen"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 8,
          width: menu ? '100%' : undefined,
          padding: menu ? '9px 12px' : '9px 14px', borderRadius: menu ? 6 : 8,
          border: menu ? 'none' : '1px solid var(--border)', background: menu ? 'none' : 'var(--bg-card)',
          color: menu ? 'var(--text-primary)' : 'var(--text-muted)', fontSize: 14, cursor: 'pointer', outline: 'none',
          fontWeight: menu ? 500 : 400, textAlign: 'left',
        }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3"  y="4" width="5" height="16" rx="1" />
          <rect x="9.5" y="4" width="5" height="16" rx="1" />
          <rect x="16" y="4" width="5" height="16" rx="1" />
        </svg>
        Kolommen
      </button>
      )}
      {open && (
        <PortalDropdown anchor={btnRef} onClose={() => setOpen(false)}>
          <div style={{
            background: 'var(--bg-card)', border: '1px solid var(--border)',
            borderRadius: 12, padding: 14, width: 360, maxWidth: 'calc(100vw - 24px)', maxHeight: 'min(680px, calc(100vh - 32px))', overflowY: 'auto',
            boxShadow: '0 10px 36px rgba(0,0,0,0.4)',
          }}>
            {filterControl && <div style={{ margin: '-4px -4px 12px' }}>
              {filterControl}
              <div style={{ height: 1, background: 'var(--border-light)', margin: '7px 4px 0' }} />
            </div>}
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <strong style={{ fontSize: 14, color: 'var(--text-primary)' }}>Kolommen</strong>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{list.filter(column => !column.hidden).length} zichtbaar</span>
            </div>
            <p style={{ margin: '4px 0 11px', fontSize: 11.5, lineHeight: 1.4, color: 'var(--text-muted)' }}>
              Pas een naam aan of sleep een rij naar de gewenste plek. Wijzigingen verschijnen direct in de Agenda.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {list.map((c, idx) => (
                <div key={c.key} draggable
                  onDragStart={event => {
                    dragIndex.current = idx; setDraggingIndex(idx)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', c.key)
                  }}
                  onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropIndex(idx) }}
                  onDrop={event => {
                    event.preventDefault()
                    if (dragIndex.current !== null) moveTo(dragIndex.current, idx)
                    dragIndex.current = null; setDraggingIndex(null); setDropIndex(null)
                  }}
                  onDragEnd={() => { dragIndex.current = null; setDraggingIndex(null); setDropIndex(null) }}
                  style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8, minHeight: 36, padding: '5px 7px', borderRadius: 8, background: dropIndex === idx ? 'var(--accent-light)' : 'var(--overlay-faint)', opacity: draggingIndex === idx ? 0.42 : c.hidden ? 0.62 : 1, cursor: 'grab', boxShadow: dropIndex === idx ? 'inset 0 3px 0 var(--accent)' : 'none', transition: 'background 0.12s, opacity 0.12s, box-shadow 0.12s' }}>
                  <span aria-hidden title="Sleep om te verplaatsen" style={{ color: 'var(--text-muted)', fontSize: 16, letterSpacing: -2, padding: '2px 4px 2px 1px' }}>⠿</span>
                  <input key={`${c.key}:${c.label}`} defaultValue={c.label}
                    aria-label={`Naam van kolom ${c.label}`} title="Klik om de kolomnaam aan te passen"
                    draggable={false}
                    onPointerDown={event => event.stopPropagation()}
                    onDragStart={event => event.preventDefault()}
                    onBlur={event => {
                      const nextLabel = event.currentTarget.value.trim()
                      if (!nextLabel) { event.currentTarget.value = c.label; return }
                      renameColumn(c.key, nextLabel)
                    }}
                    onKeyDown={event => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') { event.currentTarget.value = c.label; event.currentTarget.blur() }
                    }}
                    style={{ flex: 1, minWidth: 0, padding: '5px 7px', borderRadius: 6, border: '1px solid transparent', background: 'transparent', color: c.hidden ? 'var(--text-muted)' : 'var(--text-secondary)', fontSize: 12.5, fontWeight: 650, outline: 'none', cursor: 'text' }}
                    onFocus={event => { event.currentTarget.style.borderColor = 'var(--border-light)'; event.currentTarget.style.background = 'var(--bg-base)' }}
                    onBlurCapture={event => { event.currentTarget.style.borderColor = 'transparent'; event.currentTarget.style.background = 'transparent' }} />
                  <button onClick={() => toggleVisible(c.key)}
                    title={c.hidden ? 'Kolom tonen' : 'Kolom verbergen'} aria-label={c.hidden ? `${c.label} tonen` : `${c.label} verbergen`}
                    style={{ background: c.hidden ? 'var(--bg-hover)' : color, border: 'none', cursor: 'pointer', color: c.hidden ? 'var(--text-muted)' : '#fff', padding: '5px 9px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, minWidth: 70 }}>
                    {c.hidden ? 'Verborgen' : 'Zichtbaar'}
                  </button>
                  {c.key.startsWith('custom_') && <button onClick={() => removeCustom(c.key, c.label)}
                    title={`${c.label} verwijderen`} aria-label={`${c.label} verwijderen`}
                    style={{ width: 27, height: 27, border: 'none', borderRadius: 6, background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 16, lineHeight: 1 }}>×</button>}
                </div>
              ))}
            </div>
            <button onClick={() => setAdding(value => !value)} aria-expanded={adding}
              style={{ width: '100%', marginTop: 10, padding: '9px 11px', border: 'none', borderRadius: 8, background: adding ? 'var(--accent-light)' : 'var(--bg-hover)', color: adding ? color : 'var(--text-secondary)', cursor: 'pointer', fontSize: 12.5, fontWeight: 750, textAlign: 'left' }}>
              {adding ? '− Sluit toevoegen' : '+ Kolom toevoegen'}
            </button>
            {adding && <div style={{ marginTop: 9, padding: 10, borderRadius: 9, background: 'var(--overlay-faint)' }}>
              {addable.length > 0 && <>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>Standaardkolom</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 11 }}>
                  {addable.map(c => <button key={c.key} onClick={() => add({ ...c, hidden: false })}
                    style={{ padding: '6px 9px', borderRadius: 7, border: 'none', background: 'var(--bg-hover)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 11, fontWeight: 650 }}>+ {c.label}</button>)}
                </div>
              </>}
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>Eigen kolom</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 92px auto', gap: 6 }}>
                <input value={customLabel} onChange={event => setCustomLabel(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Enter') addCustom() }} placeholder="Naam van kolom…"
                  style={{ minWidth: 0, padding: '8px 9px', borderRadius: 7, border: '1px solid var(--border-light)', background: 'var(--bg-base)', color: 'var(--text-primary)', fontSize: 12, outline: 'none' }} />
                <select value={customType} onChange={event => setCustomType(event.target.value as ColumnType)}
                  style={{ padding: '8px 7px', borderRadius: 7, border: '1px solid var(--border-light)', background: 'var(--bg-base)', color: 'var(--text-primary)', fontSize: 11 }}>
                  <option value="text">Tekst</option><option value="number">Getal</option><option value="date">Datum</option><option value="url">Link</option><option value="currency">Bedrag</option>
                </select>
                <button onClick={addCustom} disabled={!customLabel.trim()} title="Eigen kolom toevoegen"
                  style={{ padding: '6px 11px', borderRadius: 7, border: 'none', background: color, color: '#fff', fontSize: 13, fontWeight: 800, cursor: customLabel.trim() ? 'pointer' : 'not-allowed', opacity: customLabel.trim() ? 1 : 0.45 }}>Voeg toe</button>
              </div>
            </div>}
          </div>
        </PortalDropdown>
      )}
    </>
  )
}

// ─── Periode-filter knop ─ chic pill die RangeCalendar opent ─────────────────
function PeriodFilterButton({ from, until, color, onChange, menu = false }: {
  from: string; until: string; color: string
  onChange: (from: string | null, until: string | null) => void
  menu?: boolean
}) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const hasAny = !!(from || until)

  const label = (() => {
    if (!hasAny) return 'Periode'
    if (from && until) return fmtRange(from, until)
    if (from)          return `vanaf ${fmtDate(from)}`
    return `tot ${fmtDate(until)}`
  })()

  return (
    <>
      <button ref={btnRef} onClick={() => setOpen(o => !o)} className={hasAny || open ? 'yoko-primary-button' : 'yoko-control-button'}
        title="Filter op periode (overlap met timeline)"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 8,
          width: menu ? '100%' : undefined,
          padding: menu ? '9px 12px' : '9px 14px', borderRadius: menu ? 6 : 8,
          border: menu ? 'none' : hasAny ? `1px solid ${color}66` : '1px solid var(--border)',
          background: menu ? (hasAny ? color + '18' : 'none') : hasAny ? color + '18' : 'var(--bg-card)',
          color: hasAny ? 'var(--text-primary)' : 'var(--text-muted)',
          fontSize: 14, cursor: 'pointer', outline: 'none', fontWeight: hasAny ? 600 : menu ? 500 : 400,
          textAlign: 'left',
        }}>
        <span aria-hidden style={{ display: 'inline-flex' }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <line x1="16" y1="3" x2="16" y2="7" />
            <line x1="8" y1="3" x2="8" y2="7" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
        </span>
        <span>{label}</span>
      </button>
      {open && (
        <PortalDropdown anchor={btnRef} onClose={() => setOpen(false)}>
          <RangeCalendar
            startDate={from || null} endDate={until || null} color={color}
            onChange={(s, e) => onChange(s, e)}
          />
        </PortalDropdown>
      )}
    </>
  )
}

type AgendaFilter = {
  id: string
  key: string
  type: ColumnType | 'item'
  value: string
  value2?: string
}

function filterFieldLabel(filter: AgendaFilter, columns: ColumnDef[]): string {
  if (filter.key === '__item') return 'Item'
  return columns.find(column => column.key === filter.key)?.label ?? filter.key
}

function filterValueLabel(filter: AgendaFilter): string {
  if (filter.type === 'owners') {
    return teamData.members.find(member => member.id === filter.value)?.name ?? filter.value
  }
  if (filter.type === 'daterange' || filter.type === 'date') {
    if (filter.value && filter.value2) return fmtRange(filter.value, filter.value2)
    if (filter.value) return `vanaf ${fmtDate(filter.value)}`
    return `tot ${fmtDate(filter.value2)}`
  }
  if (filter.type === 'number' || filter.type === 'currency') {
    return filter.value2 ? `${filter.value} – ${filter.value2}` : `min. ${filter.value}`
  }
  return filter.value
}

function AgendaFilterButton({ columns, owners, filters, onChange, color, menu = false }: {
  columns: ColumnDef[]
  owners: string[]
  filters: AgendaFilter[]
  onChange: (filters: AgendaFilter[]) => void
  color: string
  menu?: boolean
}) {
  const fields = useMemo(() => [
    { key: '__item', label: 'Item', type: 'item' as const },
    ...columns.map(column => ({ key: column.key, label: column.label, type: column.type })),
  ], [columns])
  const [open, setOpen] = useState(false)
  const [fieldKey, setFieldKey] = useState(fields[0]?.key ?? '__item')
  const [value, setValue] = useState('')
  const [value2, setValue2] = useState('')
  const btnRef = useRef<HTMLButtonElement>(null)
  const field = fields.find(candidate => candidate.key === fieldKey) ?? fields[0]

  useEffect(() => {
    if (!fields.some(candidate => candidate.key === fieldKey)) setFieldKey(fields[0]?.key ?? '__item')
  }, [fieldKey, fields])

  function resetForField(nextKey: string) {
    setFieldKey(nextKey)
    setValue('')
    setValue2('')
  }

  function addFilter() {
    if (!field || (!value && !value2)) return
    onChange([...filters, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      key: field.key,
      type: field.type,
      value,
      ...(value2 ? { value2 } : {}),
    }])
    setValue('')
    setValue2('')
    setOpen(false)
  }

  const inputStyle: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box', border: '1px solid var(--border)', borderRadius: 7,
    background: 'var(--bg-base)', color: 'var(--text-primary)', padding: '9px 10px', fontSize: 13,
  }

  return (
    <>
      <button ref={btnRef} type="button" onClick={() => setOpen(current => !current)}
        className={open ? 'yoko-primary-button' : 'yoko-control-button'}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 7, width: menu ? '100%' : undefined,
          padding: menu ? '9px 12px' : '9px 14px', borderRadius: menu ? 6 : 8,
          border: menu ? 'none' : '1px solid var(--border)', background: menu ? 'none' : 'var(--bg-card)',
          color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 14, fontWeight: menu ? 500 : 600,
          textAlign: 'left',
        }}>
        <span aria-hidden style={{ fontSize: 17, lineHeight: 1 }}>＋</span> Filter
      </button>
      {open && (
        <PortalDropdown anchor={btnRef} onClose={() => setOpen(false)}>
          <div style={{ width: 300, padding: 12, borderRadius: 10, background: 'var(--bg-card)', border: '1px solid var(--border)', boxShadow: '0 12px 34px rgba(0,0,0,.28)' }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 8 }}>
              Nieuw filter
            </div>
            <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 5 }}>Kolom</label>
            <select value={fieldKey} onChange={event => resetForField(event.target.value)} style={{ ...inputStyle, marginBottom: 10 }}>
              {fields.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
            </select>

            {field?.type === 'owners' ? (
              <select value={value} onChange={event => setValue(event.target.value)} style={inputStyle}>
                <option value="">Kies persoon…</option>
                {owners.map(id => {
                  const member = teamData.members.find(candidate => candidate.id === id)
                  return member ? <option key={id} value={id}>{member.name}</option> : null
                })}
              </select>
            ) : field?.type === 'status' ? (
              <select value={value} onChange={event => setValue(event.target.value)} style={inputStyle}>
                <option value="">Kies status…</option>
                {STATUS_OPTIONS.filter(option => option.label).map(option => <option key={option.label} value={option.label}>{option.label}</option>)}
              </select>
            ) : field?.type === 'date' || field?.type === 'daterange' ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div><label style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Vanaf</label><DatumVeld value={value} ariaLabel="Vanaf" onChange={v => setValue(v ?? '')} style={inputStyle} /></div>
                <div><label style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Tot</label><DatumVeld value={value2} ariaLabel="Tot" onChange={v => setValue2(v ?? '')} style={inputStyle} /></div>
              </div>
            ) : field?.type === 'number' || field?.type === 'currency' ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div><label style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Minimaal</label><input type="number" value={value} onChange={event => setValue(event.target.value)} style={inputStyle} /></div>
                <div><label style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Maximaal</label><input type="number" value={value2} onChange={event => setValue2(event.target.value)} style={inputStyle} /></div>
              </div>
            ) : (
              <input autoFocus value={value} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') addFilter() }} placeholder="Bevat…" style={inputStyle} />
            )}

            <button type="button" disabled={!value && !value2} onClick={addFilter}
              style={{ width: '100%', marginTop: 12, padding: '9px 12px', border: 0, borderRadius: 7, background: color, color: '#fff', fontSize: 13, fontWeight: 800, cursor: value || value2 ? 'pointer' : 'default', opacity: value || value2 ? 1 : .45 }}>
              Filter toevoegen
            </button>
          </div>
        </PortalDropdown>
      )}
    </>
  )
}

// ─── BoardTable (hoofd component) ─────────────────────────────────────────────
type BoardTableProps = {
  boardId: string
  title: string; emoji: string; color: string
  columns: ColumnDef[]; groups: BoardGroup[]
  onChange: (groups: BoardGroup[]) => void
  onRenameTitle?: (label: string) => void
}

export default function BoardTable({ boardId, title, emoji, color, columns, groups, onChange: rawOnChange, onRenameTitle }: BoardTableProps) {
  // Deadline is essentieel voor Nederland: de masterplanning gebruikt dit
  // veld voor de overdracht naar AD. Herstel hem ook in bestaande layouts
  // waarin de kolom eerder per ongeluk is verdwenen.
  const columnsWithRequiredDeadline = boardId === 'nederland' && !columns.some(column => column.key === 'deadline')
    ? (() => {
        const next = [...columns]
        const timelineIndex = next.findIndex(column => column.key === 'timeline')
        next.splice(timelineIndex >= 0 ? timelineIndex + 1 : next.length, 0,
          { key: 'deadline', label: 'Deadline', type: 'date', width: 105 })
        return next
      })()
    : columns
  const completeColumns = completeColumnLayout(columnsWithRequiredDeadline)
  const dataColumns = completeColumns.filter(column => !isPersonalColumn(column.key) && !column.hidden)
  useEffect(() => {
    if (columnsWithRequiredDeadline !== columns || columns.some(column => isPersonalColumn(column.key) || column.key === '__personalTimeline')) {
      void setBoardColumns(boardId, completeColumnLayout(columnsWithRequiredDeadline))
    }
  }, [boardId, columns])
  function moveColumn(sourceKey: string, targetKey: string, side: 'before' | 'after') {
    const stored = getBoards().find(board => board.id === boardId)?.columns ?? completeColumns
    const next = completeColumnLayout(stored)
    const sourceIndex = next.findIndex(column => column.key === sourceKey)
    if (sourceIndex < 0 || sourceKey === targetKey) return
    const [moved] = next.splice(sourceIndex, 1)
    const targetIndex = next.findIndex(column => column.key === targetKey)
    if (targetIndex < 0) return
    next.splice(targetIndex + (side === 'after' ? 1 : 0), 0, moved)
    void setBoardColumns(boardId, next)
  }
  const [openRequest, setOpenRequest] = useState<OpenItemRequest | null>(null)
  const omdenkenRepairRunning = useRef(false)
  useEffect(() => {
    const readUrl = () => {
      const params = new URLSearchParams(window.location.search)
      const id = params.get('drawer')
      if (id) setOpenRequest({ id, subitemId: params.get('subitem') ?? undefined })
    }
    const openFromNotification = (event: Event) => {
      const detail = (event as CustomEvent<{ board: string; id: string; subitemId?: string }>).detail
      if (detail?.board === boardId) setOpenRequest({ id: detail.id, subitemId: detail.subitemId })
    }
    readUrl()
    window.addEventListener('popstate', readUrl)
    window.addEventListener('yoko-open-item', openFromNotification)
    return () => { window.removeEventListener('popstate', readUrl); window.removeEventListener('yoko-open-item', openFromNotification) }
  }, [boardId])
  const storageKey = `board-col-widths-${title}`
  // DEDUPE VERWIJDERD — de name+dates+uren matching was te agressief en
  // gooide rechtmatige top-level items weg (Gerolsteiner etc) wanneer
  // er ergens 'n subitem met dezelfde data bestond. Geen autodedupe meer.
  const onChange = (next: BoardGroup[]) => rawOnChange(autoMoveDoneItems(next))
  const { profile } = useProfile()
  const { pushUndo } = useUndo()
  useEffect(() => { setCurrentActor(profile?.memberId ?? null) }, [profile?.memberId])

  // Herstel bestaande verkeerd-geroute Omdenken-items ook direct via de
  // bewezen cross-board move. Dit is een vangnet naast de servermigratie:
  // de Supabase-update wordt eerst bevestigd en pas daarna worden bron- en
  // doelcache samen aangepast, zodat een item nooit op beide borden blijft.
  useEffect(() => {
    if (boardId !== 'yoko' || omdenkenRepairRunning.current) return
    if (typeof window === 'undefined' || window.location.pathname.startsWith('/demo')) return
    const matches = groups.flatMap(group => group.items)
      .filter(item => /omdenken/i.test(item.name ?? ''))
    if (matches.length === 0) return

    omdenkenRepairRunning.current = true
    void (async () => {
      const routed = await routeOmdenkenNow()
      if (!routed.ok) {
        window.dispatchEvent(new CustomEvent('yoko-push-failed', {
          detail: { boardName: 'yoko', message: `Omdenken-verplaatsing mislukt: ${routed.error ?? 'onbekende fout'}` },
        }))
        // De service-route kan door een ontbrekende serversecret falen,
        // terwijl de ingelogde gebruiker wél schrijfrechten heeft. Ga dan
        // door met de bestaande, bevestigde client-move; die verplaatst
        // dezelfde database-row en kan dus geen kopie achterlaten.
      }

      let moved = 0
      for (const item of matches) {
        const result = await moveItemToBoard(item.id, 'yoko', 'omdenken', { yoko: groups })
        if (result.ok) moved++
        else {
          window.dispatchEvent(new CustomEvent('yoko-push-failed', {
            detail: { boardName: 'yoko', message: result.message ?? `'${item.name}' kon niet worden verplaatst.` },
          }))
        }
      }
      if (moved > 0) {
        await Promise.all([pullBoardFromRemote('yoko'), pullBoardFromRemote('omdenken')])
      }
      omdenkenRepairRunning.current = false
    })()
  }, [boardId, groups])

  // Bij elke board-mount: hard-delete álle 'Nieuw item'-placeholder-rijen
  // in Supabase. Bypassed alle race-conditions tussen push/pull/soft-
  // delete door direct in de DB op naam te matchen. Eénmalig per mount.
  // inProgressNewItems beschermt net-aangemaakte rijen.
  useEffect(() => {
    purgeNieuwItemPlaceholders(boardId).then(deleted => {
      if (deleted > 0) {
        // Pull verse staat zodat de UI 't ook ziet — anders blijft de
        // gefilterde-maar-niet-geverifieerde localStorage even staan.
        pullBoardFromRemote(boardId).catch(() => {})
      }
    })
  }, [boardId])

  // Focus-from-link: een planning-popup of #item-mention kan linken naar
  // `?focus=<itemId>`. Klap de groep open als-ie dicht zit, scroll naar
  // de rij, en flash 'em zodat je oog er heen wordt getrokken.
  // window.location.search ipv useSearchParams() — zie import-blok hierboven.
  // Lijst of Tijdlijn. Per agenda onthouden: je kijkt naar de ene agenda
  // vaak als lijst en naar de andere liever over de tijd.
  const weergaveKey = `yoko-board-weergave-${boardId}`
  const [weergave, setWeergaveRaw] = useState<'lijst' | 'tijdlijn'>('lijst')
  useEffect(() => {
    try {
      const bewaard = localStorage.getItem(weergaveKey)
      if (bewaard === 'tijdlijn' || bewaard === 'lijst') setWeergaveRaw(bewaard)
    } catch {}
  }, [weergaveKey])
  function setWeergave(next: 'lijst' | 'tijdlijn') {
    setWeergaveRaw(next)
    try { localStorage.setItem(weergaveKey, next) } catch {}
  }

  const [focusId, setFocusId] = useState<string | null>(null)
  useEffect(() => {
    function read() {
      if (typeof window === 'undefined') return null
      return new URLSearchParams(window.location.search).get('focus')
    }
    setFocusId(read())
    const onNav = () => setFocusId(read())
    window.addEventListener('popstate', onNav)
    return () => window.removeEventListener('popstate', onNav)
  }, [])
  const lastFocusedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusId || lastFocusedRef.current === focusId) return
    const targetGroup = groups.find(g => g.items.some(i => i.id === focusId))
    if (!targetGroup) return  // item bestaat nog niet (of staat in een ander bord)
    lastFocusedRef.current = focusId
    if (targetGroup.collapsed) {
      rawOnChange(groups.map(g => g.id === targetGroup.id ? { ...g, collapsed: false } : g))
    }
    // Wacht twee frames zodat de eventueel-uitgeklapte groep gerenderd is.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(focusId)}"]`)
      if (!el) return
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('yoko-focus-flash')
      setTimeout(() => el.classList.remove('yoko-focus-flash'), 2400)
    }))
  // We willen alleen reageren op focusId-wijzigingen, niet op groups-changes
  // die anders een retrigger zouden veroorzaken na het uitklappen.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId])

  function initWidths(): Record<string, number> {
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null
      if (saved) return JSON.parse(saved)
    } catch { /* ignore */ }
    return Object.fromEntries(completeColumns.map(c => [c.key, c.width]))
  }

  const [colWidths,     setColWidths]    = useState<Record<string, number>>(initWidths)
  // Subitem-tabel mag z'n eigen kolombreedtes hebben — anders bewegen
  // parent-items mee wanneer de gebruiker een subitem-kolom smaller maakt.
  const subStorageKey = `board-sub-col-widths-${title}`
  function initSubWidths(): Record<string, number> {
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem(subStorageKey) : null
      if (saved) return JSON.parse(saved)
    } catch {}
    return {}
  }
  const [subColWidths,  setSubColWidths] = useState<Record<string, number>>(initSubWidths)
  useEffect(() => {
    if (typeof window === 'undefined') return
    try { localStorage.setItem(subStorageKey, JSON.stringify(subColWidths)) } catch {}
  }, [subStorageKey, subColWidths])
  const [search,        setSearch]       = useState('')
  const agendaFiltersKey = `yoko:agendaFilters:${boardId}`
  const [agendaFilters, setAgendaFilters] = useState<AgendaFilter[]>(() => {
    if (typeof window === 'undefined') return []
    try {
      const raw = window.localStorage.getItem(`yoko:agendaFilters:${boardId}`)
      return raw ? JSON.parse(raw) as AgendaFilter[] : []
    } catch { return [] }
  })
  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      if (agendaFilters.length > 0) window.localStorage.setItem(agendaFiltersKey, JSON.stringify(agendaFilters))
      else window.localStorage.removeItem(agendaFiltersKey)
    } catch {}
  }, [agendaFilters, agendaFiltersKey])
  // Periode-filter blijft persistent per bord in localStorage zodat
  // de gebruiker bij terugkeer niet opnieuw datums hoeft te tikken.
  const periodKey = `yoko:periodFilter:${boardId}`
  const [filterFrom,    setFilterFrom]   = useState('')  // YYYY-MM-DD
  const [filterUntil,   setFilterUntil]  = useState('')
  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const raw = window.localStorage.getItem(periodKey)
      if (!raw) return
      const parsed = JSON.parse(raw) as { from?: string; until?: string }
      if (parsed.from)  setFilterFrom(parsed.from)
      if (parsed.until) setFilterUntil(parsed.until)
    } catch {}
  }, [periodKey])
  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      if (filterFrom || filterUntil) {
        window.localStorage.setItem(periodKey, JSON.stringify({ from: filterFrom, until: filterUntil }))
      } else {
        window.localStorage.removeItem(periodKey)
      }
    } catch {}
    if (filterFrom && filterUntil) pushRecentPeriod(filterFrom, filterUntil)
  }, [periodKey, filterFrom, filterUntil])
  const [editingTitle,  setEditingTitle] = useState(false)
  const [selectedIds,   setSelectedIds]  = useState<Set<string>>(new Set())
  // Default sort: timeline-asc — items met vroegste startdatum komen
  // boven, zodat je in één oogopslag ziet wat eerst aan de beurt is.
  // Klik op een kolom-header overschrijft dit.
  const [sortBy,        setSortBy]       = useState<{ key: string; dir: 'asc' | 'desc' } | null>({ key: 'timeline', dir: 'asc' })
  const [reorderMode,   setReorderMode]  = useState(false)
  // Visuele feedback bij groep-drag: welke groep wordt nu over-gehoverd,
  // en aan welke kant (boven/onder) zou de gesleepte groep landen?
  // Wordt door de drop-handler weer leeggemaakt.
  const [groupDrop,     setGroupDrop]    = useState<{ groupId: string; side: 'before' | 'after' } | null>(null)
  const [groupDragging, setGroupDragging] = useState<string | null>(null)
  useEffect(() => {
    function onStart(e: Event) {
      const detail = (e as CustomEvent<{ groupId: string }>).detail
      setGroupDragging(detail?.groupId ?? null)
    }
    function onEnd() { setGroupDragging(null); setGroupDrop(null) }
    window.addEventListener('yoko-group-drag-start', onStart)
    window.addEventListener('yoko-group-drag-end',   onEnd)
    return () => {
      window.removeEventListener('yoko-group-drag-start', onStart)
      window.removeEventListener('yoko-group-drag-end',   onEnd)
    }
  }, [])
  const [titleDraft,    setTitleDraft]   = useState(title)
  const [dedupOpen,     setDedupOpen]    = useState(false)
  const [activityOpen,  setActivityOpen] = useState(false)
  const [trashOpen,     setTrashOpen]    = useState(false)
  const [recoveryOpen,  setRecoveryOpen] = useState(false)
  const [mobileBoardCreateOpen, setMobileBoardCreateOpen] = useState(false)

  function resizeCol(key: string, newWidth: number) {
    const updated = { ...colWidths, [key]: Math.max(60, newWidth) }
    setColWidths(updated)
    try { localStorage.setItem(storageKey, JSON.stringify(updated)) } catch { /* ignore */ }
  }

  // De planner schrijft zelf niets: hij levert een item af dat hier op
  // dezelfde manier op het bord komt als een item dat je met de hand
  // maakt, inclusief sync en regel in de geschiedenis.
  const [aiOpen, setAiOpen] = useState(false)
  // Vanuit welke groep het venster is geopend; die staat dan voorgekozen.
  const [planGroupId, setPlanGroupId] = useState<string | null>(null)
  function maakAiItem(groupId: string, item: BoardItem) {
    onChange(groups.map(groep => groep.id === groupId
      ? { ...groep, items: [...groep.items, item] }
      : groep))
    void logItemCreated(item.id, item.name, boardId, item.auditActor === 'chatgpt'
      ? { actorName: 'ChatGPT', actorType: 'ai', source: 'item-planner' }
      : undefined)
  }

  function addGroup() {
    // Append aan het einde — saveBoard schrijft position = array-index,
    // dus de nieuwe groep krijgt de hoogste position en verschijnt
    // onderaan na de eerstvolgende pull. Voorkomt dat 'ie bovenaan
    // landt en bestaande groepen overschaduwt.
    onChange([...groups, { id: Date.now().toString(), name: 'Nieuwe groep', color, collapsed: false, items: [] }])
  }

  function createMobileBoardItem(values: MobileCreateValues) {
    const targetGroupId = values.groupId ?? groups[0]?.id
    if (!targetGroupId) return
    const newId = Date.now().toString()
    onChange(groups.map(group => group.id === targetGroupId ? {
      ...group,
      collapsed: false,
      items: [...group.items, {
        id: newId, name: values.name, ownerIds: values.ownerIds, status: values.status,
        startDate: values.startDate, endDate: values.endDate, deadline: values.deadline,
        estHours: values.estHours, dagen: Math.round(values.estHours / 8 * 10) / 10,
        ...(values.notes ? { notes: values.notes } : {}),
      }],
    } : group))
    setMobileBoardCreateOpen(false)
  }

  const hasFilter = !!(search || agendaFilters.length || filterFrom || filterUntil)

  const filteredGroups = useMemo(() => {
    if (!hasFilter) return groups
    const from = filterFrom ? new Date(filterFrom).getTime() : null
    const until = filterUntil ? new Date(filterUntil).getTime() + 86400000 - 1 : null
    const overlapsRange = (s: string | null | undefined, e: string | null | undefined) => {
      // Items zonder datum laten we altijd door 't periode-filter heen
      // glippen — anders verdwijnen net-aangemaakte items ('Voeg item
      // toe' geeft geen datum mee) meteen uit beeld en lijkt 't alsof
      // toevoegen niet werkt.
      if (!s) return true
      const ms = new Date(s).getTime()
      const me = e ? new Date(e).getTime() + 86400000 - 1 : ms + 86400000 - 1
      if (from  !== null && me < from)  return false
      if (until !== null && ms > until) return false
      return true
    }
    // Pro-rate de estHours van een item/subitem naar het deel van zijn span
    // dat binnen [from, until] valt. 20u over 58 dagen, filter 24 dagen
    // overlappend → 8.3u. Bij ontbrekende datums of geen filter blijft het
    // origineel staan.
    const prorate = (hours: number, startISO: string | null | undefined, endISO: string | null | undefined): number => {
      if (from === null && until === null) return hours
      if (!startISO) return hours
      const span = daysInclusive(startISO, endISO)
      if (span === 0) return hours
      const overlap = overlapDays(startISO, endISO, from, until)
      if (overlap === 0) return 0
      return Math.round(hours * (overlap / span) * 10) / 10
    }
    return groups.map(g => ({
      ...g,
      items: g.items
        .filter(item => {
          if (item.id === openRequest?.id) return true
          if (search && !item.name.toLowerCase().includes(search.toLowerCase())) return false
          for (const filter of agendaFilters) {
            if (filter.type === 'owners') {
              const owners = new Set([...(item.ownerIds ?? []), ...(item.subitems ?? []).flatMap(sub => sub.ownerIds ?? [])])
              if (!owners.has(filter.value)) return false
              continue
            }
            if (filter.type === 'status') {
              const statuses = [item.status, ...(item.subitems ?? []).map(sub => sub.status)]
              if (!statuses.includes(filter.value)) return false
              continue
            }
            if (filter.type === 'daterange' || filter.type === 'date') {
              const rangeFrom = filter.value ? new Date(filter.value).getTime() : null
              const rangeUntil = filter.value2 ? new Date(filter.value2).getTime() + 86400000 - 1 : null
              if (filter.key === 'timeline') {
                if (!boardItemMatchesPeriod(item, { from: rangeFrom, until: rangeUntil })) return false
              } else {
                const rawDate = item[filter.key]
                if (typeof rawDate !== 'string' || !rawDate) return false
                const timestamp = new Date(rawDate).getTime()
                if ((rangeFrom !== null && timestamp < rangeFrom) || (rangeUntil !== null && timestamp > rangeUntil)) return false
              }
              continue
            }
            if (filter.type === 'number' || filter.type === 'currency') {
              const numberValue = Number(item[filter.key])
              if (!Number.isFinite(numberValue)) return false
              if (filter.value && numberValue < Number(filter.value)) return false
              if (filter.value2 && numberValue > Number(filter.value2)) return false
              continue
            }
            const rawValue = filter.key === '__item' ? item.name : item[filter.key]
            const needle = filter.value.trim().toLocaleLowerCase('nl')
            if (!String(rawValue ?? '').toLocaleLowerCase('nl').includes(needle)) return false
          }
          // Periode-filter: item moet OVERLAPPEN met de gekozen range.
          // Subitems tellen ook mee — een parent zonder eigen datum maar met
          // subitems in maart hoort óók in het maart-filter te verschijnen.
          if (from !== null || until !== null) {
            if (!boardItemMatchesPeriod(item, { from, until })) return false
          }
          return true
        })
        .map(item => {
          if (from === null && until === null) return item
          // Pro-rate: bij actief periode-filter schalen we uren naar
          // het deel dat ECHT in de range valt. Display (cel + Som +
          // Totaal) toont de eerlijk-verdeelde uren; bewerken werkt
          // tegen de ECHTE estHours via __originalEstHours.
          if (item.subitems && item.subitems.length > 0) {
            const visible = item.subitems.filter(s => overlapsRange(s.startDate, s.endDate))
            const subs = visible.length > 0 ? visible : item.subitems
            const prorated = subs.map(s => {
              const orig = Number(s.estHours) || 0
              return {
                ...s,
                estHours: prorate(orig, s.startDate, s.endDate),
                __originalEstHours: orig,
              }
            })
            const ownOrig = Number(item.estHours) || 0
            const ownPro  = prorate(ownOrig, item.startDate, item.endDate)
            return {
              ...item,
              subitems: prorated,
              estHours: ownPro,
              __originalEstHours: ownOrig,
              __prorated: true,
            } as BoardItem
          }
          // Top-level zonder subs: zelfde aanpak.
          const newHours = prorate(Number(item.estHours) || 0, item.startDate, item.endDate)
          let proOwnerHours = item.ownerHours
          if (item.ownerHours && Object.keys(item.ownerHours).length > 0) {
            const oldHours = Number(item.estHours) || 0
            if (oldHours > 0) {
              const factor = newHours / oldHours
              const scaled: Record<string, number> = {}
              for (const [k, v] of Object.entries(item.ownerHours)) {
                scaled[k] = Math.round((Number(v) || 0) * factor * 10) / 10
              }
              proOwnerHours = scaled
            }
          }
          return {
            ...item,
            estHours: newHours,
            ownerHours: proOwnerHours,
            __originalEstHours: Number(item.estHours) || 0,
            __prorated: true,
          } as BoardItem
        }),
    })).filter(g => {
      if (g.items.length > 0) return true
      // De Google-bucket is vaste bordstructuur, geen zoekresultaat. Laat
      // de kop daarom ook bij 0 matches staan; anders lijkt het alsof de
      // hele groep door sync/realtime verdwenen is zodra een periode-,
      // owner- of zoekfilter geen meeting overlaat.
      const name = (g.name ?? '').toLowerCase().trim()
      return name === 'meetings & doorlopend'
        || name === 'meetings en doorlopend'
        || name === 'meetings'
        || name === 'doorlopend'
    })
  }, [groups, search, agendaFilters, filterFrom, filterUntil, hasFilter, openRequest])

  const ownerItemCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of groups) {
      for (const item of group.items) {
        // Een persoon telt één keer per item, ook als die daarnaast op
        // meerdere subitems staat. Subitem-only eigenaren moeten eveneens
        // met hun avatar op dit bord kunnen filteren.
        const owners = new Set([
          ...(item.ownerIds ?? []),
          ...(item.subitems ?? []).flatMap(sub => sub.ownerIds ?? []),
        ])
        for (const id of owners) counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    }
    return counts
  }, [groups])
  const ownerUsage = useMemo(() => Object.fromEntries(ownerItemCounts), [ownerItemCounts])

  // Quick-filter chips & dropdown tonen iedereen die in team.json zit —
  // niet alleen @studioyoko.nl-medewerkers. Freelancers (Fokke, Marcus,
  // Marieke etc.) horen er ook bij als ze owner van een item zijn. Wat
  // we wél uitsluiten: 'unassigned' en gcal-contactpersonen die niet in
  // team.json staan (die zouden de chip-rij vol-pollutten).
  const yokoOwners = useMemo(() => {
    return [...ownerItemCounts.keys()].filter(id => {
      if (!id || id === 'unassigned') return false
      return teamData.members.some(t => t.id === id)
    })
  }, [ownerItemCounts])

  const isMobile = useIsMobile()
  const [moreOpen, setMoreOpen] = useState(false)
  const moreBtnRef = useRef<HTMLButtonElement>(null)

  // Un-nest een subitem terug naar een top-level item in de gekozen groep.
  // Subitem verdwijnt uit z'n parent.subitems en verschijnt als nieuw
  // BoardItem onderaan de doel-groep.
  // Verhuis een subitem van de ene parent naar een andere parent. Beide
  // parents kunnen in verschillende groepen zitten. Geen top-level rij
  // wordt aangeraakt.
  function reparentSubitem(subitemId: string, fromParentId: string, fromGroupId: string, toParentId: string) {
    if (fromParentId === toParentId) return
    const fromGroup = groups.find(g => g.id === fromGroupId)
    const parent    = fromGroup?.items.find(i => i.id === fromParentId)
    const sub       = parent?.subitems?.find(s => s.id === subitemId)
    if (!parent || !sub) return
    // Verslepen is makkelijk mis te klikken. Met een snapshot vooraf is
    // één klik genoeg om het terug te zetten.
    const snapshot = groups
    const doel = groups.flatMap(g => g.items).find(i => i.id === toParentId)
    const doelNaam = doel?.name ?? 'item'
    // Heeft het doel dit subitem al, dan zou de verplaatsing 'm bij de bron
    // weghalen en bij het doel niets toevoegen — netto verdwenen. Niets doen.
    if ((doel?.subitems ?? []).some(existing => existing.id === sub.id)) return
    const movedSub = sub.source === 'google' ? { ...sub, googlePlacementLocked: true } : sub
    const seriesId = sub.source === 'google' ? sub.sourceItemId : undefined
    onChange(groups.map(g => {
      const items = g.items.map(i => {
        if (i.id === fromParentId) {
          const currentSeries = Array.isArray(i.googleMeetingSeriesIds) ? i.googleMeetingSeriesIds.filter((id): id is string => typeof id === 'string') : []
          return {
            ...i,
            subitems: (i.subitems ?? []).filter(s => s.id !== subitemId),
            ...(seriesId ? { googleMeetingSeriesIds: currentSeries.filter(id => id !== seriesId) } : {}),
          }
        }
        if (i.id === toParentId) {
          const already = (i.subitems ?? []).some(s => s.id === sub.id)
          if (already) return i
          const currentSeries = Array.isArray(i.googleMeetingSeriesIds) ? i.googleMeetingSeriesIds.filter((id): id is string => typeof id === 'string') : []
          return {
            ...i,
            subitems: [...(i.subitems ?? []), movedSub],
            ...(seriesId ? { googleMeetingSeriesIds: [...new Set([...currentSeries, seriesId])] } : {}),
          }
        }
        return i
      })
      return { ...g, items }
    }))
    pushUndo(boardUndo(boardId, snapshot), `'${sub.name || 'Subitem'}' verplaatst naar '${doelNaam}'`)
  }

  async function unnestSubitemHere(subitemId: string, parentItemId: string, fromGroupId: string, toGroupId: string) {
    const fromGroup = groups.find(g => g.id === fromGroupId)
    const parent    = fromGroup?.items.find(i => i.id === parentItemId)
    const sub       = parent?.subitems?.find(s => s.id === subitemId)
    if (!fromGroup || !parent || !sub) return
    const snapshot = groups
    // Begin bij álle velden van het subitem en overschrijf daarna alleen
    // wat een top-level item anders doet. Eerder stond hier een vaste
    // lijst velden, waardoor uitnesten stilletjes de deadline, echt
    // gewerkte uren en de waarden van je eigen kolommen weggooide.
    const { nestedSource: _nested, sourceItemId: _bron, ...subVelden } = sub as SubItem & Record<string, unknown>
    const promoted: BoardItem = {
      ...subVelden,
      id:         sub.source === 'google' && sub.sourceItemId ? sub.sourceItemId : sub.id,
      name:       sub.name,
      ownerIds:   sub.ownerIds ?? [],
      status:     sub.status ?? '',
      startDate:  sub.startDate ?? null,
      endDate:    sub.endDate ?? null,
      deadline:   sub.deadline ?? null,
      estHours:   sub.nestedSource?.estHours ?? (Number(sub.estHours) || 0),
      dagen:      0,
      subitems:   sub.nestedSource?.subitems?.map(child => ({ ...child })),
      startTime:  (sub as { startTime?: string | null }).startTime ?? null,
      endTime:    (sub as { endTime?:   string | null }).endTime   ?? null,
      source:     sub.source,
      externalLink: sub.externalLink ?? undefined,
      meetLink:   sub.meetLink ?? null,
      ownerHours: sub.ownerHours,
      ownerIdsLocked: sub.ownerIdsLocked,
      googleParticipantIds: sub.googleParticipantIds,
      googleCalendarMemberIds: sub.googleCalendarMemberIds,
      ...(sub.source === 'google' ? { googlePlacementLocked: true } : {}),
    } as BoardItem
    if (sub.source === 'google') {
      const persisted = await persistGoogleSubitemPromotion(
        boardId, parentItemId, toGroupId, subitemId, promoted, sub.sourceItemId,
      )
      if (!persisted) {
        window.alert('Google-meeting terugplaatsen is niet opgeslagen. Er is niets verwijderd; probeer het opnieuw.')
        return
      }
    }
    onChange(groups.map(g => {
      // BELANGRIJK: een groep kan tegelijk de bron-groep én de doel-groep
      // zijn (subitem in dezelfde groep terugplaatsen). Daarom apply'en we
      // beide transformaties cumulatief op dezelfde `next`-kopie ipv te
      // early-returnen — anders verdwijnt 't item bij same-group unnest.
      let next = g
      if (g.id === fromGroupId) {
        next = {
          ...next,
          items: next.items.map(i =>
            i.id === parentItemId
              ? {
                  ...i,
                  subitems: (i.subitems ?? []).filter(s => s.id !== subitemId),
                  ...(sub.source === 'google' && sub.sourceItemId
                    ? {
                        googleMeetingSeriesIds: (Array.isArray(i.googleMeetingSeriesIds)
                          ? i.googleMeetingSeriesIds.filter((id): id is string => typeof id === 'string')
                          : []).filter(id => id !== sub.sourceItemId),
                      }
                    : {}),
                }
              : i
          ),
        }
      }
      if (g.id === toGroupId) {
        const exists = next.items.some(i => i.id === promoted.id)
        if (!exists) next = { ...next, items: [...next.items, promoted] }
      }
      return next
    }))
    pushUndo(boardUndo(boardId, snapshot), `'${sub.name || 'Subitem'}' is nu een los item`)
  }

  // Sleep een item van de ene groep naar de andere. Aangeroepen vanuit de
  // drop-handler op de doel-groep zodra een item er overheen wordt gelaten.
  function moveItemBetweenGroups(itemId: string, fromGroupId: string, toGroupId: string) {
    if (fromGroupId === toGroupId) return
    const fromGroup = groups.find(g => g.id === fromGroupId)
    const rawItem = fromGroup?.items.find(i => i.id === itemId)
    const targetGroup = groups.find(g => g.id === toGroupId)
    if (!rawItem || !targetGroup) return
    const item = prepareItemForGroupMove(rawItem, targetGroup.name)
    onChange(groups.map(g => {
      if (g.id === fromGroupId) return { ...g, items: g.items.filter(i => i.id !== itemId) }
      if (g.id === toGroupId)   return { ...g, items: [...g.items, item] }
      return g
    }))
  }

  // Verplaats meerdere items in één keer naar `toGroupId`. We zoeken ze
  // op id over alle groepen heen (sneller dan per item een aparte
  // onChange-pass) en plakken ze in de doel-groep in de oude volgorde.
  function moveItemsBetweenGroups(itemIds: string[], toGroupId: string) {
    if (itemIds.length === 0) return
    const targetGroup = groups.find(g => g.id === toGroupId)
    if (!targetGroup) return
    const idSet = new Set(itemIds)
    const collected: BoardItem[] = []
    for (const g of groups) {
      for (const it of g.items) {
        if (idSet.has(it.id)) collected.push(prepareItemForGroupMove(it, targetGroup.name))
      }
    }
    if (collected.length === 0) return
    onChange(groups.map(g => {
      const filtered = g.id === toGroupId ? g.items : g.items.filter(i => !idSet.has(i.id))
      if (g.id !== toGroupId) {
        return filtered.length === g.items.length ? g : { ...g, items: filtered }
      }
      // Doel-groep: voeg alleen items toe die nog niet aanwezig waren.
      const existing = new Set(g.items.map(i => i.id))
      const toAdd = collected.filter(i => !existing.has(i.id))
      if (toAdd.length === 0) return g
      return { ...g, items: [...g.items, ...toAdd] }
    }))
  }

  // Nest source-item ALS subitem van target-item. Source verdwijnt uit z'n
  // groep, target krijgt 'm onderaan z'n subitems-lijst. Alleen relevante
  // velden gaan mee (subitem-schema is een subset van item-schema).
  async function nestItemUnder(sourceId: string, fromGroupId: string, targetId: string) {
    if (sourceId === targetId) return
    const fromGroup = groups.find(g => g.id === fromGroupId)
    const source    = fromGroup?.items.find(i => i.id === sourceId)
    if (!source) return
    const sub = boardItemToNestedSubitem(source)
    // Onthoud de nesting-keuze voor Google-items: een volgende episode met
    // vergelijkbare naam plaatsen we dan automatisch onder dezelfde parent.
    if (source.source === 'google') {
      const target = groups.flatMap(g => g.items).find(i => i.id === targetId)
      if (target) addSubitemRule(source.name, boardId, targetId, target.name)
    }
    // Eerst remote bevestigen. Pas daarna verdwijnt de bron uit de UI. Zo kan
    // een realtime pull nooit tussen 'bron weg' en 'sub opgeslagen' vallen.
    const persisted = await persistItemNesting(boardId, sourceId, targetId, sub)
    if (!persisted) {
      window.alert('Verplaatsen naar subitem is niet opgeslagen. Er is niets verwijderd; probeer het opnieuw.')
      return
    }
    onChange(groups.map(g => {
      let items = g.items
      if (g.id === fromGroupId) items = items.filter(i => i.id !== sourceId)
      items = items.map(i => {
        if (i.id !== targetId) return i
        const exists = (i.subitems ?? []).some(s => s.id === sub.id)
        if (exists) return i
        return { ...i, subitems: [...(i.subitems ?? []), sub] }
      })
      return { ...g, items }
    }))
  }

  function handleUpdateGroup(updatedGroup: BoardGroup) {
    if (!hasFilter) {
      onChange(groups.map(g => g.id === updatedGroup.id ? updatedGroup : g))
      return
    }
    onChange(groups.map(orig => {
      if (orig.id !== updatedGroup.id) return orig
      const filteredItems = filteredGroups.find(fg => fg.id === orig.id)?.items ?? []
      const originalById  = new Map(orig.items.map(item => [item.id, item]))
      const filteredById  = new Map(filteredItems.map(item => [item.id, item]))
      const updatedById   = new Map(updatedGroup.items.map(i => [i.id, i]))
      const removedIds    = new Set(filteredItems.filter(i => !updatedById.has(i.id)).map(i => i.id))
      return {
        ...updatedGroup,
        items: [
          ...orig.items.filter(i => !removedIds.has(i.id)).map(i => {
            const updated = updatedById.get(i.id)
            if (!updated) return i
            return materializeFilteredBoardItem(originalById.get(i.id) ?? i, filteredById.get(i.id), updated)
          }),
          ...updatedGroup.items.filter(i => !orig.items.find(o => o.id === i.id)),
        ],
      }
    }))
  }

  function handleDeleteGroup(id: string) {
    onChange(groups.filter(g => g.id !== id))
    // Ook in Supabase soft-deleten — anders komt de groep bij de eerst-
    // volgende realtime-pull weer terug (onChange stuurt de UPDATE, niet
    // de DELETE van de group-rij).
    softDeleteGroup(id).catch(() => {})
  }

  function exportCSV() {
    const rows: string[][] = [['Item', ...dataColumns.map(c => c.label)]]
    groups.forEach(g => {
      rows.push([`--- ${g.name} ---`, ...dataColumns.map(() => '')])
      g.items.forEach(i => {
        rows.push([
          i.name,
          ...dataColumns.map(c => {
            if (c.type === 'owners')    return (i.ownerIds as string[]).join(', ')
            if (c.type === 'daterange') return `${i.startDate ?? ''} → ${i.endDate ?? ''}`
            return String(i[c.key] ?? '')
          }),
        ])
      })
    })
    const csv  = rows.map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href = url; a.download = `${title}.csv`
    document.body.appendChild(a); a.click()
    document.body.removeChild(a); URL.revokeObjectURL(url)
  }

  const selectionW = isMobile ? 40 : 48
  const nameW = isMobile ? Math.min(colWidths['name'] ?? 200, 196) : (colWidths['name'] ?? 200)
  const tableColumns = completeColumns.filter(column => !column.hidden)
  const subNameW = isMobile ? Math.min(subColWidths.name ?? nameW, 196) : (subColWidths.name ?? nameW)
  // Eerste kolom huisvest drag-handle + checkbox; smaller maakt de
  // afstand tussen die controls en de itemnaam korter.
  const gridTemplate = `${selectionW}px ${nameW}px ${tableColumns.map(c => `${colWidths[c.key] ?? c.width}px`).join(' ')} 36px`
  // Subitem-tabel mag eigen breedtes hebben. Fallback per kolom op de
  // parent-breedte zodat ongetoete kolommen 'meeschalen' totdat de
  // gebruiker ze expliciet apart resized.
  const subGridTemplate = `${selectionW}px ${subNameW}px ${tableColumns.map(c => `${subColWidths[c.key] ?? colWidths[c.key] ?? c.width}px`).join(' ')} 36px`
  // De grid-tracks zijn vaste pixels. Zonder minimaal deze breedte blijft
  // de groep op viewportbreedte staan en knipt overflow:hidden de laatste
  // kolommen af. Op desktop scrolt <main> horizontaal; mobiel behoudt de
  // eigen tabel-scroller.
  const tableMinWidth = Math.max(
    selectionW + nameW + tableColumns.reduce((sum, c) => sum + (colWidths[c.key] ?? c.width), 0) + 36,
    selectionW + subNameW + tableColumns.reduce((sum, c) => sum + (subColWidths[c.key] ?? colWidths[c.key] ?? c.width), 0) + 36,
  ) + 6

  const resultCount = filteredGroups.reduce((s, g) => s + g.items.length, 0)

  function toggleSelect(id: string) {
    setSelectedIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  }
  function clearSelection() { setSelectedIds(new Set()) }

  function bulkUpdate(patch: Partial<BoardItem>) {
    if (selectedIds.size === 0) return
    // Notificeer bij bulk-status-wijziging (alleen voor top-level items)
    if (patch.status !== undefined) {
      for (const g of groups) for (const i of g.items) {
        if (selectedIds.has(i.id) && i.status !== patch.status) {
          notifyOwnersOfStatusChange(i, i.status, patch.status)
        }
      }
    }
    // Subitem-velden zijn een subset van BoardItem-velden — alleen de
    // velden die het SubItem-schema kent kopiëren we mee.
    const subPatch: Partial<SubItem> = {}
    if ('status'    in patch) subPatch.status    = patch.status as string
    if ('ownerIds' in patch) {
      subPatch.ownerIds = patch.ownerIds as string[]
      subPatch.ownerHours = undefined
    }
    if ('startDate' in patch) subPatch.startDate = patch.startDate as string | null
    if ('endDate'   in patch) subPatch.endDate   = patch.endDate as string | null
    if ('estHours'  in patch) subPatch.estHours  = patch.estHours as number
    const hasSubPatch = Object.keys(subPatch).length > 0
    onChange(groups.map(g => ({
      ...g,
      items: g.items.map(i => {
        let nextItem = selectedIds.has(i.id) ? { ...i, ...patch } : i
        if (selectedIds.has(i.id) && i.source === 'google' && 'status' in patch) {
          nextItem = { ...nextItem, statusOverride: patch.status === 'Done' ? 'done' : 'active' }
        }
        // ownerIds/estHours consistency check ook in bulk-pad. Anders
        // raken ownerHours stale wanneer een bulk-owner-wijziging eigenaren
        // wegneemt of een bulk-uren-wijziging totalen verandert.
        if (selectedIds.has(i.id)) {
          if ('ownerIds' in patch && nextItem.subitems?.length) {
            const inherited = inheritParentOwners(nextItem.subitems, patch.ownerIds ?? [])
            if (inherited.some((subitem, index) => subitem !== nextItem.subitems![index])) {
              nextItem = { ...nextItem, subitems: inherited }
            }
          }
          if ('ownerIds' in patch && nextItem.ownerHours && Object.keys(nextItem.ownerHours).length > 0) {
            const active = new Set(patch.ownerIds ?? [])
            const cleaned: Record<string, number> = {}
            for (const [oid, hrs] of Object.entries(nextItem.ownerHours)) {
              if (active.has(oid)) cleaned[oid] = hrs
            }
            nextItem = { ...nextItem, ownerHours: Object.keys(cleaned).length > 0 ? cleaned : undefined }
          }
          if ('estHours' in patch && i.ownerHours && Object.keys(i.ownerHours).length > 0) {
            const oldSum = Object.values(i.ownerHours).reduce((s, v) => s + (Number(v) || 0), 0)
            const newTotal = Number(patch.estHours) || 0
            if (oldSum > 0 && newTotal > 0 && Math.abs(oldSum - newTotal) > 0.01) {
              const factor = newTotal / oldSum
              const scaled: Record<string, number> = {}
              for (const [k, v] of Object.entries(i.ownerHours)) {
                scaled[k] = Math.round((Number(v) || 0) * factor * 10) / 10
              }
              nextItem = { ...nextItem, ownerHours: scaled }
            } else if (newTotal === 0) {
              nextItem = { ...nextItem, ownerHours: undefined }
            }
          }
        }
        if (hasSubPatch && nextItem.subitems && nextItem.subitems.length > 0) {
          const subs = nextItem.subitems.map(s => {
            if (!selectedIds.has(`sub:${s.id}`)) return s
            const isGoogleSub = s.source === 'google' || !!s.externalLink || s.id.startsWith('si_g_')
            return {
              ...s,
              ...subPatch,
              ...('ownerIds' in subPatch ? { ownerHours: normalizeOwnerHours(subPatch.ownerIds ?? [], Number(s.estHours) || 0, s.ownerHours) } : {}),
              ...(isGoogleSub && 'ownerIds' in subPatch ? { ownerIdsLocked: true } : {}),
              ...(isGoogleSub && 'status' in subPatch
                ? { statusOverride: subPatch.status === 'Done' ? 'done' as const : 'active' as const }
                : {}),
            }
          })
          if (subs.some((s, idx) => s !== nextItem.subitems![idx])) nextItem = { ...nextItem, subitems: subs }
        }
        return nextItem
      }),
    })))
  }
  function bulkDelete() {
    if (selectedIds.size === 0) return
    // Geen confirm-dialog meer — undo-toast vangt vergissingen op.
    const snapshot = groups.map(g => ({ ...g, items: [...g.items.map(i => ({ ...i, subitems: i.subitems ? [...i.subitems] : i.subitems }))] }))
    const count = selectedIds.size
    // Verzamel de TOP-LEVEL item-IDs die verwijderd worden — die moeten
    // óók in Supabase soft-gedelete worden. Zonder deze stap kwam 't item
    // via de eerstvolgende realtime-pull weer terug (onChange stuurt alleen
    // de UPDATE, niet de DELETE van de rij).
    const topLevelIdsToDelete: string[] = []
    for (const g of groups) {
      for (const i of g.items) {
        if (selectedIds.has(i.id)) topLevelIdsToDelete.push(i.id)
      }
    }
    onChange(groups.map(g => ({
      ...g,
      items: g.items
        .filter(i => !selectedIds.has(i.id))
        .map(i => {
          if (!i.subitems?.some(s => selectedIds.has(s.id))) return i

          // De losse ×-actie bewaart voor Google-instances een tombstone,
          // zodat de periodieke Calendar-sync ze niet direct opnieuw als
          // subitem aanmaakt. De bulkactie liep tot nu toe buiten die route:
          // het subitem verdween kort uit de UI en kwam daarna weer terug.
          // Bouw hier exact dezelfde dismissed-lijst op voor alle
          // geselecteerde Google-subitems, inclusief oude rows die alleen
          // aan hun si_g_-id of externalLink herkenbaar zijn.
          const dismissed = new Set(
            Array.isArray(i.dismissedInstanceIds)
              ? (i.dismissedInstanceIds as string[])
              : []
          )
          for (const sub of i.subitems) {
            if (!selectedIds.has(sub.id)) continue
            void logItemActivity(i.id, 'verwijderde subitem', sub.name?.trim() || undefined)
            // Zelfde tombstones als de losse ×, voor élk subitem: ook een
            // handmatig subitem komt anders via preserveStoredHistory terug.
            for (const tombstone of dismissTombstones(undefined, sub, sub.id)) dismissed.add(tombstone)
          }

          return {
            ...i,
            subitems: i.subitems.filter(s => !selectedIds.has(s.id)),
            ...(dismissed.size > 0 ? { dismissedInstanceIds: [...dismissed] } : {}),
          }
        }),
    })))
    for (const id of topLevelIdsToDelete) {
      // Zelfde regel als de losse verwijderknop: mislukt 't, zet alles terug.
      softDeleteItem(id, boardId).then(ok => { if (!ok) onChange(snapshot) }).catch(() => onChange(snapshot))
    }
    const undoBulkDelete = boardUndo(boardId, snapshot)
    pushUndo(() => {
      undoBulkDelete()
      void Promise.all(topLevelIdsToDelete.map(id => restoreTrashItem(id).catch(() => false)))
        .then(() => pullBoardFromRemote(boardId)).catch(() => {})
    }, `${count} item${count === 1 ? '' : 's'} verwijderd`)
    clearSelection()
  }
  function toggleSort(key: string) {
    // Tweetallig: nieuwe kolom start op asc (eerstvolgende eerst), volgende
    // klik flipt naar desc, daarna weer asc. Geen 'geen sortering'-stand —
    // de tabel is altijd op iets gesorteerd.
    setSortBy(prev => {
      if (!prev || prev.key !== key) return { key, dir: 'asc' }
      return { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
    })
  }

  function bulkMoveTo(targetGroupId: string) {
    if (selectedIds.size === 0) return
    const moved: BoardItem[] = []
    const stripped = groups.map(g => ({
      ...g,
      items: g.items.filter(i => {
        if (!selectedIds.has(i.id)) return true
        moved.push(i); return false
      }),
    }))
    onChange(stripped.map(g => g.id === targetGroupId ? { ...g, items: [...g.items, ...moved] } : g))
    clearSelection()
  }

  return (
    <OwnerUsageCtx.Provider value={ownerUsage}>
    <div style={{ padding: isMobile ? '14px 14px 48px' : '32px 32px 64px' }}>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
        marginBottom: isMobile ? 10 : 20, flexWrap: isMobile ? 'nowrap' : 'wrap',
        paddingLeft: isMobile ? 96 : 0, boxSizing: 'border-box' }}>
        <h1 style={{ fontSize: isMobile ? 16 : 22, fontWeight: 700, color: 'var(--text-primary)', margin: 0,
          display: 'flex', alignItems: 'center', minWidth: 0, flex: 1,
          overflow: isMobile ? 'hidden' : undefined }}>
          {!isMobile && <>
            <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>Agenda</span>
            <span style={{ color: 'var(--border)', margin: '0 8px' }}>/</span>
          </>}
          {editingTitle ? (
            <input autoFocus value={titleDraft}
              onChange={e => setTitleDraft(e.target.value)}
              onBlur={() => { const v = titleDraft.trim() || title; onRenameTitle?.(v); setEditingTitle(false) }}
              onKeyDown={e => { if (e.key === 'Enter') { const v = titleDraft.trim() || title; onRenameTitle?.(v); setEditingTitle(false) } if (e.key === 'Escape') setEditingTitle(false) }}
              style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-primary)', background: 'transparent', border: 'none', borderBottom: '2px solid var(--accent)', outline: 'none', padding: '0 2px', width: Math.max(120, titleDraft.length * 14) }}
            />
          ) : (
            <span onClick={() => { if (onRenameTitle) { setTitleDraft(title); setEditingTitle(true) } }}
              title={onRenameTitle ? 'Klik om naam te wijzigen' : undefined}
              style={{ cursor: onRenameTitle ? 'text' : 'default', minWidth: 0,
                overflow: isMobile ? 'hidden' : undefined,
                textOverflow: isMobile ? 'ellipsis' : undefined,
                whiteSpace: isMobile ? 'nowrap' : undefined }}>
              {title}
            </span>
          )}
        </h1>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          {/* Eén Activiteit-knop voor zowel wijzigingen-logboek als
              papierbak. Opent de trash-drawer; binnenin staat een knop
              naar het volledige wijzigingen-logboek voor wie meer
              detail wil. */}
          {!isMobile && <button onClick={() => setTrashOpen(true)} className="yoko-control-button"
            title={`Activiteit van bord '${title}' — wie wat wanneer wijzigde of verwijderde`}
            style={{ padding: '7px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600,
              background: 'var(--bg-card)', border: '1px solid var(--border)',
              color: 'var(--text-secondary)', cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <IconHistory size={13} /> {isMobile ? '' : 'Activiteit'}
          </button>}
          {/* Recovery: haalt verdwenen subitems uit de laatste snapshot terug
              op de HUIDIGE items. Top-level edits blijven staan. Per-bord
              zichtbaar zodat je 'm direct vanuit elke agenda kunt gebruiken. */}
          {!isMobile && <button onClick={() => setRecoveryOpen(true)} className="yoko-control-button"
            title={`Snapshot-picker voor '${title}' — kies een versie om verdwenen subitems uit te herstellen`}
            style={{ padding: '7px 12px', borderRadius: 6, fontSize: 12, fontWeight: 700,
              background: 'var(--accent-light, rgba(88,150,255,0.18))',
              border: '1px solid var(--accent)',
              color: 'var(--text-primary)', cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            ↩︎ {isMobile ? '' : 'Recovery'}
          </button>}
          {/* Share-knop: alleen voor borden in de SHAREABLE_BOARDS-whitelist
              op de server (zelfde lijst). Geeft een copy-able URL die
              externen zonder login kunnen openen. Gevoelige velden
              (notes / contactpersoon / journal / deadline) worden
              server-side al gestript in /api/share/[board]. */}
          {boardId && (
            <ShareButton boardId={boardId} groups={groups} />
          )}
          {!isMobile && boardId === 'nederland' && <MasterPlanningControls />}
          {!isMobile && (
            <button onClick={exportCSV} title="Exporteer als CSV" className="yoko-control-button"
              style={{ padding: '7px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              ↓ CSV
            </button>
          )}
          {/* Het sjabloon werkt altijd; laten uitschrijven door een model
              verschijnt als tabblad zodra daar een sleutel voor staat. */}
          {!isMobile && groups.length > 0 && (
            <button onClick={() => setAiOpen(true)} className="yoko-control-button"
              title="Item met subitems, datums en uren in één keer"
              style={{ padding: '7px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <IconSpark size={13} style={{ marginRight: 5, verticalAlign: '-2px', color: 'var(--accent)' }} />Item aanmaken
            </button>
          )}
          {!isMobile && (
            <button onClick={addGroup} className="yoko-primary-button"
              style={{ padding: '7px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              + Nieuwe groep
            </button>
          )}
          {isMobile && (
            <button ref={moreBtnRef} onClick={() => setMoreOpen(v => !v)} className={moreOpen ? 'yoko-primary-button' : 'yoko-control-button'}
              title="Meer acties"
              style={{ padding: '7px 10px', borderRadius: 6, fontSize: 16, fontWeight: 700, lineHeight: 1,
                background: moreOpen ? 'var(--accent-light)' : 'var(--bg-card)',
                border: `1px solid ${moreOpen ? 'var(--accent)' : 'var(--border)'}`,
                color: moreOpen ? 'var(--accent)' : 'var(--text-secondary)', cursor: 'pointer' }}>
              ⋯
            </button>
          )}
          {isMobile && moreOpen && (
            <PortalDropdown anchor={moreBtnRef} onClose={() => setMoreOpen(false)}>
              <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8,
                boxShadow: '0 8px 24px rgba(0,0,0,0.12)', padding: 6, minWidth: 220 }}>
                <button onClick={() => { addGroup(); setMoreOpen(false) }}
                  style={{ display: 'flex', width: '100%', alignItems: 'center', gap: 8,
                    padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-primary)', fontSize: 14, fontWeight: 600, textAlign: 'left', borderRadius: 6 }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                  + Nieuwe groep
                </button>
                <div style={{ position: 'relative', margin: '4px 6px 6px' }}>
                  <span style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
                    <IconSearch size={14} />
                  </span>
                  <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Zoeken…"
                    style={{ width: '100%', boxSizing: 'border-box', padding: '8px 9px 8px 29px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-base)', color: 'var(--text-primary)', fontSize: 13, outline: 'none' }} />
                </div>
                <div style={{ height: 1, background: 'var(--border-light)', margin: '3px 6px' }} />
                <PeriodFilterButton from={filterFrom} until={filterUntil} color={color}
                  onChange={(f, u) => { setFilterFrom(f ?? ''); setFilterUntil(u ?? '') }} menu />
                <ColumnManagerButton boardId={boardId} columns={columns} color={color} menu
                  filterControl={<AgendaFilterButton columns={dataColumns} owners={yokoOwners} filters={agendaFilters}
                    onChange={setAgendaFilters} color={color} menu />} />
                {boardId === 'nederland' && (
                  <MasterPlanningControls menu />
                )}
                <button onClick={() => { setTrashOpen(true); setMoreOpen(false) }}
                  style={{ display: 'flex', width: '100%', alignItems: 'center', gap: 8,
                    padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-primary)', fontSize: 14, fontWeight: 500, textAlign: 'left', borderRadius: 6 }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                  <IconHistory size={15} /> Activiteit
                </button>
                <button onClick={() => { setRecoveryOpen(true); setMoreOpen(false) }}
                  style={{ display: 'flex', width: '100%', alignItems: 'center', gap: 8,
                    padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-primary)', fontSize: 14, fontWeight: 500, textAlign: 'left', borderRadius: 6 }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                  ↩︎ Recovery
                </button>
                <div style={{ height: 1, background: 'var(--border-light)', margin: '3px 6px' }} />
                <button onClick={() => { setReorderMode(r => !r); setMoreOpen(false) }}
                  style={{ display: 'flex', width: '100%', alignItems: 'center', gap: 8,
                    padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer',
                    color: reorderMode ? 'var(--accent)' : 'var(--text-primary)', fontSize: 14,
                    fontWeight: reorderMode ? 600 : 500, textAlign: 'left', borderRadius: 6 }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                  ↕ {reorderMode ? 'Klaar met items sorteren' : 'Items sorteren'}
                </button>
                <button onClick={() => { exportCSV(); setMoreOpen(false) }}
                  style={{ display: 'flex', width: '100%', alignItems: 'center', gap: 8,
                    padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-primary)', fontSize: 14, fontWeight: 500, textAlign: 'left', borderRadius: 6 }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                  ↓ Exporteer CSV
                </button>
              </div>
            </PortalDropdown>
          )}
        </div>
      </div>

      {/* Filter bar — begint met de weergave, want die bepaalt waar je naar
          kijkt; de rest van de balk filtert daarbinnen. */}
      <div style={{ display: 'flex', gap: isMobile ? 6 : 10, marginBottom: isMobile ? 10 : 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <div role="group" aria-label="Weergave"
          style={{ display: 'inline-flex', background: 'var(--bg-hover)', borderRadius: 8, padding: 2, flexShrink: 0 }}>
          {([['lijst', 'Lijst'], ['tijdlijn', 'Tijdlijn']] as const).map(([waarde, label]) => (
            <button key={waarde} onClick={() => setWeergave(waarde)}
              aria-pressed={weergave === waarde}
              title={waarde === 'lijst' ? 'Alles als rijen onder elkaar' : 'Alles als balken over de tijd'}
              style={{ padding: isMobile ? '5px 10px' : '6px 13px', borderRadius: 6, border: 0, cursor: 'pointer',
                background: weergave === waarde ? 'var(--bg-card)' : 'transparent',
                boxShadow: weergave === waarde ? '0 1px 2px rgba(0,0,0,0.10)' : 'none',
                color: weergave === waarde ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontSize: isMobile ? 12 : 13, fontWeight: weergave === waarde ? 700 : 500 }}>
              {label}
            </button>
          ))}
        </div>
        <div style={{ position: 'relative', flex: '0 0 auto', display: isMobile ? 'none' : 'block' }}>
          <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none', display: 'inline-flex' }}>
            <IconSearch size={isMobile ? 14 : 16} />
          </span>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Zoeken…"
            style={{ padding: isMobile ? '6px 10px 6px 28px' : '9px 12px 9px 32px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: isMobile ? 13 : 14, outline: 'none', width: isMobile ? '100%' : 220, boxSizing: 'border-box' }} />
        </div>

        {/* Filters zijn kolomgestuurd: geen vaste personenrij meer. */}

        {/* Periode-filter: items waarvan de timeline OVERLAPT met
            [van, tot]. Leeg laten = geen ondergrens / bovengrens. */}
        {!isMobile && (
          <>
            <PeriodFilterButton from={filterFrom} until={filterUntil} color={color}
              onChange={(f, u) => { setFilterFrom(f ?? ''); setFilterUntil(u ?? '') }} />
            <ColumnManagerButton boardId={boardId} columns={columns} color={color}
              filterControl={<AgendaFilterButton columns={dataColumns} owners={yokoOwners} filters={agendaFilters}
                onChange={setAgendaFilters} color={color} menu />} />
          </>
        )}

        {hasFilter && (
          <>
            <button onClick={() => { setSearch(''); setAgendaFilters([]); setFilterFrom(''); setFilterUntil('') }}
              style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--overlay-medium)', color: 'var(--text-secondary)', fontSize: 13, cursor: 'pointer' }}>
              × Wissen
            </button>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{resultCount} resultaten</span>
            {(filterFrom || filterUntil) && (() => {
              // Items in filteredGroups zijn al pro-rated naar de gekozen
              // periode (zie filteredGroups-useMemo), dus effectiveHours
              // hier geeft direct het binnen-window-deel — geen dubbele
              // pro-ratie meer.
              const totalHours = filteredGroups.reduce((s, g) => s + g.items.reduce((ss, i) => ss + effectiveHours(i), 0), 0)
              const totalDays  = totalHours / 8
              const fmt = (n: number) => Math.round(n * 10) / 10
              return <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>· {fmt(totalHours)}u in periode ({fmt(totalDays)} dagen)</span>
            })()}
          </>
        )}

        {agendaFilters.map(filter => (
          <button key={filter.id} type="button" onClick={() => setAgendaFilters(current => current.filter(candidate => candidate.id !== filter.id))}
            title="Verwijder dit filter"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '7px 10px', borderRadius: 999,
              border: `1px solid ${color}66`, background: color + '16', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 12.5 }}>
            <span style={{ color: 'var(--text-muted)' }}>{filterFieldLabel(filter, dataColumns)}</span>
            <strong>{filterValueLabel(filter)}</strong>
            <span aria-hidden style={{ color: 'var(--text-muted)', fontSize: 15, lineHeight: 1 }}>×</span>
          </button>
        ))}

      </div>

      {isMobile && mobileBoardCreateOpen && (
        <MobileCreateItemSheet kind="item" groups={groups} onClose={() => setMobileBoardCreateOpen(false)} onCreate={createMobileBoardItem} />
      )}

      {!mobileBoardCreateOpen && !aiOpen && (
        <button type="button" onClick={() => { setPlanGroupId(null); setAiOpen(true) }}
          aria-label="Nieuw item" title="Nieuw item"
          style={{
            position: 'fixed', right: 16,
            bottom: 'max(20px, calc(env(safe-area-inset-bottom) + 12px))',
            width: 54, height: 54, borderRadius: '50%', zIndex: 79,
            border: 'none', background: 'var(--accent)', color: '#111',
            fontSize: 28, fontWeight: 600, lineHeight: 1, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: '0 5px 18px rgba(0,0,0,0.28)',
          }}>
          +
        </button>
      )}

      <BoardActivityDrawer
        boardId={boardId}
        boardTitle={title}
        open={activityOpen}
        onClose={() => setActivityOpen(false)} />

      <BoardTrashDrawer
        boardId={boardId}
        boardTitle={title}
        open={trashOpen}
        onClose={() => setTrashOpen(false)}
        onOpenLog={() => { setTrashOpen(false); setActivityOpen(true) }} />

      <BoardRecoveryDrawer
        boardId={boardId}
        boardTitle={title}
        groups={groups}
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)} />

      {aiOpen && (
        <ItemPlanner
          boardId={boardId}
          boardName={title}
          groups={groups}
          startGroupId={planGroupId}
          onCreate={maakAiItem}
          onClose={() => { setAiOpen(false); setPlanGroupId(null) }} />
      )}

      {dedupOpen && (
        <DedupModal groups={groups} onClose={() => setDedupOpen(false)}
          onDelete={(ids: Set<string>) => {
            onChange(groups.map(g => ({ ...g, items: g.items.filter(i => !ids.has(i.id)) })))
            setDedupOpen(false)
          }} />
      )}

      {/* Groepen — wrapped in een dropzone zodat hele groepen via header-
          handle naar een andere positie gesleept kunnen worden. */}
      {/* Op mobile maken we de table-area horizontaal scrollbaar — anders
          scroll je de hele pagina mee (header + sidebar + alles) wanneer
          de kolommen breder zijn dan 't scherm. Op desktop blijft 't
          gewoon overflow: visible zodat popovers er niet door geclipt
          worden. */}
      {weergave === 'tijdlijn' && (
        <BoardTimeline
          sortBy={sortBy}
          groups={filteredGroups}
          color={color}
          onOpenItem={(itemId, subitemId) => {
            // Open de item-popup, zonder van weergave te wisselen. Eerst
            // schakelde dit terug naar de Lijst en lichtte daar de rij op —
            // dan ben je je plek in de tijd kwijt en moet je zelf nog de
            // popup openen. De popup hangt aan een portal, dus hij werkt
            // ook terwijl de lijst eronder verborgen is.
            setOpenRequest(subitemId ? { id: itemId, subitemId } : { id: itemId })
          }}
          onChangeDeadline={(itemId,date,subitemId)=>{
            const snapshot=groups
            onChange(changeDeadline(groups,itemId,subitemId,date))
            void logItemActivity(itemId,'wijzigde de deadline',date,{field:'deadline',boardId,after:date})
            pushUndo(boardUndo(boardId,snapshot),'Deadline gewijzigd')
          }}
          onMoveItem={(itemId, startDate, endDate, subitemId) => {
            // Datums verzetten vanuit de tijdlijn. Alleen start/eind — geen
            // uren-herverdeling zoals updateItem in de groep doet, want die
            // hangt aan subitems en eigenaren en verandert hier niet.
            const snapshot = groups
            const item = groups.flatMap(g => g.items).find(i => i.id === itemId)
            if (!item) return
            const sub = subitemId ? (item.subitems ?? []).find(s => s.id === subitemId) : undefined
            if (subitemId && !sub) return
            const doel = sub ?? item
            const oudStart = (sub ? sub.startDate : itemDatums(item).startDate) ?? '—'
            const oudEind  = doel.endDate ?? '—'
            if (oudStart === startDate && oudEind === endDate) return
            onChange(groups.map(groep => ({
              ...groep,
              items: groep.items.map(i => {
                if (i.id !== itemId) return i
                return moveTimelineItem(i, startDate, endDate, subitemId)
              }),
            })))
            void logItemActivity(itemId, 'wijzigde de timeline',
              `${sub ? `${sub.name}: ` : ''}${oudStart} – ${oudEind}  →  ${startDate} – ${endDate}`,
              { field: 'startDate', boardId, itemName: item.name,
                before: { startDate: doel.startDate, endDate: doel.endDate },
                after:  { startDate, endDate } })
            pushUndo(boardUndo(boardId, snapshot), `'${doel.name || 'Item'}' verzet`)
          }} />
      )}
      <div style={weergave === 'tijdlijn'
        ? { display: 'none' }
        : isMobile
        ? {
            width: 'calc(100% + 32px)', maxWidth: '100vw', boxSizing: 'border-box',
            overflowX: 'scroll', overflowY: 'hidden', WebkitOverflowScrolling: 'touch' as const,
            overscrollBehaviorX: 'contain' as const, touchAction: 'pan-x pan-y',
            margin: '0 -16px', padding: '0 16px 10px',
          }
        : { overflow: 'visible' }}>
        <div style={{ minWidth: isMobile ? Math.max(720, tableMinWidth) : tableMinWidth }}>
        {filteredGroups.map((group, gIdx) => {
          const isDraggingMe = groupDragging === group.id
          const showLineBefore = groupDrop?.groupId === group.id && groupDrop.side === 'before'
          const showLineAfter  = groupDrop?.groupId === group.id && groupDrop.side === 'after'
          return (
          <div key={group.id}
            data-group-id={group.id}
            style={{ position: 'relative', opacity: isDraggingMe ? 0.45 : 1, transition: 'opacity 0.12s' }}
            onDragEnter={e => {
              if (!e.dataTransfer.types.includes('application/x-yoko-group')) return
              const rect = e.currentTarget.getBoundingClientRect()
              const side: 'before' | 'after' = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
              setGroupDrop({ groupId: group.id, side })
            }}
            onDragOver={e => {
              if (!e.dataTransfer.types.includes('application/x-yoko-group')) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              const rect = e.currentTarget.getBoundingClientRect()
              const side: 'before' | 'after' = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
              if (groupDrop?.groupId !== group.id || groupDrop?.side !== side) {
                setGroupDrop({ groupId: group.id, side })
              }
            }}
            onDragLeave={e => {
              // Alleen leegmaken wanneer de cursor de hele wrapper verlaat —
              // niet bij verschuiving over child-elementen.
              const related = e.relatedTarget as Node | null
              if (related && e.currentTarget.contains(related)) return
              setGroupDrop(prev => prev?.groupId === group.id ? null : prev)
            }}
            onDrop={e => {
              const raw = e.dataTransfer.getData('application/x-yoko-group')
              setGroupDrop(null)
              if (!raw) return
              e.preventDefault()
              try {
                const { groupId } = JSON.parse(raw) as { groupId: string }
                if (!groupId || groupId === group.id) return
                const fromIdx = groups.findIndex(g => g.id === groupId)
                if (fromIdx < 0) return
                // Bepaal target-index op basis van waar de drop landde
                // (boven- of onderhelft van de target-groep). Compenseer
                // voor de splice die fromIdx wegtrekt.
                const rect = e.currentTarget.getBoundingClientRect()
                const side: 'before' | 'after' = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
                const targetGroup = filteredGroups[gIdx]
                const targetIdx = groups.findIndex(g => g.id === targetGroup.id)
                if (targetIdx < 0) return
                const next = [...groups]
                const [moved] = next.splice(fromIdx, 1)
                let insertAt = targetIdx + (side === 'after' ? 1 : 0)
                if (fromIdx < targetIdx) insertAt -= 1
                next.splice(insertAt, 0, moved)
                onChange(next)
              } catch {}
            }}>
            {showLineBefore && (
              <div aria-hidden style={{
                position: 'absolute', top: -4, left: 8, right: 8, height: 4,
                background: 'var(--accent)', borderRadius: 2, zIndex: 50,
                boxShadow: '0 0 0 1px rgba(88,150,255,0.35), 0 4px 12px rgba(88,150,255,0.35)',
                pointerEvents: 'none',
              }} />
            )}
            {showLineAfter && (
              <div aria-hidden style={{
                position: 'absolute', bottom: -4, left: 8, right: 8, height: 4,
                background: 'var(--accent)', borderRadius: 2, zIndex: 50,
                boxShadow: '0 0 0 1px rgba(88,150,255,0.35), 0 4px 12px rgba(88,150,255,0.35)',
                pointerEvents: 'none',
              }} />
            )}
            <BoardGroupSection boardId={boardId} group={group} cols={tableColumns}
              allColumns={columns} accentColor={color}
              openRequest={openRequest} onCloseRequest={() => setOpenRequest(null)}
              colWidths={colWidths} gridTemplate={gridTemplate}
              subGridTemplate={subGridTemplate}
              subColWidths={subColWidths}
              onResizeSubCol={(key, width) => setSubColWidths(prev => ({ ...prev, [key]: Math.max(key === 'name' ? 120 : 40, width) }))}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelect}
              sortBy={sortBy} onToggleSort={toggleSort}
              reorderMode={reorderMode}
              onMoveColumn={moveColumn}
              onUpdateGroup={handleUpdateGroup} onResizeCol={resizeCol}
              onMoveItemHere={(itemId, fromGroupId) => moveItemBetweenGroups(itemId, fromGroupId, group.id)}
              onMoveItemToGroup={moveItemBetweenGroups}
              onMoveItemsHere={(itemIds) => moveItemsBetweenGroups(itemIds, group.id)}
              onNestItem={nestItemUnder}
              onReparentSubitem={reparentSubitem}
              onUnnestSubitemHere={unnestSubitemHere}
              onDeleteGroup={() => handleDeleteGroup(group.id)}
              onPlanItem={isMobile ? undefined : () => { setPlanGroupId(group.id); setAiOpen(true) }} />
          </div>
          )
        })}
        {filteredGroups.length === 0 && (
          <div style={{ padding: '40px 24px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 14 }}>
            Geen resultaten gevonden
          </div>
        )}
        {filteredGroups.length > 0 && (() => {
          const allItems = filteredGroups.flatMap(g => g.items)
          const totalItems = allItems.length
          const totalHours = allItems.reduce((s, i) => s + effectiveHours(i), 0)
          const totalDays  = allItems.reduce((s, i) => s + effectiveDays(i), 0)
          const fmt = (n: number) => Math.round(n * 10) / 10
          // Uitgelijnd op het tabel-grid (zelfde gridTemplate als de rijen) zodat
          // de cijfers precies onder hun kolomkoppen vallen. Extra contrast via
          // bg-card + 2px top-border en sterkere tekstkleur.
          return (
            <div style={{
              display: 'grid', gridTemplateColumns: gridTemplate,
              border: '1px solid var(--border)',
              borderTop: '2px solid var(--accent)',
              background: 'var(--bg-card)',
              fontSize: 13, color: 'var(--text-primary)', fontWeight: 700,
              borderRadius: 14,
              marginTop: 6,
            }}>
              <div />
              <div style={{ padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: 11.5, color: 'var(--text-secondary)' }}>Totaal</span>
                <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>· {totalItems} items</span>
              </div>
              {tableColumns.map(col => (
                <div key={col.key} style={{
                  padding: '12px 8px', borderLeft: '1px solid var(--border)',
                  display: 'flex', alignItems: 'center',
                }}>
                  {col.key === 'estHours' ? `${fmt(totalHours)}u`
                    : col.key === 'dagen' ? `${fmt(totalDays)} dagen`
                    : ''}
                </div>
              ))}
              <div style={{ borderLeft: '1px solid var(--border)' }} />
            </div>
          )
        })()}
        </div>
      </div>

      {/* Deze uitleg gaat over de lijst (klikken, slepen, herordenen) en
          slaat nergens op in de Tijdlijn. */}
      <p style={{ marginTop: 12, fontSize: 12, color: 'var(--text-muted)', display: weergave === 'tijdlijn' ? 'none' : undefined }}>
        {weergave === 'tijdlijn' ? null : 'Klik op tekst/cijfers om te bewerken · Sleep tussen rijen om te herordenen · Sleep óp een rij maakt het een subitem · Klik op tijdlijn om datums in te stellen'}
      </p>

      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <BulkActionBar
          count={selectedIds.size}
          selectedOwners={commonOwnerIds(groups.flatMap(g => g.items.flatMap(i => [
            ...(selectedIds.has(i.id) ? [i] : []),
            ...(i.subitems ?? []).filter(s => selectedIds.has(`sub:${s.id}`)),
          ])))}
          color={color}
          groups={groups}
          onClear={clearSelection}
          onDelete={bulkDelete}
          onUpdate={bulkUpdate}
          onMoveTo={bulkMoveTo}
          boardId={boardId}
          onMoveBoard={async target => {
            const ids = groups.flatMap(g => g.items).filter(i => selectedIds.has(i.id)).map(i => i.id)
            if (ids.length !== selectedIds.size) { window.alert('Selecteer hoofditems om naar een andere agenda te verplaatsen. Subitems verhuizen mee met hun hoofditem.'); return }
            for (const id of ids) {
              const result = await moveItemToBoard(id, boardId, target, { [boardId]: groups })
              if (!result.ok) { window.alert(result.message ?? 'Verplaatsen mislukt.'); return }
              setSelectedIds(prev => { const next = new Set(prev); next.delete(id); return next })
            }
          }}
        />
      )}
    </div>
    </OwnerUsageCtx.Provider>
  )
}

// ─── Bulk action bar (shown when items selected) ──────────────────────────────
// Toolbar wanneer er meerdere items in een groep aangevinkt zijn. Iedere
// "waarde" die in een rij bewerkt kan worden, kan hier op alle geselecteerde
// items in één keer worden gezet.
function BulkActionBar({ count, color, groups, selectedOwners, onClear, onDelete, onUpdate, onMoveTo, boardId, onMoveBoard }: {
  count: number; color: string; groups: BoardGroup[]
  selectedOwners: string[]
  onClear: () => void; onDelete: () => void
  onUpdate: (patch: Partial<BoardItem>) => void
  onMoveTo: (groupId: string) => void
  boardId: string
  onMoveBoard: (boardId: string) => Promise<void>
}) {
  const [movingBoard, setMovingBoard] = useState(false)
  type OpenMenu = '' | 'status' | 'move' | 'timeline' | 'deadline' | 'est' | 'echt'
  const [open, setOpen] = useState<OpenMenu>('')
  const toggle = (m: OpenMenu) => setOpen(o => o === m ? '' : m)

  const [tlStart, setTlStart] = useState('')
  const [tlEnd,   setTlEnd]   = useState('')
  const [deadln,  setDeadln]  = useState('')
  const [est,     setEst]     = useState('')
  const [echt,    setEcht]    = useState('')

  return (
    <div style={{
      position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)',
      zIndex: 200,
      background: 'var(--bg-card)', border: '1px solid var(--border)',
      borderRadius: 12, padding: '8px 10px',
      display: 'flex', alignItems: 'center', gap: 8,
      boxShadow: '0 14px 40px rgba(0,0,0,0.35)',
      maxWidth: '94vw', flexWrap: 'wrap',
    }}>
      <span style={{ padding: '4px 10px', borderRadius: 8, background: color + '22', color, fontSize: 12.5, fontWeight: 700 }}>
        {count} geselecteerd
      </span>

      <div style={{ position: 'relative' }}>
        <button onClick={() => toggle('status')} style={barBtn}>Status…</button>
        {open === 'status' && (
          <div style={popoverStyle}>
            {STATUS_OPTIONS.filter(o => o.label).map(s => (
              <button key={s.label} onClick={() => { onUpdate({ status: s.label }); setOpen('') }}
                style={{ ...popoverItem, background: s.color + '22', color: s.color }}>
                {s.label}
              </button>
            ))}
            <button onClick={() => { onUpdate({ status: '' }); setOpen('') }}
              style={{ ...popoverItem, color: 'var(--text-muted)' }}>Wis status</button>
          </div>
        )}
      </div>

      <OwnersCell value={selectedOwners} triggerLabel="Owners wijzigen" avatarSize={24}
        onChange={ownerIds => onUpdate({ ownerIds })} />

      <div style={{ position: 'relative' }}>
        <button onClick={() => toggle('timeline')} style={barBtn}>Timeline…</button>
        {open === 'timeline' && (
          <div style={{ ...popoverStyle, padding: 10, minWidth: 220 }}>
            <label style={popoverLabel}>Van
              <DatumVeld value={tlStart} ariaLabel="Startdatum" onChange={v => setTlStart(v ?? '')} style={popoverInput} />
            </label>
            <label style={popoverLabel}>Tot
              <DatumVeld value={tlEnd} ariaLabel="Einddatum" onChange={v => setTlEnd(v ?? '')} style={popoverInput} />
            </label>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button onClick={() => { onUpdate({ startDate: tlStart || null, endDate: tlEnd || null }); setOpen('') }}
                disabled={!tlStart && !tlEnd}
                style={{ ...barBtn, flex: 1, padding: '6px 10px', fontWeight: 700, background: 'var(--accent-light)', borderColor: 'var(--accent)' }}>
                Toepassen
              </button>
              <button onClick={() => { onUpdate({ startDate: null, endDate: null }); setOpen('') }}
                style={{ ...barBtn, color: 'var(--text-muted)', padding: '6px 10px' }}>
                Wis
              </button>
            </div>
          </div>
        )}
      </div>

      <div style={{ position: 'relative' }}>
        <button onClick={() => toggle('deadline')} style={barBtn}>Deadline…</button>
        {open === 'deadline' && (
          <div style={{ ...popoverStyle, padding: 10, minWidth: 200 }}>
            <label style={popoverLabel}>Datum
              <DatumVeld value={deadln} ariaLabel="Deadline" onChange={v => setDeadln(v ?? '')} style={popoverInput} />
            </label>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button onClick={() => { onUpdate({ deadline: deadln || null }); setOpen('') }}
                disabled={!deadln}
                style={{ ...barBtn, flex: 1, padding: '6px 10px', fontWeight: 700, background: 'var(--accent-light)', borderColor: 'var(--accent)' }}>
                Toepassen
              </button>
              <button onClick={() => { onUpdate({ deadline: null }); setOpen('') }}
                style={{ ...barBtn, color: 'var(--text-muted)', padding: '6px 10px' }}>
                Wis
              </button>
            </div>
          </div>
        )}
      </div>

      <div style={{ position: 'relative' }}>
        <button onClick={() => toggle('est')} style={barBtn}>Est tijd…</button>
        {open === 'est' && (
          <div style={{ ...popoverStyle, padding: 10, minWidth: 180 }}>
            <label style={popoverLabel}>Uur
              <input type="number" step="0.5" min="0" value={est} onChange={e => setEst(e.target.value)} style={popoverInput} />
            </label>
            <button onClick={() => { const v = parseFloat(est); if (!isNaN(v)) onUpdate({ estHours: v }); setOpen('') }}
              disabled={est === ''}
              style={{ ...barBtn, marginTop: 6, padding: '6px 10px', fontWeight: 700, background: 'var(--accent-light)', borderColor: 'var(--accent)' }}>
              Toepassen
            </button>
          </div>
        )}
      </div>

      <div style={{ position: 'relative' }}>
        <button onClick={() => toggle('echt')} style={barBtn}>Echt gewerkt…</button>
        {open === 'echt' && (
          <div style={{ ...popoverStyle, padding: 10, minWidth: 180 }}>
            <label style={popoverLabel}>Uur
              <input type="number" step="0.5" min="0" value={echt} onChange={e => setEcht(e.target.value)} style={popoverInput} />
            </label>
            <button onClick={() => { const v = parseFloat(echt); if (!isNaN(v)) onUpdate({ echtGewerkt: v } as Partial<BoardItem>); setOpen('') }}
              disabled={echt === ''}
              style={{ ...barBtn, marginTop: 6, padding: '6px 10px', fontWeight: 700, background: 'var(--accent-light)', borderColor: 'var(--accent)' }}>
              Toepassen
            </button>
          </div>
        )}
      </div>

      <div style={{ position: 'relative' }}>
        <button disabled={movingBoard} onClick={() => toggle('move')} style={barBtn}>{movingBoard ? 'Verplaatsen…' : 'Verplaats…'}</button>
        {open === 'move' && (
          <div style={popoverStyle}>
            {groups.map(g => (
              <button key={g.id} onClick={() => { onMoveTo(g.id); setOpen('') }}
                style={popoverItem}>
                {g.name}
              </button>
            ))}
            <div style={{ borderTop: '1px solid var(--border)', padding: '6px 10px', fontSize: 11 }}>Naar agenda</div>
            {getBoards().filter(b => b.id !== boardId).map(b => (
              <button key={b.id} disabled={movingBoard} style={popoverItem} onClick={async () => {
                setMovingBoard(true); setOpen('')
                try { await onMoveBoard(b.id) } finally { setMovingBoard(false) }
              }}>{b.name}</button>
            ))}
          </div>
        )}
      </div>

      <button onClick={onDelete} style={{ ...barBtn, color: '#C4453A', fontWeight: 700 }}>Verwijder</button>

      <button onClick={onClear} style={{ ...barBtn, color: 'var(--text-muted)' }} title="Selectie wissen">×</button>
    </div>
  )
}

const popoverLabel: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600,
  color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em',
  marginBottom: 4,
}
const popoverInput: React.CSSProperties = {
  background: 'var(--bg-hover)', border: '1px solid var(--border)', borderRadius: 6,
  padding: '6px 8px', color: 'var(--text-primary)', fontSize: 13, outline: 'none',
  width: '100%', boxSizing: 'border-box',
}

const barBtn: React.CSSProperties = {
  background: 'transparent', border: '1px solid var(--border-light)',
  borderRadius: 7, padding: '6px 11px', fontSize: 12.5, fontWeight: 600,
  color: 'var(--text-secondary)', cursor: 'pointer',
}
const popoverStyle: React.CSSProperties = {
  position: 'absolute', bottom: '100%', left: 0, marginBottom: 6,
  background: 'var(--bg-card)', border: '1px solid var(--border)',
  borderRadius: 8, padding: 4, minWidth: 160,
  boxShadow: '0 10px 30px rgba(0,0,0,0.35)',
  display: 'flex', flexDirection: 'column', gap: 2,
}
const popoverItem: React.CSSProperties = {
  background: 'transparent', border: 'none',
  padding: '6px 10px', borderRadius: 5, textAlign: 'left',
  fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', cursor: 'pointer',
}

// ─── Gedeelde stijlen ─────────────────────────────────────────────────────────
