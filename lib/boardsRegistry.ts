// Boards registry — dynamische lijst van agenda's. Vervangt de hardcoded
// BOARD_CONFIGS constante uit lib/boards.ts. Leest uit Supabase + cache in
// localStorage, met de vaste gedeelde borden als ingebouwde fallback
// zodat de app blijft werken op een verse install of zonder login.

import type { BoardConfig, ColumnDef } from './boards'
import { supabase } from './supabase'
import { getCurrentUserId } from './sync'
import { isOnDemoRoute, notifyDemoBlocked, DEMO_BOARD_IDS } from './demoFixtures'

// Verzonnen bord-config voor /demo — zelfde vorm als de echte 5 borden,
// zodat de 'Agenda's'-sectie in de (hergebruikte) Sidebar er precies zo
// uitziet, maar met nep-klantnamen i.p.v. de echte. columns: [] liet de
// borden eerder als kale naam-lijstjes ogen (geen Status/Owner/Timeline/
// Est Time-kolommen zichtbaar) — dat week zichtbaar af van hoe elk echt
// bord eruitziet, dus nu met dezelfde soort kolomset als de 5 echte
// FALLBACK-borden hieronder.
const DEMO_FALLBACK: BoardConfig[] = [
  { id: DEMO_BOARD_IDS[0], name: DEMO_BOARD_IDS[0], emoji: '🎬', color: '#B0C6EB', columns: [
    { key: 'ownerIds',  label: 'Owner',    type: 'owners',    width: 90  },
    { key: 'status',    label: 'Status',   type: 'status',    width: 145 },
    { key: 'timeline',  label: 'Timeline', type: 'daterange', width: 175 },
    { key: 'deadline',  label: 'Deadline', type: 'date',      width: 105 },
    { key: 'estHours',  label: 'Est Time', type: 'number',    width: 85  },
    { key: 'dagen',     label: 'Dagen',    type: 'number',    width: 70  },
    { key: 'notes',     label: 'Beschrijving', type: 'text',  width: 160 },
  ] },
  { id: DEMO_BOARD_IDS[1], name: DEMO_BOARD_IDS[1], emoji: '🎨', color: '#D8935B', columns: [
    { key: 'ownerIds',       label: 'Owner',          type: 'owners',    width: 90  },
    { key: 'status',         label: 'Status',         type: 'status',    width: 145 },
    { key: 'timeline',       label: 'Timeline',       type: 'daterange', width: 175 },
    { key: 'deadline',       label: 'Deadline',       type: 'date',      width: 105 },
    { key: 'contactpersoon', label: 'Contactpersoon', type: 'text',      width: 160 },
    { key: 'estHours',       label: 'Est Time',       type: 'number',    width: 85  },
    { key: 'dagen',          label: 'Dagen',          type: 'number',    width: 70  },
  ] },
  { id: DEMO_BOARD_IDS[2], name: DEMO_BOARD_IDS[2], emoji: '🎪', color: '#5FA8A0', columns: [
    { key: 'status',         label: 'Status',         type: 'status',    width: 145 },
    { key: 'ownerIds',       label: 'Owner',          type: 'owners',    width: 90  },
    { key: 'timeline',       label: 'Timeline',       type: 'daterange', width: 175 },
    { key: 'contactpersoon', label: 'Contactpersoon', type: 'text',      width: 160 },
    { key: 'estHours',       label: 'Est Time',       type: 'number',    width: 85  },
    { key: 'dagen',          label: 'Dagen',          type: 'number',    width: 70  },
  ] },
]

const LS_KEY = 'yoko-boards-registry'
const UPDATE_EVENT = 'yoko-boards-registry-update'

