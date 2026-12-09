export type TeamMember = {
  id: string
  name: string
  weeklyCapacity: number
  color: string
}

export type Project = {
  id: string
  name: string
  board: string
  group?: string
  /** Actuele kleur van de agendagroep. De vaste bordkleur is fallback. */
  color?: string
  ownerIds: string[]
  startDate: string | null
  endDate: string | null
  deadline?: string | null
  parentDeadline?: string | null
  parentProjectId?: string
  parentProject?: Project
  // HH:MM strings (24-uurs) wanneer er een specifieke tijd bekend is —
  // Google-events met dateTime krijgen hem mee, all-day blijft null. De
  // Week-zoom in Planning gebruikt 'm voor uur-positionering.
  startTime?: string | null
  endTime?:   string | null
  estHours: number
  ownerHours?: Record<string, number>   // optional per-owner hours override
  ownerDayOffsets?: Record<string, number> // werkdagen vanaf de projectstart; ontbreekt = gelijkmatig
  ownerWorkPeriods?: Record<string, { start: number; span: number }>
  googleParticipantIds?: string[]       // accepted Google attendees; used by personal calendar views
  googleCalendarMemberIds?: string[]    // whose own connected calendars contain the event
  status: 'active' | 'done'
  source?: 'manual' | 'google'
  externalLink?: string
  externalSyncedAt?: string
  meetLink?: string
  // Set on virtual projects produced by merging same-name Google items in
  // the planner. The detail panel uses it to render a sub-event list.
  mergedFrom?: Project[]
  // Wanneer dit project is afgeleid van een subitem onder een parent-item:
  // de naam van de parent. Gebruikt door planning-popovers zodat duidelijk
  // is bij welke parent de subitem hoort.
  parentName?: string
  // Alleen voor het detailvenster: wanneer het achterliggende item is
  // aangemaakt (board_items.created_at). Wie dat deed weten we van oudere
  // items niet — dat werd toen niet opgeslagen.
  createdAt?: string
  completionParentItemId?: string
  completionSubitemId?: string
}

import { getBoardColor } from './boardsRegistry'
import type { BoardGroup } from './boards'
import { effectiveCategory, isVrijItem, loadCategoryOverrides } from './workloadCategory'
import { vrijHoursForOverlap } from './freeCapacity'
import { visibleRecurringSubitems } from './recurringMeetingWindow'
import { itemRollupHours } from './itemHours'

function normalizeProjectOwnerHours(
  ownerIds: string[],
  totalHours: number,
  stored?: Record<string, number>,
): Record<string, number> {
  const ids = [...new Set(ownerIds.filter(id => id && id !== 'unassigned'))]
  if (ids.length === 0) return {}
  const total = Math.max(0, Number(totalHours) || 0)
  const raw = Object.fromEntries(ids.map(id => [id, Math.max(0, Number(stored?.[id]) || 0)]))
  if (total <= 0) return raw
  const rawSum = Object.values(raw).reduce((sum, hours) => sum + hours, 0)
  // Iedere geselecteerde eigenaar hoort een positief aandeel te hebben.
  // Een gedeeltelijk ingevulde/stale map zoals { take: 24, ander: 0 }
  // betekende eerder ten onrechte dat Take het volledige gedeelde item kreeg.
  const hasCompleteDistribution = rawSum > 0 && ids.every(id => raw[id] > 0)
  const factor = hasCompleteDistribution ? total / rawSum : 0
  const next = Object.fromEntries(ids.map(id => [
    id,
    Math.round((hasCompleteDistribution ? raw[id] * factor : total / ids.length) * 10) / 10,
  ]))
  const sum = Object.values(next).reduce((acc, hours) => acc + hours, 0)
  next[ids[0]] = Math.round((next[ids[0]] + total - sum) * 10) / 10
  return next
}
// Proxy zodat code als BOARD_COLORS[boardId] blijft werken, maar nu
// dynamisch op de registry. Toegevoegde borden krijgen hun eigen kleur
// uit de boards-tabel; onbekende keys vallen terug op grijs.
export const BOARD_COLORS = new Proxy({} as Record<string, string>, {
  get(_t, prop: string) { return getBoardColor(prop) },
})

