import type { SupabaseClient } from '@supabase/supabase-js'

type ItemRow = Record<string, unknown> & { id: string; row_version?: string | number }
type Cache = { userId: string; rows: Map<string, ItemRow> }
const boards = new Map<string, Cache>()

// xmin changes on every PostgreSQL row update, including writes that don't
// maintain updated_at. Keep it in memory only, scoped to the signed-in user.
export async function readBoardItems(db: SupabaseClient, board: string, userId: string, force = false): Promise<ItemRow[] | null> {
  const cache = boards.get(board)
  const previous = !force && cache?.userId === userId ? cache.rows : undefined
  const active = (columns: string, count = false) => db.from('board_items').select(columns, count ? { count: 'exact' } : undefined)
    .eq('board_id', board).is('deleted_at', null)
  const ordered = (columns: string, count: boolean) => active(columns, count).order('position').order('id')
  const columns = previous ? 'id,row_version:xmin' : '*,row_version:xmin'
  async function readAll(fields: string) {
    const rows: ItemRow[] = []
    const pageSize = 250
    let expected: number | null = null
    const seen = new Set<string>()
    for (let from = 0; ; ) {
      const { data, error, count } = await ordered(fields, from === 0).range(from, from + pageSize - 1)
      if (error || !data) return { rows: null, error }
      if (from === 0 && typeof count === 'number') expected = count
      for (const row of data as unknown as ItemRow[]) {
        // A position change between pages can return the same row twice
        // and skip another. Never publish that result as a complete board.
        if (seen.has(row.id)) return { rows: null, error: null }
        seen.add(row.id)
        rows.push(row)
      }
      if (expected !== null) {
        if (rows.length === expected) return { rows, error: null }
        if (!data.length || rows.length > expected) return { rows: null, error: null }
      } else if (data.length < pageSize) return { rows, error: null }
      // The project's API row cap can be smaller than our requested page.
      from += data.length
    }
  }
  const { rows: index, error } = await readAll(columns)
  if (error) {
    // Older gateways may not expose system columns. Preserve the normal read.
    if (!error.message.includes('xmin')) return null
    boards.delete(board)
    return (await readAll('*')).rows
  }
  if (!index) return null
  let rows = index
  if (previous) {
    const changed = index.filter(row => row.row_version == null || previous.get(row.id)?.row_version !== row.row_version)
    const replacements = new Map<string, ItemRow>()
    for (let start = 0; start < changed.length; start += 50) {
      const ids = changed.slice(start, start + 50).map(row => row.id)
      const result = await active('*,row_version:xmin').in('id', ids)
      if (result.error) return null
      for (const row of result.data as unknown as ItemRow[]) replacements.set(row.id, row)
    }
    const changedIds = new Set(changed.map(row => row.id))
    // Een wijziging tijdens het lezen kan de index en inhoud laten afwijken.
    // Gebruik dan geen half resultaat als gezaghebbende nieuwe cache.
    if (changed.some(row => replacements.get(row.id)?.row_version !== row.row_version)) {
      return readBoardItems(db, board, userId, true)
    }
    rows = index.map(({ id }) => (changedIds.has(id) ? replacements.get(id) : previous.get(id))!)
  }
  boards.set(board, { userId, rows: new Map(rows.map(row => [row.id, row])) })
  return rows
}