// Ingebouwde fallback voor offline / verse install / not-logged-in.
const FALLBACK: BoardConfig[] = [
  { id: 'yoko', name: 'yoko', emoji: '📋', color: '#579bfc', columns: [
    { key: 'ownerIds',  label: 'Owner',    type: 'owners',    width: 90  },
    { key: 'status',    label: 'Status',   type: 'status',    width: 145 },
    { key: 'timeline',  label: 'Timeline', type: 'daterange', width: 175 },
    { key: 'deadline',  label: 'Deadline', type: 'date',      width: 105 },
    { key: 'estHours',  label: 'Est Time', type: 'number',    width: 85  },
    { key: 'dagen',     label: 'Dagen',    type: 'number',    width: 70  },
    { key: 'notes',     label: 'Beschrijving', type: 'text',  width: 160 },
  ] },
  { id: 'pnp', name: 'PnP', emoji: '📋', color: '#e2445c', columns: [
    { key: 'ownerIds',       label: 'Persoon',        type: 'owners',    width: 90  },
    { key: 'status',         label: 'Status',         type: 'status',    width: 145 },
    { key: 'timeline',       label: 'Tijdlijn',       type: 'daterange', width: 175 },
    { key: 'deadline',       label: 'Deadline',       type: 'date',      width: 105 },
    { key: 'estHours',       label: 'Est Time',       type: 'number',    width: 85  },
    { key: 'contactpersoon', label: 'Contactpersoon', type: 'text',      width: 160 },
    { key: 'dagen',          label: 'Dagen',          type: 'number',    width: 70  },
  ] },
  { id: 'nederland', name: 'Nederland', emoji: '📋', color: '#9c7ee8', columns: [
    { key: 'status',         label: 'Status',         type: 'status',    width: 145 },
    { key: 'ownerIds',       label: 'Owner',          type: 'owners',    width: 90  },
    { key: 'timeline',       label: 'Timeline',       type: 'daterange', width: 175 },
    { key: 'deadline',       label: 'Deadline',       type: 'date',      width: 105 },
    { key: 'contactpersoon', label: 'Contactpersoon', type: 'text',      width: 175 },
    { key: 'estHours',       label: 'Est Time',       type: 'number',    width: 85  },
    { key: 'dagen',          label: 'Dagen',          type: 'number',    width: 70  },
  ] },
  { id: 'vlaanderen', name: 'Vlaanderen', emoji: '📋', color: '#ff7a00', columns: [
    { key: 'ownerIds',       label: 'Owner',          type: 'owners',    width: 90  },
    { key: 'status',         label: 'Status',         type: 'status',    width: 145 },
    { key: 'timeline',       label: 'Timeline',       type: 'daterange', width: 175 },
    { key: 'deadline',       label: 'Deadline',       type: 'date',      width: 105 },
    { key: 'contactpersoon', label: 'Contactpersoon', type: 'text',      width: 160 },
    { key: 'estHours',       label: 'Est Time',       type: 'number',    width: 85  },
    { key: 'dagen',          label: 'Dagen',          type: 'number',    width: 70  },
  ] },
  // Alleen voor de offline startweergave; deze fallback maakt nooit
  // een ontbrekende online agenda aan.
  { id: 'omdenken', name: 'Omdenken', emoji: '📋', color: '#c73561', columns: [
    { key: 'ownerIds',  label: 'Owner',    type: 'owners',    width: 90  },
    { key: 'status',    label: 'Status',   type: 'status',    width: 145 },
    { key: 'timeline',  label: 'Timeline', type: 'daterange', width: 175 },
    { key: 'deadline',  label: 'Deadline', type: 'date',      width: 105 },
    { key: 'estHours',  label: 'Est Time', type: 'number',    width: 85  },
    { key: 'dagen',     label: 'Dagen',    type: 'number',    width: 70  },
    { key: 'notes',     label: 'Beschrijving', type: 'text',  width: 160 },
  ] },
  { id: 'dienjaar', name: 'Itorium', emoji: '📋', color: '#00c875', columns: [
    { key: 'ownerIds', label: 'Owner',    type: 'owners',    width: 90  },
    { key: 'timeline', label: 'Tijdlijn', type: 'daterange', width: 175 },
    { key: 'status',   label: 'Status',   type: 'status',    width: 145 },
    { key: 'estHours', label: 'Uren',     type: 'number',    width: 80  },
    { key: 'dagen',    label: 'Dagen',    type: 'number',    width: 70  },
    { key: 'deadline', label: 'Deadline', type: 'date',      width: 105 },
  ] },
]

let cached: BoardConfig[] | null = null
let localRevision = 0
let registryConfirmed = false
let registryRead: Promise<boolean> | undefined
export function hasConfirmedBoardRegistry(): boolean { return registryConfirmed }

function readCache(): BoardConfig[] {
  if (isOnDemoRoute()) return DEMO_FALLBACK
  if (cached) return cached
  if (typeof window === 'undefined') return FALLBACK
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as BoardConfig[]
      if (Array.isArray(parsed)) {
        cached = parsed
        return cached
      }
    }
  } catch {}
  cached = FALLBACK
  return FALLBACK
}