// Bouw een vlakke project-lijst uit bord-groepen. Subitems die hun eigen
// startDate/endDate hebben (typisch: recurring Google-events, één per
// instance) worden als afzonderlijke projects gerenderd zodat ze in de
// werkdruk-widget op de juiste dag landen met de juiste duur — anders
// zou bv. 'Weekstart (34×)' als één multi-week-project van 28 mrt t/m
// 24 mei tellen i.p.v. een half-uurtje per maandag.
//
// Subitems zonder eigen datums vallen onder de parent: we sommeren hun
// uren en gebruiken de parent-datums. Subitems met status='Done' slaan
// we over zodat afgevinkte instances niet meer in totalen meetellen.
export function groupsToProjects(boardName: string, groups: BoardGroup[]): Project[] {
  const projects = groups.flatMap(g =>
    g.items
      .flatMap((i): Project[] => {
        // Een item mag binnen een groep een eigen herkenningskleur hebben.
        // Subitems erven die kleur van hun hoofditem; zonder keuze blijft de
        // bestaande groepskleur leidend.
        const itemColor = typeof i.color === 'string' && i.color ? i.color : g.color
        const allSubs = (i.subitems as Array<{ id?: string; name?: string; estHours?: number; ownerHours?: Record<string, number>; googleParticipantIds?: string[]; googleCalendarMemberIds?: string[]; startDate?: string | null; endDate?: string | null; deadline?: string | null; startTime?: string | null; endTime?: string | null; ownerIds?: string[]; status?: string; source?: 'manual' | 'google'; meetLink?: string; externalLink?: string | null; externalSyncedAt?: string }> | undefined) ?? []
        const subs = visibleRecurringSubitems(i.source as string | undefined, allSubs)
        // Subitems mét eigen datums → eigen Project per subitem. Done blijft
        // erbij maar krijgt status='done' zodat 'ie in de planning faded
        // wordt i.p.v. te verdwijnen (anders 'verdwijnen items zomaar' bij
        // een Done-tik).
        //
        // BELANGRIJK: we gebruiken hier de index uit de ORIGINELE subs-
        // array (origIdx), niet uit de gefilterde lijst. Anders verwijst
        // project.id = '__siN' naar de verkeerde subitem in handleDetail
        // Update / handleDragEnd (die kijken naar subs[N] direct).
        const subsWithDates = subs
          .map((si, origIdx) => ({ si, origIdx }))
          .filter(({ si }) => si.startDate || si.endDate)
        if (subsWithDates.length > 0) {
          const datedProjects = subsWithDates.map(({ si, origIdx }): Project => {
            // Subitem-ownerIds gebruiken we alleen als 't ECHT toegewezen is
            // (niet leeg en niet alleen 'unassigned'). Anders valt-ie terug
            // op de parent-owners — anders telt een 'unassigned'-subitem 0u
            // voor de parent-owner in de werkdruk, terwijl de parent zelf
            // wel iemand als verantwoordelijke heeft staan. Bug die zorgde
            // dat items met onbenoemde subitems uit Home/Werkdruk vielen.
            const subOwners = [...new Set((si.ownerIds ?? []).filter(o => o && o !== 'unassigned'))]
            const parentOwners = [...new Set((Array.isArray(i.ownerIds) ? (i.ownerIds as string[]) : [])
              .filter(o => o && o !== 'unassigned'))]
            const owners = subOwners.length > 0
              ? subOwners
              : parentOwners.length > 0
                ? parentOwners
                : ['unassigned']  // valt door naar de Unassigned-rij in /planning
            return {
              id:        `${boardName}__${i.id}__si${origIdx}`,
              completionParentItemId: i.id as string,
              ...(si.id ? { completionSubitemId: si.id } : {}),
              // Subitem-bar toont alleen de subitem-naam — niet "Parent ·
              // Subitem". User vond 't dubbel: "het hoofditem staat er nu
              // ook". Subitem-naam is meestal duidelijk genoeg op zichzelf
              // ('Boekomslag v2'); voor extra context kun je 'm openklikken.
              // Bestaande subitems hebben mogelijk nog 'wo 3 jun' (date-
              // label) als naam uit een vorige sync. Detecteer dat patroon
              // en val terug op parent-naam zodat we niet wachten op de
              // volgende sync-write.
              name:      (si.name && !/^[a-z]{2,3}\s+\d{1,2}(\s+[a-z.]+)?$/i.test(si.name.trim()))
                           ? si.name
                           : (i.name as string),
              board:     boardName,
              group:     g.name,
              color:     itemColor,
              ownerIds:  owners,
              // Opgeslagen verdelingen kunnen achterlopen wanneer het totaal
              // later is aangepast. Planning mag nooit meer uren tonen dan
              // het subitem zelf bevat.
              ownerHours: normalizeProjectOwnerHours(owners, Number(si.estHours) || 0, si.ownerHours),
              ownerDayOffsets: (si as Pick<Project, 'ownerDayOffsets'>).ownerDayOffsets,
              ownerWorkPeriods: (si as Pick<Project, 'ownerWorkPeriods'>).ownerWorkPeriods,
              googleParticipantIds: si.googleParticipantIds ?? (i.googleParticipantIds as string[] | undefined),
              googleCalendarMemberIds: si.googleCalendarMemberIds ?? (i.googleCalendarMemberIds as string[] | undefined),
              startDate: si.startDate ?? null,
              endDate:   si.endDate ?? si.startDate ?? null,
              startTime: si.startTime ?? null,
              endTime:   si.endTime ?? null,
              estHours:  Number(si.estHours) || 0,
              // Een Google parent is een hele terugkerende reeks. Een oude
              // Done-status op die parent mag daarom nooit alle toekomstige
              // occurrences afvinken; elke Google-occurrence bepaalt z'n
              // eigen status. Voor handmatige parents blijft overerving wel
              // logisch en behouden we het bestaande gedrag.
              status:    ((si.status ?? '') === 'Done' ||
                           ((i.source as string) !== 'google' && (i.status as string) === 'Done'))
                           ? 'done' : 'active',
              source:    si.source ?? (i.source as 'manual' | 'google' | undefined),
              externalLink: si.externalLink ?? (i.externalLink as string | undefined),
              externalSyncedAt: si.externalSyncedAt ?? (i.externalSyncedAt as string | undefined),
              meetLink:  ((si as { meetLink?: string }).meetLink) ?? (i.meetLink as string | undefined),
              deadline: si.deadline ?? null,
              parentDeadline: i.deadline as string | null,
              parentProjectId: `${boardName}__${i.id}`,
              parentProject: {
                id: `${boardName}__${i.id}`, completionParentItemId: i.id as string,
                name: i.name as string, board: boardName, group:g.name, color:itemColor,
                ownerIds: (i.ownerIds as string[]) ?? [],
                startDate: (i.startDate as string | null) ?? null,
                endDate: (i.endDate as string | null) ?? null,
                deadline: (i.deadline as string | null) ?? null,
                estHours: Number(i.estHours) || 0,
                status: i.status === 'Done' ? 'done' : 'active',
                source: i.source as 'manual' | 'google' | undefined,
              },
              parentName: i.name as string,
            }
          })

          // Subitems zijn de uitsplitsing van het hoofdtotaal, niet extra
          // uren erbovenop. Voorbeeld uit de Agenda: parent 88u met subs
          // 80u + 8u is samen 88u, niet 176u. Alleen ongedateerde subitems
          // hebben nog een parent-project nodig omdat zij niet zelfstandig
          // op de tijdlijn geplaatst kunnen worden.
          const manualSubitems = subs.filter(si => si.source !== 'google')
          const undatedManualHours = manualSubitems
            .filter(si => !si.startDate && !si.endDate && (si.status ?? '') !== 'Done')
            .reduce((sum, si) => sum + (Number(si.estHours) || 0), 0)
          const undatedGoogleHours = subs
            .filter(si => si.source === 'google' && !si.startDate && !si.endDate && (si.status ?? '') !== 'Done')
            .reduce((sum, si) => sum + (Number(si.estHours) || 0), 0)
          // Een Google recurring-parent is uitsluitend een container. Google
          // Sync bewaart op die hoofdrij historisch ook het serietotaal,
          // terwijl iedere occurrence al als gedateerd subitem aanwezig is.
          // Dat parenttotaal nogmaals als project toevoegen veroorzaakte
          // bijvoorbeeld 40u Weekstart bovenop de echte afspraak van 1,5u.
          const manualSubitemsTotal = manualSubitems.reduce((sum, si) => sum + (Number(si.estHours) || 0), 0)
          const parentHours = (i.source as string) === 'google'
            ? 0
            : (manualSubitemsTotal > 0
                ? undatedManualHours
                : (Number(i.estHours) || 0)) + undatedGoogleHours
          if (parentHours <= 0 || (!i.startDate && !i.endDate)) return datedProjects

          const parentOwners = [...new Set((Array.isArray(i.ownerIds) ? (i.ownerIds as string[]) : [])
            .filter(o => o && o !== 'unassigned'))]
          const ownerIds = parentOwners.length > 0 ? parentOwners : ['unassigned']
          const ownerHours = normalizeProjectOwnerHours(
            ownerIds,
            parentHours,
            i.ownerHours as Record<string, number> | undefined,
          )

          return [{
            id: `${boardName}__${i.id}`,
            completionParentItemId: i.id as string,
            deadline: i.deadline as string | null,
            name: i.name as string,
            board: boardName,
            group: g.name,
            color: itemColor,
            ownerIds,
            startDate: (i.startDate as string | null) ?? (i.endDate as string | null) ?? null,
            endDate: (i.endDate as string | null) ?? (i.startDate as string | null) ?? null,
            startTime: (i.startTime as string | null | undefined) ?? null,
            endTime: (i.endTime as string | null | undefined) ?? null,
            estHours: parentHours,
            ownerHours,
            ownerDayOffsets: i.ownerDayOffsets as Project['ownerDayOffsets'],
            ownerWorkPeriods: i.ownerWorkPeriods as Project['ownerWorkPeriods'],
            googleParticipantIds: i.googleParticipantIds as string[] | undefined,
            googleCalendarMemberIds: i.googleCalendarMemberIds as string[] | undefined,
            status: (i.status as string) === 'Done' ? 'done' : 'active',
            source: (i.source as 'manual' | 'google' | undefined),
            externalLink: (i.externalLink as string | undefined),
            externalSyncedAt: (i.externalSyncedAt as string | undefined),
            meetLink: (i.meetLink as string | undefined),
          }, ...datedProjects]
        }
        const activeSubs = subs.filter(si => (si.status ?? '') !== 'Done')
        // Zodra subitems echte uren bevatten zijn zij de bron. De waarde op
        // de hoofdregel is dan het rollup-totaal en mag niet nogmaals worden
        // toegevoegd. Alleen 0u-placeholder-subs vallen terug op de parent.
        const hours = itemRollupHours(i, activeSubs)
        // Owners zonder eigenaar landen op 'unassigned' zodat ze in de
        // planning onder de Unassigned-rij verschijnen i.p.v. uit beeld
        // te verdwijnen.
        const rawOwners = [...new Set((Array.isArray(i.ownerIds) ? (i.ownerIds as string[]) : []).filter(o => o && o !== 'unassigned'))]
        const ownerIds = rawOwners.length > 0 ? rawOwners : ['unassigned']
        return [{
          id: `${boardName}__${i.id}`,
          completionParentItemId: i.id as string,
          deadline: i.deadline as string | null,
          name: i.name as string,
          board: boardName,
          group: g.name,
          color: itemColor,
          ownerIds,
          startDate: i.startDate as string | null,
          endDate:   i.endDate   as string | null,
          startTime: (i.startTime as string | null | undefined) ?? null,
          endTime:   (i.endTime   as string | null | undefined) ?? null,
          estHours:  hours,
          ownerDayOffsets: i.ownerDayOffsets as Project['ownerDayOffsets'],
          ownerWorkPeriods: i.ownerWorkPeriods as Project['ownerWorkPeriods'],
          // De owner-verdeling is afgeleid van het actuele totaal. Oude
          // verdelingen (bijv. 88u nadat het item naar 56u is verlaagd)
          // mogen de workload niet opnieuw ophogen.
          ownerHours: normalizeProjectOwnerHours(
            ownerIds,
            hours,
            i.ownerHours as Record<string, number> | undefined,
          ),
          googleParticipantIds: i.googleParticipantIds as string[] | undefined,
          googleCalendarMemberIds: i.googleCalendarMemberIds as string[] | undefined,
          status:    (i.status as string) === 'Done' ? 'done' : 'active',
          source:        (i.source as 'manual' | 'google' | undefined),
          externalLink:  (i.externalLink as string | undefined),
          externalSyncedAt: (i.externalSyncedAt as string | undefined),
          meetLink:      (i.meetLink as string | undefined),
          createdAt:     (i.createdAt as string | undefined),
        }]
      })
  )

  // Oudere sync-rijen kunnen nog geen source='google' hebben, terwijl de
  // synchronisatietijd of Calendar-link wel ondubbelzinnig laat zien dat ze
  // uit Google komen. Normaliseer die eerst; anders belandt de nieuwe rij in
  // de G-teller en blijft de legacy-rij daarnaast als gewone gekleurde balk
  // staan — dezelfde afspraak wordt dan twee keer getoond.
  const isGoogleBacked = (p: Project): boolean =>
    p.source === 'google' ||
    /__it_g_|__gcal_/i.test(p.id) ||
    Boolean(p.meetLink) ||
    Boolean(p.externalSyncedAt) ||
    /(^|\.)(calendar|meet)\.google\.com$/i.test(safeHost(p.externalLink)) ||
    (/^(www\.)?google\.com$/i.test(safeHost(p.externalLink)) && /\/calendar\//i.test(safePath(p.externalLink)))
  const normalizedProjects = projects.map(p =>
    isGoogleBacked(p) && p.source !== 'google' ? { ...p, source: 'google' as const } : p)

  // Google kan bij een wijziging in deelnemers dezelfde afspraak tijdelijk
  // onder een nieuwe technische serie-ID aanbieden. Dedupliceren op iCalUID
  // helpt dan niet, maar de daadwerkelijke occurrence is nog steeds gelijk:
  // dezelfde titel, datum en tijd. Toon daarvan alleen de laatst gesyncte rij.
  // Handmatige items blijven volledig buiten deze deduplicatie.
  const winnerByOccurrence = new Map<string, Project>()
  const occurrenceKey = (p: Project): string | null => {
    if (!isGoogleBacked(p) || (!p.startDate && !p.endDate)) return null
    const title = p.name.toLowerCase().trim().replace(/\s*\(\d+\s*[x×]\)\s*$/u, '')
    return [title, p.startDate ?? '', p.endDate ?? '', p.startTime ?? '', p.endTime ?? ''].join('|')
  }
  const syncTime = (p: Project): number => {
    const ms = p.externalSyncedAt ? Date.parse(p.externalSyncedAt) : 0
    return Number.isFinite(ms) ? ms : 0
  }
  for (const project of normalizedProjects) {
    const key = occurrenceKey(project)
    if (!key) continue
    const current = winnerByOccurrence.get(key)
    if (!current || syncTime(project) > syncTime(current) ||
        (syncTime(project) === syncTime(current) && project.id < current.id)) {
      winnerByOccurrence.set(key, project)
    }
  }
  return normalizedProjects.filter(project => {
    const key = occurrenceKey(project)
    return !key || winnerByOccurrence.get(key)?.id === project.id
  })
}

function safeHost(url: string | undefined): string {
  if (!url) return ''
  try { return new URL(url).hostname }
  catch { return '' }
}

function safePath(url: string | undefined): string {
  if (!url) return ''
  try { return new URL(url).pathname }
  catch { return '' }
}

/** Returns the Monday of the week containing `date` */
export function getWeekStart(date: Date): Date {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  const day = d.getDay() // 0 = Sun
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  return d
}

/** Returns an array of `count` week-start Dates, starting from `from` */
export function getWeeks(from: Date, count: number): Date[] {
  const start = getWeekStart(from)
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(start)
    d.setDate(d.getDate() + i * 7)
    return d
  })
}

