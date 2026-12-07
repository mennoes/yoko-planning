import type { BoardGroup, BoardItem, SubItem } from './boards'
import { supabase } from './supabase'
import { readBoardItems } from './boardItemReads'
import { getCurrentUserId, knownSyncUserId } from './sync'
import { getBoardIds, getBoardConfig } from './boardsRegistry'
import { normalizeTitle } from './subitemRules'
import { preserveStoredHistory } from './googleMeetingHistory'
import { emitBoardSaveStatus } from './boardSaveStatus'
import { logItemActivity } from './itemActivity'
import { mergeBoardRowAgainstRemote } from './boardRowMerge'
import { revertBoardChange } from './boardUndo'

// Filtert dubbele subitems eruit. Door historische sync-bugs én oude
// migraties van Google-id-vormen (it_g_{ev.id} → it_g_{iCalUID}) konden
// twee subitems naast elkaar belanden die feitelijk hetzelfde event waren.
//
// Dedupe-strategie:
//   1. Hard dedup op id (literal duplicate).
//   2. Bij gelijke naam + start + end (different id) HOUDEN WE de variant
//      met de meest 'rijke' status — anders verdwijnt een door de
//      gebruiker handmatig op Done gezette subitem permanent zodra een
//      sync z'n eigen variant met lege status ernaast plaatst.
//      Prioriteit: Done > Stuck > Working on… > Doorlopend > rest > leeg.
function statusRank(status: string | undefined | null): number {
  const s = (status ?? '').trim()
  if (s === 'Done')          return 5
  if (s === 'Stuck')         return 4
  if (s === 'Working on...') return 3
  if (s === 'Doorlopend')    return 2
  if (s)                     return 1
  return 0
}
function dedupeSubitems(subs: SubItem[] | undefined): SubItem[] | undefined {
  if (!subs || subs.length < 2) return subs
  const seenIds = new Set<string>()
  // keyToIdx: snel kunnen kijken of we al een sub met deze key in `out`
  // hebben, en zo ja: 'm vervangen door de rijkere variant i.p.v. de
  // nieuwe te droppen.
  const keyToIdx = new Map<string, number>()
  const out: SubItem[] = []
  for (const s of subs) {
    const id = s?.id
    if (id && seenIds.has(id)) continue
    const name = (s?.name ?? '').trim().toLowerCase()
    const key  = name ? `${name}|${s?.startDate ?? ''}|${s?.endDate ?? ''}` : ''
    if (key && keyToIdx.has(key)) {
      const existingIdx = keyToIdx.get(key)!
      const existing = out[existingIdx]
      const preferred = Object.values(s).filter(v => v !== undefined && v !== null && v !== '').length >
        Object.values(existing).filter(v => v !== undefined && v !== null && v !== '').length ? s : existing
      const other = preferred === s ? existing : s
      out[existingIdx] = {
        ...other, ...preferred,
        id: existing.id || s.id,
        status: statusRank(s.status) > statusRank(existing.status) ? s.status : existing.status,
        estHours: Math.max(Number(existing.estHours) || 0, Number(s.estHours) || 0),
        ownerIds: Array.from(new Set([...(existing.ownerIds ?? []), ...(s.ownerIds ?? [])])),
      }
      if (id) seenIds.add(id)
      continue
    }
    if (id) seenIds.add(id)
    if (key) keyToIdx.set(key, out.length)
    out.push(s)
  }
  return out
}

// ─── Per-board localStorage keys ─────────────────────────────────────────────
function key(boardName: string)      { return `yoko-board-${boardName}` }
// "Dirty" markeert dat lokale state nog niet bevestigd-gepushed is naar
// Supabase. Een pull mag deze NIET overschrijven, anders verlies je je
// eigen wijzigingen na refresh als de push wegviel.
function dirtyKey(boardName: string) { return `yoko-board-${boardName}-dirty` }
// sessionStorage-stempel bij de dirty-write. Ontbreekt deze of wijkt hij af,
// dan komt de pending cache uit een vorige browsersessie. Zo'n oude cache
// mag alleen niet-conflicterende velden aanvullen en nooit een inmiddels
// nieuwere remote Done-status/timeline terugzetten.
function dirtySessionKey(boardName: string) { return `yoko-board-${boardName}-dirty-session` }
// "Pulled" bewaart de laatste-geziene REMOTE state. Diff tegen deze
// baseline is wat we daadwerkelijk gewijzigd hebben — alleen die items
// pushen we omhoog, zodat we per ongeluk geen verse edits van andere
// users overschrijven met onze stale data.
function pulledKey(boardName: string) { return `yoko-board-${boardName}-pulled` }

// BOARD_NAMES is dynamisch — leeg op SSR, gevuld op client zodra de
// registry is geladen. Bestaande code die `for (const b of BOARD_NAMES)`
// doet werkt nog (Proxy levert array-iteratie).
export const BOARD_NAMES: string[] = new Proxy([] as string[], {
  get(_t, prop) {
    const ids = getBoardIds()
    if (prop === 'length') return ids.length
    if (prop === Symbol.iterator) return ids[Symbol.iterator].bind(ids)
    if (typeof prop === 'string' && /^\d+$/.test(prop)) return ids[Number(prop)]
    if (prop === 'map' || prop === 'filter' || prop === 'forEach' || prop === 'includes' || prop === 'indexOf' || prop === 'find' || prop === 'some' || prop === 'every' || prop === 'slice' || prop === 'concat' || prop === 'reduce') {
      const fn = ids[prop as keyof typeof ids] as unknown as (...args: unknown[]) => unknown
      return fn.bind(ids)
    }
    return (ids as unknown as Record<string | symbol, unknown>)[prop as string]
  },
})
export type BoardName = string

// ─── Load / save ──────────────────────────────────────────────────────────────
// Alleen lege concepten verbergen. Zodra iemand iets invult (ook in
// een eigen kolom) is dit een echt item, ongeacht de tijdelijke titel.
function isEmptyNieuwItem(i: BoardItem): boolean {
  if ((i.name ?? '').trim() !== 'Nieuw item') return false
  return Object.entries(i).every(([key, value]) => {
    if (key === 'id' || key === 'name' || key === 'createdAt') return true
    if (value == null || value === false || value === 0) return true
    if (typeof value === 'string') return !value.trim()
    if (typeof value === 'object') return Object.keys(value).length === 0
    return false
  })
}


// In-progress 'Nieuw item'-IDs die deze tab net heeft aangemaakt. Worden
// gespaard van de auto-filter zodat addItem niet z'n eigen rij wegfiltert
// voor de user 'm een naam kan geven. Per-tab (geen localStorage) — een
// refresh wist 'm, wat ook precies de bedoeling is: een achtergebleven
// lege rij van vorige sessie verdient géén bescherming meer.
const inProgressNewItems = new Set<string>()
export function markItemInProgress(itemId: string): void {
  inProgressNewItems.add(itemId)
  // Na 60s vervalt de bescherming — meer dan voldoende om een naam te
  // typen. Daarna wordt 'ie opgeruimd zoals elke andere lege placeholder.
  setTimeout(() => inProgressNewItems.delete(itemId), 60000)
}

export function loadGroups(boardName: string, fallback: BoardGroup[]): BoardGroup[] {
  if (typeof window === 'undefined') return fallback
  try {
    const disk = localStorage.getItem(key(boardName))
    const raw = currentTabBoard(boardName, disk)?.online ?? disk
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as BoardGroup[]
    // Filter lege 'Nieuw item'-placeholders uit, tenzij ze net door deze
    // tab zijn aangemaakt (zie markItemInProgress in addItem). Anders
    // brengt een stale localStorage van vorige sessies de lege rijen
    // visueel terug — én een achtergrondpull cleant ze pas ná de eerste
    // render op.
    //
    // dedupeSubitems draaide tot nu toe alleen op de remote-pull-kant
    // (rowToItem) — een localStorage-cache van vóór die fix houdt dubbele
    // subitems dus voor altijd vast, want deze read-path overschreef ze
    // nooit. Zelfde behandeling hier zodat oude caches ook opschonen.
    // Daarnaast: hard id-dedup over ALLE groepen van dit bord heen, voor
    // het geval een item (sync- of drag-bug) in twee groepen tegelijk
    // terecht is gekomen — anders duikt 'ie dubbel op in bv. de 'Jouw
    // taken'-widget.
    const seenItemIds = new Set<string>()
    return parsed.map(g => ({
      ...g,
      items: g.items
        .filter(i => !isEmptyNieuwItem(i) || inProgressNewItems.has(i.id))
        .filter(i => { if (seenItemIds.has(i.id)) return false; seenItemIds.add(i.id); return true })
        .map(i => ({ ...i, subitems: dedupeSubitems(i.subitems) })),
    }))
  } catch { return fallback }
}

// Only edits made in this document can trigger the browser's leave warning.
// The durable dirty flags still protect all queued edits and retries.
const localUserEdits = new Map<string, string>()
const onlineOnlyEdits = new Set<string>()

export function hasPendingUserBoardEdits(): boolean {
  if (onlineOnlyEdits.size > 0) return true
  try {
    for (const [boardName, stamp] of localUserEdits) {
      if (localStorage.getItem(dirtyKey(boardName)) === stamp &&
          localStorage.getItem(key(boardName)) !== localStorage.getItem(pulledKey(boardName))) return true
    }
  } catch { /* storage can be unavailable */ }
  return false
}

function saveFromOnlineView(boardName: string, groups: BoardGroup[], view: TabBoard): void {
  const redraw = () => window.dispatchEvent(new CustomEvent('yoko-board-update', { detail: { boardName } }))
  if (onlineOnlyEdits.has(boardName)) {
    redraw()
    emitBoardSaveStatus({ boardName, state: 'saving', message: 'Wacht tot de vorige wijziging is opgeslagen en voer deze wijziging dan opnieuw in.' })
    return
  }
  onlineOnlyEdits.add(boardName)
  emitBoardSaveStatus({ boardName, state: 'saving' })
  redraw()
  void (async () => {
    try {
      // Only diff the new action against the verified view for this account.
      // Never use or replay an older, unverified local draft.
      const ok = await pushBoardSnapshot(boardName, groups, true, view)
      const refreshed = await pullBoardFromRemote(boardName, { force: true, afterInFlight: true })
      if (ok && refreshed) emitBoardSaveStatus({ boardName, state: 'saved' })
      else if (ok) emitBoardSaveStatus({ boardName, state: 'error', retryable: false, message:
        'De online wijziging is verwerkt, maar de agenda kon niet opnieuw worden geladen. Ververs de agenda.' })
    } catch {
      emitBoardSaveStatus({ boardName, state: 'error', retryable: false, message:
        'De online opslag kon niet worden bevestigd. Ververs de agenda en controleer je wijziging. Wis je sitegegevens niet.' })
    } finally {
      onlineOnlyEdits.delete(boardName)
    }
  })()
}