function writeCache(boards: BoardConfig[]): void {
  cached = boards
  if (typeof window === 'undefined') return
  try { localStorage.setItem(LS_KEY, JSON.stringify(boards)) } catch {}
  window.dispatchEvent(new CustomEvent(UPDATE_EVENT))
}

// Alleen expliciete kolomwijzigingen komen hier. Een oude tab mag nooit
// de naam, kleur of positie meesturen of een verdwenen agenda aanmaken.
const columnWrites = new Map<string, Promise<void>>()
const confirmedColumns = new Map<string, ColumnDef[]>()
function sameColumns(left: ColumnDef[], right: ColumnDef[]): boolean {
  const key = (list: ColumnDef[]) =>
    JSON.stringify(list.map(col => Object.entries(col).sort(([a], [b]) => a.localeCompare(b))))
  return key(left) === key(right)
}
export async function setBoardColumns(boardId: string, columns: ColumnDef[]): Promise<void> {
  if (isOnDemoRoute()) { notifyDemoBlocked(); return }
  const db = supabase
  const previous = getBoardConfig(boardId)
  if (!previous || !db) return
  const previousColumns = previous.columns
  if (!columnWrites.has(boardId)) confirmedColumns.set(boardId, previousColumns)
  const next = (columnWrites.get(boardId) ?? Promise.resolve()).then(async () => {
    try {
      if (!await getCurrentUserId()) throw new Error('Log opnieuw in.')
      // Vraag de feitelijke JSON op: het bord Omdenken heeft een alleen
      // lokaal aangevulde Dagen-kolom. Vergelijk ook in de UPDATE zelf
      // zodat een gelijktijdige wijziging ná deze read niet verloren gaat.
      const { data: row, error } = await db.from('boards').select('columns').eq('id', boardId).maybeSingle()
      if (error || !row) throw new Error('De agenda is niet bereikbaar of bestaat niet meer.')
      const online = displayColumns(boardId, row.columns)
      confirmedColumns.set(boardId, online)
      if (!sameColumns(online, columns)) {
        if (!sameColumns(online, previousColumns)) throw new Error('De kolommen zijn intussen op een ander apparaat gewijzigd.')
        const query = db.from('boards').update({ columns }).eq('id', boardId)
        const written = await (row.columns === null ? query.is('columns', null) : query.eq('columns', JSON.stringify(row.columns))).select('id')
        if (written.error || !written.data?.length) throw new Error('De kolommen konden niet worden bevestigd.')
      }
      confirmedColumns.set(boardId, columns)
      localRevision++
    } catch (e) {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('yoko-push-failed', { detail: {
        boardName: boardId, message: `Kolommen niet opgeslagen. ${e instanceof Error ? e.message : ''}`,
      } }))
    }
  })
  columnWrites.set(boardId, next)
  localRevision++
  writeCache(readCache().map(board => board.id === boardId ? { ...board, columns } : board))
  try { await next } finally {
    if (columnWrites.get(boardId) === next) {
      columnWrites.delete(boardId)
      const lastKnown = confirmedColumns.get(boardId)
      confirmedColumns.delete(boardId)
      if (lastKnown && !sameColumns(lastKnown, columns)) {
        localRevision++
        writeCache(readCache().map(board => board.id === boardId ? { ...board, columns: lastKnown } : board))
      }
      await pullBoardsFromRemote(true).catch(() => false)
    }
  }
}

export function getBoards(): BoardConfig[] { return readCache() }
export function isCoreBoardId(id: string): boolean {
  return FALLBACK.some(board => board.id === id)
}
export function getBoardConfig(id: string): BoardConfig | null {
  return readCache().find(b => b.id === id) ?? null
}
export function getBoardIds(): string[] { return readCache().map(b => b.id) }
export function getBoardColor(id: string): string {
  return readCache().find(b => b.id === id)?.color ?? '#888'
}

// Niet elke installatie heeft de `updated_at`-kolom op `boards`: die
// hoort bij de oorspronkelijke migratie, maar een tabel die ooit met de
// hand is aangemaakt mist 'm. PostgREST weigert dan de hele schrijfactie
// met "Could not find the 'updated_at' column of 'boards' in the schema
// cache" — en dus mislukte élke hernoeming, ook via de server-route.
// We proberen 't mét de kolom en onthouden het als 'ie niet bestaat.
let boardsUpdatedAtSupported = true

function isMissingUpdatedAt(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false
  const message = error.message ?? ''
  return error.code === 'PGRST204' || /updated_at/.test(message) && /schema cache|could not find/i.test(message)
}

