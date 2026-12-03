import { isDeepStrictEqual } from 'node:util'
import type { SupabaseClient } from '@supabase/supabase-js'

type Row = Record<string, unknown>

/** Commit the calendar result only to the exact version we inspected. A user
 * edit while Google was loading always wins; the next sync can re-derive the
 * calendar-owned fields from that newer row. */
export async function writeCalendarChanges(db: SupabaseClient, proposals: Row[], originals: Map<string, Row>) {
  const revisions = new Map<string, string>()
  const updates: Row[] = []
  const inserts: Row[] = []
  for (const proposal of proposals) {
    // Compare the JSON that actually crosses PostgREST (optional JS fields
    // with an undefined value are not stored in jsonb).
    const row = JSON.parse(JSON.stringify(proposal)) as Row
    const id = String(row.id), before = originals.get(id)
    if (!before) { inserts.push(row); continue }
    if (typeof before.updated_at !== 'string') throw new Error('Online versie ontbreekt; agenda niet overschreven')
    if (Object.keys(row).some(k => k !== 'updated_at' && k !== 'external_synced_at' && !isDeepStrictEqual(row[k] ?? null, before[k] ?? null))) {
      updates.push(row)
    } else revisions.set(id, before.updated_at)
  }
  if (inserts.length) {
    // Missing from the initial read is NOT permission to replace a row.
    const { data, error } = await db.from('board_items').upsert(inserts, { onConflict: 'id', ignoreDuplicates: true }).select('id,updated_at')
    if (error) throw new Error(`Google-afspraken toevoegen mislukt: ${error.message}`)
    for (const r of data ?? []) if (typeof r.updated_at === 'string') revisions.set(String(r.id), r.updated_at)
  }
  for (let i = 0; i < updates.length; i += 6) {
    await Promise.all(updates.slice(i, i + 6).map(async row => {
      const id = String(row.id)
      const { data, error } = await db.from('board_items').update(row)
        .eq('id', id).eq('updated_at', originals.get(id)!.updated_at as string).select('id,updated_at')
      if (error) throw new Error(`Google-afspraak bijwerken mislukt: ${error.message}`)
      const stamp = data?.[0]?.updated_at
      if (typeof stamp === 'string') revisions.set(id, stamp)
    }))
  }
  if (revisions.size !== proposals.length) throw new Error('Een afspraak werd intussen gewijzigd. De nieuwere versie is behouden; probeer de agendasynchronisatie opnieuw.')
  return revisions
}