const NL_MONTHS = ['jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec']

/** ISO week number (Mon = start of week) */
export function isoWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
}

export type WeekLabel = {
  weekNum: string   // "W18"
  range: string     // "apr. 27 – 3"
  weekStart: Date
  isCurrentWeek: boolean
}

export function getWeekLabel(weekStart: Date): WeekLabel {
  const weekEnd = new Date(weekStart)
  weekEnd.setDate(weekStart.getDate() + 6)

  const startDay   = weekStart.getDate()
  const startMonth = NL_MONTHS[weekStart.getMonth()]
  const endDay     = weekEnd.getDate()
  const endMonth   = NL_MONTHS[weekEnd.getMonth()]

  const range =
    weekStart.getMonth() === weekEnd.getMonth()
      ? `${startMonth}. ${startDay} – ${endDay}`
      : `${startMonth}. ${startDay} – ${endDay} ${endMonth}.`

  const now = new Date()
  const isCurrentWeek =
    weekStart <= now && now < new Date(weekStart.getTime() + 7 * 86400000)

  return {
    weekNum: `W${isoWeekNumber(weekStart)}`,
    range,
    weekStart,
    isCurrentWeek,
  }
}

export type ProjectContribution = {
  project: Project
  hours: number
}

// Telt de geplande werkdagen (Ma-Vr) tussen twee datums. Vakantie telt
// daarnaast als geblokkeerde capaciteit; overlappende projecten moeten
// zichtbaar blijven als overboeking, niet op die dagen 0 uur worden.
function countWorkdays(startMs: number, endMs: number): number {
  if (endMs < startMs) return 0
  let count = 0
  const start = new Date(startMs); start.setHours(0, 0, 0, 0)
  const end   = new Date(endMs);   end.setHours(0, 0, 0, 0)
  // Stap door lokale kalenderdagen. Een vaste 24-uursstap raakt uit fase bij
  // zomer-/wintertijd en kan werkdagen dubbel tellen of overslaan.
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay()                       // 0=Sun..6=Sat
    if (dow === 0 || dow === 6) continue          // weekend altijd uit
    count++
  }
  return count
}