export function saveGroups(boardName: string, groups: BoardGroup[], options: { background?: boolean; newlyCreated?: boolean } = {}): void {
  const next = JSON.stringify(groups)
  const prev = localStorage.getItem(key(boardName))
  const tabView = currentTabBoard(boardName, prev)
  if (tabView && !options.newlyCreated) {
    if (next === tabView.online || options.background) return
    saveFromOnlineView(boardName, groups, tabView)
    return
  }
  if (!tabView && prev === next && !options.newlyCreated) {
    // Zelfde UI-state, maar een eerdere databasewrite kan zijn mislukt.
    // Dan is dit geen echte no-op: probeer de nog dirty wijziging opnieuw.
    if (localStorage.getItem(dirtyKey(boardName))) {
      emitBoardSaveStatus({ boardName, state: 'saving' })
      pushBoardToRemote(boardName, groups).then(ok => {
        if (ok && localStorage.getItem(key(boardName)) === next) {
          localStorage.setItem(pulledKey(boardName), next)
          localStorage.removeItem(dirtyKey(boardName))
          try { sessionStorage.removeItem(dirtySessionKey(boardName)) } catch {}
          emitBoardSaveStatus({ boardName, state: 'saved' })
          schedulePull(boardName)
        }
      }).catch(error => emitBoardSaveStatus({
        boardName,
        state: 'error',
        message: error instanceof Error ? error.message : 'Onbekende opslagfout',
      }))
    }
    return
  }
  const includesUserEdit = !options.background || (
    localUserEdits.has(boardName) &&
    localUserEdits.get(boardName) === localStorage.getItem(dirtyKey(boardName))
  )
  const dirtyAt = Date.now().toString()
  // Persist the marker before the draft. If storage fills up, the previous
  // (possibly offline/dirty) draft must remain unchanged, not look clean.
  const previousDirty = localStorage.getItem(dirtyKey(boardName))
  const previousBaseline = options.newlyCreated ? localStorage.getItem(pulledKey(boardName)) : null
  let stagedMarker = false, stagedBaseline = false
  try {
    if (options.newlyCreated) {
      if (previousDirty && prev) localStorage.setItem(`${key(boardName)}-unverified-${previousDirty}`, prev)
      localStorage.setItem(pulledKey(boardName), '[]')
      stagedBaseline = true
    }
    localStorage.setItem(dirtyKey(boardName), dirtyAt)
    stagedMarker = true
    localStorage.setItem(key(boardName), next)
  } catch {
    if (stagedMarker && localStorage.getItem(dirtyKey(boardName)) === dirtyAt) {
      if (previousDirty === null) localStorage.removeItem(dirtyKey(boardName))
      else localStorage.setItem(dirtyKey(boardName), previousDirty)
    }
    if (stagedBaseline && localStorage.getItem(pulledKey(boardName)) === '[]') {
      if (previousBaseline === null) localStorage.removeItem(pulledKey(boardName))
      else localStorage.setItem(pulledKey(boardName), previousBaseline)
    }
    window.dispatchEvent(new CustomEvent('yoko-board-update', { detail: { boardName } }))
    emitBoardSaveStatus({ boardName, state: 'error', retryable: false,
      message: 'Dit apparaat kon je wijziging niet bewaren. De vorige versie staat er nog. Maak ruimte op het apparaat en voer de wijziging opnieuw in; wis de sitegegevens niet.' })
    return
  }
  if (includesUserEdit) localUserEdits.set(boardName, dirtyAt)
  else localUserEdits.delete(boardName)
  if (tabView) tabBoards.delete(boardName)
  try { sessionStorage.setItem(dirtySessionKey(boardName), dirtyAt) } catch {}
  lastLocalWriteAt[boardName] = Date.now()
  emitBoardSaveStatus({ boardName, state: 'saving' })
  window.dispatchEvent(new CustomEvent('yoko-board-update', { detail: { boardName } }))
  pushBoardToRemote(boardName, groups).then(ok => {
    if (!ok) return
    // Baseline ververst naar wat we net gepusht hebben. Volgende save
    // diffen dan correct: items die we niet aanraken pushen we niet
    // mee, zodat verse edits van andere users blijven staan.
    if (localStorage.getItem(key(boardName)) === next) {
      localStorage.setItem(pulledKey(boardName), next)
      localStorage.removeItem(dirtyKey(boardName))
      try { sessionStorage.removeItem(dirtySessionKey(boardName)) } catch {}
      emitBoardSaveStatus({ boardName, state: 'saved' })
      // De save heeft online alleen onze eigen velden geschreven. Haal daarna
      // de samengevoegde staat op, zodat wijzigingen van collega's die
      // tijdens het bewerken binnenkwamen ook hier zichtbaar worden.
      schedulePull(boardName)
    }
  }).catch(error => emitBoardSaveStatus({
    boardName,
    state: 'error',
    message: error instanceof Error ? error.message : 'Onbekende opslagfout',
  }))
}

/** Maakt een 'ongedaan maken' voor de actie die zojuist is opgeslagen.
 *  Aanroepen ná saveGroups, met de staat van vlak vóór de actie. Bij het
 *  uitvoeren draait alleen die ene actie terug in de dan actuele agenda;
 *  wat collega's intussen wijzigden blijft staan. */
export function boardUndo(boardName: string, before: BoardGroup[]): () => void {
  const after = loadGroups(boardName, [])
  return () => saveGroups(boardName, revertBoardChange(loadGroups(boardName, []), before, after))
}

// ─── Remote sync ─────────────────────────────────────────────────────────────
// Verschil tussen de databaseklok en de klok van dit apparaat (ms). Wie het
// laatst schreef wordt bepaald met `updated_at`; sinds migratie 0046 zet de
// database die zelf. De eigen 'wijziging staat klaar sinds'-stempel komt van
// dit apparaat en rekenen we hiermee om, zodat een computer waarvan de klok
// voor- of achterloopt geen conflicten meer onterecht wint of verliest.
const CLOCK_OFFSET_KEY = 'yoko-server-clock-offset'
function serverClockOffset(): number {
  try {
    const value = Number(localStorage.getItem(CLOCK_OFFSET_KEY))
    return Number.isFinite(value) ? value : 0
  } catch { return 0 }
}
function noteServerClock(serverIso: unknown, requestedAt: number, receivedAt: number): void {
  const server = typeof serverIso === 'string' ? Date.parse(serverIso) : NaN
  if (!Number.isFinite(server)) return
  // De database stempelt ergens tussen versturen en ontvangen.
  const offset = Math.round(server - (requestedAt + receivedAt) / 2)
  // Zonder migratie 0046 is `updated_at` onze eigen kloktijd van vlak vóór
  // het versturen; dat geeft hooguit de netwerkvertraging en telt als 0.
  try { localStorage.setItem(CLOCK_OFFSET_KEY, String(Math.abs(offset) < 5000 ? 0 : offset)) } catch {}
}

type GoogleDbRow = {
  id?: string
  source?: string | null
  ical_uid?: string | null
  external_id?: string | null
  calendar_id?: string | null
  external_link?: string | null
  external_synced_at?: string | null
  name?: string | null
  start_date?: string | null
  extra?: Record<string, unknown> | null
}

