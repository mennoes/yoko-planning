'use client'

import { changeDeadline } from '@/lib/changeDeadline'
import { ownerBlock, blockHours, adjustOwnerBlock, type OwnerBlock } from '@/lib/workload'
import PlanningDeadlines from '@/components/PlanningDeadlines'
import { Fragment, memo, useCallback, useState, useMemo, useEffect, useId, useLayoutEffect, useRef, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useMemberPopup } from '@/components/MemberPopup'
import { useUndo } from '@/components/UndoContext'
import teamData          from '@/data/team.json'
import { loadGroups, saveGroups, boardUndo, addDays, BOARD_NAMES, moveItemToBoard, subscribeRemoteBoard, pullBoardFromRemote, softDeleteItem, restoreTrashItem } from '@/lib/boardStore'
import { BOARD_CONFIGS, type BoardItem } from '@/lib/boards'
import { getWeekStart, getWeeks, getWeekLabel, BOARD_COLORS, groupsToProjects, countsAsAcceptedWork, blocksWorkCapacity, vrijOwnHours, type Project, type TeamMember } from '@/lib/workload'
import { placePlanningBars } from '@/lib/planningBarLayout'
import { positionHoursPopover } from '@/lib/planningHoursPopover'
import { groupPlanningHours, nestPlanningHours } from '@/lib/planningHoursBreakdown'
import { planningBarInk } from '@/lib/planningBarContrast'
import { setVrijDaysFromProjects, isVrijDayForMember } from '@/lib/vrijDays'
import { vrijHoursForOverlap } from '@/lib/freeCapacity'
import { planningBarHeightRatio, planningBarPixelHeight } from '@/lib/planningBarHeight'
import { loadOwnerExcludes, excludeOwner, onOwnerExcludesChange } from '@/lib/ownerOverrides'

// Helper voor synchrone off-day-check binnen render. Leest dezelfde
// localStorage-cache als countWorkdaysMs, plus 'n Vrij-event-check.
function isOffDayInline(memberId: string, date: Date): boolean {
  const dow = date.getDay()
  if (dow === 0 || dow === 6) return true
  // Days-off uit profile UITGESCHAKELD — was bron van 'maandag toont
  // niks' bug doordat de localStorage cache stale/foutief kon zijn.
  // Vrij-events blijven gerespecteerd (dynamische detectie via boards).
  if (isVrijDayForMember(memberId, date)) return true
  return false
}
import { loadCapacities, setCapacity, onCapacitiesChange, pullCapacities } from '@/lib/capacitiesStore'
import {
  CAT_COLOR,
  effectiveCategory, isVrijTitle,
  loadCategoryOverrides, setCategoryOverride, onCategoryOverridesChange,
  type WorkloadCategory,
} from '@/lib/workloadCategory'
import { openExclusivePopover, closeExclusivePopover, onExclusivePopoverChange } from '@/lib/popoverState'
import { createNotification } from '@/lib/notificationsStore'
import { logItemActivity, logItemCreated } from '@/lib/itemActivity'
import { autoMoveDoneItems } from '@/lib/doneAutoMove'
import { ItemHistory } from '@/components/ItemHistory'
import { LinksRow } from '@/components/LinksRow'
import { useProfile }    from '@/components/ProfileContext'
import { useTeamPhotos } from '@/components/TeamPhotosContext'
import { useTeam } from '@/components/TeamContext'
import { upsertTeamMember } from '@/lib/teamStore'
import { DistributionPie } from '@/components/DistributionPie'
import { normalizeOwnerHours, rebalanceOwnerHours } from '@/lib/ownerHours'
import { effectiveDetailOwners, relevantOwnerHours } from '@/lib/relevantOwners'
import { useIsMobile }   from '@/lib/useIsMobile'
import { downloadIcs }   from '@/lib/ical'
import { logActivity }   from '@/lib/activityLog'
import {
  IconMore, IconUsers, IconBoard, IconRange, IconShare,
  IconDownload, IconSort, IconChevronLeft, IconChevronRight,
  IconEye, IconEyeOff,
} from '@/components/Icon'
import { GoogleBadge } from '@/components/GoogleBadge'
import { UserAvatar } from '@/components/UserAvatar'
import { DatumVeld } from '@/components/DatumVeld'
import { DateRangeCell } from '@/components/DateRangeCell'
import { useTeamGroups } from '@/components/useTeamGroups'
import { isBaseSectionId } from '@/lib/teamGroups'
import { PersonalCompletionSection } from '@/components/PersonalCompletionSection'
import { completionTargetForProject, completeLinkedTask, loadPersonalCompletion } from '@/lib/personalCompletionClient'
import { onCommentsUpdate } from '@/lib/commentsStore'
import { useCompletedOwners } from '@/components/useCompletedOwners'
import { completionContext, type CompletionTarget } from '@/lib/personalCompletion'
import type { BoardGroup, ColumnDef } from '@/lib/boards'
import { getBoardConfig, pullBoardsFromRemote } from '@/lib/boardsRegistry'
import { planningDetailHours } from '@/lib/planningDetailHours'
import { membersWithWorkInWindow, FREELANCER_ACTIVE_DAYS } from '@/lib/freelancerActivity'
// De kolom-indeling van de tijdlijn woont in lib/timelineCols.ts, zodat de
// Tijdlijn-weergave van één agenda dezelfde rekenkunde gebruikt.
import {
  NL_MON, NL_DAY, ZOOM_COL_W, ZOOM_COUNT, HISTORY_BACK,
  buildCols, getMonthGroupsFromCols, weekMonthBands, dateToWeekPx,
  type Col, type ZoomLevel,
} from '@/lib/timelineCols'

// ─── Types ────────────────────────────────────────────────────────────────────
type ViewSize  = 'compact' | 'large'

// ─── Static layout constants ──────────────────────────────────────────────────
const NAME_W   = 196
const MONTH_RULER_H = 22
const NAME_PAD = 28
// Bar-hoogte (in px) standaard. Schaalbaar via rowZoomPct in PlanningPage —
// die scale wordt als prop doorgegeven aan TimelineBars / WeekTimeGrid /
// DraggableBar zodat de gebruiker live verticaal kan in/uitzoomen.
const BAR_H    = 32
// Krappe gap tussen bars — 1px. Lane-hoogte is dynamisch (zie
// TimelineBars/hoursScaleRatio: elke lane past zich al aan zijn eigen
// inhoud aan), dus een kleinere gap kost geen extra witruimte-risico
// meer — die zat altijd al in de vaste-pitch-benadering, niet hier.
const BAR_GAP  = 1
const HANDLE_W = 8
const ITEM_COLOR_PALETTE = [
  '#579bfc','#0086c0','#9c7ee8','#784bd1','#e2445c','#bb3354','#ff642e',
  '#ff7a00','#ffcb00','#cab641','#00c875','#037f4c','#ff5ac4','#9aadbd',
]

// Gedeelde uren-per-dag → hoogte-ratio, gebruikt door zowel DraggableBar
// (Week/Overzicht-zoom) als de all-day-pills in WeekTimeGrid (Dag-zoom).
// Lineaire schaal maakt verschillen nadrukkelijker dan de oude sqrt:
// 2u/dag=29%, 4u=53%, 6u=76%, 8u=100%. De renderers houden een
// minimale klikbare hoogte aan; skyline-packing volgt de echte hoogte.
function hoursScaleRatio(project: Project, memberId?: string): number {
  // Vrij (vakantie, hemelvaart, …) is altijd 'de hele dag vrij' (8u),
  // ongeacht wat estHours toevallig zegt (soms 0 in de data) — dus 100%,
  // exact zoals een echte 8u/dag-werkdag.
  if (blocksWorkCapacity(project)) return 1.0
  const owners = Math.max(1, project.ownerIds.filter(id => id !== 'unassigned').length)
  const memberHours = memberId && project.ownerHours && memberId in project.ownerHours
    ? Number(project.ownerHours[memberId]) || 0
    : (project.estHours || 0) / owners
  const personal = memberId && (project.ownerWorkPeriods?.[memberId] || project.ownerDayOffsets?.[memberId] != null)
    ? ownerBlock(project, memberId, undefined, loadCategoryOverrides()[project.id]) : null
  return planningBarHeightRatio({
    hours: memberHours,
    startDate: personal?.startDate ?? project.startDate,
    endDate: personal?.endDate ?? project.endDate,
  })
}

// ─── View-size presets ────────────────────────────────────────────────────────
function vc(vs: ViewSize) {
  if (vs === 'large') return { cs: 90, or: 41, hh: 116, av: 58 }
  return                     { cs: 58, or: 26, hh:  78, av: 44 }
}
// Column widths per zoom
// 'dag' = Google-Agenda-stijl Week (dagkolommen). Wijder zodat eventblokken
// met owner + naam goed leesbaar zijn (zoals Google Cal week-view).
// How many columns of history to render before today on first load.
// Voor de Week-view (dag-zoom) 7 dagen terug + 14 vooruit (totaal 21 dagen
// in cols). Initial auto-scroll plaatst 'vandaag' aan de linkerkant van het
// viewport, maar je kunt door naar links te scrollen óók de afgelopen week
// inzien — zonder eerst de jump-back-knop te hoeven gebruiken.
// Column counts per zoom
// Week-zoom: 21 dagen = 7 dagen historie + vandaag + 13 dagen vooruit (zie
// HISTORY_BACK). Overzicht (week-zoom) en maand-fallback hun bredere range.

// ─── Column generators ────────────────────────────────────────────────────────




// ─── Month grouping row (for week/day zoom) ───────────────────────────────────

// Werkdag-teller (ma-vr) tussen twee timestamps, beide uiteinden incl.
// Sla Vrij-dagen hier NIET over: projecten die tijdens vakantie gepland
// blijven moeten naast de geblokkeerde vakantie-uren als conflict zichtbaar
// zijn in de werkdruk, in plaats van stilletjes tot 0u te verdwijnen.
function countWorkdaysMs(startMs: number, endMs: number): number {
  if (endMs < startMs) return 0
  let count = 0
  const start = new Date(startMs); start.setHours(0, 0, 0, 0)
  const end   = new Date(endMs);   end.setHours(0, 0, 0, 0)
  // Gebruik kalenderdagen en geen vaste stappen van 24 uur. Rond de
  // zomer-/wintertijd is een lokale dag 23 of 25 uur; een milliseconde-loop
  // kon daardoor dezelfde kalenderdag tweemaal meetellen en projecturen over
  // meerdere weekbollen samen boven het itemtotaal laten uitkomen.
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay()
    if (dow === 0 || dow === 6) continue
    count++
  }
  return count
}

// ─── Hours in arbitrary range ─────────────────────────────────────────────────
function hoursInRange(project: Project, memberId: string, rs: Date, re: Date, categoryOverride?: string | null): number {
  const block = ownerBlock(project, memberId, undefined, categoryOverride)
  if (block) return blockHours(block, rs, re)
  if (!project.ownerIds.includes(memberId)) return 0
  if (!project.startDate || !project.endDate) return 0
  const pS = new Date(project.startDate)
  const pE = new Date(project.endDate); pE.setHours(23,59,59,999)
  if (re < pS || rs > pE) return 0
  const oS = rs > pS ? rs : pS
  const oE = re < pE ? re : pE
  // Werkdagen tellen (ma-vr). Weekend = 0u, ook als 't project er overheen
  // loopt. Voorkomt dat een ma-vr-project z'n vrijdag-uren naar zaterdag
  // duwt in de werkdruk-cellen.
  // Naast naam-patroon ook de groepsnaam en expliciete categorie gebruiken
  // voor vakantieblokken met een neutrale titel (bv. 'Zwitserland').
  // Een expliciete categorie wint altijd van de groepsnaam. Meetings die
  // ooit per ongeluk in de groep 'Vrij' zijn beland mogen nooit als 8u
  // afwezigheid tellen wanneer ze als Meeting zijn geclassificeerd.
  const isVrij = blocksWorkCapacity(project, categoryOverride)
  // Gebruik voor de noemer exact dezelfde werkdagen als voor de overlap.
  const totalWork = countWorkdaysMs(pS.getTime(), pE.getTime())
  if (totalWork === 0) return 0
  const overlapWork = countWorkdaysMs(oS.getTime(), oE.getTime())
  if (overlapWork === 0) return 0
  // Vrij is geen projectinspanning maar geblokkeerde capaciteit. Een hele
  // vrije werkdag telt daarom als 8u per toegewezen persoon, ook als het
  // agenda-item zelf 0 geschatte uren heeft (zoals Google all-day events).
  // Vul je er zelf uren in, dan tellen die — zie vrijHoursForOverlap.
  if (isVrij) return vrijHoursForOverlap({
    overlapWorkdays: overlapWork,
    totalWorkdays: totalWork,
    ownHours: vrijOwnHours(project, memberId),
    allowOwnHours: project.source !== 'google',
  })
  const fraction  = overlapWork / totalWork
  // Per-owner override: als ownerHours[memberId] is gezet (via de pie-chart),
  // dan is dát het deel van deze persoon. Anders gelijkmatig verdelen.
  const myShare = project.ownerHours && memberId in project.ownerHours
    ? Number(project.ownerHours[memberId]) || 0
    : project.estHours / Math.max(project.ownerIds.length, 1)
  return Math.round(fraction * myShare * 10) / 10
}

type CellContribution = { project: Project; hours: number; isVrij: boolean }

/**
 * Werkdruk per (lid × kolom) voor de hele tijdlijn.
 *
 * Bewust per PROJECT gerekend en niet per cel. De cel-variant was
 * `leden × kolommen × projecten`, en omdat de planning 104 kolommen opspant
 * (twee jaar) liep dat met een paar honderd projecten al in de honderden
 * milliseconden per render — bij elke statewijziging opnieuw. Per project
 * zoeken we nu alleen de kolommen op die het écht overlapt, en de dingen die
 * per project constant zijn (datums parsen, werkdagen-totaal, vrij-check)
 * berekenen we één keer in plaats van voor iedere cel opnieuw.
 *
 * De uitkomst is identiek aan de oude cel-variant, inclusief de vololgorde
 * binnen een cel: projecten worden in dezelfde volgorde doorlopen.
 */
// Freelancers die in de komende twee weken met ons werken. De sectie
// 'Freelancers' staat standaard dicht — handig tegen een lange lijst,
// maar daardoor zag je ook niet wie er nú meedraait. Deze set houden we
// zichtbaar terwijl de rest ingeklapt blijft.
const ACTIVE_FREELANCER_DAYS = 14

function membersWithWorkSoon(projects: Project[], days = ACTIVE_FREELANCER_DAYS, now = new Date()): Set<string> {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const until = from + days * 86400000 + 86399999
  const ids = new Set<string>()
  for (const project of projects) {
    if (project.status === 'done') continue
    const startIso = project.startDate ?? project.endDate
    const endIso = project.endDate ?? project.startDate
    if (!startIso || !endIso) continue
    const start = new Date(startIso).getTime()
    const end = new Date(endIso).getTime() + 86399999
    if (Number.isNaN(start) || Number.isNaN(end)) continue
    // Overlapt het werk het venster? Dus ook iets dat vorige week begon
    // en nog doorloopt telt mee — dat is werk dat nú gebeurt.
    if (end < from || start > until) continue
    for (const ownerId of project.ownerIds) ids.add(ownerId)
  }
  return ids
}

function contributionsPerCell(
  team: TeamMember[], cols: Col[], projects: Project[], overrides: Record<string, string>,
): Map<string, CellContribution[]> {
  const result = new Map<string, CellContribution[]>()
  if (cols.length === 0) return result
  const memberIds = new Set(team.map(m => m.id))
  const colStart = cols.map(c => c.rangeStart.getTime())
  const colEnd   = cols.map(c => c.rangeEnd.getTime())

  for (const project of projects) {
    if (!project.startDate || !project.endDate) continue
    // Zelfde regel als Home en je eigen week-kaart: een Google-afspraak
    // telt alleen mee voor wie 'm heeft geaccepteerd. Zonder deze filter
    // stond er in de planning een ander urentotaal dan in To do's — voor
    // dezelfde persoon in dezelfde week.
    const owners = project.ownerIds.filter(id => memberIds.has(id) && countsAsAcceptedWork(project, id, true))
    if (owners.length === 0) continue

    const pS = new Date(project.startDate)
    const pE = new Date(project.endDate); pE.setHours(23, 59, 59, 999)
    const pSms = pS.getTime(), pEms = pE.getTime()
    const totalWork = countWorkdaysMs(pSms, pEms)
    if (totalWork === 0) continue
    const explicitCategory = overrides[project.id]
    const isVrij = blocksWorkCapacity(project, explicitCategory)

    // Eerste kolom die op of ná de projectstart eindigt; daarna doorlopen tot
    // een kolom voorbij het projecteinde begint.
    let lo = 0, hi = cols.length - 1, first = cols.length
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (colEnd[mid] >= pSms) { first = mid; hi = mid - 1 } else lo = mid + 1
    }
    const overlaps: Array<{ columnIndex: number; workdays: number }> = []
    for (let i = first; i < cols.length && colStart[i] <= pEms; i++) {
      const overlapWork = countWorkdaysMs(
        colStart[i] > pSms ? colStart[i] : pSms,
        colEnd[i]   < pEms ? colEnd[i]   : pEms,
      )
      if (overlapWork === 0) continue
      overlaps.push({ columnIndex: i, workdays: overlapWork })
    }

    const visibleWorkdays = overlaps.reduce((sum, overlap) => sum + overlap.workdays, 0)
    for (const memberId of owners) {
      const block = ownerBlock(project, memberId, undefined, explicitCategory)
      const myShare = project.ownerHours && memberId in project.ownerHours
        ? Number(project.ownerHours[memberId]) || 0
        : project.estHours / Math.max(project.ownerIds.length, 1)
      const vrijUren = vrijOwnHours(project, memberId)
      const hoursByOverlap = overlaps.map(overlap => block
        ? blockHours(block, cols[overlap.columnIndex].rangeStart, cols[overlap.columnIndex].rangeEnd)
        : isVrij
        ? vrijHoursForOverlap({
            overlapWorkdays: overlap.workdays,
            totalWorkdays: totalWork,
            ownHours: vrijUren,
            allowOwnHours: project.source !== 'google',
          })
        : Math.round((overlap.workdays / totalWork) * myShare * 10) / 10)

      // Als de zichtbare kolommen het hele project beslaan, corrigeer dan de
      // afronding in de laatste cel. Zo blijven ook de getoonde weekbollen
      // samen exact gelijk aan iemands aandeel (geen 56,1u voor een item van
      // 56u). Bij een gedeeltelijk zichtbare periode corrigeren we bewust
      // niet naar het volledige projecttotaal.
      if (!block && !isVrij && visibleWorkdays === totalWork && hoursByOverlap.length > 0) {
        const roundedTotal = hoursByOverlap.reduce((sum, hours) => sum + hours, 0)
        const last = hoursByOverlap.length - 1
        hoursByOverlap[last] = Math.round((hoursByOverlap[last] + myShare - roundedTotal) * 10) / 10
      }

      overlaps.forEach((overlap, overlapIndex) => {
        const hours = hoursByOverlap[overlapIndex]
        if (hours <= 0) return
        const key = `${memberId}\u0000${cols[overlap.columnIndex].key}`
        const cell = result.get(key)
        const contribution = { project, hours, isVrij }
        if (cell) cell.push(contribution)
        else result.set(key, [contribution])
      })
    }
  }
  return result
}

// groupsToProjects is gedeeld met de home-werkdruk via lib/workload.ts —
// beide pagina's gebruikten bijna identieke logica maar de home-versie
// skipte subitems waardoor recurring meetings als één multi-week-project
// telden i.p.v. losse instances per dag. Eén bron, één gedrag.

function fmtIso(iso: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  return `${d.getDate()} ${NL_MON[d.getMonth()]}.`
}

// ─── Member avatar ────────────────────────────────────────────────────────────
function MemberAvatar({ member, size }: { member: TeamMember; size: number }) {
  const { showMember } = useMemberPopup()
  return (
    <span onClick={e => showMember(member.id, e)} title="Klik voor profiel" style={{ cursor: 'pointer', display: 'inline-flex', flexShrink: 0 }}>
      <UserAvatar memberId={member.id} size={size} />
    </span>
  )
}

// ─── Workload circle ──────────────────────────────────────────────────────────
function WorkloadCircleSvg({ pct, cs, or: outerR, hasLeave = false }: { pct: number; cs: number; or: number; hasLeave?: boolean }) {
  const cx    = cs / 2, cy = cs / 2
  const color = hasLeave ? CAT_COLOR.vrij : pct > 1 ? '#e2445c' : '#579bfc'
  // Vergroot het visuele verschil tussen rustig en druk. Een lineaire
  // oppervlaktecurve (sqrt op de straal) maakte 25%, 50% en 75% te veel
  // hetzelfde. Met deze nadrukkelijkere straalcurve blijven rustige weken
  // echt klein, terwijl drukke weken duidelijk naar de buitenring groeien.
  const ratio = Math.min(Math.max(pct, 0), 1)
  const fillR = pct > 0
    ? Math.max(2, (outerR - 1) * Math.pow(ratio, 0.78))
    : 0
  const overloadGrowth = pct > 1 ? 1 + Math.min(0.14, (pct - 1) * 0.16) : 1
  const aFillR = Math.min(cs / 2 - 1, fillR * overloadGrowth)
  return (
    <svg width={cs} height={cs} viewBox={`0 0 ${cs} ${cs}`} style={{ display: 'block' }}>
      <circle cx={cx} cy={cy} r={outerR} fill={color + '25'} />
      {pct > 0 && <circle cx={cx} cy={cy} r={aFillR} fill={color} />}
    </svg>
  )
}

// ─── Workload cell ────────────────────────────────────────────────────────────
function contributionTotal(contributions: readonly CellContribution[]): number {
  return Math.round(contributions.reduce((sum, c) => sum + c.hours, 0) * 10) / 10
}

function WorkloadBreakdown({ member, col, anchor, contributions, capacity, onClose, onOpenItem }: {
  member: TeamMember; col: Col; anchor: HTMLButtonElement; contributions: readonly CellContribution[]; capacity: number
  onClose: () => void; onOpenItem: (project: Project) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current
    if (!panel) return
    if (!panel.matches(':popover-open')) panel.showPopover()
    function reposition() {
      if (!panel) return
      const { width, height } = panel.getBoundingClientRect()
      const { left, top } = positionHoursPopover(anchor.getBoundingClientRect(), width, height, window.innerWidth, window.innerHeight)
      panel.style.left = `${left}px`
      panel.style.top = `${top}px`
    }
    function handleScroll(event: Event) {
      if (event.target instanceof Node && panel?.contains(event.target)) return
      // Focusing the popover (or bringing its trigger into view) can itself
      // queue a scroll event. Keep the panel open and follow the trigger.
      if (panel?.matches(':popover-open')) reposition()
    }
    reposition()
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [anchor, contributions.length])
  const total = contributionTotal(contributions)
  const overrides = loadCategoryOverrides()
  const groups = groupPlanningHours(contributions, ({ project }) => {
    const override = overrides[project.id]
    if (blocksWorkCapacity(project, override)) return 'free'
    return effectiveCategory({ name: project.name, hours: project.estHours, source: project.source }, override) === 'meeting'
      ? 'meeting' : 'work'
  })
  const groupLabels = { work: 'Werk', meeting: 'Meetings', free: 'Vrij' }
  const groupColors = { work: CAT_COLOR.maken, meeting: CAT_COLOR.meeting, free: CAT_COLOR.vrij }
  const agendaName = (project: Project) => getBoardConfig(project.board)?.name ?? project.board
  const format = (n: number) => n.toLocaleString('nl-NL', { maximumFractionDigits: 1 })
  const sections = groups.map(({ key, rows }) => ({
    key, rows, total: rows.reduce((sum, { contribution }) => sum + contribution.hours, 0),
    projects: key === 'meeting' ? [] : nestPlanningHours(rows, ({ contribution: { project } }) => ({
      id: project.id, parent: project.parentProject,
    })).map(item => ({ ...item, hours: item.rows.reduce((sum, { contribution }) => sum + contribution.hours, 0) }))
      .sort((a, b) => b.hours - a.hours),
  }))
  const workloadScale = Math.max(1, capacity, sections.reduce((sum, section) => sum + section.total, 0))
  const itemRow = (project: Project, hours: number, label = project.name, comparison?: number) => (
    <button type="button" className="planning-hours-row" aria-haspopup="dialog" onClick={() => onOpenItem(project)}
      title={`${project.name} · ${agendaName(project)}`}>
      <span className="planning-hours-label">{label}</span>
      {comparison !== undefined && <span className="planning-hours-comparison" aria-hidden="true">
        <span style={{ width: `${comparison}%` }} />
      </span>}
      <span className="planning-hours-number">{format(hours)} u</span>
    </button>
  )
  const date = (d: Date) => d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
  const period = date(col.rangeStart) === date(col.rangeEnd)
    ? date(col.rangeStart) : `${date(col.rangeStart)} – ${date(col.rangeEnd)}`
  return (
    <div ref={ref} popover="auto" role="dialog" aria-labelledby="planning-hours-title" className="planning-hours"
      onToggle={event => { if (event.newState === 'closed') onClose() }}>
      <header className="planning-hours-header">
        <h2 id="planning-hours-title">{member.name}<small>{period} {col.rangeStart.getFullYear()}</small></h2>
        <button type="button" className="planning-hours-close" aria-label="Sluit urenspecificatie" onClick={() => ref.current?.hidePopover()}>×</button>
      </header>
      <div className="planning-hours-content">
        <p className="planning-hours-capacity"><strong>{format(total)}</strong><span>/ {format(capacity)} uur</span></p>
        <div className="planning-hours-meter" aria-hidden="true">
          {sections.map(({ key, total }) => <span key={key} style={{ width: `${total / workloadScale * 100}%`, background: groupColors[key] }} />)}
        </div>
        {sections.map(({ key, rows, projects, total: sectionTotal }) => (
          <section className={`planning-hours-section planning-hours-section--${key}`} key={key}
            style={{ '--planning-hours-category': groupColors[key] } as CSSProperties}>
            <h3><span>{groupLabels[key]}</span><span className="planning-hours-number">{format(sectionTotal)} u</span></h3>
            <ul className="planning-hours-list">
              {key === 'meeting' ? rows.map(({ contribution: { project, hours } }) => (
                <li key={project.id}>{itemRow(project, hours)}</li>
              )) : projects.map(({ id, parent, rows: itemRows, hours }) => (
                <li key={id} className="planning-hours-project">
                  {itemRow(parent ?? itemRows[0].contribution.project, hours, undefined,
                    key === 'work' && projects.length > 1 && projects[0].hours > 0 ? hours / projects[0].hours * 100 : undefined)}
                  {parent && <ul className="planning-hours-children">
                    {itemRows.map(({ contribution: { project, hours } }) => (
                      <li key={project.id}>{itemRow(project, hours, project.id === parent.id ? 'Uren op hoofditem' : project.name)}</li>
                    ))}
                  </ul>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}

const WorkloadCell = memo(function WorkloadCell({ total, capacity, cs, or: outerR, hasLeave, onToggle, expanded, onBreakdown }: {
  total: number; capacity: number; hasLeave: boolean
  cs: number; or: number
  /** Klik op de bol klapt de persoon open of dicht. */
  onToggle?: () => void
  expanded?: boolean
  onBreakdown?: (anchor: HTMLButtonElement) => void
}) {
  const pct = capacity > 0 ? total / capacity : 0

  // Eén visualisatie voor alle zoom-niveaus: workload-cirkel met uren-
  // label. Vroeger had dag-zoom een eigen volle-cel tint, maar dat brak
  // de continuïteit met Overzicht — nu zie je per dag dezelfde bol als
  // per week, alleen kleiner.
  //
  // De bol opende eerder een lijstje met een categoriekiezer (Maken /
  // Overige maken / Meeting / Vrij). Dat is eruit: je wil het werk van
  // die week gewoon zien staan, en dat is precies wat uitklappen doet.
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 1, position: 'relative' }}>
      <button
        onClick={event => { event.stopPropagation(); onToggle?.() }}
        title={`${hasLeave ? 'Vrij ingepland · ' : ''}${expanded ? 'Inklappen' : 'Uitklappen'}`}
        style={{
          background: 'none', border: 'none', cursor: onToggle ? 'pointer' : 'default',
          padding: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
        }}>
        <WorkloadCircleSvg pct={pct} cs={cs} or={outerR} hasLeave={hasLeave} />
      </button>
      {total > 0 && <button type="button" aria-haspopup="dialog" aria-label={`${total}u · toon uren per item`} title="Toon uren per item"
        onClick={event => { event.stopPropagation(); onBreakdown?.(event.currentTarget) }}
        style={{ padding: '1px 3px', border: 0, background: 'transparent', cursor: 'pointer', textDecoration: 'underline',
          textUnderlineOffset: 2, fontSize: cs > 60 ? 12 : 10, fontWeight: 700, color: hasLeave ? CAT_COLOR.vrij : pct > 1 ? '#e2445c' : 'var(--text-muted)', lineHeight: 1 }}>
        {total}u
      </button>}
    </div>
  )
})

// ─── Draggable timeline bar ───────────────────────────────────────────────────
type DragInfo = { mode: 'move' | 'start' | 'end'; startX: number; startY: number; origStart: string | null; origEnd: string | null }
type DragGhost = { left: number; width: number; startDate: string | null; endDate: string | null }

function formatDragDate(iso: string | null): string {
  if (!iso) return 'Geen datum'
  const d = new Date(`${iso}T12:00:00`)
  if (isNaN(d.getTime())) return iso
  return d.toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' })
}

// Volgt de horizontale scroll-positie van de dichtstbijzijnde scrollende
// ancestor van `ref` zodat een lange bar-titel mee kan schuiven (Google-
// Cal-stijl). Gedeeld door DraggableBar en de dag-zoom event-bar: elke
// zichtbare bar had voorheen z'n EIGEN scroll-listener op dezelfde
// container, die bij elke ruwe scroll-tick z'n eigen React state zette —
// met tientallen/honderden bars tegelijk in beeld (Overzicht met een
// volledig team) meetbare scroll-jank. RAF-throttle capt elke bar op
// hooguit één update per animatieframe, ongeacht hoe vaak de browser
// native scroll-events afvuurt.
function useScrollLeftOf(ref: { current: HTMLElement | null }): number {
  const [scrollLeft, setScrollLeft] = useState(0)
  useEffect(() => {
    let el: HTMLElement | null = ref.current
    while (el && el !== document.body) {
      const s = getComputedStyle(el)
      if (/auto|scroll/.test(s.overflowX) || /auto|scroll/.test(s.overflow)) break
      el = el.parentElement
    }
    if (!el || el === document.body) return
    const scroller = el
    let raf: number | null = null
    const update = () => {
      if (raf != null) return
      raf = requestAnimationFrame(() => {
        raf = null
        setScrollLeft(scroller.scrollLeft)
      })
    }
    setScrollLeft(scroller.scrollLeft)
    scroller.addEventListener('scroll', update, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', update)
      if (raf != null) cancelAnimationFrame(raf)
    }
  }, [ref])
  return scrollLeft
}

// Losse VANDAAG-pill + rand-indicator, buiten PlanningPage's eigen
// render-cyclus. De positie wordt rechtstreeks op de DOM-nodes gezet;
// zo hoeft React tijdens scrollen niet te renderen en blijft de lijn
// exact aan de tijdlijn vastzitten.
function TodayMarker({ gridRef, nowOffset, nameW, namePad, zoom, cols, goToday }: {
  gridRef: { current: HTMLDivElement | null }
  nowOffset: number | null
  nameW: number
  namePad: number
  zoom: ZoomLevel
  cols: Col[]
  goToday: () => void
}) {
  const lineRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    let raf: number | null = null
    const updateNow = () => {
      raf = null
      const line = lineRef.current
      const button = buttonRef.current
      if (!line || !button) return

      let edge: 'left' | 'right' | null = null
      if (nowOffset === null) {
        const nowMs = Date.now()
        const first = cols[0]?.rangeStart.getTime()
        const last = cols[cols.length - 1]?.rangeEnd.getTime()
        edge = first != null && nowMs < first ? 'left' : last != null && nowMs > last ? 'right' : null
      } else {
        const screenX = nowOffset - el.scrollLeft
        if (screenX < nameW + namePad) edge = 'left'
        else if (screenX > el.clientWidth) edge = 'right'
      }

      const hidden = !edge && nowOffset === null
      line.style.display = hidden ? 'none' : 'block'
      button.style.display = hidden ? 'none' : 'block'
      if (hidden) return

      line.style.left = edge === 'left' ? `${nameW + namePad}px` : edge === 'right' ? 'auto' : `${nowOffset! - el.scrollLeft}px`
      line.style.right = edge === 'right' ? '0px' : 'auto'
      button.style.left = edge === 'left' ? `${nameW + namePad + 6}px` : edge === 'right' ? 'auto' : `${nowOffset! - el.scrollLeft - 32}px`
      button.style.right = edge === 'right' ? '6px' : 'auto'
      button.style.width = edge ? 'auto' : '64px'
      button.style.padding = edge ? '2px 9px' : '2px 0'
      button.textContent = `VANDAAG ${edge === 'left' ? '←' : edge === 'right' ? '→' : ''}`
    }
    const update = () => {
      if (raf !== null) return
      raf = requestAnimationFrame(updateNow)
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [gridRef, nowOffset, nameW, namePad, cols])

  return (
    <>
      {/* Eén zichtbare lijn voor zowel vandaag in beeld als aan de rand.
          De scroll-content heeft alleen een onzichtbaar geometrie-anker;
          anders verschijnt bij de linkergrens een tweede lijn in de
          sticky naamkolom. */}
      <div ref={lineRef} aria-hidden style={{
        position: 'absolute', top: 0, bottom: 0,
        left: nowOffset ?? 0,
        width: 0, borderLeft: '2px solid var(--yellow)', zIndex: 19,
        pointerEvents: 'none', boxShadow: '0 0 0 0.5px rgba(216,182,46,0.4)',
      }} />
      {/* Eén gedeelde overlay voor de normale en geklemde variant. Zo
          verandert bij horizontaal scrollen alleen de x-positie/tekst en
          nooit de verticale layout van de sticky headers eronder. */}
      <button ref={buttonRef} onClick={goToday} title="Klik om naar vandaag te gaan" style={{
        // Vandaag staat bovenaan, ter hoogte van de datum in de kolomkop
        // (bv. 'aug. 24 - 30'). Dagweergave heeft daarnaast nog een
        // maandgroeprij erboven, dus krijgt een grotere offset. Beide
        // edge-varianten gebruiken exact dezelfde top en verspringen niet.
        position: 'absolute', top: zoom === 'dag' ? 82 : zoom === 'week' ? MONTH_RULER_H + 4 : 4,
        left: (nowOffset ?? 0) - 32, width: 64,
        zIndex: 80, padding: '2px 0', borderRadius: 999, border: 'none',
        background: 'var(--yellow)', color: '#1a1a1a',
        boxShadow: '0 2px 6px rgba(216,182,46,0.4)',
        fontSize: 9.5, fontWeight: 800, lineHeight: 1.2, letterSpacing: '0.08em', cursor: 'pointer',
        whiteSpace: 'nowrap', textAlign: 'center',
      }}>
        VANDAAG
      </button>
    </>
  )
}

function DraggableBar({ onPlace, project, memberId, team, left, width, colW, small, laneH, stackH, laneIdx, scaleByHours, barHeightOverride, topOverride, hideStartHandle, hideEndHandle, onDragEnd, onClick, onReassign }: {
  onPlace?: (project: Project, offset: number | undefined, span?: number) => void
  project: Project; memberId: string
  team?: TeamMember[]
  left: number; width: number; colW: number
  small?: boolean
  // Wanneer scaleByHours=true (week/overzicht zoom) schaalt de bar-hoogte mee
  // met estHours: 8u = volledige laneH, 4u = halve laneH, etc. Bars worden
  // dan bottom-anchored gerenderd zodat de korte bovenkant van langere
  // events zichtbaar uitsteekt — een mini-staafdiagram per dag.
  laneH?: number
  // Wrapper-stack-hoogte (alle lanes samen). Gebruikt voor 't cappen
  // van lane-positionering zodat 'n hoge laneIdx niet voorbij 't einde
  // van de stapel-wrapper schuift. Default = laneH.
  stackH?: number
  // laneIdx wordt gebruikt om items zonder startTime een kleine
  // verticale offset te geven zodat ze niet allemaal bovenop elkaar
  // landen — net iets gestackt voor leesbaarheid.
  laneIdx?: number
  scaleByHours?: boolean
  // TimelineBars berekent bij variabele-lane-hoogte de definitieve hoogte
  // + top-positie zelf (per-lane gedimensioneerd op de hoogste bewoner
  // i.p.v. een vaste pitch voor alle lanes — anders blijft er onder een
  // kort item altijd dode ruimte over tot de vaste pitch-grens). Als
  // deze gezet zijn WINNEN ze van de eigen ratio-/laneIdx-berekening
  // hieronder, zodat de sqrt-curve niet dubbel wordt toegepast.
  barHeightOverride?: number
  topOverride?: number
  hideStartHandle?: boolean
  hideEndHandle?: boolean
  onDragEnd:  (s: string | null, e: string | null) => void
  onClick:    () => void
  onReassign?: (project: Project, fromMemberId: string, toMemberId: string) => void
}) {
  const availH = (laneH ?? BAR_H + BAR_GAP) - BAR_GAP
  // Bar-hoogte volgt nu de lane-hoogte (laneH - gap) i.p.v. de vaste
  // BAR_H-constante, zodat verticale zoom (rowScale op TimelineBars) ook
  // in dag-zoom doorwerkt. Meeting-pills blijven 10px.
  const baseH  = small ? 10 : Math.max(14, availH)
  // Ook gebruikt voor de z-index-regel hieronder (1-dag-items altijd op
  // top t.o.v. meerdaagse balken).
  const projectDays = (() => {
    if (!project.startDate || !project.endDate) return 1
    const s = new Date(project.startDate).getTime()
    const e = new Date(project.endDate).getTime()
    return Math.max(1, Math.round((e - s) / 86400000) + 1)
  })()
  // Hoogte schaalt op uren-PER-DAG (via hoursScaleRatio — gedeeld met de
  // all-day-pills in WeekTimeGrid), niet op het totaal van het project.
  // Een 20u project dat 2.5 maanden loopt is ~16 minuten/dag, niet een
  // volle werkdag.
  const scaledH = scaleByHours
    ? planningBarPixelHeight(availH, hoursScaleRatio(project, memberId))
    : baseH
  const barH   = barHeightOverride ?? (scaleByHours ? scaledH : baseH)
  // Categorie 'vrij' (vakantie, hemelvaart, verlof, …) krijgt een aparte
  // groene look + palmboom-prefix zodat in één oogopslag duidelijk is dat
  // iemand niet werkt op die dagen — overruled meeting-geel en bord-kleur.
  const category = effectiveCategory(
    { name: project.name, hours: project.estHours ?? 0, source: project.source },
    loadCategoryOverrides()[project.id] ?? null,
  )
  const isVrij = category === 'vrij'
  const isMeeting = category === 'meeting'
  // Meetings (small=true) get the yellow accent so they stand apart from
  // real project bars in the timeline at a glance.
  const color   = isVrij
    ? CAT_COLOR.vrij
    : (small ? '#D8B62E' : (project.color ?? BOARD_COLORS[project.board] ?? '#888'))
  const ink = planningBarInk(color)
  const barTextShadow = ink === '#fff'
    ? '0 1px 2px rgba(0,0,0,0.82), 0 0 1px rgba(0,0,0,0.72)'
    : '0 1px 1px rgba(255,255,255,0.42)'
  // Multi-owner-visualisatie: bij meerdere eigenaars splitsen we de
  // bar-fill in horizontale segmenten naar verhouding van ownerHours.
  // 't deel WAT JIJ moet doen krijgt de volle item-kleur, andermans
  // deel staat faded. Outline om de hele bar zodat je de volle extent
  // nog steeds ziet. Een 'Np'-pill rechts toont 't aantal mensen.
  // Meetings overslaan: voor meetings telt 'wie er bij is' niet als
  // werklast-verdeling — iedereen die in de meeting zit doet de hele
  // meeting, geen gesplitste uren. Geen Np-pill, geen gradient.
  const realOwners = project.ownerIds.filter(id => id !== 'unassigned')
  const ownerCount = realOwners.length
  const isMultiOwner = !isVrij && !isMeeting && !small && ownerCount > 1
  const ownerSegments: { id: string; isMe: boolean; pct: number }[] = (() => {
    if (!isMultiOwner) return []
    const oh = project.ownerHours ?? {}
    const totalAssigned = realOwners.reduce((s, id) => s + (Number(oh[id]) || 0), 0)
    const fallback = (project.estHours || ownerCount) / ownerCount
    // Sorteer 'mijn' aandeel altijd helemaal links — dan zie je in één
    // oogopslag jouw stuk zonder visueel te hoeven zoeken.
    const sorted = [...realOwners].sort((a, b) => {
      if (a === memberId && b !== memberId) return -1
      if (b === memberId && a !== memberId) return 1
      return 0
    })
    const list = sorted.map(id => ({
      id,
      isMe: id === memberId,
      hours: totalAssigned > 0 ? (Number(oh[id]) || 0) : fallback,
    }))
    const sum = list.reduce((s, x) => s + x.hours, 0) || 1
    return list.map(x => ({ id: x.id, isMe: x.isMe, pct: (x.hours / sum) * 100 }))
  })()
  const [previewOffset, setPreviewOffset] = useState<number | null>(null)
  const [previewSpan, setPreviewSpan] = useState<number>()
  const storedOffset = project.ownerWorkPeriods?.[memberId]?.start ?? project.ownerDayOffsets?.[memberId]
  const block = isMultiOwner ? ownerBlock(project, memberId, previewOffset ?? storedOffset ?? 0, category, previewSpan) : null
  const canPlace = block && onPlace && project.status === 'active'
  const blockLeft = block ? 100 * block.start / block.days.length : 0
  const blockWidth = block ? 100 * block.span / block.days.length : 0
  const multiOwnerGradient = block
    ? `linear-gradient(to right, ${color}4d 0% ${blockLeft}%, ${color}ff ${blockLeft}% ${blockLeft + blockWidth}%, ${color}4d ${blockLeft + blockWidth}% 100%)`
    : isMultiOwner && ownerSegments.length > 1
    ? (() => {
        // Item-kleur op volle sterkte voor 'mijn' deel, 30%-alpha voor
        // andermans deel (vergelijkbaar met de Done-fade). 8-char hex
        // suffix '4d' = 30% alpha, 'ff' = volledig.
        const mineCss   = color + 'ff'
        const fadedCss  = color + '4d'
        let acc = 0
        const stops: string[] = []
        for (const s of ownerSegments) {
          const c = s.isMe ? mineCss : fadedCss
          const start = acc
          const end = acc + s.pct
          stops.push(`${c} ${start}% ${end}%`)
          acc = end
        }
        return `linear-gradient(to right, ${stops.join(', ')})`
      })()
    : null
  // Outline rond multi-owner bars zodat je de volle bar-extent ook door
  // de faded segmenten heen ziet — anders zou de faded helft visueel
  // 'wegvallen' tegen achtergronden van andere bars.
  const multiOwnerBorder = multiOwnerGradient ? `1px solid ${color}` : undefined
  // Gezichtjes in ieders eigen stuk van de balk. De gradient verdeelt de
  // balk al naar rato van de uren; met alleen een '3p'-pill zie je wél
  // dát het gedeeld is maar niet mét wie, en al helemaal niet wiens stuk
  // waar zit. Alleen tekenen als het stuk breed genoeg is voor een
  // gezicht en de balk hoog genoeg — anders blijft de pill staan.
  //
  // Je eigen hoofd slaan we over: dit is jouw rij, dat weet je. Het
  // volle stuk links is sowieso al van jou, dus het gezicht erin voegt
  // niets toe en neemt wel ruimte.
  const GEZICHT = 15
  const gezichtjesVoor = (barBreedte: number) => {
    // Hoog genoeg voor een strook onderlangs; anders botst het gezicht
    // met de titel en blijft de pill beter.
    if (!multiOwnerGradient || barH < 34 || blockLeft > 0) return []
    let acc = 0
    const uit: { id: string; midden: number }[] = []
    let teTonen = 0
    for (const seg of ownerSegments) {
      const breedte = (seg.pct / 100) * barBreedte
      if (!seg.isMe) {
        teTonen++
        if (breedte >= GEZICHT + 4) uit.push({ id: seg.id, midden: acc + breedte / 2 })
      }
      acc += breedte
    }
    // Alles of niets: met één gezicht zichtbaar en de rest weggevallen
    // lijkt het alsof die persoon het alleen doet.
    return uit.length === teTonen ? uit : []
  }
  const dragRef = useRef<DragInfo | null>(null)
  const [ghost, setGhost] = useState<DragGhost | null>(null)
  const ghostRafRef = useRef<number | null>(null)
  const pendingGhostRef = useRef<DragGhost | null>(null)
  const reassignRef = useRef<string | null>(null)
  const highlightedMemberRef = useRef<string | null>(null)
  const didDrag = useRef(false)
  const personalDrag = useRef<{ pointer: number; x: number; width: number; initial: OwnerBlock; offset: number; span: number; mode: 'move' | 'resize-start' | 'resize-end' } | null>(null)
  function finishPersonalDrag(commit: boolean) {
    const drag = personalDrag.current
    if (!drag) return
    personalDrag.current = null
    setPreviewOffset(null)
    setPreviewSpan(undefined)
    if (commit && didDrag.current && (drag.offset !== drag.initial.start || drag.span !== drag.initial.span)) onPlace?.(project, drag.offset, drag.span)
  }
  const dpx = 7 / colW

  const isReadOnly = project.source === 'google'

  // Snapshot van alle member-rijen op het moment dat de drag start. Gebruiken
  // we elementFromPoint zoals voorheen, dan kan een sticky cell of een
  // overhangend element de hit blokkeren. Een Y-range op de geometrie van
  // de rij is veel directer: cursor.y → welke rij.
  const rowsRef = useRef<{ id: string; top: number; bottom: number }[]>([])
  function captureRows() {
    const rows: { id: string; top: number; bottom: number }[] = []
    for (const el of document.querySelectorAll<HTMLElement>('[data-member-id]')) {
      const r = el.getBoundingClientRect()
      const id = el.dataset.memberId
      if (!id) continue
      rows.push({ id, top: r.top, bottom: r.bottom })
    }
    rowsRef.current = rows
  }
  function memberAt(_clientX: number, clientY: number): string | null {
    for (const r of rowsRef.current) {
      if (clientY >= r.top && clientY <= r.bottom) return r.id
    }
    return null
  }

  function clearRowHighlight() {
    for (const el of document.querySelectorAll<HTMLElement>('[data-member-id][data-reassign-target]')) {
      el.style.background = ''
      el.style.outline = ''
      el.style.outlineOffset = ''
      el.removeAttribute('data-reassign-target')
    }
    highlightedMemberRef.current = null
  }
  function highlightRow(id: string | null) {
    if (highlightedMemberRef.current === id) return
    clearRowHighlight()
    if (!id) return
    const el = document.querySelector<HTMLElement>(`[data-member-id="${id}"]`)
    if (!el) return
    el.dataset.reassignTarget = '1'
    el.style.background = 'rgba(88,150,255,0.18)'
    el.style.outline = '2px solid rgba(88,150,255,0.85)'
    el.style.outlineOffset = '-2px'
    highlightedMemberRef.current = id
  }
  function scheduleGhost(next: DragGhost) {
    pendingGhostRef.current = next
    if (ghostRafRef.current !== null) return
    ghostRafRef.current = requestAnimationFrame(() => {
      ghostRafRef.current = null
      if (pendingGhostRef.current) setGhost(pendingGhostRef.current)
    })
  }
  function cancelGhostFrame() {
    if (ghostRafRef.current !== null) cancelAnimationFrame(ghostRafRef.current)
    ghostRafRef.current = null
    pendingGhostRef.current = null
  }

  useEffect(() => cancelGhostFrame, [])

  function startDrag(e: React.MouseEvent, mode: DragInfo['mode']) {
    if (isReadOnly) return
    e.preventDefault(); e.stopPropagation()
    didDrag.current = false
    dragRef.current = { mode, startX: e.clientX, startY: e.clientY, origStart: project.startDate, origEnd: project.endDate }
    setGhost({ left, width, startDate: project.startDate, endDate: project.endDate })
    reassignRef.current = null
    captureRows()
    // Pauseer remote-pulls tijdens een drag — anders kan een binnen-
    // komende refetch midden in de sleep allGroups vervangen en breekt
    // de bar visueel weg of springt 'ie terug naar de oude positie.
    if (typeof window !== 'undefined') {
      (window as unknown as { __yokoDragActive?: boolean }).__yokoDragActive = true
    }

    function onMove(ev: MouseEvent) {
      if (!dragRef.current) return
      const dx = ev.clientX - dragRef.current.startX
      const dy = ev.clientY - dragRef.current.startY
      // 10px threshold — drag only kicks in once the user has clearly moved
      // the mouse, so single clicks always reach the click handler.
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && !didDrag.current) return
      if (Math.abs(dx) >= 10 || Math.abs(dy) >= 10) didDrag.current = true

      // Reassign-mode only applies to whole-bar drags ('move'), not edge resizes.
      // Het target is "sticky": een korte uitstap naar een tussen-rij-gap
      // (memberAt → null) wist 'm niet, anders zou loslaten op een hairsbreedte
      // buiten een rij stilletjes terugvallen op datum-drag.
      if (mode === 'move' && onReassign) {
        const hit = memberAt(ev.clientX, ev.clientY)
        if (hit === memberId) reassignRef.current = null
        else if (hit !== null) reassignRef.current = hit
        // else (hit === null): bewaar laatste target
      }
      const isReassigning = !!reassignRef.current
      highlightRow(reassignRef.current)

      if (isReassigning) {
        // Hide the date-ghost so we don't suggest both actions at once.
        setGhost(null)
        return
      }

      const ddays = Math.round(dx * dpx)
      const { mode: m, origStart, origEnd } = dragRef.current
      let newL = left, newW = width
      if (m === 'move')       { newL = left + ddays * (colW / 7) }
      else if (m === 'start') { const dl = ddays * (colW / 7); newL = left + dl; newW = Math.max(colW / 7, width - dl) }
      else                    { newW = Math.max(colW / 7, width + ddays * (colW / 7)) }
      let ss = origStart, se = origEnd
      if (m === 'move')       { ss = origStart ? addDays(origStart, ddays) : null; se = origEnd ? addDays(origEnd, ddays) : null }
      else if (m === 'start') { ss = origStart ? addDays(origStart, ddays) : null; if (ss && se && ss > se) ss = se }
      else                    { se = origEnd ? addDays(origEnd, ddays) : null; if (ss && se && se < ss) se = ss }
      // Alleen deze balk bijwerken; de volledige planning opnieuw opbouwen
      // tijdens iedere mousemove maakte slepen en resizen onnodig zwaar.
      scheduleGhost({ left: newL, width: newW, startDate: ss, endDate: se })
    }

    function onUp(ev: MouseEvent) {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (typeof window !== 'undefined') {
        (window as unknown as { __yokoDragActive?: boolean }).__yokoDragActive = false
        // Na de eigen drag-save: updates die tijdens het slepen binnenkwamen.
        window.setTimeout(resumeBoardRefresh, 0)
      }
      if (!dragRef.current) return
      const targetId = reassignRef.current
      const dx = ev.clientX - dragRef.current.startX
      const ddays = Math.round(dx * dpx)
      const { mode: m, origStart, origEnd } = dragRef.current
      dragRef.current = null; cancelGhostFrame(); setGhost(null); reassignRef.current = null
      clearRowHighlight()
      if (targetId && onReassign) {
        onReassign(project, memberId, targetId)
        return
      }
      let ns = origStart, ne = origEnd
      if (m === 'move')       { ns = origStart ? addDays(origStart, ddays) : null; ne = origEnd ? addDays(origEnd, ddays) : null }
      else if (m === 'start') { ns = origStart ? addDays(origStart, ddays) : null; if (ns && ne && ns > ne) ns = ne }
      else                    { ne = origEnd ? addDays(origEnd, ddays) : null; if (ns && ne && ne < ns) ne = ns }
      // Een gewone klik is ook een mouseup: zonder deze controle schreef
      // elke klik op een balk dezelfde datums terug, met een
      // 'Datums bijgewerkt'-melding erbij voor een wijziging die er niet
      // was.
      if (ns === origStart && ne === origEnd) return
      onDragEnd(ns, ne)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const g = ghost ?? { left, width }
  const [hoverBar, setHoverBar] = useState(false)
  // In hour-scale mode (Overzicht) plaatsen we de bar verticaal op
  // basis van startTime in een fictief 09:00-17:30 venster (8.5u). Zo
  // valt een meeting van 10:00 bovenaan, een meeting van 16:00 onderaan.
  // Items zonder concrete startTime krijgen top=0 (top-aligned, 'start
  // van de dag').
  const dayStartH  = 9
  const dayLengthH = 8.5
  const startHour = (() => {
    const t = project.startTime
    if (!t) return null
    const [h, m] = t.split(':').map(n => parseInt(n, 10))
    if (Number.isNaN(h)) return null
    return h + (m || 0) / 60
  })()
  const totalAvail = (laneH ?? BAR_H + BAR_GAP)
  // Alle bars — of ze nu een startTime hebben of niet — positioneren op
  // hun toegewezen lane. Vroeger schaalden we timed-items door de
  // startTime van de dag → dan renderden meerdere meetings op dezelfde
  // dag boven elkaar (allemaal binnen dezelfde 26px band, lane-index
  // genegeerd). Nu: strict lane-based positioning zodat packLanes'
  // conflict-detectie ook visueel klopt.
  const laneStep = laneH ?? (BAR_H + BAR_GAP)
  const stackWrapperH = stackH ?? totalAvail
  const laneOffset = Math.min(Math.max(0, stackWrapperH - barH), (laneIdx ?? 0) * laneStep)
  void startHour
  void dayStartH
  void dayLengthH
  const barTop = topOverride ?? (scaleByHours
    ? Math.max(0, laneOffset)
    : BAR_GAP + (small ? (BAR_H - barH) / 2 : 0))
  // Titel-shift: schuif de tekst met de scroll mee zolang de bar nog (deels)
  // links van het viewport ligt. +8 voor wat lucht aan de linkerkant zodat de
  // tekst niet pal tegen de sticky kolomrand plakt.
  const barLeftAbs = g.left + 2
  const maxShift   = Math.max(0, g.width - 90)
  // Pas hier bekend: de balk kan tijdens het slepen breder of smaller
  // zijn dan de oorspronkelijke geometrie.
  const ownTrack = !!canPlace
  const gezichten = ownTrack ? [] : gezichtjesVoor(g.width)
  const stripHeight = Math.max(12, Math.min(24, barH - 32))
  const titleInk = ownTrack ? 'var(--text-primary)' : ink
  // De grid houdt --planner-scroll-left rechtstreeks op het scrollende
  // DOM-element bij. CSS positioneert de titel daardoor zonder dat iedere
  // balk een eigen listener en React-render nodig heeft.
  const titleShift = `clamp(0px, calc(var(--planner-scroll-left, 0px) + 8px - ${barLeftAbs}px), ${maxShift}px)`
  const contextLabel = project.parentName && project.parentName !== project.name
    ? project.parentName
    : project.board
      ? (getBoardConfig(project.board)?.name ?? project.board)
      : ''
  // Alleen een werkelijk lage balk blijft één tekstregel. Zodra er
  // verticaal plek is, staat de context bewust onder de titel — ook als
  // er onderaan avatars staan. De oude, hogere drempel hield titel en
  // context bij middelhoge balken onnodig naast elkaar.
  const oneLineBar = small || barH < 24
  const showSecondLineContext = scaleByHours && !oneLineBar && !!contextLabel
  const showInlineContext = scaleByHours && oneLineBar && !small && !!contextLabel
  return (
    <>
      {previewOffset !== null && block && (
        <div role="status" style={{ position: 'absolute', top: barTop - 29, left: left + width * (blockLeft + blockWidth / 2) / 100,
          transform: 'translateX(-50%)', pointerEvents: 'none', whiteSpace: 'nowrap', zIndex: 9, background: 'var(--bg-card)',
          border: `1px solid ${color}`, borderRadius: 6, padding: '4px 8px', fontSize: 12, color: 'var(--text-primary)' }}>
          {block.hours} u · {formatDragDate(block.startDate)}{block.startDate !== block.endDate && ` – ${formatDragDate(block.endDate)}`}
        </div>
      )}
      {ghost && <div style={{ position: 'absolute', top: barTop, left: ghost.left + 2, width: ghost.width, height: barH, background: color + '44', border: `2px dashed ${color}`, borderRadius: 4, pointerEvents: 'none', zIndex: 5 }} />}
      {ghost && (
        <>
          <div style={{
            position: 'absolute', top: barTop + Math.max(0, (barH - 18) / 2), left: ghost.left + 2,
            transform: 'translateX(-100%)', marginLeft: -4,
            padding: '3px 6px', borderRadius: 5,
            background: 'var(--bg-card)', border: `1px solid ${color}`,
            color: 'var(--text-primary)', boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
            fontSize: 10, fontWeight: 700, lineHeight: 1.2, whiteSpace: 'nowrap',
            pointerEvents: 'none', zIndex: 8,
          }}>
            {formatDragDate(ghost.startDate)}
          </div>
          <div style={{
            position: 'absolute', top: barTop + Math.max(0, (barH - 18) / 2), left: ghost.left + ghost.width + 2,
            marginLeft: 4, padding: '3px 6px', borderRadius: 5,
            background: 'var(--bg-card)', border: `1px solid ${color}`,
            color: 'var(--text-primary)', boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
            fontSize: 10, fontWeight: 700, lineHeight: 1.2, whiteSpace: 'nowrap',
            pointerEvents: 'none', zIndex: 8,
          }}>
            {formatDragDate(ghost.endDate)}
          </div>
        </>
      )}
      {/* Hit-area expander — sibling of de bar zodat dunne bars makkelijk
          aanklikbaar zijn. ALLEEN voor draggable items; read-only items
          (Google-meetings) overslaan we 'm zodat ie geen events
          intercepteert die voor onderliggende project-bars bedoeld zijn
          (Google-meeting overlapt 't project — anders niet meer te
          slepen). */}
      {!isReadOnly && (
        <div
          onMouseDown={e => startDrag(e, 'move')}
          onClick={e => { if (!didDrag.current) { e.stopPropagation(); onClick() } }}
          style={{ position: 'absolute', top: barTop - 6, left: g.left + 2 - 8,
            width: g.width + 16, height: barH + 12,
            cursor: ghost ? 'grabbing' : 'grab',
            pointerEvents: 'auto' }}
        />
      )}
      <div
        onMouseDown={e => startDrag(e, 'move')}
        onClick={e => { if (!didDrag.current) { e.stopPropagation(); onClick() } }}
        onMouseEnter={() => setHoverBar(true)}
        onMouseLeave={() => setHoverBar(false)}
        style={{ position: 'absolute', top: barTop, left: g.left + 2, width: g.width, height: barH,
          background: ownTrack ? `color-mix(in srgb, ${color} 16%, var(--bg-card))` : multiOwnerGradient ?? color, borderRadius: 4, display: 'flex', alignItems: 'center',
          overflow: 'hidden', fontSize: small ? 9.5 : 10.5, fontWeight: 650, color: ink,
          cursor: ghost ? 'grabbing' : 'grab', userSelect: 'none',
          pointerEvents: 'auto',
          border: multiOwnerBorder,
          boxShadow: hoverBar ? '0 4px 12px rgba(0,0,0,0.4)' : '0 1px 2px rgba(0,0,0,0.18)',
          // Done-items faden ver terug zodat actief werk visueel pop't. Bij
          // hover komen ze weer op zodat je ze nog kunt lezen en pakken.
          opacity: project.status === 'done' ? (hoverBar ? 0.8 : 0.22) : 1,
          // Hover-bar én actieve-drag krijgen hoge z-index zodat 'ie ALTIJD
          // bovenop overlappende balken zichtbaar is. Anders kan een short
          // event onder een langere balk verstopt blijven.
          // 1-dag-items krijgen altijd een hogere baseline z-index dan
          // multi-day balken zodat ze niet onder een langere balk
          // verdwijnen (en de resize-handles bereikbaar blijven).
          // VANDAAG-lijn (z=3) wint ook nog.
          zIndex: ghost ? 2 : (hoverBar ? 2 : (projectDays <= 1 ? 1 : 'auto')) }}
        title={isReadOnly ? 'Bewerk in Google Calendar' : canPlace ? 'Hele item · sleep de gekleurde strook om alleen jouw deel te plannen' : undefined}>
        {canPlace && block && (
          <span role="slider" tabIndex={0} aria-label={`Mijn deel van ${project.name}`}
            aria-valuemin={0} aria-valuemax={block.max} aria-valuenow={block.start}
            aria-valuetext={`${block.hours} uur · ${block.startDate} – ${block.endDate}`}
            title="Sleep het midden om te verplaatsen of een rand om de periode te wijzigen. Met Shift + pijltjes wijzig je het einde; met Alt + pijltjes het begin."
            style={{ position: 'absolute', bottom: 0, height: stripHeight, left: blockLeft + '%', width: blockWidth + '%',
              background: color, color: ink, textAlign: 'center', fontSize: 10, lineHeight: `${stripHeight}px`, overflow: 'hidden', whiteSpace: 'nowrap',
              zIndex: 2, cursor: 'grab', touchAction: 'pan-y', borderRadius: 3,
              boxShadow: hoverBar || previewOffset !== null ? 'inset 0 0 0 1px rgba(255,255,255,.82)' : undefined }}
            onMouseDown={e => e.stopPropagation()}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0 || !e.currentTarget.parentElement) return
              e.stopPropagation()
              didDrag.current = false
              e.currentTarget.setPointerCapture(e.pointerId)
              const edge = (e.target as Element).closest('[data-owner-edge]')?.getAttribute('data-owner-edge')
              personalDrag.current = { pointer: e.pointerId, x: e.clientX, width: e.currentTarget.parentElement.clientWidth, initial: block, offset: block.start, span: block.span,
                mode: edge === 'start' ? 'resize-start' : edge === 'end' ? 'resize-end' : 'move' }
            }}
            onPointerMove={e => {
              const drag = personalDrag.current
              if (!drag || drag.pointer !== e.pointerId) return
              const dx = e.clientX - drag.x
              if (!didDrag.current && Math.abs(dx) < 4) return
              didDrag.current = true
              const next = adjustOwnerBlock(drag.initial, drag.mode, dx * drag.initial.days.length / Math.max(1, drag.width))
              drag.offset = next.start
              drag.span = next.span
              setPreviewSpan(drag.span)
              setPreviewOffset(drag.offset)
            }}
            onPointerUp={() => finishPersonalDrag(true)}
            onPointerCancel={() => finishPersonalDrag(false)}
            onLostPointerCapture={() => finishPersonalDrag(false)}
            onKeyDown={e => {
              const key = e.key
              if (key === 'Escape') { finishPersonalDrag(false); return }
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Delete', 'Backspace'].includes(key)) return
              e.preventDefault(); e.stopPropagation()
              if (key === 'Delete' || key === 'Backspace') {
                if (storedOffset !== undefined) onPlace(project, undefined)
                return
              }
              const next = adjustOwnerBlock(block, e.shiftKey ? 'resize-end' : e.altKey ? 'resize-start' : 'move',
                key === 'Home' ? -block.days.length : key === 'End' ? block.days.length : key === 'ArrowLeft' ? -1 : 1)
              if (next.start !== block.start || next.span !== block.span) onPlace(project, next.start, next.span)
            }}
          >
            {g.width * blockWidth / 100 >= 94 && <span aria-hidden style={{ pointerEvents: 'none' }}>Mijn deel · {block.hours.toLocaleString('nl-NL', { maximumFractionDigits: 1 })} u</span>}
            {(['start', 'end'] as const).map(edge => (
              <span key={edge} aria-hidden data-owner-edge={edge}
                title={edge === 'start' ? 'Sleep het begin van jouw werkperiode' : 'Sleep het einde van jouw werkperiode'}
                style={{ position: 'absolute', [edge === 'start' ? 'left' : 'right']: 0, top: 0, bottom: 0,
                  width: 'min(16px, 30%)', display: 'grid', placeItems: 'center', cursor: 'ew-resize' }}>
                <span style={{ width: 4, height: '65%', maxHeight: 20, borderRadius: 4, background: '#fff', boxShadow: '0 0 0 1px #24243499' }} />
              </span>
            ))}
          </span>
        )}
        {/* Wie welk stuk doet. Onderlangs, zodat de titel erboven heel
            blijft; elk gezicht staat midden in het eigen segment van de
            gradient. */}
        {gezichten.map(({ id, midden }) => (
          <span key={id} aria-hidden data-bar-owner={id} title={team?.find(m => m.id === id)?.name ?? id}
            style={{ position: 'absolute', left: midden - GEZICHT / 2, bottom: 2,
              width: GEZICHT, height: GEZICHT, borderRadius: '50%',
              boxShadow: '0 0 0 1.5px rgba(255,255,255,0.9)', overflow: 'hidden',
              display: 'inline-flex', pointerEvents: 'none', zIndex: 1 }}>
            <UserAvatar memberId={id} size={GEZICHT} borderless />
          </span>
        ))}
        <span style={{ flex: 1, overflow: 'hidden', paddingLeft: 6, paddingRight: 4, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', paddingTop: scaleByHours ? 2 : 0,
          // Ruimte vrijhouden voor de strook met gezichten eronder.
          paddingBottom: ownTrack ? stripHeight + 1 : gezichten.length > 0 ? GEZICHT + 3 : 0,
          color: titleInk,
          textShadow: barTextShadow,
          minWidth: 0, marginLeft: titleShift }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            {isVrij && <span style={{ flexShrink: 0, fontSize: small ? 12 : 14, lineHeight: 1 }} aria-label="Vrij">🌴</span>}
            <span style={{ color: titleInk, textShadow: ownTrack ? 'none' : barTextShadow, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.15 }}>
              {project.name}
            </span>
            {showInlineContext && (
              <span title={contextLabel} style={{
                flexShrink: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
                color: titleInk, textShadow: ownTrack ? 'none' : barTextShadow,
                whiteSpace: 'nowrap', opacity: ink === '#000' ? 1 : 0.9, fontSize: 9.5, lineHeight: 1.15,
              }}>↳ {contextLabel}</span>
            )}
            {project.source === 'google' && <span style={{ width: 12, height: 12, borderRadius: 2, background: 'var(--sup-yellow)', color: '#000', fontSize: 9, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginLeft: 'auto' }}>G</span>}
            {isMultiOwner && gezichten.length === 0 && (
              <span aria-label={`${ownerCount} mensen`} title={`${ownerCount} mensen werken aan dit item`}
                style={{
                  flexShrink: 0, marginLeft: project.source === 'google' ? 4 : 'auto',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  minWidth: 18, height: 14, padding: '0 5px',
                  borderRadius: 999, background: 'rgba(0,0,0,0.55)', color: '#fff',
                  fontSize: 9, fontWeight: 800, letterSpacing: '0.02em',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
                }}>{ownerCount}p</span>
            )}
          </span>
          {/* Tweede regel zodra de bar hoog genoeg is voor twee regels
              (Small = meeting-pill blijft 1-regel):
              - Subitem → hoofditem-naam (overzichtelijker dan het bord,
                want dat wéét je al aan de kleur/rij; welk project 't
                subitem bij hoort is de nuttigere context).
              - Anders → agenda-naam (bord van herkomst). */}
          {/* Alleen als er ook echt ruimte is: staan er gezichten
              onderlangs, dan gaat daar 18px af en liep deze regel eerder
              dwars achter die gezichten langs. */}
          {showSecondLineContext && (
            project.parentName && project.parentName !== project.name ? (
              <span style={{
                fontSize: 9.5, fontWeight: 500,
                color: titleInk, textShadow: ownTrack ? 'none' : barTextShadow,
                opacity: ink === '#000' ? 1 : 0.9, lineHeight: 1.1, marginTop: 1,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>↳ {project.parentName}</span>
            ) : project.board && (
              <span style={{
                fontSize: 9.5, fontWeight: 500,
                color: titleInk, textShadow: ownTrack ? 'none' : barTextShadow,
                opacity: ink === '#000' ? 1 : 0.9, lineHeight: 1.1, marginTop: 1,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>{getBoardConfig(project.board)?.name ?? project.board}</span>
            )
          )}
        </span>
      </div>
      {/* Resize-handles BUITEN de balk, alleen bij hover en niet-readonly.
          Zo blijft binnen de bar maximale ruimte voor tekst, en ze vallen
          duidelijker op zodra je over de balk hovert. */}
      {!isReadOnly && hoverBar && (
        <>
          {!hideStartHandle && <div
            onMouseEnter={() => setHoverBar(true)}
            onMouseLeave={() => setHoverBar(false)}
            onMouseDown={e => { e.stopPropagation(); startDrag(e, 'start') }}
            title="Sleep om startdatum te verschuiven"
            style={{
              position: 'absolute', top: barTop, left: g.left + 2 - HANDLE_W,
              width: HANDLE_W, height: barH, cursor: 'ew-resize',
              background: color, borderRadius: '3px 0 0 3px',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
              pointerEvents: 'auto', zIndex: 2,
              opacity: project.status === 'done' ? 0.6 : 1,
            }}>
            <div style={{ width: 2, height: Math.max(6, barH - 6), background: 'rgba(255,255,255,0.85)', borderRadius: 1 }} />
          </div>}
          {!hideEndHandle && <div
            onMouseEnter={() => setHoverBar(true)}
            onMouseLeave={() => setHoverBar(false)}
            onMouseDown={e => { e.stopPropagation(); startDrag(e, 'end') }}
            title="Sleep om einddatum te verschuiven"
            style={{
              position: 'absolute', top: barTop, left: g.left + 2 + g.width,
              width: HANDLE_W, height: barH, cursor: 'ew-resize',
              background: color, borderRadius: '0 3px 3px 0',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
              pointerEvents: 'auto', zIndex: 2,
              opacity: project.status === 'done' ? 0.6 : 1,
            }}>
            <div style={{ width: 2, height: Math.max(6, barH - 6), background: 'rgba(255,255,255,0.85)', borderRadius: 1 }} />
          </div>}
        </>
      )}
    </>
  )
}

// ─── Timeline bars row ────────────────────────────────────────────────────────
// In week zoom we render only Mon–Fri inside each week column (5 day-cells per
// week). Saturday/Sunday events are clipped to the end of Friday so weekends
// don't waste horizontal space.

// ─── Week-time-grid (Google Calendar-stijl uur-positie + drag) ───────────────
function pad2(n: number) { return n < 10 ? '0' + n : String(n) }
function fmtMin(m: number) { return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60) }
// LOKALE iso (YYYY-MM-DD op basis van local-time, niet UTC). toISOString
// shift de datum bij niet-UTC tijdzones — in NL (UTC+1/+2) gaf dat een dag
// te vroeg waardoor events op de verkeerde kolom belandden.
function localIso(d: Date): string {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function WeekTimeGrid({ onPlace, onDeadlineChange, cols, projects, isMemberVisible, memberId, team, nameW, stickyBg, leftHeader, expanded, rowScale, onSelect, onTimedDrag, onDateDragEnd, onReassign, onCreateAt }: {
  onPlace?: (project: Project, offset: number | undefined, span?: number) => void
  onDeadlineChange: (p:Project,date:string)=>void
  cols: Col[]
  projects: Project[]
  // Wanneer memberId niet gezet is, gebruiken we deze predicate om te
  // bepalen welke projects we tonen (team-brede week-view).
  isMemberVisible?: (id: string) => boolean
  memberId?: string  // alleen projects waar deze persoon owner van is
  team: TeamMember[]
  nameW: number
  stickyBg: string
  // Custom inhoud voor de sticky linker-cel van de all-day rij. Bij
  // per-persoon rendering laat de planning-pagina hier de avatar+naam
  // zien — zo start het eerste event op dezelfde hoogte als de avatar.
  leftHeader?: React.ReactNode
  // Mag het uur-grid getoond worden? Bij collapsed person: false; dan zien
  // we alleen de all-day banner met avatar links.
  expanded?: boolean
  onSelect: (p: Project) => void
  onTimedDrag: (p: Project, ns: string, ne: string, nst: string, net: string) => void
  // Drag op all-day pills naar een andere dag (datum-shift, duur blijft).
  onDateDragEnd?: (p: Project, ns: string | null, ne: string | null) => void
  // Sleep een pill naar een ander persoon-row → reassign owner.
  onReassign?: (p: Project, fromMemberId: string, toMemberId: string) => void
  // Verticale zoom-schaal (1.0 = default) — schaalt HOUR_H zodat
  // gebruiker langere uren-blokken kan zien.
  rowScale?: number
  // Klik op leeg uur-slot → nieuw item op die exacte datum + tijd
  // (Google-Calendar-stijl).
  onCreateAt?: (memberId: string, dateIso: string, startTime: string, endTime: string) => void
}) {
  // Werkdag-raster: 09:00 → 18:00. Korter raster = overzichtelijker bij
  // het scrollen door de week. Avond-events (kroeg, premières, late
  // shoots) worden gecapped op 18:00 zodat ze nog onderaan het raster
  // verschijnen i.p.v. eraf te lopen.
  const HOUR_START = 9
  const HOUR_END   = 18
  const HOUR_RS    = rowScale ?? 1
  const HOUR_H     = Math.round(44 * HOUR_RS)
  const totalWidth = cols.reduce((s, c) => s + c.widthPx, 0)
  const gridRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<null | {
    p: Project; durMin: number; newIso: string; newStartMin: number;
  }>(null)
  // All-day drag: verschuift de datum (en duur blijft). Pure x-as.
  const [dayDrag, setDayDrag] = useState<null | {
    p: Project; mouseX0: number; deltaDays: number;
    personal?: OwnerBlock | null; grabGridX?: number
    startIso: string; endIso: string | null;
    // mode bepaalt welke kant verschuift bij mouse-move:
    //   move          → start + end schuiven samen (verplaatsen)
    //   resize-start  → alleen startDate schuift (linker grens)
    //   resize-end    → alleen endDate schuift   (rechter grens)
    mode: 'move' | 'resize-start' | 'resize-end'
  }>(null)
  // Drag-to-create: gebruiker drukt muis in op leeg uur-slot en sleept
  // verticaal tot eind-tijd → opent nieuw-item-popup met dat tijdvak.
  // Google-Calendar-stijl. Zonder slepen (< 8px) telt 't als klik en
  // wordt 'n default 60-min block aangemaakt.
  const [createSel, setCreateSel] = useState<null | {
    iso: string; left: number; widthPx: number;
    startMin: number; endMin: number;
    mouseStartX: number; mouseStartY: number;
    moved: boolean;
  }>(null)
  // nameW is de sticky linker-kolom; titels moeten daar 8px naast komen.
  function titleOffsetFor(barLeft: number, barWidth: number, padLeft: number) {
    const max  = Math.max(0, barWidth - 90)
    return `clamp(0px, calc(var(--planner-scroll-left, 0px) + 8px - ${barLeft + padLeft}px), ${max}px)`
  }

  // Filter visible projects
  const visible = projects.filter(p => {
    if (!p.startDate && !p.endDate) return false
    if (memberId) {
      if (!p.ownerIds.includes(memberId)) return false
    } else if (isMemberVisible) {
      if (!p.ownerIds.some(id => isMemberVisible(id))) return false
    }
    return true
  })
  const allDay: Project[] = []
  const timed:  Project[] = []
  // Vrij-events (vakantie, feestdag, Pinksterdag, etc.) tonen we als full-
  // workday-blok in het uur-grid (09:00–17:00) ipv in de all-day banner —
  // dan zie je ze duidelijk de werkdag opvullen.
  function isVrij(p: Project) {
    return blocksWorkCapacity(p)
  }
  for (const p of visible) {
    if (p.startTime) {
      // Multi-dag projecten met een tijdvenster fanen we uit naar één
      // timed-event per dag in de range. Anders zou een 06/01 → 06/03
      // 14:00–22:00 project alleen op 06/01 verschijnen en de andere
      // dagen mist het block — uren-verdeling klopt dan visueel niet.
      if (p.endDate && p.startDate && p.endDate !== p.startDate) {
        const s = new Date(p.startDate); const e = new Date(p.endDate)
        for (let d = new Date(s); d <= e; d.setDate(d.getDate() + 1)) {
          if (d.getDay() === 0 || d.getDay() === 6) continue
          const iso = localIso(d)
          timed.push({ ...p, id: `${p.id}__day_${iso}`, startDate: iso, endDate: iso } as Project)
        }
        continue
      }
      timed.push(p); continue
    }
    // Items zonder concrete tijd-info maar mét uren krijgen een
    // synthetisch tijdblok zodat ze de visuele ruimte in het uur-grid
    // pakken die ze in een werkdag innemen — niet alleen een dun
    // strookje in de all-day banner. Een 0.5u recurring meeting wordt
    // 09:00–09:30, een 8u 'Kroeg'-event 09:00–17:00 (volle werkdag,
    // vergelijkbaar met de Vrij-rendering hieronder). estHours > 8
    // (multi-day-totalen) cappen we op 8u/dag zodat het blok binnen
    // het 09–18 raster blijft en niet onder de horizon zakt.
    //
    // BELANGRIJK: alleen toepassen op één-dags items. Een meerdaags
    // project (startDate ≠ endDate) gaat naar de all-day rij waar 't
    // als één doorlopende balk over de hele range rendert — anders
    // zou een 40u-project dat van maandag t/m vrijdag loopt als één
    // 8u-blok op maandag verschijnen i.p.v. uitgesmeerd over de week.
    if (p.estHours > 0 && p.startDate && (!p.endDate || p.endDate === p.startDate)) {
      const day = new Date(p.startDate + 'T12:00:00').getDay()
      if (day === 0 || day === 6) { allDay.push(p); continue }
      const dur = Math.max(0.25, Math.min(8, p.estHours))
      const endH = 9 + Math.floor(dur)
      const endM = Math.round((dur - Math.floor(dur)) * 60)
      const fmt = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
      timed.push({
        ...p,
        startTime: '09:00',
        endTime:   fmt(endH, endM),
        __synthFullDay: true,
      } as Project & { __synthFullDay: boolean })
      continue
    }
    if (isVrij(p)) {
      // Synthesische tijd: 09:00 → 17:00 per dag. Multi-day vrij-events
      // (Pasen weekend, vakantie-week) fanen we uit naar een blok per dag.
      const s = new Date(p.startDate!)
      const e = p.endDate ? new Date(p.endDate) : new Date(p.startDate!)
      for (let d = new Date(s); d <= e; d.setDate(d.getDate() + 1)) {
        if (d.getDay() === 0 || d.getDay() === 6) continue
        const iso = localIso(d)
        timed.push({
          ...p,
          id: `${p.id}__vrij_${iso}`,
          startDate: iso, endDate: iso,
          startTime: '09:00', endTime: '17:00',
        } as Project)
      }
      continue
    }
    allDay.push(p)
  }

  const hasGrid = cols.length > 0
  // Hooks below must run on every render. Keep harmless fallback geometry
  // while columns are temporarily empty and return only after all hooks.
  const gridStart = cols[0]?.rangeStart ?? new Date(0)
  const gridStartMs = gridStart.getTime()
  const gridEndMs   = cols[cols.length - 1]?.rangeEnd.getTime() ?? gridStartMs
  const msPerPx     = Math.max(1, gridEndMs - gridStartMs) / Math.max(1, totalWidth)

  // All-day lane-pack
  type AllDayBar = { p: Project; left: number; width: number; lane: number; first?: boolean; last?: boolean }
  const rawAllDay: Omit<AllDayBar, 'lane'>[] = []
  const overrides = loadCategoryOverrides()
  for (const p of allDay) {
    const block = memberId ? ownerBlock(p, memberId, p.ownerWorkPeriods?.[memberId]?.start ?? p.ownerDayOffsets?.[memberId] ?? 0, overrides[p.id]) : null
    if (block && memberId) {
      // Gebruik de echte dagkolommen, ook bij het smalle weekendstrookje.
      // Alleen de buitenste randen van de periode mogen de datums wijzigen.
      const next = dayDrag?.personal && dayDrag.p.id === p.id
        ? adjustOwnerBlock(dayDrag.personal, dayDrag.mode, dayDrag.deltaDays) : null
      const shown = next ? ownerBlock(p, memberId, next.start, overrides[p.id], next.span) ?? block : block
      let x = 0, segment: Omit<AllDayBar, 'lane'> | undefined
      for (const col of cols) {
        const iso = localIso(col.rangeStart)
        if (col.rangeStart.getDay() % 6 !== 0 && iso >= shown.startDate && iso <= shown.endDate) {
          if (!segment) {
            segment = { p, left: x, width: -4, first: iso === shown.startDate }
            rawAllDay.push(segment)
          }
          segment.width += col.widthPx
          segment.last = iso === shown.endDate
        } else segment = undefined
        x += col.widthPx
      }
      continue
    }
    const sFull = new Date(block?.startDate ?? p.startDate ?? p.endDate!); sFull.setHours(0,0,0,0)
    const eFull = p.endDate ? new Date(block?.endDate ?? p.endDate) : new Date(sFull); eFull.setHours(0,0,0,0)
    const fullEndMs = eFull.getTime() + 86400000
    if (fullEndMs < gridStartMs || sFull.getTime() > gridEndMs) continue
    // Fragmenteer op werkdagen voor deze member. Een ma-vr project waarvan
    // de owner vrijdag vrij is renderen we als twee bars: ma-do én niets
    // op vrijdag (cell daar laat 'm dim staan, geen bar). Zo zie je dat
    // er op vrije dagen niet daadwerkelijk gewerkt wordt.
    const oneDay = 86400000
    type Seg = { s: number; e: number }
    const segments: Seg[] = []
    let cur: number | null = null
    for (let t = sFull.getTime(); t <= eFull.getTime(); t += oneDay) {
      const d = new Date(t)
      // Fragmenter alleen op WEEKEND, niet meer op days_off/Vrij. Was bron
      // van 'bar verschijnt niet op maandag' bug. Off-day striping op cellen
      // blijft maar bars renderen door hun hele werkdag-bereik.
      void memberId
      const isOff = (d.getDay() === 0 || d.getDay() === 6)
      if (!isOff) {
        if (cur === null) cur = t
      } else if (cur !== null) {
        segments.push({ s: cur, e: t })
        cur = null
      }
    }
    if (cur !== null) segments.push({ s: cur, e: fullEndMs })
    if (segments.length === 0) continue   // alles is off → geen bar
    for (const seg of segments) {
      const cs = Math.max(seg.s, gridStartMs)
      const ce = Math.min(seg.e, gridEndMs)
      if (ce <= cs) continue
      const left  = (cs - gridStartMs) / msPerPx
      const width = Math.max((ce - cs) / msPerPx - 4, 30)
      rawAllDay.push({ p, left, width })
    }
    continue
  }
  const laneEnds: number[] = []
  const allDayBars: AllDayBar[] = [...rawAllDay].sort((a, b) => a.left - b.left).map(b => {
    let lane = laneEnds.findIndex(end => end <= b.left + 1)
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(0) }
    laneEnds[lane] = b.left + b.width
    return { ...b, lane }
  })
  // Max 5 lanes voor de all-day-banner; bij meer overlap gaan extra
  // events naar 'n verborgen overflow zodat de banner nooit een tien-rijen-
  // hoge muur wordt. Lane-hoogte iets kleiner zodat 't compacter oogt.
  const ALL_DAY_MAX_LANES = 5
  const allDayLaneCount = Math.min(Math.max(1, laneEnds.length), ALL_DAY_MAX_LANES)
  const allDayLaneH = 26
  const allDayH = allDayLaneCount * (allDayLaneH + 3) + 6

  // Col-index voor het positioneren van getimede events per dag
  const colByIso = new Map<string, { col: Col; left: number; idx: number }>()
  {
    let acc = 0
    cols.forEach((col, i) => {
      const isoStart = localIso(col.rangeStart)
      colByIso.set(isoStart, { col, left: acc, idx: i })
      // Voor de samengevoegde weekend-kolom mappen we ook zondag op
      // dezelfde col-info zodat een Sunday-event nog gevonden wordt.
      if (col.rangeStart.getDay() === 6) {
        const zo = new Date(col.rangeStart); zo.setDate(zo.getDate() + 1)
        colByIso.set(localIso(zo), { col, left: acc, idx: i })
      }
      acc += col.widthPx
    })
  }

  type TimedBar = { p: Project; left: number; width: number; top: number; height: number; iso: string; startMin: number; durMin: number }
  // Achtergrond-balk regel: synthetische dag-blokken (langlopende projecten
  // zonder concrete tijd) EN echte events ≥4u krijgen de volle kolombreedte
  // op een lagere z-index. Korte meetings die overlappen sitten daar
  // bovenop ipv ernaast in een lane-slot — anders werd een PinkFloyd of
  // een 8u NL-College opeens half zo breed zodra er een 30-min check-in
  // op dezelfde dag stond. Drempel: 240 minuten = 4u.
  const LONG_BG_THRESHOLD_MIN = 240
  const synthBackgroundBars: TimedBar[] = []
  const realTimed: Project[] = []
  for (const p of timed) {
    const isSynth = (p as Project & { __synthFullDay?: boolean }).__synthFullDay
    const [shCheck, smCheck] = (p.startTime ?? '00:00').split(':').map(Number)
    const [ehCheck, emCheck] = (p.endTime ?? p.startTime ?? '00:00').split(':').map(Number)
    const durMin = (ehCheck * 60 + emCheck) - (shCheck * 60 + smCheck)
    const isLong = durMin >= LONG_BG_THRESHOLD_MIN
    if (isSynth || isLong) {
      const iso = p.startDate; if (!iso) continue
      const info = colByIso.get(iso); if (!info) continue
      const [sh, sm] = (p.startTime ?? '09:00').split(':').map(Number)
      const [eh, em] = (p.endTime ?? '17:00').split(':').map(Number)
      const startMin = sh * 60 + sm
      const endMin   = Math.max(startMin + 15, eh * 60 + em)
      const top = (startMin - HOUR_START * 60) / 60 * HOUR_H
      const height = Math.max(22, (endMin - startMin) / 60 * HOUR_H)
      synthBackgroundBars.push({
        p, iso, startMin, durMin: endMin - startMin,
        left: info.left + 2,
        width: Math.max(40, info.col.widthPx - 4),
        top, height,
      })
    } else {
      realTimed.push(p)
    }
  }

  // Per dag: groep events bij elkaar zodat overlap z'n eigen kolom-stukje
  // krijgt (events worden naast elkaar zichtbaar i.p.v. boven elkaar).
  const byIso = new Map<string, { p: Project; startMin: number; endMin: number; info: { col: Col; left: number; idx: number } }[]>()
  for (const p of realTimed) {
    const iso = p.startDate; if (!iso) continue
    const info = colByIso.get(iso); if (!info) continue
    const [sh, sm] = (p.startTime ?? '00:00').split(':').map(Number)
    const [eh, em] = (p.endTime ?? p.startTime ?? '00:00').split(':').map(Number)
    const startMin = sh * 60 + sm
    const endMin   = Math.max(startMin + 15, eh * 60 + em)
    const arr = byIso.get(iso) ?? []
    arr.push({ p, startMin, endMin, info })
    byIso.set(iso, arr)
  }

  const timedBars: TimedBar[] = []
  for (const arr of byIso.values()) {
    // Lane-pack per dag op tijdsoverlap. Lane = kolom-positie binnen
    // de dagkolom; laneCount = totaal aantal naast elkaar nodig.
    const sorted = [...arr].sort((a, b) => a.startMin - b.startMin)
    const laneEnds: number[] = []
    const laneByIdx: number[] = []
    sorted.forEach((ev, i) => {
      let lane = laneEnds.findIndex(end => end <= ev.startMin)
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(0) }
      laneEnds[lane] = ev.endMin
      laneByIdx[i] = lane
    })
    sorted.forEach((ev, i) => {
      const lane = laneByIdx[i]
      // Niet de globale laneCount, maar het max-aantal banen dat ACTIEF is
      // tijdens dít event. Een event dat alleen in de dag staat krijgt zo
      // de hele kolombreedte; alleen wanneer 't echt met een ander overlapt
      // wordt 'ie smaller. (Eerder kreeg ie laneCount-breedte ongeacht of
      // er nu daadwerkelijk overlap was.)
      let maxLane = lane
      for (let j = 0; j < sorted.length; j++) {
        if (i === j) continue
        const o = sorted[j]
        if (o.startMin < ev.endMin && o.endMin > ev.startMin) {
          if (laneByIdx[j] > maxLane) maxLane = laneByIdx[j]
        }
      }
      const slotsHere = maxLane + 1
      const colInner = ev.info.col.widthPx - 4
      const slotW = colInner / slotsHere
      const top = (ev.startMin - HOUR_START * 60) / 60 * HOUR_H
      const height = Math.max(22, (ev.endMin - ev.startMin) / 60 * HOUR_H)
      timedBars.push({
        p: ev.p, iso: ev.p.startDate ?? '', startMin: ev.startMin, durMin: ev.endMin - ev.startMin,
        left: ev.info.left + 2 + lane * slotW,
        width: Math.max(40, slotW - 2),
        top, height,
      })
    })
  }

  // Drag handlers (mouse op timed pill → updaten via document-events).
  useEffect(() => {
    if (!drag) return
    function onMove(ev: MouseEvent) {
      const el = gridRef.current; if (!el || !drag) return
      const rect = el.getBoundingClientRect()
      const x = ev.clientX - rect.left
      const y = ev.clientY - rect.top
      let foundIso = drag.newIso
      for (const [iso, info] of colByIso) {
        if (x >= info.left && x < info.left + info.col.widthPx) { foundIso = iso; break }
      }
      const rawMin = y / HOUR_H * 60 + HOUR_START * 60
      const snapped = Math.round(rawMin / 15) * 15
      const clamped = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60 - drag.durMin, snapped))
      setDrag(d => d ? { ...d, newIso: foundIso, newStartMin: clamped } : d)
    }
    function onUp() {
      if (!drag) return
      const startTime = fmtMin(drag.newStartMin)
      const endTime   = fmtMin(drag.newStartMin + drag.durMin)
      onTimedDrag(drag.p, drag.newIso, drag.newIso, startTime, endTime)
      setDrag(null)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag])

  // All-day pill drag — verschuift de pill x-as → datum, duur blijft hetzelfde.
  useEffect(() => {
    if (!dayDrag) return
    const colW = cols[0]?.widthPx ?? 200
    function onMove(ev: MouseEvent) {
      if (!dayDrag) return
      const delta = ev.clientX - dayDrag.mouseX0
      const workdayAt = (x: number) => {
        let left = 0, index = 0
        for (const col of cols) {
          if (x < left + col.widthPx) return index
          left += col.widthPx
          if (col.rangeStart.getDay() % 6 !== 0) index++
        }
        return index
      }
      const newDays = dayDrag.grabGridX !== undefined
        ? workdayAt(dayDrag.grabGridX + delta) - workdayAt(dayDrag.grabGridX)
        : Math.round(delta / colW)
      if (newDays !== dayDrag.deltaDays) {
        setDayDrag(d => d ? { ...d, deltaDays: newDays } : d)
      }
    }
    function onUp() {
      if (!dayDrag) return
      const days = dayDrag.deltaDays
      if (dayDrag.personal && days !== 0) {
        const next = adjustOwnerBlock(dayDrag.personal, dayDrag.mode, days)
        if (next.start !== dayDrag.personal.start || next.span !== dayDrag.personal.span) onPlace?.(dayDrag.p, next.start, next.span)
      } else if (days !== 0 && onDateDragEnd) {
        const shift = (iso: string | null) => {
          if (!iso) return iso
          const d = new Date(iso); d.setDate(d.getDate() + days)
          return d.toISOString().slice(0, 10)
        }
        let nextStart: string | null = dayDrag.startIso
        let nextEnd:   string | null = dayDrag.endIso ?? dayDrag.startIso
        if (dayDrag.mode === 'move') {
          nextStart = shift(dayDrag.startIso) ?? null
          nextEnd   = shift(dayDrag.endIso ?? dayDrag.startIso) ?? null
        } else if (dayDrag.mode === 'resize-start') {
          nextStart = shift(dayDrag.startIso) ?? null
          // Clamp: start mag niet voorbij end komen
          if (nextStart && nextEnd && nextStart > nextEnd) nextStart = nextEnd
        } else if (dayDrag.mode === 'resize-end') {
          nextEnd = shift(dayDrag.endIso ?? dayDrag.startIso) ?? null
          if (nextStart && nextEnd && nextEnd < nextStart) nextEnd = nextStart
        }
        onDateDragEnd(dayDrag.p, nextStart, nextEnd)
      }
      setDayDrag(null)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayDrag])

  // Drag-to-create: tijdens muis-ingedrukt updaten we de eind-minuut zodat
  // de gebruiker visueel ziet welk tijdvak 'r geselecteerd wordt. Op
  // mouse-up bepalen we klik-vs-sleep en roepen onCreateAt aan.
  useEffect(() => {
    if (!createSel || !onCreateAt || !memberId) return
    function onMove(ev: MouseEvent) {
      const el = gridRef.current; if (!el || !createSel) return
      const rect = el.getBoundingClientRect()
      const y = ev.clientY - rect.top
      const rawMin = y / HOUR_H * 60 + HOUR_START * 60
      const snapped = Math.round(rawMin / 15) * 15
      const clamped = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60, snapped))
      const dx = ev.clientX - createSel.mouseStartX
      const dy = ev.clientY - createSel.mouseStartY
      const moved = createSel.moved || Math.abs(dx) >= 8 || Math.abs(dy) >= 8
      setCreateSel(s => s ? { ...s, endMin: clamped, moved } : s)
    }
    function onUp() {
      if (!createSel || !onCreateAt || !memberId) { setCreateSel(null); return }
      const lo = Math.min(createSel.startMin, createSel.endMin)
      const hi = Math.max(createSel.startMin, createSel.endMin)
      let startMin = lo, endMin = hi
      // Géén drag (of nauwelijks): default 60-min block.
      if (!createSel.moved || hi - lo < 15) {
        startMin = createSel.startMin
        endMin   = Math.min(HOUR_END * 60, startMin + 60)
      }
      const startTime = fmtMin(startMin)
      const endTime   = fmtMin(endMin)
      onCreateAt(memberId, createSel.iso, startTime, endTime)
      setCreateSel(null)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createSel])

  const timeGridH = (HOUR_END - HOUR_START) * HOUR_H

  if (!hasGrid) return null

  return (
    <div>
      {/* All-day banner — sticky-left cel toont 'De hele dag' OR de avatar
          (bij per-persoon-rendering, zodat het eerste event op dezelfde
          hoogte als de avatar start). */}
      <div style={{ display: 'flex', borderBottom: '1px solid var(--border)' }}>
        <div style={{ width: nameW, flexShrink: 0, position: 'sticky', left: 0, zIndex: 20,
          background: stickyBg, borderRight: '1px solid var(--border-light)',
          display: 'flex', alignItems: 'center', padding: leftHeader ? '0' : '0 12px',
          fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em',
        }}>{leftHeader ?? 'De hele dag'}</div>
        <div style={{ position: 'relative', width: totalWidth, minHeight: allDayH, background: stickyBg, overflowX: 'clip', overflowY: 'visible' }}>
          <PlanningDeadlines projects={visible} cols={cols} zoom="dag" onOpen={onSelect} onChange={onDeadlineChange}
            anchors={allDayBars.map(b=>({id:b.p.id,parentId:b.p.parentProjectId,top:6+b.lane*(allDayLaneH+4),left:b.left+2,right:b.left+b.width}))}/>
          {cols.map((col, idx) => {
            const left = cols.slice(0, idx).reduce((s, c) => s + c.widthPx, 0)
            const dow = col.rangeStart.getDay()
            const weekend = dow === 0 || dow === 6
            const isWeekStart = dow === 1
            const isOff = !!memberId && isOffDayInline(memberId, col.rangeStart)
            const bg = col.isCurrent ? 'var(--accent-light)'
                     : weekend ? 'var(--weekend-bg)'
                     : isOff ? 'rgba(154,149,144,0.12)'
                     : 'transparent'
            return (
              <div key={col.key} style={{
                position: 'absolute', left, top: 0, width: col.widthPx, height: allDayH,
                borderLeft: isWeekStart ? '3px solid var(--text-muted)' : '1px solid var(--border-strong)',
                background: bg,
                backgroundImage: (weekend || isOff) ? 'repeating-linear-gradient(135deg, transparent 0 6px, rgba(0,0,0,0.04) 6px 7px)' : undefined,
                pointerEvents: 'none',
              }} />
            )
          })}
          {allDayBars.map(b => {
            const color = b.p.color ?? BOARD_COLORS[b.p.board] ?? '#888'
            const top = 6 + b.lane * (allDayLaneH + 4)
            // Hoogte van de pill zelf schaalt met uren/dag (zelfde ratio als
            // de balken in Week/Overzicht-zoom) — top-anchored binnen de
            // vaste lane-hoogte hierboven, zodat de lane-packing (en dus het
            // niet-overlappen van andere pills) ongewijzigd blijft.
            const pillH = planningBarPixelHeight(allDayLaneH, hoursScaleRatio(b.p, memberId))
            const owners = b.p.ownerIds.filter(id => id !== 'unassigned').map(id => team.find(t => t.id === id)).filter((m): m is TeamMember => !!m)
            const titleShift = titleOffsetFor(b.left + 2, b.width, 9)
            const isGoogle = b.p.source === 'google'
            const isDraggingMe = dayDrag?.p.id === b.p.id
            const personal = memberId ? ownerBlock(b.p, memberId, b.p.ownerWorkPeriods?.[memberId]?.start ?? b.p.ownerDayOffsets?.[memberId] ?? 0, overrides[b.p.id]) : null
            const locked = isGoogle || !onDateDragEnd || (personal && (!onPlace || b.p.status === 'done'))
            const colW = cols[0]?.widthPx ?? 200
            // Visuele preview tijdens drag: hangt af van mode.
            let shiftLeft = 0
            let shiftWidth = 0
            if (isDraggingMe && dayDrag && !personal) {
              if (dayDrag.mode === 'move') {
                shiftLeft = dayDrag.deltaDays * colW
              } else if (dayDrag.mode === 'resize-start') {
                shiftLeft  = dayDrag.deltaDays * colW
                shiftWidth = -dayDrag.deltaDays * colW
              } else if (dayDrag.mode === 'resize-end') {
                shiftWidth = dayDrag.deltaDays * colW
              }
            }
            const HANDLE_W = 8
            return (
              <div key={`${b.p.id}:${b.left}`}
                onMouseDown={e => {
                  if (locked) return
                  e.preventDefault()
                  // Klik dichtbij de rand = trim; midden = verplaats.
                  const rect = e.currentTarget.getBoundingClientRect()
                  const x    = e.clientX - rect.left
                  const w    = rect.width
                  const mode: 'move' | 'resize-start' | 'resize-end' =
                    x < HANDLE_W && (!personal || b.first) ? 'resize-start'
                    : x > w - HANDLE_W && (!personal || b.last) ? 'resize-end'
                    : 'move'
                  setDayDrag({ p: b.p, mouseX0: e.clientX, deltaDays: 0,
                    startIso: b.p.startDate ?? '', endIso: b.p.endDate ?? null,
                    personal, mode, grabGridX: personal ? b.left + 2 + x : undefined })
                }}
                onClick={e => { if (!isDraggingMe) { e.stopPropagation(); onSelect(b.p) } }}
                title={b.p.name + (personal ? (locked ? ' · Persoonlijk deel' : ' · Sleep alleen je eigen uren') : isGoogle ? ' (Google, niet versleepbaar)' : ' (sleep om te verplaatsen, randen om te trimmen)')}
                style={{ position: 'absolute', left: b.left + 2 + shiftLeft, top,
                  width: Math.max(40, b.width + shiftWidth), height: pillH,
                  background: color, color: planningBarInk(color), border: 'none', borderRadius: 7,
                  padding: '4px 9px', cursor: locked ? 'pointer' : 'grab', textAlign: 'left',
                  fontSize: 12, fontWeight: 600, lineHeight: 1.25,
                  display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden',
                  boxShadow: isDraggingMe ? '0 6px 20px rgba(0,0,0,0.3)' : '0 1px 3px rgba(0,0,0,0.12)',
                  opacity: isDraggingMe ? 0.92 : 1,
                  userSelect: 'none',
                  zIndex: isDraggingMe ? 5 : 1,
                  ...(isGoogle ? { borderLeft: '3px solid #facc15' } : {}),
                }}>
                {isGoogle && (
                  <span aria-hidden style={{
                    position: 'absolute', top: 3, right: 3,
                    background: '#facc15', color: '#000',
                    fontSize: 9, fontWeight: 800, lineHeight: 1,
                    padding: '2px 4px', borderRadius: 3,
                    pointerEvents: 'none',
                  }}>G</span>
                )}
                {/* Trim-handles links/rechts — onzichtbaar maar geven een
                    col-resize cursor en vangen de mousedown af zonder dat de
                    pill-positie eerst hoeft te bewegen. */}
                {!locked && (
                  <>
                    {(!personal || b.first) && <div aria-hidden style={{ position: 'absolute', left: 0, top: 0, width: HANDLE_W, height: '100%', cursor: 'col-resize', zIndex: 2, borderLeft: personal ? '3px solid #fff' : undefined }} />}
                    {(!personal || b.last) && <div aria-hidden style={{ position: 'absolute', right: 0, top: 0, width: HANDLE_W, height: '100%', cursor: 'col-resize', zIndex: 2, borderRight: personal ? '3px solid #fff' : undefined }} />}
                  </>
                )}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1,
                  marginLeft: titleShift,
                  textShadow: planningBarInk(color) === '#fff' ? '0 1px 1px rgba(0,0,0,0.18)' : 'none' }}>
                  {b.p.id.includes('__si') && <span style={{ opacity: 0.7, marginRight: 4 }}>↳</span>}
                  {b.p.name}
                </span>
                <OwnerCircle owners={owners} size={20} />
              </div>
            )
          })}
        </div>
      </div>

      {/* Uur-grid — alleen tonen wanneer de persoon is uitgeklapt. Collapsed
          ziet de gebruiker enkel de all-day banner hierboven. */}
      {expanded !== false && (
      <div style={{ display: 'flex' }}>
        <div style={{ width: nameW, flexShrink: 0, position: 'sticky', left: 0, zIndex: 20,
          background: stickyBg, borderRight: '1px solid var(--border-light)' }}>
          {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => {
            const hour = HOUR_START + i
            return (
              <div key={hour} style={{ height: HOUR_H, padding: '2px 10px 0 0',
                fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)',
                textAlign: 'right', borderBottom: '1px solid var(--border-light)',
              }}>{pad2(hour)}:00</div>
            )
          })}
        </div>
        <div ref={gridRef}
          onMouseDown={(ev) => {
            // Drag-to-create: muis ingedrukt op leeg uur-slot → start
            // tijdvak-selectie. Bars/handles bovenop swallowen 'm via hun
            // eigen onMouseDown + preventDefault zodat ze niet per
            // ongeluk een nieuwe selectie starten.
            if (!onCreateAt || !memberId) return
            if (ev.target !== ev.currentTarget) return
            if (ev.button !== 0) return
            const rect = ev.currentTarget.getBoundingClientRect()
            const x = ev.clientX - rect.left
            const y = ev.clientY - rect.top
            let acc = 0
            let col: Col | null = null
            let colLeft = 0
            for (const c of cols) {
              if (x >= acc && x < acc + c.widthPx) { col = c; colLeft = acc; break }
              acc += c.widthPx
            }
            if (!col) return
            const rawMin = y / HOUR_H * 60 + HOUR_START * 60
            const snapped = Math.round(rawMin / 15) * 15
            const clamped = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60, snapped))
            const dateIso = localIso(col.rangeStart)
            ev.preventDefault()
            // BELANGRIJK: stop hier de propagatie zodat de outer-container's
            // onMouseDown (drag-to-scroll) niet óók afgaat. Anders pakt
            // de page-scroller de mouse-move-events en zie je 'm scrollen
            // i.p.v. een tijdvak selecteren.
            ev.stopPropagation()
            setCreateSel({
              iso: dateIso, left: colLeft, widthPx: col.widthPx,
              startMin: clamped, endMin: clamped + 60,
              mouseStartX: ev.clientX, mouseStartY: ev.clientY,
              moved: false,
            })
          }}
          style={{ position: 'relative', width: totalWidth, height: timeGridH, background: stickyBg,
          // Events buiten 09:00–18:00 worden geclipt — geen visuele
          // overspill onder/boven het raster.
          overflow: 'hidden', cursor: onCreateAt && memberId ? 'cell' : 'default',
          userSelect: createSel ? 'none' : undefined }}>
          <PlanningDeadlines projects={visible} cols={cols} zoom="dag" onOpen={onSelect} onChange={onDeadlineChange}
            anchors={timedBars.map(b=>({id:b.p.id,parentId:b.p.parentProjectId,top:b.top,left:b.left,right:b.left+b.width}))}/>
          {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => (
            <div key={i} style={{ position: 'absolute', left: 0, right: 0, top: i * HOUR_H, height: HOUR_H,
              borderBottom: '1px solid var(--border)', pointerEvents: 'none' }} />
          ))}
          {cols.map((col, idx) => {
            const left = cols.slice(0, idx).reduce((s, c) => s + c.widthPx, 0)
            const dow = col.rangeStart.getDay()
            const weekend = dow === 0 || dow === 6
            const isWeekStart = dow === 1
            const isOff = !!memberId && isOffDayInline(memberId, col.rangeStart)
            const bg = col.isCurrent ? 'var(--accent-light)'
                     : weekend ? 'var(--weekend-bg)'
                     : isOff ? 'rgba(154,149,144,0.12)'
                     : 'transparent'
            return (
              <div key={col.key} style={{
                position: 'absolute', left, top: 0, width: col.widthPx, height: timeGridH,
                borderLeft: isWeekStart ? '3px solid var(--text-muted)' : '1px solid var(--border-strong)',
                background: bg,
                backgroundImage: (weekend || isOff) ? 'repeating-linear-gradient(135deg, transparent 0 6px, rgba(0,0,0,0.05) 6px 7px)' : undefined,
                pointerEvents: 'none',
              }} />
            )
          })}
          {/* Drag-to-create ghost — visuele preview van 't tijdvak dat
              de gebruiker selecteert. Verdwijnt op mouseup en wordt
              vervangen door 't echte item via NewItemPopup. */}
          {createSel && (() => {
            const lo = Math.min(createSel.startMin, createSel.endMin)
            const hi = Math.max(createSel.startMin, createSel.endMin)
            const top = (lo - HOUR_START * 60) / 60 * HOUR_H
            const h   = Math.max(18, (hi - lo) / 60 * HOUR_H)
            return (
              <div style={{ position: 'absolute',
                left: createSel.left + 2, top, width: createSel.widthPx - 4, height: h,
                background: 'rgba(0,154,255,0.22)',
                border: '2px dashed rgba(0,154,255,0.85)',
                borderRadius: 6, pointerEvents: 'none', zIndex: 4,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: 'var(--text-primary)', fontSize: 12, fontWeight: 700,
                textShadow: '0 1px 2px rgba(255,255,255,0.6)',
              }}>{fmtMin(lo)} – {fmtMin(hi)}</div>
            )
          })()}
          {(() => {
            // Rode 'nu'-lijn op vandaag
            const now = new Date()
            const todayIso = localIso(now)
            const info = colByIso.get(todayIso); if (!info) return null
            const min = now.getHours() * 60 + now.getMinutes()
            const top = (min - HOUR_START * 60) / 60 * HOUR_H
            if (top < 0 || top > timeGridH) return null
            return (
              <div style={{ position: 'absolute', left: info.left, top, width: info.col.widthPx, height: 2,
                background: '#e2445c', pointerEvents: 'none', zIndex: 2 }} />
            )
          })()}
          {/* Synth-day-blokken: langlopende projecten zonder concrete tijd,
              renderen we eerst als volledige kolombreedte met lagere z-index
              en zachtere achtergrond. Korte meetings die op dezelfde dag
              vallen sitten daar bovenop. */}
          {synthBackgroundBars.map(b => {
            const color = b.p.color ?? BOARD_COLORS[b.p.board] ?? '#888'
            return (
              <div key={`synth-${b.p.id}`}
                onClick={() => onSelect(b.p)}
                title={`${b.p.name} · ${b.p.estHours}u`}
                style={{
                  position: 'absolute',
                  left: b.left, top: b.top, width: b.width, height: b.height,
                  background: color + '22',
                  borderLeft: `2px solid ${color}88`,
                  borderRadius: 6,
                  padding: '6px 8px',
                  cursor: 'pointer',
                  zIndex: 1,
                  overflow: 'hidden',
                }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)',
                  whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden',
                  opacity: 0.78 }}>
                  {b.p.id.includes('__si') && <span style={{ opacity: 0.7, marginRight: 4 }}>↳</span>}
                  {b.p.name}
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 1 }}>
                  {b.p.startTime}–{b.p.endTime}
                </div>
              </div>
            )
          })}
          {timedBars.map(b => {
            const isDragging = drag?.p.id === b.p.id
            const color = b.p.color ?? BOARD_COLORS[b.p.board] ?? '#888'
            const owners = b.p.ownerIds.filter(id => id !== 'unassigned').map(id => team.find(t => t.id === id)).filter((m): m is TeamMember => !!m)
            const isGoogle = b.p.source === 'google'
            const renderInfo = isDragging && drag ? (() => {
              const info = colByIso.get(drag.newIso); if (!info) return null
              return {
                left: info.left + 2,
                width: info.col.widthPx - 4,
                top: (drag.newStartMin - HOUR_START * 60) / 60 * HOUR_H,
                height: Math.max(22, drag.durMin / 60 * HOUR_H),
                startMin: drag.newStartMin,
              }
            })() : null
            const left   = renderInfo?.left   ?? b.left
            const width  = renderInfo?.width  ?? b.width
            const top    = renderInfo?.top    ?? b.top
            const height = renderInfo?.height ?? b.height
            const showStart = renderInfo ? renderInfo.startMin : b.startMin
            const showEnd   = showStart + b.durMin
            return (
              <div key={b.p.id}
                onMouseDown={e => {
                  if (isGoogle) return
                  e.preventDefault()
                  setDrag({ p: b.p, durMin: b.durMin, newIso: b.iso, newStartMin: b.startMin })
                }}
                onClick={e => { if (!isDragging) { e.stopPropagation(); onSelect(b.p) } }}
                title={`${b.p.name} · ${fmtMin(b.startMin)}–${fmtMin(b.startMin + b.durMin)}${isGoogle ? ' (Google, sleep niet mogelijk)' : ''}`}
                style={{ position: 'absolute', left, top, width, height,
                  background: color, color: planningBarInk(color), borderRadius: 6,
                  padding: '5px 8px', cursor: isGoogle ? 'pointer' : 'grab',
                  fontSize: 12, fontWeight: 600, lineHeight: 1.2,
                  display: 'flex', flexDirection: 'column', gap: 2, overflow: 'hidden',
                  boxShadow: isDragging ? '0 6px 20px rgba(0,0,0,0.3)' : '0 1px 3px rgba(0,0,0,0.12)',
                  opacity: isDragging ? 0.92 : 1,
                  userSelect: 'none', zIndex: isDragging ? 5 : 3,
                  // Google-events krijgen een gele strip aan de linkerkant +
                  // een diagonale highlight in de hoek — meteen herkenbaar als
                  // 'komt uit Google Calendar'.
                  ...(isGoogle ? { borderLeft: '3px solid #facc15' } : {}),
                }}>
                {/* G-pill in top-right corner for Google events */}
                {isGoogle && (
                  <span aria-hidden style={{
                    position: 'absolute', top: 3, right: 3,
                    background: '#facc15', color: '#000',
                    fontSize: 9, fontWeight: 800, lineHeight: 1,
                    padding: '2px 4px', borderRadius: 3,
                    pointerEvents: 'none',
                  }}>G</span>
                )}
                {/* Titel ALTIJD eerst en zichtbaar — ongeacht hoogte. Tijd
                    en owner-circle worden alleen toegevoegd als er ruimte
                    voor is, zodat korte bars (½h, 1h) nooit zonder naam
                    eindigen. Volgorde van weglaten: owner → tijd → titel. */}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  textShadow: planningBarInk(color) === '#fff' ? '0 1px 2px rgba(0,0,0,0.55)' : 'none', fontWeight: 700, fontSize: 12,
                  paddingRight: isGoogle ? 18 : 0 }}>
                  {b.p.id.includes('__si') && <span style={{ opacity: 0.7, marginRight: 4 }}>↳</span>}
                  {b.p.name}
                </span>
                {height >= 30 && (
                  <span style={{ fontSize: 9.5, opacity: 0.92, fontWeight: 600,
                    textShadow: planningBarInk(color) === '#fff' ? '0 1px 2px rgba(0,0,0,0.45)' : 'none' }}>
                    {fmtMin(showStart)}–{fmtMin(showEnd)}
                  </span>
                )}
                {height >= 56 && owners.length > 0 && (
                  <span style={{ marginTop: 'auto' }}>
                    <OwnerCircle owners={owners} size={18} />
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </div>
      )}
    </div>
  )
}

/** Planning-projects already carry stable completion ids from
 * groupsToProjects. Reuse those instead of reading and scanning an entire
 * agenda from localStorage for every meeting chip during expansion. */
function planningCompletionTarget(project: Project): CompletionTarget | null {
  if (project.completionParentItemId) {
    return {
      parentItemId: project.completionParentItemId,
      ...(project.completionSubitemId ? { subitemId: project.completionSubitemId } : {}),
    }
  }
  // Compatibility for legacy/virtual projects that predate the stable ids.
  return completionTargetForProject({
    board: project.board,
    itemId: project.id.slice(project.board.length + 2),
  })
}

function MeetingDaySummary({ meetings, memberId, left, width, onOpen, onDone }: {
  meetings: Project[]; memberId: string; left: number; width: number
  onOpen: (project: Project) => void
  onDone: (project: Project) => void
}) {
  const [hovered, setHovered] = useState(false)
  const [, refreshCompletion] = useState(0)
  useEffect(() => {
    const meetingContexts = new Set(meetings.flatMap(meeting => {
      const target = planningCompletionTarget(meeting)
      return target ? [completionContext(target)] : []
    }))
    return onCommentsUpdate(event => {
      const contextId = (event as CustomEvent<{ contextId?: string }>).detail?.contextId
      if (!contextId || meetingContexts.has(contextId)) refreshCompletion(n => n + 1)
    })
  }, [meetings])
  function isMeetingDone(meeting: Project) {
    const target = planningCompletionTarget(meeting)
    return (target ? loadPersonalCompletion(target, memberId)?.done : undefined) ?? meeting.status === 'done'
  }
  const [pinned, setPinned] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const closeTimer = useRef<number | null>(null)
  const sorted = [...meetings].sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? ''))
  const activeCount = meetings.filter(meeting => !isMeetingDone(meeting)).length
  const allDone = activeCount === 0
  const open = hovered || pinned

  const cancelClose = () => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current)
    closeTimer.current = null
  }
  const show = () => {
    cancelClose()
    const rect = anchorRef.current?.getBoundingClientRect()
    if (rect) {
      const cardW = 300
      const cardH = Math.min(360, 42 + sorted.length * 50)
      const below = rect.bottom + 7
      const top = below + cardH <= window.innerHeight - 8
        ? below
        : Math.max(8, rect.top - cardH - 7)
      setPos({ top, left: Math.max(8, Math.min(rect.left, window.innerWidth - cardW - 8)) })
    }
    setHovered(true)
  }
  const scheduleClose = () => {
    cancelClose()
    closeTimer.current = window.setTimeout(() => setHovered(false), 120)
  }
  useEffect(() => () => cancelClose(), [])

  return (
    <>
      <button ref={anchorRef} className="planning-meeting-summary"
        onPointerEnter={ev => { if (ev.pointerType === 'mouse') show() }}
        onPointerLeave={ev => { if (ev.pointerType === 'mouse') scheduleClose() }}
        onClick={ev => {
          ev.stopPropagation()
          const canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches
          if (canHover && meetings.length === 1) onOpen(meetings[0])
          else if (pinned) {
            setPinned(false)
            setHovered(false)
          } else {
            show()
            setPinned(true)
          }
        }}
        aria-label={`${meetings.length} Google-meeting${meetings.length === 1 ? '' : 's'}`}
        style={{
          position: 'absolute', left: left + 2, top: 2,
          width: Math.max(18, width - 4), height: 18,
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
          padding: '0 3px', borderRadius: 5,
          border: `1px solid ${allDone ? 'var(--border-strong)' : '#d8b62e'}`,
          background: allDone ? 'var(--bg-hover)' : (open ? '#e2c53f' : '#d8b62e'),
          color: allDone ? 'var(--text-muted)' : '#17150b', fontSize: 9.5, fontWeight: 900,
          whiteSpace: 'nowrap', overflow: 'hidden', cursor: 'pointer', zIndex: 5000,
          pointerEvents: 'auto', appearance: 'none', WebkitAppearance: 'none',
          outline: 'none', boxShadow: open ? '0 2px 7px rgba(216,182,46,0.32)' : 'none',
          opacity: allDone ? 0.4 : 1,
        }}>
        <span aria-hidden style={{ fontSize: 9, fontWeight: 950 }}>{allDone ? '✓' : 'G'}</span>
        <span>{activeCount || meetings.length}</span>
      </button>
      {open && pos && typeof document !== 'undefined' && createPortal(
        <>
          {pinned && <div onClick={() => { setPinned(false); setHovered(false) }} style={{ position: 'fixed', inset: 0, zIndex: 8998 }} />}
          <div onPointerEnter={cancelClose} onPointerLeave={() => { if (!pinned) scheduleClose() }}
            style={{ position: 'fixed', top: pos.top, left: pos.left, zIndex: 8999, width: 300,
              background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10,
              padding: 6, boxShadow: '0 16px 40px rgba(0,0,0,0.30), 0 2px 6px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '5px 7px 7px', fontSize: 10.5, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              {meetings.length} {meetings.length === 1 ? 'meeting' : 'meetings'}
            </div>
            {sorted.map(meeting => {
              const isDone = isMeetingDone(meeting)
              return (
              <div key={meeting.id}
                onPointerEnter={ev => { ev.currentTarget.style.background = 'var(--bg-hover)' }}
                onPointerLeave={ev => { ev.currentTarget.style.background = 'transparent' }}
                style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '2px 3px 2px 9px', borderRadius: 7, opacity: isDone ? 0.4 : 1 }}>
                <span style={{ minWidth: 43, color: 'var(--text-muted)', fontSize: 11.5, fontWeight: 700 }}>
                  {meeting.startTime ?? 'Hele dag'}
                </span>
                <button onClick={ev => { ev.stopPropagation(); onDone(meeting) }}
                  aria-label={isDone ? `${meeting.name} heropenen` : `${meeting.name} afronden`}
                  title={isDone ? 'Heropenen' : 'Afronden'}
                  style={{ width: 17, height: 17, flexShrink: 0, padding: 0, borderRadius: 4,
                    border: `1.5px solid ${isDone ? 'var(--green)' : 'var(--border-strong)'}`,
                    background: isDone ? 'var(--green)' : 'var(--bg-card)',
                    color: '#fff', fontSize: 11, lineHeight: '14px', textAlign: 'center', cursor: 'pointer' }}>
                  {isDone ? '✓' : ''}
                </button>
                <button onClick={() => { setPinned(false); setHovered(false); onOpen(meeting) }}
                  onPointerEnter={ev => { ev.currentTarget.style.background = 'var(--bg-hover)' }}
                  onPointerLeave={ev => { ev.currentTarget.style.background = 'transparent' }}
                  style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-start',
                    padding: '6px 3px', border: 'none', borderRadius: 7, background: 'transparent',
                    color: 'var(--text-primary)', cursor: 'pointer', textAlign: 'left' }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 650, lineHeight: 1.25, textDecoration: isDone ? 'line-through' : 'none' }}>
                    {meeting.name}
                  </span>
                </button>
                {meeting.externalLink && (
                  <a href={meeting.externalLink} target="_blank" rel="noopener noreferrer"
                    onClick={ev => ev.stopPropagation()}
                    aria-label={`Open ${meeting.name} in Google Calendar`}
                    title="Open in Google Calendar"
                    style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      gap: 3, minWidth: 38, height: 27, padding: '0 6px', borderRadius: 6,
                      border: '1px solid rgba(216,182,46,0.35)', background: 'rgba(216,182,46,0.14)',
                      color: '#765f00', fontSize: 9.5, fontWeight: 850, textDecoration: 'none' }}>
                    G <span aria-hidden>↗</span>
                  </a>
                )}
              </div>
              )
            })}
            {pinned && <div style={{ padding: '5px 8px 3px', fontSize: 10.5, color: 'var(--text-muted)' }}>Kies een meeting om details te openen</div>}
          </div>
        </>, document.body)}
    </>
  )
}

function SmoothCollapse({ open, children }: { open: boolean; children: React.ReactNode }) {
  const [mounted, setMounted] = useState(open)
  const [visuallyOpen, setVisuallyOpen] = useState(open)

  useEffect(() => {
    if (open) {
      setMounted(true)
      const frame = requestAnimationFrame(() => setVisuallyOpen(true))
      return () => cancelAnimationFrame(frame)
    }
    setVisuallyOpen(false)
  }, [open])

  if (!mounted) return null
  return (
    <div
      onTransitionEnd={event => {
        if (event.propertyName === 'grid-template-rows' && !open) setMounted(false)
      }}
      style={{
        display: 'grid',
        gridTemplateRows: visuallyOpen ? '1fr' : '0fr',
        opacity: visuallyOpen ? 1 : 0,
        transform: visuallyOpen ? 'translateY(0)' : 'translateY(-4px)',
        transition: 'grid-template-rows 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease, transform 320ms cubic-bezier(0.22, 1, 0.36, 1)',
        overflow: 'hidden',
        pointerEvents: visuallyOpen ? 'auto' : 'none',
      }}
    >
      <div style={{ minHeight: 0, overflow: 'hidden' }}>{children}</div>
    </div>
  )
}

function TimelineBars({ onPlace, onDeadlineChange, memberId, projects, team, cols, colW, zoom, hideMeetings, rowScale, visibleStartPx, visibleEndPx, onDragMove, onDragEnd, onBarClick, onMarkDone, onReassign }: {
  onPlace?: (project: Project, offset: number | undefined, span?: number) => void
  onDeadlineChange: (p:Project,date:string)=>void
  memberId: string; projects: Project[]; cols: Col[]; colW: number
  team?: TeamMember[]
  zoom: ZoomLevel
  hideMeetings?: boolean
  // Verticale zoom-schaal (1.0 = default). Schaalt BAR_H/BAR_GAP/PROJECT_LANE_H
  // zodat bars hoger/lager worden zonder dat de lane-pack logic verandert.
  rowScale?: number
  visibleStartPx?: number
  visibleEndPx?: number
  onDragMove: (p: Project, s: string | null, e: string | null) => void
  onDragEnd:  (p: Project, s: string | null, e: string | null) => void
  onBarClick: (p: Project) => void
  onMarkDone: (p: Project, memberId: string) => void
  onReassign?: (p: Project, fromMemberId: string, toMemberId: string) => void
}) {
  const RS = rowScale ?? 1
  const [hoveredBarId, setHoveredBarId] = useState<string | null>(null)
  const [activeBarId, setActiveBarId] = useState<string | null>(null)
  const BAR_GAP_S = Math.max(1, Math.round(BAR_GAP * RS))
  // Overrides voor workload-categorieën meedoen: items die de gebruiker
  // expliciet als 'meeting' heeft gemarkeerd moeten zich ook gedragen als
  // meeting (cluster + verbergbaar via 'Verberg Meetings'-toggle).
  const [overrides, setOverrides] = useState<Record<string, WorkloadCategory>>({})
  useEffect(() => {
    setOverrides(loadCategoryOverrides())
    return onCategoryOverridesChange(() => setOverrides(loadCategoryOverrides()))
  }, [])
  const gridStart   = cols[0].rangeStart
  const gridStartMs = gridStart.getTime()
  const gridEndMs   = cols[cols.length - 1].rangeEnd.getTime()
  const totalWidth  = cols.reduce((s, c) => s + c.widthPx, 0)
  const msPerPx     = (gridEndMs - gridStartMs) / totalWidth
  const isWeek      = zoom === 'week'
  const todayPx = (Date.now() - gridStartMs) / msPerPx
  const viewportStart = visibleStartPx ?? todayPx
  const viewportEnd = visibleEndPx ?? todayPx

  // Each occurrence renders as its own bar — recurring meetings stay as
  // small individual dots/bars rather than one stretched merge.
  const owned = projects.filter(p => p.ownerIds.includes(memberId)).filter(p => p.startDate || p.endDate)

  // Google-meetings worden in Overzicht niet langer als balken gestapeld.
  // Eén subtiele teller per dag houdt de agenda-informatie beschikbaar,
  // terwijl hover (desktop) of tik (touch) de concrete afspraken en tijden
  // laat zien. Done-afspraken blijven zichtbaar en worden alleen gedempt;
  // een afgeronde recurring parent mag toekomstige instances niet verbergen.
  const googleMeetings = (hideMeetings ? [] : owned).filter(p =>
    p.source === 'google' && !blocksWorkCapacity(p, overrides[p.id]))
  const meetingsByDay = new Map<string, Project[]>()
  if (zoom === 'week') {
    for (const p of googleMeetings) {
      const day = p.startDate ?? p.endDate
      if (!day) continue
      const dow = new Date(`${day}T12:00:00`).getDay()
      if (dow === 0 || dow === 6) continue
      const list = meetingsByDay.get(day) ?? []
      list.push(p)
      meetingsByDay.set(day, list)
    }
  }
  // Alleen meetings die daadwerkelijk in het horizontale venster staan
  // reserveren de compacte meeting-regel. Een afspraak weken buiten beeld
  // mag de huidige persoonsrij niet hoger maken; bij horizontaal scrollen
  // wordt het venster bijgewerkt en verschijnt de regel vanzelf.
  const hasVisibleMeetingSummary = zoom === 'week' && [...meetingsByDay.keys()].some(day => {
    const left = dateToWeekPx(new Date(`${day}T00:00:00`), gridStart, colW)
    const width = colW / 5
    return left < viewportEnd && left + width > viewportStart
  })
  const meetingSummaryHeight = hasVisibleMeetingSummary ? 22 : 0

  const rawBars = owned.map(p => {
      // Orphan-date bars (alleen startDate óf alleen endDate) vroeger:
      // fallback naar grid-start/grid-end → bar strekt zich uit over de
      // hele timeline en pakt een hele lane over de volledige breedte.
      // Enorme verspilling van verticale ruimte. Fix: gebruik de ene set
      // datum voor beide zodat 't een 1-daagse bar wordt op die datum.
      const startIso = p.startDate || p.endDate
      const endIso   = p.endDate   || p.startDate
      const sDate = startIso ? new Date(startIso) : new Date(gridStartMs)
      const eDate = endIso   ? new Date(endIso)   : new Date(gridEndMs - 86400000)
      const s = sDate.getTime()
      const e = eDate.getTime() + 86400000
      if (e < gridStartMs || s > gridEndMs) return null

      let left: number, width: number, packWidth: number
      // MIN_BAR_W = 16: klein genoeg dat 2-3 chips op dezelfde dag naast
      // elkaar passen in de day-slice, groot genoeg om nog aan te klikken.
      const MIN_BAR_W = 16
      // Same-day chips vroeger allemaal op dezelfde x-positie (day-slice
      // begin) — packLanes moest ze allemaal in verschillende lanes zetten
      // → veel witruimte. Nu spreiden we ze horizontaal binnen de day-slice
      // op basis van hun startTime (09-18 uur → linker- naar rechterrand
      // van de day-slice) zodat chips van verschillende tijden ook echt
      // horizontaal uit elkaar staan en meer in dezelfde lane passen.
      const parseStartHour = (): number | null => {
        const t = p.startTime
        if (!t) return null
        const [hh, mm] = t.split(':').map(n => parseInt(n, 10))
        if (Number.isNaN(hh)) return null
        return hh + (mm || 0) / 60
      }
      const projDays = Math.max(1, Math.round((e - s) / 86400000))
      const isSingleDay = projDays <= 1
      const startHrForShift = isSingleDay ? parseStartHour() : null
      // Werkdag 09-18 = 9 uur. Fractie binnen day-slice: 0 = 09:00, 1 = 18:00.
      const hourFrac = startHrForShift !== null
        ? Math.min(1, Math.max(0, (startHrForShift - 9) / 9))
        : 0
      if (isWeek) {
        const csDate = s < gridStartMs ? new Date(gridStartMs) : sDate
        const ceDate = new Date(Math.min(e, gridEndMs))
        const baseLeft = dateToWeekPx(csDate, gridStart, colW)
        // Day-slice binnen een week-kolom = colW / 5 (Mon-Fri).
        const daySlice = colW / 5
        // Reserveer MIN_BAR_W op de rechterkant zodat een 18:00 chip niet
        // buiten de day-slice valt.
        const shiftRoom = Math.max(0, daySlice - MIN_BAR_W)
        const timeShift = isSingleDay ? Math.round(hourFrac * shiftRoom) : 0
        left  = baseLeft + timeShift
        const right = dateToWeekPx(ceDate, gridStart, colW)
        packWidth = Math.max(1, right - baseLeft - 2)
        width = Math.max(packWidth, MIN_BAR_W)
      } else {
        const cs = Math.max(s, gridStartMs)
        const ce = Math.min(e, gridEndMs)
        left  = (cs - gridStartMs) / msPerPx
        packWidth = Math.max(1, (ce - cs) / msPerPx - 2)
        width = Math.max(packWidth, MIN_BAR_W)
      }
      // Meeting-classificatie: BEPERKT tot duidelijke gevallen, niet alles
      // wat per ongeluk 'Meeting' in z'n naam heeft. De automatische
      // name-pattern classifier vangt te veel handmatige items (een
      // subitem 'Meeting' onder 'Medialogica Marineland' is geen
      // calendar-meeting). We tellen alleen items als meeting wanneer:
      //   1. de gebruiker 'm expliciet via de detail-popup op meeting
      //      heeft gezet (override), OF
      //   2. 't echt 'n Google-event is (source==='google').
      const explicitCat = overrides[p.id]
      const isMeeting = !blocksWorkCapacity(p, explicitCat) && (p.source === 'google'
        || effectiveCategory({ name: p.name, hours: p.estHours || 0, source: p.source }, explicitCat) === 'meeting')
      // Google-meetings zitten voortaan in de compacte dagteller hierboven,
      // niet meer als losse gekleurde balken tussen het projectwerk.
      if (p.source === 'google' && isMeeting) return null
      if (hideMeetings && isMeeting) return null
      return { p, left, width, packWidth, isMeeting, durationDays: projDays }
    })
    .filter(Boolean) as { p: Project; left: number; width: number; packWidth: number; isMeeting: boolean; durationDays: number }[]

  // Geen clustering meer in Overzicht: elke meeting krijgt zijn eigen
  // bar in zijn eigen lane, gesorteerd op starttijd (vroegste bovenaan).
  // Project-balken blijven horizontaal gepackt.
  type SingleBar  = { kind: 'single';  p: Project; left: number; width: number; packWidth: number; isMeeting: boolean; durationDays: number }
  type Bar = SingleBar

  // Knip vóór lane-packing alles weg wat volledig buiten het horizontale
  // venster ligt. Voorheen bleven honderden oude/toekomstige balken wel
  // meedoen aan sorteren, packen en renderen terwijl ze achter de sticky
  // gebruikerskolom of buiten de rechterrand lagen. Dat maakte scrollen
  // zwaarder en kon de rijhoogte nog door onzichtbare items laten bepalen.
  const viewportBars = rawBars.filter(b => b.left < viewportEnd && b.left + b.width > viewportStart)
  const finalBars: Bar[] = viewportBars.map(b => ({ kind: 'single', ...b }))

  // Project-balken packen we horizontaal. Gap-aware first-fit: elke lane
  // houdt z'n volledige intervallenlijst bij i.p.v. alleen het einde van
  // de laatste balk, zodat een korte balk WEL in een eerder hiaat van een
  // bestaande lane kan landen (niet alleen na de laatste end-positie).
  //
  // Plaatsingsprioriteit:
  //   1. meetings eerst: die vormen de compacte bovenste agenda-laag;
  //   2. daarna lange projecten: een balk zoals "Huisstijl" komt zo
  //      direct onder de meetings te liggen;
  //   3. korte projecten als laatste: first-fit kan die vervolgens in
  //      ieder nog vrij datumgat van de bovenste lanes schuiven.
  //
  // Alleen op starttijd sorteren gaf een chronologisch correcte maar
  // visueel slechte uitkomst: een vroeg kort project kon lane 0 voor een
  // stukje claimen, waarna een lange balk voor z'n HELE looptijd naar
  // lane 1 schoof. Alle later verwerkte korte items kwamen daardoor onder
  // die lange balk terecht, ook waar lane 0 zichtbaar leeg was.
  //
  // MAX_LANES = 5: gebruiker prefereert wat overlap boven onleesbaar veel
  // rijen. Items die niet zonder conflict passen worden bij de lane met
  // de minste overlap geduwd in plaats van een nieuwe rij te starten.
  function packLanes<T extends { left: number; width: number; packWidth?: number; isMeeting?: boolean }>(items: T[]) {
    // MAX_LANES = 6: houdt de rij compact. Voorbij deze cap wordt overlap
    // toegestaan (fallback = lane met minste overlap). Een grote cap
    // veroorzaakte pijnlijke witruimte omdat off-screen bars in latere
    // weken makkelijk 8-10 lanes opeisten — de rij werd dan zichtbaar
    // veel te hoog terwijl je maar 4-5 lanes echt gebruikt ziet.
    const MAX_LANES = 6
    const sorted = [...items].sort((a, b) => {
      if (Boolean(a.isMeeting) !== Boolean(b.isMeeting)) return a.isMeeting ? -1 : 1
      if (!a.isMeeting && !b.isMeeting) {
        const aSpan = a.packWidth ?? a.width
        const bSpan = b.packWidth ?? b.width
        if (aSpan !== bSpan) return bSpan - aSpan
      }
      if (a.left !== b.left) return a.left - b.left
      return b.width - a.width
    })
    type IV = { start: number; end: number }
    const lanes: IV[][] = []
    const fitsLane = (intervals: IV[], s: number, e: number): boolean =>
      intervals.every(iv => iv.end <= s + 1 || iv.start >= e - 1)
    const overlapWith = (intervals: IV[], s: number, e: number): number => {
      let total = 0
      for (const iv of intervals) {
        const lo = Math.max(iv.start, s)
        const hi = Math.min(iv.end,   e)
        if (hi > lo) total += (hi - lo)
      }
      return total
    }
    const packed = sorted.map(b => {
      const s = b.left
      // Pack op ECHTE tijdsduur (packWidth). Chips van verschillende
      // start-tijden krijgen al een andere x-positie via startTime-shift
      // in rawBars, dus als hun tijds-intervallen niet overlappen kunnen
      // ze in dezelfde lane. Voorkomt lane-explosie op drukke dagen.
      const e = b.left + (b.packWidth ?? b.width)
      // Probeer een lane zonder enige overlap
      const lane = lanes.findIndex(intervals => fitsLane(intervals, s, e))
      if (lane >= 0) {
        lanes[lane].push({ start: s, end: e })
        return { ...b, lane }
      }
      // Cap niet bereikt → nieuwe lane
      if (lanes.length < MAX_LANES) {
        lanes.push([{ start: s, end: e }])
        return { ...b, lane: lanes.length - 1 }
      }
      // Cap bereikt → kies de lane met de kleinste overlap; overlap toegestaan
      let bestLane = 0
      let bestOverlap = Infinity
      for (let i = 0; i < lanes.length; i++) {
        const o = overlapWith(lanes[i], s, e)
        if (o < bestOverlap) { bestOverlap = o; bestLane = i }
      }
      lanes[bestLane].push({ start: s, end: e })
      return { ...b, lane: bestLane }
    })
    return { items: packed, numLanes: lanes.length }
  }

  // Vrij ligt op een eigen laag, zonder mee te stapelen met projecten.
  // finalBars bevat al uitsluitend de balken die in beeld zijn.
  const projectItems: SingleBar[] = []
  const vrijBars: SingleBar[] = []
  for (const bar of finalBars) {
    if (blocksWorkCapacity(bar.p, overrides[bar.p.id])) vrijBars.push(bar)
    else projectItems.push(bar)
  }
  const projectPacked = packLanes(projectItems)
  const projectLanes  = projectPacked.numLanes

  // PROJECT_LANE_H bepaalt 1 lane-hoogte. Base 32px in week (net genoeg
  // voor titel + agenda-subtitle op 2 regels), 24px in maand. Schaalt
  // met rowScale (RS) zodat de hoogte-slider écht bar-hoogte aanpast.
  // Met MAX_LANES=6 wordt de totale rij-hoogte in week: max ~192px.
  // PROJECT_LANE_H is nu alleen nog de BASELINE waarmee een bar z'n eigen
  // 'natuurlijke' (uren-per-dag-afhankelijke) hoogte berekent — de
  // daadwerkelijke lane-pitch is per lane dynamisch, zie laneHeights
  // hieronder.
  const PROJECT_LANE_H = zoom === 'maand'
    ? Math.max(22, Math.round(24 * RS))
    : zoom === 'week'
      // 48 → 90: veel meer absolute ruimte zodat een volle dag (8u)
      // duidelijk VEEL hoger oogt dan een rustige dag. Kost geen extra
      // witruimte — de lane-hoogte is skyline-based (elke balk pakt
      // precies z'n eigen benodigde ruimte), dus een grotere baseline
      // vergroot alleen het bereik tussen kleinste en grootste balk,
      // niet de gaten ertussen.
      ? Math.max(70, Math.round(90 * RS))
      : Math.max(28, Math.round((BAR_H + BAR_GAP) * RS))

  type Single  = SingleBar  & { lane: number; track: 'project' | 'meeting' }
  const packedBars = projectPacked.items.map(b => ({
    ...b, track: b.isMeeting ? 'meeting' as const : 'project' as const,
  })) as Single[]
  // Lege lanes ertussenuit halen: lane-packing kan lanes 0, 1, 2, 4
  // toewijzen (waarbij 3 leeg blijft op de zichtbare bars). We
  // hernummeren naar 0, 1, 2, 3 zodat er geen verticale gap is tussen
  // de gerenderde bars. Behoudt onderlinge volgorde van de originele
  // lane-numbers; alleen 'sluit gaten'.
  const usedLanes = [...new Set(packedBars.map(b => b.lane))].sort((a, b) => a - b)
  const laneRemap = new Map<number, number>()
  usedLanes.forEach((orig, idx) => laneRemap.set(orig, idx))
  const bars: Single[] = packedBars.map(b => ({ ...b, lane: laneRemap.get(b.lane) ?? b.lane }))

  if (bars.length === 0 && vrijBars.length === 0 && meetingsByDay.size === 0) return null

  // Echte 2D-gap-packing: lane-nummers bepalen alleen de stabiele
  // plaatsingsprioriteit, niet meer de uiteindelijke Y-positie. Voor
  // iedere balk scannen we van boven naar beneden naar het eerste
  // rechthoekige gat dat qua hoogte én datumbereik past.
  //
  // Plaatsingsvolgorde: meetings eerst, daarna korte projecten en pas als
  // laatste de lange balken. Daardoor vormen Huisstijl-achtige balken de
  // onderste drager van de stapel in plaats van een scheidslijn waar
  // korte items onnodig onder belanden.
  const BASELINE_AVAIL_H = PROJECT_LANE_H - BAR_GAP_S
  // Kortere items winnen altijd de stapelvolgorde van langere items. Door
  // deze prioriteit zowel op gewone als Vrij-balken te zetten kan een brede
  // achtergrondbalk nooit meer een kort item afdekken.
  const durationZIndex = (days: number): number => 1001 - Math.min(1000, Math.max(1, days))
  // Lift the outer stacking context, not just the bar inside it. Keep
  // meeting controls (5000) above bars and preserve the normal layout.
  const barZIndex = (id: string, days: number): number =>
    hoveredBarId === id ? 2002 : activeBarId === id ? 2001 : durationZIndex(days)
  // Alleen balken die het zichtbare deel van de tijdlijn raken doen mee
  // aan de verticale stapeling. Een balk die links achter de sticky
  // gebruikerskolom is verdwenen mag dus ook geen onzichtbare rijhoogte
  // meer reserveren.
  // Bewaar voor de layout de werkelijk zichtbare geometrie, maar laat de DOM-
  // balk zelf op zijn natuurlijke positie en breedte staan. Eerder kortten we
  // een deels zichtbare balk eerst in tot de scrollrand en knipten we hem
  // daarna nogmaals af met het naamkolommasker. Dat maakte bij iedere swipe
  // een nieuwe halve ronde rand/schaduw pal naast de naamkolom. Nu schuift de
  // echte balk rustig achter het vaste naamvlak; alleen packing en rijhoogte
  // rekenen met het zichtbare stuk.
  const visibleBars = bars.map(b => {
    const visibleLeft = Math.max(viewportStart, b.left)
    const visibleRight = Math.min(viewportEnd, b.left + b.width)
    return {
      ...b,
      renderLeft: b.left,
      renderWidth: b.width,
      visibleLeft,
      visibleWidth: Math.max(1, visibleRight - visibleLeft),
      clippedStart: b.left < viewportStart,
      clippedEnd: b.left + b.width > viewportEnd,
    }
  })
  // Every visible bar needs a position, including finished work left of
  // today. Excluding it here put each historical bar at the same fallback Y.
  const naturalHeights = new Map<string, number>(
    visibleBars.map(b => {
      const personal = onPlace && b.p.status === 'active' && ownerBlock(b.p, memberId, 0, overrides[b.p.id])
      // Reserve title space in the packing calculation too: grips never cover the title or the next item.
      return [b.p.id, planningBarPixelHeight(BASELINE_AVAIL_H, hoursScaleRatio(b.p, memberId)) + (personal ? 32 : 0)]
    }),
  )
  const placementBars = [...visibleBars].sort((a, b) => {
    if (a.isMeeting !== b.isMeeting) return a.isMeeting ? -1 : 1
    if (!a.isMeeting && !b.isMeeting) {
      const aSpan = a.packWidth || a.width
      const bSpan = b.packWidth || b.width
      if (aSpan !== bSpan) return aSpan - bSpan
    }
    if (a.left !== b.left) return a.left - b.left
    return a.lane - b.lane
  })
  const { tops: barTops, bottom: packedBottom } = placePlanningBars(
    placementBars.map(b => ({
      id: b.p.id,
      start: b.visibleLeft,
      end: b.visibleLeft + b.visibleWidth,
      height: naturalHeights.get(b.p.id) ?? BASELINE_AVAIL_H,
    })),
    BAR_GAP_S,
  )
  const emptyViewportHeight = Math.max(8, Math.round(10 * RS))
  const projectHeight = packedBottom > 0
    ? packedBottom + BAR_GAP_S + meetingSummaryHeight
    : Math.max(emptyViewportHeight, meetingSummaryHeight + BAR_GAP_S * 2)
  const vrijTop = 2 + meetingSummaryHeight
  const vrijHeight = Math.max(20, BASELINE_AVAIL_H)
  // Bij alleen Vrij is er geen gepackte balk om de rij open te houden.
  // Reserveer precies de getekende hoogte, zonder een extra lane toe te voegen.
  const height = Math.max(projectHeight, vrijBars.length ? vrijTop + vrijHeight : 0)

  return (
    <div>
    <div data-testid={`planning-timeline-${memberId}`} style={{
      position: 'relative', height, overflow: 'hidden', isolation: 'isolate',
      // De tijdlijn schuift horizontaal achter de sticky personenkolom.
      // Balken werden al op viewportStart ingekort, maar de kolomlijnen
      // niet. Knip daarom de hele laag op exact dezelfde lokale x-grens af.
      // Zo kunnen weeklijnen, deadlines en schaduwen nooit door de vaste
      // sectie met naam/avatar heen tekenen.
      // Gebruik de CSS-scrollwaarde die in dezelfde scroll-event direct op
      // het raster wordt gezet. De React viewport-state loopt bij een harde
      // trackpad-swipe bewust enkele pixels achter om renders te beperken;
      // als masker gaf dat een kort flitsend lek onder de naamkolom.
      clipPath: 'inset(0 0 0 var(--planner-scroll-left, 0px))',
      transition: 'height 380ms cubic-bezier(0.22, 1, 0.36, 1)',
      willChange: 'height, clip-path',
    }}>
      <PlanningDeadlines projects={owned} cols={cols} zoom={zoom} onOpen={onBarClick} onChange={onDeadlineChange}
        anchors={visibleBars.map(b=>({id:b.p.id,parentId:b.p.parentProjectId,top:(barTops.get(b.p.id)??0)+meetingSummaryHeight,left:b.visibleLeft,right:b.visibleLeft+b.visibleWidth}))}/>
      {cols.map((col, i) => (
        <div key={col.key} style={{ position: 'absolute', left: cols.slice(0,i).reduce((s,c)=>s+c.widthPx,0), top: 0, bottom: 0, width: col.widthPx, borderLeft: '1px solid var(--border-strong)', pointerEvents: 'none' }} />
      ))}
      {[...meetingsByDay.entries()].map(([day, dayMeetings]) => {
        const dayStart = new Date(`${day}T00:00:00`)
        const daySlice = colW / 5
        const left = dateToWeekPx(dayStart, gridStart, colW)
        if (left >= viewportEnd || left + daySlice <= viewportStart) return null
        return (
          <MeetingDaySummary key={`meeting-summary-${day}`} meetings={dayMeetings} memberId={memberId} left={left} width={daySlice}
            onOpen={onBarClick} onDone={p => onMarkDone(p, memberId)} />
        )
      })}
      {/* Vrij-blokken hebben hun eigen laag en een vaste werkdaghoogte,
          los van de stapeling van werk en meetings. */}
      {vrijBars.map(b => {
        // Vrij-bars zijn óók sleepbaar — Google-gesynchroniseerde events
        // blijven read-only (bewerk via Google Calendar). Inline drag-flow
        // i.p.v. DraggableBar omdat we de full-height groene tape-styling
        // willen houden i.p.v. een compacte project-bar.
        const isReadOnly = b.p.source === 'google'
        const dpx = 7 / colW
        function startVrijDrag(e: React.MouseEvent) {
          if (isReadOnly) return
          e.preventDefault(); e.stopPropagation()
          const startX = e.clientX, startY = e.clientY
          const origStart = b.p.startDate, origEnd = b.p.endDate
          let didDrag = false
          let reassignTarget: string | null = null
          const rows: { id: string; top: number; bottom: number }[] = []
          for (const el of document.querySelectorAll<HTMLElement>('[data-member-id]')) {
            const r = el.getBoundingClientRect()
            const id = el.dataset.memberId
            if (id) rows.push({ id, top: r.top, bottom: r.bottom })
          }
          function clearHL() {
            for (const el of document.querySelectorAll<HTMLElement>('[data-member-id][data-reassign-target]')) {
              el.style.background = ''; el.style.outline = ''; el.style.outlineOffset = ''
              el.removeAttribute('data-reassign-target')
            }
          }
          function highlight(id: string | null) {
            clearHL()
            if (!id) return
            const el = document.querySelector<HTMLElement>(`[data-member-id="${id}"]`)
            if (!el) return
            el.dataset.reassignTarget = '1'
            el.style.background = 'rgba(88,150,255,0.18)'
            el.style.outline = '2px solid rgba(88,150,255,0.85)'
            el.style.outlineOffset = '-2px'
          }
          if (typeof window !== 'undefined') {
            (window as unknown as { __yokoDragActive?: boolean }).__yokoDragActive = true
          }
          function onMove(ev: MouseEvent) {
            const dx = ev.clientX - startX
            const dy = ev.clientY - startY
            if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && !didDrag) return
            if (Math.abs(dx) >= 10 || Math.abs(dy) >= 10) didDrag = true
            if (onReassign) {
              let hit: string | null = null
              for (const r of rows) {
                if (ev.clientY >= r.top && ev.clientY <= r.bottom) { hit = r.id; break }
              }
              if (hit === memberId) reassignTarget = null
              else if (hit !== null) reassignTarget = hit
            }
            highlight(reassignTarget)
            if (reassignTarget) return
            const ddays = Math.round(dx * dpx)
            const ss = origStart ? addDays(origStart, ddays) : null
            const se = origEnd ? addDays(origEnd, ddays) : null
            onDragMove(b.p, ss, se)
          }
          function onUp(ev: MouseEvent) {
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
            if (typeof window !== 'undefined') {
              (window as unknown as { __yokoDragActive?: boolean }).__yokoDragActive = false
              window.setTimeout(resumeBoardRefresh, 0)
            }
            onDragMove(b.p, origStart, origEnd)
            clearHL()
            if (reassignTarget && onReassign) {
              onReassign(b.p, memberId, reassignTarget)
              return
            }
            if (!didDrag) { onBarClick(b.p); return }
            const dx = ev.clientX - startX
            const ddays = Math.round(dx * dpx)
            const ns = origStart ? addDays(origStart, ddays) : null
            const ne = origEnd ? addDays(origEnd, ddays) : null
            onDragEnd(b.p, ns, ne)
          }
          window.addEventListener('mousemove', onMove)
          window.addEventListener('mouseup', onUp)
        }
        return (
          <div key={`vrij_${b.p.id}`}
            onPointerEnter={() => setHoveredBarId(b.p.id)}
            onPointerLeave={() => setHoveredBarId(id => id === b.p.id ? null : id)}
            onPointerDownCapture={() => setActiveBarId(b.p.id)}
            onMouseDown={isReadOnly ? undefined : startVrijDrag}
            onClick={isReadOnly ? () => onBarClick(b.p) : undefined}
            title={isReadOnly ? `${b.p.name} · bewerk in Google Calendar` : `${b.p.name} · sleep om te verplaatsen`}
            style={{
              // Vrij = volledige dag vrij — visueel blokkeert 't álle
              // lanes van die rij, dus bewust niet in de gewone skyline-
              // packing. Hoogte = 100% van BASELINE_AVAIL_H, exact zoals
              // een ECHTE 8u/dag-werkdag via hoursScaleRatio ook op 100%
              // uitkomt — een vaste absolute maat i.p.v. 100% van de
              // (wisselende) rij-hoogte, anders zou vrij op een drukke
              // dag ineens hoger ogen dan op een rustige dag.
              position: 'absolute', top: vrijTop, height: vrijHeight,
              // Laat ook Vrij-balken met hun echte geometrie achter de
              // sticky naamkolom schuiven. Een viewport-clamp maakte hier
              // anders opnieuw een zichtbare nep-rand bij iedere scroll.
              left: b.left + 2, width: Math.max(1, b.width - 4),
              background: 'repeating-linear-gradient(135deg, rgba(95,160,110,0.92) 0 10px, rgba(72,130,82,0.85) 10px 20px)',
              border: '2px solid rgba(72,130,82,1)',
              borderRadius: 10,
              display: 'flex', alignItems: 'flex-start', justifyContent: 'flex-start',
              padding: '5px 9px', gap: 6,
              cursor: isReadOnly ? 'pointer' : 'grab',
              userSelect: 'none',
              zIndex: barZIndex(b.p.id, b.durationDays),
              fontSize: 12.5, fontWeight: 700, color: '#fff',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              textShadow: '0 1px 2px rgba(0,0,0,0.4)',
              boxShadow: '0 2px 10px rgba(72,130,82,0.45)',
            }}>
            <span aria-hidden style={{ fontSize: 16, lineHeight: 1, filter: 'drop-shadow(0 1px 0 rgba(0,0,0,0.15))' }}>🌴</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.p.name}</span>
          </div>
        )
      })}
      {/* Hele-dag-blokken werden voorheen apart gerenderd als full-height
          tile. Nu gaan ze via dezelfde lane-packing als gewone project-
          bars zodat 'n 8u/dag bar overal even hoog oogt en proportioneel
          is met 4u/dag, 2u/dag, etc. */}
      {visibleBars.map(b => {
        const top = 0
        const wrapperH = height
        const barH = naturalHeights.get(b.p.id) ?? BASELINE_AVAIL_H
        return (
          <div key={b.p.id}
            onPointerEnter={() => setHoveredBarId(b.p.id)}
            onPointerLeave={() => setHoveredBarId(id => id === b.p.id ? null : id)}
            onPointerDownCapture={() => setActiveBarId(b.p.id)}
            style={{ position: 'absolute', top, left: 0, right: 0, height: wrapperH, pointerEvents: 'none', zIndex: barZIndex(b.p.id, b.durationDays) }}>
            {/* laneH hoeft nu geen gedeelde tabelwaarde meer te zijn —
                 elke bar krijgt gewoon z'n eigen hoogte + gap. barHeight-
                 Override/topOverride komen uit de skyline-berekening
                 hierboven (zie comment daar). */}
            <MeetingHoverBar project={b.p} memberId={memberId} team={team} left={b.renderLeft} width={b.renderWidth} colW={colW}
              onPlace={onPlace}
              laneH={barH + BAR_GAP_S}
              stackH={wrapperH}
              laneIdx={b.lane}
              scaleByHours={zoom === 'week' || zoom === 'maand'}
              barHeightOverride={barH}
              topOverride={(barTops.get(b.p.id) ?? 0) + meetingSummaryHeight}
              hideStartHandle={b.clippedStart}
              hideEndHandle={b.clippedEnd}
              onDragEnd={(s, e) => onDragEnd(b.p, s, e)}
              onClick={() => onBarClick(b.p)}
              onReassign={onReassign} />
          </div>
        )
      })}
    </div>
    </div>
  )
}

// Meetings collapse to ONE clean pill per day. For a single meeting we show
// its name; for multiple we show "N meetings". Hours sum into the trailing
// label. Click opens a popover with the full list — and the popover is
// exclusive (opening this one closes any other open popover on the page).
const MEETING_BAR_H = 18

// Eén meeting-bar met hover-popover. Wraps DraggableBar zodat de balk
// gewoon sleep-/klikbaar blijft, maar bij hover een mini-kaartje toont
// met naam, tijd, uren en link naar Google Calendar.
function MeetingHoverBar({ onPlace, project, memberId, team, left, width, colW, laneH, stackH, laneIdx, scaleByHours, barHeightOverride, topOverride, hideStartHandle, hideEndHandle, onDragEnd, onClick, onReassign }: {
  onPlace?: (project: Project, offset: number | undefined, span?: number) => void
  project: Project
  memberId: string
  team?: TeamMember[]
  left: number
  width: number
  colW: number
  laneH: number
  stackH?: number
  laneIdx?: number
  scaleByHours?: boolean
  barHeightOverride?: number
  topOverride?: number
  hideStartHandle?: boolean
  hideEndHandle?: boolean
  onDragEnd:  (s: string | null, e: string | null) => void
  onClick: () => void
  onReassign?: (p: Project, fromMemberId: string, toMemberId: string) => void
}) {
  const isMobile = useIsMobile()
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [popPos, setPopPos] = useState<{ top: number; left: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const hoverTimer = useRef<number | null>(null)
  const cancel = () => { if (hoverTimer.current != null) { window.clearTimeout(hoverTimer.current); hoverTimer.current = null } }
  // Korte close-delay (40ms i.p.v. 120) zodat de overgang van de ene bar
  // naar de andere niet voelt alsof 't oude kaartje blijft hangen.
  const schedule = () => {
    cancel()
    if (pinned) return
    hoverTimer.current = window.setTimeout(() => setHovered(false), 40)
  }

  // Exclusieve hover: zodra ergens een ANDERE bar opent, sluiten we direct.
  // Zo verschijnt de popup van een net-aangehoverde bar onmiddellijk en
  // hoeft de gebruiker niet eerst te wachten op het 'wegfaden' van 't
  // vorige kaartje. Window-event ipv shared context-state: lichter.
  useEffect(() => {
    function onOther(e: Event) {
      const ce = e as CustomEvent<{ id: string }>
      if (ce.detail?.id !== project.id) {
        cancel()
        setPinned(false)
        setHovered(false)
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('yoko-bar-hover-open', onOther)
      return () => window.removeEventListener('yoko-bar-hover-open', onOther)
    }
  }, [project.id])

  useEffect(() => {
    if (!pinned) return
    const close = (event: Event) => {
      const target = event.target as HTMLElement | null
      if (target && (wrapRef.current?.contains(target) || target.closest?.(`[data-meeting-hover="${project.id}"]`))) return
      setPinned(false)
      setHovered(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [pinned, project.id])

  useEffect(() => () => cancel(), [])

  function openPopover(ev?: React.MouseEvent) {
    cancel()
    const popW = 280
    // Posities baseren op de muis-coordinaat zodat 't kaartje altijd
    // dichtbij de bar verschijnt. De wrapRef beslaat de hele row-hoogte
    // dus die kunnen we niet gebruiken — anders landt 't kaartje ver
    // onder de daadwerkelijke bar.
    const mouseY = ev?.clientY
    const mouseX = ev?.clientX
    const baseX  = typeof mouseX === 'number' ? mouseX - popW / 2 : 8
    const baseY  = typeof mouseY === 'number' ? mouseY + 14 : 100
    const lx = Math.min(baseX, window.innerWidth - popW - 8)
    setPopPos({ top: baseY, left: Math.max(8, lx) })
    setHovered(true)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('yoko-bar-hover-open', { detail: { id: project.id } }))
    }
  }
  function movePopover(ev: React.MouseEvent) {
    if (ev.buttons) { setHovered(false); return }
    if (!hovered) return
    const popW = 280
    const baseX = ev.clientX - popW / 2
    const baseY = ev.clientY + 14
    const lx = Math.min(baseX, window.innerWidth - popW - 8)
    setPopPos({ top: baseY, left: Math.max(8, lx) })
  }

  function toggleMobilePopover() {
    if (!isMobile || project.source !== 'google') { onClick(); return }
    cancel()
    if (pinned) {
      setPinned(false)
      setHovered(false)
      return
    }
    const r = wrapRef.current?.getBoundingClientRect()
    const popW = Math.min(280, window.innerWidth - 16)
    const popH = 150
    const left = Math.max(8, Math.min((r?.left ?? 8), window.innerWidth - popW - 8))
    const below = (r?.bottom ?? 80) + 8
    const top = below + popH <= window.innerHeight ? below : Math.max(8, (r?.top ?? 170) - popH - 8)
    setPopPos({ top, left })
    setPinned(true)
    setHovered(true)
    window.dispatchEvent(new CustomEvent('yoko-bar-hover-open', { detail: { id: project.id } }))
  }

  const hours = project.estHours || 0
  const personal = hovered && onPlace && project.status === 'active'
    ? ownerBlock(project, memberId, project.ownerWorkPeriods?.[memberId]?.start ?? project.ownerDayOffsets?.[memberId] ?? 0, loadCategoryOverrides()[project.id]) : null
  const startTime = project.startTime
  const endTime   = project.endTime
  const timeStr = startTime
    ? (endTime ? `${startTime}–${endTime}` : startTime)
    : null

  return (
    <div ref={wrapRef}
      onMouseEnter={openPopover}
      onMouseMove={movePopover}
      onMouseLeave={schedule}
      style={{ position: 'absolute', top: 0, left: 0, right: 0, height: laneH, pointerEvents: 'none' }}>
      <DraggableBar project={project} memberId={memberId} team={team} left={left} width={width} colW={colW} small={false}
        onPlace={onPlace}
        laneH={laneH} stackH={stackH} laneIdx={laneIdx} scaleByHours={scaleByHours ?? false}
        barHeightOverride={barHeightOverride} topOverride={topOverride}
        hideStartHandle={hideStartHandle} hideEndHandle={hideEndHandle}
        onDragEnd={onDragEnd} onClick={toggleMobilePopover} onReassign={onReassign} />
      {hovered && popPos && typeof document !== 'undefined' && createPortal(
        // pointer-events: none op de buitenkant zodat de muis door 't
        // kaartje heen kan om de balk eronder te bereiken. Eventuele
        // klikbare elementen binnenin (zoals de Google-link) krijgen
        // expliciet pointer-events: auto.
        <div data-meeting-hover={project.id}
          style={{ position: 'fixed', top: popPos.top, left: popPos.left, zIndex: 9000,
            width: 'min(280px, calc(100vw - 16px))', pointerEvents: pinned ? 'auto' : 'none',
            background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10,
            padding: '10px 12px',
            boxShadow: '0 16px 40px rgba(0,0,0,0.35), 0 2px 6px rgba(0,0,0,0.12)' }}>
          {project.parentName && project.parentName !== project.name && (
            <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)',
              textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>
              ↳ in {project.parentName}
            </div>
          )}
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)',
            marginBottom: 4, lineHeight: 1.25 }}>
            {project.name}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {timeStr && <span>{timeStr}</span>}
            {timeStr && <span style={{ opacity: 0.4 }}>·</span>}
            <span>{hours}u</span>
            <span style={{ opacity: 0.4 }}>·</span>
            <span>{getBoardConfig(project.board)?.name ?? project.board}</span>
          </div>
          {personal && (
            <div style={{ fontSize: 11.5, lineHeight: 1.45, marginTop: 6, color: 'var(--text-secondary)' }}>
              <strong>Jouw deel · {personal.hours.toLocaleString('nl-NL')} u</strong>
              {project.ownerDayOffsets?.[memberId] == null && !project.ownerWorkPeriods?.[memberId]
                ? ' · Verdeeld over het hele item. Sleep een witte rand om jouw werkperiode te kiezen.'
                : ` · ${formatDragDate(personal.startDate)} – ${formatDragDate(personal.endDate)}. Delete verdeelt je uren weer gelijkmatig.`}
            </div>
          )}
          {project.status && project.status !== 'active' && (
            <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-muted)' }}>
              Status: <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{project.status === 'done' ? 'Done' : project.status}</span>
            </div>
          )}
          {project.externalLink && (
            <a href={project.externalLink} target="_blank" rel="noopener noreferrer"
              onClick={ev => ev.stopPropagation()}
              style={{ display: 'inline-block', marginTop: 8, fontSize: 11, color: 'var(--accent)',
                textDecoration: 'none', fontWeight: 600, pointerEvents: 'auto' }}>
              {project.source === 'google' ? 'Open in Google Calendar ↗' : 'Open bron ↗'}
            </a>
          )}
        </div>,
        document.body)}
    </div>
  )
}

function MeetingCluster({ meetings, width, height, onPick }: { meetings: Project[]; width: number; height: number; onPick: (p: Project) => void }) {
  const [open, setOpen] = useState(false)
  const wrapRef   = useRef<HTMLSpanElement>(null)
  const btnRef    = useRef<HTMLButtonElement>(null)
  const [popPos, setPopPos] = useState<{ top: number; left: number } | null>(null)
  const popoverId = useRef(`mc:${Math.random().toString(36).slice(2)}`).current
  const totalH    = Math.round(meetings.reduce((s, m) => s + (m.estHours || 0), 0) * 10) / 10
  const isSingle  = meetings.length === 1
  const label     = isSingle ? meetings[0].name : `${meetings.length} meetings`

  function setOpenExclusive(next: boolean) {
    if (next && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      // Anchor below the button; if it would clip the right edge, nudge left.
      const popW = 320
      const left = Math.min(r.left, window.innerWidth - popW - 8)
      setPopPos({ top: r.bottom + 4, left: Math.max(8, left) })
    }
    setOpen(next)
    if (next) openExclusivePopover(popoverId)
    else      closeExclusivePopover(popoverId)
  }

  // Close when another popover opens elsewhere.
  useEffect(() => {
    if (!open) return
    return onExclusivePopoverChange(activeId => {
      if (activeId !== popoverId) setOpen(false)
    })
  }, [open, popoverId])

  // Outside click closes the popover — but unlike a full-screen overlay
  // the click still reaches whatever element the user actually clicked on,
  // so clicking another cluster opens it in one step.
  useEffect(() => {
    if (!open) return
    const handler = (e: Event) => {
      const root = wrapRef.current
      if (!root) return
      const target = e.target as Node | null
      if (!target) return
      if (root.contains(target)) return
      if ((target as HTMLElement).closest?.(`[data-mc-popover="${popoverId}"]`)) return
      setOpenExclusive(false)
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('touchstart', handler)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('touchstart', handler)
    }
  }, [open, popoverId])

  // Hover-popup met korte vertraging zodat de muis naar de popover-
  // inhoud kan bewegen zonder dat 'ie meteen sluit. Klik blijft werken
  // voor touch + voor het 'pinnen' tot een outside-click.
  const hoverTimerRef = useRef<number | null>(null)
  function cancelHoverClose() {
    if (hoverTimerRef.current != null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }
  function scheduleHoverClose() {
    cancelHoverClose()
    hoverTimerRef.current = window.setTimeout(() => setOpenExclusive(false), 150)
  }

  // Eén compacte single-line pill, ongeacht pill-breedte. Multi-line
  // stacking met meeting-namen erin werkte niet bij smalle Overzicht-
  // kolommen (dayCellW = colW/5 ≈ 40px → letters per regel). De
  // hoogte van de pill geeft duur weer; hover toont meteen de lijst,
  // klik 'pint' 'em open.
  const phoneSvg = (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, opacity: 0.9 }} aria-hidden="true">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>
    </svg>
  )
  const isVeryNarrow = width < 70
  // Voor smalle pills laten we de naam vallen — alleen icon + Nx + uren.
  const compactLabel = isSingle
    ? (isVeryNarrow ? `${totalH}u` : meetings[0].name)
    : (isVeryNarrow ? `${meetings.length}×` : `${meetings.length}× · ${totalH}u`)

  return (
    <span ref={wrapRef}
      onMouseEnter={() => { cancelHoverClose(); setOpenExclusive(true) }}
      onMouseLeave={scheduleHoverClose}
      style={{ position: 'relative', display: 'inline-block', width: '100%' }}>
      <button ref={btnRef} onClick={e => { e.stopPropagation(); setOpenExclusive(!open) }}
        title={meetings.map(m => `${m.name} · ${m.estHours}u`).join('\n')}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          gap: 6, padding: '0 6px',
          width, height, borderRadius: 6,
          // Zachtere blend met de overige planning-balken: warme amber-tint
          // i.p.v. fel #D8B62E. Donkergrijze tekst houdt contrast vast.
          background: 'rgba(216, 182, 46, 0.55)',
          color: '#2a2410', border: '1px solid rgba(216, 182, 46, 0.85)', cursor: 'pointer',
          fontSize: 11, fontWeight: 600, lineHeight: 1.1,
          boxShadow: 'none',
          overflow: 'hidden', whiteSpace: 'nowrap', textAlign: 'left' }}>
        {phoneSvg}
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {compactLabel}
        </span>
        {isSingle && !isVeryNarrow && (
          <span style={{ flexShrink: 0, opacity: 0.7, fontWeight: 500 }}>{totalH}u</span>
        )}
      </button>
      {open && popPos && typeof document !== 'undefined' && createPortal(
        <div data-mc-popover={popoverId}
          onMouseEnter={cancelHoverClose}
          onMouseLeave={scheduleHoverClose}
          style={{ position: 'fixed', top: popPos.top, left: popPos.left, zIndex: 9000,
            width: 320, maxHeight: 360, overflowY: 'auto',
            background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, padding: 4,
            boxShadow: '0 16px 40px rgba(0,0,0,0.35), 0 2px 6px rgba(0,0,0,0.12)' }}>
          <div style={{ padding: '6px 10px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {meetings.length} meeting{meetings.length === 1 ? '' : 's'} · {totalH}u totaal
          </div>
          {meetings.map(m => (
            <button key={m.id} onClick={e => { e.stopPropagation(); setOpenExclusive(false); onPick(m) }}
              style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 6,
                background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
              <span style={{ width: 14, height: 14, borderRadius: 3, background: 'var(--sup-yellow)', color: '#000', fontSize: 9, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>G</span>
              <span style={{ flex: 1, fontSize: 12.5, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{m.estHours}u</span>
            </button>
          ))}
        </div>,
        document.body)}
    </span>
  )
}

// ─── Detail panel ─────────────────────────────────────────────────────────────
/** Basis voor iedere save: de actuele opgeslagen staat, niet de React-state.
 *  Tijdens een open detailpaneel of een sleepactie slaat de planning
 *  binnenkomende updates bewust over; `allGroups` kan dan achterlopen op wat
 *  een collega intussen heeft gewijzigd. Wie die verouderde kopie opslaat,
 *  zet het werk van die collega terug. */
function latestGroups(boardName: string, rendered: Record<string, BoardGroup[]>): BoardGroup[] {
  return loadGroups(boardName, rendered[boardName] ?? [])
}

/** Een planningbalk voor een subitem heet `{itemId}__si{index}`, met de index
 *  uit de getoonde staat. In de actuele staat kan dat subitem op een andere
 *  plek staan (subitems worden op datum gesorteerd opgeslagen). Zoek 'm
 *  daarom op id terug; -1 wanneer het subitem intussen is verwijderd. */
function currentSubIndex(project: Project, rendered: BoardGroup[], latest: BoardGroup[], parentId: string, index: number): number {
  const parentIn = (groups: BoardGroup[]) => {
    for (const group of groups) for (const item of group.items) if (item.id === parentId) return item
    return undefined
  }
  const id = project.completionSubitemId ?? parentIn(rendered)?.subitems?.[index]?.id
  if (!id) return index
  return (parentIn(latest)?.subitems ?? []).findIndex(sub => sub.id === id)
}

/** Haalt de overgeslagen updates in zodra detailpaneel en sleepactie klaar zijn. */
function resumeBoardRefresh(): void {
  const w = window as unknown as { __yokoDragActive?: boolean; __yokoDetailOpen?: boolean; __yokoRefreshSkipped?: boolean }
  if (w.__yokoDragActive || w.__yokoDetailOpen || !w.__yokoRefreshSkipped) return
  w.__yokoRefreshSkipped = false
  window.dispatchEvent(new CustomEvent('yoko-board-update'))
}

function DetailPanel({ project, allGroups, anchor, onClose, onUpdate, onDuplicate, onDelete }: {
  project: Project
  allGroups: Record<string, BoardGroup[]>
  anchor?: { x: number; y: number } | null
  onClose: () => void
  onUpdate: (p: Project, s: string | null, e: string | null, extra?: Partial<{ estHours: number; notes: string; contactpersoon: string; journal: import("@/lib/boards").JournalEntry[]; ownerHours: Record<string, number>; ownerIds: string[]; links: import("@/lib/boards").ItemLink[]; startTime: string | null; endTime: string | null; status: string; hiddenFromPlanning: boolean }> & Record<string, unknown>) => void
  onDuplicate?: () => void
  onDelete?: () => void
}) {
  const color   = project.color ?? BOARD_COLORS[project.board] ?? '#888'
  // Team = seed (team.json) + live team_members. Eerder gebruikten we
  // alleen de seed, waardoor leden die later via /team-admin zijn
  // toegevoegd (bv. Manuel) niet in de Verdeling-pie verschenen — hun
  // segment kreeg een '?'-badge en hun naam-regel werd weggefilterd.
  const { members: liveTeam } = useTeam()
  const team = useMemo(() => {
    const byId = new Map<string, TeamMember>(teamData.members.map(m => [m.id, m as TeamMember]))
    for (const lm of liveTeam) {
      if (lm.id === 'unassigned' || lm.hidden) continue
      const existing = byId.get(lm.id)
      byId.set(lm.id, existing
        ? { ...existing, name: lm.name || existing.name, color: lm.color || existing.color }
        : { id: lm.id, name: lm.name || lm.id, color: lm.color || '#9aa3ad', weeklyCapacity: lm.weeklyCapacity || 40 })
    }
    return Array.from(byId.values())
  }, [liveTeam])
  const rawProjectId = project.id.slice(project.board.length + 2).replace(/__vrij_\d{4}-\d{2}-\d{2}$/, '')
  const rawSubMatch = rawProjectId.match(/^(.+)__si(\d+)$/)
  const rawParent = allGroups[project.board]?.flatMap(g => g.items).find(i => i.id === (rawSubMatch?.[1] ?? rawProjectId))
  // Read the same subitem that handleDetailUpdate writes, not just parents.
  const rawItem = (rawSubMatch
    ? rawParent?.subitems?.[Number(rawSubMatch[2])]
    : rawParent) as typeof rawParent
  // Gebruik exact dezelfde stabiele parent/subitem-identiteit als Agenda's
  // en To do's. Zo leest en wijzigt Planning niet een kopie, maar dezelfde
  // persoonlijke taakstatus (opgeslagen als completion-event).
  const personalCompletion = completionTargetForProject({
    board: project.board,
    itemId: project.id.slice(project.board.length + 2),
  })
  // Open vanuit Planning niet alleen het juiste bord, maar ook precies de
  // juiste rij en het bijbehorende detailvenster. Voor subitems gebruiken
  // we de stabiele parent/subitem-id's; `__siN` is alleen een afgeleide
  // Planning-id en kan de agenda-drawer zelf niet openen.
  const agendaItemId = personalCompletion?.parentItemId ?? rawParent?.id ?? rawProjectId
  const agendaSubitemId = personalCompletion?.subitemId
  const agendaItemHref = `/projects/${project.board}?focus=${encodeURIComponent(agendaItemId)}&drawer=${encodeURIComponent(agendaItemId)}${agendaSubitemId ? `&subitem=${encodeURIComponent(agendaSubitemId)}` : ''}`

  const [startDate, setStartDate] = useState(project.startDate ?? '')
  const [endDate,   setEndDate]   = useState(project.endDate ?? '')
  const [estHours,  setEstHours]  = useState(String(rawItem?.estHours ?? project.estHours ?? 0))
  // Suggesteer estHours = werkdagen × 8 wanneer de gebruiker een
  // timeline kiest. Overschrijft ALTIJD bij datum-wijziging — user wil
  // dit als principe. Manueel aanpassen blijft mogelijk, maar bij een
  // volgende datum-edit gaat 't terug naar werkdagen×8.
  function autofillEstFromDates(s: string, e: string, currentEst: string): { estHours?: number } {
    // Auto-fill werkdagen × 8 ALLEEN wanneer 't est-veld nog geen
    // waarde heeft. Bestaande hand-ingevulde uren overschrijven we
    // NOOIT — dat is wat de gebruiker bedoelde met 'aanname bij
    // nieuwe items'. Voor een nieuw item is currentEst leeg/0.
    if (!s || !e) return {}
    const cur = parseFloat(currentEst)
    if (Number.isFinite(cur) && cur > 0) return {}
    const sd = new Date(s); const ed = new Date(e)
    if (isNaN(sd.getTime()) || isNaN(ed.getTime()) || ed < sd) return {}
    let workdays = 0
    for (const d = new Date(sd); d <= ed; d.setDate(d.getDate() + 1)) {
      const dow = d.getDay()
      if (dow !== 0 && dow !== 6) workdays++
    }
    return { estHours: workdays * 8 }
  }
  const [notes,     setNotes]     = useState((rawItem?.notes as string) ?? '')
  const [contactpersoon, setContactpersoon] = useState((rawItem?.contactpersoon as string) ?? '')
  const [journal,   setJournal]   = useState<import('@/lib/boards').JournalEntry[]>((rawItem?.journal as import('@/lib/boards').JournalEntry[]) ?? [])
  const [editingName, setEditingName] = useState(false)
  const [nameDraft,   setNameDraft]   = useState(project.name)
  const [links,     setLinks]     = useState<import('@/lib/boards').ItemLink[]>((rawItem?.links as import('@/lib/boards').ItemLink[] | undefined) ?? [])
  const detailOwners = effectiveDetailOwners(rawItem, project)
  const [newEntry,  setNewEntry]  = useState('')
  const [ownerHours, setOwnerHours] = useState<Record<string, number>>(
    detailOwners.ownerHours
  )
  const [ownerIds, setOwnerIds] = useState<string[]>(detailOwners.ownerIds)
  const [ownerPickerOpen, setOwnerPickerOpen] = useState(false)
  const ownerPickerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!ownerPickerOpen) return
    function onDown(ev: MouseEvent) {
      const el = ownerPickerRef.current
      if (el && !el.contains(ev.target as Node)) setOwnerPickerOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [ownerPickerOpen])
  const [entryMentions, setEntryMentions] = useState<string[]>([])
  const { profile } = useProfile()
  const [categoryOverride, setCategoryOverrideState] = useState<WorkloadCategory | null>(loadCategoryOverrides()[project.id] ?? null)
  useEffect(() => {
    setCategoryOverrideState(loadCategoryOverrides()[project.id] ?? null)
    return onCategoryOverridesChange(() => {
      setCategoryOverrideState(loadCategoryOverrides()[project.id] ?? null)
    })
  }, [project.id])
  const currentCategory = effectiveCategory(
    { name: project.name, hours: project.estHours ?? 0, source: project.source },
    categoryOverride,
  )
  function changeCategory(c: WorkloadCategory | null) {
    setCategoryOverrideState(c)
    setCategoryOverride(project.id, c)
  }
  const hasSubitems = ((rawItem?.subitems as { estHours?: number }[] | undefined)?.length ?? 0) > 0
  const effectiveDetailHours = planningDetailHours(
    parseFloat(estHours) || 0,
    (rawItem?.subitems as import('@/lib/boards').SubItem[] | undefined) ?? [],
    ownerHours,
  )

  const distributionFromSubs = effectiveDetailHours.source === 'subitems'
  const distributionValues = distributionFromSubs
    ? relevantOwnerHours(rawItem?.subitems ?? []) : ownerHours
  const distributionOwners = distributionFromSubs
    ? Object.keys(distributionValues) : ownerIds.filter(id => id !== 'unassigned')

  useEffect(() => {
    setStartDate(project.startDate ?? ''); setEndDate(project.endDate ?? '')
    setEstHours(String(rawItem?.estHours ?? project.estHours ?? 0)); setNotes((rawItem?.notes as string) ?? '')
    setContactpersoon((rawItem?.contactpersoon as string) ?? '')
    setJournal((rawItem?.journal as import('@/lib/boards').JournalEntry[]) ?? [])
    setLinks((rawItem?.links as import('@/lib/boards').ItemLink[] | undefined) ?? [])
    const nextOwners = effectiveDetailOwners(rawItem, project)
    setOwnerHours(nextOwners.ownerHours)
    setOwnerIds(nextOwners.ownerIds)
  }, [project.id, project.startDate, project.endDate, project.estHours, JSON.stringify(project.ownerIds), JSON.stringify(rawItem)]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const isGoogle = rawItem?.source === 'google' || project.source === 'google'
  const isMerged = !!project.mergedFrom && project.mergedFrom.length > 1

  // Instant-save: elke veldwijziging in de popup roept commit() aan.
  // Geen Opslaan-knop nodig — Cmd+Z draait de laatste wijziging terug.
  // Eigen kolommen uit de agenda komen als losse sleutels mee; die
  // landen via handleDetailUpdate gewoon op het item.
  type Patch = Record<string, unknown> & Partial<{
    startDate: string | null
    endDate:   string | null
    startTime: string | null
    endTime:   string | null
    estHours:  number
    notes:     string
    contactpersoon: string
    journal:   import('@/lib/boards').JournalEntry[]
    ownerHours: Record<string, number>
    ownerIds:  string[]
    links:     import('@/lib/boards').ItemLink[]
    status:    string
    color:     string | undefined
    hiddenFromPlanning: boolean
  }>
  function commit(patch: Patch) {
    // Google-items zijn voor naam/timeline read-only (sync overschrijft die),
    // maar status, uren en owner-verdeling mogen wel — status wordt door
    // googleSync.resolveStatus gerespecteerd, en estHours/ownerHours blijven
    // staan op de bestaande row mits user-edit (zie sync-preservatie).
    // Notities en journal blokkeren we nog steeds zodat een commit niet
    // onbedoeld waarden van Google overschrijft.
    if (isGoogle) {
      const allowed: Patch = {}
      if (patch.status              !== undefined) allowed.status              = patch.status
      if (patch.estHours            !== undefined) allowed.estHours            = patch.estHours
      if (patch.ownerHours          !== undefined) allowed.ownerHours          = patch.ownerHours
      if (patch.ownerIds            !== undefined) allowed.ownerIds            = patch.ownerIds
      if (patch.hiddenFromPlanning  !== undefined) allowed.hiddenFromPlanning  = patch.hiddenFromPlanning
      if (Object.prototype.hasOwnProperty.call(patch, 'color')) allowed.color = patch.color
      if (Object.keys(allowed).length === 0) return
      onUpdate(project, project.startDate ?? null, project.endDate ?? null, allowed)
      return
    }
    // Bouw de volledige nieuwe state (patch overschrijft, anders fallback op
    // huidige local state) en stuur door naar handleDetailUpdate in de parent.
    const nextStart = patch.startDate !== undefined ? patch.startDate : (startDate || null)
    const nextEnd   = patch.endDate   !== undefined ? patch.endDate   : (endDate   || null)
    const nextEst   = patch.estHours  !== undefined ? patch.estHours  : (parseFloat(estHours) || 0)
    const nextNotes = patch.notes     !== undefined ? patch.notes     : notes
    const nextContactpersoon = patch.contactpersoon !== undefined ? patch.contactpersoon : contactpersoon
    const nextJournal    = patch.journal    !== undefined ? patch.journal    : journal
    // Uren erbij? Dan groeit ieders aandeel mee. Eerder bleef de verdeling
    // op de oude uren staan: zette je een klus van 20 naar 40 uur, dan
    // stond er nog steeds 10 + 10 en zakte iedereen van 50% naar 25% —
    // terwijl de taart hetzelfde hoorde te blijven en alleen de uren
    // groter moesten worden.
    let nextOwnerHours = patch.ownerHours !== undefined ? patch.ownerHours : ownerHours
    const nextLinks      = patch.links      !== undefined ? patch.links      : links
    const rawOwners      = patch.ownerIds   !== undefined ? patch.ownerIds   : ownerIds
    // 'unassigned' alleen behouden als enige owner; anders eruit filteren.
    const cleaned = rawOwners.length > 1 ? rawOwners.filter(id => id !== 'unassigned') : rawOwners
    const finalOwners = cleaned.length === 0 ? ['unassigned'] : cleaned
    if (effectiveDetailHours.source !== 'subitems') {
      nextOwnerHours = normalizeOwnerHours(finalOwners, nextEst, nextOwnerHours)
      setOwnerHours(nextOwnerHours)
    }

    const extra: Patch = {
      notes: nextNotes,
      contactpersoon: nextContactpersoon,
      journal: nextJournal,
      ownerHours: nextOwnerHours,
      ownerIds: finalOwners,
      links: nextLinks,
    }
    if (patch.startTime          !== undefined) extra.startTime          = patch.startTime
    if (patch.endTime            !== undefined) extra.endTime            = patch.endTime
    if (patch.status             !== undefined) extra.status             = patch.status
    if (patch.hiddenFromPlanning !== undefined) extra.hiddenFromPlanning = patch.hiddenFromPlanning
    if (effectiveDetailHours.source !== 'subitems') extra.estHours = nextEst
    else delete extra.ownerHours
    // Alles wat hierboven niet expliciet genoemd staat — de naam en de
    // eigen kolommen van de agenda — ging verloren: deze functie bouwde
    // een vast object op en liet losse sleutels vallen. Nu reizen ze mee.
    const HANDLED = new Set([
      'startDate', 'endDate', 'estHours', 'notes', 'contactpersoon', 'journal',
      'ownerHours', 'ownerIds', 'links', 'startTime', 'endTime', 'status', 'hiddenFromPlanning',
    ])
    for (const [key, value] of Object.entries(patch)) {
      if (HANDLED.has(key)) continue
      extra[key] = value
    }
    onUpdate(project, nextStart, nextEnd, extra)

    // Geschiedenis + notificaties per soort wijziging (alleen wat écht veranderde).
    const rawItemId = project.id.slice(project.board.length + 2)
    const baseMeta = { boardId: project.board, itemName: project.name }
    if (patch.startDate !== undefined || patch.endDate !== undefined) {
      const oldStart = project.startDate ?? '—'
      const oldEnd   = project.endDate   ?? '—'
      logItemActivity(rawItemId, 'wijzigde de timeline',
        `${oldStart} – ${oldEnd}  →  ${nextStart ?? '—'} – ${nextEnd ?? '—'}`,
        { ...baseMeta, field: 'startDate', before: { startDate: project.startDate, endDate: project.endDate }, after: { startDate: nextStart, endDate: nextEnd } }).catch(() => {})
    }
    if (patch.estHours !== undefined && !hasSubitems) {
      const oldEst = project.estHours ?? 0
      if (oldEst !== nextEst) {
        logItemActivity(rawItemId, 'zette uren', `${oldEst}u → ${nextEst}u`,
          { ...baseMeta, field: 'estHours', before: oldEst, after: nextEst }).catch(() => {})
      }
    }
    if (patch.status !== undefined) {
      const oldStatus = project.status ?? ''
      if (oldStatus !== patch.status) {
        logItemActivity(rawItemId, 'zette status', `${oldStatus || '—'} → ${patch.status || '—'}`,
          { ...baseMeta, field: 'status', before: oldStatus, after: patch.status }).catch(() => {})
      }
    }
    if (patch.ownerIds !== undefined) {
      const prevOwners = new Set(((rawItem?.ownerIds as string[] | undefined) ?? project.ownerIds) ?? [])
      const beforeOwners = [...prevOwners]
      for (const newId of finalOwners) {
        if (newId === 'unassigned' || prevOwners.has(newId)) continue
        createNotification({
          recipientId: newId,
          actorId:     profile?.memberId ?? null,
          kind:        'assigned',
          contextKind: 'board_item',
          contextId:   project.id,
          href:        `/projects/${project.board}`,
          body:        project.name,
        }).catch(() => {})
        const memberName = teamData.members.find(m => m.id === newId)?.name
        logItemActivity(rawItemId, 'wees iemand toe', memberName ?? newId,
          { ...baseMeta, field: 'ownerIds', before: beforeOwners, after: finalOwners }).catch(() => {})
      }
    }
  }
  function addEntry() {
    const text = newEntry.trim()
    if (!text) return
    const entry: import('@/lib/boards').JournalEntry = {
      id: Date.now().toString(), ts: new Date().toISOString(), text, authorId: profile?.memberId,
    }
    const nextJournal = [...journal, entry]
    setJournal(nextJournal)
    commit({ journal: nextJournal })
    // Notificatie per @mention in deze journal-entry
    for (const rid of entryMentions) {
      createNotification({
        recipientId: rid,
        actorId:     profile?.memberId ?? null,
        kind:        'mention',
        contextKind: 'board_item',
        contextId:   project.id,
        href:        `/projects/${project.board}`,
        body:        text.length > 90 ? text.slice(0, 90) + '…' : text,
      }).catch(() => {})
    }
    setNewEntry('')
    setEntryMentions([])
  }
  function deleteEntry(id: string) {
    const nextJournal = journal.filter(x => x.id !== id)
    setJournal(nextJournal)
    commit({ journal: nextJournal })
  }
  const owners = team.filter(m => project.ownerIds.includes(m.id))

  // Bereken een anker-positie naast de klik zodat de rest van de planning
  // zichtbaar blijft. Valt bij ontbreken van anchor terug op gecentreerd.
  const vw = typeof window !== 'undefined' ? window.innerWidth  : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const isMobile = vw < 740
  // De kolommen van het bord waar dit item op staat. Wat je op de agenda
  // ziet, hoort hier ook te staan: eerder kwamen alleen zelfgemaakte
  // 'custom_…'-kolommen door en bleven vaste kolommen als Contactpersoon
  // onzichtbaar, terwijl hun waarde wél werd meegeschreven.
  const boardColumns = getBoardConfig(project.board)?.columns ?? []
  // Deze hebben hierboven een eigen rij; die zou je anders dubbel zien.
  // 'dagen' staat als '· 0,6 d' naast Est Time en is sowieso afgeleid.
  const eigenRijen = new Set(['ownerIds', 'status', 'timeline', 'deadline', 'estHours', 'dagen', 'notes'])
  const extraColumns = boardColumns.filter((col: ColumnDef) => !col.hidden
    && !eigenRijen.has(col.key)
    // Owners, status en een periode vragen om een eigen besturing; die
    // kolommen hebben hun rij al. Wat overblijft is tekst of een getal.
    && col.type !== 'owners' && col.type !== 'status' && col.type !== 'daterange')
  const deadlineKolom = boardColumns.some((col: ColumnDef) => col.key === 'deadline' && !col.hidden)
  // Achtergrond vastzetten zolang het venster open staat. Samen met
  // overscroll-behavior houdt dit de browser-refresh tegen die opdook
  // zodra je in het venster naar boven veegde.
  useEffect(() => {
    if (typeof document === 'undefined') return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [])
  const POP_W = isMobile ? Math.min(vw - 16, 420) : 460
  const POP_H_MAX = Math.min(700, vh * (isMobile ? 0.9 : 0.85))
  const MARGIN = 12
  let popLeft = (vw - POP_W) / 2
  let popTop  = (vh - POP_H_MAX) / 2
  if (anchor && !isMobile) {
    // Zet het venster direct naast het aangeklikte workload-bolletje. De
    // oude afstand van 120px liet het venster geregeld helemaal links van
    // de klik uitkomen, terwijl het juist bij de uren hoort. Alleen wanneer
    // rechts echt geen plaats is wijkt het venster naar de andere zijde uit.
    const POP_GAP = 14
    const rightOf = anchor.x + POP_GAP
    const leftOf  = anchor.x - POP_GAP - POP_W
    if (rightOf + POP_W + MARGIN <= vw) popLeft = rightOf
    else if (leftOf >= MARGIN)          popLeft = leftOf
    else                                popLeft = Math.max(MARGIN, vw - POP_W - MARGIN)
    popTop = Math.max(MARGIN, Math.min(vh - POP_H_MAX - MARGIN, anchor.y - POP_H_MAX / 2))
  }

  return (
    <>
    {/* Lichte backdrop — vangt clicks-buiten voor sluiten, maar laat de
        rest van de planning zichtbaar (geen blur, geen donkere overlay) zodat
        je live ziet wat een wijziging met de workload doet. */}
    <div onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 299,
        background: isMobile ? 'rgba(0,0,0,0.45)' : 'transparent',
        overscrollBehavior: 'contain', touchAction: 'none' }} />
    {/* Mobiel is dit een bottom sheet: volle breedte, onderaan vast, zodat
        je 'm met je duim kunt bedienen. Desktop blijft een popup naast de
        balk waar je op klikte. */}
    <div style={isMobile ? {
      position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 300,
      maxHeight: '92vh',
      background: 'var(--bg-card)', borderRadius: '18px 18px 0 0', borderTop: '1px solid var(--border)',
      display: 'flex', flexDirection: 'column',
      boxShadow: '0 -10px 40px rgba(0,0,0,0.4)',
      overflow: 'hidden',
      // Zonder dit ketent een swipe aan de bovenkant van de lijst door
      // naar de pagina eronder, en trekt de browser 'pull to refresh'
      // open — midden in het bewerken van een item.
      overscrollBehavior: 'contain' as const,
    } : {
      position: 'fixed', left: popLeft, top: popTop,
      width: POP_W, maxHeight: POP_H_MAX, zIndex: 300,
      background: 'var(--bg-card)', borderRadius: 14, border: '1px solid var(--border)',
      display: 'flex', flexDirection: 'column',
      boxShadow: '0 14px 36px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)',
      overflow: 'hidden',
      overscrollBehavior: 'contain' as const,
    }}>
      {isMobile && (
        <div aria-hidden style={{ padding: '8px 0 2px', display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
          <span style={{ width: 38, height: 4, borderRadius: 2, background: 'var(--border-strong)' }} />
        </div>
      )}
      <div style={{ padding: '16px 18px 12px', borderBottom: '1px solid var(--border)', background: color + '18' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
          <div>
            <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.3, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 7 }}>
              {rawItem?.source === 'google' && <GoogleBadge href={rawItem?.externalLink as string | undefined} size={15} />}
              {/* Klik de titel om te hernoemen — daarvoor moest je terug
                  naar de agenda. Google-items houden hun naam uit de
                  agenda-afspraak, dus die blijven read-only. */}
              {isGoogle || editingName ? (
                editingName ? (
                  <input autoFocus value={nameDraft}
                    onChange={event => setNameDraft(event.target.value)}
                    onBlur={() => {
                      const next = nameDraft.trim()
                      setEditingName(false)
                      if (next && next !== project.name) commit({ name: next })
                      else setNameDraft(project.name)
                    }}
                    onKeyDown={event => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') { setNameDraft(project.name); setEditingName(false) }
                    }}
                    style={{ flex: 1, minWidth: 0, font: 'inherit', color: 'var(--text-primary)',
                      background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 6,
                      padding: '2px 6px', outline: 'none' }} />
                ) : project.name
              ) : (
                <span onClick={() => { setNameDraft(project.name); setEditingName(true) }}
                  title="Klik om de naam te wijzigen"
                  style={{ cursor: 'text', borderRadius: 4, padding: '1px 3px', margin: '-1px -3px' }}>
                  {project.name}
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              in → <Link
                href={agendaItemHref}
                title="Open en licht dit item uit in de agenda"
                style={{ color, fontWeight: 600, textDecoration: 'none' }}
                onMouseEnter={e => (e.currentTarget.style.textDecoration = 'underline')}
                onMouseLeave={e => (e.currentTarget.style.textDecoration = 'none')}>
                {getBoardConfig(project.board)?.name ?? project.board}
              </Link>{project.group ? <> · {project.group}</> : null}
              {rawItem?.source === 'google' && <span style={{ marginLeft: 8, color: '#a05400' }}>· Bewerk in Google Calendar</span>}
            </div>
            {project.parentName && project.parentName !== project.name && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ opacity: 0.7 }}>↳ subitem van</span>
                <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{project.parentName}</span>
              </div>
            )}
          </div>
          <button onClick={onClose} aria-label="Sluiten"
            style={{
              background: isMobile ? 'var(--bg-base)' : 'none',
              border: isMobile ? '1px solid var(--border)' : 'none',
              cursor: 'pointer',
              fontSize: isMobile ? 22 : 18, color: 'var(--text-primary)', lineHeight: 1,
              padding: isMobile ? '6px 12px' : '2px 4px',
              borderRadius: isMobile ? 8 : 4, flexShrink: 0,
              minWidth: isMobile ? 38 : undefined, minHeight: isMobile ? 38 : undefined,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-primary)')}
            onMouseLeave={e => (e.currentTarget.style.color = isMobile ? 'var(--text-primary)' : 'var(--text-muted)')}>×</button>
        </div>
      </div>
      {isMerged && (
        <div style={{ padding: '10px 18px', background: 'rgba(176,198,235,0.18)', borderBottom: '1px solid var(--border)', fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
          {project.mergedFrom!.length} terugkerende afspraken — onderstaand alle data.
        </div>
      )}
      {isMerged && (
        <div style={{ flex: 1, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', padding: '12px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {[...project.mergedFrom!]
            .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''))
            .map(sub => {
              const sd  = sub.startDate ? new Date(sub.startDate) : null
              const fmt = sd ? sd.toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' }) : '—'
              return (
                <a key={sub.id}
                  href={sub.externalLink ?? '#'}
                  target={sub.externalLink ? '_blank' : undefined}
                  rel="noopener noreferrer"
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8,
                    border: '1px solid var(--border-light)', background: 'var(--bg-hover)',
                    color: 'var(--text-primary)', textDecoration: 'none', fontSize: 13 }}>
                  <span style={{ width: 14, height: 14, borderRadius: 3, background: 'var(--sup-yellow)', color: '#000', fontSize: 9, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>G</span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fmt}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{sub.estHours}u</span>
                  {sub.externalLink && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>↗</span>}
                </a>
              )
            })}
        </div>
      )}
      {!isMerged && (() => {
        // Externe link opzoeken: rawItem, project zelf, of de parent-rij bij
        // subitem-projects. Dat doen we los van isGoogle zodat een meeting
        // waarvan het source-stempel verdween (manueel verplaatst, oud item
        // etc.) toch nog de Google-link laat zien.
        let href = (rawItem?.externalLink as string | undefined) ?? project.externalLink ?? null
        if (!href && project.id.includes('__si')) {
          const parentSuffix = project.id.slice(project.board.length + 2).split('__si')[0]
          const parent = allGroups[project.board]?.flatMap(g => g.items).find(i => i.id === parentSuffix)
          href = (parent?.externalLink as string | undefined) ?? null
        }
        if (!isGoogle && !href) return null
        return (
          <div style={{ padding: '10px 18px', background: 'rgba(216,182,46,0.18)', borderBottom: '1px solid var(--border)', fontSize: 12.5, fontWeight: 600, color: '#7a5a0a', display: 'flex', alignItems: 'center', gap: 8 }}>
            {isGoogle
              ? <span>Read-only — wijzig dit item in Google Calendar.</span>
              : <span>Dit item is verbonden met een Google Calendar-event.</span>}
            {href && (
              <a href={href} target="_blank" rel="noopener noreferrer"
                style={{ marginLeft: 'auto', color: '#7a5a0a', fontWeight: 700, textDecoration: 'underline',
                  display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                Open in Google Calendar ↗
              </a>
            )}
          </div>
        )
      })()}
      {!isMerged && <div style={{ flex: 1, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', padding: isMobile ? '16px 16px 28px' : '16px 18px' }}>
        {/* Eerst wanneer en hoeveel, dan pas hoe het verdeeld wordt.
            Andersom las het van achter naar voren: je zag een
            taartpunt-verdeling van uren die verderop pas werden
            ingevuld. */}
        <Row label="Timeline">
          {/* Dezelfde datumcel als op de agenda: een pil met de periode en
              een echte kalender erachter. Hier stonden twee losse
              invoervelden met een pijltje ertussen — ander ding, zelfde
              taak. */}
          <div style={{ opacity: isGoogle ? 0.6 : 1, pointerEvents: isGoogle ? 'none' : undefined, maxWidth: 320 }}>
            <DateRangeCell
              startDate={startDate || null}
              endDate={endDate || null}
              color={color}
              fontScale={1.1}
              onChange={(s, e) => {
                // Alleen een startdatum? Laat de einddatum meelopen, anders
                // maak je ongemerkt een meerdaagse klus van begin tot nu.
                const nieuwStart = s ?? ''
                const nieuwEind  = e ?? (s ?? '')
                setStartDate(nieuwStart)
                setEndDate(nieuwEind)
                const patch = autofillEstFromDates(nieuwStart, nieuwEind, estHours)
                commit({ startDate: nieuwStart || null, endDate: nieuwEind || null, ...patch })
                if (patch.estHours !== undefined) setEstHours(String(patch.estHours))
              }} />
          </div>
          {/* Tijd-of-dag inputs (HH:MM): nodig om 't event in 't uur-grid van
              Week-view te zien. Leeg laten = all-day. Werkt op manuele items;
              Google-events nemen hun tijden uit de sync zelf. */}
          {!isGoogle && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
              <input type="time" value={(rawItem?.startTime as string | undefined) ?? ''}
                onChange={e => commit({ startTime: e.target.value || null } as Partial<BoardItem>)}
                style={{ ...dateInput, width: 100 }} />
              <span style={{ color: 'var(--text-muted)', fontSize: 12, flexShrink: 0 }}>tot</span>
              <input type="time" value={(rawItem?.endTime as string | undefined) ?? ''}
                onChange={e => commit({ endTime: e.target.value || null } as Partial<BoardItem>)}
                style={{ ...dateInput, width: 100 }} />
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>laat leeg voor de hele dag</span>
            </div>
          )}
          {startDate && endDate && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{fmtIso(startDate)} → {fmtIso(endDate)}</div>}
        </Row>
        {deadlineKolom && !isGoogle ? (
          <Row label="Deadline">
            {/* Stond hier alleen als er al een deadline was, en dan nog
                alleen om naar te kijken. Op de agenda vul je 'm gewoon in. */}
            <DatumVeld deadlineOnly value={(rawItem?.deadline as string | undefined) ?? null}
              ariaLabel="Deadline"
              onChange={iso => commit({ deadline: iso })}
              style={{ ...dateInput, width: 150 }} />
          </Row>
        ) : rawItem?.deadline ? (
          <Row label="Deadline"><span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{fmtIso(rawItem.deadline as string)}</span></Row>
        ) : null}
        <Row label="Est Time">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {hasSubitems ? (
              <>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)', fontWeight: 600 }}>{effectiveDetailHours.total} uur</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {effectiveDetailHours.source === 'subitems' ? '(som van subitems)' : '(uren van hoofditem; subitems hebben nog 0u)'}
                </span>
              </>
            ) : (
              <>
                <input type="number" value={estHours} disabled={isGoogle}
                  aria-label="Geschatte uren"
                  onChange={e => setEstHours(e.target.value)}
                  onBlur={e => {
                    const v = parseFloat(e.target.value) || 0
                    if (v !== (project.estHours ?? 0)) commit({ estHours: v })
                  }}
                  style={{ ...dateInput, width: 64, opacity: isGoogle ? 0.6 : 1, cursor: isGoogle ? 'not-allowed' : undefined }} />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>uur</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 6 }}>· {Math.round(((parseFloat(estHours) || 0) / 8) * 10) / 10} d</span>
              </>
            )}
          </div>
        </Row>
        {!isGoogle && distributionOwners.length > 1 && (
          <Row label="Verdeling">
            <DistributionEditor
              owners={distributionOwners}
              total={effectiveDetailHours.total}
              values={distributionValues}
              readOnly={distributionFromSubs}
              onLive={next => setOwnerHours(next)}
              onChange={next => { setOwnerHours(next); commit({ ownerHours: next }) }}
              teamLookup={oid => team.find(t => t.id === oid) ?? null}
              completionTarget={personalCompletion ? {
                parentItemId: personalCompletion.parentItemId,
                ...(personalCompletion.subitemId ? { subitemId: personalCompletion.subitemId } : {}),
              } : null}
            />
          </Row>
        )}
        <Row label="Owner">
          <div ref={ownerPickerRef} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', position: 'relative' }}>
            {ownerIds.length > 0 && ownerIds.map(oid => {
              const m = team.find(t => t.id === oid)
              if (!m) return null
              return (
                <span key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-primary)', background: 'var(--bg-hover)', borderRadius: 20, padding: '3px 10px 3px 3px', border: '1px solid var(--border-light)', fontWeight: 500 }}>
                  <UserAvatar memberId={m.id} size={22} />
                  {m.name}
                  {!isGoogle && (
                    <button onClick={() => {
                        const next = ownerIds.filter(x => x !== m.id)
                        setOwnerIds(next)
                        commit({ ownerIds: next })
                      }}
                      title="Verwijder owner"
                      style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: '0 2px', marginLeft: 2 }}>×</button>
                  )}
                  {isGoogle && (
                    <button onClick={() => {
                        // Google-event attendees zijn read-only; we slaan
                        // de exclude lokaal op zodat 'ie uit /planning verdwijnt
                        // zonder Google Calendar aan te raken.
                        excludeOwner(project.id, m.id)
                        const next = ownerIds.filter(x => x !== m.id)
                        setOwnerIds(next)
                      }}
                      title="Verberg deze owner voor dit item (Google-event blijft ongewijzigd)"
                      style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: '0 2px', marginLeft: 2 }}>×</button>
                  )}
                </span>
              )
            })}
            {!isGoogle && (
              <button onClick={() => setOwnerPickerOpen(o => !o)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 20, border: '1px dashed var(--border)', background: 'transparent', color: 'var(--text-muted)', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>
                + Toewijzen
              </button>
            )}
            {ownerPickerOpen && (
              <div
                style={{ position: 'absolute', top: '100%', left: 0, marginTop: 6, zIndex: 306,
                  background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10,
                  padding: 6, minWidth: 220, maxHeight: 280, overflowY: 'auto',
                  boxShadow: '0 14px 40px rgba(0,0,0,0.25)' }}>
                {team.filter(m => m.id !== 'unassigned').map(m => {
                  const on = ownerIds.includes(m.id)
                  return (
                    <button key={m.id}
                      onClick={() => {
                        const next = on
                          ? ownerIds.filter(x => x !== m.id)
                          : [...ownerIds.filter(x => x !== 'unassigned'), m.id]
                        setOwnerIds(next)
                        commit({ ownerIds: next })
                      }}
                      style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6,
                        background: on ? m.color + '22' : 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left' }}>
                      <UserAvatar memberId={m.id} size={22} />
                      <span style={{ flex: 1, fontSize: 13, color: 'var(--text-primary)' }}>{m.name}</span>
                      {on && <span style={{ fontSize: 11, color: m.color, fontWeight: 700 }}>✓</span>}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </Row>
        <Row label="Status">
          <StatusPicker
            value={(rawItem?.status as string) ?? project.status ?? ''}
            onChange={v => commit({ status: v })}
          />
        </Row>
        <Row label="Kleur">
          <div aria-label="Itemkleur" style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            {ITEM_COLOR_PALETTE.map(itemColor => (
              <button key={itemColor} type="button" aria-label={`Kies itemkleur ${itemColor}`}
                title={`Gebruik ${itemColor}`}
                onClick={() => commit({ color: itemColor })}
                style={{ width: 20, height: 20, padding: 0, borderRadius: 5, cursor: 'pointer',
                  background: itemColor,
                  border: project.color === itemColor ? '3px solid var(--text-primary)' : '2px solid transparent',
                  boxShadow: '0 0 0 1px rgba(0,0,0,0.10)' }} />
            ))}
            <button type="button" onClick={() => commit({ color: undefined })}
              title="Gebruik de groepskleur" aria-label="Gebruik groepskleur"
              style={{ height: 20, padding: '0 7px', borderRadius: 5, cursor: 'pointer',
                border: project.color ? '1px solid var(--border)' : '2px solid var(--text-primary)',
                background: 'var(--bg-hover)', color: 'var(--text-muted)', fontSize: 10, fontWeight: 700 }}>
              Groep
            </button>
          </div>
        </Row>
        {personalCompletion && (
          <PersonalCompletionSection
            target={{
              parentItemId: personalCompletion.parentItemId,
              ...(personalCompletion.subitemId ? { subitemId: personalCompletion.subitemId } : {}),
            }}
            ownerIds={ownerIds}
            status={(rawItem?.status as string) ?? project.status ?? personalCompletion.status}
            layout="row"
            onAllDone={() => commit({ status: 'Done' })}
            renderStatus={(value, onChange, disabled) => (
              <StatusPicker
                value={value}
                onChange={onChange}
                disabled={disabled}
                ariaLabel="Status mijn taak"
              />
            )}
          />
        )}
        <Row label="Bord">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-primary)', background: 'var(--bg-hover)', borderRadius: 14, padding: '3px 10px', border: '1px solid var(--border-light)', fontWeight: 600 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: project.color ?? BOARD_COLORS[project.board] ?? '#888' }} />
              {getBoardConfig(project.board)?.name ?? project.board}
            </span>
            <select
              defaultValue=""
              onChange={async (e) => {
                const target = e.target.value
                if (!target || target === project.board) return
                const targetName = BOARD_CONFIGS[target]?.name ?? target
                // Subitem-projects (ID bevat __si) horen bij hun parent —
                // verplaats dan de PARENT inclusief alle subitems ipv te
                // proberen de niet-bestaande subitem-rij te verplaatsen.
                const rawItemId = project.id.includes('__si')
                  ? project.id.slice(project.board.length + 2).split('__si')[0]
                  : project.id.slice(project.board.length + 2)
                const moveLabel = project.id.includes('__si') ? `de hele meeting van '${project.name.split(' · ')[0]}'` : `'${project.name}'`
                if (!confirm(`Verplaats ${moveLabel} naar bord '${targetName}'?`)) {
                  e.target.value = ''
                  return
                }
                const res = await moveItemToBoard(rawItemId, project.board, target, allGroups)
                if (!res.ok) {
                  alert(res.message ?? 'Verplaatsen mislukt')
                  e.target.value = ''
                  return
                }
                onClose()
              }}
              style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <option value="">→ Verplaats naar…</option>
              {BOARD_NAMES.filter(b => b !== project.board).map(b => (
                <option key={b} value={b}>{BOARD_CONFIGS[b]?.name ?? b}</option>
              ))}
            </select>
          </div>
        </Row>
        {(() => {
          // Groep-picker: kies een andere groep binnen hetzelfde bord
          // (bv. naar Done-groep slepen zonder drag-and-drop).
          const boardGroups = allGroups[project.board] ?? []
          if (isGoogle || boardGroups.length === 0) return null
          const rawItemId = project.id.slice(project.board.length + 2)
          const currentGroup = boardGroups.find(g => g.items.some(i => i.id === rawItemId))
          if (!currentGroup) return null
          return (
            <Row label="Groep">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-primary)', background: 'var(--bg-hover)', borderRadius: 14, padding: '3px 10px', border: '1px solid var(--border-light)', fontWeight: 600 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: currentGroup.color ?? '#888' }} />
                  {currentGroup.name}
                </span>
                {boardGroups.length > 1 && (
                  <select
                    value=""
                    onChange={(e) => {
                      const targetGroupId = e.target.value
                      if (!targetGroupId || targetGroupId === currentGroup.id) return
                      // Verplaats in de actuele staat; het paneel toont een momentopname.
                      const latest = loadGroups(project.board, boardGroups)
                      const item = latest.flatMap(g => g.items).find(i => i.id === rawItemId)
                      if (!item || !latest.some(g => g.id === targetGroupId)) return
                      const nextGroups = latest.map(g => {
                        const without = g.items.filter(i => i.id !== rawItemId)
                        if (g.id === targetGroupId) return { ...g, items: [...without, item] }
                        return without.length === g.items.length ? g : { ...g, items: without }
                      })
                      saveGroups(project.board, nextGroups)
                    }}
                    style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <option value="">→ Andere groep…</option>
                    {boardGroups.filter(g => g.id !== currentGroup.id).map(g => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </select>
                )}
              </div>
            </Row>
          )
        })()}
        {/* De overige kolommen van dit bord, in dezelfde volgorde als op
            de agenda. Voeg je daar een kolom toe, dan kun je 'm hier
            meteen invullen. */}
        {extraColumns.map((col: ColumnDef) => {
          const current = (rawItem as Record<string, unknown> | undefined)?.[col.key]
          const asText = current === undefined || current === null ? '' : String(current)
          const isGetal = col.type === 'number' || col.type === 'currency'
          return (
            <Row key={col.key} label={col.label}>
              {col.type === 'date' ? (
                <DatumVeld value={asText || null} disabled={isGoogle}
                  ariaLabel={col.label}
                  onChange={iso => commit({ [col.key]: iso })}
                  style={{ ...dateInput, width: 150 }} />
              ) : (
                <input
                  type={isGetal ? 'number' : 'text'}
                  aria-label={col.label}
                  defaultValue={asText}
                  key={`${col.key}:${asText}`}
                  disabled={isGoogle}
                  placeholder={isGoogle ? '' : col.type === 'url' ? 'https://…' : ''}
                  onBlur={event => {
                    const raw = event.target.value
                    if (raw === asText) return
                    const value = isGetal
                      ? (raw === '' ? null : Number(raw.replace(',', '.')))
                      : (raw === '' ? null : raw)
                    commit({ [col.key]: value })
                  }}
                  style={{ width: '100%', background: 'var(--bg-hover)', border: '1px solid var(--border)', borderRadius: 6,
                    padding: '6px 8px', color: 'var(--text-primary)', fontSize: 13, outline: 'none', boxSizing: 'border-box',
                    opacity: isGoogle ? 0.7 : 1, cursor: isGoogle ? 'not-allowed' : undefined }} />
              )}
            </Row>
          )
        })}
        <Row label="Bestanden">
          <LinksRow links={links}
            onChange={next => { setLinks(next); commit({ links: next }) }}
            readonly={isGoogle} />
        </Row>
        <Row label="Notes">
          <textarea value={notes} disabled={isGoogle}
            onChange={e => setNotes(e.target.value)}
            onBlur={() => { if (notes !== ((rawItem?.notes as string) ?? '')) commit({ notes }) }}
            rows={3} placeholder={isGoogle ? '' : 'Notities…'}
            style={{ width: '100%', background: 'var(--bg-hover)', border: '1px solid var(--border)', borderRadius: 6, padding: '6px 8px', color: 'var(--text-primary)', fontSize: 13, outline: 'none', resize: 'vertical', boxSizing: 'border-box', opacity: isGoogle ? 0.7 : 1, cursor: isGoogle ? 'not-allowed' : undefined }} />
        </Row>
        {/* 'Activiteit' heet het ook op de agendapagina; twee namen voor
            dezelfde lijst was alleen maar verwarrend. */}
        <Row label="Activiteit">
          <ItemHistory itemId={project.id.slice(project.board.length + 2)} createdAt={project.createdAt} />
        </Row>
      </div>}
      <div style={{ padding: '10px 14px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8 }}>
        {!isGoogle && !isMerged && (
          <span title="Wijzigingen worden direct opgeslagen — ⌘Z voor ongedaan"
            style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            ⌘Z = ongedaan
          </span>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          {!isMerged && !isGoogle && onDelete && (
            <button onClick={() => {
                if (window.confirm(`'${project.name}' permanent verwijderen?`)) onDelete()
              }} title="Verwijder dit item van het bord"
              style={{ ...cancelBtn, color: 'var(--red, #C9483D)', border: '1px solid var(--border)' }}>
              🗑 Verwijder
            </button>
          )}
          {!isMerged && onDuplicate && (
            <button onClick={onDuplicate} title="Dupliceer dit item naar dezelfde groep"
              style={{ ...cancelBtn, color: 'var(--text-secondary)' }}>
              ⎘ Dupliceer
            </button>
          )}
          <button onClick={onClose} style={{ ...cancelBtn, background: color, color: '#000', border: 'none', fontWeight: 800 }}>Klaar</button>
        </div>
      </div>
    </div>
    </>
  )
}

// ─── New item popup (planner → agenda) ───────────────────────────────────────
function NewItemPopup({ onClose, onCreate, defaultMemberId, defaultStart, defaultEnd, defaultStartTime, defaultEndTime, allGroups }: {
  onClose: () => void
  onCreate: (boardName: string, item: BoardItem, groupId: string | null) => void
  defaultMemberId: string | null
  defaultStart?:     string
  defaultEnd?:       string
  defaultStartTime?: string
  defaultEndTime?:   string
  allGroups: Record<string, BoardGroup[]>
}) {
  // Merge seed + liveTeam zodat ook later-toegevoegde leden (Manuel)
  // in de owner-dropdown van het Nieuw-item-popup verschijnen.
  const { members: liveTeam } = useTeam()
  const team = useMemo(() => {
    const byId = new Map<string, TeamMember>(teamData.members.map(m => [m.id, m as TeamMember]))
    for (const lm of liveTeam) {
      if (lm.id === 'unassigned' || lm.hidden) continue
      const existing = byId.get(lm.id)
      byId.set(lm.id, existing
        ? { ...existing, name: lm.name || existing.name, color: lm.color || existing.color }
        : { id: lm.id, name: lm.name || lm.id, color: lm.color || '#9aa3ad', weeklyCapacity: lm.weeklyCapacity || 40 })
    }
    return Array.from(byId.values())
  }, [liveTeam])
  const today = new Date().toISOString().slice(0, 10)
  // Werkdagen × 8 uur — zelfde logica als in BoardTable / detail-popup.
  // Default voor 'n nieuw item zodat een 2-daags item meteen 16u toont,
  // een week 40u, etc. Zaterdag/zondag worden niet meegeteld.
  function workdaysHours(s: string, e: string): number {
    if (!s || !e) return 0
    const sd = new Date(s); const ed = new Date(e)
    if (isNaN(sd.getTime()) || isNaN(ed.getTime()) || ed < sd) return 0
    let n = 0
    for (const d = new Date(sd); d <= ed; d.setDate(d.getDate() + 1)) {
      const dow = d.getDay()
      if (dow !== 0 && dow !== 6) n++
    }
    return n * 8
  }
  const initialStart = defaultStart ?? today
  const initialEnd   = defaultEnd ?? defaultStart ?? today
  const initialHours = Math.max(1, workdaysHours(initialStart, initialEnd))
  const [name,      setName]      = useState('')
  const [board,     setBoard]     = useState<string>(BOARD_NAMES[0])
  const [groupId,   setGroupId]   = useState<string>('')
  const [owner,     setOwner]     = useState<string>(defaultMemberId ?? team[0]?.id ?? '')
  const [status,    setStatus]    = useState<string>('')
  const [start,     setStart]     = useState<string>(initialStart)
  const [end,       setEnd]       = useState<string>(initialEnd)
  const [hours,     setHours]     = useState<string>(String(initialHours))
  // Bij elke datum-wijziging schalen we de uren automatisch mee
  // (werkdagen × 8) zolang de gebruiker 't veld zelf nog niet manueel
  // heeft aangepast. Zodra ze typen in 't uren-veld, schakelt de
  // auto-fill uit zodat 'n bewuste waarde niet meer overschreven wordt.
  const [hoursUserEdited, setHoursUserEdited] = useState(false)
  const [startTime, setStartTime] = useState<string>(defaultStartTime ?? '')
  const [endTime,   setEndTime]   = useState<string>(defaultEndTime ?? '')
  const [deadline,  setDeadline]  = useState<string>('')
  const [notes,     setNotes]     = useState<string>('')
  const nameRef = useRef<HTMLInputElement>(null)

  // Beschikbare groepen voor de gekozen agenda — switcht mee zodra de
  // agenda verandert. Default = eerste groep (= huidige gedrag).
  const groupsForBoard = allGroups[board] ?? []
  useEffect(() => {
    setGroupId(groupsForBoard[0]?.id ?? '')
  }, [board, groupsForBoard])

  useEffect(() => { nameRef.current?.focus() }, [])
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  // Auto-fill uren = werkdagen × 8 bij elke datum-wijziging (zolang
  // de gebruiker zelf niets ingetikt heeft). Zo geeft een 2-daags
  // item meteen 16u, een week 40u, enz.
  useEffect(() => {
    if (hoursUserEdited) return
    const h = workdaysHours(start, end)
    if (h <= 0) return
    setHours(String(h))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, end])

  function save() {
    if (!name.trim()) return
    const item: BoardItem = {
      id:        `it_${Date.now().toString(36)}`,
      name:      name.trim(),
      ownerIds:  owner ? [owner] : [],
      status,
      startDate: start || null,
      endDate:   end   || null,
      deadline:  deadline || null,
      estHours:  parseFloat(hours) || 0,
      dagen:     0,
      ...(notes.trim()     ? { notes: notes.trim() }     : {}),
      ...(startTime        ? { startTime }               : {}),
      ...(endTime          ? { endTime }                 : {}),
    }
    onCreate(board, item, groupId || null)
    onClose()
  }

  return (
    <>
      <div onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 299, background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)' }} />
      <div style={{ position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', zIndex: 300,
        width: 'min(520px, 94vw)', maxHeight: '90vh', overflowY: 'auto',
        background: 'var(--bg-card)', border: '1px solid var(--border)',
        borderRadius: 14, padding: '20px 22px', boxShadow: '0 20px 60px rgba(0,0,0,0.4)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>Nieuw item</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 22, color: 'var(--text-muted)', lineHeight: 1, padding: '0 4px' }}>×</button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input ref={nameRef} type="text" placeholder="Naam"
            value={name} onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) save() }}
            style={popupInput} />

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={popupLabel}>Agenda
              <select value={board} onChange={e => setBoard(e.target.value)} style={popupSelect}>
                {BOARD_NAMES.map(b => <option key={b} value={b}>{BOARD_CONFIGS[b]?.name ?? b}</option>)}
              </select>
            </label>
            <label style={popupLabel}>Groep
              <select value={groupId} onChange={e => setGroupId(e.target.value)} style={popupSelect}
                disabled={groupsForBoard.length === 0}>
                {groupsForBoard.length === 0
                  ? <option value="">— nieuwe groep —</option>
                  : groupsForBoard.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={popupLabel}>Owner
              <select value={owner} onChange={e => setOwner(e.target.value)} style={popupSelect}>
                <option value="">— geen —</option>
                {team.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
            <label style={popupLabel}>Status
              <select value={status} onChange={e => setStatus(e.target.value)} style={popupSelect}>
                {STATUS_PICKER_OPTIONS.map(o => (
                  <option key={o.label || '_'} value={o.label}>{o.display}</option>
                ))}
              </select>
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 90px', gap: 8 }}>
            <label style={popupLabel}>Start
              <DatumVeld value={start} ariaLabel="Startdatum" onChange={v => setStart(v ?? '')} style={popupSelect} />
            </label>
            <label style={popupLabel}>Eind
              <DatumVeld value={end} ariaLabel="Einddatum" onChange={v => setEnd(v ?? '')} style={popupSelect} />
            </label>
            <label style={popupLabel}>Uren
              <input type="number" step="0.5" min="0" value={hours}
                onChange={e => { setHoursUserEdited(true); setHours(e.target.value) }}
                title="Wordt automatisch ingevuld als werkdagen × 8u — typ om handmatig over te schrijven"
                style={popupSelect} />
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
            <label style={popupLabel}>Start tijd
              <input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} style={popupSelect} />
            </label>
            <label style={popupLabel}>Eind tijd
              <input type="time" value={endTime} onChange={e => setEndTime(e.target.value)} style={popupSelect} />
            </label>
            <label style={popupLabel}>Deadline
              <DatumVeld deadlineOnly value={deadline} ariaLabel="Deadline" onChange={v => setDeadline(v ?? '')} style={popupSelect} />
            </label>
          </div>

          <label style={popupLabel}>Notities
            <textarea value={notes} onChange={e => setNotes(e.target.value)}
              rows={3} placeholder="Optioneel — wat moet je weten over dit item?"
              style={{ ...popupSelect, padding: '8px 10px', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.4, minHeight: 60 }} />
          </label>

          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button onClick={onClose} style={{ flex: 1, padding: '9px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
              Annuleer
            </button>
            <button onClick={save} disabled={!name.trim()}
              style={{ flex: 2, padding: '9px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: '#000', fontSize: 13, fontWeight: 700, cursor: name.trim() ? 'pointer' : 'not-allowed', opacity: name.trim() ? 1 : 0.6 }}>
              Toevoegen
            </button>
          </div>
        </div>
      </div>
    </>
  )
}

const popupInput: React.CSSProperties = {
  width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)',
  background: 'var(--bg-base)', color: 'var(--text-primary)', fontSize: 14, outline: 'none', boxSizing: 'border-box',
}
const popupLabel: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--text-muted)',
  textTransform: 'uppercase', letterSpacing: '0.05em',
}
const popupSelect: React.CSSProperties = {
  padding: '8px 10px', borderRadius: 7, border: '1px solid var(--border)',
  background: 'var(--bg-base)', color: 'var(--text-primary)', fontSize: 13, outline: 'none', boxSizing: 'border-box',
}

// Owner-cirkel — toont meerdere eigenaren als één segment-cirkel i.p.v.
// drie losse mini-avatars naast elkaar. Compacter en visueel ruster.
// Op groottes ≥ 24px tonen we mini-foto's in de segmenten; daaronder
// alleen kleur-segmenten zodat-ie leesbaar blijft.
function OwnerCircle({ owners, size = 22 }: { owners: TeamMember[]; size?: number }) {
  const { getPhoto } = useTeamPhotos()
  if (owners.length === 0) return null
  const segments = owners.map(m => ({
    id:        m.id,
    value:     1,
    color:     m.color ?? '#9aa3ad',
    label:     m.name,
    avatarUrl: getPhoto(m.id),
    initials:  m.name?.slice(0, 1).toUpperCase() ?? '?',
  }))
  return (
    <DistributionPie segments={segments} total={owners.length} size={size} showAvatars={size >= 24} />
  )
}

// Status-pill picker — klik opent een dropdown met de bekende statussen.
// Werkt voor zowel handmatige als Google-items (de sync respecteert
// Done/Stuck via resolveStatus, en laat 'Working on...' / leeg met rust).
const STATUS_PICKER_OPTIONS = [
  { label: '',              color: ''        , display: '—' },
  { label: 'Working on...', color: '#ff7b24' , display: 'Working on...' },
  { label: 'Done',          color: '#00c875' , display: 'Done' },
  { label: 'Stuck',         color: '#e2445c' , display: 'Stuck' },
  { label: 'Not started',   color: '#808080' , display: 'Not started' },
  { label: 'Doorlopend',    color: '#579bfc' , display: 'Doorlopend' },
]
function StatusPicker({ value, onChange, disabled = false, ariaLabel }: {
  value: string
  onChange: (v: string) => void
  disabled?: boolean
  ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    function onDoc(e: MouseEvent) { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])
  const cur = STATUS_PICKER_OPTIONS.find(o => o.label === value) ?? STATUS_PICKER_OPTIONS[0]
  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <button onClick={() => { if (!disabled) setOpen(o => !o) }} disabled={disabled} aria-label={ariaLabel}
        style={{
          padding: '6px 14px', borderRadius: 999, border: 'none',
          background: cur.color || 'var(--overlay-medium)',
          color: cur.color ? '#fff' : 'var(--text-muted)',
          fontSize: 12.5, fontWeight: cur.color ? 600 : 500, cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.65 : 1,
          minWidth: 110, textAlign: 'left',
        }}>
        {cur.display}
      </button>
      {open && (
        <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 10,
          background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8,
          padding: 4, boxShadow: '0 8px 24px rgba(0,0,0,0.18)', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {STATUS_PICKER_OPTIONS.map(o => (
            <button key={o.label || 'empty'} onClick={() => { onChange(o.label); setOpen(false) }}
              style={{
                padding: '5px 10px', borderRadius: 6, border: 'none',
                background: o.color || 'transparent',
                color: o.color ? '#fff' : 'var(--text-secondary)',
                fontSize: 12.5, fontWeight: o.color ? 600 : 500, textAlign: 'left', cursor: 'pointer',
                minWidth: 120,
              }}>
              {o.display}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// Verdeling-editor — bewerk uren/% per persoon en houd het totaal op `total`.
// Wijzig je één persoon, dan herverdelen de overigen proportioneel zodat de
// som klopt. Door uren én % zij-aan-zij te tonen kun je sneller schakelen
// tussen "Vincent doet 60% hiervan" en absolute uren.
function DistributionEditor({ owners, total, values, onChange, onLive, teamLookup, completionTarget, readOnly = false }: {
  readOnly?: boolean
  owners:     string[]
  total:      number
  values:     Record<string, number>
  // onChange = live state + DB-commit. Wordt gebruikt bij inputs en bij het
  // einde van een pie-drag.
  onChange:   (next: Record<string, number>) => void
  // onLive = alleen lokale state-update voor smooth visuele feedback tijdens
  // pie-drag. Geen DB-write. Optioneel; valt terug op onChange.
  onLive?:    (next: Record<string, number>) => void
  teamLookup: (id: string) => TeamMember | null
  completionTarget: CompletionTarget | null
}) {
  const { getPhoto } = useTeamPhotos()
  const completedOwners = useCompletedOwners(completionTarget, owners)
  const current = readOnly ? values : normalizeOwnerHours(owners, total, values)
  function round1(n: number): number { return Math.round(n * 10) / 10 }
  function rebalance(changedId: string, newVal: number): Record<string, number> {
    return rebalanceOwnerHours(owners, current, total, changedId, newVal)
  }

  // Bouw segmenten voor de DistributionPie. Twee leden met dezelfde
  // member-kleur zijn in de pie onmogelijk te onderscheiden — daarom
  // genereren we een variant-kleur (hue-shift) voor duplicates op
  // basis van hun id, zodat elk segment uniek is.
  const PALETTE = ['#579bfc', '#a36efc', '#5fa06e', '#ff7b24', '#e2445c', '#d8b62e', '#3db883', '#9a4ce0', '#0096c7', '#f57c00']
  function fallbackColorFor(id: string): string {
    let hash = 0
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) & 0xffffffff
    return PALETTE[Math.abs(hash) % PALETTE.length]
  }
  const seenColors = new Map<string, string[]>()
  const segments = owners.map(oid => {
    const m = teamLookup(oid)
    let color = m?.color ?? fallbackColorFor(oid)
    const existing = seenColors.get(color)
    if (existing && existing.length > 0) {
      // Dubbele kleur — kies een unieke uit het palet (op id) die nog
      // niet aan een andere owner is toegekend.
      const taken = new Set([...seenColors.keys()])
      const start = Math.abs([...oid].reduce((h, c) => (h * 31 + c.charCodeAt(0)) & 0xffffffff, 0)) % PALETTE.length
      for (let i = 0; i < PALETTE.length; i++) {
        const cand = PALETTE[(start + i) % PALETTE.length]
        if (!taken.has(cand)) { color = cand; break }
      }
    }
    const arr = seenColors.get(color) ?? []
    arr.push(oid); seenColors.set(color, arr)
    return {
      id:        oid,
      value:     current[oid] ?? 0,
      color,
      label:     m?.name ?? oid,
      avatarUrl: m ? getPhoto(m.id) : undefined,
      initials:  m?.name?.slice(0, 1).toUpperCase() ?? '?',
    }
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        {readOnly ? 'Opgeteld uit subitems. Pas de verdeling aan bij de subitems.'
          : 'Sleep de witte bolletjes op de taart om uren tussen mensen te verschuiven — of bewerk de cijfers per rij.'}
      </div>
      {readOnly && total - Object.values(current).reduce((sum, hours) => sum + hours, 0) > 0.05 && (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {round1(total - Object.values(current).reduce((sum, hours) => sum + hours, 0))}u nog niet toegewezen
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <DistributionPie
          segments={segments}
          total={total}
          size={130}
          interactive={!readOnly}
          showAvatars
          innerLabel={`${round1(total)}u`}
          onChange={onLive ?? onChange}
          onCommit={onChange}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
          {owners.map(oid => {
            const m = teamLookup(oid)
            if (!m) return null
            const val = current[oid] ?? 0
            const pct = total > 0 ? Math.round((val / total) * 100) : 0
            const setHours = (h: number) => onChange(rebalance(oid, h))
            const setPct   = (p: number) => onChange(rebalance(oid, (Math.max(0, Math.min(100, p)) / 100) * total))
            // Legenda-kleur synchroon met de pie: pak de unieke kleur
            // die we voor deze owner berekenden in `segments`.
            const segColor = segments.find(s => s.id === oid)?.color ?? '#9aa3ad'
            return (
              <div key={oid} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: segColor, flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-primary)' }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.name}</span>
                  {completedOwners.has(oid) && (
                    <span aria-label={`${m.name} is klaar`} title={`${m.name} heeft de eigen taak afgerond`}
                      style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px', borderRadius: 10,
                        background: 'rgba(0, 200, 117, 0.14)', color: 'var(--green, #00c875)', fontSize: 10, fontWeight: 700 }}>
                      ✓ Klaar
                    </span>
                  )}
                </span>
                <input disabled={readOnly} aria-label={`Uren ${m.name}`} type="number" step="0.5" min="0" max={total}
                  value={val}
                  onChange={e => setHours(parseFloat(e.target.value) || 0)}
                  style={{ ...dateInput, width: 56 }} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>u</span>
                <input disabled={readOnly} aria-label={`Percentage ${m.name}`} type="number" step="5" min="0" max={100}
                  value={pct}
                  onChange={e => setPct(parseFloat(e.target.value) || 0)}
                  style={{ ...dateInput, width: 44 }} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>%</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  const isMobile = useIsMobile()
  // Op een telefoon hield de 90px-labelkolom nog geen 200px over voor de
  // inhoud: datums, knoppen en selects stonden daar op elkaar geperst.
  // Label boven de waarde geeft de volle breedte terug.
  return (
    <div style={isMobile
      ? { display: 'block', marginBottom: 16 }
      : { display: 'grid', gridTemplateColumns: '90px 1fr', gap: 8, alignItems: 'start', marginBottom: 14 }}>
      <span style={{ display: 'block', fontSize: isMobile ? 11 : 12, color: 'var(--text-muted)', fontWeight: 600,
        paddingTop: isMobile ? 0 : 3, marginBottom: isMobile ? 5 : 0,
        textTransform: isMobile ? 'uppercase' : 'none', letterSpacing: isMobile ? '0.05em' : 0 }}>{label}</span>
      <div>{children}</div>
    </div>
  )
}

// ─── Generic centered popup ───────────────────────────────────────────────────
function Popup({ title, onClose, children, width = 360 }: {
  title: string; onClose: () => void; children: React.ReactNode; width?: number
}) {
  return (
    <>
      <div onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 250, background: 'rgba(0,0,0,0.35)' }} />
      <div style={{
        position: 'fixed', top: '50%', left: '50%',
        transform: 'translate(-50%, -50%)',
        zIndex: 251, background: 'var(--bg-card)',
        border: '1px solid var(--border)', borderRadius: 12,
        padding: '14px 18px', minWidth: 280, maxWidth: 'calc(100vw - 32px)', width,
        maxHeight: '80vh', overflowY: 'auto',
        boxShadow: '0 14px 40px rgba(0,0,0,0.35)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{title}</h3>
          <button onClick={onClose}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 22, lineHeight: 1, color: 'var(--text-muted)', padding: '0 4px' }}>×</button>
        </div>
        {children}
      </div>
    </>
  )
}

// ─── Zoom-level dropdown ──────────────────────────────────────────────────────
// Eigen popover ipv native <select> omdat de native dropdown niet
// betrouwbaar opent in alle browsers binnen sticky-cells. Knop opent
// een portal-menu rechts/onder de knop.
function ScalePicker({ label, symbol, value, display, min, max, onChange }: {
  label: string; symbol: string; value: number; display: number; min: number; max: number; onChange: (value: number) => void
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const buttonStyle: CSSProperties = { background: 'var(--bg-card)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)', borderRadius: 7, cursor: 'pointer', fontWeight: 700 }
  return <>
    <button type="button" aria-label={label + ' aanpassen'} title={label + ' aanpassen'} popoverTarget={id}
      style={{ ...buttonStyle, flex: 1, minWidth: 0, height: 34, padding: '0 4px', fontSize: 12, whiteSpace: 'nowrap' }}
      onClick={e => {
        const r = e.currentTarget.getBoundingClientRect()
        if (panel.current) {
          panel.current.style.left = Math.max(6, Math.min(r.left, window.innerWidth - 250)) + 'px'
          panel.current.style.top = (r.bottom + 5) + 'px'
        }
      }}><span aria-hidden>{symbol}</span> {display}%</button>
    <div id={id} ref={panel} popover="auto" aria-label={label}
      style={{ position: 'fixed', inset: 'auto', margin: 0, padding: 12, width: 240, maxWidth: 'calc(100vw - 12px)', borderRadius: 10, border: '1px solid var(--border-strong)', background: 'var(--bg-card)', color: 'var(--text-primary)', boxShadow: '0 6px 20px #0003' }}>
      <strong style={{ display: 'block', fontSize: 13, marginBottom: 8 }}>{label} · {display}%</strong>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button type="button" aria-label={label + ' verlagen'} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 10))} style={{ ...buttonStyle, width: 36, height: 36 }}>−</button>
        <input type="range" aria-label={label} min={min} max={max} step={5} value={value}
          onChange={e => onChange(Number(e.target.value))} style={{ minWidth: 0, flex: 1, height: 32, accentColor: 'var(--accent)' }} />
        <button type="button" aria-label={label + ' verhogen'} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 10))} style={{ ...buttonStyle, width: 36, height: 36 }}>+</button>
      </div>
    </div>
  </>
}

function ZoomDropdown({ zoom, colWZoom, setZoomLevel }: {
  zoom: ZoomLevel
  colWZoom: number
  setZoomLevel: (level: ZoomLevel, colW?: number) => void
}) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const currentValue: 'dag' | 'week' | 'maand' | 'kwartaal' =
    zoom === 'maand' ? (colWZoom >= 200 ? 'kwartaal' : 'maand') : zoom
  const labels = { dag: 'Dag', week: 'Week', maand: 'Maand', kwartaal: 'Kwartaal' } as const

  function toggle() {
    if (!open) {
      const r = btnRef.current?.getBoundingClientRect()
      if (r) setPos({ top: r.bottom + 4, left: r.left })
    }
    setOpen(o => !o)
  }

  function pick(v: 'dag' | 'week' | 'maand' | 'kwartaal') {
    if (v === 'dag') setZoomLevel('dag', 100)
    else if (v === 'week') setZoomLevel('week', 100)
    else if (v === 'maand') setZoomLevel('maand', 100)
    else if (v === 'kwartaal') setZoomLevel('maand', 220)
    setOpen(false)
  }

  return (
    <>
      <button ref={btnRef} onClick={toggle}
        title="Zoom-niveau wisselen"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 4,
          padding: '4px 10px', borderRadius: 6, marginLeft: 4, marginRight: 6,
          background: 'var(--bg-card)', border: '1px solid var(--border-light)',
          color: 'var(--text-primary)', fontSize: 11.5, fontWeight: 700,
          cursor: 'pointer', flexShrink: 0,
        }}>
        {labels[currentValue]}
        <span style={{ fontSize: 9, opacity: 0.6, marginLeft: 2 }}>▾</span>
      </button>
      {open && typeof document !== 'undefined' && pos && createPortal(
        <>
          <div onClick={() => setOpen(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 9000 }} />
          <div style={{
            position: 'fixed', top: pos.top, left: pos.left, zIndex: 9001,
            background: 'var(--bg-card)', border: '1px solid var(--border)',
            borderRadius: 8, padding: 4, minWidth: 120,
            boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
          }}>
            {(['dag', 'week', 'maand', 'kwartaal'] as const).map(opt => (
              <button key={opt} onClick={() => pick(opt)}
                style={{
                  display: 'block', width: '100%', textAlign: 'left',
                  padding: '6px 10px', borderRadius: 4, border: 'none',
                  background: opt === currentValue ? 'var(--accent-mid)' : 'transparent',
                  color: opt === currentValue ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontSize: 12, fontWeight: opt === currentValue ? 700 : 500,
                  cursor: 'pointer',
                }}
                onMouseEnter={e => { if (opt !== currentValue) e.currentTarget.style.background = 'var(--bg-hover)' }}
                onMouseLeave={e => { if (opt !== currentValue) e.currentTarget.style.background = 'transparent' }}>
                {labels[opt]}
              </button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function PlanningPage() {
  const { pushUndo, showToast } = useUndo()
  const { profile }    = useProfile()
  const { members: liveTeam, refresh: refreshTeam } = useTeam()
  const { groups: teamGroups, sections: teamSections, createGroup: createTeamGroup, assignMember: assignMemberToTeamGroup, moveGroup: moveTeamGroup, canMoveGroup: canMoveTeamGroup } = useTeamGroups()
  // Helper: classificeer een memberId als 'yoko' op basis van de live
  // team_members tabel; valt terug op de hardcoded YOKO_IDS voor leden
  // die nog niet in de DB staan (bv. extras of voor migratie 0018 is
  // gedraaid). Gebruik dit i.p.v. de hardcoded YOKO_IDS-set zodat
  // verschuivingen via /team-admin meteen in Planning doorkomen.
  const HARDCODED_YOKO = new Set(['menno','vincent','odette','anne-fleur','kars'])
  function isYokoCrew(id: string): boolean {
    const fromDb = liveTeam.find(m => m.id === id)?.kind
    if (fromDb) return fromDb === 'yoko'
    return HARDCODED_YOKO.has(id)
  }
  // Gestopt (bv. stage afgerond) — zelfde live-lookup-patroon als
  // isYokoCrew: 'team' bevat alleen de smalle workload.TeamMember-vorm
  // (id/name/color/weeklyCapacity), dus de vlag komt uit liveTeam.
  // Eigen team: het handmatige vinkje beslist — iemand die weggaat is weg,
  // ook in een week zonder geplande uren.
  //
  // Freelancers: het werk beslist. Heeft iemand in de afgelopen of komende
  // drie weken werk bij ons staan, dan staat die in Freelancers; zo niet,
  // dan in Inactief team. Dat vinkje liep altijd achter — een freelancer
  // die een half jaar niets deed stond nog gewoon in de actieve lijst.
  function isMemberInactive(id: string): boolean {
    if (id === 'unassigned') return false
    if (!isYokoCrew(id)) return !activeFreelancerIds.has(id)
    return !!liveTeam.find(m => m.id === id)?.inactive
  }
  const [allGroups,    setAllGroups]    = useState<Record<string, BoardGroup[]>>({})
  const [initialBoardSyncDone, setInitialBoardSyncDone] = useState(false)
  const [unconfirmedPlanning, setUnconfirmedPlanning] = useState(false)
  const retryPlanningSync = useRef<() => void>(() => {})
  const [team,         setTeam]         = useState<TeamMember[]>(teamData.members)
  const [vacations,    setVacations]    = useState<Record<string, { from: string | null; until: string | null }>>({})
  // Persisted in localStorage zodat een refresh op dezelfde positie in
  // de tijdlijn blijft staan — de balk springt niet meer terug naar
  // 'vandaag' wanneer je de pagina herlaadt.
  const [colOffset, setColOffset] = useState<number>(() => {
    if (typeof window === 'undefined') return 0
    const v = parseInt(window.localStorage.getItem('planning-col-offset') ?? '', 10)
    return Number.isFinite(v) ? v : 0
  })
  useEffect(() => {
    if (typeof window === 'undefined') return
    try { window.localStorage.setItem('planning-col-offset', String(colOffset)) } catch {}
  }, [colOffset])
  // Persoonsrijen zijn bij een nieuwe browser-/app-sessie allemaal dicht.
  // Binnen dezelfde tab-sessie bewaren we de handmatige keuze wel, zodat
  // heen-en-weer navigeren tussen pagina's niet telkens de context verliest.
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set()
    try {
      const saved: unknown = JSON.parse(window.sessionStorage.getItem('planning-expanded-members') ?? '[]')
      return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [])
    } catch { return new Set() }
  })
  useEffect(() => {
    try { window.sessionStorage.setItem('planning-expanded-members', JSON.stringify([...expanded])) } catch {}
  }, [expanded])
  /**
   * Staat er een persoon open waar het beeld op mag scherpstellen?
   *
   * Unassigned telt niet mee. Dat is geen persoon maar een bak met werk
   * dat nog verdeeld moet worden: klap je 'm open, dan wil je de rest
   * juist goed kunnen lezen om er iets heen te slepen. Alles grijs
   * maken is dan precies verkeerd om.
   */
  const heeftFocusPersoon = useMemo(
    () => [...expanded].some(id => id !== 'unassigned'),
    [expanded],
  )
  const [detailProject, setDetailProject] = useState<Project | null>(null)
  const [hoursSelection, setHoursSelection] = useState<{ member: TeamMember; col: Col; anchor: HTMLButtonElement } | null>(null)
  // Sync detail-open flag naar window zodat de poll-loop pulls kan
  // skippen tijdens een actieve detail-edit (anders zou een refetch
  // de input-velden mid-typing resetten).
  useEffect(() => {
    if (typeof window === 'undefined') return
    (window as unknown as { __yokoDetailOpen?: boolean }).__yokoDetailOpen = detailProject !== null
    if (detailProject === null) resumeBoardRefresh()
    return () => { (window as unknown as { __yokoDetailOpen?: boolean }).__yokoDetailOpen = false }
  }, [detailProject])
  // Klik-positie van de laatste bar-klik. Detail-popup positioneert zich
  // hierop zodat-ie naast het aangeklikte bolletje verschijnt i.p.v.
  // gecentreerd over de hele tijdlijn — zo zie je live wat een wijziging
  // met de workload-overzicht doet.
  const lastClickRef = useRef<{ x: number; y: number } | null>(null)
  const [detailAnchor, setDetailAnchor] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    function onWinClick(e: MouseEvent) {
      lastClickRef.current = { x: e.clientX, y: e.clientY }
    }
    window.addEventListener('click', onWinClick, true)
    return () => window.removeEventListener('click', onWinClick, true)
  }, [])
  const openDetail = useCallback((p: Project) => {
    setDetailAnchor(lastClickRef.current ? { ...lastClickRef.current } : null)
    setDetailProject(p)
  }, [])
  const [agendasOpen,  setAgendasOpen]  = useState(false)
  const [hiddenAgendas, setHiddenAgendas] = useState<string[]>([])
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('planning-hidden-agendas') ?? '[]')
      if (Array.isArray(saved)) setHiddenAgendas(saved.filter((id): id is string => typeof id === 'string'))
    } catch { /* Invalid preferences must not prevent planning from loading. */ }
  }, [])
  function toggleAgenda(board: string) {
    const next = hiddenAgendas.includes(board)
      ? hiddenAgendas.filter(id => id !== board)
      : [...hiddenAgendas, board]
    setHiddenAgendas(next)
    try { localStorage.setItem('planning-hidden-agendas', JSON.stringify(next)) } catch { /* Storage may be unavailable. */ }
  }
  const [peopleOpen,   setPeopleOpen]   = useState(false)
  const [capacityEditor, setCapacityEditor] = useState<{ memberId: string; value: string } | null>(null)
  const [newTeamGroupName, setNewTeamGroupName] = useState('')
  const [shiftOpen,    setShiftOpen]    = useState(false)
  const [shiftPicked,  setShiftPicked]  = useState<Set<string>>(new Set())
  const [shiftDays,    setShiftDays]    = useState(7)
  const [shiftFilter,  setShiftFilter]  = useState('')
  const [shareOpen,    setShareOpen]    = useState(false)
  const [copiedBoard,  setCopiedBoard]  = useState<string | null>(null)
  const [shareGroupSelection, setShareGroupSelection] = useState<Record<string, string[]>>({})
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [editOrder,    setEditOrder]    = useState(false)
  const [filterMembers, setFilterMembers] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set()
    try {
      const stored: unknown = JSON.parse(localStorage.getItem('planning-filter-members') ?? '[]')
      return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [])
    } catch { return new Set() }
  })
  useEffect(() => {
    try { localStorage.setItem('planning-filter-members', JSON.stringify([...filterMembers])) } catch {}
  }, [filterMembers])
  // Team Yoko/Freelancers/Inactief-pijltje: 4-staps cyclus i.p.v. een platte
  // open/dicht-toggle. Vervangt ook de losse 'Alles uitklappen'-knop uit de
  // zoom-toolbar (die gold voorheen voor ALLE leden ongeacht sectie) — die
  // functie zit nu per-sectie in dit ene pijltje:
  //   pos 0: dicht
  //   pos 1: open, leden individueel ingeklapt (net geopend, of terug van pos 2)
  //   pos 2: open, alle leden in déze sectie individueel uitgeklapt
  //   pos 3: functioneel gelijk aan pos 1 (open, ingeklapt) — apart gehouden
  //          zodat de VOLGENDE klik weer sluit i.p.v. opnieuw alles uitklapt.
  // Alleen open/dicht (pos !== 0) wordt onthouden; de uitgeklapt-substap
  // reset bij een herlaad naar 'idle'.
  function initCyclePos(key: string, defaultOpen: boolean): number {
    if (typeof window === 'undefined') return defaultOpen ? 1 : 0
    const v = localStorage.getItem(key)
    const open = v === null ? defaultOpen : v === '1'
    return open ? 1 : 0
  }
  const [freelancersPos, setFreelancersPos] = useState<number>(() => initCyclePos('planning-freelancers-open', false))
  useEffect(() => { localStorage.setItem('planning-freelancers-open', freelancersPos !== 0 ? '1' : '0') }, [freelancersPos])
  const [yokoTeamPos, setYokoTeamPos] = useState<number>(() => initCyclePos('planning-yokoteam-open', true))
  useEffect(() => { localStorage.setItem('planning-yokoteam-open', yokoTeamPos !== 0 ? '1' : '0') }, [yokoTeamPos])
  // Zelfgemaakte teams (bv. Producers / Editors) kunnen onafhankelijk
  // ingeklapt worden. Dit is een persoonlijke weergavevoorkeur en hoort
  // daarom in localStorage: de teams en hun leden blijven zelf gedeeld,
  // alleen de open/dicht-stand verschilt per browser.
  const [collapsedTeamGroups, setCollapsedTeamGroups] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set()
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('planning-collapsed-team-groups') ?? '[]')
      return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [])
    } catch { return new Set() }
  })
  useEffect(() => {
    try { localStorage.setItem('planning-collapsed-team-groups', JSON.stringify([...collapsedTeamGroups])) } catch {}
  }, [collapsedTeamGroups])
  function toggleTeamGroup(groupId: string) {
    setCollapsedTeamGroups(previous => {
      const next = new Set(previous)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }
  type PlanningTeamDropTarget = {
    key: string
    groupId: string | null
    label: string
    baseKind?: 'yoko' | 'freelancer'
    inactive?: boolean
  }
  const [draggingTeamMemberId, setDraggingTeamMemberId] = useState<string | null>(null)
  // React-state kan tijdens de eerste dragover nog één render achterlopen.
  // Bewaar het id daarom ook synchroon; anders lijkt de greep te werken,
  // maar weigert de eerste (en vaak enige) dropzone de drop.
  const draggingTeamMemberIdRef = useRef<string | null>(null)
  const [teamDropTargetKey, setTeamDropTargetKey] = useState<string | null>(null)
  function isValidPlanningTeamDrop(_target: PlanningTeamDropTarget, memberId = draggingTeamMemberIdRef.current): boolean {
    return !!memberId && memberId !== 'unassigned'
  }
  function startPlanningTeamDrag(event: React.DragEvent, member: TeamMember) {
    event.stopPropagation()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-yoko-team-member', member.id)
    event.dataTransfer.setData('text/plain', member.id)
    draggingTeamMemberIdRef.current = member.id
    setDraggingTeamMemberId(member.id)
  }
  function finishPlanningTeamDrag() {
    draggingTeamMemberIdRef.current = null
    setDraggingTeamMemberId(null)
    setTeamDropTargetKey(null)
  }
  function planningTeamDragHandle(member: TeamMember) {
    if (member.id === 'unassigned') return null
    return (
      <span
        draggable
        aria-label={`Sleep ${member.name} naar een ander team`}
        title="Sleep naar een ander team"
        onMouseDown={event => event.stopPropagation()}
        onClick={event => event.stopPropagation()}
        onDragStart={event => startPlanningTeamDrag(event, member)}
        onDragEnd={finishPlanningTeamDrag}
        style={{
          width: 22, height: 30, flexShrink: 0, cursor: 'grab', color: 'var(--text-muted)',
          fontSize: 16, lineHeight: '30px', textAlign: 'center', userSelect: 'none', touchAction: 'none',
        }}>
        ⠿
      </span>
    )
  }
  function planningTeamDropProps(target?: PlanningTeamDropTarget) {
    if (!target) return {}
    return {
      onDragEnter: (event: React.DragEvent<HTMLDivElement>) => {
        if (!isValidPlanningTeamDrop(target)) return
        event.preventDefault()
        setTeamDropTargetKey(target.key)
      },
      onDragOver: (event: React.DragEvent<HTMLDivElement>) => {
        if (!isValidPlanningTeamDrop(target)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      },
      onDragLeave: (event: React.DragEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setTeamDropTargetKey(current => current === target.key ? null : current)
      },
      onDrop: (event: React.DragEvent<HTMLDivElement>) => {
        event.preventDefault()
        event.stopPropagation()
        const memberId = event.dataTransfer.getData('application/x-yoko-team-member') || event.dataTransfer.getData('text/plain')
        if (!isValidPlanningTeamDrop(target, memberId)) {
          finishPlanningTeamDrag()
          return
        }
        finishPlanningTeamDrag()
        void movePlanningTeamMember(memberId, target)
      },
    }
  }
  async function movePlanningTeamMember(memberId: string, target: PlanningTeamDropTarget) {
    const liveMember = liveTeam.find(candidate => candidate.id === memberId)
    const displayMember = team.find(candidate => candidate.id === memberId)
    if (!displayMember) {
      showToast('Verplaatsen is niet gelukt: teamlid niet gevonden.')
      return
    }
    try {
      // Een vaste sectie is meer dan alleen een visuele groep: kind en
      // actief-status bepalen waar het lid na een refresh thuishoort.
      const nextMember = liveMember ? {
        ...liveMember,
        kind: target.baseKind === 'freelancer' ? 'freelance' as const
          : target.baseKind === 'yoko' ? 'yoko' as const
          : liveMember.kind,
        inactive: target.inactive === true,
      } : null
      const changesMemberRecord = !!target.baseKind || target.inactive === true
      if (changesMemberRecord && !nextMember) {
        throw new Error('team_member_record_missing')
      }
      if (nextMember && (nextMember.kind !== liveMember?.kind || nextMember.inactive !== liveMember?.inactive)) {
        const result = await upsertTeamMember(nextMember)
        if (!result.ok) throw new Error(result.error ?? 'team_member_update_failed')
      }
      // Vaste secties en Inactief staan buiten zelfgemaakte groepen.
      // Een custom groep behoudt iemands Yoko/freelance-type, maar activeert
      // een eerder inactief lid wel opnieuw.
      await assignMemberToTeamGroup(memberId, target.groupId)
      await refreshTeam()
      showToast(`${displayMember.name} verplaatst naar ${target.label}.`)
    } catch {
      showToast('Verplaatsen is niet gelukt. Probeer het opnieuw.')
    }
  }
  // Bij een nieuw bezoek altijd ingeklapt, ook wanneer een eerdere sessie
  // deze historische groep ooit open had gezet.
  const [inactiveTeamPos, setInactiveTeamPos] = useState<number>(0)
  // Doorloopt de 4 stappen voor één sectie en past `expanded` toe (alle
  // leden van déze sectie individueel open/dicht) waar dat bij de stap hoort.
  function cycleSectionArrow(pos: number, setPos: (p: number) => void, members: TeamMember[]) {
    const next = (pos + 1) % 4
    setPos(next)
    if (next === 2) {
      setExpanded(prev => {
        const n = new Set(prev)
        members.forEach(m => n.add(m.id))
        return n
      })
    } else if (next === 1 || next === 3) {
      setExpanded(prev => {
        let changed = false
        const n = new Set(prev)
        for (const m of members) { if (n.delete(m.id)) changed = true }
        return changed ? n : prev
      })
    }
  }
  const isMobile = useIsMobile()
  const [viewSize, setViewSize] = useState<ViewSize>(() => {
    if (typeof window === 'undefined') return 'compact'
    const v = localStorage.getItem('planning-viewSize') as ViewSize
    return (v === 'compact' || v === 'large') ? v : 'compact'
  })
  const [nameColW, setNameColW] = useState<number>(() => {
    if (typeof window === 'undefined') return NAME_W
    const stored = parseFloat(localStorage.getItem('planning-name-w') ?? '')
    return Number.isFinite(stored) ? Math.max(140, Math.min(460, stored)) : NAME_W
  })
  useEffect(() => { localStorage.setItem('planning-name-w', String(nameColW)) }, [nameColW])
  function startNameColResize(event: React.MouseEvent) {
    event.preventDefault(); event.stopPropagation()
    const startX = event.clientX
    const startWidth = nameColW
    const onMove = (move: MouseEvent) => {
      setNameColW(Math.max(140, Math.min(460, Math.round(startWidth + (move.clientX - startX)))))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
    }
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const [colWZoom, setColWZoom] = useState<number>(() => {
    if (typeof window === 'undefined') return 100
    const v = parseFloat(localStorage.getItem('planning-colW-zoom') ?? '100')
    return Number.isFinite(v) ? Math.max(50, Math.min(300, v)) : 100
  })
  useEffect(() => { localStorage.setItem('planning-colW-zoom', String(colWZoom)) }, [colWZoom])
  // Verticale zoom: schaalt bar-hoogte (BAR_H), bar-gap en HOUR_H zodat de
  // gebruiker langere events makkelijker leesbaar krijgt. 70 = compact,
  // 100 = standaard, 180 = ruim. Wordt als prop doorgegeven aan
  // TimelineBars/WeekTimeGrid/DraggableBar.
  const [rowZoomPct, setRowZoomPct] = useState<number>(() => {
    if (typeof window === 'undefined') return 70
    // Eenmalige nieuwe compacte standaard. Daarna onthouden we weer gewoon
    // iedere persoonlijke aanpassing.
    if (localStorage.getItem('planning-row-zoom-default-v2') !== '1') return 70
    const v = parseFloat(localStorage.getItem('planning-row-zoom') ?? '70')
    return Number.isFinite(v) ? Math.max(70, Math.min(180, v)) : 70
  })
  useEffect(() => {
    localStorage.setItem('planning-row-zoom', String(rowZoomPct))
    localStorage.setItem('planning-row-zoom-default-v2', '1')
  }, [rowZoomPct])
  const rowScale = rowZoomPct / 100
  const [hideMeetings, setHideMeetings] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    return localStorage.getItem('planning-hide-meetings') === '1'
  })
  useEffect(() => { localStorage.setItem('planning-hide-meetings', hideMeetings ? '1' : '0') }, [hideMeetings])
  // Verberg-Google toggle is verwijderd: Google-meetings horen altijd zichtbaar
  // te zijn in de planning. Eventuele oude localStorage-vlag wordt opgeruimd.
  useEffect(() => {
    if (typeof window === 'undefined') return
    try { localStorage.removeItem('planning-hide-google') } catch {}
  }, [])

  const [newItemOpen, setNewItemOpen] = useState(false)
  // Welke dichtgeklapte secties in 'Mensen & capaciteit' openstaan.
  const [openPeopleSections, setOpenPeopleSections] = useState<Set<string>>(new Set())
  // Pre-fill voor click-to-create vanuit het tijdlijn-grid. Wanneer
  // de user op een lege cel klikt vullen we datum/tijd/owner in zodat
  // 't NewItemPopup direct op die positie staat (Google-Calendar-stijl).
  const [newItemDefaults, setNewItemDefaults] = useState<null | {
    memberId?: string
    startDate?: string
    endDate?:   string
    startTime?: string
    endTime?:   string
  }>(null)
  // Open-helper: zet defaults + open popup in één call.
  function openNewItemAt(defaults: NonNullable<typeof newItemDefaults>) {
    setNewItemDefaults(defaults)
    setNewItemOpen(true)
  }
  const [zoom, setZoom] = useState<ZoomLevel>(() => {
    if (typeof window === 'undefined') return 'week'
    const v = localStorage.getItem('planning-zoom') as ZoomLevel
    // 'maand' is uit het UI maar oude opgeslagen waardes vallen terug op week.
    if (v === 'maand') return 'week'
    return (v === 'dag' || v === 'week') ? v : 'week'
  })
  const gridRef = useRef<HTMLDivElement>(null)
  const dragScrollRef = useRef<{ startX: number; scrollLeft: number } | null>(null)
  const dragScrollRafRef = useRef<number | null>(null)
  const dragScrollClientXRef = useRef(0)
  const [isDragScrolling, setIsDragScrolling] = useState(false)
  const [visibleGridRange, setVisibleGridRange] = useState({ start: 0, end: 0 })
  const initialScrollDoneRef = useRef(false)
  // Pending scroll-anker — wanneer ingesteld voor een re-render past de
  // useEffect onderaan scrollLeft aan zodat de today-line op screenX blijft.
  const pendingAnchorRef = useRef<{ colIdx: number } | { todayScreenX: number } | null>(null)
  // Opgeslagen scrollLeft uit localStorage — bij eerste mount restoren we
  // 'm zodat een refresh op exact dezelfde positie terugkomt. We restoren
  // ALLEEN als de laatste scroll-actie < 15 min geleden was; anders
  // beginnen we standaard bij 'vandaag'. Vermeed dat gebruikers die uren
  // geleden ver in 't verleden hadden gescrolld nooit meer 'vandaag' zien.
  const savedScrollLeftRef = useRef<number | null>(null)
  if (savedScrollLeftRef.current === null && typeof window !== 'undefined') {
    const RECENT_MS = 15 * 60 * 1000
    const v = parseInt(window.localStorage.getItem('planning-scroll-left') ?? '', 10)
    const at = parseInt(window.localStorage.getItem('planning-scroll-left-at') ?? '', 10)
    const isRecent = Number.isFinite(at) && Date.now() - at < RECENT_MS
    if (Number.isFinite(v) && isRecent) savedScrollLeftRef.current = v
  }
  // Setter-wrapper voor col-width-zoom die eerst de today-line z'n screenX
  // vastlegt zodat we daar na de re-render weer op anker'en — voorkomt
  // dat een zoom vanuit linker-rand werkt i.p.v. vanuit de today-line.
  // Eén virtuele zoom-slider over twee zoom-modes:
  //   50–300 → week-zoom (Overzicht)
  //   300–550 → dag-zoom (Week-view)
  // Maand/kwartaal-niveau zit op een aparte dropdown (zie ZoomLevelDropdown
  // hieronder) zodat de slider niet één giga-as is van kwartaal tot dag.
  const VIRTUAL_MIN = 50
  const VIRTUAL_MAX = 550
  const VIRTUAL_CROSS = 300
  // Week-view mag verder inzoomen (colWZoom-cap). Vroeger stopte 'ie op
  // 300 omdat daarboven auto-switch naar dag-zoom triggerde — dat is nu
  // weg (zie anchoredColWZoom), dus we mogen ruim doorgaan.
  const WEEK_ZOOM_MAX = 550
  const virtualZoom = zoom === 'week'
    ? colWZoom
    : zoom === 'maand'
      ? 100  // slider doet niets bij maand-zoom; dropdown stuurt 't
      : VIRTUAL_CROSS + (colWZoom - 50)

  function anchoredColWZoom(updater: (z: number) => number) {
    const el = gridRef.current
    if (el && typeof window !== 'undefined') {
      // Anker op de eerste zichtbare kolom (= de week-kolom direct
      // naast de naam van de gebruiker). Bewaren als COLUMN-INDEX zodat
      // 't ook werkt na zoom-level switch waar colW én aantal cols
      // wijzigen — de useEffect hieronder zet die index terug op de
      // juiste scroll-positie.
      const anchorBaseColW = zoom === 'dag'
        ? ZOOM_COL_W.dag
        : zoom === 'maand'
          ? ZOOM_COL_W.maand
          : (viewSize === 'large' ? 130 : 104)
      const anchorColW = Math.round(anchorBaseColW * (colWZoom / 100))
      const idx = anchorColW > 0 ? Math.round(el.scrollLeft / anchorColW) : 0
      pendingAnchorRef.current = { colIdx: idx }
    }
    if (zoom === 'maand') {
      // In maand-zoom werkt de slider niet — gebruik de dropdown om
      // terug te schakelen naar week of dag.
      return
    }
    // GEEN auto-switch tussen zoom-niveaus meer. De slider clampt binnen
    // het huidige niveau — voor niveau-switch gebruikt de user het
    // dropdown-menu. Voorheen kroop de zoom stiekem van Overzicht naar
    // Week-view (of andersom) via de slider, wat onvoorspelbaar voelde.
    const raw = updater(virtualZoom)
    if (zoom === 'week') {
      // Slider-range in week-zoom: [VIRTUAL_MIN, WEEK_ZOOM_MAX] — ruimer
      // dan vroeger zodat een week-kolom flink groot kan worden getoond.
      const clamped = Math.max(VIRTUAL_MIN, Math.min(WEEK_ZOOM_MAX, raw))
      setColWZoom(Math.max(50, Math.min(WEEK_ZOOM_MAX, clamped)))
    } else {
      // Slider-range in dag-zoom: [VIRTUAL_CROSS, VIRTUAL_MAX].
      const clamped = Math.max(VIRTUAL_CROSS, Math.min(VIRTUAL_MAX, raw))
      setColWZoom(Math.max(50, Math.min(300, clamped - 250)))
    }
  }

  // Keyboard shortcuts: +/= zooms in, - zooms out, N opent nieuw-item-popup.
  // Deze effect staat ná de state en zoom-helper zodat React nooit een
  // verouderde of nog niet geïnitialiseerde closure registreert.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '+' || e.key === '=') { e.preventDefault(); anchoredColWZoom(z => z + 10) }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); anchoredColWZoom(z => z - 10) }
      else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); setNewItemOpen(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  // anchoredColWZoom intentionally reads the current zoom/grid values.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, colWZoom])

  function setZoomLevel(level: ZoomLevel, colW = 100) {
    const daysPerCol = { dag: 1, week: 7, maand: 30 } as const
    // Bij niveau-switch (week/maand/kwartaal) ankeren we op de VANDAAG-
    // marker zodat 'nu' op dezelfde schermpositie blijft. Voor slider-
    // zooms (binnen één niveau) gebruiken we de eerste zichtbare kolom
    // — zie anchoredColWZoom.
    const el = gridRef.current
    if (el && typeof window !== 'undefined') {
      const todayEl = el.querySelector<HTMLElement>('[data-today-marker]')
      if (todayEl) {
        pendingAnchorRef.current = { todayScreenX: todayEl.offsetLeft - el.scrollLeft }
      }
    }
    if (zoom === level) { setColWZoom(colW); return }
    // Switch naar dag-view: land ALTIJD op VANDAAG (colOffset=0) zodat
    // je meteen de huidige dag ziet i.p.v. willekeurig ergens in de
    // toekomst waar je week-zoom stond. De todayScreenX-anker + scroll
    // naar today marker doet de rest.
    if (level === 'dag') {
      setZoom(level)
      setColOffset(0)
      setColWZoom(colW)
      try { window.localStorage.removeItem('planning-scroll-left') } catch {}
      try { window.localStorage.removeItem('planning-scroll-left-at') } catch {}
      requestAnimationFrame(() => {
        const el2 = gridRef.current
        if (!el2) return
        const todayEl2 = el2.querySelector<HTMLElement>('[data-today-marker]')
        if (!todayEl2) return
        const target = Math.max(0, todayEl2.offsetLeft - el2.clientWidth * 0.25)
        el2.scrollTo({ left: target, behavior: 'smooth' })
      })
      return
    }
    const currentDays = colOffset * daysPerCol[zoom]
    setZoom(level)
    setColOffset(Math.round(currentDays / daysPerCol[level]))
    setColWZoom(colW)
  }

  useEffect(() => {
    let cancelled = false
    function refresh() {
      const loaded: Record<string, BoardGroup[]> = {}
      // Dynamische bord-lijst uit de registry. Vroeger hing hier een
      // fallback op data/boards/*.json, maar die seed is van vóór de
      // Supabase-migratie: hij liet oude inhoud zien die een paar honderd
      // ms later alweer werd overschreven door de echte pull, en kostte
      // ~200 KB in elke browserbundel. Leeg starten en wachten op de pull
      // is korter én eerlijker. De seed leeft nog in
      // /api/admin/import-boards voor een echte herinstallatie.
      for (const name of BOARD_NAMES) loaded[name] = loadGroups(name, [])
      setAllGroups(loaded)
    }
    setInitialBoardSyncDone(false)
    function onBoardUpdate() {
      const w = window as unknown as { __yokoDragActive?: boolean; __yokoDetailOpen?: boolean }
      // Niet refreshen tijdens een drag of open detail-panel — anders
      // snapt allGroups halverwege weg en raakt de input/de drag z'n
      // staat kwijt.
      if (w.__yokoDragActive || w.__yokoDetailOpen) {
        (w as { __yokoRefreshSkipped?: boolean }).__yokoRefreshSkipped = true
        return
      }
      refresh()
    }
    window.addEventListener('yoko-board-update', onBoardUpdate)

    // Realtime: abonneer op postgres_changes voor elk bord zodat
    // wijzigingen door collega's meteen via pullBoardFromRemote
    // binnenkomen en een yoko-board-update-event triggeren.
    // Ook één keer remote-pullen bij mount zodat de cache up-to-date
    // is voor mensen die net de tool open hebben gegooid.
    const boardUnsubs = new Map<string, () => void>()
    function syncSubscriptions() {
      const current = new Set(BOARD_NAMES)
      for (const [name, stop] of boardUnsubs) {
        if (!current.has(name)) { stop(); boardUnsubs.delete(name) }
      }
      for (const name of current) {
        if (!boardUnsubs.has(name)) boardUnsubs.set(name, subscribeRemoteBoard(name))
      }
    }
    const onRegistryUpdate = () => { syncSubscriptions(); onBoardUpdate() }
    window.addEventListener('yoko-boards-registry-update', onRegistryUpdate)
    function onSiblingStorage(event: StorageEvent) {
      if (event.storageArea !== localStorage) return
      if (event.key === null || event.key === 'yoko-boards-registry') {
        // De registry houdt ook een eigen kopie in geheugen. Bevestig de lijst
        // online in deze tab; veranderde agenda's krijgen dan hun eigen kanaal.
        void readAllBoards(false)
      } else if (event.key.startsWith('yoko-board-') && boardUnsubs.has(event.key.slice('yoko-board-'.length))) {
        onBoardUpdate()
      }
    }
    window.addEventListener('storage', onSiblingStorage)
    syncSubscriptions()
    // Toon niet eerst de mogelijk dagenoude mobiele localStorage. Haal alle
    // agenda's geforceerd op en bouw daarna pas de planning. Bij een echt
    // offline apparaat valt loadGroups alsnog terug op de lokale cache,
    // maar nooit zonder dat de online poging eerst is afgerond.
    let request = 0
    async function readAllBoards(force: boolean) {
      const started = ++request
      const registryOk = await pullBoardsFromRemote().catch(() => false)
      if (cancelled) return
      const checks = await Promise.all([...BOARD_NAMES].map(name =>
        (force ? pullBoardFromRemote(name, { force: true }) : pullBoardFromRemote(name)).catch(() => false)))
      if (cancelled || started !== request) return
      onBoardUpdate()
      setInitialBoardSyncDone(true)
      setUnconfirmedPlanning(!registryOk || checks.includes(false))
    }
    void readAllBoards(true)
    // Los van realtime: controleer op focus en periodiek de online staat.
    // Periodieke checks mogen de goedkope database-signature gebruiken.
    function pullAll(force = false) {
      const w = window as unknown as { __yokoDragActive?: boolean; __yokoDetailOpen?: boolean }
      // Tijdens een actieve drag NIET pullen — een midden-in-de-sleep
      // refetch zou allGroups vervangen en de bar laten springen.
      if (w.__yokoDragActive) return
      // Tijdens een open DetailPanel NIET pullen — een pull resette
      // het project-prop terwijl de user net iets aan't typen was
      // (datums, uren, notes), waardoor invoer onzichtbaar verdween.
      if (w.__yokoDetailOpen) return
      void readAllBoards(force)
    }
    // Polling is alleen vangnet voor als de Supabase-realtime websocket
    // hapert; primair komen updates direct via subscribeRemoteBoard binnen.
    // Realtime is leidend. Elke vijf minuten controleren is alleen een
    // vangnet voor een weggevallen websocket; focus/zichtbaarheid forceren
    // daarnaast meteen een verse controle wanneer iemand terugkomt.
    const pollTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      pullAll()
    }, 5 * 60_000)
    function onFocus() { pullAll(true) }
    retryPlanningSync.current = onFocus
    function onVisibility() { if (document.visibilityState === 'visible') pullAll(true) }
    function onPageShow(event: PageTransitionEvent) { if (event.persisted) pullAll(true) }
    function onPushFail(e: Event) {
      const ce = e as CustomEvent<{ message?: string }>
      const msg = ce.detail?.message ?? 'Opslaan mislukt — wijziging blijft alleen lokaal staan.'
      showToast(msg, 8000)
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', onFocus)
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('yoko-push-failed', onPushFail)
    // Vacation lookup for the palm-tree marker
    if (typeof window !== 'undefined') {
      import('@/lib/supabase').then(({ supabase }) => {
        if (!supabase) return
        supabase.from('profiles').select('member_id, vacation_from, vacation_until').then(({ data }) => {
          if (!data) return
          const map: Record<string, { from: string | null; until: string | null }> = {}
          for (const r of data as { member_id: string; vacation_from: string | null; vacation_until: string | null }[]) {
            map[r.member_id] = { from: r.vacation_from, until: r.vacation_until }
          }
          setVacations(map)
        })
      })
    }
    return () => {
      cancelled = true
      window.removeEventListener('yoko-board-update', onBoardUpdate)
      window.removeEventListener('yoko-boards-registry-update', onRegistryUpdate)
      window.removeEventListener('storage', onSiblingStorage)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', onFocus)
      window.removeEventListener('pageshow', onPageShow)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('yoko-push-failed', onPushFail)
      window.clearInterval(pollTimer)
      retryPlanningSync.current = () => {}
      for (const off of boardUnsubs.values()) off()
    }
  }, [])

  useEffect(() => {
    // Pas capaciteiten uit de gedeelde store toe op de team-lijst — met
    // localStorage als snelle cache en Supabase als bron van waarheid.
    function applyCapacities(capByMember: Record<string, number>) {
      // Merge seed (team.json) + liveTeam (Supabase team_members) zodat
      // ook later toegevoegde leden (bv. Manuel) zichtbaar zijn — niet
      // alleen wie in de hard-coded JSON staat.
      const seedById = new Map<string, TeamMember>(teamData.members.map(m => [m.id, m]))
      for (const lm of liveTeam) {
        if (lm.id === 'unassigned') continue
        if (lm.hidden) continue
        const existing = seedById.get(lm.id)
        const merged: TeamMember = existing
          ? { ...existing, name: lm.name || existing.name, color: lm.color || existing.color }
          : { id: lm.id, name: lm.name || lm.id, color: lm.color || '#9aa3ad', weeklyCapacity: lm.weeklyCapacity || 40 }
        seedById.set(lm.id, merged)
      }
      const allMembers = Array.from(seedById.values())
      // Restore team order from localStorage
      try {
        const saved = localStorage.getItem('planning-team-order')
        if (saved) {
          const order = JSON.parse(saved) as string[]
          const byId  = new Map(allMembers.map(m => [m.id, m]))
          const ordered: TeamMember[] = []
          for (const id of order) { const m = byId.get(id); if (m) { ordered.push(m); byId.delete(id) } }
          for (const m of byId.values()) ordered.push(m)
          setTeam(ordered.map(m => m.id in capByMember ? { ...m, weeklyCapacity: capByMember[m.id] } : m))
          return
        }
      } catch {}
      setTeam(allMembers.map(m => m.id in capByMember ? { ...m, weeklyCapacity: capByMember[m.id] } : m))
    }

    // Stap 1: lokale cache meteen toepassen voor instant-render
    applyCapacities(loadCapacities())

    // Stap 2: remote pullen — bij eerste run op een nieuw device overschrijft
    // dit de defaults met wat een andere browser eerder had ingevuld.
    pullCapacities().then(() => applyCapacities(loadCapacities())).catch(() => {})

    // Stap 3: blijven luisteren naar wijzigingen (realtime + eigen edits)
    const off = onCapacitiesChange(() => applyCapacities(loadCapacities()))
    return () => off()
    // liveTeam in deps: zodra nieuwe leden uit de DB binnenkomen (bv.
    // Manuel) wordt het team opnieuw samengesteld zodat ze verschijnen.
  }, [liveTeam])

  function applyShift() {
    if (shiftPicked.size === 0 || shiftDays === 0) { setShiftOpen(false); return }
    // Group changes per board for efficient single save per board
    const updates: Record<string, BoardGroup[]> = {}
    const before: Record<string, BoardGroup[]> = {}
    for (const project of projects) {
      if (!shiftPicked.has(project.id)) continue
      if (!project.startDate || !project.endDate) continue
      const board = project.board
      const itemId = project.id.slice(board.length + 2)
      if (!updates[board]) {
        before[board]  = latestGroups(board, allGroups)
        updates[board] = before[board].map(g => ({ ...g, items: g.items.map(i => ({ ...i })) }))
      }
      for (const g of updates[board]) {
        for (const i of g.items) {
          if (i.id === itemId) {
            if (i.startDate) i.startDate = addDays(i.startDate as string, shiftDays)
            if (i.endDate)   i.endDate   = addDays(i.endDate   as string, shiftDays)
          }
        }
      }
    }
    for (const [board, groups] of Object.entries(updates)) {
      saveGroups(board, groups)
    }
    setAllGroups(prev => ({ ...prev, ...updates }))
    logActivity('Mass-shift toegepast', `${shiftPicked.size} project(en)`, `${shiftDays > 0 ? '+' : ''}${shiftDays} dagen`)
    const undoShift = Object.entries(before).map(([board, groups]) => boardUndo(board, groups))
    pushUndo(() => { for (const undo of undoShift) undo() })
    setShiftOpen(false); setShiftPicked(new Set())
  }

  function moveTeamMember(idx: number, dir: -1 | 1) {
    const next = idx + dir
    if (next < 0 || next >= team.length) return
    const updated = [...team]
    updated[idx] = updated[next]; updated[next] = team[idx]
    setTeam(updated)
    localStorage.setItem('planning-team-order', JSON.stringify(updated.map(m => m.id)))
  }
  // Verplaatsen binnen de zichtbare sectie. De pijltjes verschoven iemand
  // eerder één plek in de onderliggende team-array; die array staat door
  // elkaar heen met Team Yoko, freelancers, eigen teams en inactieve
  // mensen. Je wisselde dus vaak met iemand uit een andere sectie en zag
  // precies niets gebeuren. Nu zoeken we de buurman in dezelfde sectie op
  // en wisselen we díe twee in de array — dan verschuift de rij wel echt.
  function moveTeamMemberWithin(memberId: string, dir: -1 | 1, section: TeamMember[]) {
    const here = section.findIndex(m => m.id === memberId)
    const neighbour = here < 0 ? undefined : section[here + dir]
    if (!neighbour) return
    const from = team.findIndex(t => t.id === memberId)
    const to   = team.findIndex(t => t.id === neighbour.id)
    if (from < 0 || to < 0) return
    const updated = [...team]
    updated[from] = team[to]; updated[to] = team[from]
    setTeam(updated)
    localStorage.setItem('planning-team-order', JSON.stringify(updated.map(m => m.id)))
  }

  useEffect(() => { localStorage.setItem('planning-viewSize', viewSize) }, [viewSize])
  useEffect(() => { localStorage.setItem('planning-zoom', zoom) }, [zoom])

  // ─── Drag-to-scroll ───────────────────────────────────────────────────────────
  function onGridMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    // Only plain left click (not on interactive children that handle their own drag)
    const target = e.target as HTMLElement
    if (target.closest('[draggable="true"]') || target.closest('button') || target.closest('input') || target.closest('a')) return
    if (e.button !== 0) return
    e.preventDefault()
    const el = gridRef.current
    if (!el) return
    dragScrollRef.current = { startX: e.clientX, scrollLeft: el.scrollLeft }
    dragScrollClientXRef.current = e.clientX
    setIsDragScrolling(true)
    function onMove(ev: MouseEvent) {
      if (!dragScrollRef.current || !el) return
      dragScrollClientXRef.current = ev.clientX
      if (dragScrollRafRef.current !== null) return
      dragScrollRafRef.current = requestAnimationFrame(() => {
        dragScrollRafRef.current = null
        if (!dragScrollRef.current) return
        const dx = dragScrollClientXRef.current - dragScrollRef.current.startX
        el.scrollLeft = dragScrollRef.current.scrollLeft - dx
      })
    }
    function onUp() {
      if (dragScrollRafRef.current !== null) {
        cancelAnimationFrame(dragScrollRafRef.current)
        dragScrollRafRef.current = null
      }
      dragScrollRef.current = null
      setIsDragScrolling(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const projects = useMemo(
    () => Object.entries(allGroups).flatMap(([n, g]) => groupsToProjects(n, g)),
    [allGroups]
  )

  // Vrij-events vullen we elk render in de cache zodat countWorkdays (in
  // hoursInRange / projectHoursInWeek) ze direct kan checken voor
  // memberId. Vacatures, ziek, verlof tellen zo niet als werkdag.
  useEffect(() => { setVrijDaysFromProjects(projects) }, [projects])

  // Per-item verberg-vlag uit het bron-board uitlezen. Items met
  // hiddenFromPlanning=true verschijnen niet meer in de planning-view
  // maar blijven op het bord staan. Werkt voor Google én handmatig.
  const hiddenIds = useMemo(() => {
    const s = new Set<string>()
    for (const [boardName, groups] of Object.entries(allGroups)) {
      for (const g of groups) {
        for (const i of g.items) {
          const itemFlagged = (i as { hiddenFromPlanning?: boolean }).hiddenFromPlanning
          if (itemFlagged) s.add(`${boardName}__${i.id}`)
          // Per-subitem hide-vlag — wanneer de gebruiker een recurring
          // instance verbergt via de detail-popup landt 'ie hier.
          const subs = (i.subitems as Array<{ hiddenFromPlanning?: boolean }> | undefined) ?? []
          subs.forEach((sub, idx) => {
            if (sub?.hiddenFromPlanning) s.add(`${boardName}__${i.id}__si${idx}`)
          })
        }
      }
    }
    return s
  }, [allGroups])

  // Owner-excludes: per-item overrides die specifieke owners uit een
  // project filteren (vooral nuttig voor Google-events waar de attendee-
  // lijst uit Google komt — bv. Marieke staat als attendee maar werkt niet
  // aan 't item). Cross-tab synced via storage events.
  const [ownerExcludesTick, setOwnerExcludesTick] = useState(0)
  useEffect(() => onOwnerExcludesChange(() => setOwnerExcludesTick(t => t + 1)), [])
  const [categoryRevision, setCategoryRevision] = useState(0)
  useEffect(() => onCategoryOverridesChange(() => setCategoryRevision(t => t + 1)), [])

  const effectiveProjects = useMemo(() => {
    let next = projects.filter(p => !hiddenAgendas.includes(p.board))
    // Per-item filter: het project ZELF (via z'n volledige id) of de PARENT
    // (via baseId zonder __siN-suffix) mag niet in de hidden-set zitten.
    // Verbergen geldt strikt per ID: een verborgen parent verbergt niet
    // automatisch z'n subitems. Project-subitems (Boekomslag maken,
    // Femsplainers etc) staan los van de parent-balk; als je alleen die
    // balk wegklikt, willen de subitem-uren wel gewoon in de planning
    // verschijnen. Wil je een subitem ook weg? Vink 'verberg' op dát
    // subitem.
    if (hiddenIds.size > 0) {
      next = next.filter(p => !hiddenIds.has(p.id))
    }
    // Owner-excludes toepassen: filtert per-project owners uit de
    // ownerIds-array. Lege owners (na exclude) blijven netjes als
    // 'unassigned' in de planning verschijnen.
    void ownerExcludesTick
    const excludes = loadOwnerExcludes()
    if (Object.keys(excludes).length > 0) {
      next = next.map(p => {
        const excl = excludes[p.id]
        if (!excl || excl.length === 0) return p
        const filtered = p.ownerIds.filter(id => !excl.includes(id))
        const finalOwners = filtered.length === 0 ? ['unassigned'] : filtered
        if (finalOwners.length === p.ownerIds.length) return p
        const oh = p.ownerHours
        const nextOh = oh ? Object.fromEntries(Object.entries(oh).filter(([k]) => !excl.includes(k))) : oh
        return { ...p, ownerIds: finalOwners, ownerHours: nextOh }
      })
    }
    return next
  }, [projects, zoom, hiddenIds, ownerExcludesTick, hiddenAgendas])

  // Compute view constants
  const { cs, or, hh, av } = vc(viewSize)
  const baseColW = zoom === 'dag' ? ZOOM_COL_W.dag : zoom === 'maand' ? ZOOM_COL_W.maand : (viewSize === 'large' ? 130 : 104)
  const colW = Math.round(baseColW * (colWZoom / 100))

  // On first render, prefer a restored scrollLeft (van vorige sessie). Anders
  // standaard: 'today' bij de linker viewport zodat verleden te bereiken is
  // door naar links te scrollen. NA de eerste mount handelen handleZoomChange
  // en handleColWZoom de scroll-anker zelf af; verder niet meer overrulen.
  useEffect(() => {
    if (initialScrollDoneRef.current) return
    const el = gridRef.current
    if (!el) return
    if (savedScrollLeftRef.current !== null) {
      el.scrollLeft = savedScrollLeftRef.current
    } else if (colOffset === 0) {
      // Plaats 'vandaag' rond 25% van de zichtbare breedte zodat
      // gebruikers meteen wat verleden EN toekomst zien zonder te
      // hoeven scrollen. Eerder stond today pal tegen de linker rand.
      const back = HISTORY_BACK[zoom]
      el.scrollLeft = Math.max(0, back * colW - el.clientWidth * 0.25)
    }
    initialScrollDoneRef.current = true
  }, [zoom, colW, colOffset])

  // Houd ook het werkelijk zichtbare horizontale venster bij. De hoogte van
  // iedere persoonsrij wordt daarop afgestemd, zodat items in oudere/toekomstige
  // weken niet worden afgeknipt zodra de gebruiker van vandaag weg scrollt.
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    let queued = false
    let saveTimer: number | null = null
    let settleTimer: number | null = null
    function updateVisibleRange() {
      const gridNow = gridRef.current
      if (!gridNow) return
      const immediateLeft = gridNow.scrollLeft
      // Titelverschuiving loopt via één gedeelde CSS-variabele. Dit is een
      // directe DOM-write en veroorzaakt geen React-render per balk.
      gridNow.style.setProperty('--planner-scroll-left', `${immediateLeft}px`)
      if (saveTimer != null) window.clearTimeout(saveTimer)
      saveTimer = window.setTimeout(() => {
        try {
          window.localStorage.setItem('planning-scroll-left', String(gridNow.scrollLeft))
          window.localStorage.setItem('planning-scroll-left-at', String(Date.now()))
        } catch {}
      }, 160)
      if (settleTimer != null) window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        const settledGrid = gridRef.current
        if (!settledGrid) return
        const settledStart = settledGrid.scrollLeft
        setVisibleGridRange({ start: settledStart, end: settledStart + settledGrid.clientWidth })
      }, 80)
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        queued = false
        const grid = gridRef.current
        if (!grid) return
        const cur = grid.scrollLeft
        setVisibleGridRange(prev => {
          const next = { start: cur, end: cur + grid.clientWidth }
          // Kleine stappen houden de rijhoogte dicht bij de sticky rand;
          // de settle-update hierboven zet na het scrollen ook de laatste
          // paar pixels exact goed.
          // Nu alleen zichtbare balken renderen kunnen we de viewportgrens
          // vaker bijwerken zonder de hele planning zwaar te maken. Een stap
          // van 4–8px houdt de linker afsnede tijdens scrollen strak tegen de
          // sticky gebruikerskolom, in plaats van zichtbaar na te ijlen.
          const step = Math.max(4, Math.min(8, grid.clientWidth * 0.006))
          const widthChanged = Math.abs((prev.end - prev.start) - grid.clientWidth) > 1
          return prev.end === 0 || widthChanged || Math.abs(prev.start - cur) >= step ? next : prev
        })
      })
    }
    updateVisibleRange()
    el.addEventListener('scroll', updateVisibleRange, { passive: true })
    const observer = new ResizeObserver(updateVisibleRange)
    observer.observe(el)
    window.addEventListener('resize', updateVisibleRange)
    return () => {
      el.removeEventListener('scroll', updateVisibleRange)
      observer.disconnect()
      window.removeEventListener('resize', updateVisibleRange)
      if (saveTimer != null) window.clearTimeout(saveTimer)
      if (settleTimer != null) window.clearTimeout(settleTimer)
    }
  }, [])

  // Pending anker toepassen: na een zoom-wissel komt nowOffset opnieuw uit
  // de re-render. Plaats de today-line op exact dezelfde screenX als waar
  // 'ie vóór de zoom-wissel stond, zodat er niet onverwacht naar links
  // gesprongen wordt.
  useEffect(() => {
    const pending = pendingAnchorRef.current
    if (!pending) return
    const el = gridRef.current
    if (!el) return
    // Wacht 1 frame zodat de nieuwe layout (cols / colW) is doorgemeten.
    requestAnimationFrame(() => {
      pendingAnchorRef.current = null
      const el2 = gridRef.current
      if (!el2) return
      const maxScroll = Math.max(0, el2.scrollWidth - el2.clientWidth)
      let target = 0
      if ('todayScreenX' in pending) {
        // Niveau-switch: zorg dat de vandaag-marker op dezelfde
        // schermpositie blijft (offsetLeft - scrollLeft == todayScreenX).
        const todayEl = el2.querySelector<HTMLElement>('[data-today-marker]')
        if (todayEl) target = todayEl.offsetLeft - pending.todayScreenX
      } else {
        // Slider-zoom binnen één niveau: bewaar de eerste zichtbare
        // kolom op dezelfde positie.
        target = pending.colIdx * colW
      }
      el2.scrollLeft = Math.max(0, Math.min(maxScroll, target))
    })
  }, [zoom, colW, colOffset])

  // Compute from-date based on zoom and offset.
  // Default: render some history before today so the user can scroll left
  // to see past weeks/days/months without first hitting the "jump back" button.
  // User can scroll further via colOffset (negative) or forward (positive).
  const now   = new Date()
  const baseFrom: Date = useMemo(() => {
    if (zoom === 'dag') {
      const d = new Date(now); d.setDate(d.getDate() + colOffset - HISTORY_BACK.dag); d.setHours(0,0,0,0); return d
    }
    if (zoom === 'maand') {
      const d = new Date(now.getFullYear(), now.getMonth() + colOffset - HISTORY_BACK.maand, 1); return d
    }
    // week
    const ws = getWeekStart(now)
    const d  = new Date(ws); d.setDate(d.getDate() + (colOffset - HISTORY_BACK.week) * 7); return d
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, colOffset])

  const cols = useMemo(() => buildCols(zoom, baseFrom, colW), [zoom, baseFrom, colW])
  const weekMonths = useMemo(() => zoom === 'week' ? weekMonthBands(cols) : [], [cols, zoom])

  // Indexeer één keer op eigenaar. Een persoon uitklappen filterde voorheen
  // in iedere rij opnieuw de volledige projectlijst (op productie ~1.750
  // items), waarna TimelineBars dezelfde filter nóg eens uitvoerde.
  const datedProjectsByMember = useMemo(() => {
    const result = new Map<string, Project[]>()
    for (const project of effectiveProjects) {
      if (!project.startDate && !project.endDate) continue
      for (const memberId of project.ownerIds) {
        const list = result.get(memberId)
        if (list) list.push(project)
        else result.set(memberId, [project])
      }
    }
    return result
  }, [effectiveProjects])

  // Uren per persoon/kolom zijn duur om uit te rekenen (alle projecten ×
  // teamleden × kolommen). Voorheen gebeurde dit opnieuw bij iedere gewone
  // scroll-render. Cache de matrix totdat data, kolommen, team of categorieën
  // daadwerkelijk veranderen.
  const freelancersWithWorkSoon = useMemo(
    () => membersWithWorkSoon(effectiveProjects),
    [effectiveProjects],
  )

  // Wie heeft er in de afgelopen of komende drie weken werk bij ons? Dat
  // bepaalt of een freelancer onder 'Freelancers' of onder 'Inactief team'
  // staat — zie isMemberInactive. Afgerond werk telt mee: net klaar is ook
  // recent voor ons gewerkt.
  const activeFreelancerIds = useMemo(
    () => membersWithWorkInWindow(effectiveProjects, {
      backDays: FREELANCER_ACTIVE_DAYS,
      forwardDays: FREELANCER_ACTIVE_DAYS,
    }),
    [effectiveProjects],
  )

  const contributionsByCell = useMemo(
    () => contributionsPerCell(team, cols, effectiveProjects, loadCategoryOverrides()),
    [effectiveProjects, team, cols, categoryRevision],
  )
  const contributionsFor = (memberId: string, col: Col) =>
    contributionsByCell.get(`${memberId}\u0000${col.key}`) ?? []

  // Capacity in the right unit per zoom
  function colCapacity(weeklyCapacity: number, memberId?: string): number {
    if (zoom === 'dag') {
      // Per-dag cap = weeklyCap / aantal werkdagen (Mon-Fri minus eigen
      // vrije dagen). Voor 32u/4-dag-week → 8u/dag i.p.v. 6.4u/dag.
      let workdays = 5
      if (memberId && typeof window !== 'undefined') {
        try {
          const offMap = JSON.parse(localStorage.getItem('yoko-profile-days-off') ?? '{}') as Record<string, number[]>
          const off = (offMap[memberId] ?? []).filter(n => n >= 1 && n <= 5)
          workdays = Math.max(1, 5 - off.length)
        } catch {}
      }
      return Math.round((weeklyCapacity / workdays) * 10) / 10
    }
    if (zoom === 'maand') return Math.round((weeklyCapacity * 4.33) * 10) / 10
    return weeklyCapacity
  }

  function toggleExpand(id: string) {
    setExpanded(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  }
  function updateCapacity(memberId: string, capacity: number) {
    setTeam(prev => prev.map(m => m.id === memberId ? { ...m, weeklyCapacity: capacity } : m))
    // Cache lokaal én pushen naar Supabase zodat andere devices het oppikken.
    setCapacity(memberId, capacity)
  }
  function commitCapacityEdit(memberId: string, rawValue: string) {
    const parsed = Number(rawValue.replace(',', '.'))
    if (Number.isFinite(parsed)) updateCapacity(memberId, Math.max(0, Math.round(parsed * 10) / 10))
    setCapacityEditor(null)
  }
  function capacityControl(member: TeamMember) {
    if (member.id === 'unassigned') return null
    const editing = capacityEditor?.memberId === member.id
    if (editing) {
      return (
        <span onClick={e => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          <input autoFocus type="number" min={0} step={0.5}
            aria-label={`Weekcapaciteit van ${member.name}`}
            value={capacityEditor.value}
            onChange={e => setCapacityEditor({ memberId: member.id, value: e.target.value })}
            onBlur={() => commitCapacityEdit(member.id, capacityEditor.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') setCapacityEditor(null)
            }}
            style={{ width: 48, height: 25, boxSizing: 'border-box', padding: '2px 4px', borderRadius: 5,
              border: '1px solid var(--accent)', background: 'var(--bg-card)', color: 'var(--text-primary)',
              font: 'inherit', fontSize: 11, fontWeight: 700, textAlign: 'right', outline: 'none' }} />
          <span style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>u/w</span>
        </span>
      )
    }
    return (
      <button type="button"
        onClick={e => {
          e.stopPropagation()
          setCapacityEditor({ memberId: member.id, value: String(member.weeklyCapacity) })
        }}
        title={`Weekcapaciteit aanpassen (${member.weeklyCapacity} uur)`}
        style={{ flexShrink: 0, border: 0, background: 'transparent', padding: '3px 4px', borderRadius: 5,
          fontSize: 9.5, fontWeight: 650, color: 'var(--text-muted)', whiteSpace: 'nowrap', opacity: 0.82,
          cursor: 'text', fontFamily: 'inherit' }}>
        {member.weeklyCapacity}u/w
      </button>
    )
  }
  // De balk rendert tijdens slepen zijn eigen lokale ghost. Bewust géén
  // globale state-update hier: die zou alle personen, workloadcirkels en
  // lanes bij iedere muisbeweging opnieuw laten berekenen.
  function handleDragMove(_project: Project, _s: string | null, _e: string | null) {}
  // Hercalc estHours = werkdagen × 8 voor de gegeven datum-range. Gebruikt
  // dezelfde regel als de detail-drawer's autofillEstFromDates: na elke
  // drag/resize krijgt 't item de uren-suggestie. Gebruiker kan handmatig
  // bijstellen in de drawer; een volgende datum-edit overschrijft 'm weer.
  function workdaysHours(s: string | null, e: string | null): number | null {
    if (!s || !e) return null
    const sd = new Date(s); const ed = new Date(e)
    if (isNaN(sd.getTime()) || isNaN(ed.getTime()) || ed < sd) return null
    let workdays = 0
    for (const d = new Date(sd); d <= ed; d.setDate(d.getDate() + 1)) {
      const dow = d.getDay()
      if (dow !== 0 && dow !== 6) workdays++
    }
    return workdays * 8
  }

  function placeOwnBlock(project: Project, offset: number | undefined, span?: number) {
    const member = profile?.memberId
    const board = project.board
    const parentId = project.completionParentItemId
    const subId = project.completionSubitemId
    if (!member || !parentId || (project.parentProjectId && !subId)) return
    const previous = project.ownerWorkPeriods?.[member]
    const previousLegacy = project.ownerDayOffsets?.[member]
    const nextPeriod = offset !== undefined && span !== undefined ? { start: offset, span } : undefined
    type Period = typeof nextPeriod
    function apply(value: Period, legacy: number | undefined, expected: Period, expectedLegacy: number | undefined) {
      if (!member) return false
      const groups = latestGroups(board, allGroups)
      const group = groups.find(g => g.items.some(i => i.id === parentId))
      const item = group?.items.find(i => i.id === parentId)
      if (!group || !item) return false
      const live = groupsToProjects(board, [{ ...group, items: [item] }])
        .find(p => p.completionSubitemId === subId && p.completionParentItemId === parentId)
      const current = live?.ownerWorkPeriods?.[member]
      if (!live || live.status !== 'active' || current?.start !== expected?.start || current?.span !== expected?.span ||
          live.ownerDayOffsets?.[member] !== expectedLegacy ||
          live.startDate !== project.startDate || live.endDate !== project.endDate ||
          !ownerBlock(live, member, value?.start ?? legacy ?? 0, loadCategoryOverrides()[live.id], value?.span)) {
        showToast('Dit item is intussen gewijzigd. Controleer je planning en probeer opnieuw.')
        return false
      }
      const offsets = { ...live.ownerDayOffsets }
      if (legacy === undefined) delete offsets[member]
      else offsets[member] = legacy
      const periods = { ...live.ownerWorkPeriods }
      if (value) periods[member] = value
      else delete periods[member]
      const patch = { ownerWorkPeriods: periods, ...(live.ownerDayOffsets || legacy !== undefined ? { ownerDayOffsets: offsets } : {}) }
      const updated = subId
        ? { ...item, subitems: item.subitems?.map(s => s.id === subId ? { ...s, ...patch } : s) }
        : { ...item, ...patch }
      const next = groups.map(g => g !== group ? g : { ...g, items: g.items.map(i => i === item ? updated : i) })
      saveGroups(board, next)
      setAllGroups(prev => ({ ...prev, [board]: next }))
      const placed = ownerBlock({ ...live, ...patch }, member)
      const detail = placed ? `${placed.hours} u · ${placed.startDate} – ${placed.endDate}` : 'Gelijkmatig verdeeld'
      void logItemActivity(parentId!, 'verschoof eigen uren', detail, { boardId: board, itemName: live.name })
      return true
    }
    if (apply(nextPeriod, undefined, previous, previousLegacy)) pushUndo(() => { apply(previous, previousLegacy, nextPeriod, undefined) }, `Eigen uren bijgewerkt · ${project.name}`)
  }

  async function handleDragEnd(project: Project, newStart: string | null, newEnd: string | null) {
    const boardName  = project.board
    let rawId        = project.id.slice(boardName.length + 2)
    // Vrij-items worden per-dag gesynthetiseerd met __vrij_YYYY-MM-DD-
    // suffix; de echte board_items-row heeft die niet. Strip zodat
    // drag op een vrij-blok ook de echte item-row update.
    const vrijMatch = rawId.match(/^(.+)__vrij_\d{4}-\d{2}-\d{2}$/)
    if (vrijMatch) rawId = vrijMatch[1]
    const prevStart  = project.startDate
    const prevEnd    = project.endDate
    // Auto-fill van werkdagen × 8 doen we ALLEEN bij item-creatie, niet
    // bij drag/resize. Bestaande Est-uren overschrijven we hier nooit;
    // dat zorgde dat lange-kalender-spans plotseling 440u kregen.
    // Subitem-afgeleide project? Id-vorm = `${parentId}__si${idx}`. Schrijf
    // de date-update dan op de juiste subitem, niet op de parent.
    const subMatch = rawId.match(/^(.+)__si(\d+)$/)
    const apply = (s: string | null, e: string | null) => {
      const latest = latestGroups(boardName, allGroups)
      const subIndex = subMatch ? currentSubIndex(project, allGroups[boardName] ?? [], latest, subMatch[1], Number(subMatch[2])) : -1
      const groups = latest.map(g => ({
        ...g,
        items: g.items.map(i => {
          if (subMatch) {
            if (i.id !== subMatch[1]) return i
            const subs = (i.subitems ?? []).map((sub, idx) =>
              idx === subIndex
                ? { ...sub, startDate: s, endDate: e }
                : sub,
            )
            return { ...i, subitems: subs }
          }
          return i.id === rawId ? { ...i, startDate: s, endDate: e } : i
        }),
      }))
      saveGroups(boardName, groups)
      setAllGroups(prev => ({ ...prev, [boardName]: groups }))
    }
    apply(newStart, newEnd)
    logActivity('Datums bijgewerkt', project.name, `${prevStart ?? '—'} → ${newStart ?? '—'} / ${prevEnd ?? '—'} → ${newEnd ?? '—'}`)
    if (detailProject?.id === project.id) {
      setDetailProject({ ...detailProject, startDate: newStart, endDate: newEnd })
    }
    pushUndo(() => apply(prevStart, prevEnd), `Datums bijgewerkt op '${project.name}'`)
  }

  // Drag-end voor de uur-positionering in de Week-zoom: zet zowel datum
  // als HH:MM-tijden weg. Werkt op het top-level item (subitems hebben hier
  // hun eigen pad — voor v1 alleen top-level items draggen).
  function handleTimedDragEnd(project: Project, newStart: string, newEnd: string, newStartTime: string, newEndTime: string) {
    if (project.source === 'google') return  // Google items zijn read-only
    const boardName  = project.board
    const rawId      = project.id.slice(boardName.length + 2)
    const subMatch   = rawId.match(/^(.+)__si(\d+)$/)
    const prev = {
      start: project.startDate, end: project.endDate,
      startTime: project.startTime ?? null, endTime: project.endTime ?? null,
    }
    const apply = (s: string, e: string, st: string | null, et: string | null) => {
      const latest = latestGroups(boardName, allGroups)
      const subIndex = subMatch ? currentSubIndex(project, allGroups[boardName] ?? [], latest, subMatch[1], Number(subMatch[2])) : -1
      const groups = latest.map(g => ({
        ...g,
        items: g.items.map(i => {
          if (subMatch) {
            if (i.id !== subMatch[1]) return i
            const subs = (i.subitems ?? []).map((sub, idx) =>
              idx === subIndex
                ? { ...sub, startDate: s, endDate: e, startTime: st, endTime: et }
                : sub,
            )
            return { ...i, subitems: subs }
          }
          return i.id === rawId ? { ...i, startDate: s, endDate: e, startTime: st, endTime: et } : i
        }),
      }))
      saveGroups(boardName, groups)
      setAllGroups(prev2 => ({ ...prev2, [boardName]: groups }))
    }
    apply(newStart, newEnd, newStartTime, newEndTime)
    logActivity('Tijd bijgewerkt', project.name, `${prev.startTime ?? '—'} → ${newStartTime} op ${newStart}`)
    if (detailProject?.id === project.id) {
      setDetailProject({ ...detailProject, startDate: newStart, endDate: newEnd, startTime: newStartTime, endTime: newEndTime })
    }
    pushUndo(() => apply(prev.start ?? newStart, prev.end ?? newEnd, prev.startTime, prev.endTime), `Tijd terug op '${project.name}'`)
  }
  function handleReassignOwner(project: Project, fromMemberId: string, toMemberId: string) {
    if (project.source === 'google') return  // Google items zijn read-only
    if (fromMemberId === toMemberId) return
    const boardName  = project.board
    const rawId      = project.id.slice(boardName.length + 2)
    const subMatch   = rawId.match(/^(.+)__si(\d+)$/)
    const before = latestGroups(boardName, allGroups)
    const apply = (replaceFrom: string, replaceWith: string) => {
      const swapOwners = (prev: string[]) => {
        const hasNew = prev.includes(replaceWith)
        return prev.flatMap(o => o === replaceFrom ? (hasNew ? [] : [replaceWith]) : [o])
      }
      const latest = latestGroups(boardName, allGroups)
      const groups = latest.map(g => ({
        ...g,
        items: g.items.map(i => {
          // Subitem-afgeleide drag → eigenaar op de juiste subitem swappen.
          if (subMatch) {
            if (i.id !== subMatch[1]) return i
            const idx = currentSubIndex(project, allGroups[boardName] ?? [], latest, subMatch[1], Number(subMatch[2]))
            const subs = (i.subitems ?? []).map((sub, j) => {
              if (j !== idx) return sub
              const prev = sub.ownerIds ?? []
              const swapped = swapOwners(prev)
              return { ...sub, ownerIds: swapped.length > 0 ? swapped : ['unassigned'] }
            })
            return { ...i, subitems: subs }
          }
          if (i.id !== rawId) return i
          const prev = (i.ownerIds as string[] | undefined) ?? []
          const swapped = swapOwners(prev)
          // Houd ownerHours schoon: hours van de oude eigenaar verhuizen mee.
          const oldHours = (i.ownerHours as Record<string, number> | undefined) ?? {}
          const newHours: Record<string, number> = {}
          for (const [k, v] of Object.entries(oldHours)) {
            if (k === replaceFrom) {
              const merged = (newHours[replaceWith] ?? 0) + (oldHours[replaceWith] ?? 0) + v
              if (merged > 0) newHours[replaceWith] = merged
            } else if (k !== replaceWith) {
              newHours[k] = v
            }
          }
          return { ...i, ownerIds: swapped.length > 0 ? swapped : ['unassigned'], ownerHours: newHours }
        }),
      }))
      saveGroups(boardName, groups)
      setAllGroups(prev => ({ ...prev, [boardName]: groups }))
    }
    apply(fromMemberId, toMemberId)
    const fromName = team.find(m => m.id === fromMemberId)?.name ?? fromMemberId
    const toName   = team.find(m => m.id === toMemberId)?.name ?? toMemberId
    logActivity('Owner gewisseld', project.name, `${fromName} → ${toName}`)
    logItemActivity(subMatch ? subMatch[1] : rawId, 'wisselde owner', `${fromName} → ${toName}`).catch(() => {})
    if (toMemberId !== 'unassigned') {
      createNotification({
        recipientId: toMemberId,
        actorId:     profile?.memberId ?? null,
        kind:        'assigned',
        contextKind: 'board_item',
        contextId:   project.id,
        href:        `/projects/${project.board}`,
        body:        project.name,
      }).catch(() => {})
    }
    pushUndo(boardUndo(boardName, before), `'${project.name}': ${fromName} → ${toName}`)
  }
  function handleDeadlineChange(project:Project,date:string) {
    const board=project.board
    const before=loadGroups(board,allGroups[board]??[])
    const raw=project.id.slice(board.length+2)
    const match=raw.match(/^(.+)__si(\d+)$/)
    const itemId=project.completionParentItemId ?? (match?match[1]:raw)
    const item=before.flatMap(g=>g.items).find(i=>i.id===itemId)
    if(!item)return
    const subId=project.completionSubitemId ?? (match?item.subitems?.[Number(match[2])]?.id:undefined)
    if(match&&!subId)return
    const next=changeDeadline(before,itemId,subId,date)
    saveGroups(board,next)
    setAllGroups(prev=>({...prev,[board]:next}))
    void logItemActivity(itemId,'wijzigde de deadline',date,{field:'deadline',boardId:board,after:date})
    pushUndo(boardUndo(board,before),'Deadline gewijzigd')
  }

  function handleDetailUpdate(project: Project, newStart: string | null, newEnd: string | null, extra?: Partial<{ estHours: number; notes: string; contactpersoon: string; journal: import("@/lib/boards").JournalEntry[]; ownerHours: Record<string, number>; ownerIds: string[]; links: import("@/lib/boards").ItemLink[]; startTime: string | null; endTime: string | null; status: string; hiddenFromPlanning: boolean }> & Record<string, unknown>) {
    const boardName  = project.board
    let rawIdPart    = project.id.slice(boardName.length + 2)
    // Vrij-events worden per-dag gesynthetiseerd met suffix '__vrij_YYYY-
    // MM-DD'. De daadwerkelijke board_items-row heeft die suffix niet,
    // dus zonder strippen vindt de update z'n target nooit — daardoor
    // leek 'n date-change in de detail-popup niets te doen op de bar.
    const vrijMatch = rawIdPart.match(/^(.+)__vrij_\d{4}-\d{2}-\d{2}$/)
    if (vrijMatch) rawIdPart = vrijMatch[1]
    // Recurring instance? Dan zit het project gemodelleerd als subitem van
    // een board-item, met id-vorm '{itemId}__siN'. We splitsen 'm op zodat
    // de update op de juiste plek landt (subitem-object i.p.v. top-level).
    const subMatch   = rawIdPart.match(/^(.+)__si(\d+)$/)
    const parentId   = subMatch ? subMatch[1] : rawIdPart
    const isSubitem  = !!subMatch
    // A second checkbox click can arrive before React has rendered the first.
    // Merge into the latest saved snapshot, not the previous render's board.
    const before = loadGroups(boardName, allGroups[boardName] ?? [])
    const subIdx     = subMatch
      ? currentSubIndex(project, allGroups[boardName] ?? [], before, parentId, parseInt(subMatch[2], 10))
      : -1
    const updatedGroups = before.map(g => ({
      ...g,
      items: g.items.map(i => {
        if (i.id !== parentId) return i
        if (!isSubitem) {
          // Top-level item: gewoon velden mergen.
          return { ...i, startDate: newStart, endDate: newEnd, ...(extra ?? {}),
            // Google sync must distinguish a user's choice from automatic Done.
            ...(i.source === 'google' && extra?.status !== undefined
              ? { statusOverride: extra.status === 'Done' ? 'done' as const : 'active' as const }
              : {}),
          }
        }
        // Subitem: muteer de juiste entry binnen i.subitems. Niet alle
        // top-level velden gelden hier (notes/links/journal staan op de
        // parent), maar startDate/endDate/estHours/ownerIds/ownerHours/
        // status/hiddenFromPlanning passen op een subitem.
        const subs = Array.isArray(i.subitems) ? i.subitems.slice() : []
        if (subs[subIdx]) {
          const subPatch: Record<string, unknown> = { startDate: newStart, endDate: newEnd }
          if (extra) {
            if (extra.estHours          !== undefined) subPatch.estHours          = extra.estHours
            if (extra.ownerHours        !== undefined) subPatch.ownerHours        = extra.ownerHours
            if (extra.ownerIds          !== undefined) subPatch.ownerIds          = extra.ownerIds
            if (extra.status            !== undefined) subPatch.status            = extra.status
            if ((i.source === 'google' || subs[subIdx].source === 'google') && extra.status !== undefined) {
              subPatch.statusOverride = extra.status === 'Done' ? 'done' : 'active'
            }
            if (extra.startTime         !== undefined) subPatch.startTime         = extra.startTime
            if (extra.endTime           !== undefined) subPatch.endTime           = extra.endTime
            if (extra.hiddenFromPlanning !== undefined) subPatch.hiddenFromPlanning = extra.hiddenFromPlanning
          }
          subs[subIdx] = { ...subs[subIdx], ...subPatch }
        }
        const colorPatch = extra && Object.prototype.hasOwnProperty.call(extra, 'color')
          ? { color: typeof extra.color === 'string' ? extra.color : undefined }
          : {}
        return { ...i, ...colorPatch, subitems: subs }
      }),
    }))
    // Top-level items die op Done worden gezet verhuizen meteen naar de
    // centrale Done-groep. Subitems blijven bij hun parent maar krijgen
    // status Done, waardoor agenda én gekoppelde todo's (via projectRef +
    // isAutoDone) ze automatisch als afgerond zien.
    const groups = extra?.status !== undefined ? autoMoveDoneItems(updatedGroups) : updatedGroups
    saveGroups(boardName, groups)
    setAllGroups(prev => ({ ...prev, [boardName]: groups }))
    // Houd detailProject in sync zodat project.startDate/endDate up-to-date
    // blijven na een commit (gebruikt door child components zoals de bar).
    setDetailProject(prev => {
      if (!prev || prev.id !== project.id) return prev
      const colorPatch = extra && Object.prototype.hasOwnProperty.call(extra, 'color')
        ? { color: typeof extra.color === 'string' ? extra.color : undefined }
        : {}
      return { ...prev, startDate: newStart, endDate: newEnd, ...colorPatch,
        ...(extra ? { ownerIds: extra.ownerIds ?? prev.ownerIds, estHours: extra.estHours ?? prev.estHours, ownerHours: extra.ownerHours ?? prev.ownerHours, status: (extra.status as Project['status']) ?? prev.status } : {}) }
    })
    const undoUpdate = boardUndo(boardName, before)
    pushUndo(() => { setDetailProject(null); undoUpdate() })
  }

  // Same per-member completion events as Home and To do's. Do not change
  // the whole meeting's status when just one participant finishes their task.
  async function markProjectDone(project: Project, memberId: string) {
    if (profile?.memberId !== memberId) {
      showToast('Alleen dit teamlid kan zijn of haar persoonlijke taak afronden.', 5000)
      return
    }
    const ref = { board: project.board, itemId: project.id.slice(project.board.length + 2) }
    const target = completionTargetForProject(ref)
    const done = (target ? loadPersonalCompletion(target, memberId)?.done : undefined) ?? project.status === 'done'
    try {
      if (!await completeLinkedTask(ref, memberId, !done)) throw new Error('Taak niet gevonden. Ververs de planning en probeer opnieuw.')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Opslaan mislukt. Probeer opnieuw.', 8000)
    }
  }

  async function handleDetailDelete(project: Project) {
    const boardName = project.board
    let   origItemId = project.id.slice(boardName.length + 2)
    const before = latestGroups(boardName, allGroups)
    if (before.length === 0) {
      // Board niet geladen — niets te doen. Sluit alleen de popup.
      setDetailProject(null)
      return
    }
    // Vrij-events worden per-dag gesynthetiseerd met suffix '__vrij_YYYY-MM-DD'.
    // Voor het verwijderen willen we het ONDERLIGGENDE multi-day item raken,
    // dus strippen we de vrij-suffix terug naar de echte item-id.
    const vrijMatch = origItemId.match(/^(.+)__vrij_\d{4}-\d{2}-\d{2}$/)
    if (vrijMatch) origItemId = vrijMatch[1]
    // Subitem-projects krijgen het suffix '__siN' van groupsToProjects.
    // We splitsen ALTIJD op de LAATSTE '__si' zodat een parent-id die zelf
    // toevallig '__si' bevat (zeldzaam, maar kan) niet de split kapotmaakt.
    const siMatch = origItemId.match(/^(.+)__si(\d+)$/)
    let groupsAfter: BoardGroup[]
    let removedSomething = false
    // Subitem-removal raakt alleen de subitems-array van de PARENT-rij —
    // die rij blijft bestaan en wordt via de normale upsert-diff gepusht,
    // dus geen expliciete Supabase-delete nodig hier.
    if (!siMatch) {
      if (!await softDeleteItem(origItemId, boardName)) return
      setDetailProject(null)
      void pullBoardFromRemote(boardName, { force: true }).catch(() => {})
      logActivity('Project verwijderd', project.name)
      pushUndo(() => {
        void restoreTrashItem(origItemId).then(() => pullBoardFromRemote(boardName, { force: true })).catch(() => {})
      }, `'${project.name}' verwijderd`)
      return
    }
    {
      const parentId = siMatch[1]
      const subIdx   = currentSubIndex(project, allGroups[boardName] ?? [], before, parentId, parseInt(siMatch[2], 10))
      groupsAfter = before.map(g => ({
        ...g,
        items: g.items.map(i => {
          if (i.id !== parentId) return i
          const subs = i.subitems ?? []
          if (subIdx < 0 || subIdx >= subs.length) return i
          removedSomething = true
          // Tombstone, net als de × in de agenda. preserveStoredHistory
          // plakt bij élke bord-save een al opgeslagen subitem met een
          // datum in het verleden terug op de rij; zonder deze lijst is
          // zo'n subitem dus niet weg te krijgen. De Google-id (als die
          // er is) gaat mee, want de sync vergelijkt daarop.
          const removedSub = subs[subIdx]
          const tombstones = [...new Set([
            ...(Array.isArray(i.dismissedInstanceIds) ? i.dismissedInstanceIds as string[] : []),
            removedSub.id,
            ...(removedSub.sourceItemId ? [removedSub.sourceItemId] : []),
          ])]
          return { ...i, subitems: subs.filter((_, idx) => idx !== subIdx), dismissedInstanceIds: tombstones }
        }),
      }))
    }
    if (!removedSomething) {
      // Niets gevonden om te verwijderen — sluit de popup wel zodat de
      // gebruiker niet stranded blijft met een actie die ogenschijnlijk
      // niets deed.
      setDetailProject(null)
      return
    }
    saveGroups(boardName, groupsAfter)
    setAllGroups(prev => ({ ...prev, [boardName]: groupsAfter }))
    logActivity('Project verwijderd', project.name)
    setDetailProject(null)
    const undoDelete = boardUndo(boardName, before)
    pushUndo(() => {
      undoDelete()
    }, `'${project.name}' verwijderd`)
  }

  function handleDetailDuplicate(project: Project) {
    const boardName = project.board
    const origItemId = project.id.slice(boardName.length + 2)
    const groupsBefore = latestGroups(boardName, allGroups)
    const newCloneId = 'd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
    let cloneName = project.name
    const groupsAfter = groupsBefore.map(g => {
      const idx = g.items.findIndex(i => i.id === origItemId)
      if (idx < 0) return g
      const orig = g.items[idx]
      // Stripeen google/external markers — een clone is een nieuw, lokaal item.
      const clone: BoardItem = {
        ...orig,
        id:           newCloneId,
        name:         orig.name + ' (kopie)',
        source:       undefined,
        externalLink: undefined,
      }
      cloneName = clone.name
      return { ...g, items: [...g.items.slice(0, idx + 1), clone, ...g.items.slice(idx + 1)] }
    })
    saveGroups(boardName, groupsAfter)
    setAllGroups(prev => ({ ...prev, [boardName]: groupsAfter }))
    logActivity('Project gedupliceerd', cloneName)
    setDetailProject(null)
    pushUndo(boardUndo(boardName, groupsBefore), `'${cloneName}' gedupliceerd`)
  }

  // Breedte van de namenkolom is instelbaar: lange namen en de extra
  // knoppen (sleepgreep, capaciteit, sorteerpijltjes) passen anders niet.
  // Sleep de rand in de kopregel; de keuze is persoonlijk, dus localStorage.
  // Mobiel stond de namenkolom op 70px: net te smal voor een naam naast
  // het avatar. Verslepen kan daar niet (geen muis), dus een ruimere
  // vaste maat. Desktop blijft instelbaar via de greep in de kopregel.
  const nameW       = isMobile ? 104 : nameColW
  const namePad     = isMobile ? 6   : NAME_PAD
  const totalWidth  = nameW + namePad + cols.reduce((s, c) => s + c.widthPx, 0)
  const monthGroups = zoom === 'dag' ? getMonthGroupsFromCols(cols) : null
  const stickyBg    = 'var(--bg-base)'

  // Navigation step
  function stepBack()    { setColOffset(o => o - 1) }
  function stepForward() { setColOffset(o => o + 1) }
  // Vandaag-knop: reset kolom-offset + scroll viewport zodat 't VANDAAG-
  // markertje rond 1/4 van de zichtbare breedte staat. Eerder zette deze
  // alleen colOffset=0 maar liet ie de scrollLeft staan — dan zag je
  // alleen verandering als je toevallig ver in het verleden zat.
  function goToday() {
    setColOffset(0)
    try { window.localStorage.removeItem('planning-scroll-left') } catch {}
    try { window.localStorage.removeItem('planning-scroll-left-at') } catch {}
    requestAnimationFrame(() => {
      const el = gridRef.current
      if (!el) return
      const todayEl = el.querySelector<HTMLElement>('[data-today-marker]')
      if (!todayEl) return
      const target = Math.max(0, todayEl.offsetLeft - el.clientWidth * 0.25)
      el.scrollTo({ left: target, behavior: 'smooth' })
    })
  }

  // ─── KPIs (this week) ───────────────────────────────────────────────────────
  const kpis = useMemo(() => {
    const weekStart = getWeekStart(new Date())
    const weekEnd   = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 7); weekEnd.setHours(0,0,0,0)
    // hoursInRange gebruikt inclusieve datumgrenzen. Houd voor de KPI dus
    // de zondag als laatste dag aan, terwijl weekEnd hieronder exclusief
    // blijft voor deadlines.
    const workloadWeekEnd = new Date(weekEnd.getTime() - 1)
    let totalHours = 0, totalCap = 0, overbooked = 0, deadlinesThis = 0
    const activeIds = new Set<string>()
    const overrides = loadCategoryOverrides()
    for (const m of team) {
      if (isMemberInactive(m.id)) continue
      const cap = m.weeklyCapacity
      totalCap += cap
      let memberHours = 0
      for (const p of effectiveProjects) {
        if (!p.ownerIds.includes(m.id)) continue
        // Zelfde accepted-regel als de cellen hierboven en als Home.
        if (!countsAsAcceptedWork(p, m.id, true)) continue
        if (!p.startDate || !p.endDate) continue
        const hours = hoursInRange(p, m.id, weekStart, workloadWeekEnd, overrides[p.id])
        if (hours <= 0) continue
        memberHours += hours
        if (p.status !== 'done') activeIds.add(p.id)
      }
      memberHours = Math.round(memberHours * 10) / 10
      totalHours += memberHours
      if (memberHours > cap) overbooked += 1
    }
    // Deadlines this week
    for (const groups of Object.values(allGroups)) {
      for (const g of groups) for (const item of g.items) {
        const dl = item.deadline as string | null
        if (!dl) continue
        const t = new Date(dl).getTime()
        if (t >= weekStart.getTime() && t < weekEnd.getTime()) deadlinesThis += 1
      }
    }
    const pctUsed = totalCap > 0 ? Math.round((totalHours / totalCap) * 100) : 0
    return { totalHours: Math.round(totalHours * 10) / 10, totalCap, pctUsed, overbooked, activeProjects: activeIds.size, deadlinesThis }
  }, [team, effectiveProjects, allGroups, categoryRevision])

  // ─── "Now" indicator position ───────────────────────────────────────────────
  const nowOffset = useMemo(() => {
    const ms = Date.now()
    let acc = nameW + namePad
    for (const col of cols) {
      const start = col.rangeStart.getTime()
      const end   = col.rangeEnd.getTime() + 1
      if (ms < start) return null
      if (ms <= end) {
        // Een week-kolom (Overzicht) toont alleen ma-vr (5 dagcellen), niet
        // 7. Naieve `(ms-start)/(end-start)` zou woensdag op 2/7 ≈ 0.29
        // plaatsen, terwijl visueel 2/5 = 0.40 de juiste plek is — daardoor
        // stond de VANDAAG-streep een dag te vroeg. We detecteren een
        // weekkolom op de duur (>5 dagen) en mappen Mon-Fri lineair over de
        // hele kolombreedte. Sat/Sun snappen we naar de rechter-rand zodat
        // 't markertje in 't weekend nog ergens zinvol staat.
        const dur = end - start
        const isWeekCol = dur > 5 * 86400000
        let frac: number
        if (isWeekCol) {
          const dayIdx   = Math.floor((ms - start) / 86400000)        // 0=ma..6=zo
          const inDay    = ((ms - start) % 86400000) / 86400000
          const visible  = Math.min(dayIdx, 4)                          // ma..vr → 0..4
          const inVis    = dayIdx >= 5 ? 1 : inDay                      // weekend snapt naar einde
          frac           = (visible + inVis) / 5
        } else {
          frac = (ms - start) / dur
        }
        return acc + col.widthPx * frac
      }
      acc += col.widthPx
    }
    return null
  }, [cols, nameW, namePad])

  // todayEdge + de VANDAAG-pill zelf zijn verhuisd naar het losstaande
  // <TodayMarker> component verderop — dat trackt scrollLeft via z'n EIGEN
  // (RAF-throttled) useScrollLeftOf-hook i.p.v. via top-level state hier.
  // Reden: dit component (PlanningPage) is enorm; elke setState hier
  // (zoals het oude setTodayEdge, dat op praktisch elke scroll-tick vuurde)
  // her-rendert de HELE pagina — alle rijen, alle balken. Voor de meeste
  // balken maakt dat niet uit (die scrollen native mee, geen React-update
  // nodig), maar de VANDAAG-pill zelf hangt BUITEN de scrollende container
  // en moet dus WEL elke frame herpositioneerd worden. Als die reposition
  // moet wachten op een render van de hele pagina, loopt de pill zichtbaar
  // achter de rest van de tijdlijn aan — precies het 'vandaag-balk is traag'
  // effect. Een geïsoleerd component her-rendert alleen zichzelf.

  // Formatted current date for header subtitle
  const today = new Date()
  const todayLabel = today.toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' })
  const scaleToolbar = (
    <div role="group" aria-label="Schaal van de planning" style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', minWidth: 0 }}>
      <ScalePicker label="Balkhoogte" symbol="↕" value={rowZoomPct} display={rowZoomPct} min={70} max={180} onChange={setRowZoomPct} />
      {zoom !== 'maand' && <ScalePicker label="Kolombreedte" symbol="↔" value={virtualZoom} display={colWZoom}
        min={zoom === 'week' ? VIRTUAL_MIN : VIRTUAL_CROSS} max={zoom === 'week' ? WEEK_ZOOM_MAX : VIRTUAL_MAX}
        onChange={v => anchoredColWZoom(() => v)} />}
    </div>
  )

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>

      {hoursSelection && <WorkloadBreakdown key={`${hoursSelection.member.id}:${hoursSelection.col.key}`}
        member={hoursSelection.member} col={hoursSelection.col} anchor={hoursSelection.anchor}
        contributions={contributionsFor(hoursSelection.member.id, hoursSelection.col)}
        capacity={colCapacity(hoursSelection.member.weeklyCapacity, hoursSelection.member.id)}
        onOpenItem={project => { setHoursSelection(null); openDetail(project) }}
        onClose={() => setHoursSelection(current => current === hoursSelection ? null : current)} />}

      {!initialBoardSyncDone && (
        <div role="status" aria-live="polite" style={{ position: 'absolute', inset: 0, zIndex: 80,
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
          background: 'var(--bg-base)', color: 'var(--text-secondary)', fontSize: 14, fontWeight: 700 }}>
          <span aria-hidden style={{ width: 9, height: 9, borderRadius: '50%', background: 'var(--accent)', boxShadow: '0 0 0 5px var(--accent-light)' }} />
          Planning bijwerken…
        </div>
      )}
      {initialBoardSyncDone && unconfirmedPlanning && (
        <div role="status" style={{ padding: '7px 16px', background: 'var(--bg-surface)', color: 'var(--text-primary)', fontSize: 13 }}>
          Niet alle agenda’s zijn online bevestigd. De planning kan verouderd zijn.{' '}
          <button type="button" onClick={() => retryPlanningSync.current()} style={{ fontWeight: 700 }}>Opnieuw ophalen</button>
        </div>
      )}

      {/* ── Fixed header — bevat alleen nog de toolbar. Titel + KPIs zijn
            naar de scrollable grid verhuisd zodat ze meescrollen i.p.v.
            vaste vertical-space op te slokken. position+zIndex expliciet
            hoger dan de sticky kolomkop-rij (z=24) eronder — anders kan de
            sticky header er bij het scrollen overheen schuiven en de
            Menu-knop (en z'n dropdown-trigger) onbereikbaar maken. ── */}
      <header style={{ flexShrink: 0, position: 'relative', zIndex: 30, background: 'var(--bg-base)', padding: isMobile ? '10px 10px 0 56px' : '24px 32px 0' }}>

        {/* Title + nav — desktop only; op mobiel scrollt 't mee bovenin de
            grid (zie title-row in de scrollable area). */}
        {!isMobile && (
        <div style={{ display: 'flex', alignItems: 'center', position: 'relative', minHeight: 40, marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, zIndex: 2 }}>
            <h1 style={{ fontSize: 36, fontWeight: 900, color: 'var(--text-primary)', margin: 0, marginRight: 4, letterSpacing: '-0.04em', lineHeight: 1 }}>
              Planning
            </h1>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ ...segGroup, height: 34, alignItems: 'stretch' }}>
              {(['compact', 'large'] as ViewSize[]).map(v => (
                <button key={v} onClick={() => {
                    if (v === viewSize) return
                    const el = gridRef.current
                    if (el) {
                      const idx = colW > 0 ? Math.round(el.scrollLeft / colW) : 0
                      pendingAnchorRef.current = { colIdx: idx }
                    }
                    setViewSize(v)
                  }} style={{ ...segBtn(viewSize === v), height: 32, display: 'inline-flex', alignItems: 'center' }}>
                  {v === 'compact' ? 'Compact' : 'Standaard'}
                </button>
              ))}
            </div>
            <ZoomDropdown zoom={zoom} colWZoom={colWZoom} setZoomLevel={setZoomLevel} />
            <button onClick={() => setHideMeetings(v => !v)}
              title={hideMeetings ? 'Korte meetings tonen' : 'Korte meetings (≤2u) verbergen'}
              style={{ ...ghostBtn(hideMeetings), height: 34, display: 'inline-flex', alignItems: 'center', padding: '6px 11px' }}>
              {hideMeetings
                ? <IconEye size={13} style={{ marginRight: 5 }} />
                : <IconEyeOff size={13} style={{ marginRight: 5 }} />}
              Meetings
            </button>
            </div>
          </div>

          <div style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
            display: 'flex', alignItems: 'center', gap: 10, minHeight: 18, fontSize: 12.5,
            color: 'var(--text-muted)', whiteSpace: 'nowrap', zIndex: 1 }}>
            <span style={{ textTransform: 'capitalize' }}>{todayLabel}</span>
            <span aria-hidden style={{ width: 1, height: 12, background: 'var(--border)' }} />
            <span>
              <strong style={{ color: kpis.pctUsed > 100 ? '#C4453A' : 'var(--text-primary)', fontSize: 13, fontWeight: 800 }}>
                Deze week: {kpis.pctUsed}%
              </strong>
              <span style={{ marginLeft: 5 }}>{kpis.totalHours}/{kpis.totalCap}u</span>
            </span>
            <span aria-hidden style={{ width: 1, height: 12, background: 'var(--border)' }} />
            <span>
              <strong style={{ color: kpis.deadlinesThis > 0 ? '#a05400' : 'var(--text-primary)', fontSize: 13, fontWeight: 800 }}>{kpis.deadlinesThis}</strong>
              <span style={{ marginLeft: 4 }}>deadline{kpis.deadlinesThis === 1 ? '' : 's'}</span>
            </span>
          </div>

          <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', position: 'relative', height: 40, zIndex: 3 }}>
            <button onClick={() => setOverflowOpen(o => !o)} aria-label="Meer acties"
              style={{ ...ghostBtn(overflowOpen), padding: '9px 14px', height: 40, display: 'inline-flex', alignItems: 'center', fontSize: 15, fontWeight: 600 }}>
              <IconMore size={18} style={{ marginRight: 6 }} />Menu
            </button>
            {overflowOpen && (
              <>
                <div onClick={() => setOverflowOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 100 }} />
                <div style={{
                  position: 'absolute', top: '100%', right: 0, marginTop: 6, zIndex: 101,
                  background: 'var(--bg-card)', border: '1px solid var(--border)',
                  borderRadius: 8, padding: 4, minWidth: 220,
                  boxShadow: '0 14px 40px rgba(0,0,0,0.25)',
                  display: 'flex', flexDirection: 'column', gap: 2,
                }}>
                  <button onClick={() => { setOverflowOpen(false); setNewItemOpen(true) }} style={{ ...overflowItemStyle, fontWeight: 700 }}><span style={{ width: 14, textAlign: 'center' }}>+</span> Nieuw item</button>
                  <div style={{ height: 1, background: 'var(--border-light)', margin: '3px 6px' }} />
                  <button onClick={() => { setOverflowOpen(false); setPeopleOpen(true) }} style={overflowItemStyle}><IconUsers size={14} /> Mensen &amp; capaciteit{filterMembers.size > 0 ? ` · ${filterMembers.size}` : ''}</button>
                  <button onClick={() => { setOverflowOpen(false); setPeopleOpen(true); setNewTeamGroupName('Nieuw team') }} style={overflowItemStyle}><span style={{ width: 14, textAlign: 'center' }}>＋</span> Team toevoegen</button>
                  <button onClick={() => { setOverflowOpen(false); setAgendasOpen(true) }} style={overflowItemStyle}><IconBoard size={14} /> Agenda&apos;s</button>
                  <button onClick={() => { setOverflowOpen(false); setEditOrder(o => !o) }} style={overflowItemStyle}><IconSort size={14} /> {editOrder ? 'Stop met sorteren' : 'Teamleden sorteren'}</button>
                  <div style={{ height: 1, background: 'var(--border-light)', margin: '3px 6px' }} />
                  <button onClick={() => { setOverflowOpen(false); downloadIcs(projects) }} style={overflowItemStyle}><IconDownload size={14} /> Exporteer als iCal</button>
                  <button onClick={() => { setOverflowOpen(false); setShareOpen(true) }} style={overflowItemStyle}><IconShare size={14} /> Deelbare link maken</button>
                  <button onClick={() => { setOverflowOpen(false); setShiftOpen(true) }} style={overflowItemStyle}><IconRange size={14} /> Verschuif projecten</button>
                </div>
              </>
            )}
          </div>
        </div>
        )}

        {/* Toolbar */}
        <div style={{ display: isMobile ? 'flex' : 'none', alignItems: 'center', gap: 4, flexWrap: 'nowrap', marginBottom: 6 }}>
          {/* Overzicht en Week zijn samengesmolten in één continue zoom:
              de kolom-breedte-slider stuurt zowel kolommen als zoom-niveau.
              Voorbij de bovengrens van de week-zoom-slider klapt 'ie auto-
              matisch om naar dag-zoom (Week-view), en andersom. Geen
              segmented buttons meer voor 'Overzicht'/'Week'. */}

          {/* Mobile: kolombreedte-slider naast de zoom-knoppen. Op desktop
              zit deze nog in de name-kolom-header. */}
          {isMobile && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2,
              background: 'var(--bg-card)', border: '1px solid var(--border-light)',
              borderRadius: 8, paddingLeft: 2, paddingRight: 2 }}>
              <button onClick={() => anchoredColWZoom(z => z - 10)}
                title="Smaller" aria-label="Smaller"
                style={{ background: 'transparent', border: 'none', cursor: 'pointer',
                  color: 'var(--text-secondary)', fontSize: 14, fontWeight: 700,
                  padding: '6px', lineHeight: 1 }}>−</button>
              <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
                <input type="range"
                  min={zoom === 'week' ? VIRTUAL_MIN : VIRTUAL_CROSS}
                  max={zoom === 'week' ? WEEK_ZOOM_MAX : VIRTUAL_MAX}
                  step={5}
                  value={virtualZoom} onChange={e => anchoredColWZoom(() => parseInt(e.target.value))}
                  title={`Zoom ${zoom === 'week' ? 'Overzicht' : 'Week-view'} · kolom ${colWZoom}%`}
                  style={{ width: 70, accentColor: 'var(--accent)' }} />
              </div>
              <span style={{
                fontSize: 9.5, fontWeight: 700, color: 'var(--text-muted)',
                textTransform: 'uppercase', letterSpacing: '0.06em',
                padding: '2px 4px', borderRadius: 999,
                background: 'var(--bg-card)', border: '1px solid var(--border-light)',
                marginLeft: 2,
              }}>
                {zoom === 'dag' ? 'Week' : 'Overz.'}
              </span>
              <button onClick={() => anchoredColWZoom(z => z + 10)}
                title="Breder" aria-label="Breder"
                style={{ background: 'transparent', border: 'none', cursor: 'pointer',
                  color: 'var(--text-secondary)', fontSize: 14, fontWeight: 700,
                  padding: '6px', lineHeight: 1 }}>+</button>
            </div>
          )}

          {/* Mobile: nav + overflow */}
          {isMobile ? (
            <>
              <div style={{ ...segGroup, marginLeft: 'auto' }}>
                <button onClick={stepBack} style={segBtn(false)}><IconChevronLeft size={14} /></button>
                <button onClick={stepForward} style={segBtn(false)}><IconChevronRight size={14} /></button>
              </div>
              <button onClick={() => setOverflowOpen(true)} aria-label="Meer acties"
                style={{ ...ghostBtn(false), padding: '6px 8px' }}>
                <IconMore size={18} />
              </button>
            </>
          ) : null}
        </div>

        {/* Mobile-only KPI bar: weggehaald — KPIs staan nu inline naast
            de titel zodat de header max 2 regels gebruikt. */}
      </header>

      {/* ── Mobile overflow menu ── */}
      {isMobile && overflowOpen && (
        <Popup title="Acties" onClose={() => setOverflowOpen(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {[
              { icon: IconUsers,     label: filterMembers.size > 0 ? `Mensen & capaciteit · ${filterMembers.size}` : 'Mensen & capaciteit', active: filterMembers.size > 0, onClick: () => { setOverflowOpen(false); setPeopleOpen(true) } },
              { icon: IconBoard,     label: "Agenda's", active: hiddenAgendas.length > 0, onClick: () => { setOverflowOpen(false); setAgendasOpen(true) } },
              { icon: IconRange,     label: 'Verschuif projecten',        active: false, onClick: () => { setOverflowOpen(false); setShiftOpen(true) } },
              { icon: IconDownload,  label: 'Exporteer als iCal',         active: false, onClick: () => { setOverflowOpen(false); downloadIcs(projects) } },
              { icon: IconShare,     label: 'Deelbare link maken',        active: false, onClick: () => { setOverflowOpen(false); setShareOpen(true) } },
              { icon: IconSort,      label: editOrder ? 'Stop sorteren'   : 'Sorteer teamleden', active: editOrder, onClick: () => { setOverflowOpen(false); setEditOrder(o => !o) } },
            ].map(({ icon: Ic, label, active, onClick }) => (
              <button key={label} onClick={onClick}
                style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 12px', borderRadius: 8,
                  border: '1px solid transparent',
                  background: active ? 'var(--accent-light)' : 'var(--bg-hover)',
                  color: active ? 'var(--accent)' : 'var(--text-primary)',
                  cursor: 'pointer', fontSize: 14, fontWeight: 500, textAlign: 'left' }}>
                <Ic size={18} />{label}
              </button>
            ))}
          </div>
        </Popup>
      )}

      {/* ── Agenda's popup ── */}
      {agendasOpen && (
        <Popup title="Agenda's" onClose={() => setAgendasOpen(false)}>
          <p style={{ marginTop: 0, fontSize: 12, color: 'var(--text-muted)' }}>Kies welke agenda’s meetellen in de planning en werkdruk.</p>
          {/* BOARD_COLORS is een Proxy zonder enumeratie — gebruik
              BOARD_NAMES (registry-driven lijst) zodat alle borden
              daadwerkelijk zichtbaar zijn. */}
          {BOARD_NAMES.map(b => (
            <label key={b} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', cursor: 'pointer', borderBottom: '1px solid var(--border-light)' }}>
              <input type="checkbox" checked={!hiddenAgendas.includes(b)} onChange={() => toggleAgenda(b)}
                style={{ width: 18, height: 18, accentColor: 'var(--accent)', cursor: 'pointer' }} />
              <span style={{ width: 14, height: 14, borderRadius: 3, background: BOARD_COLORS[b], flexShrink: 0 }} />
              <span style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 500, textTransform: 'capitalize' }}>
                {BOARD_CONFIGS[b]?.name ?? b}
              </span>
            </label>
          ))}
        </Popup>
      )}

      {/* ── Share popup ── */}
      {shareOpen && (
        <Popup title="Deelbare read-only links" onClose={() => setShareOpen(false)}>
          <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 0, marginBottom: 12 }}>
            Deel een agenda met klanten of partners. Geen login nodig om te bekijken.
          </p>
          {Object.entries(BOARD_COLORS).map(([b, c]) => {
            const groups = allGroups[b] ?? []
            const selected = shareGroupSelection[b] ?? groups.map(group => group.id)
            const groupQuery = selected.length > 0 && selected.length < groups.length ? `?groups=${encodeURIComponent(selected.join(','))}` : ''
            const url = typeof window !== 'undefined' ? `${window.location.origin}/share/${b}${groupQuery}` : `/share/${b}${groupQuery}`
            const copied = copiedBoard === b
            return (
              <div key={b} style={{ padding: '10px 0', borderBottom: '1px solid var(--border-light)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ width: 12, height: 12, borderRadius: 3, background: c, flexShrink: 0 }} />
                <span style={{ fontSize: 13, color: 'var(--text-primary)', fontWeight: 600, textTransform: 'capitalize', minWidth: 80 }}>{b}</span>
                <input readOnly value={url}
                  onClick={e => e.currentTarget.select()}
                  style={{ flex: 1, minWidth: 0, background: 'var(--bg-hover)', border: '1px solid var(--border-light)', borderRadius: 6, padding: '5px 8px', color: 'var(--text-secondary)', fontSize: 11, outline: 'none', fontFamily: 'monospace' }} />
                <button onClick={async () => {
                    try { await navigator.clipboard.writeText(url); setCopiedBoard(b); setTimeout(() => setCopiedBoard(null), 1500) } catch {}
                  }}
                  style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border-light)',
                    background: copied ? 'var(--accent-light)' : 'var(--bg-card)',
                    color: copied ? 'var(--accent)' : 'var(--text-secondary)',
                    fontSize: 11, fontWeight: 600, cursor: 'pointer', flexShrink: 0 }}>
                  {copied ? '✓ Gekopieerd' : 'Kopieer'}
                </button>
                <a href={url} target="_blank" rel="noopener noreferrer"
                  style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border-light)',
                    background: 'var(--bg-card)', color: 'var(--text-secondary)',
                    fontSize: 11, fontWeight: 600, textDecoration: 'none', flexShrink: 0 }}>
                  Open
                </a>
              </div>
              {groups.length > 1 && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0 0 22px' }}>
                {groups.map(group => {
                  const checked = selected.includes(group.id)
                  return <label key={group.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 7px', borderRadius: 999, background: checked ? 'var(--accent-light)' : 'var(--bg-hover)', color: checked ? 'var(--accent)' : 'var(--text-muted)', fontSize: 11, cursor: 'pointer' }}>
                    <input type="checkbox" checked={checked} onChange={() => setShareGroupSelection(previous => {
                      const current = previous[b] ?? groups.map(item => item.id)
                      const next = current.includes(group.id) ? current.filter(id => id !== group.id) : [...current, group.id]
                      return { ...previous, [b]: next }
                    })} style={{ accentColor: 'var(--accent)' }} />
                    {group.name}
                  </label>
                })}
              </div>}
              </div>
            )
          })}
        </Popup>
      )}

      {/* ── Mass-shift popup ── */}
      {shiftOpen && (
        <Popup title="Verschuif projecten" onClose={() => setShiftOpen(false)}>
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>Aantal dagen</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {[-7, -1, 1, 7, 14].map(d => (
                <button key={d} onClick={() => setShiftDays(d)}
                  style={{ padding: '6px 12px', borderRadius: 7,
                    border: `1px solid ${shiftDays === d ? 'var(--accent)' : 'var(--border-light)'}`,
                    background: shiftDays === d ? 'var(--accent-light)' : 'var(--bg-card)',
                    color: shiftDays === d ? 'var(--accent)' : 'var(--text-secondary)',
                    fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  {d > 0 ? `+${d}` : d}
                </button>
              ))}
              <input type="number" value={shiftDays}
                onChange={e => setShiftDays(parseInt(e.target.value) || 0)}
                style={{ width: 70, background: 'var(--bg-hover)', border: '1px solid var(--border-light)', borderRadius: 6, padding: '5px 8px', color: 'var(--text-primary)', fontSize: 13, outline: 'none' }} />
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>dagen</span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 14, marginBottom: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Projecten ({shiftPicked.size})</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setShiftPicked(new Set(projects.filter(p => p.startDate && p.endDate).map(p => p.id)))}
                style={{ background: 'none', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 12, fontWeight: 700, padding: 0, textDecoration: 'underline' }}>Alles</button>
              <button onClick={() => setShiftPicked(new Set())}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12, fontWeight: 600, padding: 0 }}>Wis</button>
            </div>
          </div>

          <input value={shiftFilter} onChange={e => setShiftFilter(e.target.value)}
            placeholder="Zoek project…"
            style={{ width: '100%', background: 'var(--bg-hover)', border: '1px solid var(--border-light)', borderRadius: 6, padding: '6px 10px', color: 'var(--text-primary)', fontSize: 13, outline: 'none', marginBottom: 8, boxSizing: 'border-box' }} />

          <div style={{ maxHeight: 280, overflowY: 'auto', border: '1px solid var(--border-light)', borderRadius: 8 }}>
            {projects
              .filter(p => p.startDate && p.endDate)
              .filter(p => !shiftFilter || p.name.toLowerCase().includes(shiftFilter.toLowerCase()))
              .map(p => {
                const checked = shiftPicked.has(p.id)
                return (
                  <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '7px 10px', cursor: 'pointer', borderBottom: '1px solid var(--border-light)' }}>
                    <input type="checkbox" checked={checked}
                      onChange={() => setShiftPicked(prev => {
                        const next = new Set(prev)
                        if (next.has(p.id)) next.delete(p.id); else next.add(p.id)
                        return next
                      })}
                      style={{ accentColor: 'var(--accent)', flexShrink: 0 }} />
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: BOARD_COLORS[p.board] ?? '#888', flexShrink: 0 }} />
                    <span style={{ flex: 1, fontSize: 13, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{p.board}</span>
                  </label>
                )
              })}
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
            <button onClick={() => setShiftOpen(false)} style={cancelBtn}>Annuleer</button>
            <button onClick={applyShift} disabled={shiftPicked.size === 0 || shiftDays === 0}
              style={{ ...cancelBtn,
                background: shiftPicked.size > 0 && shiftDays !== 0 ? 'var(--accent)' : 'var(--bg-hover)',
                color: shiftPicked.size > 0 && shiftDays !== 0 ? '#fff' : 'var(--text-muted)',
                border: 'none', fontWeight: 700,
                cursor: shiftPicked.size > 0 && shiftDays !== 0 ? 'pointer' : 'not-allowed' }}>
              Verschuif {shiftPicked.size} project(en)
            </button>
          </div>
        </Popup>
      )}

      {/* ── Mensen filter popup ── */}
      {peopleOpen && (() => {
        // YOKO_IDS-check loopt nu via isYokoCrew (team_members.kind),
        // met fallback op de hardcoded set voor leden die nog geen kind
        // hebben in de DB.
        const groupedIds   = new Set(teamGroups.flatMap(group => group.memberIds))
        const yokoTeam     = team.filter(m => isYokoCrew(m.id) && !isMemberInactive(m.id) && !groupedIds.has(m.id))
        const unassigned   = team.filter(m => m.id === 'unassigned')
        const inactiveTeam = team.filter(m => isMemberInactive(m.id))
        const freelancers  = team.filter(m => !isYokoCrew(m.id) && m.id !== 'unassigned' && !isMemberInactive(m.id) && !groupedIds.has(m.id))
        const peopleYokoTarget: PlanningTeamDropTarget = { key: 'people-base-yoko', groupId: null, label: 'Studio Yoko', baseKind: 'yoko' }
        const peopleFreelanceTarget: PlanningTeamDropTarget = { key: 'people-base-freelance', groupId: null, label: 'Freelancers', baseKind: 'freelancer' }
        const peopleInactiveTarget: PlanningTeamDropTarget = { key: 'people-base-inactive', groupId: null, label: 'Inactief team', inactive: true }
        function toggle(id: string) {
          setFilterMembers(prev => {
            const next = new Set(prev)
            // First interaction met lege set = start met alleen Yoko-crew aan
            // (rust voor het oog; voeg vanaf daar handmatig freelancers toe).
            if (next.size === 0) { yokoTeam.forEach(t => next.add(t.id)); unassigned.forEach(t => next.add(t.id)) }
            if (next.has(id)) next.delete(id); else next.add(id)
            // Alles geselecteerd? Behandel als 'geen filter'.
            if (next.size === team.length) return new Set()
            return next
          })
        }
        const row = (m: TeamMember) => {
          const checked = filterMembers.size === 0 ? (isYokoCrew(m.id) && !isMemberInactive(m.id)) || m.id === 'unassigned' : filterMembers.has(m.id)
          return (
            <div key={m.id}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border-light)' }}>
              {m.id !== 'unassigned' ? planningTeamDragHandle(m) : <span style={{ width: 22, flexShrink: 0 }} />}
              <input type="checkbox" checked={checked} onChange={() => toggle(m.id)}
                style={{ width: 18, height: 18, accentColor: m.color, cursor: 'pointer', flexShrink: 0 }} />
              <MemberAvatar member={m} size={30} />
              <span style={{ flex: 1, fontSize: 14, color: 'var(--text-primary)', fontWeight: 500 }}>{m.name}</span>
              {m.id !== 'unassigned' && <select
                value={(() => {
                  const group = teamGroups.find(candidate => candidate.memberIds.includes(m.id))
                  if (group) return `group:${group.id}`
                  if (isMemberInactive(m.id)) return 'base:inactive'
                  return isYokoCrew(m.id) ? 'base:yoko' : 'base:freelance'
                })()}
                onChange={e => {
                  const value = e.target.value
                  const target = value === 'base:yoko' ? peopleYokoTarget
                    : value === 'base:freelance' ? peopleFreelanceTarget
                    : value === 'base:inactive' ? peopleInactiveTarget
                    : (() => {
                        const groupId = value.replace(/^group:/, '')
                        const group = teamGroups.find(candidate => candidate.id === groupId)
                        return { key: `people-select-${groupId}`, groupId, label: group?.name ?? 'team' }
                      })()
                  void movePlanningTeamMember(m.id, target)
                }}
                aria-label={`Team van ${m.name}`}
                style={{ width: 132, background: 'var(--bg-hover)', border: '1px solid var(--border)', borderRadius: 6, padding: '5px 6px', color: 'var(--text-secondary)', fontSize: 11 }}>
                <option value="base:yoko">Studio Yoko</option>
                <option value="base:freelance">Freelancers</option>
                <option value="base:inactive">Inactief team</option>
                {teamGroups.map(group => <option key={group.id} value={`group:${group.id}`}>{group.name}</option>)}
              </select>}
              <input type="number" value={m.weeklyCapacity} min={0} step={1}
                aria-label={`Capaciteit ${m.name} in uren per week`}
                onChange={e => updateCapacity(m.id, Math.max(0, parseInt(e.target.value) || 0))}
                style={{ width: 58, background: 'var(--bg-hover)', border: '1px solid var(--border)', borderRadius: 6, padding: '5px 7px', color: 'var(--text-primary)', fontSize: 13, outline: 'none', textAlign: 'right' }} />
              <span style={{ width: 24, fontSize: 11, color: 'var(--text-muted)' }}>u/w</span>
            </div>
          )
        }
        // Dezelfde pijltjes voor een eigen team en voor een vast blok:
        // alles staat in één volgorde, dus ze doen precies hetzelfde.
        const sectieKnoppen = (sectionId: string) => ([-1, 1] as const).map(richting => {
          const kan = canMoveTeamGroup(sectionId, richting)
          return (
            <button key={richting} onClick={() => {
                if (!kan) return
                // Een mislukte opslag mag niet lijken op 'er gebeurt niets':
                // dan klik je tien keer en verandert er nooit iets.
                void moveTeamGroup(sectionId, richting).then(reden => {
                  if (reden) showToast(reden)
                })
              }}
              disabled={!kan}
              title={kan
                ? (richting === -1 ? 'Omhoog' : 'Omlaag')
                : (richting === -1 ? 'Staat al bovenaan' : 'Staat al onderaan')}
              style={{ border: 0, background: 'transparent', cursor: kan ? 'pointer' : 'default',
                color: kan ? 'var(--text-muted)' : 'var(--border-strong)', opacity: kan ? 1 : 0.6 }}>
              {richting === -1 ? '↑' : '↓'}
            </button>
          )
        })
        const groupZone = (group: typeof teamGroups[number]) => {
          const members = group.memberIds.map(id => team.find(member => member.id === id)).filter((member): member is TeamMember => !!member)
          const dropTarget = { key: `people-group-${group.id}`, groupId: group.id, label: group.name }
          return (
            <div key={group.id} {...planningTeamDropProps(dropTarget)}
              style={{ marginTop: 12, padding: '8px 10px 4px', border: '1px dashed var(--border-strong)', borderRadius: 10,
                background: teamDropTargetKey === dropTarget.key ? 'var(--accent-light)' : 'var(--overlay-faint)',
                outline: teamDropTargetKey === dropTarget.key ? '2px solid var(--accent)' : '2px solid transparent', outlineOffset: 2 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 2 }}>
                <span style={{ width: 9, height: 9, borderRadius: '50%', background: group.color, flexShrink: 0 }} />
                <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>{group.name}</span>
                <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-muted)' }}>{teamDropTargetKey === dropTarget.key ? 'Laat los' : members.length}</span>
                {sectieKnoppen(group.id)}
              </div>
              {members.length > 0 ? members.map(row) : (
                <div style={{ padding: '10px 2px', fontSize: 12, color: 'var(--text-muted)' }}>Sleep mensen hierheen</div>
              )}
            </div>
          )
        }
        return (
          <Popup title="Mensen & capaciteit" width={680} onClose={() => setPeopleOpen(false)}>
            <div style={{ padding: '10px 12px', marginBottom: 10, borderRadius: 10, background: 'var(--accent-light)', border: '1px solid color-mix(in srgb, var(--accent) 35%, var(--border))' }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text-primary)' }}>Teams beheren</div>
              <div style={{ marginTop: 3, fontSize: 11.5, lineHeight: 1.4, color: 'var(--text-muted)' }}>Maak hieronder een team en sleep mensen daarna naar die groep. De indeling wordt overal in TEAM gebruikt.</div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {filterMembers.size === 0 ? 'Alleen Studio Yoko zichtbaar (standaard)' : `${filterMembers.size} geselecteerd`} · pas rechts de uren per week aan
              </span>
              {filterMembers.size > 0 && (
                <button onClick={() => setFilterMembers(new Set())}
                  style={{ background: 'none', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 12, fontWeight: 700, padding: 0, textDecoration: 'underline' }}>
                  Reset
                </button>
              )}
            </div>
            {/* Eén lijst, één volgorde. Studio Yoko, Freelancers en
                Inactief team zijn geen vaste blokken meer maar secties in
                dezelfde rij als je eigen teams, dus je kunt ze allemaal met
                de pijltjes verplaatsen. Eerder stonden de eigen teams altijd
                tussen Studio Yoko en Freelancers geklemd — met één team viel
                er dus niets te verschuiven. */}
            {teamSections.map(section => {
              if (!isBaseSectionId(section.id)) {
                const custom = teamGroups.find(group => group.id === section.id)
                return custom ? groupZone(custom) : null
              }
              const basis = section.id === '__yoko__'
                ? { leden: yokoTeam, target: peopleYokoTarget, leeg: 'Sleep hierheen om uit een groep te halen', dicht: false }
                : section.id === '__freelance__'
                  ? { leden: freelancers, target: peopleFreelanceTarget, leeg: 'Niemand met werk in de afgelopen of komende drie weken', dicht: true }
                  : section.id === '__inactive__'
                    ? { leden: inactiveTeam, target: peopleInactiveTarget, leeg: 'Geen inactieve teamleden', dicht: true }
                    // Overig is geen groep waar je iemand heen sleept — het
                    // is wat er overblijft. Vandaar geen drop-zone, maar wel
                    // de pijltjes: hij stond altijd onderaan vastgepind.
                    : { leden: unassigned, target: null, leeg: '', dicht: false }
              // Leeg en niet te vullen: dan is een kop zonder rijen alleen ruis.
              if (section.id === '__overig__' && basis.leden.length === 0) return null
              const actief = basis.target !== null && teamDropTargetKey === basis.target.key
              // Freelancers en Inactief team blijven dicht tot je ze opent:
              // dat kunnen tientallen mensen zijn en dan is het venster niet
              // meer te overzien. Studio Yoko staat altijd open.
              const open = !basis.dicht || openPeopleSections.has(section.id)
              return (
                <div key={section.id} {...(basis.target ? planningTeamDropProps(basis.target) : {})}
                  style={{ marginTop: 12, borderRadius: 8,
                    background: actief ? 'var(--accent-light)' : 'transparent',
                    outline: actief ? '2px solid var(--accent)' : '2px solid transparent', outlineOffset: 2,
                    borderTop: '1px solid var(--border-light)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8,
                    fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase',
                    letterSpacing: '0.07em', padding: '8px 0' }}>
                    {basis.dicht ? (
                      <button onClick={() => setOpenPeopleSections(prev => {
                          const next = new Set(prev)
                          if (next.has(section.id)) next.delete(section.id); else next.add(section.id)
                          return next
                        })}
                        aria-expanded={open}
                        style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0,
                          font: 'inherit', color: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit' }}>
                        {open ? '▾' : '▸'} {section.name} ({basis.leden.length})
                      </button>
                    ) : <span>{section.name}</span>}
                    {actief && <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--accent)', textTransform: 'none', letterSpacing: 'normal' }}>Laat los</span>}
                    <span style={{ marginLeft: 'auto', display: 'flex', gap: 2 }}>{sectieKnoppen(section.id)}</span>
                  </div>
                  {open && (basis.leden.length > 0
                    ? basis.leden.map(row)
                    : <div style={{ padding: '10px 0', fontSize: 12, color: 'var(--text-muted)' }}>{basis.leeg}</div>)}
                </div>
              )
            })}
            <form onSubmit={e => {
              e.preventDefault()
              const name = newTeamGroupName.trim()
              if (!name) return
              void createTeamGroup(name).then(group => {
                if (group) {
                  setNewTeamGroupName('')
                  showToast(`Groep ${group.name} aangemaakt.`)
                }
              })
            }} style={{ display: 'flex', gap: 8, marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border-light)' }}>
              <input value={newTeamGroupName} onChange={e => setNewTeamGroupName(e.target.value)} placeholder="Nieuwe groep, bv. Editors"
                style={{ flex: 1, minWidth: 0, background: 'var(--bg-hover)', border: '1px solid var(--border)', borderRadius: 7, padding: '7px 9px', color: 'var(--text-primary)', fontSize: 13, outline: 'none' }} />
              <button type="submit" disabled={!newTeamGroupName.trim()}
                style={{ border: 'none', borderRadius: 7, padding: '7px 11px', background: 'var(--accent)', color: '#171717', fontWeight: 800, cursor: newTeamGroupName.trim() ? 'pointer' : 'default', opacity: newTeamGroupName.trim() ? 1 : 0.45 }}>
                + Groep
              </button>
            </form>
          </Popup>
        )
      })()}

      {/* ── Grid — only this scrolls (both axes) ── */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
      <TodayMarker gridRef={gridRef} nowOffset={nowOffset} nameW={nameW} namePad={namePad} zoom={zoom} cols={cols} goToday={goToday} />
      <div ref={gridRef} data-testid="planning-grid-scroll" onMouseDown={onGridMouseDown}
        onWheel={(ev) => {
          // Cmd/Ctrl + wheel → verticale zoom (bar-hoogte). Trackpad-pinch
          // op macOS stuurt 'n wheel-event met ctrlKey=true, dus pinch
          // zoomt ook in. Anders gewoon scrollen.
          if (!(ev.ctrlKey || ev.metaKey)) return
          ev.preventDefault()
          const delta = ev.deltaY > 0 ? -5 : 5
          setRowZoomPct(p => Math.max(70, Math.min(180, p + delta)))
        }}
        style={{ height: '100%', overflow: 'auto', minHeight: 0, cursor: isDragScrolling ? 'grabbing' : 'grab', userSelect: isDragScrolling ? 'none' : 'auto' }}>
        <div style={{ minWidth: totalWidth, position: 'relative' }}>

          {/* Voorbije weken blijven zichtbaar, maar staan visueel een stap
              terug. De overlay raakt alleen het tijddeel; namen en teams
              links blijven volledig leesbaar en alle interactie blijft vrij. */}
          {cols.map((col, index) => col.isPast ? (
            <div key={`past-week-${col.key}`} aria-hidden style={{
              position: 'absolute',
              left: nameW + namePad + cols.slice(0, index).reduce((sum, entry) => sum + entry.widthPx, 0),
              top: 0, bottom: 0, width: col.widthPx,
              background: 'color-mix(in srgb, var(--bg-base) 25%, transparent)',
              pointerEvents: 'none', zIndex: 18,
            }} />
          ) : null)}

          {/* Mobile title-rij — staat IN de scrollable area zodat 'ie
              meescrolt en geen vaste verticale ruimte opslokt boven de
              tijdlijn. position:sticky left zodat-ie blijft hangen bij
              horizontaal scrollen door de tijdlijn. */}
          {isMobile && (
            <div style={{
              position: 'sticky', left: 0, width: 'max-content', zIndex: 4,
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '6px 14px 4px',
            }}>
              <h1 style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)', margin: 0, letterSpacing: '0.05em', lineHeight: 1, textTransform: 'uppercase' }}>
                Planning
              </h1>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-secondary)' }}>
                <span>
                  <strong style={{ color: kpis.pctUsed > 100 ? '#C4453A' : 'var(--text-primary)', fontSize: 12, fontWeight: 800 }}>{kpis.pctUsed}%</strong>
                  <span style={{ marginLeft: 4, color: 'var(--text-muted)' }}>{kpis.totalHours}/{kpis.totalCap}u</span>
                </span>
                <span style={{ width: 1, height: 12, background: 'var(--border)' }} />
                <span>
                  <strong style={{ color: kpis.deadlinesThis > 0 ? '#a05400' : 'var(--text-primary)', fontSize: 12, fontWeight: 800 }}>{kpis.deadlinesThis}</strong>
                  <span style={{ marginLeft: 4, color: 'var(--text-muted)' }}>deadl.</span>
                </span>
              </div>
            </div>
          )}

          {/* Onzichtbaar geometrie-anker voor zoom en Naar vandaag. De
              zichtbare lijn wordt precies één keer door TodayMarker getekend. */}
          {nowOffset !== null && (
            <div data-today-marker aria-hidden style={{
              position: 'absolute', left: nowOffset, top: 0,
              width: 0, height: 1, pointerEvents: 'none', opacity: 0,
            }} />
          )}

          {/* Month grouping row (only for week/day zoom) — sticky-left bevat
              de complete zoom-toolbar (vertical pill + Alles + h-slider
              stacked) zodat 't visueel één blok is. De col-header-rij
              eronder houdt een lege sticky-left cell aan voor de border.
              Beide header-rijen staan boven de sticky persoonscellen (z=20),
              anders bedekken namen zoals Menno de toolbar bij verticaal scrollen. */}
          {monthGroups && (
            <div style={{ display: 'flex', position: 'sticky', top: 0, zIndex: 25, background: stickyBg, alignItems: 'stretch' }}>
              <div style={{ width: nameW + namePad, flexShrink: 0, position: 'sticky', left: 0, zIndex: 22, background: stickyBg, display: 'flex', alignItems: 'stretch', padding: '2px 6px 0 4px', gap: 4 }}>
                {!isMobile && scaleToolbar}
              </div>
              {monthGroups.map(({ label, widthPx }) => (
                <div key={label} style={{ width: widthPx, flexShrink: 0, padding: '5px 12px', fontSize: 10.5, fontWeight: 600,
                  color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em',
                  borderLeft: '1px solid var(--border-light)', background: stickyBg,
                  alignSelf: 'flex-start' }}>
                  {label}
                </div>
              ))}
            </div>
          )}

          {zoom === 'week' && <>
            <div aria-hidden style={{ position: 'absolute', inset: `0 0 0 ${nameW + namePad}px`, pointerEvents: 'none',
              zIndex: 19, clipPath: 'inset(0 0 0 var(--planner-scroll-left, 0px))' }}>
              {weekMonths.slice(1).map(month => <span key={month.key} data-month-boundary={month.key}
                style={{ position: 'absolute', top: 0, bottom: 0, left: month.start, width: 2,
                  background: 'color-mix(in srgb, var(--text-secondary) 55%, transparent)' }} />)}
            </div>
            <div aria-label="Maanden" data-testid="planning-month-ruler" style={{ position: 'sticky', top: 0, height: MONTH_RULER_H,
              zIndex: 25, background: stickyBg, overflow: 'clip', pointerEvents: 'none', borderBottom: '1px solid var(--border-light)' }}>
              {weekMonths.map(month => {
                const start = Math.max(month.start, visibleGridRange.start)
                const end = Math.min(month.end, visibleGridRange.end - nameW - namePad)
                if (end - start < 90) return null
                return <span key={month.key} data-month-label={month.key} style={{ position: 'absolute', left: nameW + namePad + start, width: end - start,
                  textAlign: 'center', lineHeight: `${MONTH_RULER_H}px`, fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)',
                  whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{month.label}</span>
              })}
              {weekMonths.slice(1).filter(month => month.start >= visibleGridRange.start && month.start < visibleGridRange.end - nameW - namePad).map(month =>
                <span key={month.key} aria-hidden style={{ position: 'absolute', left: nameW + namePad + month.start, bottom: 0,
                  width: 2, height: 8, background: 'var(--border-strong)' }} />)}
            </div>
          </>}
          {/* Column header row */}
          <div style={{ display: 'flex', position: 'sticky', top: monthGroups ? (isMobile ? 30 : 36) : zoom === 'week' ? MONTH_RULER_H : 0, zIndex: 24, background: stickyBg, borderBottom: '1px solid var(--border-strong)' }}>
            <div style={{ width: nameW + namePad, flexShrink: 0, position: 'sticky', left: 0, zIndex: 21, background: stickyBg, borderRight: '1px solid var(--border-strong)', display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 4, paddingLeft: monthGroups && !isMobile ? 40 : 4, paddingRight: 8, paddingTop: 0, paddingBottom: 4 }}>
              {!isMobile && (
                <div onMouseDown={startNameColResize}
                  onDoubleClick={() => setNameColW(NAME_W)}
                  title="Sleep om de namenkolom breder of smaller te maken (dubbelklik = standaard)"
                  style={{ position: 'absolute', top: 0, right: -3, width: 7, height: '100%',
                    cursor: 'col-resize', zIndex: 25 }} />
              )}
              {!isMobile && !monthGroups && scaleToolbar}
            </div>
            {cols.map(col => {
              const dow = zoom === 'dag' ? col.rangeStart.getDay() : -1
              const weekend = dow === 0 || dow === 6
              const headerBg = col.isCurrent ? 'var(--accent-light)' : weekend ? 'var(--weekend-bg)' : stickyBg
              const isWeekStart = zoom === 'dag' && dow === 1
              return (
              <div key={col.key} style={{ width: col.widthPx, flexShrink: 0, padding: zoom === 'week' ? '6px 2px' : '8px 2px', textAlign: 'center',
                borderLeft: isWeekStart ? '3px solid var(--text-muted)' : '1px solid var(--border-strong)',
                background: headerBg, opacity: col.isPast ? 0.75 : 1 }}>
                {zoom === 'week' ? (
                  <>
                    <div style={{ fontSize: 10.5, fontWeight: col.isCurrent ? 700 : 600,
                      color: col.isCurrent ? 'var(--text-primary)' : 'var(--text-muted)',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', letterSpacing: '0.02em' }}>
                      {col.label2} <span style={{ opacity: 0.8 }}>({col.label1})</span>
                    </div>
                    {/* Weekdag-rijtje hoort uitsluitend hier, boven de weken —
                        dit is de kolomkop-rij, los van (en boven) de 'Team
                        Yoko'-sectiebalk verderop in de lijst. */}
                    <div style={{ display: 'flex', justifyContent: 'space-around', marginTop: 3, fontSize: 8.5, fontWeight: 600, color: col.isCurrent ? 'var(--text-secondary)' : 'var(--text-muted)', letterSpacing: '0.04em' }}>
                      <span>ma</span><span>di</span><span>wo</span><span>do</span><span>vr</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ fontSize: zoom === 'dag' ? 10 : 11.5, fontWeight: col.isCurrent ? 700 : 600, color: col.isCurrent ? 'var(--text-primary)' : weekend ? 'var(--text-muted)' : 'var(--text-muted)', textTransform: 'uppercase', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', letterSpacing: '0.06em' }}>{col.label1}</div>
                    <div style={{ fontSize: zoom === 'dag' ? 14 : 9.5, fontWeight: zoom === 'dag' ? (col.isCurrent ? 700 : 600) : 500, color: col.isCurrent ? 'var(--text-primary)' : zoom === 'dag' ? (weekend ? 'var(--text-muted)' : 'var(--text-primary)') : 'var(--text-muted)', marginTop: 2, letterSpacing: '0.02em' }}>{col.label2}</div>
                  </>
                )}
              </div>
              )
            })}
          </div>

          {/* Week-zoom (zoom === 'dag'): per-persoon Google Calendar-stijl
              week-grid. Yoko-crew bovenaan (jij eerst), freelancers in een
              eigen inklapbaar blok. Iedere persoon-sectie is op zichzelf
              uit/in te klappen. */}
          {zoom === 'dag' ? (() => {
            // Default-visible set: alle yoko-crew + unassigned. Yoko-crew
            // is alles wat isYokoCrew() teruggeeft (DB-kind óf hardcoded).
            // Een actief en zichtbaar teamlid blijft altijd als profielrij
            // bestaan, ook met 0 uur of tijdelijk zonder project. De
            // gebruiker kan personen expliciet filteren via Mensen &
            // capaciteit; activiteit mag nooit stilletjes iemand verbergen.
            const defaultVisibleIds = new Set<string>(team.map(member => member.id))
            const DEFAULT_VIS = defaultVisibleIds
            const isMemberVisible = (id: string) =>
              filterMembers.size === 0 ? DEFAULT_VIS.has(id) : filterMembers.has(id)

            const me = profile?.memberId
            const groupedIds = new Set(teamGroups.flatMap(group => group.memberIds))
            const groupedVisible = teamGroups.map(group => ({
              group,
              members: group.memberIds
                .map(id => team.find(member => member.id === id))
                .filter((member): member is TeamMember => !!member && !isMemberInactive(member.id) && isMemberVisible(member.id)),
            }))
            const yokoVisible = team
              .filter(m => isYokoCrew(m.id) && !isMemberInactive(m.id) && !groupedIds.has(m.id) && isMemberVisible(m.id))
              .sort((a, b) => (a.id === me ? -1 : b.id === me ? 1 : 0))
            const unassignedVisible = team.filter(m => m.id === 'unassigned' && isMemberVisible(m.id))
            const inactiveVisible = team.filter(m => isMemberInactive(m.id) && isMemberVisible(m.id))
            const freelancersVisible = team.filter(m => !isYokoCrew(m.id) && m.id !== 'unassigned' && !isMemberInactive(m.id) && !groupedIds.has(m.id) && isMemberVisible(m.id))

            // Focus-mode: zelfde gedrag als in Overzicht — wanneer iemand
            // is uitgeklapt dempen we de andere rijen zodat de uitgevouwen
            // persoon visueel naar voren springt. Unassigned telt daar niet
            // in mee: dat is geen persoon maar een bak werk dat nog verdeeld
            // moet worden, en juist dan wil je de rest kunnen lezen om er
            // iets heen te slepen.
            const dagFocusMode = heeftFocusPersoon
            // De derde parameter komt gratis uit Array.map: dat is precies
            // de sectie waarin deze rij staat, en die bepaalt waar de
            // sorteerpijltjes naartoe mogen.
            const renderPerson = (m: TeamMember, _idx = 0, section: TeamMember[] = team) => {
              const isExp = expanded.has(m.id)
              const dim = dagFocusMode && !isExp
              const here    = section.findIndex(t => t.id === m.id)
              const isFirst = here <= 0
              const isLast  = here === section.length - 1
              // Op mobiel naam ONDER de avatar — bespaart horizontale
              // ruimte zodat de timeline meer kolommen kwijt kan. Avatar
              // ietsje kleiner zodat-ie + naam onder elkaar passen.
              const mobileAv = Math.min(av, 36)
              const header = (
                <div style={{ display: 'flex', alignItems: 'center', width: '100%', height: '100%', minWidth: 0, paddingLeft: editOrder ? namePad - 4 : namePad, paddingRight: 6, gap: 6 }}>
                  <button onClick={() => { if (!editOrder) toggleExpand(m.id) }}
                    title={editOrder ? '' : (isExp ? 'Inklappen' : 'Uitvouwen')}
                    style={{ display: 'flex', alignItems: 'center',
                      flexDirection: isMobile ? 'column' : 'row',
                      gap: isMobile ? 2 : 8, background: 'none', border: 'none',
                      cursor: editOrder ? 'default' : 'pointer',
                      flex: 1, height: '100%', minWidth: 0, padding: 0, textAlign: 'left',
                      justifyContent: isMobile ? 'center' : 'flex-start' }}>
                    {!isMobile && (
                      <span style={{ fontSize: 9, color: isExp ? 'var(--text-secondary)' : 'var(--text-muted)',
                        display: 'inline-block', width: 10, transform: isExp ? 'rotate(0)' : 'rotate(-90deg)', transition: 'transform 0.15s', flexShrink: 0 }}>▼</span>
                    )}
                    <MemberAvatar member={m} size={isMobile ? mobileAv : av} />
                    <span style={{
                      fontSize: isMobile ? 10.5 : (viewSize === 'large' ? 14 : 13),
                      fontWeight: 600, color: 'var(--text-primary)',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      maxWidth: '100%', textAlign: isMobile ? 'center' : 'left' }}>
                      {isMobile ? m.name.split(' ')[0] : m.name}
                    </span>
                  </button>
                  {!isMobile && capacityControl(m)}
                  {editOrder && (
                    <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                      <button onClick={() => moveTeamMemberWithin(m.id, -1, section)} disabled={isFirst} title="Omhoog"
                        style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)',
                          color: isFirst ? 'var(--text-muted)' : 'var(--text-primary)',
                          cursor: isFirst ? 'not-allowed' : 'pointer',
                          fontSize: 11, fontWeight: 700, padding: '2px 6px', borderRadius: 4,
                          opacity: isFirst ? 0.4 : 1, minHeight: 22, minWidth: 22 }}>↑</button>
                      <button onClick={() => moveTeamMemberWithin(m.id, 1, section)} disabled={isLast} title="Omlaag"
                        style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)',
                          color: isLast ? 'var(--text-muted)' : 'var(--text-primary)',
                          cursor: isLast ? 'not-allowed' : 'pointer',
                          fontSize: 11, fontWeight: 700, padding: '2px 6px', borderRadius: 4,
                          opacity: isLast ? 0.4 : 1, minHeight: 22, minWidth: 22 }}>↓</button>
                    </div>
                  )}
                </div>
              )
              // Workload-bollen per dag, bovenop het Google-Cal raster.
              // Zelfde bol-stijl als Overzicht zodat de visuele continuïteit
              // bewaard blijft tussen beide zoom-niveaus.
              const cap = colCapacity(m.weeklyCapacity, m.id)
              return (
                <div key={m.id} data-member-id={m.id} style={{
                  borderBottom: '1px solid var(--border)', background: 'transparent',
                  opacity: dim ? 0.55 : 1,
                  filter:  dim ? 'saturate(0.85)' : 'none',
                  transition: 'opacity 0.18s, filter 0.18s',
                }}>
                  <div style={{ display: 'flex', borderBottom: '1px solid var(--border-light)' }}>
                    <div style={{ width: nameW + namePad, flexShrink: 0, position: 'sticky', left: 0, zIndex: 20,
                      background: stickyBg, borderRight: '1px solid var(--border-light)' }} />
                    {cols.map(col => {
                      const contribs = contributionsFor(m.id, col)
                      const total    = contributionTotal(contribs)
                      const isWeekStart = col.rangeStart.getDay() === 1
                      // Klik op leeg deel van de cel → nieuw item op deze
                      // datum + member. WorkloadCell vangt zelf clicks op
                      // de bol af (stopPropagation hieronder).
                      const handleEmptyClick = (ev: React.MouseEvent) => {
                        if (ev.target !== ev.currentTarget) return  // niet op de bol
                        const startIso = col.rangeStart.toISOString().slice(0, 10)
                        // Dag-zoom: één-dags item op de geklikte kolom.
                        const endIso   = startIso
                        openNewItemAt({ memberId: m.id, startDate: startIso, endDate: endIso })
                      }
                      return (
                        <div key={col.key}
                          onClick={handleEmptyClick}
                          title="Klik voor nieuw item op deze dag"
                          style={{ width: col.widthPx, height: Math.round(hh * 0.7), flexShrink: 0,
                            borderLeft: isWeekStart ? '3px solid var(--text-muted)' : '1px solid var(--border-strong)',
                            padding: 2,
                            background: col.isCurrent ? 'var(--accent-light)' : 'transparent', position: 'relative',
                            cursor: 'cell' }}>
                          <WorkloadCell total={total} hasLeave={contribs.some(c => c.isVrij)} capacity={cap} cs={Math.round(cs * 0.7)} or={Math.round(or * 0.7)} onToggle={() => toggleExpand(m.id)} expanded={isExp}
                            onBreakdown={anchor => setHoursSelection({ member: m, col, anchor })} />
                        </div>
                      )
                    })}
                  </div>
                  <WeekTimeGrid onDeadlineChange={handleDeadlineChange}
                    onPlace={m.id === profile?.memberId ? placeOwnBlock : undefined}
                    cols={cols}
                    projects={effectiveProjects}
                    memberId={m.id}
                    team={team}
                    nameW={nameW + namePad}
                    stickyBg={stickyBg}
                    leftHeader={header}
                    expanded={isExp}
                    rowScale={rowScale}
                    onSelect={p => openDetail(p)}
                    onTimedDrag={(p, ns, ne, nst, net) => handleTimedDragEnd(p, ns, ne, nst, net)}
                    onDateDragEnd={(p, ns, ne) => handleDragEnd(p, ns, ne)}
                    onReassign={handleReassignOwner}
                    onCreateAt={(mid, dateIso, st, et) => openNewItemAt({
                      memberId: mid, startDate: dateIso, endDate: dateIso,
                      startTime: st, endTime: et,
                    })}
                  />
                </div>
              )
            }

            const sectionLabel = (label: string, count: number, members: TeamMember[], onClick?: () => void, isOpen?: boolean, dropTarget?: PlanningTeamDropTarget) => (
              <div onClick={onClick} {...planningTeamDropProps(dropTarget)}
                style={{ borderBottom: '1px solid var(--border-light)',
                  background: teamDropTargetKey === dropTarget?.key ? 'var(--accent-light)' : 'var(--overlay-faint)',
                  outline: teamDropTargetKey === dropTarget?.key ? '2px solid var(--accent)' : '2px solid transparent',
                  outlineOffset: -2, cursor: onClick ? 'pointer' : 'default', userSelect: 'none', display: 'flex', minHeight: 44 }}>
                <div style={{ position: 'sticky', left: 0, zIndex: 22, width: nameW + namePad, flexShrink: 0,
                  padding: '10px 14px 6px', display: 'flex', alignItems: 'center', gap: 8,
                  background: teamDropTargetKey === dropTarget?.key ? 'var(--accent-light)' : 'var(--overlay-faint)' }}>
                  {onClick && (
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', display: 'inline-block',
                      transform: isOpen ? 'rotate(90deg)' : 'rotate(0)', transition: 'transform 0.15s' }}>▶</span>
                  )}
                  <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>{label}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>· {count}</span>
                  {teamDropTargetKey === dropTarget?.key && <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 700, color: 'var(--accent)', whiteSpace: 'nowrap' }}>Laat los</span>}
                </div>
                {members.length > 0 && cols.map(col => {
                  const total = Math.round(members.reduce((sum, member) => (
                    sum + contributionsFor(member.id, col).reduce((hours, contribution) => hours + contribution.hours, 0)
                  ), 0) * 10) / 10
                  const capacity = Math.round(members.reduce((sum, member) => sum + colCapacity(member.weeklyCapacity, member.id), 0) * 10) / 10
                  const pct = capacity > 0 ? total / capacity : 0
                  return (
                    <div key={`team-cap-day-${label}-${col.key}`}
                      title={`${label}: ${total} van ${capacity} uur (${Math.round(pct * 100)}%)`}
                      style={{ width: col.widthPx, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, borderLeft: '1px solid var(--border-strong)', opacity: col.isPast ? 0.75 : 1 }}>
                      <WorkloadCircleSvg pct={pct} cs={15} or={5.8} />
                      <span style={{ fontSize: 9, lineHeight: 1.1, color: 'var(--text-muted)', whiteSpace: 'nowrap', fontWeight: 650 }}>
                        {Math.round(pct * 100)}% · {total}/{capacity}u
                      </span>
                    </div>
                  )
                })}
              </div>
            )

            // Zelfde volgorde als in Overzicht en in 'Mensen & capaciteit':
            // één lijst waarin ook Studio Yoko, Freelancers en Inactief team
            // meedoen. Eerder stond die volgorde hier hard in de JSX, dus de
            // dagweergave trok zich niets aan van wat je had ingesteld.
            const dagSectie = (sectionId: string): React.ReactNode => {
              if (sectionId === '__yoko__') {
                if (yokoVisible.length === 0 && !draggingTeamMemberId) return null
                return (
                  <div key="day-yoko">
                    {sectionLabel('Studio Yoko', yokoVisible.length, yokoVisible,
                      () => setYokoTeamPos(current => current === 0 ? 1 : 0), yokoTeamPos !== 0,
                      { key: 'base-yoko-day', groupId: null, label: 'Studio Yoko', baseKind: 'yoko' })}
                    {yokoTeamPos !== 0 && yokoVisible.map(renderPerson)}
                  </div>
                )
              }
              if (sectionId === '__freelance__') {
                if (freelancersVisible.length === 0 && !draggingTeamMemberId) return null
                return (
                  <div key="day-freelance">
                    {sectionLabel('Freelancers', freelancersVisible.length, freelancersVisible,
                      () => setFreelancersPos(o => o !== 0 ? 0 : 1), freelancersPos !== 0,
                      { key: 'base-freelancers-day', groupId: null, label: 'Freelancers', baseKind: 'freelancer' })}
                    {/* Zelfde regel als in Overzicht: ingeklapt blijven de
                        freelancers met werk in de komende twee weken staan. */}
                    {(freelancersPos !== 0
                      ? freelancersVisible
                      : freelancersVisible.filter(m => freelancersWithWorkSoon.has(m.id))
                    ).map(renderPerson)}
                  </div>
                )
              }
              if (sectionId === '__inactive__') {
                if (inactiveVisible.length === 0 && !draggingTeamMemberId) return null
                return (
                  <div key="day-inactive">
                    {sectionLabel('Inactief team', inactiveVisible.length, inactiveVisible,
                      () => setInactiveTeamPos(o => o !== 0 ? 0 : 1), inactiveTeamPos !== 0,
                      { key: 'base-inactive-day', groupId: null, label: 'Inactief team', inactive: true })}
                    {inactiveTeamPos !== 0 && inactiveVisible.map(renderPerson)}
                  </div>
                )
              }
              if (sectionId === '__overig__') {
                // Overig deed hier niet mee en werd achteraf aangeplakt; in
                // 'Mensen & capaciteit' omhoog zetten veranderde hier dus
                // niets.
                if (unassignedVisible.length === 0) return null
                return (
                  <div key="day-overig">
                    {sectionLabel('Overig', unassignedVisible.length, unassignedVisible)}
                    {unassignedVisible.map(renderPerson)}
                  </div>
                )
              }
              const eigen = groupedVisible.find(entry => entry.group.id === sectionId)
              if (!eigen) return null
              const { group, members } = eigen
              return (
                <div key={`group-day-${group.id}`}>
                  {sectionLabel(group.name, members.length, members,
                    () => toggleTeamGroup(group.id), !collapsedTeamGroups.has(group.id),
                    { key: `group-${group.id}-day`, groupId: group.id, label: group.name })}
                  {!collapsedTeamGroups.has(group.id) && members.map(renderPerson)}
                </div>
              )
            }
            return <>{teamSections.map(section => dagSectie(section.id))}</>
          })() : (() => {
            // YOKO_IDS-check loopt nu via isYokoCrew (team_members.kind),
        // met fallback op de hardcoded set voor leden die nog geen kind
        // hebben in de DB.
            const visible = team.filter(m => filterMembers.size === 0 || filterMembers.has(m.id))
            // Eigen rij staat altijd bovenaan in Team Yoko zodat je 'm meteen
            // ziet zonder te scrollen. Verder respecteren we de bestaande
            // team-volgorde (uit localStorage / team.json).
            const me = profile?.memberId
            const groupedIds = new Set(teamGroups.flatMap(group => group.memberIds))
            const groupedVisible = teamGroups.map(group => ({
              group,
              members: group.memberIds
                .map(id => visible.find(member => member.id === id))
                .filter((member): member is TeamMember => !!member && !isMemberInactive(member.id)),
            }))
            const yokoTeam = visible
              .filter(m => isYokoCrew(m.id) && !isMemberInactive(m.id) && !groupedIds.has(m.id))
              .sort((a, b) => {
                if (a.id === me) return -1
                if (b.id === me) return 1
                return 0
              })
            const unassigned    = visible.filter(m => m.id === 'unassigned')
            // Inactief (gestopt, bv. stage afgerond) staat los van de
            // activity-heuristiek hieronder — een expliciet gezette vlag,
            // altijd in z'n eigen groep, nooit bij Team Yoko/Freelancers.
            const inactiveTeam  = visible.filter(m => isMemberInactive(m.id))
            const freelancers   = visible.filter(m => !isYokoCrew(m.id) && m.id !== 'unassigned' && !isMemberInactive(m.id) && !groupedIds.has(m.id))

            const sectionHeader = (label: string, count: number, opts?: { onClick?: () => void; arrowPos?: number; members?: TeamMember[]; note?: string; dropTarget?: PlanningTeamDropTarget }) => (
              <div onClick={opts?.onClick} {...planningTeamDropProps(opts?.dropTarget)}
                style={{ borderBottom: '1px solid var(--border-light)',
                  background: teamDropTargetKey === opts?.dropTarget?.key ? 'var(--accent-light)' : 'var(--overlay-faint)',
                  outline: teamDropTargetKey === opts?.dropTarget?.key ? '2px solid var(--accent)' : '2px solid transparent',
                  outlineOffset: -2,
                  cursor: opts?.onClick ? 'pointer' : 'default', userSelect: 'none', display: 'flex', minHeight: opts?.members?.length ? 48 : undefined }}>
                {/* Label blijft tegen de linker rand kleven terwijl de balk
                    horizontaal meescrolt — anders schuift de tekst uit beeld
                    zodra je naar rechts scrollt in de tijdlijn. */}
                <div style={{ position: 'sticky', left: 0, zIndex: 26, width: opts?.members?.length || opts?.dropTarget ? nameW + namePad : 'max-content', flexShrink: 0,
                  padding: '10px 14px 6px', display: 'flex', alignItems: 'center', gap: 8,
                  background: teamDropTargetKey === opts?.dropTarget?.key ? 'var(--accent-light)' : 'var(--bg-base)', overflow: 'hidden', borderRight: '1px solid var(--border-strong)' }}>
                  {opts?.onClick && (
                    opts.arrowPos === 2 ? (
                      // pos 2: iedereen in deze sectie staat individueel
                      // uitgeklapt — 2 kleine pijltjes onder elkaar i.p.v.
                      // het gewone enkele pijltje, zodat 't verschil met
                      // 'gewoon open' in één oogopslag duidelijk is.
                      <span title="Alle leden uitgeklapt — klik om in te klappen"
                        style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', width: 10, lineHeight: 0.55, color: 'var(--text-muted)' }}>
                        <span style={{ fontSize: 9 }}>▾</span>
                        <span style={{ fontSize: 9 }}>▾</span>
                      </span>
                    ) : (
                      <span style={{ fontSize: 10, color: 'var(--text-muted)', transition: 'transform 0.15s', display: 'inline-block', transform: opts.arrowPos ? 'rotate(90deg)' : 'rotate(0)' }}>▶</span>
                    )
                  )}
                  <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>{label}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>· {count}</span>
                  {!!opts?.members?.length && <span style={{ fontSize: 10.5, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>· {Math.round(opts.members.reduce((sum, member) => sum + member.weeklyCapacity, 0) * 10) / 10}u/w</span>}
                  {opts?.note && (
                    <span title="Deze freelancers blijven zichtbaar zolang ze werk hebben; klik om de hele lijst te openen"
                      style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--accent)', background: 'var(--accent-light)', borderRadius: 999, padding: '1px 7px', whiteSpace: 'nowrap' }}>
                      {opts.note}
                    </span>
                  )}
                  {teamDropTargetKey === opts?.dropTarget?.key && <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 700, color: 'var(--accent)', whiteSpace: 'nowrap' }}>Laat los</span>}
                </div>
                {opts?.members?.length ? cols.map(col => {
                  const total = Math.round(opts.members!.reduce((sum, member) => (
                    sum + contributionsFor(member.id, col).reduce((hours, contribution) => hours + contribution.hours, 0)
                  ), 0) * 10) / 10
                  const capacity = Math.round(opts.members!.reduce((sum, member) => sum + colCapacity(member.weeklyCapacity, member.id), 0) * 10) / 10
                  const pct = capacity > 0 ? total / capacity : 0
                  const miniSize = viewSize === 'large' ? 20 : 17
                  const miniRadius = viewSize === 'large' ? 8 : 6.5
                  return (
                    <div key={`team-cap-${label}-${col.key}`}
                      title={`${label}: ${total} van ${capacity} uur (${Math.round(pct * 100)}%)`}
                      style={{ width: col.widthPx, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, borderLeft: '1px solid var(--border-strong)', opacity: col.isPast ? 0.75 : 1 }}>
                      <WorkloadCircleSvg pct={pct} cs={miniSize} or={miniRadius} />
                      <span style={{ fontSize: 9.5, lineHeight: 1.1, color: 'var(--text-muted)', whiteSpace: 'nowrap', fontWeight: 650 }}>
                        {Math.round(pct * 100)}% · {total}/{capacity}u
                      </span>
                    </div>
                  )
                }) : null}
              </div>
            )

            const renderMember = (member: TeamMember, mIdx: number, section: TeamMember[] = team) => {
            const isExp = expanded.has(member.id)
            const cap   = colCapacity(member.weeklyCapacity, member.id)
            const memberProjects = datedProjectsByMember.get(member.id) ?? []

            return (
              <div key={member.id} data-member-id={member.id} style={{ borderBottom: '1px solid var(--border-strong)', background: 'transparent' }}>
                {/* Capacity row */}
                <div style={{ display: 'flex' }}>
                  {/* Sticky name cell */}
                  <div style={{ width: nameW + namePad, flexShrink: 0, position: 'sticky', left: 0, zIndex: 20,
                    background: stickyBg,
                    display: 'flex', alignItems: 'center',
                    padding: `0 12px 0 ${namePad}px`, height: hh, borderRight: '1px solid var(--border-light)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, width: '100%' }}>
                      {!editOrder && (
                        <button onClick={() => toggleExpand(member.id)} title={isExp ? 'Inklappen' : 'Uitvouwen'}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 7, color: isExp ? 'var(--text-secondary)' : 'var(--text-muted)', padding: '2px', flexShrink: 0, transition: 'transform 0.15s', transform: isExp ? 'rotate(0deg)' : 'rotate(-90deg)' }}>▼</button>
                      )}
                      <button onClick={() => { if (!editOrder) toggleExpand(member.id) }}
                        title={isExp ? 'Inklappen' : 'Uitvouwen'}
                        style={{ display: 'flex', alignItems: 'center', gap: 14, background: 'none', border: 'none', cursor: 'pointer', minWidth: 0, flex: 1, padding: 0, textAlign: 'left' }}>
                        <MemberAvatar member={member} size={av} />
                        <div style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: viewSize === 'large' ? 14 : 13, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', letterSpacing: '0.015em' }}>{member.name}</span>
                          {(() => {
                            const v = vacations[member.id]
                            if (!v?.until) return null
                            const ms = new Date(v.until).getTime()
                            if (isNaN(ms) || ms < Date.now()) return null
                            const fromTxt = v.from ? new Date(v.from).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }) : ''
                            const untilTxt = new Date(v.until).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })
                            return (
                              <span title={`Op vakantie ${fromTxt ? `${fromTxt} – ` : 'tot '}${untilTxt}`}
                                style={{ fontSize: 14, flexShrink: 0 }}>🏝</span>
                            )
                          })()}
                        </div>
                      </button>
                      {capacityControl(member)}
                      {editOrder && (() => {
                        const here     = section.findIndex(t => t.id === member.id)
                        const isFirst  = here <= 0
                        const isLast   = here === section.length - 1
                        return (
                          <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                            <button onClick={() => moveTeamMemberWithin(member.id, -1, section)} disabled={isFirst} title="Omhoog"
                              style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)',
                                color: isFirst ? 'var(--text-muted)' : 'var(--text-primary)',
                                cursor: isFirst ? 'not-allowed' : 'pointer',
                                fontSize: 11, fontWeight: 700, padding: '2px 6px', borderRadius: 4,
                                opacity: isFirst ? 0.4 : 1, minHeight: 24, minWidth: 24 }}>↑</button>
                            <button onClick={() => moveTeamMemberWithin(member.id, 1, section)} disabled={isLast} title="Omlaag"
                              style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)',
                                color: isLast ? 'var(--text-muted)' : 'var(--text-primary)',
                                cursor: isLast ? 'not-allowed' : 'pointer',
                                fontSize: 11, fontWeight: 700, padding: '2px 6px', borderRadius: 4,
                                opacity: isLast ? 0.4 : 1, minHeight: 24, minWidth: 24 }}>↓</button>
                          </div>
                        )
                      })()}
                    </div>
                  </div>

                  {/* Week/day/month cells */}
                  {cols.map(col => {
                    const contribs = contributionsFor(member.id, col)
                    const total    = contributionTotal(contribs)
                    // In Overzicht-zoom is een 'kolom' een hele week, dus
                    // weekend-highlighting is hier niet relevant.
                    const weekend  = false
                    // Week-grens visualiseren in week-view: maandag krijgt
                    // een dikkere linker-border zodat je in één oogopslag
                    // ziet waar de week begint.
                    // Dit pad rendert week-/maand-zoom; geen day-of-week
                    // separators nodig — borderLeft blijft standaard.
                    const isWeekStart = false
                    return (
                      <div key={col.key} style={{ width: col.widthPx, height: hh, flexShrink: 0,
                        borderLeft: isWeekStart ? '3px solid var(--text-muted)' : '1px solid var(--border-strong)',
                        padding: 2,
                        background: col.isCurrent ? 'var(--accent-light)' : weekend ? 'var(--weekend-bg)' : 'transparent', position: 'relative' }}>
                        <WorkloadCell total={total} hasLeave={zoom === 'week' && contribs.some(c => c.isVrij)} capacity={cap} cs={cs} or={or} onToggle={() => toggleExpand(member.id)} expanded={isExp}
                          onBreakdown={anchor => setHoursSelection({ member, col, anchor })} />
                      </div>
                    )
                  })}
                </div>

                {/* Timeline bars (expanded). CSS-grid animeert ook naar de
                    intrinsieke hoogte, zodat inklappen niet hard verspringt. */}
                <SmoothCollapse open={isExp}>
                  {memberProjects.length > 0 ? (
                  <div style={{ display: 'flex' }}>
                    <div data-testid={`planning-name-mask-${member.id}`} style={{
                      width: nameW + namePad, flexShrink: 0, position: 'sticky', left: 0,
                      // Balken hebben een verhoogde stacking-order voor
                      // hover/drag. Dit masker moet daar altijd boven liggen.
                      // Een eigen compositorlaag voorkomt dat snel inertieel
                      // scrollen de balklaag één frame eerder tekent.
                      zIndex: 10000, background: stickyBg,
                      borderRight: '1px solid var(--border)',
                      boxShadow: '4px 0 0 var(--bg-base)',
                      transform: 'translateZ(0)', willChange: 'transform', contain: 'paint',
                    }} />
                    <div style={{ width: cols.reduce((s, c) => s + c.widthPx, 0), overflow: 'visible', flexShrink: 0 }}>
                      <TimelineBars onDeadlineChange={handleDeadlineChange} memberId={member.id} projects={memberProjects} team={team} cols={cols} colW={colW} zoom={zoom} hideMeetings={hideMeetings}
                        onPlace={member.id === profile?.memberId ? placeOwnBlock : undefined}
                        rowScale={rowScale}
                        // De sticky kolom en de normale startpositie van de
                        // tijdlijn zijn even breed; voor de LINKER zichtgrens
                        // vallen die dus tegen elkaar weg. Alleen rechts moet
                        // de sticky breedte van het viewport af.
                        visibleStartPx={Math.max(0, visibleGridRange.start)}
                        visibleEndPx={Math.max(0, visibleGridRange.end - nameW - namePad)}
                        onDragMove={handleDragMove} onDragEnd={handleDragEnd} onBarClick={openDetail}
                        onMarkDone={markProjectDone} onReassign={handleReassignOwner} />
                    </div>
                  </div>
                  ) : (
                  <div style={{ display: 'flex' }}>
                    <div data-testid={`planning-name-mask-${member.id}`} style={{ width: nameW + namePad, flexShrink: 0, position: 'sticky', left: 0, zIndex: 10000, background: stickyBg, borderRight: '1px solid var(--border)', boxShadow: '4px 0 0 var(--bg-base)', transform: 'translateZ(0)', willChange: 'transform', contain: 'paint' }} />
                    <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>Geen items met datums gevonden</div>
                  </div>
                  )}
                </SmoothCollapse>
              </div>
            )
            }

            const out: React.ReactNode[] = []
            // Focus-mode: wanneer minstens één rij is uitgeklapt, dempen we de
            // niet-uitgeklapte rijen zodat de uitgevouwen persoon visueel
            // pop't. Headers blijven op volle sterkte zodat de structuur
            // herkenbaar blijft.
            // Zie de toelichting bij dagFocusMode: Unassigned dempt de rest
            // niet, want van daaruit sleep je werk naar de mensen eromheen.
            const focusMode = heeftFocusPersoon
            const wrap = (m: TeamMember, key: string, i: number, section: TeamMember[]) => {
              const dim = focusMode && !expanded.has(m.id)
              return (
                <div key={key} style={{
                  opacity: dim ? 0.55 : 1,
                  filter:  dim ? 'saturate(0.85)' : 'none',
                  transition: 'opacity 0.18s, filter 0.18s',
                }}>{renderMember(m, i, section)}</div>
              )
            }
            // Eén volgorde voor alles. Team Yoko, Freelancers en Inactief
            // team zijn geen vaste plekken meer: ze staan in dezelfde
            // gesorteerde lijst als je eigen teams, zoals je ze in
            // 'Mensen & capaciteit' hebt neergezet.
            const toonYoko = () => {
              if (yokoTeam.length === 0 && !draggingTeamMemberId) return
              out.push(<div key="hdr-yoko">{sectionHeader('Team Yoko', yokoTeam.length, { onClick: () => cycleSectionArrow(yokoTeamPos, setYokoTeamPos, yokoTeam), arrowPos: yokoTeamPos, members: yokoTeam, dropTarget: { key: 'base-yoko', groupId: null, label: 'Team Yoko', baseKind: 'yoko' } })}</div>)
              if (yokoTeamPos !== 0) yokoTeam.forEach((m, i) => out.push(wrap(m, `y-${m.id}`, i, yokoTeam)))
            }
            const toonTeam = (group: { id: string; name: string }, members: TeamMember[]) => {
              const isOpen = !collapsedTeamGroups.has(group.id)
              out.push(<div key={`hdr-group-${group.id}`}>{sectionHeader(group.name, members.length, {
                members,
                onClick: () => toggleTeamGroup(group.id),
                arrowPos: isOpen ? 1 : 0,
                dropTarget: { key: `group-${group.id}`, groupId: group.id, label: group.name },
              })}</div>)
              if (isOpen) members.forEach((m, i) => out.push(wrap(m, `group-${group.id}-${m.id}`, i, members)))
            }
            const toonFreelancers = () => {
              if (freelancers.length === 0 && !draggingTeamMemberId) return
              // Deze sectie bevat alleen nog freelancers met werk in de
              // afgelopen of komende drie weken; wie dat niet heeft staat
              // onder Inactief team. Ingeklapt tonen we nog steeds wie er
              // de komende twee weken daadwerkelijk meedraait — ingeklapt
              // mag nooit betekenen dat je niet ziet wie er nú werkt.
              const activeFreelancers = freelancers.filter(m => freelancersWithWorkSoon.has(m.id))
              const shown = freelancersPos !== 0 ? freelancers : activeFreelancers
              out.push(<div key="hdr-fl">{sectionHeader('Freelancers', freelancers.length, {
                onClick: () => cycleSectionArrow(freelancersPos, setFreelancersPos, freelancers),
                arrowPos: freelancersPos,
                members: freelancers,
                note: freelancersPos === 0 && activeFreelancers.length > 0
                  ? `${activeFreelancers.length} met werk deze 2 weken`
                  : undefined,
                dropTarget: { key: 'base-freelancers', groupId: null, label: 'Freelancers', baseKind: 'freelancer' },
              })}</div>)
              shown.forEach((m, i) => out.push(wrap(m, `f-${m.id}`, i, shown)))
            }
            const toonInactief = () => {
              if (inactiveTeam.length === 0 && !draggingTeamMemberId) return
              out.push(<div key="hdr-inactive">{sectionHeader('Inactief team', inactiveTeam.length, {
                onClick: () => cycleSectionArrow(inactiveTeamPos, setInactiveTeamPos, inactiveTeam),
                arrowPos: inactiveTeamPos,
                dropTarget: { key: 'base-inactive', groupId: null, label: 'Inactief team', inactive: true },
              })}</div>)
              if (inactiveTeamPos !== 0) inactiveTeam.forEach((m, i) => out.push(wrap(m, `ia-${m.id}`, i, inactiveTeam)))
            }

            // Overig deed hier niet mee en werd achteraf aangeplakt. Zet je
            // 'm in 'Mensen & capaciteit' omhoog, dan veranderde er in het
            // raster dus niets.
            const toonOverig = () => {
              if (unassigned.length === 0) return
              out.push(<div key="hdr-un">{sectionHeader('Overig', unassigned.length)}</div>)
              unassigned.forEach((m, i) => out.push(wrap(m, `u-${m.id}`, i, unassigned)))
            }

            for (const section of teamSections) {
              if (section.id === '__yoko__') toonYoko()
              else if (section.id === '__freelance__') toonFreelancers()
              else if (section.id === '__inactive__') toonInactief()
              else if (section.id === '__overig__') toonOverig()
              else {
                const eigen = groupedVisible.find(entry => entry.group.id === section.id)
                if (eigen) toonTeam(eigen.group, eigen.members)
              }
            }
            return out
          })()}

        </div>

        {/* Footer info — buiten de scroll-container zodat 't altijd
            zichtbaar blijft onder de timeline, ongeacht zoom-niveau. */}
        <div style={{ padding: isMobile ? '10px 14px 18px' : '12px 32px 24px',
          fontSize: 13, color: 'var(--text-muted)', letterSpacing: '0.02em',
          background: 'var(--bg-base)' }}>
          {projects.length} items · {team.length} teamleden · {Object.keys(BOARD_COLORS).length} agenda&apos;s
          {!isMobile && <> · sleep een balk om datums te verschuiven · klik voor details</>}
        </div>
      </div>
      </div>

      {detailProject && (
        <DetailPanel project={detailProject} allGroups={allGroups}
          anchor={detailAnchor}
          onClose={() => setDetailProject(null)} onUpdate={handleDetailUpdate}
          onDuplicate={() => handleDetailDuplicate(detailProject)}
          onDelete={() => handleDetailDelete(detailProject)} />
      )}

      {newItemOpen && (
        <NewItemPopup
          defaultMemberId={newItemDefaults?.memberId ?? profile?.memberId ?? null}
          defaultStart={newItemDefaults?.startDate}
          defaultEnd={newItemDefaults?.endDate}
          defaultStartTime={newItemDefaults?.startTime}
          defaultEndTime={newItemDefaults?.endTime}
          allGroups={allGroups}
          onClose={() => { setNewItemOpen(false); setNewItemDefaults(null) }}
          onCreate={(boardName, item, groupId) => {
            const cur = latestGroups(boardName, allGroups)
            // Specifieke groep gekozen? Drop daar. Anders eerste groep,
            // of een nieuwe als 't bord leeg is.
            let next: BoardGroup[]
            if (cur.length === 0) {
              next = [{ id: `g_${Date.now().toString(36)}`, name: 'Nieuwe items', color: '#9aadbd', items: [item] }]
            } else {
              const targetIdx = groupId
                ? cur.findIndex(g => g.id === groupId)
                : 0
              const idx = targetIdx >= 0 ? targetIdx : 0
              next = cur.map((g, i) => i === idx ? { ...g, items: [...g.items, item] } : g)
            }
            saveGroups(boardName, next)
            setAllGroups(prev => ({ ...prev, [boardName]: next }))
            logActivity('Item toegevoegd', item.name, `in ${boardName}`)
            // Ook op het item zelf, zodat je later in Activiteit ziet wie
            // het heeft aangemaakt.
            void logItemCreated(item.id, item.name, boardName)
          }} />
      )}

      {/* Floating "+" — altijd zichtbaar, ook bij scrollen en op mobiel.
          De toolbar-knop bovenin verdwijnt onder de fold zodra je naar
          beneden scrollt, dus deze FAB voorkomt dat je naar boven moet
          om snel een item toe te voegen. */}
      <button
        onClick={() => setNewItemOpen(true)}
        title="Nieuw item (N)"
        aria-label="Nieuw item"
        style={{
          position: 'fixed', right: 22, bottom: 22, zIndex: 200,
          width: 54, height: 54, borderRadius: '50%',
          border: 'none', cursor: 'pointer',
          background: 'var(--accent)', color: '#000',
          fontSize: 26, fontWeight: 600, lineHeight: 1,
          boxShadow: '0 6px 20px rgba(0,0,0,0.35), 0 2px 6px rgba(0,0,0,0.18)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>+</button>
    </div>
  )
}

// ─── Shared styles ────────────────────────────────────────────────────────────
const navBtn: React.CSSProperties = {
  background: 'var(--control-fill)', border: '1px solid transparent',
  borderRadius: 6, color: 'var(--text-secondary)', cursor: 'pointer',
  padding: '5px 10px', fontSize: 13,
}

// ─── Refined toolbar primitives ───────────────────────────────────────────────
const overflowItemStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 9,
  padding: '8px 12px', borderRadius: 6,
  background: 'transparent', border: 'none', cursor: 'pointer',
  fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', textAlign: 'left',
}

const segGroup: React.CSSProperties = {
  display: 'inline-flex',
  background: 'var(--control-fill)',
  border: '1px solid transparent',
  borderRadius: 8, overflow: 'hidden',
}
function segBtn(active: boolean, color?: string, weight?: number): React.CSSProperties {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 740
  return {
    padding: isMobile ? '3px 9px' : '6px 12px',
    fontSize: isMobile ? 11.5 : 12.5, fontWeight: weight ?? (active ? 600 : 500),
    border: 'none', cursor: 'pointer',
    background: active ? 'var(--accent)' : 'transparent',
    color: active ? '#15191f' : (color ?? 'var(--text-secondary)'),
    transition: 'background 0.15s, color 0.15s',
  }
}
function ghostBtn(active: boolean): React.CSSProperties {
  return {
    padding: '6px 11px',
    fontSize: 12.5, fontWeight: 500,
    borderRadius: 7,
    border: '1px solid transparent',
    background: active ? 'var(--control-active)' : 'var(--control-fill)',
    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
    cursor: 'pointer',
    transition: 'background 0.15s, color 0.15s, border-color 0.15s',
  }
}

// ─── KPI card ─────────────────────────────────────────────────────────────────
function KpiCard({ label, value, sub, tone = 'normal', compact = false }: {
  label: string; value: string; sub?: string; tone?: 'normal' | 'amber' | 'red'; compact?: boolean
}) {
  const valueColor = tone === 'red' ? '#C4453A' : tone === 'amber' ? '#B27500' : 'var(--text-primary)'
  return (
    <div style={{
      padding: compact ? '8px 12px' : '10px 14px',
      background: 'var(--bg-card)',
      border: '1px solid transparent',
      boxShadow: 'var(--surface-shadow)',
      borderRadius: 10,
      flexShrink: 0,
      minWidth: compact ? 120 : undefined,
    }}>
      <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)',
        textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
      <div style={{ fontSize: compact ? 18 : 22, fontWeight: 700, color: valueColor, marginTop: 4, letterSpacing: '-0.02em', lineHeight: 1.1 }}>
        {value}
      </div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, whiteSpace: 'nowrap' }}>{sub}</div>}
    </div>
  )
}
const dateInput: React.CSSProperties = {
  background: 'var(--bg-hover)', border: '1px solid var(--border)',
  borderRadius: 5, padding: '5px 8px', color: 'var(--text-primary)',
  fontSize: 12, outline: 'none', boxSizing: 'border-box',
}
const cancelBtn: React.CSSProperties = {
  padding: '7px 16px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--bg-hover)', color: 'var(--text-secondary)',
  cursor: 'pointer', fontSize: 13,
}