/**
 * De uren die op een vrij-item staan voor deze persoon.
 *
 * Niet delen door het aantal mensen: twee collega's die samen een dag
 * reizen zijn allebei die dag weg, ieder een hele dag. Staat er niets,
 * dan geeft dit 0 en valt de berekening terug op de hele werkdag.
 */
export function vrijOwnHours(
  project: Pick<Project, 'ownerHours' | 'estHours'>, memberId: string,
): number {
  const eigen = project.ownerHours && memberId in project.ownerHours
    ? Number(project.ownerHours[memberId])
    : NaN
  return Number.isFinite(eigen) ? eigen : (Number(project.estHours) || 0)
}

/**
 * Hours a specific project contributes to `memberId` in the week starting `weekStart`.
 * Hours are distributed evenly across WORKING DAYS (Mon-Fri) of the project timeline,
 * then the overlap with the given week is taken, split equally among owners.
 */
// Zonder keuze lopen de uren over de hele tijdlijn. Bestaande, expliciet
// verschoven blokken behouden hun oude periode tot iemand deze aanpast.
export function ownerBlock(p: Project, member: string, offset = p.ownerWorkPeriods?.[member]?.start ?? p.ownerDayOffsets?.[member], category?: string | null, duration = p.ownerWorkPeriods?.[member]?.span) {
  if (!Number.isFinite(offset) || !p.startDate || !p.endDate || p.startTime ||
      p.source === 'google' || !p.ownerIds.includes(member) || p.ownerIds.length < 2 ||
      p.estHours <= 0 || isBirthdayReminder(p.name) || blocksWorkCapacity(p, category) ||
      (category ?? effectiveCategory({ name: p.name, hours: p.estHours, source: p.source })) === 'meeting') return null
  const hours = p.ownerHours?.[member] ?? p.estHours / p.ownerIds.length
  if (!(hours > 0)) return null
  const days: string[] = []
  const end = new Date(p.endDate + 'T12:00:00Z')
  for (const d = new Date(p.startDate + 'T12:00:00Z'); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() % 6 !== 0) days.push(d.toISOString().slice(0, 10))
  }
  if (days.length < 2) return null
  const legacy = p.ownerDayOffsets?.[member] != null && !p.ownerWorkPeriods?.[member]
  const span = Number.isFinite(duration) && duration! > 0 ? Math.min(days.length, duration!)
    : legacy ? Math.min(days.length, days.length * hours / p.estHours) : days.length
  const max = days.length - span
  const start = Math.max(0, Math.min(max, offset!))
  const stop = start + span
  return {
    days, hours, start, span, max,
    startDate: days[Math.floor(start + 1e-8)],
    endDate: days[Math.ceil(stop - 1e-8) - 1],
  }
}