// Legacy Google-rijen missen soms source='google', maar dragen nog wel een
// stabiele Calendar-identiteit. Normaliseer dit vóór alle bord/planning-
// berekeningen; anders telt dezelfde afspraak één keer als G-meeting én nog
// eens als gewone gekleurde projectbalk mee.
function isGoogleDbRow(r: GoogleDbRow): boolean {
  if (r.source === 'google') return true
  if (r.ical_uid || r.calendar_id || r.external_id) return true
  if (typeof r.id === 'string' && /(^|_)it_g_|^gcal_/i.test(r.id)) return true
  const link = r.external_link ?? ''
  try {
    const host = new URL(link).hostname.toLowerCase()
    if (host === 'calendar.google.com' || host === 'meet.google.com') return true
    if ((host === 'google.com' || host === 'www.google.com') && /\/calendar\//i.test(new URL(link).pathname)) return true
  } catch {}
  return typeof r.extra?.meetLink === 'string' && /(^|\.)meet\.google\.com$/i.test((() => {
    try { return new URL(String(r.extra?.meetLink)).hostname } catch { return '' }
  })())
}

/** `dagen` is uren ÷ 8 en dus vaak gebroken (60u = 7.5). Op installaties
 *  waar de kolom nog `integer` is slaan we afgerond op en zetten we de
 *  precieze waarde in extra (zie pushBoardSnapshot). Die mag de kolom
 *  alleen vervangen wanneer 'ie er ook echt naar afrondt — zo kan een oude
 *  legacy-kopie in extra nooit een later opgeslagen waarde terugdraaien. */
function dagenFromRow(column: unknown, fromExtra: unknown): number {
  const stored = Number(column ?? 0)
  const exact = Number(fromExtra)
  if (Number.isFinite(exact) && Math.round(exact) === stored) return exact
  return Number.isFinite(stored) ? stored : 0
}

function rowToItem(r: Record<string, unknown>): BoardItem {
  const googleBacked = isGoogleDbRow(r as GoogleDbRow)
  const extra = ((r.extra as Record<string, unknown>) ?? {})
  return {
    // Extra first: database columns below are authoritative. Old rows may
    // still contain legacy copies such as extra.status or extra.ownerIds;
    // those must never resurrect an earlier value after a successful save.
    ...extra,
    id:        String(r.id),
    name:      (r.name as string) ?? '',
    ownerIds:  (r.owner_ids as string[]) ?? [],
    status:    (r.status as string) ?? '',
    startDate: (r.start_date as string | null) ?? null,
    endDate:   (r.end_date as string | null) ?? null,
    deadline:  (r.deadline as string | null) ?? null,
    estHours:  Number(r.est_hours ?? 0),
    dagen:     dagenFromRow(r.dagen, extra.dagen),
    notes:     (r.notes as string | undefined) ?? undefined,
    contactpersoon: (r.contactpersoon as string | undefined) ?? undefined,
    uitzenddag:     (r.uitzenddag as string | null) ?? null,
    framelink:      (r.framelink as string | undefined) ?? undefined,
    nummers:        (r.nummers as number | undefined) ?? undefined,
    subitems:       dedupeSubitems(r.subitems as BoardItem['subitems']) ?? undefined,
    journal:        (r.journal as BoardItem['journal']) ?? undefined,
    source:         googleBacked ? 'google' : ((r.source as BoardItem['source']) ?? undefined),
    externalLink:     (r.external_link as string | undefined) ?? undefined,
    externalSyncedAt: (r.external_synced_at as string | undefined) ?? undefined,
    createdAt:        (r.created_at as string | undefined) ?? undefined,
  } as BoardItem
}

const boardReads = new Map<string, { task: Promise<boolean>; force: boolean }>()
const signatures = new Map<string, string>()
type TabBoard = { userId: string; online: string; disk: string | null; keptDraft: string | null }
const tabBoards = new Map<string, TabBoard>()
function currentTabBoard(board: string, disk: string | null): TabBoard | null {
  const view = tabBoards.get(board)
  if (!view) return null
  if (view.userId !== knownSyncUserId() || view.disk !== disk || view.keptDraft !== localStorage.getItem(dirtyKey(board))) {
    tabBoards.delete(board)
    return null
  }
  return view
}
/** The online view is valid for display. Background changes (e.g. creating
 * notifications before stamping them as delivered) also need writable storage. */
export function boardHasWritableSnapshot(board: string): boolean {
  if (typeof window === 'undefined') return false
  try { return !currentTabBoard(board, localStorage.getItem(key(board))) }
  catch { return false }
}

export async function pullBoardFromRemote(boardName: string, options: { force?: boolean; afterInFlight?: boolean } = {}): Promise<boolean> {
  if (!supabase) return false
  const userId = await getCurrentUserId()
  if (!userId) return false
  const scope = JSON.stringify([userId, boardName])
  const pending = boardReads.get(scope)
  if (pending) {
    if (!options.afterInFlight && (!options.force || pending.force)) return pending.task
    // Een geforceerde foreground-refresh die samenvalt met een gewone
    // achtergrondpull doet na die eerste request nog één echte read. Zo kan
    // de mobiele planning nooit blijven hangen op een signature-shortcut
    // die nét vóór het openen begon.
    return pending.task.catch(() => false).then(() => pullBoardFromRemote(boardName, { force: options.force }))
  }
  const task = refreshBoard(boardName, userId, scope, options.force === true)
  boardReads.set(scope, { task, force: options.force === true })
  try { return await task } finally {
    if (boardReads.get(scope)?.task === task) boardReads.delete(scope)
  }
}

async function refreshBoard(boardName: string, userId: string, scope: string, force: boolean): Promise<boolean> {
  if (!supabase) return false
  const signatureNow = async () => (await supabase!.rpc('planning_sync_signature', { board_name: boardName })).data
  let signature = await signatureNow()
  const cached = localStorage.getItem(key(boardName))
  if (!force && typeof signature === 'string' && signatures.get(scope) === signature &&
      !localStorage.getItem(dirtyKey(boardName)) && cached !== null &&
      cached === localStorage.getItem(pulledKey(boardName))) return true
  // Niet-bevestigde lokale wijzigingen mogen NOOIT worden overschreven door
  // een pull. Push 'em eerst omhoog; faalt dat, dan slaan we de pull over.
  // Unconfirmed edits never expire: retry them even after a long offline period.
  let keptDraft: string | null = null
  if (typeof window !== 'undefined') {
    const dirtyRaw = localStorage.getItem(dirtyKey(boardName))
    if (dirtyRaw) {
      let dirtyFromCurrentSession = false
      try { dirtyFromCurrentSession = sessionStorage.getItem(dirtySessionKey(boardName)) === dirtyRaw } catch {}
      // Zonder laatst-geziene remote baseline weten we niet welke delen van
      // deze cache echte edits zijn. Dit komt vooral voor op een oud/tweede
      // apparaat. Nooit zo'n volledige cache omhoog sturen: haal eerst de
      // actuele online versie op.
      if (!localStorage.getItem(pulledKey(boardName))) {
        const unverified = localStorage.getItem(key(boardName))
        if (unverified) {
          // Bewaar onbevestigde lokale inhoud zonder te gokken welke oude
          // rijen nieuwe edits zijn of ze automatisch opnieuw aan te maken.
          try { localStorage.setItem(`${key(boardName)}-unverified-${dirtyRaw}`, unverified) }
          catch { keptDraft = dirtyRaw } // Can't duplicate it: preserve both the draft AND its marker in place.
        }
        if (!keptDraft) localStorage.removeItem(dirtyKey(boardName))
      } else {
        const localRaw = localStorage.getItem(key(boardName))
        if (localRaw) {
          try {
            const localGroups = JSON.parse(localRaw) as BoardGroup[]
            const ok = await pushBoardToRemote(boardName, localGroups, {
              // Oude mobiele caches blijven als drie-weg-merge behouden,
              // maar bij een conflict is de actuele database leidend.
              preferRemoteConflicts: !dirtyFromCurrentSession,
            })
            if (!ok) return false  // push faalde, niet pullen want we zouden lokale changes verliezen
            if (localStorage.getItem(key(boardName)) === localRaw) {
              localStorage.removeItem(dirtyKey(boardName))
              try { sessionStorage.removeItem(dirtySessionKey(boardName)) } catch {}
            }
          } catch { return false }
        }
      }
    }
  }
  // Soft-deleted rijen filteren we out — die staan in de papierbak.
  const localAtReadStart = localStorage.getItem(key(boardName))
  // 'is.null'-syntax werkt via .is('deleted_at', null) in supabase-js.
  async function readSnapshot(full: boolean) {
    const { data: groupRows, error } = await supabase!
      .from('board_groups').select('id,name,color,collapsed,position').eq('board_id', boardName).is('deleted_at', null).order('position')
    if (error || !groupRows) return null
    const itemRows = await readBoardItems(supabase!, boardName, userId, full)
    return itemRows ? { itemRows, groupRows } : null
  }
  // Groepen, item-index en pagina's zijn aparte databaseverzoeken. Een
  // collega kan tussen twee verzoeken een groep of rij verplaatsen. Zo'n
  // mengvorm mag nooit als actuele agenda of nieuwe schrijf-baseline gelden.
  let snapshot = await readSnapshot(force)
  if (!snapshot) return false
  if (typeof signature === 'string') {
    const after = await signatureNow()
    if (after !== signature) {
      if (typeof after !== 'string') return false
      signature = after
      snapshot = await readSnapshot(true)
      if (!snapshot || await signatureNow() !== signature) return false
    }
  }
  if (await getCurrentUserId() !== userId) return false
  const { groupRows, itemRows } = snapshot

  // Iedereen ziet dezelfde rijen — geen per-user filtering. Sync zorgt
  // dat er één row per Google-event bestaat (canonical via iCalUID),
  // maar door eerdere restore-acties uit de papierbak kunnen legacy +
  // canonical rijen tegelijk bestaan voor hetzelfde event.
  //
  // Aggressieve dedupe-strategie voor Google-items: bouw één key per
  // rij door eerst iCalUID, dan external_id, dan name+startDate te
  // proberen. Eén vaste winner per key: eerst de canonical
  // `it_g_{iCalUID}`, daarna de laatst gesyncte variant. Duplicaten worden
  // vóór de urenberekening weggefilterd; de DB blijft intact voor herstel.
  type GoogleRow = GoogleDbRow & { id: string; name?: string; start_date?: string | null }
  function dedupeKey(row: GoogleRow): string | null {
    if (!isGoogleDbRow(row)) return null
    if (row.ical_uid) return `ical:${row.ical_uid}`
    if (row.external_id) return `ext:${row.external_id}`
    const startTime = typeof row.extra?.startTime === 'string' ? row.extra.startTime : ''
    if (row.name && row.start_date) return `ns:${row.name.toLowerCase().trim()}|${row.start_date}|${startTime}`
    return null
  }
  function preferGoogleRow(candidate: GoogleRow, current: GoogleRow): boolean {
    const canonical = (row: GoogleRow) => !!row.ical_uid && row.id === `it_g_${row.ical_uid}`
    if (canonical(candidate) !== canonical(current)) return canonical(candidate)
    const parsedCandidate = candidate.external_synced_at ? Date.parse(candidate.external_synced_at) : 0
    const parsedCurrent = current.external_synced_at ? Date.parse(current.external_synced_at) : 0
    const candidateSync = Number.isFinite(parsedCandidate) ? parsedCandidate : 0
    const currentSync = Number.isFinite(parsedCurrent) ? parsedCurrent : 0
    if (candidateSync !== currentSync) return candidateSync > currentSync
    return candidate.id < current.id
  }
  const winners = new Map<string, GoogleRow>()
  const calendarMembersByKey = new Map<string, Set<string>>()
  for (const r of itemRows) {
    const row = r as GoogleRow
    const k = dedupeKey(row)
    if (!k) continue
    const memberIds = Array.isArray(row.extra?.googleCalendarMemberIds)
      ? row.extra.googleCalendarMemberIds.filter((id): id is string => typeof id === 'string')
      : []
    const combined = calendarMembersByKey.get(k) ?? new Set<string>()
    for (const id of memberIds) combined.add(id)
    calendarMembersByKey.set(k, combined)
    const cur = winners.get(k)
    if (!cur || preferGoogleRow(row, cur)) winners.set(k, row)
  }
  const itemsByGroup = new Map<string, BoardItem[]>()
  for (const r of itemRows) {
    const row = r as Record<string, unknown> & GoogleRow
    const k = dedupeKey(row)
    if (k) {
      const winner = winners.get(k)
      if (winner && winner.id !== row.id) continue
    }
    const it = rowToItem(row)
    if (k) it.googleCalendarMemberIds = [...(calendarMembersByKey.get(k) ?? [])]
    const gid = String((row as unknown as { group_id: string }).group_id)
    const arr = itemsByGroup.get(gid) ?? []
    arr.push(it); itemsByGroup.set(gid, arr)
  }

  const groups: BoardGroup[] = (groupRows as Record<string, unknown>[]).map(r => ({
    id:        String(r.id),
    name:      (r.name as string) ?? '',
    color:     (r.color as string) ?? '#9aadbd',
    collapsed: (r.collapsed as boolean) ?? false,
    items:     itemsByGroup.get(String(r.id)) ?? [],
  }))

  // Een refresh mag geen data verwijderen. Lege placeholders alleen in
  // beeld overslaan; een collega kan dezelfde rij nog aan het invullen zijn.
  for (const g of groups) {
    g.items = g.items.filter(i => !isEmptyNieuwItem(i) || inProgressNewItems.has(i.id))
  }

  // A request started before an edit must never replace that edit on arrival.
  if (localStorage.getItem(dirtyKey(boardName)) !== keptDraft || localStorage.getItem(key(boardName)) !== localAtReadStart) {
    // Niet weggooien: de wijziging van de collega staat nog steeds online.
    // Probeer het opnieuw zodra de eigen save is afgerond.
    schedulePull(boardName, LOCAL_WRITE_LOCK_MS)
    return false
  }
  // Stempel de tijd waarop we de remote-staat hebben gezien. pushBoard-
  // ToRemote gebruikt die als cutoff voor stale-deletes — rijen NA deze
  // tijd toegevoegd door anderen worden niet stilzwijgend verwijderd.
  const serialized = JSON.stringify(groups)
  // Baseline altijd bijwerken — ook als de lokale staat identiek is —
  // zodat we weten dat we tot dit moment in sync zijn met remote.
  const oldBaseline = localStorage.getItem(pulledKey(boardName))
  const changed = localAtReadStart !== serialized
  const previousTab = currentTabBoard(boardName, localAtReadStart)
  const previousView = previousTab?.online ?? localAtReadStart
  try {
    if (keptDraft) throw new Error('preserve unverified local edits')
    localStorage.setItem(pulledKey(boardName), serialized)
    if (changed) localStorage.setItem(key(boardName), serialized)
  } catch {
    signatures.delete(scope)
    if (localStorage.getItem(pulledKey(boardName)) === serialized && oldBaseline !== serialized) {
      if (oldBaseline === null) localStorage.removeItem(pulledKey(boardName))
      else localStorage.setItem(pulledKey(boardName), oldBaseline)
    }
    // The complete, verified response is valid even when it cannot be
    // cached offline. Keep it for this account/tab. Leave any old draft
    // untouched and do not bless stale disk data with a fresh signature.
    tabBoards.set(boardName, { userId, online: serialized, disk: localAtReadStart, keptDraft })
    if (keptDraft && previousTab?.keptDraft !== keptDraft) {
      emitBoardSaveStatus({ boardName, state: 'error', retryable: false, message:
        'Je ziet de online agenda. Een oudere, onbevestigde lokale versie is apart gehouden en niet verstuurd. Wis de sitegegevens niet.' })
    }
    if (previousView !== serialized) window.dispatchEvent(new CustomEvent('yoko-board-update', { detail: { boardName } }))
    return true
  }
  tabBoards.delete(boardName)
  writeLastSync(boardName)
  if (typeof signature === 'string') signatures.set(scope, signature)
  else signatures.delete(scope)
  if (changed || previousView !== serialized) window.dispatchEvent(new CustomEvent('yoko-board-update', { detail: { boardName } }))
  return true
}

const STANDARD_FIELDS = new Set([
  'id','name','ownerIds','status','startDate','endDate','deadline','estHours',
  'dagen','notes','contactpersoon','uitzenddag','framelink','nummers','subitems','journal',
  'source','externalLink','externalSyncedAt',
  // createdAt is read-only: de database zet 'm zelf. Zonder deze regel
  // belandt 'ie in de extra-JSON en schrijven we 'm bij elke save terug.
  'createdAt',
  // 'ownerHours' is intentionally NOT here — it lives in the `extra` JSON
  // column since the board_items table has no dedicated column for it.
])
function itemToRow(boardName: string, groupId: string, position: number, item: BoardItem): Record<string, unknown> {
  const extra: Record<string, unknown> = {}
  for (const k of Object.keys(item)) {
    if (!STANDARD_FIELDS.has(k)) extra[k] = (item as Record<string, unknown>)[k]
  }
  return {
    id:         item.id,
    group_id:   groupId,
    board_id:   boardName,
    name:       item.name,
    owner_ids:  item.ownerIds ?? [],
    status:     item.status ?? null,
    start_date: item.startDate ?? null,
    end_date:   item.endDate ?? null,
    deadline:   item.deadline ?? null,
    est_hours:  item.estHours ?? 0,
    dagen:      item.dagen ?? 0,
    notes:      item.notes ?? null,
    contactpersoon: item.contactpersoon ?? null,
    uitzenddag:     item.uitzenddag ?? null,
    framelink:      item.framelink ?? null,
    nummers:        item.nummers ?? null,
    subitems:       dedupeSubitems(item.subitems) ?? [],
    journal:        item.journal ?? [],
    // Bronvelden expliciet meenemen. Vooral bij genormaliseerde legacy
    // Google-rijen backfillt de eerstvolgende bord-save zo source='google',
    // zodat alle clients voortaan dezelfde classificatie gebruiken.
    source:             item.source ?? null,
    external_link:      item.externalLink ?? null,
    external_synced_at: item.externalSyncedAt ?? null,
    extra,
    position,
    updated_at: new Date().toISOString(),
  }
}

function lastSyncKey(board: string): string { return `yoko-board-last-sync:${board}` }
function readLastSync(board: string): number {
  if (typeof window === 'undefined') return 0
  const v = parseInt(window.localStorage.getItem(lastSyncKey(board)) ?? '', 10)
  return Number.isFinite(v) ? v : 0
}
function writeLastSync(board: string): void {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(lastSyncKey(board), String(Date.now())) } catch {}
}

