'use client'
import { getBoardIds, onBoardsRegistryUpdate } from '@/lib/boardsRegistry'
import { completeLinkedTask, completionTargetForProject, loadPersonalCompletion } from '@/lib/personalCompletionClient'
import { onCommentsUpdate } from '@/lib/commentsStore'

import { useState, useEffect } from 'react'
import { RenderStories } from '@/components/RenderStories'
import { HomePullRefresh, refreshHome } from '@/components/HomePullRefresh'
import storyCss from '@/components/renderStories.module.css'
import { collectRenderStories, type RenderStory, type StudioProject } from '@/lib/renderStories'
import dynamic from 'next/dynamic'
const LinkedItemDetailDrawer = dynamic(() => import('@/components/BoardTable').then(module => module.LinkedItemDetailDrawer), { ssr: false })
import Link from 'next/link'
import { useProfile } from '@/components/ProfileContext'
import { useTeam } from '@/components/TeamContext'
import { useTeamGroups } from '@/components/useTeamGroups'
import { TeamTodayCard } from '@/components/TeamTodayCard'
import { useMemberPopup } from '@/components/MemberPopup'
import { useIsMobile } from '@/lib/useIsMobile'
import { IconCheckList, IconHourglass, IconUsers, IconClock, IconAlert } from '@/components/Icon'
import { UserAvatar } from '@/components/UserAvatar'
import { VacationButton } from '@/components/VacationButton'
import {
  loadIdeas, onIdeasChange, pullIdeas, subscribeRemoteIdeas,
  type IdeaItem,
} from '@/lib/ideasStore'
import todosData from '@/data/todos.json'
import {
  loadSections as loadTodoSectionsStore,
  saveSections as saveTodoSectionsStore,
  mergeSections as mergeTodoSections,
  pullFromRemote as pullTodos,
  onTodosUpdate,
  type Section as TodoSection,
  type TodoItem as TodoStoreItem,
} from '@/lib/todosStore'
import { mergeMemberTodoItems } from '@/lib/todoProjectSeed'
import teamData  from '@/data/team.json'
import { loadGroups, saveGroups, pushBoardToRemote } from '@/lib/boardStore'
import { getWeekStart, memberContributions, BOARD_COLORS, groupsToProjects, ownerBlock, type Project } from '@/lib/workload'
import { homeWeekTone } from '@/lib/homeWeekTone'
import { isWorkWeekFinished } from '@/lib/homeWorkWeek'
import { setVrijDaysFromProjects } from '@/lib/vrijDays'
import {
  CAT_COLOR, CAT_LABEL,
  effectiveCategory,
  loadCategoryOverrides, onCategoryOverridesChange,
  isVrijTitle,
  type WorkloadCategory,
} from '@/lib/workloadCategory'
import { loadProfileDaysOff, lookupDaysOff, onProfileDaysOffChange } from '@/lib/profileDaysOff'
import { loadCapacities, onCapacitiesChange, pullCapacities } from '@/lib/capacitiesStore'
import { supabase } from '@/lib/supabase'
import type { BoardGroup, BoardItem, SubItem } from '@/lib/boards'

type HomeDeadline = { board:string; item:BoardItem | SubItem; parent?:BoardItem; date:string }
function calendarDay(date:Date) {
  return Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()) / 86400000
}

type TodoItem = { id: string; text: string; done: boolean }

// Both the checkbox and the personal "Check even" reminder must follow
// the same member's completion for the same stable parent/occurrence ID.
function projectDoneFor(project: Project, memberId: string, legacy?: ReadonlySet<string>) {
  if (project.status === 'done') return true
  const rawId = project.id.startsWith(`${project.board}__`) ? project.id.slice(project.board.length + 2) : project.id
  const target = project.completionParentItemId
    ? { parentItemId: project.completionParentItemId, ...(project.completionSubitemId ? { subitemId: project.completionSubitemId } : {}) }
    : completionTargetForProject({ board: project.board, itemId: rawId })
  return target ? (loadPersonalCompletion(target, memberId)?.done ?? false) : !!legacy?.has(`${project.board}:${rawId}`)
}

type SectionId = 'taken' | 'werkdruk' | 'team' | 'deadlines' | 'overload' | 'paginas'
const DEFAULT_SECTION_ORDER: SectionId[] = ['werkdruk', 'deadlines', 'overload', 'team', 'paginas']

type RemoteProfile = {
  member_id:       string | null
  name:            string | null
  vacation_until:  string | null
  days_off:        string[] | null
  weekly_capacity: number | null
}

const NL_DAY_CODES = ['sun','mon','tue','wed','thu','fri','sat']
const DAY_NL: Record<string, string> = { mon: 'maandag', tue: 'dinsdag', wed: 'woensdag', thu: 'donderdag', fri: 'vrijdag', sat: 'zaterdag', sun: 'zondag' }

const QUICK_LINKS: { groups: { name: string; items: { label: string; href: string; emoji: string }[] }[] } = {
  groups: [
    {
      name: 'Algemeen',
      items: [
        { label: 'Kantoor',         href: '/kantoor',         emoji: '🏢' },
        { label: 'Team',            href: '/team',            emoji: '👥' },
        { label: 'Accounts',        href: '/accounts',        emoji: '🔑' },
        { label: 'Tools',           href: '/pages/tools',     emoji: '🎨' },
        { label: 'Samenwerkingen',  href: '/pages/samenwerkingen', emoji: '❤️' },
      ],
    },
    {
      name: 'HR',
      items: [
        { label: 'Vakantieaanvragen', href: '/pages/vakantie',  emoji: '🏝' },
        { label: 'Loonstroken',       href: '/pages/loonstroken', emoji: '💰' },
      ],
    },
  ],
}

const NL_MONTHS = ['jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec']

// groupsToProjects is verhuisd naar lib/workload.ts zodat home en planning
// exact dezelfde explosion-logica gebruiken. Belangrijk verschil met de
// oude home-only versie: subitems met eigen datums (bv. de 34 instances
// van een wekelijkse meeting) worden nu als losse projects opgeleverd
// met hun eigen korte duur, in plaats van als één multi-week parent.

function fmtDate(iso: string) {
  const d = new Date(iso)
  return `${d.getDate()} ${NL_MONTHS[d.getMonth()]}`
}
function deadlineColor(iso: string | null): { bg: string; fg: string } | null {
  if (!iso) return null
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000)
  if (days < 0)  return { bg: 'rgba(196,69,58,0.15)',  fg: '#C4453A' }
  if (days <= 3) return { bg: 'rgba(196,69,58,0.15)',  fg: '#C4453A' }
  if (days <= 7) return { bg: 'rgba(255,123,36,0.15)', fg: '#ff7b24' }
  return null
}
function fmtRelative(iso: string) {
  const now = Date.now(), then = new Date(iso).getTime()
  const diff = Math.floor((now - then) / 60000)
  if (diff < 1)    return 'zojuist'
  if (diff < 60)   return `${diff}m geleden`
  if (diff < 1440) return `${Math.floor(diff / 60)}u geleden`
  return fmtDate(iso)
}