export type OwnerBlock = NonNullable<ReturnType<typeof ownerBlock>>

export function adjustOwnerBlock(block: OwnerBlock, mode: 'move' | 'resize-start' | 'resize-end', delta: number) {
  if (mode === 'move') return { start: snapOwnerOffset(block.start + delta, block.max), span: block.span }
  const days = block.days.length
  const start = Math.min(days - 1, Math.round(block.start))
  const end = Math.max(start + 1, Math.min(days, Math.round(block.start + block.span)))
  const from = mode === 'resize-start' ? Math.max(0, Math.min(end - 1, start + Math.round(delta))) : start
  const to = mode === 'resize-end' ? Math.max(from + 1, Math.min(days, end + Math.round(delta))) : end
  return { start: from, span: to - from }
}

export function snapOwnerOffset(raw: number, max: number) {
  // Ook een fractie van de laatste dag kan tegen de rechterrand liggen.
  return raw >= (Math.ceil(max) - 1 + max) / 2 ? max : Math.max(0, Math.round(raw))
}

export function blockHours(block: OwnerBlock, from: Date, until: Date) {
  const iso = (d: Date) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
  const first = iso(from), last = iso(until)
  // Rond cumulatief af: ook bij een halve werkdag of 3 weken telt
  // de som van de losse cellen precies op tot het eigen urenaandeel.
  const cumulative = (n: number) => Math.round(10 * block.hours * Math.min(1, Math.max(0, (n - block.start) / block.span)))
  const before = block.days.findIndex(day => day >= first)
  if (before < 0 || block.days[before] > last) return 0
  const after = block.days.findIndex(day => day > last)
  return (cumulative(after < 0 ? block.days.length : after) - cumulative(before)) / 10
}

