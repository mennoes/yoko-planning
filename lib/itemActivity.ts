'use client'

import { supabase } from './supabase'
import { getCurrentUserId } from './sync'

// Veld-namen die de drawer kent en kan terugzetten via 'Ongedaan maken'.
// Komen overeen met sleutels op BoardItem (zie lib/boards.ts).
export type ActivityField =
  | 'startDate' | 'endDate' | 'estHours' | 'status' | 'ownerIds'
  | 'ownerHours' | 'name' | 'notes' | 'deadline'

export type ActivityMeta = {
  field?:    ActivityField
  before?:   unknown
  after?:    unknown
  boardId?:  string
  itemName?: string
  actorName?: string
  actorType?: 'ai' | 'integration' | 'automation' | string
  source?: string | null
}

export type ItemActivity = {
  id:      string
  ts:      string
  user_id: string | null
  action:  string
  target:  string | null
  detail:  string | null
  meta:    ActivityMeta | null
}

const TARGET_PREFIX = 'board_item:'
const EVENT         = 'yoko-item-activity'

/** Log a change on a board item. Wraps the existing public.activity
 *  Supabase table (target = `board_item:${itemId}`). Stilletjes-no-op
 *  als de gebruiker niet ingelogd is of Supabase ontbreekt.
 *  Meta bevat optioneel gestructureerde before/after-data zodat de
 *  /activity-drawer 'Ongedaan maken' kan tonen.
 *
 *  Als de DB geen 'meta'-kolom heeft (migratie 0020 niet gedraaid),
 *  faalt de insert met 400. We onthouden dat en proberen 't bij de
 *  volgende call zonder meta, zodat de console niet vol komt met
 *  POST 400 (Bad Request) regels.
 */
let metaSupported = true
export async function logItemActivity(itemId: string, action: string, detail?: string, meta?: ActivityMeta): Promise<void> {
  if (!supabase) return
  const uid = await getCurrentUserId()
  if (!uid) return
  const base: Record<string, unknown> = {
    user_id: uid,
    action,
    target:  TARGET_PREFIX + itemId,
    detail:  detail ?? null,
  }
  if (metaSupported) {
    const { error } = await supabase.from('activity').insert({ ...base, meta: meta ?? null })
    if (error) {
      // 400/PGRST204 wijzen op een ontbrekende kolom — disable meta
      // voor de rest van de sessie en retry zonder.
      if (/column .*meta.*does not exist|PGRST204|schema cache|cannot find/i.test(error.message ?? '')) {
        metaSupported = false
        await supabase.from('activity').insert(base)
      } else {
        return  // andere error, niet retryen
      }
    }
  } else {
    await supabase.from('activity').insert(base)
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVENT, { detail: { itemId } }))
}

export async function loadItemActivity(itemId: string): Promise<ItemActivity[]> {
  if (!supabase) return []
  const { data } = await supabase
    .from('activity')
    .select('*')
    .eq('target', TARGET_PREFIX + itemId)
    .order('ts', { ascending: false })
    .limit(50)
  return (data as ItemActivity[] | null) ?? []
}

/** Leg vast wie een item heeft aangemaakt.
 *
 *  Dit ontbrak: de activiteit van een item begon pas bij de eerste
 *  wijziging, dus bij een item dat je niet herkent was er niets te zien
 *  over waar het vandaan kwam. Alleen voor items die een mens aanmaakt —
 *  wat de Google-sync binnenhaalt heeft geen maker en zou de lijst
 *  alleen maar vol zetten. */
export async function logItemCreated(
  itemId: string,
  name: string,
  boardId?: string,
  actor?: Pick<ActivityMeta, 'actorName' | 'actorType' | 'source'>,
): Promise<void> {
  await logItemActivity(itemId, 'maakte dit item aan', createdDetail(name), { itemName: name, boardId, ...actor })
}

/** Welke naam zetten we achter 'maakte dit item aan'? Een rij die je op
 *  de agenda aanmaakt heet eerst 'Nieuw item' en krijgt daarna pas een
 *  naam; die placeholder herhalen zegt niets, dus dan laten we 'm weg. */
export function createdDetail(name: string | null | undefined): string | undefined {
  const clean = (name ?? '').trim()
  if (!clean || clean === 'Nieuw item') return undefined
  return clean
}

/** Include legacy events without board metadata. A global window alone
 *  loses quieter boards as soon as another board has a busy week. */
export async function loadBoardActivity(boardId?: string, limit = 100, itemIds: string[] = []): Promise<ItemActivity[]> {
  if (!supabase) return []
  // Keep the recent window for moves and other targets no longer on the board.
  const { data } = await supabase
    .from('activity')
    .select('*')
    .like('target', TARGET_PREFIX + '%')
    .order('ts', { ascending: false })
    .limit(limit)
  const all = (data as ItemActivity[] | null) ?? []
  if (!boardId) return all
  const ids = new Set(itemIds)
  const matches = (entry: ItemActivity) => {
    if (entry.meta?.boardId) return entry.meta.boardId === boardId
    const id = itemIdFromTarget(entry.target)
    return !!id && (ids.has(id) || ids.has(id.replace(/__si\d+$/, '')))
  }
  const byId = new Map(all.filter(matches).map(entry => [entry.id, entry]))
  if (all.length >= limit && byId.size < limit) {
    // Bound the URL length of PostgREST's IN filter, even for large boards.
    const targets = [...ids].map(id => TARGET_PREFIX + id)
    const client = supabase
    const requests = []
    for (let i = 0; i < targets.length; i += 75) {
      requests.push(client.from('activity').select('*').in('target', targets.slice(i, i + 75))
        .order('ts', { ascending: false }).limit(limit))
    }
    for (const result of await Promise.all(requests)) {
      for (const entry of (result.data ?? []) as ItemActivity[]) {
        if (matches(entry)) byId.set(entry.id, entry)
      }
    }
  }
  return [...byId.values()].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, limit)
}

export function itemIdFromTarget(target: string | null): string | null {
  if (!target || !target.startsWith(TARGET_PREFIX)) return null
  return target.slice(TARGET_PREFIX.length)
}

export function onAnyItemActivityChange(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}

export function onItemActivityChange(itemId: string, handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const wrapped = (e: Event) => {
    const ce = e as CustomEvent<{ itemId: string }>
    if (ce.detail?.itemId === itemId) handler()
  }
  window.addEventListener(EVENT, wrapped)
  return () => window.removeEventListener(EVENT, wrapped)
}