// ─── Greeting summary helpers ────────────────────────────────────────────────
// Used to build a short, concrete recap under the greeting: which projects
// the user works on this week, who they collaborate with, and a tone for
// last and next week's load.
function joinAnd(names: string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} en ${names[1]}`
  return `${names.slice(0, -1).join(', ')} en ${names[names.length - 1]}`
}
type WorkloadItem = { parentItemId?: string; subitemId?: string; id: string; rawItemId: string; name: string; board: string; hours: number; day: number; startDate: string | null; endDate: string | null; startTime?: string | null; endTime?: string | null; source?: 'manual' | 'google'; externalLink?: string; meetLink?: string; done: boolean; parentName?: string }

type Category = WorkloadCategory

// Open the shared detail drawer in place; only its agenda link navigates.
function WorkloadItemRow({ item, override, onToggleDone, readOnly }: {
  item: WorkloadItem
  override: Category | null
  onToggleDone: (item: WorkloadItem, next: boolean) => void
  /** Je kijkt bij een collega: afvinken hoort dan niet te kunnen. */
  readOnly?: boolean
}) {
  const [hoverRow, setHoverRow] = useState(false)
  const [detail, setDetail] = useState<{ parentItemId: string; subitemId?: string } | null>(null)
  const cat = effectiveCategory(item, override)
  const dotColor = CAT_COLOR[cat]
  const catLabel = CAT_LABEL[cat]

  const rowVisualStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '4px 6px', margin: '0 -6px', borderRadius: 6,
    textDecoration: 'none',
    background: hoverRow ? 'var(--bg-hover)' : 'transparent',
    transition: 'background 0.12s, opacity 0.12s',
    width: '100%', textAlign: 'left',
    border: 'none', font: 'inherit', color: 'inherit',
    cursor: 'pointer',
    opacity: item.done ? 0.55 : 1,
  }

  function openDetail() {
    const target = item.parentItemId ? { parentItemId: item.parentItemId, subitemId: item.subitemId }
      : completionTargetForProject({ board: item.board, itemId: item.rawItemId })
    if (target) setDetail({ parentItemId: target.parentItemId, subitemId: target.subitemId })
    else setDetail({ parentItemId: item.rawItemId })
  }

  const rowContent = (
    <>
      <span title={catLabel} style={{ width: 8, height: 8, borderRadius: '50%', background: dotColor, flexShrink: 0 }} />
      {item.startTime && (
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)',
          fontVariantNumeric: 'tabular-nums', flexShrink: 0, minWidth: 36 }}>
          {item.startTime.slice(0,5)}
        </span>
      )}
      <span style={{ fontSize: 13,
        color: cat === 'maken' ? 'var(--text-primary)' : 'var(--text-muted)',
        fontWeight: cat === 'maken' ? 500 : 400, flex: 1, minWidth: 0,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        textDecoration: item.done ? 'line-through' : 'none' }}>
        {item.name}
        {item.parentName && item.parentName !== item.name && (
          <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 6, fontSize: 11.5 }}>
            ↳ {item.parentName}
          </span>
        )}
      </span>
      {item.meetLink && (
        <a href={item.meetLink} target="_blank" rel="noopener noreferrer"
          title="Open Google Meet"
          onClick={e => e.stopPropagation()}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 3,
            padding: '1px 6px 1px 5px', borderRadius: 4,
            background: '#00ac47', color: '#fff',
            fontSize: 9.5, fontWeight: 700, lineHeight: 1.3, flexShrink: 0,
            textDecoration: 'none' }}>
          Meet<span style={{ fontSize: 8, opacity: 0.85 }}>↗</span>
        </a>
      )}
      {item.source === 'google' && (
        <a href={item.externalLink} target="_blank" rel="noopener noreferrer"
          title="Open in Google Calendar"
          onClick={e => e.stopPropagation()}
          style={{ width: 14, height: 14, borderRadius: 3, background: 'var(--sup-yellow)', color: '#000', fontSize: 9, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, textDecoration: 'none' }}>G</a>
      )}
      <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0, minWidth: 32, textAlign: 'right' }}>{item.hours}u</span>
    </>
  )

  return (
    <li data-workload-row={item.id} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6 }}
        onMouseEnter={() => setHoverRow(true)} onMouseLeave={() => setHoverRow(false)}>
      {/* Checkbox: project Done/onDone togglen vanuit de werkdruk-widget.
          stopPropagation zodat de row-klik niet ook navigeert. */}
      <input type="checkbox" checked={item.done}
        onClick={e => e.stopPropagation()}
        disabled={readOnly}
        onChange={e => { e.stopPropagation(); if (!readOnly) onToggleDone(item, e.target.checked) }}
        title={readOnly
          ? 'Je bekijkt de week van een collega'
          : item.done ? 'Markeer als nog niet klaar' : 'Markeer als Done'}
        style={{ width: 14, height: 14, accentColor: 'var(--accent)', cursor: 'pointer', flexShrink: 0 }} />
      <button type="button" onClick={openDetail} style={rowVisualStyle}>
        {rowContent}
      </button>
      {detail && <LinkedItemDetailDrawer boardId={item.board} {...detail} onClose={() => setDetail(null)} />}
    </li>
  )
}

const card: React.CSSProperties = {
  background: 'var(--bg-card)', borderRadius: 14,
  border: '1px solid transparent', overflow: 'hidden',
  boxShadow: 'var(--surface-shadow)',
}
const cardHeader: React.CSSProperties = {
  padding: '14px 18px 12px', borderBottom: '1px solid var(--border-light)',
  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  background: 'var(--overlay-faint)',
}
const cardLink: React.CSSProperties = {
  fontSize: 12, color: 'var(--text-secondary)', textDecoration: 'none',
  fontWeight: 600, letterSpacing: '0.02em',
}

export default function HomePage() {
  const { profile }    = useProfile()
  const { members: liveTeam } = useTeam()
  const { sections: teamSections } = useTeamGroups()
  const { showMember } = useMemberPopup()
  const isMobile       = useIsMobile()
  const [homeDetail, setHomeDetail] = useState<{
    boardId: string
    parentItemId: string
    subitemId?: string
  } | null>(null)

  function openHomeItem(boardId: string, itemId: string) {
    const target = completionTargetForProject({ board: boardId, itemId })
    setHomeDetail({
      boardId,
      parentItemId: target?.parentItemId ?? itemId,
      subitemId: target?.subitemId,
    })
  }
  // Helper: classificeer als yoko-crew op basis van team_members.kind,
  // fallback hardcoded set. Wordt gebruikt voor 'Team vandaag'.
  const HARDCODED_YOKO = new Set(['menno','vincent','odette','anne-fleur','kars'])
  const isYokoCrew = (id: string): boolean => {
    const fromDb = liveTeam.find(m => m.id === id)?.kind
    if (fromDb) return fromDb === 'yoko'
    return HARDCODED_YOKO.has(id)
  }

  const [myTodos,      setMyTodos]      = useState<TodoStoreItem[]>([])
  const [todoSections, setTodoSections] = useState<TodoSection[]>([])
  const [ideas,        setIdeas]        = useState<IdeaItem[]>([])
  const [newTodoText,  setNewTodoText]  = useState('')
  // Per-bucket-iso user-override voor de week-collapse op de home-widget.
  // false=expliciet ingeklapt, true=expliciet open, missing=default (open
  // voor <2 weken vooruit, dicht voor 2+ weken).
  const [homeWeekToggle, setHomeWeekToggle] = useState<Record<string, boolean>>({})
  const [weekHours,    setWeekHours]    = useState(0)
  const [weekCapacity, setWeekCapacity] = useState(40)
  const [weekItems,    setWeekItems]    = useState<{ id: string; rawItemId: string; name: string; board: string; hours: number; day: number; startDate: string | null; endDate: string | null; startTime?: string | null; endTime?: string | null; source?: 'manual' | 'google'; externalLink?: string; meetLink?: string; done: boolean }[]>([])
  const [weekOffset,   setWeekOffset]   = useState(0)
  // Wiens week toont de To do's-kaart? Standaard die van jezelf; via de
  // avatars in de kop kijk je snel bij een collega mee.
  const [viewMemberId, setViewMemberId] = useState<string>('')
  const [weekPersonOpen, setWeekPersonOpen] = useState(false)
  useEffect(() => {
    if (!weekPersonOpen) return
    const close = (event: Event) => {
      if ((event.target as HTMLElement | null)?.closest('[data-home-week-person]')) return
      setWeekPersonOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [weekPersonOpen])
  const [hydrated,     setHydrated]     = useState(false)
  const [editOrder,    setEditOrder]    = useState(false)
  const [homeMenuOpen, setHomeMenuOpen] = useState(false)
  const [sectionOrder, setSectionOrder] = useState<SectionId[]>(DEFAULT_SECTION_ORDER)
  // Bump re-render zodra de profileDaysOff-cache wijzigt (bv. iemand
  // klikt op /team Manuels vrijdag uit). Anders blijft 'Team vandaag'
  // op de oude status hangen tot een handmatige refresh.
  const [daysOffTick, setDaysOffTick] = useState(0)
  const [completionTick, setCompletionTick] = useState(0)
  const [capacityOverrides, setCapacityOverrides] = useState<Record<string, number>>(() => loadCapacities())
  useEffect(() => {
    const refresh = () => setCapacityOverrides(loadCapacities())
    refresh()
    void pullCapacities().then(refresh)
    return onCapacitiesChange(refresh)
  }, [])
  useEffect(() => onCommentsUpdate(() => setCompletionTick(n => n + 1)), [])
  useEffect(() => {
    const bump = () => setDaysOffTick(n => n + 1)
    const off = onProfileDaysOffChange(bump)
    // Cross-tab: localStorage 'storage' event vuurt in andere tabs
    // wanneer dezelfde key wijzigt. Pakt /team-toggle in tab A → home
    // re-render in tab B.
    function onStorage(e: StorageEvent) {
      if (e.key === 'yoko-profile-days-off') bump()
    }
    // Dag-wissel-detectie: wanneer de gebruiker 't tabblad vrijdag opent
    // en zondag terugkomt zonder hard-refresh blijft statusFor op de
    // vrijdag-todayIso hangen — visibilitychange + focus geeft 'm een
    // re-render zodat 'weekend' / 'beschikbaar' meteen klopt.
    let midnight: number
    function scheduleMidnight() {
      window.clearTimeout(midnight)
      const next = new Date()
      next.setHours(24, 0, 0, 0)
      midnight = window.setTimeout(onWake, Math.max(100, next.getTime() - Date.now()))
    }
    function onWake() { bump(); scheduleMidnight() }
    scheduleMidnight()
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      off()
      window.clearTimeout(midnight)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [])
  const [profilesById, setProfilesById] = useState<Record<string, RemoteProfile>>({})
  const [allProjects,  setAllProjects]  = useState<Project[]>([])
  const [studioFeed, setStudioFeed] = useState<{ linked: RenderStory[]; projects: StudioProject[] }>({ linked: [], projects: [] })
  const [allDeadlines, setAllDeadlines] = useState<HomeDeadline[]>([])
  const [categoryOverrides, setCategoryOverrides] = useState<Record<string, Category>>({})

  const memberId = profile?.memberId ?? ''
  const usageKey = 'yoko:week-person:' + memberId
  const [weekPicks, setWeekPicks] = useState<Record<string, number>>({})
  useEffect(() => {
    try {
      const counts = JSON.parse(localStorage.getItem(usageKey) || '{}')
      setWeekPicks(counts && typeof counts === 'object' ? counts : {})
    } catch { setWeekPicks({}) }
  }, [usageKey])

  useEffect(() => {
    const refresh = () => setIdeas(loadIdeas())
    refresh()
    void pullIdeas().then(refresh)
    const stopLocal = onIdeasChange(refresh)
    const stopRemote = subscribeRemoteIdeas()
    return () => { stopLocal(); stopRemote() }
  }, [])

  useEffect(() => {
    setCategoryOverrides(loadCategoryOverrides())

    // My todos: lees uit de live todosStore (zelfde bron als /todos pagina)
    // i.p.v. de statische initial-data JSON. Subscribe op updates zodat
    // wijzigingen op /todos hier meteen verschijnen.
    // Daarnaast vullen we aan met openstaande project-items (loadMyOpen-
    // Projects) — anders zou de home-card minder items tonen dan /todos
    // wanneer de auto-seed daar nog niet is gedraaid (user heeft /todos
    // nooit geopend in deze sessie).
    function mergeStoredWithProjects(stored: TodoStoreItem[]): TodoStoreItem[] {
      return mergeMemberTodoItems(stored, memberId)
    }

    function loadMine() {
      const fallback: TodoSection[] = todosData.sections as TodoSection[]
      const sections = loadTodoSectionsStore(fallback)
      setTodoSections(sections)
      const s = sections.find(x => x.id === memberId)
      const stored = (s?.items ?? []) as TodoStoreItem[]
      setMyTodos(mergeStoredWithProjects(stored))
    }
    loadMine()
    pullTodos().then(remote => {
      if (remote) {
        const fallback: TodoSection[] = todosData.sections as TodoSection[]
        const local = loadTodoSectionsStore(fallback)
        const merged = mergeTodoSections(local, remote)
        setTodoSections(merged)
        const s = merged.find(x => x.id === memberId)
        const stored = (s?.items ?? []) as TodoStoreItem[]
        setMyTodos(mergeStoredWithProjects(stored))
      }
    }).catch(() => {})
    const offTodos = onTodosUpdate(loadMine)
    const offComments = onCommentsUpdate(loadMine)

    // Board contents arrive asynchronously, often after Home already rendered
    // its local cache. Update every derived widget together on confirmation.
    function refreshBoardWidgets() {
      const projectList: Project[] = []
      const linked: RenderStory[] = [], projects: StudioProject[] = []
      const deadlines: HomeDeadline[] = []
      function collect(board:string, item:BoardItem | SubItem, parent?:BoardItem) {
        const date=item.deadline?.slice(0,10)
        if(date && Number.isFinite(Date.parse(date+'T00:00:00Z'))) deadlines.push({board,item,parent,date})
      }
      for (const name of getBoardIds()) {
        const groups = loadGroups(name, [] as BoardGroup[])
        linked.push(...collectRenderStories(name, groups))
        projectList.push(...groupsToProjects(name, groups))
        for (const g of groups) for (const item of g.items) {
          if (item.source !== 'google' && !item.meetLink && !isVrijTitle(item.name) && !/meeting|doorlopend/i.test(g.name)) projects.push({ board: name, status: item.status, itemId: item.id, project: item.name, start: item.startDate, end: item.endDate,
            owners: [...new Set([...(item.ownerIds ?? []), ...(item.subitems ?? []).flatMap(s => s.ownerIds ?? [])])].filter(id => id && id !== 'unassigned'), done: item.status === 'Done' })
          collect(name,item)
          for (const sub of item.subitems ?? []) collect(name,sub,item)
        }
      }
      setAllProjects(projectList)
      setStudioFeed({ linked, projects })
      // Vrij-events cachen voor de countWorkdays-checks zodat memberContributions
      // ze direct kan overslaan in de werkdruk-berekening.
      setVrijDaysFromProjects(projectList)
      setAllDeadlines(deadlines.sort((a,b)=>a.date.localeCompare(b.date) || a.item.name.localeCompare(b.item.name,'nl')))
    }
    refreshBoardWidgets()
    let frame = 0
    function queueBoardWidgets() {
      if (frame) return
      frame = requestAnimationFrame(() => { frame = 0; refreshBoardWidgets(); loadMine() })
    }
    function otherTab(event: StorageEvent) {
      if (event.key === null || getBoardIds().some(id => event.key === `yoko-board-${id}`)) queueBoardWidgets()
    }
    window.addEventListener('yoko-board-update', queueBoardWidgets)
    window.addEventListener('storage', otherTab)
    const offRegistry = onBoardsRegistryUpdate(queueBoardWidgets)

    // Workload data per week is recomputed in a separate effect on weekOffset
    // Capacity: prefer the override the user set in the planning tool
    // (localStorage 'yoko-capacities'), fall back to teamData default.
    const capMemberId = viewMemberId || memberId
    let cap =
      liveTeam.find(m => m.id === capMemberId)?.weeklyCapacity
      ?? teamData.members.find(m => m.id === capMemberId)?.weeklyCapacity
      ?? 40
    try {
      const raw = localStorage.getItem('yoko-capacities')
      if (raw) {
        const map = JSON.parse(raw) as Record<string, number>
        if (capMemberId in map) cap = map[capMemberId]
      }
    } catch {}
    // Géén extra schaling op days_off — weeklyCapacity is al wat de user
    // daadwerkelijk werkt (Menno zet 32u in als hij 4 dagen werkt).
    // Dubbele schaling zou er 25.6u van maken.
    setWeekCapacity(cap)

    // Restore mobile section order
    try {
      const saved = localStorage.getItem('home-sections-order')
      if (saved) {
        const parsed = JSON.parse(saved) as SectionId[]
        if (Array.isArray(parsed) && DEFAULT_SECTION_ORDER.every(id => parsed.includes(id))) {
          setSectionOrder(parsed.filter(id => DEFAULT_SECTION_ORDER.includes(id)))
        }
      }
    } catch {}

    setHydrated(true)

    return () => {
      offTodos(); offComments(); offRegistry()
      window.removeEventListener('yoko-board-update', queueBoardWidgets)
      window.removeEventListener('storage', otherTab)
      cancelAnimationFrame(frame)
    }
  }, [memberId, viewMemberId])

  // Recompute the workload list whenever the week offset (or the project list
  // / member changes). Lets the user step through previous/next weeks.
  useEffect(() => {
    const shownMemberId = viewMemberId || memberId
    if (!shownMemberId) { setWeekItems([]); setWeekHours(0); return }
    const base = getWeekStart(new Date())
    const week = new Date(base); week.setDate(week.getDate() + weekOffset * 7)
    const contribs = memberContributions(allProjects, shownMemberId, week, { acceptedGoogleOnly: true })
    setWeekHours(Math.round(contribs.reduce((s, c) => s + c.hours, 0) * 10) / 10)
    // Items blijven op hun start-dag staan. Eerdere variant schoof
    // ongoing items naar 'vandaag', waardoor afgelopen dagen leeg
    // raakten en uit de lijst verdwenen. Nu zie je ook gisteren en
    // eerder deze week terug — gerendered met fade zodat duidelijk is
    // dat 't verleden is.
    // Eén item per project, geclampt naar 'vandaag binnen 't project-
    // bereik'. Logica:
    //  - Loopt 't project NU (start <= today <= end): day = today
    //  - Project al voorbij (end < today): day = end (laatste actieve dag)
    //  - Project begint nog (today < start): day = start
    // Zo verschuift 'n ma-wo project op maandag naar maandag, op dinsdag
    // naar dinsdag, en blijft 't dan op woensdag op woensdag staan. Past
    // days tonen niet meer dezelfde lopende items, alleen items die op
    // die dag écht zijn afgerond.
    const todayIso = new Date().toISOString().slice(0, 10)
    const todayD = new Date(todayIso)
    const wStart = new Date(week)
    const wEnd   = new Date(week); wEnd.setDate(wEnd.getDate() + 7)
    // Lokale 'done'-vinkjes uit de werkdruk-widget; deze worden NIET
    // naar de agenda gepusht — alleen visueel afgevinkt in deze widget.
    let werkdrukDone: Set<string> = new Set()
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('yoko-werkdruk-done-flags') : null
      if (raw) werkdrukDone = new Set(JSON.parse(raw) as string[])
    } catch {}
    setWeekItems(contribs.map(c => {
      const sd = c.project.startDate ? new Date(c.project.startDate) : null
      const ed = c.project.endDate   ? new Date(c.project.endDate)   : sd
      let ref: Date
      if (sd && ed) {
        if (todayD < sd) ref = sd
        else if (todayD > ed) ref = ed
        else ref = todayD
      } else if (sd) {
        ref = sd
      } else {
        ref = wStart
      }
      // Buiten de zichtbare week vallen we terug op de project-start (zo
      // verschuift een 'vorige-week-view' niet plots ongeoorloofd).
      if (ref < wStart) ref = sd ?? wStart
      if (ref >= wEnd && ed) ref = ed
      const day = (ref.getDay() + 6) % 7
      const rawItemId = c.project.id.startsWith(`${c.project.board}__`)
        ? c.project.id.slice(c.project.board.length + 2)
        : c.project.id
      return {
        id: c.project.id,
        rawItemId,
        parentItemId: c.project.completionParentItemId, subitemId: c.project.completionSubitemId,
        name: c.project.name, board: c.project.board, hours: c.hours, day,
        startDate: c.project.startDate, endDate: c.project.endDate,
        startTime: c.project.startTime, endTime: c.project.endTime,
        source: c.project.source, externalLink: c.project.externalLink,
        meetLink: c.project.meetLink,
        done: projectDoneFor(c.project, shownMemberId, shownMemberId === memberId ? werkdrukDone : undefined),
        parentName: c.project.parentName,
      }
    }))
  }, [memberId, viewMemberId, weekOffset, allProjects, completionTick])

  // Re-load category overrides if another view changes them.
  useEffect(() => {
    return onCategoryOverridesChange(() => setCategoryOverrides(loadCategoryOverrides()))
  }, [])

  // Pull all member profiles for team-status / vacation widgets
  useEffect(() => {
    if (!supabase) return
    let cancelled = false
    supabase.from('profiles').select('member_id, name, vacation_until, days_off, weekly_capacity').then(({ data }) => {
      if (cancelled || !data) return
      const map: Record<string, RemoteProfile> = {}
      for (const r of data as RemoteProfile[]) { if (r.member_id) map[r.member_id] = r }
      setProfilesById(map)
    })
    return () => { cancelled = true }
  }, [])

  // Voeg een nieuwe todo toe vanuit de home 'Jouw taken'-kaart aan de eigen
  // sectie in de todosStore. Houdt dezelfde data-bron aan als /todos zodat
  // de telling daar meteen klopt.
  function addHomeTodo(text: string) {
    const t = text.trim()
    if (!t || !memberId) return
    const fallback: TodoSection[] = todosData.sections as TodoSection[]
    const sections = loadTodoSectionsStore(fallback)
    let found = false
    const next = sections.map(s => {
      if (s.id !== memberId) return s
      found = true
      return {
        ...s,
        items: [...s.items, { id: `home-${Date.now()}`, text: t, done: false }],
      }
    })
    // Nog geen eigen sectie? Maak 'm aan zodat de todo ergens kan landen.
    const finalSections: TodoSection[] = found ? next : [
      ...next,
      {
        id: memberId,
        title: profile?.name ?? memberId,
        emoji: '👤',
        items: [{ id: `home-${Date.now()}`, text: t, done: false }],
      },
    ]
    saveTodoSectionsStore(finalSections)
    setNewTodoText('')
    const mine = finalSections.find(s => s.id === memberId)
    if (mine) setMyTodos(mergeMemberTodoItems(mine.items as TodoStoreItem[], memberId))
  }

  // Tikt een todo op de eigen sectie aan/uit vanuit de home-widget zodat
  // 'r een checkbox-klik direct opslaat in dezelfde store als /todos.
  async function toggleHomeTodo(id: string) {
    if (!memberId) return
    const task = myTodos.find(t => t.id === id)
    if (task?.projectRef) {
      try {
        if (await completeLinkedTask(task.projectRef, memberId, !task.done)) {
          // Meteen dezelfde gedeelde status tonen; de comment-sync houdt
          // Home, To do's en Planning daarna op alle apparaten gelijk.
          setMyTodos(items => items.map(item => item.id === id ? { ...item, done: !task.done } : item))
          return
        }
      }
      catch (err) { window.alert(err instanceof Error ? err.message : 'Opslaan mislukt.'); return }
    }
    const fallback: TodoSection[] = todosData.sections as TodoSection[]
    const sections = loadTodoSectionsStore(fallback)
    const next = sections.map(s => s.id === memberId
      ? { ...s, items: s.items.map(i => i.id === id ? { ...i, done: !i.done } : i) }
      : s)
    saveTodoSectionsStore(next)
    const mine = next.find(s => s.id === memberId)
    if (mine) setMyTodos(mergeMemberTodoItems(mine.items as TodoStoreItem[], memberId))
  }

  // Tick een workload-item Done (of un-Done): laadt het juiste bord, zet
  // Lokaal-only afvinken: de werkdruk-widget krijgt een strike-through
  // maar de agenda blijft ONGEMOEID. Eerder zetten we de agenda-status
  // ook op 'Done', maar dat overschrijft een conscious keuze in de
  // agenda (waar de gebruiker zelf bepaalt wanneer iets Done is) en
  // gaf onverwachte side-effects. Persisteer alleen lokaal zodat een
  // refresh de fade behoudt zonder de echte agenda-status te muteren.
  async function toggleWorkloadDone(it: WorkloadItem, next: boolean) {
    if (memberId) {
      try { if (await completeLinkedTask({ board: it.board, itemId: it.rawItemId }, memberId, next)) return }
      catch (err) { window.alert(err instanceof Error ? err.message : 'Opslaan mislukt.'); return }
    }
    setWeekItems(items => items.map(w => w.id === it.id ? { ...w, done: next } : w))
    try {
      const KEY = 'yoko-werkdruk-done-flags'
      const raw = window.localStorage.getItem(KEY)
      const set = new Set<string>(raw ? JSON.parse(raw) as string[] : [])
      const flagKey = `${it.board}:${it.rawItemId}`
      if (next) set.add(flagKey); else set.delete(flagKey)
      window.localStorage.setItem(KEY, JSON.stringify([...set]))
    } catch {}
  }

  function moveSection(id: SectionId, dir: -1 | 1) {
    setSectionOrder(prev => {
      const idx = prev.indexOf(id)
      const next = idx + dir
      if (idx < 0 || next < 0 || next >= prev.length) return prev
      const updated = [...prev]
      updated[idx] = updated[next]; updated[next] = id
      localStorage.setItem('home-sections-order', JSON.stringify(updated))
      return updated
    })
  }


  const hour      = new Date().getHours()
  const greeting  = hour < 12 ? 'Goedemorgen' : hour < 18 ? 'Goedemiddag' : 'Goedenavond'
  const firstName = profile?.name?.split(' ')[0] ?? ''
  // Vrij/vakantie-todos uitfilteren — kunnen blijven hangen vanuit
  // oude auto-seeds (voordat de filter erin zat). Check op naam-pattern
  // én category-override; toepassen op zowel projectRef-name als text.
  const isVrijTodo = (t: TodoStoreItem): boolean => {
    if (t.projectRef) {
      const refId = `${t.projectRef.board}__${t.projectRef.itemId}`
      if (categoryOverrides[refId] === 'vrij') return true
      if (isVrijTitle(t.projectRef.name ?? '')) return true
    }
    const firstLine = (t.text ?? '').split('\n')[0] ?? ''
    return isVrijTitle(firstLine)
  }
  const openTodos = myTodos.filter(t => !t.done && !isVrijTodo(t))
  const doneTodos = myTodos.filter(t => t.done && !isVrijTodo(t))

  // Splits open-todos per week — zelfde logica als /todos zodat de
  // home-widget dezelfde groepering toont. Geen projectRef of geen
  // startDate → 'Deze week'. Anders: week van de startDate.
  const homeWeekStartOf = (d: Date): Date => {
    const x = new Date(d); x.setHours(0, 0, 0, 0)
    const dow = (x.getDay() + 6) % 7
    x.setDate(x.getDate() - dow); return x
  }
  const homeIsoWeekOf = (d: Date): number => {
    const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
    const dayNum = (x.getUTCDay() + 6) % 7
    x.setUTCDate(x.getUTCDate() - dayNum + 3)
    const firstThursday = new Date(Date.UTC(x.getUTCFullYear(), 0, 4))
    const diff = (x.getTime() - firstThursday.getTime()) / 86400000
    return 1 + Math.round((diff - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7)
  }
  const homeToday = new Date(); homeToday.setHours(0, 0, 0, 0)
  const homeThisWeekStart = homeWeekStartOf(homeToday)
  const homeWeekStartIsoFor = (t: TodoStoreItem): string => {
    const tIso = homeThisWeekStart.toISOString().slice(0, 10)
    if (!t.projectRef) return tIso
    const sd = t.projectRef.startDate
    if (!sd) return tIso
    const s = new Date(sd); if (Number.isNaN(s.getTime())) return tIso
    const ws = homeWeekStartOf(s)
    return ws.getTime() < homeThisWeekStart.getTime() ? tIso : ws.toISOString().slice(0, 10)
  }
  type HomeBucket = { iso: string; label: string; items: TodoStoreItem[] }
  const homeBuckets: HomeBucket[] = (() => {
    const map = new Map<string, TodoStoreItem[]>()
    for (const t of openTodos) {
      const k = homeWeekStartIsoFor(t); const arr = map.get(k) ?? []
      arr.push(t); map.set(k, arr)
    }
    const out: HomeBucket[] = []
    const thisIso = homeThisWeekStart.toISOString().slice(0, 10)
    const fmt = (x: Date) => x.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
    for (const iso of [...map.keys()].sort()) {
      const d = new Date(iso); const wk = homeIsoWeekOf(d)
      const mEnd = new Date(d); mEnd.setDate(mEnd.getDate() + 4)
      const label = iso === thisIso ? `Deze week · W${wk}` : `W${wk} · ${fmt(d)} – ${fmt(mEnd)}`
      out.push({ iso, label, items: map.get(iso) ?? [] })
    }
    return out
  })()
  const homeWeeksFromThis = (iso: string): number => {
    const d = new Date(iso)
    return Math.round((d.getTime() - homeThisWeekStart.getTime()) / (7 * 86400000))
  }
  const pct       = weekCapacity > 0 ? Math.min(weekHours / weekCapacity, 1) : 0
  const barColor  = pct > 0.9 ? '#e2445c' : pct > 0.6 ? 'var(--accent)' : '#00c875'

  if (!hydrated) return null

  // ─── Team status helpers ────────────────────────────────────────────────────
  const todayCode = NL_DAY_CODES[new Date().getDay()]
  // Localstorage-cache (profileDaysOff) is sinds /team de bron-van-
  // waarheid voor werkdagen. lookupDaysOff probeert id én naam-key
  // (set door /team via setProfileDaysOff). Zo werkt 't ook wanneer
  // /team en /home verschillende ids gebruiken voor hetzelfde lid.
  void daysOffTick  // forceer re-read na storage/event-tick
  void loadProfileDaysOff()  // touchen zodat tick echt re-read triggert
  const todayIso = (() => { const d = new Date().getDay(); return d === 0 ? 7 : d })()
  type Status = { kind: 'vacation' | 'free' | 'available'; detail?: string }
  function statusFor(memberIdLocal: string, memberName?: string): Status {
    const p = profilesById[memberIdLocal]
    if (p?.vacation_until) {
      const until = new Date(p.vacation_until)
      until.setHours(23, 59, 59, 999)
      if (until.getTime() >= Date.now()) {
        const fmt = until.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
        return { kind: 'vacation', detail: `terug ${fmt}` }
      }
    }
    const localOff = lookupDaysOff(memberIdLocal, memberName)
    if (localOff.includes(todayIso)) return { kind: 'free', detail: 'vrij vandaag' }
    if (p?.days_off?.includes(todayCode)) return { kind: 'free', detail: 'vrij vandaag' }
    // Weekend (za=6, zo=7) is impliciet vrij — /team toggelt alleen
    // Mon-Fri, dus za/zo staan nooit in days_off maar zijn standaard
    // wel vrije dagen. Anders zou iedereen op zaterdag/zondag als
    // 'beschikbaar' getoond worden.
    if (todayIso === 6) return { kind: 'free', detail: 'weekend' }
    if (todayIso === 7) return { kind: 'free', detail: 'weekend' }
    return { kind: 'available' }
  }

  // Hours per member this week — list = alle leden waarvan
  // team_members.kind = 'yoko'; fallback op hardcoded set voor
  // pre-DB / extras. Zo verschijnt Manuel direct in 'Team vandaag'
  // zodra-ie via /team-admin is toegevoegd.
  const allMembersForHome: Array<{ id: string; name: string; color?: string; weeklyCapacity?: number }> = (() => {
    const seen = new Set<string>()
    const out: Array<{ id: string; name: string; color?: string; weeklyCapacity?: number }> = []
    for (const m of liveTeam) {
      if (m.id === 'unassigned') continue
      seen.add(m.id)
      if (m.hidden || m.inactive) continue
      out.push({ id: m.id, name: m.name, color: m.color, weeklyCapacity: m.weeklyCapacity })
    }
    for (const m of teamData.members) {
      if (seen.has(m.id) || m.id === 'unassigned') continue
      out.push(m)
    }
    return out
  })()
  const yokoMembers = allMembersForHome.filter(m => isYokoCrew(m.id))
  // Eén weekkeuze voor de To do's-kaart en het
  // Overbelast-overzicht gingen eerder uit elkaar lopen zodra je op
  // ‹ of › klikte — de eerste schoof mee, de tweede bleef op deze week.
  const weekStartTeam = (() => {
    const monday = getWeekStart(new Date())
    monday.setDate(monday.getDate() + weekOffset * 7)
    return monday
  })()
  // Wie toont de To do's-kaart, en uit wie kun je kiezen? De lijst volgt
  // dezelfde roster als de rest van Home, met jezelf bovenaan.
  const shownWeekMemberId = viewMemberId || memberId
  function chooseWeekPerson(id: string) {
    if (memberId && id !== memberId && id !== shownWeekMemberId) {
      const counts = { ...weekPicks, [id]: (weekPicks[id] || 0) + 1 }
      setWeekPicks(counts)
      try { localStorage.setItem(usageKey, JSON.stringify(counts)) } catch { /* Alleen deze sessie. */ }
    }
    setViewMemberId(id === memberId ? '' : id)
    setWeekPersonOpen(false)
  }
  const weekPeopleOptions = (() => {
    const options = allMembersForHome
      .filter(m => m.id !== 'unassigned')
      .map(m => ({ id: m.id, name: m.name }))
    const mine = options.filter(m => m.id === memberId)
    const assignments = new Map<string, number>()
    if (weekPersonOpen) for (const project of allProjects) {
      for (const id of project.ownerIds ?? []) assignments.set(id, (assignments.get(id) ?? 0) + 1)
    }
    const others = options.filter(m => m.id !== memberId).sort((a, b) =>
      (weekPicks[b.id] ?? 0) - (weekPicks[a.id] ?? 0) ||
      (!weekPicks[a.id] && (assignments.get(b.id) ?? 0) - (assignments.get(a.id) ?? 0)) ||
      a.name.localeCompare(b.name, 'nl'))
    return [...mine, ...others]
  })()
  const shownWeekName = weekPeopleOptions.find(m => m.id === shownWeekMemberId)?.name ?? 'je collega'

  function weekRange(lastDay: number) {
    const monday = new Date(weekStartTeam)
    const end = new Date(monday); end.setDate(end.getDate() + lastDay)
    const sameMonth = monday.getMonth() === end.getMonth()
    const from = monday.toLocaleDateString('nl-NL', sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })
    const to = end.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
    return `${from} – ${to}`
  }
  const weekRangeLabel = weekRange(4)
  const memberHoursThisWeek: Record<string, number> = {}
  for (const m of yokoMembers) {
    // Exact dezelfde telling als je eigen week-kaart hierboven. Zonder
    // `acceptedGoogleOnly` telde dit overzicht ook afspraken mee die de
    // persoonlijke kaart juist wegliet, en stond er op één scherm 37.7u
    // naast 39u voor dezelfde persoon in dezelfde week.
    const contribs = memberContributions(allProjects, m.id, weekStartTeam, { acceptedGoogleOnly: true })
    memberHoursThisWeek[m.id] = Math.round(contribs.reduce((s, c) => s + c.hours, 0) * 10) / 10
  }
  // Geen extra cap-schaling op days_off — weeklyCapacity is al wat de
  // gebruiker daadwerkelijk werkt. Vrije dagen worden al gerespecteerd
  // door de uren-distributie (die geeft 0u op off-days, dus 't totaal
  // dat in de week-cellen verschijnt klopt al). Dubbele schaling zou
  // 32u-cap nóg eens 4/5 maken = 25.6u, wat klopt niet.
  const overloadFor = (hours:Record<string,number>) => yokoMembers
    .map(m => {
      const cap = capacityOverrides[m.id] ?? profilesById[m.id]?.weekly_capacity ?? m.weeklyCapacity ?? 40
      const hrs = hours[m.id] ?? 0
      return { member: m, hours: hrs, cap, pct: cap > 0 ? Math.round((hrs / cap) * 100) : 0 }
    })
    .filter(x => x.hours > x.cap)
    .sort((a, b) => b.pct - a.pct)
  const overloaded=overloadFor(memberHoursThisWeek)

  // Team-totaal KPIs deze week (zelfde getal als bovenin /planning) zodat
  // je op één plek kunt zien hoeveel het team al volgepland staat.
  const teamKpis = (() => {
    let totalHours = 0
    let totalCap = 0
    for (const m of yokoMembers) {
      const cap = capacityOverrides[m.id] ?? profilesById[m.id]?.weekly_capacity ?? m.weeklyCapacity ?? 40
      const hrs = memberHoursThisWeek[m.id] ?? 0
      totalHours += hrs
      totalCap += cap
    }
    const pctUsed = totalCap > 0 ? Math.round((totalHours / totalCap) * 100) : 0
    return {
      totalHours: Math.round(totalHours * 10) / 10,
      totalCap,
      pctUsed,
    }
  })()

  // De begroeting volgt altijd je eigen kalender, niet de selectie in To do's.
  const welcomeStart = getWeekStart(new Date())
  const myNextWeekStart = new Date(welcomeStart); myNextWeekStart.setDate(myNextWeekStart.getDate() + 7)
  const ownCapacity = capacityOverrides[memberId] ?? profilesById[memberId]?.weekly_capacity
    ?? allMembersForHome.find(m=>m.id===memberId)?.weeklyCapacity ?? 40
  const myThisContribs = memberId
    ? memberContributions(allProjects, memberId, welcomeStart, { acceptedGoogleOnly: true }).slice().sort((a, b) => b.hours - a.hours)
    : []
  const myNextContribs = memberId ? memberContributions(allProjects, memberId, myNextWeekStart, { acceptedGoogleOnly: true }) : []
  const myThisHours = Math.round(myThisContribs.reduce((s, c) => s + c.hours, 0) * 10) / 10

  const firstNameOf = (id: string) =>
    liveTeam.find(m => m.id === id)?.name?.split(' ')[0]
    ?? teamData.members.find(m => m.id === id)?.name?.split(' ')[0]
    ?? null
  const r1 = (n: number) => Math.round(n * 10) / 10
  const cat = (c: typeof myThisContribs[number]) => effectiveCategory(
    { name: c.project.name, hours: c.hours, source: c.project.source },
    categoryOverrides[c.project.id],
  )
  // ── Day-aware partition: where are we in the week? ─────────────────────
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const firstDay=calendarDay(weekStartTeam)
  const deadlineItems=allDeadlines.filter(({date})=>{
    const day=Date.parse(date)/86400000
    return day>=firstDay && day<firstDay+7
  })
  const todayDay  = (today.getDay() + 6) % 7  // Mon=0..Sun=6
  const isWeekend = todayDay >= 5

  // Volg de persoonlijke werkdagen in plaats van alleen za/zo. De lokale
  // instelling uit Team is leidend; remote profieldagen vullen die aan.
  const memberNameForSchedule = liveTeam.find(m => m.id === memberId)?.name
    ?? teamData.members.find(m => m.id === memberId)?.name
    ?? profile?.name
  const personalDaysOff = new Set(lookupDaysOff(memberId, memberNameForSchedule))
  for (const code of profilesById[memberId]?.days_off ?? []) {
    const dayIndex = NL_DAY_CODES.indexOf(code.toLowerCase())
    if (dayIndex >= 0) personalDaysOff.add(dayIndex === 0 ? 7 : dayIndex)
  }
  const workWeekFinished = isWorkWeekFinished(new Date(), [...personalDaysOff])

  type GroupedProj = {
    name: string
    parentName?: string
    hours: number
    ownerIds: Set<string>
    startDay: number | null
    boardId: string
    parentItemId: string
    subitemId?: string
  }

  // Combine alleen bijdragen van hetzelfde achterliggende item. Alleen op
  // naam groeperen mengde bijvoorbeeld identieke subitems van twee
  // verschillende hoofdprojecten en verborg precies de context die je in
  // het welkomstbericht nodig hebt.
  const groupProjects = (contribs: typeof myThisContribs): GroupedProj[] => {
    const grouped = new Map<string, GroupedProj>()
    for (const c of contribs.filter(entry => cat(entry) === 'maken')) {
      const sd  = c.project.startDate ? new Date(c.project.startDate) : null
      const day = sd && !isNaN(sd.getTime()) ? (sd.getDay() + 6) % 7 : null
      const rawItemId = c.project.id.startsWith(`${c.project.board}__`)
        ? c.project.id.slice(c.project.board.length + 2)
        : c.project.id
      const focusId = c.project.completionParentItemId ?? rawItemId
      const subitem = c.project.completionSubitemId
      const parentName = c.project.parentName ?? c.project.parentProject?.name
      const key = [c.project.board, focusId, subitem ?? c.project.name.trim().toLowerCase()].join('::')
      const cur = grouped.get(key)
      if (cur) {
        cur.hours += c.hours
        for (const id of c.project.ownerIds || []) cur.ownerIds.add(id)
        if (!cur.parentName && parentName) cur.parentName = parentName
        if (day !== null && (cur.startDay === null || day < cur.startDay)) cur.startDay = day
      } else {
        grouped.set(key, { name: c.project.name, parentName, hours: c.hours,
          ownerIds: new Set(c.project.ownerIds || []), startDay: day,
          boardId: c.project.board, parentItemId: focusId, subitemId: subitem })
      }
    }
    return [...grouped.values()].sort((a, b) => b.hours - a.hours)
  }
  const groupedArr = groupProjects(myThisContribs)
  const nextWeekProjects = groupProjects(myNextContribs).slice(0, 3)

  const collaboratorNames = (ownerIds: Iterable<string>) => [...new Set(ownerIds)]
    .filter(id => id !== memberId)
    .map(firstNameOf)
    .filter((n): n is string => Boolean(n))

  const withNamesOf = (p: GroupedProj) => collaboratorNames(p.ownerIds)

  const pastProjects   = groupedArr.filter(p => p.startDay !== null && p.startDay <  todayDay).slice(0, 2)
  const todayProjects  = groupedArr.filter(p => p.startDay === todayDay).slice(0, 2)
  const futureProjects = groupedArr.filter(p => p.startDay !== null && p.startDay >  todayDay).slice(0, 2)
  const weekendProjects = isWeekend ? groupedArr.slice(0, 3) : []

  // Items that should have been wrapped up by today but are still active.
  // Limited to the past 14 days so we don't surface ancient projects.
  const fortnightAgoMs = today.getTime() - 14 * 86400000
  const behindSchedule = memberId
    ? allProjects
        .filter(p => (p.ownerIds || []).includes(memberId))
        .filter(p => {
          if (!p.endDate) return false
          const e = new Date(p.endDate); e.setHours(23, 59, 59, 999)
          return e.getTime() < today.getTime() && e.getTime() >= fortnightAgoMs
        })
        .filter(p => !projectDoneFor(p, memberId))
        .slice(0, 2)
    : []

  const meetingHours  = r1(myThisContribs.filter(c => cat(c) === 'meeting').reduce((s, c) => s + c.hours, 0))

  const otherSegments: string[] = []
  if (meetingHours  >= 0.5) otherSegments.push(`${meetingHours}u aan meetings`)
  const otherInfo = otherSegments.length > 0 ? joinAnd(otherSegments) : ''
  const focusHours = new Map<string, number>()
  for (const project of groupedArr) {
    const name = project.parentName || project.name
    focusHours.set(name, (focusHours.get(name) ?? 0) + project.hours)
  }
  const focus = [...focusHours].sort((a,b) => b[1]-a[1]).slice(0,2).map(([name]) => name)
  const planned = r1(groupedArr.reduce((sum,p) => sum + p.hours, 0) + meetingHours)
  const preview = [
    focus.length ? joinAnd(focus) : '',
    meetingHours ? meetingHours.toLocaleString('nl-NL') + ' uur aan meetings' : '',
  ].filter(Boolean).join(' · ')

  const hasAnyWeekProject = pastProjects.length + todayProjects.length + futureProjects.length + weekendProjects.length > 0
  const showSummary = !!memberId && (myThisContribs.length > 0 || myNextContribs.length > 0 || ownCapacity > 0 || behindSchedule.length > 0)
  const toneNext = ownCapacity > 0 ? homeWeekTone(myNextContribs, ownCapacity, 'next', categoryOverrides) : ''
  const slack = ownCapacity - myThisHours
  const suggestedIdea = ideas
    .filter(idea => idea.status === 'open')
    .sort((a, b) => {
      if (a.category === 'tussendoor' && b.category !== 'tussendoor') return -1
      if (b.category === 'tussendoor' && a.category !== 'tussendoor') return 1
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    })[0]
  const welcomeOverload = weekOffset === 0 ? overloaded : overloadFor(Object.fromEntries(yokoMembers.map(m=>[
    m.id, r1(memberContributions(allProjects, m.id, welcomeStart, { acceptedGoogleOnly: true }).reduce((sum,c)=>sum+c.hours,0)),
  ])))
  const busyColleague = welcomeOverload.find(person => person.member.id !== memberId)
  const suggestedTodo = todoSections
    .filter(section => section.id === 'ideeen' || section.id === 'socials'
      || ['ideeën', 'socials'].includes(section.title.trim().toLowerCase()))
    .flatMap(section => section.items
      .filter(item => !item.done)
      .map(item => ({ ...item, sectionId: section.id, sectionTitle: section.title })))[0]

  const spaceSuggestion = !workWeekFinished && slack >= 4
    ? suggestedIdea
      ? <>
          Je hebt deze week nog ongeveer {Math.round(slack)}u ruimte. Idee om op te pakken:{' '}
          <Link href={`/ideas?idea=${encodeURIComponent(suggestedIdea.id)}`} style={{ color: '#000', fontWeight: 800 }}>
            {suggestedIdea.title}
          </Link>.
        </>
      : busyColleague
        ? <>
            Je hebt deze week nog ongeveer {Math.round(slack)}u ruimte.{' '}
            <Link href="/planning" style={{ color: '#000', fontWeight: 800 }}>
              {busyColleague.member.name.split(' ')[0]} zit op {busyColleague.pct}%
            </Link>; misschien kun je daar iets overnemen.
          </>
        : suggestedTodo
          ? <>
              Je hebt deze week nog ongeveer {Math.round(slack)}u ruimte. In {suggestedTodo.sectionTitle} staat nog:{' '}
              <Link href="/todos" style={{ color: '#000', fontWeight: 800 }}>
                {(suggestedTodo.text ?? '').split('\n')[0]}
              </Link>.
            </>
          : null
    : null

  type ProjectMentionGroup = {
    key: string
    parentName?: string
    boardId: string
    parentItemId: string
    items: GroupedProj[]
  }

  // Zet subitems van hetzelfde hoofditem bij elkaar. Zo noemen we het
  // hoofditem eerst en slechts een keer: "Project: subitem A en subitem B".
  const groupProjectMentions = (items: GroupedProj[]): ProjectMentionGroup[] => {
    const groups: ProjectMentionGroup[] = []
    const byKey = new Map<string, ProjectMentionGroup>()
    for (const item of items) {
      const hasParent = Boolean(item.parentName && item.parentName !== item.name)
      const key = hasParent
        ? `parent:${item.boardId}:${item.parentItemId}`
        : `item:${item.boardId}:${item.parentItemId}:${item.subitemId ?? item.name}`
      let group = byKey.get(key)
      if (!group) {
        group = {
          key,
          parentName: hasParent ? item.parentName : undefined,
          boardId: item.boardId,
          parentItemId: item.parentItemId,
          items: [],
        }
        byKey.set(key, group)
        groups.push(group)
      }
      group.items.push(item)
    }
    return groups
  }

  // Render een komma/en-lijst, met per hoofditem de bijbehorende subitems.
  const renderProjects = (items: GroupedProj[], showCollabs = true) => groupProjectMentions(items).map((group, groupIndex, groups) => {
    const ownerIds = group.items.flatMap(item => [...item.ownerIds])
    const wn = showCollabs ? collaboratorNames(ownerIds) : []
    return (
      <span key={group.key}>
        {groupIndex > 0 && (groupIndex === groups.length - 1 ? ' en ' : ', ')}
        {group.parentName ? (
          <>
            <button type="button"
              onClick={() => setHomeDetail({ boardId: group.boardId, parentItemId: group.parentItemId })}
              style={{ border: 0, padding: 0, background: 'transparent', color: '#000', font: 'inherit', fontWeight: 800, textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}>
              {group.parentName}
            </button>
            {' '}
            <span className="home-summary-subitems" style={{ fontWeight: 500 }}>
              {'('}
              {group.items.map((item, itemIndex) => (
                <span key={`${group.key}:${item.subitemId ?? item.name}`}>
                  {itemIndex > 0 && (itemIndex === group.items.length - 1 ? ' en ' : ', ')}
                  <button type="button"
                    onClick={() => setHomeDetail({ boardId: item.boardId, parentItemId: item.parentItemId, subitemId: item.subitemId })}
                    style={{ border: 0, padding: 0, background: 'transparent', color: '#000', font: 'inherit', textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}>
                    {item.name}
                  </button>
                </span>
              ))}
              {wn.length > 0 && <> · met {joinAnd(wn)}</>}
              {')'}
            </span>
          </>
        ) : (
          <button type="button"
            onClick={() => setHomeDetail({ boardId: group.boardId, parentItemId: group.parentItemId, subitemId: group.items[0]?.subitemId })}
            style={{ border: 0, padding: 0, background: 'transparent', color: '#000', font: 'inherit', fontWeight: 800, textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}>
            {group.items[0]?.name}
          </button>
        )}
        {!group.parentName && wn.length > 0 && <> (met {joinAnd(wn)})</>}
      </span>
    )
  })

  const sections: Record<SectionId, React.ReactNode> = {
    taken: (
      <div style={card}>
        <div style={cardHeader}>
          <h2 style={{ margin: 0, fontSize: isMobile ? 16 : 14, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}><IconCheckList size={isMobile ? 17 : 15} />Jouw taken</h2>
          <Link href="/todos" style={cardLink}>Alle →</Link>
        </div>
        {memberId ? (
          <div style={{ padding: '6px 0 10px' }}>
            {openTodos.length === 0 ? (
              <p style={{ padding: '10px 20px', fontSize: 13, color: 'var(--text-muted)', margin: 0, fontStyle: 'italic' }}>Geen open taken 🎉</p>
            ) : homeBuckets.map(bucket => {
              const weeksOut    = homeWeeksFromThis(bucket.iso)
              const collapsible = weeksOut >= 2
              const override    = homeWeekToggle[bucket.iso]
              const expanded    = override === undefined ? !collapsible : override
              return (
                <div key={bucket.iso} style={{ marginBottom: 2 }}>
                  <div
                    onClick={collapsible ? () => setHomeWeekToggle(t => ({ ...t, [bucket.iso]: !expanded })) : undefined}
                    style={{
                      padding: '4px 20px 2px', fontSize: 10, fontWeight: 600,
                      color: 'var(--text-muted)', textTransform: 'uppercase',
                      letterSpacing: '0.06em', userSelect: 'none',
                      cursor: collapsible ? 'pointer' : 'default',
                      display: 'flex', alignItems: 'center', gap: 5,
                    }}>
                    {collapsible && (
                      <span style={{ fontSize: 8, lineHeight: 1, transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.12s', color: 'var(--text-muted)' }}>▶</span>
                    )}
                    <span>{bucket.label}</span>
                    <span style={{ fontWeight: 500, opacity: 0.7 }}>· {bucket.items.length}</span>
                  </div>
                  {expanded && bucket.items.map(t => (
                    <div key={t.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '3px 20px 3px 26px' }}>
                      <button onClick={() => toggleHomeTodo(t.id)}
                        title={t.done ? 'Markeer als open' : 'Markeer als afgerond'}
                        style={{
                          width: 18, height: 18, borderRadius: 4,
                          border: '2px solid var(--border)',
                          background: t.done ? 'var(--accent)' : 'transparent',
                          flexShrink: 0, marginTop: 1, padding: 0,
                          cursor: 'pointer', display: 'inline-flex',
                          alignItems: 'center', justifyContent: 'center',
                          color: '#fff', fontSize: 11, lineHeight: 1,
                        }}>{t.done ? '✓' : ''}</button>
                      <button type="button"
                        onClick={() => t.projectRef && openHomeItem(t.projectRef.board, t.projectRef.itemId)}
                        disabled={!t.projectRef}
                        title={t.projectRef ? `Open ${t.projectRef.name || t.text} op Home` : undefined}
                        style={{ flex: 1, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.3, display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, padding: 0, border: 0, background: 'transparent', textAlign: 'left', cursor: t.projectRef ? 'pointer' : 'default', fontFamily: 'inherit' }}>
                        {(() => {
                          const lines = (t.text ?? '').split('\n')
                          return <>
                            <span>{lines[0]}</span>
                            {lines.slice(1).map((l, i) => (
                              <span key={i} style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 500, lineHeight: 1.2 }}>{l}</span>
                            ))}
                          </>
                        })()}
                      </button>
                      {t.projectRef && (
                        <button type="button"
                          title={`Open '${t.projectRef.name || t.text}' op Home`}
                          onClick={() => openHomeItem(t.projectRef!.board, t.projectRef!.itemId)}
                          style={{
                            display: 'inline-flex', alignItems: 'center', gap: 5,
                            flexShrink: 0, fontSize: 9.5, fontWeight: 700,
                            letterSpacing: '0.05em', textTransform: 'uppercase',
                            padding: '2px 6px', borderRadius: 10,
                            background: (BOARD_COLORS[t.projectRef.board] ?? '#888') + '22',
                            border: `1px solid ${BOARD_COLORS[t.projectRef.board] ?? '#888'}55`,
                            color: BOARD_COLORS[t.projectRef.board] ?? 'var(--text-muted)',
                            textDecoration: 'none', marginTop: 1, cursor: 'pointer',
                          }}>
                          <span style={{ width: 6, height: 6, borderRadius: 2, background: BOARD_COLORS[t.projectRef.board] ?? '#888' }} />
                          {t.projectRef.board}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )
            })}
            {doneTodos.length > 0 && <div style={{ padding: '4px 20px', fontSize: 12, color: 'var(--text-muted)' }}>✓ {doneTodos.length} afgerond</div>}
            {/* Snelle invoer — direct vanuit home een taak aan jezelf
                toewijzen, zelfde bron als /todos pagina. */}
            <form onSubmit={e => { e.preventDefault(); addHomeTodo(newTodoText) }}
              style={{ padding: '8px 20px 0', display: 'flex', gap: 8 }}>
              <input value={newTodoText} onChange={e => setNewTodoText(e.target.value)}
                placeholder="+ Voeg toe of typ /…"
                style={{ flex: 1, fontSize: 13, padding: '6px 10px', borderRadius: 6,
                  border: '1px solid var(--border-light)', background: 'var(--bg-base)',
                  color: 'var(--text-primary)', outline: 'none' }} />
              {newTodoText.trim() && (
                <button type="submit"
                  style={{ padding: '6px 12px', borderRadius: 6, border: 'none',
                    background: 'var(--accent)', color: '#fff', fontSize: 12, fontWeight: 700,
                    cursor: 'pointer' }}>
                  Toevoegen
                </button>
              )}
            </form>
          </div>
        ) : (
          <p style={{ padding: '14px 20px', fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>Stel je profiel in om taken te zien.</p>
        )}
      </div>
    ),
    werkdruk: (
      <div style={card}>
        <div style={{ ...cardHeader, alignItems: 'center', flexWrap: 'nowrap' }}>
          <h2 style={{ margin: 0, fontSize: isMobile ? 16 : 14, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'baseline', gap: 8, whiteSpace: 'nowrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <IconHourglass size={isMobile ? 17 : 15} />
              To do&apos;s
              {/* Snel bij een collega kijken: avatar aanklikken en je ziet
                  diens week. Afvinken blijft voorbehouden aan je eigen
                  lijst — andermans taken wegstrepen hoort niet hier. */}
              <span style={{ position: 'relative', display: 'inline-flex' }} data-home-week-person>
                <button onClick={() => setWeekPersonOpen(open => !open)}
                  title={shownWeekMemberId === memberId ? 'Bekijk de week van een collega' : `Je kijkt bij ${shownWeekName} · klik om te wisselen`}
                  aria-label="Kies wiens week je ziet"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                  <UserAvatar memberId={shownWeekMemberId} size={20} />
                  <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>▾</span>
                </button>
                {weekPersonOpen && (
                  <div style={{ position: 'absolute', top: 26, left: 0, zIndex: 60, minWidth: 180, maxHeight: 280, overflowY: 'auto',
                    background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, boxShadow: '0 10px 30px rgba(0,0,0,0.3)', padding: 4 }}>
                    {weekPeopleOptions.map(person => (
                      <button key={person.id}
                        onClick={() => chooseWeekPerson(person.id)}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                          padding: '7px 9px', borderRadius: 7, border: 'none', cursor: 'pointer',
                          background: person.id === shownWeekMemberId ? 'var(--accent-light)' : 'transparent',
                          color: 'var(--text-primary)', fontSize: 13, fontWeight: person.id === shownWeekMemberId ? 700 : 500 }}>
                        <UserAvatar memberId={person.id} size={22} />
                        {person.name}{person.id === memberId ? ' (jij)' : ''}
                      </button>
                    ))}
                  </div>
                )}
              </span>
            </span>
            {/* Kleine datumlabel zodat je in één oogopslag ziet om welke week
                het gaat — vooral handig na een paar klikken op </>. */}
            {!isMobile && <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-muted)', letterSpacing: 0 }}>
              {weekRangeLabel}
            </span>}
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 4 : 8, marginLeft: 'auto' }}>
            <button onClick={() => setWeekOffset(o => o - 1)}
              title="Vorige week"
              style={{ background: 'none', border: '1px solid var(--border-light)', borderRadius: 6, color: 'var(--text-secondary)', cursor: 'pointer', width: 24, height: 24, padding: 0, fontSize: 13, fontWeight: 700, lineHeight: 1 }}>‹</button>
            <button onClick={() => setWeekOffset(0)}
              title="Naar deze week"
              style={{ background: weekOffset === 0 ? 'var(--accent-light)' : 'transparent', border: weekOffset === 0 ? '1px solid var(--accent)' : '1px solid var(--border-light)', borderRadius: 6, color: weekOffset === 0 ? 'var(--text-primary)' : 'var(--text-muted)', cursor: 'pointer', padding: '3px 7px', fontSize: 11, fontWeight: 600, minWidth: isMobile ? 76 : 90, textAlign: 'center', whiteSpace: 'nowrap' }}>
              {weekOffset === 0 ? 'Deze week' : weekOffset === -1 ? 'Vorige week' : weekOffset === 1 ? 'Volgende week' : `${weekOffset > 0 ? '+' : ''}${weekOffset} weken`}
            </button>
            <button onClick={() => setWeekOffset(o => o + 1)}
              title="Volgende week"
              style={{ background: 'none', border: '1px solid var(--border-light)', borderRadius: 6, color: 'var(--text-secondary)', cursor: 'pointer', width: 24, height: 24, padding: 0, fontSize: 13, fontWeight: 700, lineHeight: 1 }}>›</button>
          </div>
        </div>
        <div style={{ padding: '16px 20px 14px' }}>
          {memberId ? (
            <>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, marginBottom: 10 }}>
                <span style={{ fontSize: 36, fontWeight: 900, color: 'var(--text-primary)', letterSpacing: '-0.04em' }}>{weekHours}</span>
                <span style={{ fontSize: 15, color: 'var(--text-muted)' }}>/ {weekCapacity} uur</span>
                {weekCapacity > 0 && weekHours > weekCapacity && (
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#C4453A', background: 'rgba(196,69,58,0.15)', padding: '2px 8px', borderRadius: 10, marginLeft: 'auto' }}>
                    ⚠ Overbelast
                  </span>
                )}
              </div>
              {weekItems.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic' }}>Geen gepland werk</p>
              ) : (() => {
                const catOf = (i: WorkloadItem) => effectiveCategory(i, categoryOverrides[i.id])
                const meetingHours  = weekItems.filter(i => catOf(i) === 'meeting').reduce((s, i) => s + i.hours, 0)
                // 'overhead' heet in de rest van de app 'Overige maken' en
                // stond hier als losse, meestal lege balk 'overhead' — dat zei
                // niemand iets. De uren tellen gewoon bij maken, zodat het
                // totaal blijft kloppen; de categorie zelf blijft bestaan voor
                // de bestaande data en de popovers in de planning.
                const makenHours    = weekItems
                  .filter(i => catOf(i) === 'maken' || catOf(i) === 'overhead')
                  .reduce((s, i) => s + i.hours, 0)
                const vrijHours     = weekItems.filter(i => catOf(i) === 'vrij').reduce((s, i) => s + i.hours, 0)
                const total = meetingHours + makenHours + vrijHours
                const r = (n: number) => Math.round(n * 10) / 10
                const cap = Math.max(weekCapacity, total)  // bar is at least the total so overflow stays visible
                return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {/* One bar: segments per category, relative to capacity */}
                  <div>
                    <div style={{ display: 'flex', height: 7, borderRadius: 4, overflow: 'hidden', background: 'var(--border)', marginBottom: 8 }}>
                      <div style={{ width: cap > 0 ? `${(makenHours/cap)*100}%` : 0, background: '#5fa06e', transition: 'width 0.4s ease' }} />
                      <div style={{ width: cap > 0 ? `${(meetingHours/cap)*100}%` : 0, background: '#D8B62E', transition: 'width 0.4s ease' }} />
                      <div style={{ width: cap > 0 ? `${(vrijHours/cap)*100}%` : 0, background: '#3db883', transition: 'width 0.4s ease' }} />
                    </div>
                    <div style={{ display: 'flex', gap: 14, fontSize: 11.5, color: 'var(--text-muted)', flexWrap: 'wrap' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#5fa06e' }} />
                        <strong style={{ color: 'var(--text-primary)' }}>{r(makenHours)}u</strong> maken
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#D8B62E' }} />
                        <strong style={{ color: 'var(--text-primary)' }}>{r(meetingHours)}u</strong> meetings
                      </span>
                      {vrijHours > 0 && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#3db883' }} />
                          <strong style={{ color: 'var(--text-primary)' }}>{r(vrijHours)}u</strong> vrij
                        </span>
                      )}
                    </div>
                  </div>
                  {(['Maandag','Dinsdag','Woensdag','Donderdag','Vrijdag','Zaterdag','Zondag'] as const).map((dayLabel, dayIdx) => {
                    const dayItems = weekItems.filter(i => i.day === dayIdx).slice().sort((a, b) => {
                      const aT = a.startTime ?? null
                      const bT = b.startTime ?? null
                      if (aT && !bT) return -1
                      if (!aT && bT) return 1
                      if (aT && bT) return aT.localeCompare(bT)
                      return a.name.localeCompare(b.name)
                    })
                    if (dayItems.length === 0) return null
                    const dayTotal = Math.round(dayItems.reduce((s, i) => s + i.hours, 0) * 10) / 10
                    const isPast = weekOffset === 0 && dayIdx < todayDay
                    const Day = isPast ? 'details' : 'div'
                    const Heading = isPast ? 'summary' : 'div'
                    return (
                      <Day key={shownWeekMemberId + ':' + dayIdx} className={isPast ? storyCss.pastDay : undefined}>
                        <Heading style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: isPast ? 0 : 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <span>{dayLabel}</span>
                          <span style={{ fontWeight: 600, color: 'var(--text-muted)' }}>{dayTotal}u</span>
                        </Heading>
                        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {dayItems.map((item, i) => (
                            <WorkloadItemRow key={i} item={item}
                              override={categoryOverrides[item.id] ?? null}
                              readOnly={shownWeekMemberId !== memberId}
                              onToggleDone={toggleWorkloadDone} />
                          ))}
                        </ul>
                      </Day>
                    )
                  })}
                </div>
                )
              })()}
            </>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>Stel je profiel in om werkdruk te zien.</p>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8,
          padding: '10px 20px 14px', borderTop: '1px solid var(--border-light)' }}>
          <Link href="/planning"
            style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)',
              background: 'var(--bg-card)', color: 'var(--text-primary)', textDecoration: 'none',
              textAlign: 'center', fontSize: 12, fontWeight: 700 }}>
            Planning →
          </Link>
          <Link href="/todos"
            style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)',
              background: 'var(--bg-card)', color: 'var(--text-primary)', textDecoration: 'none',
              textAlign: 'center', fontSize: 12, fontWeight: 700 }}>
            Alle to do&apos;s →
          </Link>
        </div>
      </div>
    ),
    team: (() => {
      // Splits Yoko-team (vaste medewerkers) en freelancers. Freelancers
      // tonen we ALLEEN als ze vandaag werk hebben (eigenaar van een
      // project waarvan today binnen [startDate, endDate] valt). Anders
      // wordt de lijst een onbruikbaar lange waslijst van inactieve
      // freelancers waarmee je nooit hebt gewerkt.
      const now = new Date()
      const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      const hasWorkToday = (memberId: string) => allProjects.some(p => {
        if (!p.ownerIds.includes(memberId)) return false
        const block = ownerBlock(p, memberId, undefined, categoryOverrides[p.id])
        const s = block?.startDate ?? p.startDate; const e = block?.endDate ?? p.endDate ?? s
        if (!s) return false
        return todayIso >= s && todayIso <= (e ?? s)
      })
      return <TeamTodayCard
        members={allMembersForHome.map(member => ({ ...member, yoko: isYokoCrew(member.id), activeToday: hasWorkToday(member.id) }))}
        sections={teamSections} statusFor={statusFor} />
    })(),
    deadlines: (
      <div role="region" aria-label="Deadlines" style={{ ...card, containerType: 'inline-size' }}>
        <div style={cardHeader}>
          <h2 style={{ margin: 0, fontSize: isMobile ? 16 : 14, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}><IconClock size={isMobile ? 17 : 15} />Deadlines {weekOffset===0?'deze week':weekRange(6)}</h2>
        </div>
        <div style={{ padding: '6px 0 10px', maxHeight:360, overflowY:'auto' }}>
          {deadlineItems.length === 0 ? (
            <p style={{ padding: '10px 18px', fontSize: 13, color: 'var(--text-muted)', margin: 0, fontStyle: 'italic' }}>Geen deadlines in deze week.</p>
          ) : deadlineItems.map(({ board, item, parent, date }) => {
            const days = Date.parse(date)/86400000-calendarDay(today)
            const done = item.status==='Done' || parent?.status==='Done'
            const tone = done ? { bg: 'transparent', fg:'var(--text-muted)' }
                       : days <= 1 ? { bg: 'rgba(196,69,58,0.15)', fg: '#C4453A' }
                       : days <= 3 ? { bg: 'rgba(255,123,36,0.15)', fg: '#a05400' }
                       :              { bg: 'transparent', fg: 'var(--text-muted)' }
            const owners = (item.ownerIds ?? []).slice(0, 3)
            return (
              <button type="button" key={JSON.stringify([board,parent?.id,item.id])}
                onClick={() => setHomeDetail({ boardId: board, parentItemId: parent?.id ?? item.id, subitemId: parent ? item.id : undefined })}
                title={`Open '${item.name}' op Home`}
                style={{ width: '100%', border: 0, background: 'transparent', fontFamily: 'inherit', cursor: 'pointer', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 9, padding: '6px 18px', textDecoration: 'none', textAlign: 'left' }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: BOARD_COLORS[board] ?? 'var(--accent)', flexShrink: 0 }} />
                <span style={{ flex: '1 0 90px', fontSize: 13, color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>
                  {parent && <small style={{display:'block',color:'var(--text-muted)'}}>{parent.name}</small>}
                  {item.name}
                </span>
                <div style={{ display: 'flex', flexShrink: 0 }}>
                  {owners.map((id, i) => (
                    <span key={id} style={{ marginLeft: i === 0 ? 0 : -6 }}>
                      <UserAvatar memberId={id} size={20} style={{ border: '2px solid var(--bg-card)' }} borderless={false} />
                    </span>
                  ))}
                </div>
                <span style={{ fontSize: 11, fontWeight: 700, color: tone.fg, background: tone.bg, padding: '2px 8px', borderRadius: 6, whiteSpace: 'nowrap' }}>
                  <time dateTime={date}>{done ? 'Afgerond' : days < 0 ? `${Math.abs(days)}d te laat` : days === 0 ? 'vandaag' : days === 1 ? 'morgen' : fmtDate(date+'T12:00:00')}</time>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    ),
    overload: (
      <div style={{ ...card, containerType: 'inline-size' }}>
        <div className={storyCss.loadHeader} style={{ ...cardHeader, flexWrap: 'wrap', gap: 8 }}>
          {/* Krappe kop: titel, weekkeuze, percentage. Het losse
              datumbereik stond ernaast te breken over drie regels en het
              aantal uren stond er dubbelop naast het percentage — die
              twee zitten nu in de weekknop en in de tooltip. */}
          <h2 style={{ margin: 0, fontSize: isMobile ? 16 : 14, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
            <IconAlert size={isMobile ? 17 : 15} />
            Overbelast
          </h2>
          <div className={storyCss.loadWeek} style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto', flexShrink: 0 }}>
            <button onClick={() => setWeekOffset(o => o - 1)} title="Vorige week"
              style={{ background: 'none', border: '1px solid var(--border-light)', borderRadius: 6, color: 'var(--text-secondary)', cursor: 'pointer', width: 24, height: 24, padding: 0, fontSize: 13, fontWeight: 700, lineHeight: 1 }}>‹</button>
            {/* Deze week in woorden, elke andere week als datumbereik —
                dan weet je waar de pijltjes je gebracht hebben zonder een
                tweede label ernaast. */}
            <button onClick={() => setWeekOffset(0)} title={weekOffset === 0 ? `Deze week · ${weekRangeLabel}` : `${weekRangeLabel} · klik voor deze week`}
              style={{ background: weekOffset === 0 ? 'var(--accent-light)' : 'transparent', border: weekOffset === 0 ? '1px solid var(--accent)' : '1px solid var(--border-light)', borderRadius: 6, color: weekOffset === 0 ? 'var(--text-primary)' : 'var(--text-muted)', cursor: 'pointer', padding: '3px 7px', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }}>
              {weekOffset === 0 ? 'Deze week' : weekRangeLabel}
            </button>
            <button onClick={() => setWeekOffset(o => o + 1)} title="Volgende week"
              style={{ background: 'none', border: '1px solid var(--border-light)', borderRadius: 6, color: 'var(--text-secondary)', cursor: 'pointer', width: 24, height: 24, padding: 0, fontSize: 13, fontWeight: 700, lineHeight: 1 }}>›</button>
          </div>
          <strong title={`${teamKpis.totalHours} van ${teamKpis.totalCap} uur ingepland`}
            style={{ color: teamKpis.pctUsed > 100 ? '#C4453A' : 'var(--text-primary)', fontSize: 14, fontWeight: 800, flexShrink: 0, whiteSpace: 'nowrap' }}>
            {teamKpis.pctUsed}%
          </strong>
        </div>
        <div style={{ padding: '6px 0 10px' }}>
          {overloaded.length === 0 ? (
            <p style={{ padding: '10px 18px', fontSize: 13, color: 'var(--text-muted)', margin: 0, fontStyle: 'italic' }}>Iedereen onder cap deze week 👌</p>
          ) : overloaded.map(o => (
            <div key={o.member.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 9, padding: '6px 18px' }}>
              <UserAvatar memberId={o.member.id} size={22} />
              <Link href={`/profile/${o.member.id}`} style={{ flex: '1 0 64px', fontSize: 13, color: 'var(--text-primary)', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {o.member.name}
              </Link>
              <div className={storyCss.loadBar} style={{ flex: 1, height: 5, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${Math.min(o.pct, 100)}%`, background: '#C4453A' }} />
              </div>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#C4453A', background: 'rgba(196,69,58,0.15)', padding: '2px 8px', borderRadius: 6, whiteSpace: 'nowrap' }}>
                {o.hours}u / {o.cap}u
              </span>
            </div>
          ))}
        </div>
      </div>
    ),
    paginas: (
      <div style={card}>
        <div style={cardHeader}>
          <h2 style={{ margin: 0, fontSize: isMobile ? 16 : 14, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>📑 Pagina&apos;s</h2>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', rowGap: 10, padding: '10px 0 12px' }}>
          {QUICK_LINKS.groups.map(g => (
            <div key={g.name}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', padding: '4px 18px 4px' }}>
                {g.name}
              </div>
              {g.items.map(item => (
                <Link key={item.href} href={item.href}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 18px', textDecoration: 'none', color: 'var(--text-primary)', fontSize: 14 }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                  <span style={{ fontSize: 16 }}>{item.emoji}</span>
                  <span>{item.label}</span>
                </Link>
              ))}
            </div>
          ))}
        </div>
      </div>
    ),
  }

  const weekCards = <div className={storyCss.weekCards}>
    {sectionOrder.includes('deadlines') && sections.deadlines}
    {sectionOrder.includes('overload') && sections.overload}
  </div>
  const pairWeeks = !editOrder && sectionOrder.includes('deadlines') &&
    sectionOrder.indexOf('overload') === sectionOrder.indexOf('deadlines') + 1
  const storyCard = memberId && <RenderStories key={memberId} viewer={memberId} {...studioFeed} open={s => setHomeDetail({ boardId: s.board, parentItemId: s.itemId, subitemId: s.subId })} />
  return (
    <div style={{ maxWidth: 1680, marginInline:'auto', padding: isMobile ? '16px 16px 60px' : '40px clamp(20px, 2.5vw, 44px) 100px' }}>

      {isMobile && <HomePullRefresh />}
      <div className={storyCss.hero}>
      <div className={storyCss.stack}>
      {/* ── Greeting ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 12,
        paddingLeft: isMobile ? 56 : 0,
        marginBottom: isMobile ? 0 : showSummary ? 6 : 24 }}>
        {memberId && (
          <UserAvatar memberId={memberId} size={isMobile ? 34 : 60}
            onClick={e => showMember(memberId, e)} />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: isMobile ? 20 : 34, fontWeight: 900, color: 'var(--text-primary)', margin: '0 0 5px', letterSpacing: '-0.04em',
            // Op mobiel forceren we één regel — "Goedemiddag, Menno" mag
            // niet over twee regels lopen, dat oogde rommelig. Bij echt
            // smalle schermen of een lange naam komt er een ellipsis.
            whiteSpace: isMobile ? 'nowrap' : 'normal',
            overflow:   isMobile ? 'hidden' : undefined,
            textOverflow: isMobile ? 'ellipsis' : undefined }}>
            {greeting}{firstName ? `, ${firstName}` : ''}
          </h1>
          <p style={{ margin: 0, fontSize: isMobile ? 13 : 15, color: 'var(--text-muted)' }}>
            {new Date().toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>
        </div>
        {!isMobile && <div style={{ position: 'relative', flexShrink: 0 }}>
          <button onClick={() => setHomeMenuOpen(o => !o)}
            title="Meer acties" aria-label="Meer acties"
            style={{ width: 36, height: 36, borderRadius: 8, border: '1px solid var(--border)',
              background: homeMenuOpen ? 'var(--bg-hover)' : 'var(--bg-card)',
              color: 'var(--text-secondary)', fontSize: 18, fontWeight: 700,
              lineHeight: 1, cursor: 'pointer' }}>
            ⋯
          </button>
          {homeMenuOpen && (
            <>
              <div onClick={() => setHomeMenuOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 98 }} />
              <div style={{ position: 'absolute', top: 42, right: 0, zIndex: 99,
                width: 220, padding: 6, borderRadius: 10,
                border: '1px solid var(--border)', background: 'var(--bg-card)',
                boxShadow: '0 10px 28px rgba(0,0,0,0.2)' }}>
                <button type="button" onClick={()=>{setHomeMenuOpen(false);refreshHome()}}
                  style={{display:'block',width:'100%',padding:'10px 12px',textAlign:'left',color:'inherit',background:'none',border:0,cursor:'pointer'}}>
                  Pagina vernieuwen
                </button>
                {memberId && (
                  <div onClick={() => setHomeMenuOpen(false)}>
                    <VacationButton variant="row" />
                  </div>
                )}
              </div>
            </>
          )}
        </div>}
      </div>

      {/* ── Yellow week summary card ── */}
      {showSummary && (
        <details data-testid="week-summary" className={storyCss.welcome} onToggle={event=>{
          const card=event.currentTarget
          const next=card.querySelector('details')
          if(!card.open && next)next.open=false
        }}>
          <summary>
            <span className={storyCss.weekPreview}>
              <strong>Deze week{planned > 0 && ' · ' + planned.toLocaleString('nl-NL') + ' uur ingepland'}</strong>
              <span>{preview || 'Geen werk of meetings ingepland.'}</span>
            </span>
          </summary>
          <div className={storyCss.weekBody}>
            <p style={{ margin: 0 }}>
              {workWeekFinished ? (
                <>
                  Je werkweek zit erop.
                  {groupedArr.length > 0 && (
                    <> Deze week ging het vooral over {renderProjects(groupedArr.slice(0, 3))}.</>
                  )}
                </>
              ) : isWeekend ? (
                <>
                  Lekker weekend!
                  {weekendProjects.length > 0 && (
                    <> Deze week ging het vooral over {renderProjects(weekendProjects)}.</>
                  )}
                </>
              ) : (
                <>
                  {pastProjects.length > 0 && (
                    <>Tot nu toe deze week heb je gewerkt aan {renderProjects(pastProjects)}. </>
                  )}
                  {todayProjects.length > 0 && (
                    <>
                      {pastProjects.length > 0 ? 'Vandaag staat ' : 'Vandaag begint met '}
                      {renderProjects(todayProjects)} op de planning.{' '}
                    </>
                  )}
                  {futureProjects.length > 0 && (
                    <>
                      {(pastProjects.length > 0 || todayProjects.length > 0)
                        ? 'Voor de rest van de week komt nog '
                        : 'Deze week komt nog '}
                      {renderProjects(futureProjects)}.
                    </>
                  )}
                </>
              )}
            </p>
            {!workWeekFinished && !isWeekend && !hasAnyWeekProject && !otherInfo && (
              <p>Deze week staat er nog geen maakwerk ingepland.</p>
            )}
            {otherInfo && (
              <p>Deze week heb je {otherInfo}.</p>
            )}
            {behindSchedule.length > 0 && (
              <p style={{ margin: 0 }}>
                Check even:{' '}
                {behindSchedule.map((p, i) => {
                  const rawItemId = p.id.startsWith(`${p.board}__`) ? p.id.slice(p.board.length + 2) : p.id
                  const focusId = p.completionParentItemId ?? rawItemId
                  const parentLabel = p.parentName ?? p.parentProject?.name
                  return (
                    <span key={p.id}>
                      {i > 0 && (i === behindSchedule.length - 1 ? ' en ' : ', ')}
                      <button type="button"
                        onClick={() => setHomeDetail({ boardId: p.board, parentItemId: focusId, subitemId: p.completionSubitemId })}
                        style={{ border: 0, padding: 0, background: 'transparent', color: '#000', font: 'inherit', fontWeight: 800, textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}>
                        {p.name}
                        {parentLabel && parentLabel !== p.name && (
                          <span style={{ fontWeight: 600, opacity: .72 }}> ↳ {parentLabel}</span>
                        )}
                      </button>
                    </span>
                  )
                })}
                {' '}{behindSchedule.length === 1 ? 'staat' : 'staan'} nog op actief terwijl de einddatum al voorbij is — afronden? ⏳
              </p>
            )}
            {spaceSuggestion && <p>{spaceSuggestion}</p>}
            <details>
              <summary>Volgende week</summary>
              {toneNext && <p>{toneNext[0].toUpperCase()+toneNext.slice(1)}.</p>}
              {nextWeekProjects.length > 0 ? (
                <p>Op de planning: {renderProjects(nextWeekProjects)}.</p>
              ) : !toneNext && <p>Er staat nog geen maakwerk ingepland.</p>}
            </details>
          </div>
        </details>
      )}

      {!isMobile && sectionOrder.includes('werkdruk') && sections.werkdruk}
      </div>
      <div className={storyCss.stack}>
      {storyCard}
      {!isMobile && weekCards}
      {!isMobile && sectionOrder.includes('team') && sections.team}
      </div>
      </div>
      {!isMobile && sectionOrder.includes('paginas') && sections.paginas}
      {isMobile && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {sectionOrder.filter(id => id !== 'taken' && !(pairWeeks && id === 'overload')).map((id, i, visible) => (
            <div key={id}>
              {editOrder && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginBottom: 6 }}>
                  <button onClick={() => moveSection(id, -1)} disabled={i === 0}
                    style={reorderBtn(i === 0)}>↑</button>
                  <button onClick={() => moveSection(id, 1)} disabled={i === visible.length - 1}
                    style={reorderBtn(i === visible.length - 1)}>↓</button>
                </div>
              )}
              {pairWeeks && id === 'deadlines' ? weekCards : sections[id]}
            </div>
          ))}
        </div>
      )}

      {homeDetail && (
        <LinkedItemDetailDrawer
          {...homeDetail}
          onClose={() => setHomeDetail(null)}
        />
      )}

    </div>
  )
}

const reorderBtn = (disabled: boolean): React.CSSProperties => ({
  width: 36, height: 36, borderRadius: 8,
  border: '1px solid var(--border)',
  background: disabled ? 'var(--bg-hover)' : 'var(--bg-card)',
  color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
  fontSize: 16, fontWeight: 700,
  cursor: disabled ? 'not-allowed' : 'pointer',
  opacity: disabled ? 0.4 : 1,
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  padding: 0,
})