export function projectHoursInWeek(
  project: Project,
  memberId: string,
  weekStart: Date,
  // Category-override voor dit project ('vrij' | 'meeting' | ... | undefined).
  // Zonder deze param viel de vrij-detectie hieronder terug op alleen
  // naam-patroon-matching — items die de gebruiker via de planning-popup
  // hándmatig op 'vrij' heeft gezet (bv. 'Zwitserland' i.p.v. 'Vakantie')
  // werden dan gemist en telden 0u i.p.v. hun echte uren. Optioneel zodat
  // bestaande callers die 'm niet meegeven gewoon op naam-matching vallen.
  categoryOverride?: string | null,
): number {
  if (isBirthdayReminder(project.name)) return 0
  if (!project.ownerIds.includes(memberId)) return 0
  if (!project.startDate || !project.endDate) return 0

  const pStart = new Date(project.startDate)
  const pEnd   = new Date(project.endDate)
  pEnd.setHours(23, 59, 59, 999)

  const wStart = new Date(weekStart)
  const wEnd   = new Date(weekStart)
  wEnd.setDate(wEnd.getDate() + 6)
  wEnd.setHours(23, 59, 59, 999)
  const block = ownerBlock(project, memberId, undefined, categoryOverride)
  if (block) return blockHours(block, wStart, wEnd)

  // No overlap
  if (wEnd < pStart || wStart > pEnd) return 0

  const overlapStart = wStart > pStart ? wStart : pStart
  const overlapEnd   = wEnd   < pEnd   ? wEnd   : pEnd

  // Verdeel over dezelfde werkdagen die de planning daadwerkelijk toont.
  // De oude kalenderdag-noemer telde weekenden wel mee, terwijl die dagen
  // vervolgens nergens uren kregen. Daardoor werd bv. 10u van ma-zo als
  // slechts 7,1u zichtbaar. Met dezelfde filter voor totaal én overlap
  // blijft de som over alle zichtbare cellen exact gelijk aan myShare.
  //
  // Dezelfde categoriedetectie geldt voor naam, override en groepsnaam;
  // een vakantieblok met een neutrale titel telt daardoor eveneens mee.
  // Een Google-afspraak blijft een meeting, ook wanneer een oude of
  // handmatig verplaatste rij toevallig in de groep 'Vrij' staat. Anders
  // wordt een check-in van een halfuur als een volledige vrije werkdag van
  // 8 uur geteld. Een expliciete Vrij-keuze of een duidelijke vakantietitel
  // blijft wel gewoon leidend.
  const isVrij = blocksWorkCapacity(project, categoryOverride)
  const totalWork = countWorkdays(pStart.getTime(), pEnd.getTime())
  if (totalWork === 0) return 0
  const overlapWork = countWorkdays(overlapStart.getTime(), overlapEnd.getTime())
  if (overlapWork === 0) return 0

  // Vrij blokkeert beschikbaarheid: reken 8u per vrije werkdag voor iedere
  // toegewezen persoon. Google all-day events hebben vaak estHours=0 en
  // verdwenen daardoor eerder ten onrechte uit de belasting. Staan er op
  // een eigen item wél uren, dan tellen die — zie vrijHoursForOverlap.
  if (isVrij) return vrijHoursForOverlap({
    overlapWorkdays: overlapWork,
    totalWorkdays: totalWork,
    ownHours: vrijOwnHours(project, memberId),
    allowOwnHours: project.source !== 'google',
  })

  // Per-owner override: if ownerHours[memberId] is set, that's this owner's
  // share. Otherwise split estHours evenly across owners.
  const myShare = project.ownerHours && memberId in project.ownerHours
    ? Number(project.ownerHours[memberId]) || 0
    : project.estHours / Math.max(project.ownerIds.length, 1)
  if (myShare === 0) return 0

  const fraction        = overlapWork / totalWork
  const result          = fraction * myShare

  return Math.round(result * 10) / 10
}