/** Voegt `updated_at` toe zolang de kolom bestaat. */
function withStamp<T extends Record<string, unknown>>(row: T): T & { updated_at?: string } {
  return boardsUpdatedAtSupported ? { ...row, updated_at: new Date().toISOString() } : { ...row }
}

/** Hernoemt een agenda. Geeft null terug bij succes, anders de reden —
 *  die toont de sidebar, zodat 'hij springt terug' niet langer een
 *  raadsel is.
 *
 *  Het liep eerder uitsluitend via /api/boards/rename, en die route
 *  weigert zodra de ingelogde gebruiker geen profiel-rij heeft of de
 *  agenda nog geen rij in 'boards' had. Beide gevallen zagen er aan de
 *  voorkant hetzelfde uit: naam verandert, naam springt terug. De
 *  boards-tabel staat gewoon open voor ingelogde gebruikers (policy
 *  'Boards bewerken'), dus we schrijven nu eerst rechtstreeks en houden
 *  de route alleen als laatste redmiddel.
 */
export async function renameBoard(boardId: string, name: string): Promise<string | null> {
  if (isOnDemoRoute()) { notifyDemoBlocked(); return 'Dit is een demo.' }
  const clean = name.trim()
  const current = readCache()
  const existing = current.find(board => board.id === boardId)
  if (!existing) return 'Deze agenda staat niet in de lijst.'
  if (!clean) return 'Geef een naam op.'
  if (!supabase) return 'Geen databaseverbinding.'
  if (!await getCurrentUserId()) return 'Je sessie is verlopen. Log opnieuw in.'
  const confirmed = () => {
    localRevision++
    writeCache(readCache().map(board => board.id === boardId ? { ...board, name: clean } : board))
    return null
  }

  // 1. Rechtstreeks alleen de naam bijwerken — raakt kolommen, kleur en
  //    positie niet aan, ook niet als een collega die net wijzigde.
  let direct = await supabase.from('boards')
    .update(withStamp({ name: clean }))
    .eq('id', boardId)
    .select('id, name')
  if (isMissingUpdatedAt(direct.error)) {
    boardsUpdatedAtSupported = false
    direct = await supabase.from('boards').update({ name: clean }).eq('id', boardId).select('id, name')
  }
  if (!direct.error && direct.data?.some(row => row.id === boardId && row.name === clean)) return confirmed()

  // Een lokaal bekende agenda die online ontbreekt kan elders verwijderd
  // zijn. Alleen de expliciete plusknop mag een agenda aanmaken.
  if (!direct.error) {
    await pullBoardsFromRemote(true)
    return 'Deze agenda staat niet meer online.'
  }

  // 3. Laatste redmiddel: de server-route met admin-rechten.
  const session = await supabase.auth.getSession()
  const token = session.data.session?.access_token
  if (token) {
    try {
      const response = await fetch('/api/boards/rename', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ boardId, name: clean }),
      })
      const result = await response.json() as { ok?: boolean; error?: string; board?: { id: string; name: string } }
      if (response.ok && result.ok && result.board?.name === clean) return confirmed()
      return result.error ? `Opslaan geweigerd (${result.error}).` : 'Opslaan is geweigerd.'
    } catch {
      return 'Geen verbinding met de server.'
    }
  }
  return direct.error ? `Opslaan mislukt: ${direct.error.message}` : 'Opslaan is niet bevestigd.'
}

export function onBoardsRegistryUpdate(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(UPDATE_EVENT, handler)
  return () => window.removeEventListener(UPDATE_EVENT, handler)
}

type Row = { id: string; name: string; emoji: string | null; color: string | null; columns?: ColumnDef[] | null; position: number | null }

let refreshAgain = false
export function pullBoardsFromRemote(afterChange = false): Promise<boolean> {
  if (registryRead && afterChange) refreshAgain = true
  if (registryRead) return registryRead
  const task = (async () => {
    try {
      let ok: boolean
      do {
        refreshAgain = false
        ok = await refreshBoardsFromRemote()
      } while (refreshAgain)
      return ok
    } finally { registryRead = undefined }
  })()
  registryRead = task
  return task
}

function displayColumns(id: string, raw: ColumnDef[] | null): ColumnDef[] {
  const columns = Array.isArray(raw) ? raw : []
  return id === 'omdenken' && !columns.some(col => col.key === 'dagen')
    ? [...columns, { key: 'dagen', label: 'Dagen', type: 'number', width: 70 }] : columns
}