const boardPushQueue = new Map<string, Promise<boolean>>()
export function pushBoardToRemote(boardName: string, groups: BoardGroup[], options: { preferRemoteConflicts?: boolean } = {}): Promise<boolean> {
  const previous = boardPushQueue.get(boardName) ?? Promise.resolve(true)
  const task = previous.catch(() => false).then(async () => {
    // Queued callers may carry an old snapshot. Always send the newest
    // unconfirmed local state, including when retrying immediately after reload.
    const disk = localStorage.getItem(key(boardName))
    if (currentTabBoard(boardName, disk)) return false // no durable edit was staged from the online-only view
    const raw = localStorage.getItem(dirtyKey(boardName)) ? disk : null
    // A newer save may already have drained the queue while this caller
    // waited. Never replay its older snapshot over the confirmed cache.
    if (!raw && localStorage.getItem(key(boardName)) !== JSON.stringify(groups)) return true
    const latest = raw ? JSON.parse(raw) as BoardGroup[] : groups
    const ok = await pushBoardSnapshot(boardName, latest, options.preferRemoteConflicts === true)
    // Wat zojuist is bevestigd, is de nieuwe baseline, ook als er intussen
    // alweer een nieuwere lokale wijziging klaarstaat. Anders ziet de
    // volgende save onze eigen vorige save aan voor een wijziging van iemand
    // anders en kan die een tweede snelle edit op hetzelfde veld terugdraaien.
    // (Een opgeruimde, verwijderde agenda heeft geen cache meer.)
    if (ok && raw && localStorage.getItem(key(boardName)) !== null) {
      localStorage.setItem(pulledKey(boardName), raw)
    }
    // `latest` kan nieuwer zijn dan het snapshot van deze queued caller.
    // Als juist die nieuwste staat succesvol is opgeslagen, is de write
    // geslaagd. De saveGroups-caller wist dirty alleen wanneer zijn eigen
    // snapshot nog steeds de actuele lokale staat is.
    return ok
  })
  boardPushQueue.set(boardName, task)
  void task.finally(() => { if (boardPushQueue.get(boardName) === task) boardPushQueue.delete(boardName) }).catch(() => {})
  return task
}

type BoardParentState = 'ready' | 'retired' | 'error'

async function ensureBoardParentExists(boardName: string): Promise<BoardParentState> {
  if (!supabase) return 'error'
  const { data, error } = await supabase
    .from('boards')
    .select('id')
    .eq('id', boardName)
    .limit(1)
  if (error) return 'error'
  if (data?.length) return 'ready'

  // Een verse tab kan al groepen opslaan terwijl de gedeelde bord-registry
  // nog wordt opgehaald. Maak alleen een ontbrekende parent-row aan; een
  // bestaand bord schrijven we bewust niet opnieuw, zodat we nooit een verse
  // naam of kolomindeling met een oudere lokale configuratie overschrijven.
  // Aanmaken is een expliciete actie. Zelfs een oud ingebouwd bord mag
  // niet opnieuw verschijnen doordat een offline apparaat iets opslaat.
  return 'retired'
}

function discardRetiredBoardCache(boardName: string): void {
  tabBoards.delete(boardName)
  // De remote agenda én de registry-entry zijn weg: dit zijn uitsluitend
  // achtergebleven lokale snapshots/retries. Laat ze niet eindeloos toast
  // na toast produceren en voorkom dat een later nieuw bord met dezelfde
  // slug oude groepen terugkrijgt.
  const pending = localStorage.getItem(dirtyKey(boardName))
  const contents = localStorage.getItem(key(boardName))
  if (pending && contents) localStorage.setItem(`${key(boardName)}-unverified-${pending}`, contents)
  localStorage.removeItem(key(boardName))
  localStorage.removeItem(pulledKey(boardName))
  localStorage.removeItem(dirtyKey(boardName))
  try { sessionStorage.removeItem(dirtySessionKey(boardName)) } catch {}
  window.dispatchEvent(new CustomEvent('yoko-board-update', { detail: { boardName } }))
}

function sameConfirmedValue(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  // JSONB can return the keys of a subitem object in a different order.
  // Compare the values, while still checking the order of the subitems array.
  const normalize = (_key: string, value: unknown): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const record = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]))
  }
  return JSON.stringify(actual ?? null, normalize) === JSON.stringify(expected ?? null, normalize)
}