export function blocksWorkCapacity(
  project: Pick<Project, 'name' | 'group' | 'source' | 'estHours'>,
  categoryOverride?: string | null,
): boolean {
  if (categoryOverride) return categoryOverride === 'vrij'
  if (project.source === 'google') {
    return effectiveCategory({ name: project.name, hours: project.estHours, source: project.source }) === 'vrij'
  }
  return isVrijItem(project)
}

/** All project contributions for one member in one week */
export function memberContributions(
  projects: Project[],
  memberId: string,
  weekStart: Date,
  options?: { acceptedGoogleOnly?: boolean },
): ProjectContribution[] {
  // Eén keer laden i.p.v. per project — dit loopt over alle projects ×
  // members × weken in de planning-grid, dus een localStorage-read per
  // item zou nodeloos vaak herhalen.
  const overrides = loadCategoryOverrides()
  return projects
    .filter(project => countsAsAcceptedWork(project, memberId, options?.acceptedGoogleOnly))
    .map(p => {
      const hours = projectHoursInWeek(p, memberId, weekStart, overrides[p.id])
      const block = hours > 0 && ownerBlock(p, memberId, undefined, overrides[p.id])
      return { project: block ? { ...p, startDate: block.startDate, endDate: block.endDate } : p, hours }
    })
    .filter(c => c.hours > 0)
}

