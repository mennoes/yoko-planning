type Row = Record<string, unknown>

const MERGE_FIELDS = [
  'group_id', 'position', 'name', 'owner_ids', 'status', 'start_date', 'end_date',
  'deadline', 'est_hours', 'dagen', 'notes', 'contactpersoon', 'uitzenddag',
  'framelink', 'nummers', 'subitems', 'journal', 'source', 'external_link',
  'external_synced_at',
] as const

// Lijsten van objecten met een eigen id. Die mergen we per element in plaats
// van als één geheel: twee collega's die elk een ander subitem van hetzelfde
// item aanpassen, hebben geen conflict.
const ID_LIST_FIELDS = new Set<string>(['subitems', 'journal'])

// Postgres geeft de sleutels van een JSONB-object in een eigen volgorde terug.
// Zonder sortering lijkt een ongewijzigd subitem daardoor 'remote gewijzigd'
// en verliest een lokale edit onterecht een conflict dat er niet is.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value ?? null
  const record = value as Row
  const sorted: Row = {}
  for (const key of Object.keys(record).sort()) {
    if (record[key] !== undefined) sorted[key] = canonical(record[key])
  }
  return sorted
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}

function idList(value: unknown): Row[] | null {
  if (value == null) return []
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  for (const entry of value) {
    const id = entry && typeof entry === 'object' ? (entry as Row).id : undefined
    if (typeof id !== 'string' || !id || seen.has(id)) return null
    seen.add(id)
  }
  return value as Row[]
}

function mergeObject(local: Row, baseline: Row, remote: Row, remoteWinsConflicts: boolean): Row {
  const merged: Row = { ...local }
  const keys = new Set([...Object.keys(local), ...Object.keys(baseline), ...Object.keys(remote)])
  for (const key of keys) {
    const localChanged = !same(local[key], baseline[key])
    const remoteChanged = !same(remote[key], baseline[key])
    // Twee mensen kunnen tegelijk hun eigen blok op hetzelfde (sub)item plaatsen.
    if ((key === 'ownerDayOffsets' || key === 'ownerWorkPeriods') && localChanged && remoteChanged) {
      merged[key] = mergeObject((local[key] ?? {}) as Row, (baseline[key] ?? {}) as Row, (remote[key] ?? {}) as Row, remoteWinsConflicts)
      continue
    }
    if (localChanged && !(remoteWinsConflicts && remoteChanged)) continue
    if (key in remote) merged[key] = remote[key]
    else delete merged[key]
  }
  return merged
}

/**
 * Three-way merge of a list whose entries carry a stable id (subitems,
 * journal). Returns null when an entry has no usable id; the caller then
 * falls back to treating the list as one value.
 */
function mergeIdList(local: unknown, baseline: unknown, remote: unknown, remoteWinsConflicts: boolean): Row[] | null {
  const localList = idList(local)
  const baselineList = idList(baseline)
  const remoteList = idList(remote)
  if (!localList || !baselineList || !remoteList) return null
  const baselineById = new Map(baselineList.map(entry => [entry.id as string, entry]))
  const remoteById = new Map(remoteList.map(entry => [entry.id as string, entry]))
  const localIds = new Set(localList.map(entry => entry.id as string))

  const merged: Row[] = []
  for (const entry of localList) {
    const id = entry.id as string
    const base = baselineById.get(id)
    const stored = remoteById.get(id)
    if (!base) {
      // Lokaal toegevoegd. Staat hetzelfde id ook al online, dan is dat onze
      // eigen eerdere save of dezelfde toevoeging: de lokale versie is actueel.
      merged.push(stored && remoteWinsConflicts ? stored : entry)
    } else if (!stored) {
      // Online verwijderd blijft verwijderd. Herstel is een aparte actie;
      // een late uren- of statuswijziging mag het subitem niet terugzetten.
      continue
    } else {
      merged.push(mergeObject(entry, base, stored, remoteWinsConflicts))
    }
  }
  for (const stored of remoteList) {
    const id = stored.id as string
    if (localIds.has(id)) continue
    const base = baselineById.get(id)
    // Niet in de baseline: door een collega toegevoegd. Wel in de baseline:
    // lokaal verwijderd; dat blijft zo, tenzij online voorrang heeft en het
    // element daar intussen is aangepast.
    if (!base || (remoteWinsConflicts && !same(stored, base))) merged.push(stored)
  }
  return merged
}

/**
 * Three-way merge for a board row.
 *
 * A tab may have an old local snapshot while another tab has already changed
 * the same item. Only fields that this tab changed versus its pulled baseline
 * may be written from the local row; all other fields keep the current remote
 * value. This prevents a harmless reorder or notes edit from restoring an old
 * timeline.
 */
export function mergeBoardRowAgainstRemote(local: Row, baseline: Row, remote: Row, remoteWinsConflicts = false): Row {
  const merged: Row = { ...local }

  for (const field of MERGE_FIELDS) {
    const localChanged = !same(local[field], baseline[field])
    const remoteChanged = !same(remote[field], baseline[field])
    if (localChanged && remoteChanged && ID_LIST_FIELDS.has(field)) {
      const list = mergeIdList(local[field], baseline[field], remote[field], remoteWinsConflicts)
      if (list) { merged[field] = list; continue }
    }
    if (!localChanged || (remoteWinsConflicts && remoteChanged)) merged[field] = remote[field] ?? null
  }

  const localExtra = (local.extra && typeof local.extra === 'object' ? local.extra : {}) as Row
  const baselineExtra = (baseline.extra && typeof baseline.extra === 'object' ? baseline.extra : {}) as Row
  const remoteExtra = (remote.extra && typeof remote.extra === 'object' ? remote.extra : {}) as Row
  merged.extra = mergeObject(localExtra, baselineExtra, remoteExtra, remoteWinsConflicts)

  return merged
}