async function pushBoardSnapshot(boardName: string, groups: BoardGroup[], preferRemoteConflicts = false, onlineView?: TabBoard): Promise<boolean> {
  const fail = (message: string): false => {
    if (onlineView) message = message.replace(/ De wijziging blijft lokaal bewaard en wordt opnieuw geprobeerd\.| Je wijziging blijft lokaal bewaard; probeer opnieuw\./g, '')
    if (typeof window !== 'undefined') {
      emitBoardSaveStatus({ boardName, state: 'error', message, ...(onlineView ? { retryable: false } : {}) })
      window.dispatchEvent(new CustomEvent('yoko-push-failed', {
        detail: { boardName, message },
      }))
    }
    return false
  }
  if (!supabase) return fail('Opslaan is niet beschikbaar: databaseverbinding ontbreekt.')
  const userId = await getCurrentUserId()
  if (!userId) return fail('Opslaan is niet gelukt: je sessie is verlopen. Log opnieuw in.')
  if (onlineView && (userId !== onlineView.userId ||
      currentTabBoard(boardName, localStorage.getItem(key(boardName))) !== onlineView)) {
    return fail('De agenda is intussen gewijzigd. Controleer de actuele versie en probeer opnieuw.')
  }
  // Even when a guarded update correctly does nothing (e.g. a conflict),
  // the following pull must replace the optimistic local view.
  signatures.delete(JSON.stringify([userId, boardName]))
  const baselineRaw = onlineView?.online ?? localStorage.getItem(pulledKey(boardName))
  const pendingSince = onlineView ? 0 : Number(localStorage.getItem(dirtyKey(boardName)) ?? 0)
  let baseline: BoardGroup[]
  try {
    if (!baselineRaw) throw new Error()
    baseline = JSON.parse(baselineRaw)
    if (!Array.isArray(baseline) || !baseline.every(g => g && Array.isArray(g.items))) throw new Error()
  } catch {
    return fail('Deze agenda is nog niet online gecontroleerd. Je wijziging is lokaal bewaard; ververs de agenda.')
  }

  // SAFETY GUARD #1 — als de lokale state verdacht leeg is (geen groepen
  // EN geen items) maar de remote NIET, weigeren we de push. Dat is bijna
  // altijd een stale localStorage van een verse login die anders alle
  // bestaande data zou wegvegen via de reconcile-deletie hieronder.
  const totalLocalItems = groups.reduce((s, g) => s + g.items.length, 0)
  if (groups.length === 0 && totalLocalItems === 0) {
    const { count: remoteCount } = await supabase
      .from('board_groups').select('id', { count: 'exact', head: true })
      .eq('board_id', boardName)
    if ((remoteCount ?? 0) > 0) {
      // eslint-disable-next-line no-console
      console.warn(`[boardStore] Push abort: lokale state leeg voor '${boardName}' maar remote heeft ${remoteCount} groepen. Stale cache?`)
      return fail(`Opslaan geblokkeerd: de lokale agenda '${boardName}' is onverwacht leeg.`)
    }
  }

  // Upsert groups — alleen wat we zelf hebben gewijzigd t.o.v. de laatst
  // geziene online staat. Eerder schreef iedere item-save álle groepen
  // opnieuw weg, waardoor een verouderde tab de hernoemde, verplaatste of
  // ingeklapte groep van een collega stilletjes terugzette.
  const baselineGroups = new Map<string, string>()
  baseline.forEach((g, gi) => baselineGroups.set(g.id, JSON.stringify([g.name, g.color ?? '#9aadbd', g.collapsed ?? false, gi])))
  const groupRows = groups.map((g, gi) => ({
    id: g.id, board_id: boardName, name: g.name,
    color: g.color ?? '#9aadbd', collapsed: g.collapsed ?? false, position: gi,
  })).filter(row => baselineGroups.get(row.id) !== JSON.stringify([row.name, row.color, row.collapsed, row.position]))
  if (groups.length > 0) {
    const parentState = await ensureBoardParentExists(boardName)
    if (onlineView && parentState === 'retired') return fail('Deze agenda bestaat online niet meer. Er is niets opgeslagen.')
    if (parentState === 'retired') {
      discardRetiredBoardCache(boardName)
      return true
    }
    if (parentState === 'error') {
      return fail(`Agenda '${boardName}' voorbereiden mislukt; de groepen zijn niet opgeslagen.`)
    }
  }
  if (groupRows.length > 0) {
    const liveGroups = new Map<string, { raw: Record<string, unknown>; index: number }>()
    if (groupRows.some(row => baselineGroups.has(row.id))) {
      const { data, error } = await supabase.from('board_groups').select('id,name,color,collapsed,position')
        .eq('board_id', boardName).is('deleted_at', null).order('position')
      if (error || !data) return fail(`Groepen controleren mislukt: ${error?.message ?? 'geen antwoord'}`)
      data.forEach((g, index) => liveGroups.set(String(g.id), { raw: g, index }))
    }
    for (const row of groupRows) {
      const base = baselineGroups.get(row.id)
      if (!base) {
        // A new local id may only be INSERTED, never overwrite another
        // tab's existing group during a retry of a partial batch.
        const { error } = await supabase.from('board_groups').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
        if (error) return fail(`Groep aanmaken mislukt: ${error.message}`)
        continue
      }
      const current = liveGroups.get(row.id)
      if (!current) {
        if (onlineView) return fail('De groep is online verplaatst of verwijderd. Controleer de actuele agenda.')
        continue // explicit recovery only
      }
      const keys = ['name', 'color', 'collapsed', 'position'] as const
      const before = JSON.parse(base) as unknown[]
      const observed = [current.raw.name, current.raw.color ?? '#9aadbd', current.raw.collapsed ?? false, current.index]
      // No updated_at on groups: only patch each field the user actually
      // changed, conditional on it still matching the observed baseline.
      // A stale move therefore cannot undo a rename, or recreate a group.
      for (const [index, field] of keys.entries()) {
        if (before[index] === row[field]) continue
        if (before[index] !== observed[index]) {
          if (onlineView && row[field] !== observed[index]) return fail('De groep is intussen online gewijzigd. Controleer de actuele agenda.')
          continue
        }
        const query = supabase.from('board_groups').update({ [field]: row[field] })
          .eq('id', row.id).eq('board_id', boardName).is('deleted_at', null)
        const conditional = current.raw[field] == null ? query.is(field, null) : query.eq(field, current.raw[field])
        const { data: updated, error } = await (onlineView ? conditional.select('id') : conditional)
        if (error) return fail(`Groep opslaan mislukt: ${error.message}`)
        if (onlineView && !updated?.length) return fail('De groepswijziging is niet bevestigd. Controleer de actuele agenda.')
      }
    }
  }

  // Upsert items — maar alleen die we DAADWERKELIJK gewijzigd hebben
  // t.o.v. onze pulled-baseline. Eerder pushten we elke item uit de
  // lokale staat, wat bij twee mensen die parallel verschillende items
  // sleepten leidde tot stale-overwrites (B pushte X-oud over A's
  // verse X-update). Door alleen diffs te pushen blijven andere users
  // hun edits behouden.
  //
  // Filter lege 'Nieuw item'-placeholders out: die mogen NIET naar
  // Supabase gepusht worden. Anders re-inserteert deze upsert telkens
  // de rij die door hard-delete net was verwijderd, waardoor de empties
  // visueel terugkomen na elke refresh. inProgressNewItems-check zorgt
  // dat een net-aangemaakte rij (waar de user nog typt) wél doorgaat.
  type ItemSnap = { groupId: string; idx: number; serialized: string; item: BoardItem }
  const localSnaps = new Map<string, ItemSnap>()
  for (const g of groups) {
    g.items.forEach((it, idx) => {
      if (isEmptyNieuwItem(it) && !inProgressNewItems.has(it.id)) return
      localSnaps.set(it.id, { groupId: g.id, idx, serialized: JSON.stringify(it), item: it })
    })
  }
  const localItemIds = new Set<string>(localSnaps.keys())

  // Baseline: laatste-geziene remote state. Items die identiek zijn aan
  // de baseline overslaan we — er is niets om te pushen voor die item.
  const baselineSerialized: Map<string, { groupId: string; idx: number; serialized: string; item: BoardItem }> = new Map()
  for (const g of baseline) g.items.forEach((it, idx) => {
    baselineSerialized.set(it.id, { groupId: g.id, idx, serialized: JSON.stringify(it), item: it })
  })

  const itemRows: Record<string, unknown>[] = []
  // PRE-PUSH SAFEGUARD — detecteer subitem-loss vs baseline. Bij ELKE
  // push die subs zou wegnemen schrijven we eerst de huidige remote
  // state als snapshot weg, zodat de Recovery-picker altijd een 0-min-
  // oud herstel-punt heeft staan vlak voor de potentieel-destructieve
  // upsert. Vroeger merkten gebruikers pas DAGEN later dat een sync of
  // dedupe stilletjes had gewist — nu niet meer.
  let subitemLossDetected = false
  for (const [id, snap] of localSnaps) {
    const base = baselineSerialized.get(id)
    // Pushen wanneer: item is nieuw (geen baseline) OF inhoud/groep/
    // positie verschilt van baseline.
    const changed = !base
      || base.serialized !== snap.serialized
      || base.groupId !== snap.groupId
      || base.idx !== snap.idx
    if (changed) {
      // Subitem-count diff: baseline had méér subs dan we nu pushen?
      if (base) {
        try {
          const baseItem  = JSON.parse(base.serialized) as BoardItem
          const baseSubs  = Array.isArray(baseItem.subitems) ? baseItem.subitems.length : 0
          const localSubs = Array.isArray(snap.item.subitems) ? snap.item.subitems.length : 0
          if (baseSubs > localSubs) subitemLossDetected = true
        } catch {}
      }
      itemRows.push(itemToRow(boardName, snap.groupId, snap.idx, snap.item))
    }
  }

  if (subitemLossDetected) {
    // Best-effort: snapshot van huidige Supabase-state vóór de push.
    // Failure is geen blocker — we willen niet dat een snapshot-glitch
    // legitieme edits tegenhoudt. /api/snapshots/create draait server-side
    // met admin-rechten, pulls de live-state (= pre-push), en schrijft 'm
    // weg met trigger='manual' om de daily-idempotency te omzeilen.
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      if (token) {
        await fetch('/api/snapshots/create', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ boardId: boardName, trigger: 'manual' }),
        }).catch(() => {})
      }
    } catch {}
  }

  if (itemRows.length > 0) {
    // A stale tab must not move a row back by saving its old board snapshot.
    // Cross-board changes belong exclusively to moveItemToBoard.
    const liveColumns = 'id, board_id, group_id, position, name, owner_ids, status, start_date, end_date, deadline, est_hours, dagen, notes, contactpersoon, uitzenddag, framelink, nummers, subitems, journal, source, external_link, external_synced_at, updated_at, deleted_at, extra'
    const db = supabase
    // Keep IN filters under the HTTP URL limit when reordering/importing
    // hundreds of items. On a race reread only the rows that lost the lock.
    let pendingRows = itemRows
    for (let attempt = 0; pendingRows.length > 0; attempt++) {
      if (attempt === 3) return fail('Dit item wordt tegelijk bewerkt. Je wijziging blijft lokaal bewaard; probeer opnieuw.')
      const locations: Record<string, unknown>[] = []
      for (let offset = 0; offset < pendingRows.length; offset += 40) {
        const { data, error } = await db.from('board_items')
          .select(liveColumns).in('id', pendingRows.slice(offset, offset + 40).map(row => String(row.id)))
        if (error || !data) return fail(`Items controleren mislukt: ${error?.message ?? 'geen antwoord'}`)
        locations.push(...data)
      }
      const movedAway = new Set(locations.filter(row => row.board_id !== boardName).map(row => String(row.id)))
      const storedById = new Map((locations ?? []).map(row => [String(row.id), row as Record<string, unknown> & {
        id: string
        subitems?: SubItem[] | null
        extra?: Record<string, unknown> | null
        updated_at?: string | null
      }]))
      // Bestaat een rij online maar ontbreekt onze pulled baseline, dan is de
      // lokale kopie niet betrouwbaar genoeg om die rij te wijzigen. Alleen
      // werkelijk nieuwe ids (nog niet online) mogen zonder baseline worden
      // toegevoegd.
      const safeRows = pendingRows.filter(row => {
        const id = String(row.id)
        const stored = storedById.get(id)
        // Updates zijn geen herstelactie. Een item dat online verwijderd is,
        // mag door een oude tab nooit opnieuw worden aangemaakt of aangepast.
        if (!stored) return !baselineSerialized.has(id)
        return !stored.deleted_at && !movedAway.has(id) && baselineSerialized.has(id)
      })
      if (onlineView && safeRows.length !== pendingRows.length) {
        return fail('Een item is intussen online verplaatst of verwijderd. Controleer de actuele agenda.')
      }

      // Three-way merge: een lokale wijziging aan bijvoorbeeld notities of
      // positie mag geen nieuwere remote timeline terugzetten. Vergelijk de
      // lokale rij met de laatst opgehaalde baseline en neem voor ieder lokaal
      // ongewijzigd veld de actuele databasewaarde over.
      for (let index = 0; index < safeRows.length; index += 1) {
        const row = safeRows[index]
        const stored = storedById.get(String(row.id))
        const base = baselineSerialized.get(String(row.id))
        if (!stored || !base) continue
        const baselineRow = itemToRow(boardName, base.groupId, base.idx, base.item)
        const remoteUpdatedAt = Date.parse(stored.updated_at ?? '')
        // Is de online rij aangepast nadat deze lokale wijziging klaarstond,
        // dan wint online uitsluitend bij velden die aan beide kanten zijn
        // veranderd. Een laptop van gisteren kan zo nooit een latere Done-
        // status of timeline van de werk-pc terugzetten.
        const remoteWinsConflicts = preferRemoteConflicts || attempt > 0
          || (Number.isFinite(remoteUpdatedAt) && pendingSince > 0 && remoteUpdatedAt > pendingSince + serverClockOffset())
        const merged = mergeBoardRowAgainstRemote(row, baselineRow, stored, remoteWinsConflicts)
        if (onlineView && !sameConfirmedValue(merged, mergeBoardRowAgainstRemote(row, baselineRow, stored, false))) {
          return fail('Dit item is intussen op dezelfde plek bewerkt. De online versie is behouden; controleer de wijziging.')
        }
        safeRows[index] = merged
      }

      // SAFETY GUARD #2 — merge de live databasehistorie vlak vóór iedere
      // upsert terug. Hiermee kan een stale tab of sync-rebuild nooit oudere
      // uren wissen. Alleen een expliciete verwijdering met een tombstone in
      // dismissedInstanceIds mag een historische occurrence weghalen.
      for (const row of safeRows) {
        const stored = storedById.get(String(row.id))
        if (!stored || !Array.isArray(stored.subitems)) continue
        const extra = (row.extra && typeof row.extra === 'object' ? row.extra : {}) as Record<string, unknown>
        const dismissed = new Set(
          Array.isArray(extra.dismissedInstanceIds)
            ? extra.dismissedInstanceIds.filter((id): id is string => typeof id === 'string')
            : [],
        )
        row.subitems = preserveStoredHistory(
          Array.isArray(row.subitems) ? row.subitems as SubItem[] : [],
          stored.subitems,
          dismissed,
        )
      }
      const columns = 'id, name, owner_ids, status, start_date, end_date, deadline, est_hours, notes, subitems, extra, updated_at'
      const requestedAt = Date.now()
      const racingIds = new Set<string>()
      const confirmed = new Map<string, Record<string, unknown>>()
      // Each update must still match the exact server version used for its
      // three-way merge. No upsert: a deleted item cannot be resurrected,
      // even if another device deletes it AFTER our preflight read.
      for (let offset = 0; offset < safeRows.length; offset += 4) {
        const results = await Promise.all(safeRows.slice(offset, offset + 4).map(async (row, index) => {
          const id = String(row.id)
          const stored = storedById.get(id)
          const write = (value: Record<string, unknown>) => {
            if (!stored) return db.from('board_items').insert(value).select(columns)
            const query = db.from('board_items').update(value)
              .eq('id', id).eq('board_id', boardName).is('deleted_at', null)
            return (stored.updated_at == null ? query.is('updated_at', null) : query.eq('updated_at', stored.updated_at)).select(columns)
          }
          let result = await write(row)
          if (result.error && /invalid input syntax for type integer/i.test(result.error.message ?? '')) {
            const exact = Number(row.dagen)
            if (Number.isFinite(exact) && !Number.isInteger(exact)) {
              const extra = { ...(row.extra as Record<string, unknown> | undefined ?? {}), dagen: exact }
              const rounded = { ...row, dagen: Math.round(exact), extra }
              result = await write(rounded)
              safeRows[offset + index] = rounded
            }
          }
          if (!result.error && !result.data?.length && stored) racingIds.add(id)
          else if (!result.error && result.data?.length) confirmed.set(id, result.data[0])
          return result.error
        }))
        const error = results.find(Boolean)
        if (error) return fail(/permission|denied|RLS|policy/i.test(error.message)
          ? 'Geen rechten om dit item te wijzigen. De wijziging blijft lokaal bewaard en wordt opnieuw geprobeerd.'
          : `Opslaan mislukt: ${error.message}`)
      }
      // Een geslaagde HTTP-write is niet voldoende: bevestig de velden die de
      // gebruiker kan wijzigen met de waarden die Supabase daadwerkelijk
      // terugleest. Zo wissen we de dirty-vlag nooit op een stille no-op.
      if (safeRows.length > 0) noteServerClock(confirmed.get(String(safeRows[0].id))?.updated_at, requestedAt, Date.now())
      for (const expected of safeRows) {
        if (racingIds.has(String(expected.id))) continue
        const actual = confirmed.get(String(expected.id))
        if (!actual) return fail(`Opslaan van '${String(expected.name ?? 'item')}' kon niet worden bevestigd.`)
        const fields = ['name', 'owner_ids', 'status', 'start_date', 'end_date', 'deadline', 'est_hours', 'notes', 'subitems'] as const
        if (fields.some(field => !sameConfirmedValue(actual[field], expected[field]))) {
          return fail(`Opslaan van '${String(expected.name ?? 'item')}' week af van de gevraagde wijziging.`)
        }
        const expectedExtra = (expected.extra ?? {}) as Record<string, unknown>
        const actualExtra = (actual.extra ?? {}) as Record<string, unknown>
        for (const flag of ['nameOverride', 'datesOverride', 'hoursOverride', 'notesOverride', 'deadlineOverride', 'statusOverride'] as const) {
          if (flag in expectedExtra && !sameConfirmedValue(actualExtra[flag], expectedExtra[flag])) {
            return fail(`Opslaan van '${String(expected.name ?? 'item')}' is niet volledig bevestigd.`)
          }
        }
      }
      // Retry from the ORIGINAL local intent, never the stale merged payload.
      pendingRows = pendingRows.filter(row => racingIds.has(String(row.id)))
    }
  }

  // GEEN reconcile-deletie meer op basis van baseline-diff. Te gevaarlijk:
  // als de lokale staat tijdelijk gefilterd is (search-query, paginatie,
  // stale cache) zou een onbedoelde mass-delete plaatsvinden. Verwijderen
  // gebeurt nu uitsluitend door expliciete UI-acties via softDeleteItem.

  // OOK GEEN automatische reconcile-deletie van groepen meer. Eerder
  // werden groepen die NIET in de lokale staat zaten soft-deleted op
  // basis van een lastSync-cutoff — maar als de lokale staat tijdelijk
  // partial/gefilterd was, vlogen hele groepen + hun items uit beeld
  // (board_items met group_id van soft-deleted group worden niet meer
  // door pullBoardFromRemote opgehaald). Groepen verwijderen vereist
  // nu een expliciete UI-actie.
  return true
}

// ─── Papierbak helpers ────────────────────────────────────────────────────────
export type TrashItem = {
  id:         string
  name:       string
  boardId:    string
  groupId:    string | null
  deletedAt:  string
  groupName:  string | null
  deletedByName: string | null
  /** Voor de avatar in het activiteitenoverzicht. */
  deletedByMemberId: string | null
}

