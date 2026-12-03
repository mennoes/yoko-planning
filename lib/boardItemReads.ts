import type { SupabaseClient } from '@supabase/supabase-js'

type ItemRow = Record<string, unknown> & { id: string; row_version?: string | number }
type Cache = { userId: string; rows: Map<string, ItemRow> }
const boards = new Map<string, Cache>()

// xmin changes on every PostgreSQL row update, including writes that don't
// maintain updated_at. Keep it in memory only, scoped to the signed-in user.
export async function readBoardItems(db: SupabaseClient, board: string, userId: string, force = false): Promise<ItemRow[] | null> {
  const cache = boards.get(board)
  const previous = !force && cache?.userId === userId ? cache.rows : undefined
  const active = (columns: string) => db.from('board_items').select(columns)
    .eq('board_id', board).is('deleted_at', null)
  const ordered = (columns: string) => active(columns).order('position').order('id')
  const columns = previous ? 'id,row_version:xmin' : '*,row_version:xmin'
  async function readAll(fields: string) {
    const rows: ItemRow[] = []
    const pageSize = 250
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await ordered(fields).range(from, from + pageSize - 1)
      if (error || !data) return { rows: null, error }
      rows.push(...data as unknown as ItemRow[])
      if (data.length < pageSize) return { rows, error: null }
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