export function isBirthdayReminder(name: string): boolean {
  // Herken agendatitels, geen deelwoorden zoals "verjaardagscampagne".
  const title = name.trim().replace(/[\s\p{P}\p{S}\uFE0F]+$/gu, '')
  return /(?:^|[\s(])(?:jarig+|verjaardag|birthday)$/iu.test(title)
    || /^(?:verjaardag\s+van\b|(?:verjaardag|birthday)\s*:)/iu.test(title)
}

/** Telt deze afspraak mee als werk van dit teamlid?
 *
 *  Verjaardagen blijven agenda-items, maar leveren geen werkuren op.
 *  Google-rijen tellen pas wanneer de sync
 *  heeft vastgelegd dát dit lid de uitnodiging heeft geaccepteerd. Een
 *  handmatig behouden eigenaar die geen deelnemer (meer) is telt dus niet,
 *  en een oude rij zonder deelnemersdata evenmin.
 *
 *  Vroeger eiste deze check óók dat de afspraak uit de eigen gekoppelde
 *  agenda van dit lid kwam (`googleCalendarMemberIds`). Dat veld houdt
 *  alleen de kalender bij die als laatste synchroniseerde, dus een
 *  meeting die via de agenda van een collega binnenkwam verdween uit je
 *  eigen week terwijl 'ie in het teamoverzicht wél meetelde — precies het
 *  verschil tussen "37.7 uur" op je eigen kaart en "39u" in Overbelast.
 */
export function countsAsAcceptedWork(
  project: Pick<Project, 'name' | 'source' | 'googleParticipantIds'>,
  memberId: string,
  acceptedGoogleOnly?: boolean,
): boolean {
  if (isBirthdayReminder(project.name)) return false
  if (!acceptedGoogleOnly) return true
  if (project.source !== 'google') return true
  return Array.isArray(project.googleParticipantIds) && project.googleParticipantIds.includes(memberId)
}

/** Total hours for one member in one week */
export function memberTotalHours(
  projects: Project[],
  memberId: string,
  weekStart: Date,
): number {
  return memberContributions(projects, memberId, weekStart)
    .reduce((s, c) => s + c.hours, 0)
}