export async function loadTrash(): Promise<TrashItem[]> {
  if (!supabase) return []
  if (!await getCurrentUserId()) return []
  // Eerst proberen met deleted_by; valt 't om door schema-cache (kolom
  // bestaat nog niet, migratie 0032 niet gedraaid) dan zonder.
  let data: unknown[] | null = null
  if (deletedByColumnSupported) {
    const res = await supabase
      .from('board_items')
      .select('id, name, board_id, group_id, deleted_at, deleted_by, board_groups(name)')
      .not('deleted_at', 'is', null)
      .order('deleted_at', { ascending: false })
      .limit(500)
    if (res.error) {
      if (/column .*deleted_by.*does not exist|PGRST204|schema cache|cannot find/i.test(res.error.message ?? '')) {
        deletedByColumnSupported = false
      }
    } else {
      data = res.data as unknown[]
    }
  }
  if (!data) {
    const res = await supabase
      .from('board_items')
      .select('id, name, board_id, group_id, deleted_at, board_groups(name)')
      .not('deleted_at', 'is', null)
      .order('deleted_at', { ascending: false })
      .limit(500)
    if (res.error || !res.data) return []
    data = res.data as unknown[]
  }
  type Row = { id: string; name: string; board_id: string; group_id: string; deleted_at: string; deleted_by?: string | null; board_groups: { name: string } | { name: string }[] | null }
  const rows = data as Row[]
  // Map deleted_by (auth uid) -> member-name via de profiles-tabel.
  const uniqUids = Array.from(new Set(rows.map(r => r.deleted_by).filter((x): x is string => !!x)))
  const nameByUid = new Map<string, string>()
  const memberByUid = new Map<string, string>()
  if (uniqUids.length > 0) {
    const { data: profs } = await supabase
      .from('profiles')
      .select('user_id, name, member_id')
      .in('user_id', uniqUids)
    for (const p of (profs as { user_id: string; name: string | null; member_id: string | null }[] | null) ?? []) {
      const label = p.name ?? p.member_id ?? null
      if (label) nameByUid.set(p.user_id, label)
      if (p.member_id) memberByUid.set(p.user_id, p.member_id)
    }
  }
  return rows.map(r => ({
    id:        r.id,
    name:      r.name ?? '(naamloos)',
    boardId:   r.board_id,
    groupId:   r.group_id,
    deletedAt: r.deleted_at,
    groupName: Array.isArray(r.board_groups) ? (r.board_groups[0]?.name ?? null) : (r.board_groups?.name ?? null),
    deletedByName: r.deleted_by ? (nameByUid.get(r.deleted_by) ?? null) : null,
    deletedByMemberId: r.deleted_by ? (memberByUid.get(r.deleted_by) ?? null) : null,
  }))
}

// Restore = deleted_at op null zetten. Bij groep ook eventueel de groep
// zelf herstellen (anders is 't item een wees). De groep wordt automatisch
// hersteld als-ie nog in soft-deleted state staat.
// Bulk-restore voor alle items die binnen 'sinceMinutes' minuten zijn
// soft-deleted. Voor noodherstel wanneer 'n batch-actie te veel weghaalde.
export async function restoreRecentTrash(sinceMinutes: number): Promise<number> {
  if (!supabase) return 0
  if (!await getCurrentUserId()) return 0
  const cutoff = new Date(Date.now() - sinceMinutes * 60_000).toISOString()
  const { data: items } = await supabase
    .from('board_items')
    .select('id, board_id, group_id')
    .not('deleted_at', 'is', null)
    .gte('deleted_at', cutoff)
  if (!items || items.length === 0) return 0
  const groupIds = Array.from(new Set((items as { group_id: string }[]).map(r => r.group_id)))
  if (groupIds.length > 0) {
    await supabase.from('board_groups').update({ deleted_at: null }).in('id', groupIds).not('deleted_at', 'is', null)
  }
  const itemIds = (items as { id: string }[]).map(r => r.id)
  let { error } = await supabase.from('board_items').update({ deleted_at: null, deleted_by: null }).in('id', itemIds)
  if (error && /deleted_by/.test(error.message ?? '')) {
    ;({ error } = await supabase.from('board_items').update({ deleted_at: null }).in('id', itemIds))
  }
  if (error) return 0
  // Triggert reload op de relevante borden
  const boardIds = Array.from(new Set((items as { board_id: string }[]).map(r => r.board_id)))
  for (const b of boardIds) await pullBoardFromRemote(b).catch(() => {})
  return itemIds.length
}

export async function restoreTrashItem(itemId: string): Promise<boolean> {
  if (!supabase) return false
  if (!await getCurrentUserId()) return false
  // Haal item op + z'n originele groep + alle ACTIVE groepen van 't bord.
  const { data: itemData } = await supabase
    .from('board_items').select('group_id, board_id').eq('id', itemId).single()
  const itemRow = itemData as { group_id: string | null; board_id: string | null } | null
  if (!itemRow) return false
  const boardId = itemRow.board_id
  let targetGroupId = itemRow.group_id
  if (boardId && targetGroupId) {
    // Haal originele groep + alle huidige actieve groepen op 't bord op.
    const [{ data: origGroup }, { data: activeGroups }] = await Promise.all([
      supabase.from('board_groups').select('id, name, deleted_at').eq('id', targetGroupId).single(),
      supabase.from('board_groups').select('id, name').eq('board_id', boardId).is('deleted_at', null),
    ])
    const orig = origGroup as { id: string; name: string; deleted_at: string | null } | null
    const actives = (activeGroups as { id: string; name: string }[] | null) ?? []
    // Wanneer er een ACTIEVE groep met (bijna) dezelfde naam bestaat,
    // routeren we het herstelde item daarheen i.p.v. de oude (mogelijk
    // soft-deleted) groep weer tot leven te wekken. Voorkomt dat een
    // legacy 'Meetings'-groep terugkomt naast de bestaande 'Meetings &
    // doorlopend' wanneer items uit oude data worden gerestored.
    function normalize(s: string) {
      return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    }
    const origNorm = orig ? normalize(orig.name) : ''
    let match: { id: string; name: string } | undefined
    if (origNorm) {
      // 1. Exacte match op genormaliseerde naam
      match = actives.find(g => normalize(g.name) === origNorm)
      // 2. 'Meetings'-achtige overlap (een actieve naam bevat 'meeting'
      //    én de originele bevat 'meeting' → samenvoegen).
      if (!match && /meeting/.test(origNorm)) {
        match = actives.find(g => /meeting/.test(normalize(g.name)))
      }
      // 3. Eén actieve naam bevat de originele of vice versa
      if (!match) {
        match = actives.find(g => normalize(g.name).includes(origNorm) || origNorm.includes(normalize(g.name)))
      }
    }
    if (match && match.id !== targetGroupId) {
      // Re-route naar de bestaande actieve groep i.p.v. originele uit
      // de prullenbak halen. Wij willen geen dubbele groepen.
      targetGroupId = match.id
      await supabase.from('board_items')
        .update({ group_id: targetGroupId })
        .eq('id', itemId)
    } else if (orig?.deleted_at) {
      // Geen passende actieve groep — origineel uit prullenbak halen.
      await supabase.from('board_groups')
        .update({ deleted_at: null })
        .eq('id', orig.id)
    }
  }
  // `deleted_by` ook wissen: die vlag markeert 'door een mens weggegooid'
  // (de Google-sync laat zulke rijen met rust). Een hersteld item dat 'm
  // zou houden, zou bij een latere automatische opschoning onterecht als
  // handmatige verwijdering tellen.
  const { error } = await supabase.from('board_items')
    .update({ deleted_at: null, deleted_by: null })
    .eq('id', itemId)
  if (error && /deleted_by/.test(error.message ?? '')) {
    const retry = await supabase.from('board_items').update({ deleted_at: null }).eq('id', itemId)
    return !retry.error
  }
  return !error
}

export async function purgeTrashItem(itemId: string): Promise<boolean> {
  if (!supabase) return false
  if (!await getCurrentUserId()) return false
  const { data, error } = await supabase.from('board_items').delete().eq('id', itemId)
    .not('deleted_at', 'is', null).select('id')
  return !error && Boolean(data?.length)
}


// Verwijder een specifiek item uit een bord (soft-delete). Gebruikt
// bv. wanneer een item als subitem wordt genest onder een ander item
// — de top-level row moet dan ook in Supabase verdwijnen, want
// pushBoardToRemote upsert alleen items die in de lokale staat
// voorkomen en kent geen automatische reconcile-deletie meer.
//
// `deleted_by` registreert wie de actie deed, zodat de papierbak
// kan tonen wie 't verwijderd heeft. Migration 0032 voegt de kolom
// toe; we proberen 't met de kolom én vallen terug zonder als 't
// schema 'm nog niet kent.
export async function softDeleteGroup(groupId: string, boardName: string): Promise<boolean> {
  try {
    if (!supabase || !await getCurrentUserId()) return reportDeleteFailure(boardName, 'Groep verwijderen is niet opgeslagen: geen online sessie.')
    const { data, error } = await supabase.from('board_groups')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', groupId).eq('board_id', boardName).is('deleted_at', null).select('id')
    if (error || !data?.some(row => row.id === groupId)) {
      return reportDeleteFailure(boardName, error?.message ?? 'Groep verwijderen is niet online bevestigd.')
    }
    return true
  } catch { return reportDeleteFailure(boardName, 'Groep verwijderen is niet opgeslagen: geen verbinding.') }
}

let deletedByColumnSupported = true

function reportDeleteFailure(boardName: string, message: string): false {
  // Zelfde kanaal als een mislukte bord-save, zodat de bestaande rode
  // 'Niet online opgeslagen'-balk (met Opnieuw-knop) 't gewoon toont.
  emitBoardSaveStatus({ boardName, state: 'error', message, retryable: false })
  return false
}

/** Verwijdert één item (soft-delete, dus terug te halen via de papierbak).
 *
 *  Belangrijk: een PostgREST-update zonder matchende rij geeft GEEN error.
 *  Deze functie gaf daardoor `true` terug terwijl er niets gebeurde — het
 *  item verdween uit beeld, kwam na een refresh terug en er stond nergens
 *  een spoor van. Daarom bevestigen we nu met `.select()` dát er een rij
 *  is bijgewerkt, en zeggen we het eerlijk als dat niet zo is.
 */
export async function softDeleteItem(itemId: string, boardName = ''): Promise<boolean> {
  try { return await confirmItemDeletion(itemId, boardName) }
  catch { return reportDeleteFailure(boardName, 'Verwijderen is niet opgeslagen: geen verbinding.') }
}

async function confirmItemDeletion(itemId: string, boardName: string): Promise<boolean> {
  if (!supabase) return reportDeleteFailure(boardName, 'Verwijderen is niet opgeslagen: geen databaseverbinding.')
  const uid = await getCurrentUserId()
  if (!uid) return reportDeleteFailure(boardName, 'Verwijderen is niet opgeslagen: je sessie is verlopen. Log opnieuw in.')
  const stamp = new Date().toISOString()

  let updated: { id: string }[] | null = null
  if (deletedByColumnSupported) {
    const query = supabase.from('board_items')
      .update({ deleted_at: stamp, deleted_by: uid })
      .eq('id', itemId).is('deleted_at', null)
    if (boardName) query.eq('board_id', boardName)
    const { data, error } = await query.select('id')
    if (error) {
      // Oudere installaties missen migratie 0032. Elke foutmelding die
      // over deze kolom gaat telt; de exacte tekst verschilt per versie.
      if (/deleted_by|PGRST204|schema cache|cannot find/i.test(error.message ?? '')) {
        deletedByColumnSupported = false
      } else {
        return reportDeleteFailure(boardName, `Verwijderen is niet opgeslagen: ${error.message}`)
      }
    } else {
      updated = data as { id: string }[] | null
    }
  }
  if (!deletedByColumnSupported) {
    const query = supabase.from('board_items')
      .update({ deleted_at: stamp })
      .eq('id', itemId).is('deleted_at', null)
    if (boardName) query.eq('board_id', boardName)
    const { data, error } = await query.select('id')
    if (error) return reportDeleteFailure(boardName, `Verwijderen is niet opgeslagen: ${error.message}`)
    updated = data as { id: string }[] | null
  }
  if (updated?.some(row => row.id === itemId)) return true

  // Alleen een aantoonbaar al verwijderde rij geldt als bevestigd.
  const { data: existing, error } = await supabase.from('board_items')
    .select('id, board_id, deleted_at').eq('id', itemId).maybeSingle()
  if (error) return reportDeleteFailure(boardName, `Verwijderen is niet opgeslagen: ${error.message}`)
  // An invisible/missing row is not a confirmed delete (it may also be
  // a local creation whose insert is still in flight).
  if (existing?.deleted_at && (!boardName || existing.board_id === boardName)) return true
  return reportDeleteFailure(boardName, 'Verwijderen is niet opgeslagen: de database accepteerde de wijziging niet.')
}