async function refreshBoardsFromRemote(): Promise<boolean> {
  const revision = localRevision
  if (isOnDemoRoute()) return false
  if (!supabase) return false
  if (!await getCurrentUserId()) return false
  const { data, error } = await supabase
    .from('boards')
    // Schema 0002 has board names but no `columns`; explicitly selecting
    // that optional field rejects *every* row, including its current name.
    // Read the board metadata as it exists, for both schema versions.
    .select('*')
    .order('position', { ascending: true })
  if (error || !data || revision !== localRevision) return false

  // Een geslaagde online lijst is gezaghebbend, óók als die leeg is.
  // Een leesactie mag nooit een verdwenen agenda opnieuw aanmaken.
  const boards: BoardConfig[] = (data as Row[]).map(r => {
    const localColumns = getBoardConfig(r.id)?.columns
    const layout = r.columns === undefined
      ? (localColumns?.length ? localColumns : FALLBACK.find(b => b.id === r.id)?.columns ?? defaultColumnsForNewBoard())
      : r.columns
    const columns = displayColumns(r.id, columnWrites.has(r.id) ? localColumns ?? layout : layout)
    return { id: r.id, name: r.name ?? r.id, emoji: r.emoji ?? '📋', color: r.color ?? '#888', columns }
  })
  const next = JSON.stringify(boards)
  const wasConfirmed = registryConfirmed
  registryConfirmed = true
  if (wasConfirmed && JSON.stringify(cached) === next) {
    try { if (typeof window !== 'undefined' && localStorage.getItem(LS_KEY) !== next) localStorage.setItem(LS_KEY, next) } catch {}
    return true
  }
  writeCache(boards)
  return true
}

export async function createBoard(cfg: BoardConfig, position: number): Promise<boolean> {
  if (isOnDemoRoute()) { notifyDemoBlocked(); return false }
  if (!supabase) return false
  if (!await getCurrentUserId()) return false
  const row = () => withStamp({
    id:      cfg.id,
    name:    cfg.name,
    emoji:   cfg.emoji,
    color:   cfg.color,
    columns: cfg.columns,
    position,
  })
  let result = await supabase.from('boards').insert(row())
  if (isMissingUpdatedAt(result.error)) {
    boardsUpdatedAtSupported = false
    result = await supabase.from('boards').insert(row())
  }
  if (result.error) return false
  localRevision++
  const current = readCache()
  writeCache(current.some(b => b.id === cfg.id) ? current.map(b => b.id === cfg.id ? cfg : b) : [...current, cfg])
  return true
}

export async function deleteBoard(id: string): Promise<boolean> {
  if (isOnDemoRoute()) { notifyDemoBlocked(); return false }
  if (!supabase) return false
  if (!await getCurrentUserId()) return false
  const { error, data } = await supabase.from('boards').delete().eq('id', id).select('id')
  if (error || !data?.length) return false
  localRevision++
  writeCache(readCache().filter(board => board.id !== id))
  return true
}

let boardsChannel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null
export function subscribeRemoteBoards(): () => void {
  if (isOnDemoRoute()) return () => {}
  if (!supabase) return () => {}
  if (boardsChannel) return () => {}
  const ch = supabase.channel('boards')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'boards' }, () => {
      pullBoardsFromRemote(true).catch(() => {})
    })
    .subscribe(status => { if (status === 'SUBSCRIBED') void pullBoardsFromRemote(true).catch(() => {}) })
  boardsChannel = ch
  return () => {
    if (supabase && boardsChannel) {
      supabase.removeChannel(boardsChannel)
      boardsChannel = null
    }
  }
}

/** Standaard kolom-set voor een nieuw bord (gekopieerd van yoko). */
export function defaultColumnsForNewBoard(): ColumnDef[] {
  return [
    { key: 'ownerIds', label: 'Owner',    type: 'owners',    width: 90  },
    { key: 'status',   label: 'Status',   type: 'status',    width: 145 },
    { key: 'timeline', label: 'Timeline', type: 'daterange', width: 175 },
    { key: 'deadline', label: 'Deadline', type: 'date',      width: 105 },
    { key: 'estHours', label: 'Est Time', type: 'number',    width: 85  },
    { key: 'dagen',    label: 'Dagen',    type: 'number',    width: 70  },
    { key: 'notes',    label: 'Beschrijving', type: 'text',  width: 160 },
  ]
}