// Sla item→subitem-nesting in de veilige volgorde op: eerst de target-parent
// met de nieuwe sub bevestigen, daarna pas de oude top-level rij soft-deleten.
// Bij een fout blijft hooguit tijdelijk een duplicaat staan; data kan hierdoor
// nooit meer aan beide kanten verdwijnen.
export async function persistItemNesting(
  boardName: string,
  sourceItemId: string,
  targetItemId: string,
  subitem: SubItem,
  expectedSource: BoardItem,
  sourceGroupId: string,
): Promise<boolean> {
  if (!supabase || sourceItemId === targetItemId) return false
  const uid = await getCurrentUserId()
  if (!uid) return false
  lastLocalWriteAt[boardName] = Date.now()

  // Safety snapshot vóór een structurele verplaatsing.
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (session?.access_token) {
      await fetch('/api/snapshots/create', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ boardId: boardName, trigger: 'manual' }),
      }).catch(() => {})
    }
  } catch {}

  const { data: source, error: sourceError } = await supabase.from('board_items').select('*')
    .eq('id', sourceItemId).eq('board_id', boardName).eq('group_id', sourceGroupId).is('deleted_at', null).single()
  // googleCalendarMemberIds aggregates several duplicate rows in the UI;
  // it is not the contents of this single row.
  if (sourceError || !source || typeof source.updated_at !== 'string' || !sameConfirmedValue(
    { ...rowToItem(source), googleCalendarMemberIds: undefined }, { ...expectedSource, googleCalendarMemberIds: undefined },
  )) return false
  const { data: target, error: readError } = await supabase
    .from('board_items')
    .select('id, subitems, extra, updated_at')
    .eq('id', targetItemId)
    .eq('board_id', boardName)
    .is('deleted_at', null)
    .single()
  if (readError || !target || typeof target.updated_at !== 'string') return false

  const existing = Array.isArray(target.subitems) ? target.subitems as SubItem[] : []
  const alreadyNested = existing.find(candidate =>
    candidate.id === subitem.id || candidate.sourceItemId === sourceItemId,
  )
  if (alreadyNested && !sameConfirmedValue({ ...alreadyNested, id: subitem.id }, subitem)) return false
  const nextSubitems = alreadyNested ? existing : [...existing, subitem]
  const targetExtra = ((target as { extra?: Record<string, unknown> | null }).extra ?? {})
  const sourceSeriesIds = subitem.source === 'google' && subitem.sourceItemId
    ? [...new Set([...(Array.isArray(targetExtra.googleMeetingSeriesIds) ? targetExtra.googleMeetingSeriesIds.filter((id): id is string => typeof id === 'string') : []), subitem.sourceItemId])]
    : undefined
  const { data: parentRows, error: parentError } = await supabase
    .from('board_items')
    .update({
      subitems: nextSubitems,
      extra: sourceSeriesIds ? { ...targetExtra, googleMeetingSeriesIds: sourceSeriesIds } : targetExtra,
    })
    .eq('id', targetItemId)
    .eq('updated_at', target.updated_at)
    .eq('board_id', boardName)
    .is('deleted_at', null).select('id')
  if (parentError || parentRows?.length !== 1) return false
  // Never delete a source that changed after the copy was prepared.
  const db = supabase, stamp = new Date().toISOString()
  const removeSource = (withActor: boolean) => db.from('board_items')
    .update(withActor ? { deleted_at: stamp, deleted_by: uid } : { deleted_at: stamp })
    .eq('id', sourceItemId).eq('board_id', boardName).eq('group_id', sourceGroupId)
    .eq('updated_at', source.updated_at).is('deleted_at', null).select('id')
  let removal = await removeSource(deletedByColumnSupported)
  if (deletedByColumnSupported && removal.error && /deleted_by/.test(removal.error.message)) {
    deletedByColumnSupported = false
    removal = await removeSource(false)
  }
  return !removal.error && removal.data?.length === 1
}

// Haal een eerder geneste Google-meeting veilig terug naar top-level.
// Eerst wordt de canonical rij hersteld; pas daarna verdwijnt de JSON-sub
// uit de parent. Bij een netwerkfout kan zo hooguit tijdelijk een duplicaat
// zichtbaar zijn, maar nooit de meeting zelf verdwijnen.
export async function persistGoogleSubitemPromotion(
  boardName: string,
  parentItemId: string,
  targetGroupId: string,
  subitemId: string,
  promoted: BoardItem,
  expectedSub: SubItem,
): Promise<boolean> {
  if (!supabase || promoted.source !== 'google') return false
  if (!await getCurrentUserId()) return false
  lastLocalWriteAt[boardName] = Date.now()

  const { data: parent, error: readError } = await supabase
    .from('board_items')
    .select('id, subitems, extra, updated_at')
    .eq('id', parentItemId)
    .eq('board_id', boardName)
    .is('deleted_at', null)
    .single()
  if (readError || !parent || typeof parent.updated_at !== 'string') return false
  const currentSubs = Array.isArray(parent.subitems) ? parent.subitems as SubItem[] : []
  if (!sameConfirmedValue(currentSubs.find(sub => sub.id === subitemId), expectedSub)) return false
  const sourceSeriesId = expectedSub.sourceItemId

  const restoredRow = {
    ...itemToRow(boardName, targetGroupId, 9999, promoted),
    deleted_at: null,
  }
  const { data: canonical, error: lookupError } = await supabase.from('board_items')
    .select('id,board_id,deleted_at,updated_at').eq('id', promoted.id).maybeSingle()
  if (lookupError || (canonical && (canonical.board_id !== boardName || !canonical.deleted_at || !canonical.updated_at))) return false
  const { data: restored, error: restoreError } = canonical
    ? await supabase.from('board_items').update(restoredRow).eq('id', promoted.id).eq('board_id', boardName)
      .eq('deleted_at', canonical.deleted_at).eq('updated_at', canonical.updated_at).select('id')
    : await supabase.from('board_items').insert(restoredRow).select('id')
  if (restoreError || restored?.length !== 1) return false
  const currentExtra = ((parent as { extra?: Record<string, unknown> | null }).extra ?? {})
  const seriesIds = Array.isArray(currentExtra.googleMeetingSeriesIds)
    ? currentExtra.googleMeetingSeriesIds.filter((id): id is string => typeof id === 'string')
    : []
  const { data: removed, error: parentError } = await supabase
    .from('board_items')
    .update({
      subitems: currentSubs.filter(sub => sub.id !== subitemId),
      extra: sourceSeriesId
        ? { ...currentExtra, googleMeetingSeriesIds: seriesIds.filter(id => id !== sourceSeriesId) }
        : currentExtra,
    })
    .eq('id', parentItemId)
    .eq('updated_at', parent.updated_at)
    .eq('board_id', boardName)
    .is('deleted_at', null).select('id')
  return !parentError && removed?.length === 1
}

type BoardChannel = { channel: ReturnType<NonNullable<typeof supabase>['channel']>; refs: number }
const channelByBoard: Record<string, BoardChannel> = {}

// Debounce realtime-triggered pulls. 150ms is genoeg om een batch
// (zoals Google-sync van 50 items) te dedupen zonder zichtbare delay
// voor een enkele timeline-edit. Eerder stond dit op 600ms — dat voelde
// na elke collega-edit traag.
const pullTimers: Record<string, ReturnType<typeof setTimeout>> = {}
// Per-bord write-lock: na een lokale save (delete, edit, prune) stellen
// we realtime-pulls 3 seconden uit. Anders kan een pull binnen 150ms een
// item-rij ophalen vlak voordat softDeleteItem de deleted_at heeft gezet
// — de rij komt dan even terug en verdwijnt pas na de volgende sync.
// Vooral merkbaar bij batch-deletes (pruning van lege 'Nieuw item' rijen).
const lastLocalWriteAt: Record<string, number> = {}
const LOCAL_WRITE_LOCK_MS = 3000
export function markBoardLocalWrite(boardName: string): void {
  lastLocalWriteAt[boardName] = Date.now()
}
// Realtime-events komen per gewijzigde rij binnen. Eén save van een collega
// kan er tientallen opleveren; die bundelen we tot één keer bijlezen.
const REALTIME_PULL_DELAY_MS = 1200
// Borden die wijzigden terwijl dit tabblad op de achtergrond stond. Een
// verborgen tabblad leest niets bij: dat scheelt databaseverkeer voor
// iedereen die de planner de hele dag open heeft staan. Zodra het tabblad
// weer in beeld komt, halen we precies deze borden één keer op.
const stalePulls = new Set<string>()
let staleListenerInstalled = false
function pullWhenVisibleAgain(boardName: string) {
  stalePulls.add(boardName)
  if (staleListenerInstalled) return
  staleListenerInstalled = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    const boards = [...stalePulls]
    stalePulls.clear()
    boards.forEach(name => schedulePull(name))
  })
}
function schedulePull(boardName: string, delayMs = 150) {
  if (typeof window === 'undefined' || pullTimers[boardName]) return
  pullTimers[boardName] = setTimeout(() => {
    delete pullTimers[boardName]
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      pullWhenVisibleAgain(boardName)
      return
    }
    // Uitstellen, niet overslaan. Eerder verviel de pull hier helemaal: een
    // wijziging van een collega die binnen 3 seconden na een eigen edit
    // binnenkwam, was dan pas zichtbaar bij het volgende realtime-event.
    const lockLeft = LOCAL_WRITE_LOCK_MS - (Date.now() - (lastLocalWriteAt[boardName] ?? 0))
    if (lockLeft > 0) { schedulePull(boardName, lockLeft + 50); return }
    // Als dit event tijdens een lopende pull kwam, moet er ná die pull
    // nog één controle plaatsvinden. Alleen meeliften zou het event missen.
    pullBoardFromRemote(boardName, { afterInFlight: true }).catch(() => {})
  }, delayMs)
}

// Eén kanaal per bord, gedeeld door alle afnemers (AppShell, Planning,
// het detailpaneel). Het kanaal sluit pas wanneer de láátste afnemer stopt.
// Zonder deze telling sloot de pagina die het kanaal toevallig als eerste
// opende 'm bij het wegnavigeren ook voor de rest van de app, en kwamen
// wijzigingen van collega's daarna niet meer live binnen.
export function subscribeRemoteBoard(boardName: string): () => void {
  if (!supabase) return () => {}
  let entry = channelByBoard[boardName]
  if (!entry) {
    const channel = supabase.channel(`board:${boardName}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'board_items',  filter: `board_id=eq.${boardName}` }, () => schedulePull(boardName, REALTIME_PULL_DELAY_MS))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'board_groups', filter: `board_id=eq.${boardName}` }, () => schedulePull(boardName, REALTIME_PULL_DELAY_MS))
      .subscribe(status => {
        // Events van vóór de (her)verbinding worden niet nagestuurd — na een
        // slapende laptop of een weggevallen wifi dus één keer bijlezen.
        if (status === 'SUBSCRIBED') schedulePull(boardName)
      })
    entry = channelByBoard[boardName] = { channel, refs: 0 }
  }
  entry.refs += 1
  const owned = entry
  let released = false
  return () => {
    if (released) return
    released = true
    owned.refs -= 1
    if (owned.refs > 0 || channelByBoard[boardName] !== owned) return
    delete channelByBoard[boardName]
    void supabase!.removeChannel(owned.channel)
  }
}

// ─── Move one item to another board ───────────────────────────────────────────
// Removes the item from the source board's group and adds it to the target
// board. Google items land in the target's "Google Agenda" group (auto-
// created when missing); other items land in the target's first group, or
// in a new "Verplaatst" group if the target board is empty. Both boards get
// saved (which propagates to Supabase + dispatches yoko-board-update).
// Leer een routing-regel wanneer een gebruiker een Google-event handmatig
// naar een ander bord verplaatst. We normaliseren de titel (zonder episode-
// nummers, datums, "aflv 3", "(2×)" suffixen) zodat alle afleveringen onder
// dezelfde naam dezelfde regel triggeren. Inserten alleen wanneer er nog
// geen identieke regel staat — de upsert lost duplicaten anders silent op.
async function learnBoardRoutingRule(itemName: string, targetBoard: string): Promise<void> {
  if (!supabase) return
  const pattern = normalizeTitle(itemName)
  // Min lengte ophogen van 3 → 8 zodat we niet leren op te-korte/te-generieke
  // patronen ('call', 'lunch', 'sync') die via substring-match later
  // onvoorspelbare events zouden meeslepen. Voorbeelden die wél door komen:
  // 'wekelijkse check-in' (19), 'team standup' (12), 'femsplainers' (12).
  if (!pattern || pattern.length < 8) return
  // Check op een bestaande regel met dit pattern. Als die al richting het
  // doel-bord wijst zijn we klaar; wijst-ie naar een ander bord, update 'm
  // naar de nieuwste keuze (gebruiker stuurt hier expliciet bij).
  const { data: existing } = await supabase
    .from('calendar_routing_rules')
    .select('id, board_id')
    .eq('pattern', pattern)
    .limit(1)
  const row = (existing as { id: string; board_id: string }[] | null)?.[0]
  if (row) {
    if (row.board_id === targetBoard) return
    await supabase.from('calendar_routing_rules')
      .update({ board_id: targetBoard, enabled: true })
      .eq('id', row.id)
    logRoutingRuleChange(pattern, targetBoard, 'updated').catch(() => {})
    return
  }
  await supabase.from('calendar_routing_rules').insert({
    pattern,
    board_id: targetBoard,
    enabled:  true,
    position: 100,  // user-leerde regels achteraan; expliciete seed-regels behouden voorrang
  })
  logRoutingRuleChange(pattern, targetBoard, 'created').catch(() => {})
}

// Audit-log entry zodat in de Activiteit-feed te zien is wanneer en waarom
// er een routing-regel is bijgekomen. Daarvoor was 't onzichtbaar dat een
// item-verplaatsing automatisch ook toekomstige events zou meeslepen —
// gebruikers kwamen voor verrassingen te staan ('waarom verschijnen er
// opeens nieuwe items in dit bord?').
async function logRoutingRuleChange(pattern: string, targetBoard: string, action: 'created' | 'updated'): Promise<void> {
  if (!supabase) return
  const uid = await getCurrentUserId()
  if (!uid) return
  const verb   = action === 'created' ? 'Routing-regel aangemaakt' : 'Routing-regel bijgewerkt'
  const detail = `Toekomstige events met '${pattern}' → bord '${targetBoard}'`
  await supabase.from('activity').insert({
    user_id: uid,
    action:  verb,
    target:  `routing_rule:${pattern}`,
    detail,
  })
}

/**
 * Verplaatst bestaande items die onmiskenbaar bij een agenda horen.
 * Dit is bewust een echte remote move (één board_items-rij krijgt een
 * andere board_id), dus het item kan nooit tegelijk in bron én doel blijven
 * staan. Idempotent: na de eerste succesvolle run is er niets meer te doen.
 */
export async function routeItemsByTitle(
  pattern: string,
  sourceBoard: string,
  targetBoard: string,
): Promise<number> {
  if (!supabase || typeof window === 'undefined') return 0
  if (!await getCurrentUserId()) return 0
  const clean = pattern.trim()
  if (!clean) return 0

  const { data: targetConfig, error: targetError } = await supabase.from('boards')
    .select('id, color').eq('id', targetBoard).maybeSingle()
  if (targetError || !targetConfig) return 0

  const { data: existingGroups, error: groupReadError } = await supabase
    .from('board_groups').select('id, position')
    .eq('board_id', targetBoard).is('deleted_at', null)
    .order('position', { ascending: true }).limit(1)
  if (groupReadError) return 0
  let targetGroupId = (existingGroups as Array<{ id: string; position: number }> | null)?.[0]?.id
  if (!targetGroupId) {
    targetGroupId = `g_google_${targetBoard}_${Date.now()}`
    const { error } = await supabase.from('board_groups').insert({
      id: targetGroupId,
      board_id: targetBoard,
      name: 'Meetings',
      color: targetConfig.color,
      collapsed: false,
      position: 0,
    })
    if (error) return 0
  }

  const { data: rows, error: readError } = await supabase
    .from('board_items').select('id, name')
    .eq('board_id', sourceBoard).is('deleted_at', null)
    .ilike('name', `%${clean}%`)
  if (readError || !rows?.length) {
    await learnBoardRoutingRule(clean, targetBoard)
    return 0
  }

  let moved = 0
  for (const [index, row] of (rows as Array<{ id: string; name: string }>).entries()) {
    // Houd de bron-check in de update: een gelijktijdige handmatige move wint
    // en wordt niet nogmaals overschreven door deze automatische opruiming.
    const { data, error } = await supabase.from('board_items')
      .update({ board_id: targetBoard, group_id: targetGroupId, position: index })
      .eq('id', row.id).eq('board_id', sourceBoard).select('id')
    if (!error && data?.length) moved++
  }
  await learnBoardRoutingRule(clean, targetBoard)
  if (moved > 0) {
    await Promise.all([pullBoardFromRemote(sourceBoard), pullBoardFromRemote(targetBoard)])
  }
  return moved
}

export async function moveItemToBoard(
  itemId:        string,
  sourceBoard:   string,
  targetBoard:   string,
  fallbackGroups: Record<string, BoardGroup[]>,
): Promise<{ ok: boolean; message?: string }> {
  if (sourceBoard === targetBoard) return { ok: false, message: 'Zelfde bord' }
  if (typeof window === 'undefined') return { ok: false, message: 'No window' }

  const srcGroups = loadGroups(sourceBoard, fallbackGroups[sourceBoard] ?? [])
  const movedItemRaw = srcGroups.flatMap(g => g.items).find(i => i.id === itemId) ?? null
  const movedItem = movedItemRaw?.source === 'google'
    ? { ...movedItemRaw, googlePlacementLocked: true }
    : movedItemRaw
  if (!movedItem) return { ok: false, message: 'Item niet gevonden op bron-bord' }

  // Leer een routing-regel wanneer een Google-event handmatig naar een ander
  // bord wordt gezet. Volgende syncs vinden events met dezelfde (genormali-
  // seerde) titel automatisch hier terug — geen handmatig verslepen meer.
  const updatedSource = srcGroups.map(g => ({
    ...g,
    items: g.items.filter(i => i.id !== itemId),
  }))

  const tgtGroups = loadGroups(targetBoard, fallbackGroups[targetBoard] ?? [])
  const isMeetingsGroup = (group: BoardGroup) => {
    const name = group.name.toLowerCase().trim()
    return name === 'meetings' || name === 'meetings & doorlopend' || name === 'meetings en doorlopend'
  }
  // Google-meetings landen in de Meetings-groep van de doelagenda. Als die
  // nog niet bestaat maken we hem aan; zo verdwijnt een versleepte afspraak
  // niet tussen gewone projecten. Handmatige items behouden het bestaande
  // gedrag en landen in de bovenste groep.
  let updatedTarget: BoardGroup[]
  let targetGroupId: string
  if (tgtGroups.length > 0) {
    let targetIndex = movedItem.source === 'google' ? tgtGroups.findIndex(isMeetingsGroup) : 0
    if (targetIndex < 0 && movedItem.source === 'google') {
      const meetingsGroup: BoardGroup = {
        id: `g_${targetBoard}_meetings_${Date.now()}`,
        name: 'Meetings',
        color: '#ffcb00',
        collapsed: false,
        items: [],
      }
      updatedTarget = [...tgtGroups, meetingsGroup]
      targetIndex = updatedTarget.length - 1
    } else {
      updatedTarget = tgtGroups
    }
    targetGroupId = updatedTarget[targetIndex].id
    updatedTarget = updatedTarget.map((g, idx) => ({
      ...g,
      items: [...g.items.filter(i => i.id !== itemId), ...(idx === targetIndex ? [movedItem] : [])],
    }))
  } else {
    const newGroup: BoardGroup = {
      id:        `g_${targetBoard}_${Date.now()}`,
      name:      movedItem.source === 'google' ? 'Meetings' : 'Lopende projecten',
      color:     movedItem.source === 'google' ? '#ffcb00' : '#9aadbd',
      collapsed: false,
      items:     [movedItem],
    }
    updatedTarget = [newGroup]
    targetGroupId = newGroup.id
  }

  if (supabase) {
    try {
      if (!await getCurrentUserId()) return { ok: false, message: 'Log opnieuw in om te verplaatsen.' }
      // De drag kan op oude menudata zijn begonnen. Nooit zelf een
      // online verwijderde doelagenda reconstrueren uit die cache.
      const { data: remoteTarget, error: targetReadError } = await supabase.from('boards')
        .select('id').eq('id', targetBoard).maybeSingle()
      if (targetReadError) throw targetReadError
      if (!remoteTarget) {
        return { ok: false, message: 'De doelagenda staat niet meer online. Vernieuw de pagina.' }
      }
      const targetGroup = updatedTarget.find(group => group.id === targetGroupId) ?? updatedTarget[0]
      const targetGroupPosition = Math.max(0, updatedTarget.findIndex(group => group.id === targetGroup.id))
      const { error: groupError } = await supabase.from('board_groups').upsert({
        id: targetGroup.id, board_id: targetBoard, name: targetGroup.name,
        color: targetGroup.color, collapsed: targetGroup.collapsed, position: targetGroupPosition,
      }, { onConflict: 'id' })
      if (groupError) throw groupError
      // Move the existing row, never copy or rewrite its contents.
      const movePatch: Record<string, unknown> = {
        board_id: targetBoard, group_id: targetGroup.id, position: targetGroup.items.length - 1,
      }
      if (movedItem.source === 'google') {
        const extra: Record<string, unknown> = {}
        for (const field of Object.keys(movedItem)) {
          if (!STANDARD_FIELDS.has(field)) extra[field] = (movedItem as Record<string, unknown>)[field]
        }
        movePatch.extra = { ...extra, googlePlacementLocked: true }
      }
      const { data, error } = await supabase.from('board_items')
        .update(movePatch)
        .eq('id', itemId).eq('board_id', sourceBoard).select('id')
      if (error) throw error
      if (!data?.length) {
        // Een servermigratie/realtime-update kan nét vóór deze client-move
        // dezelfde rij al hebben verplaatst. Dat is geen fout: bevestig de
        // huidige remote locatie en werk vervolgens de twee lokale caches bij.
        // Zonder deze check bleef een succesvolle servermove lokaal als
        // duplicaat in het bronbord staan tot de dirty-cache ooit verdween.
        const { data: current, error: currentError } = await supabase.from('board_items')
          .select('board_id').eq('id', itemId).maybeSingle()
        if (currentError) throw currentError
        if (current?.board_id !== targetBoard) {
          return { ok: false, message: 'Item is niet verplaatst. Vernieuw de agenda en probeer opnieuw.' }
        }
      }
    } catch (error) {
      const detail = error && typeof error === 'object' && 'message' in error ? String(error.message) : 'Onbekende opslagfout'
      return { ok: false, message: `Verplaatsen kon niet worden opgeslagen: ${detail}. Het item blijft in de oorspronkelijke agenda.` }
    }
  }
  if (supabase) {
    // The row already moved online. Re-read both boards (including on
    // memory-only devices); two blind cache writes here could throw after
    // success or discard a sibling tab's draft made during the move.
    await Promise.allSettled([sourceBoard, targetBoard].map(board =>
      pullBoardFromRemote(board, { force: true, afterInFlight: true })))
  } else {
    for (const [boardName, groups] of [[sourceBoard, updatedSource], [targetBoard, updatedTarget]] as const) {
      localStorage.setItem(key(boardName), JSON.stringify(groups))
      window.dispatchEvent(new CustomEvent('yoko-board-update', { detail: { boardName } }))
    }
  }
  if (movedItem.source === 'google') learnBoardRoutingRule(movedItem.name, targetBoard).catch(() => {})
  // Vastleggen in het activiteitenoverzicht. Een verhuizing tussen
  // agenda's was nergens terug te zien: het item was simpelweg weg uit de
  // ene lijst en dook op in de andere, zonder wie of wanneer.
  const boardLabel = (id: string) => getBoardConfig(id)?.name ?? id
  void logItemActivity(itemId, 'verplaatste naar een andere agenda', `${boardLabel(sourceBoard)} → ${boardLabel(targetBoard)}`, {
    boardId: targetBoard,
    itemName: movedItem.name,
    before: boardLabel(sourceBoard),
    after: boardLabel(targetBoard),
  })
  return { ok: true }
}

// ─── Patch one item's dates across one board ──────────────────────────────────
export function patchItemDates(
  boardName: string,
  itemId:    string,
  startDate: string | null,
  endDate:   string | null,
  fallbackGroups: BoardGroup[],
): BoardGroup[] {
  const groups = loadGroups(boardName, fallbackGroups)
  const updated = groups.map(g => ({
    ...g,
    items: g.items.map(i =>
      i.id === itemId ? { ...i, startDate, endDate } : i
    ),
  }))
  saveGroups(boardName, updated)
  return updated
}

// ─── Date helpers ─────────────────────────────────────────────────────────────
export function addDays(iso: string, days: number): string {
  const d = new Date(iso)
  d.setDate(d.getDate() + days)
  return d.toISOString().split('T')[0]
}

export function todayIso(): string {
  return new Date().toISOString().split('T')[0]
}
