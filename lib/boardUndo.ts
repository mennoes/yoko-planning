import type { BoardGroup, BoardItem } from './boards'

type Rec = Record<string, unknown>

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value ?? null
  const record = value as Rec
  const sorted: Rec = {}
  for (const key of Object.keys(record).sort()) {
    if (record[key] !== undefined) sorted[key] = canonical(record[key])
  }
  return sorted
}
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}

function withIds(value: unknown): Rec[] | null {
  if (value == null) return []
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  for (const entry of value) {
    const id = entry && typeof entry === 'object' ? (entry as Rec).id : undefined
    if (typeof id !== 'string' || !id || seen.has(id)) return null
    seen.add(id)
  }
  return value as Rec[]
}

/** Zet in `current` alleen de velden terug die tussen `before` en `after` zijn gewijzigd. */
function revertFields(current: Rec, before: Rec, after: Rec): Rec {
  const next: Rec = { ...current }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'id' || same(before[key], after[key])) continue
    if (key === 'subitems') {
      const list = revertList(current[key], before[key], after[key])
      if (list) { next[key] = list; continue }
    }
    if (before[key] === undefined) delete next[key]
    else next[key] = before[key]
  }
  return next
}

/** Zelfde idee voor een lijst met id's (subitems). null = geen bruikbare id's. */
function revertList(current: unknown, before: unknown, after: unknown): Rec[] | null {
  const cur = withIds(current), bef = withIds(before), aft = withIds(after)
  if (!cur || !bef || !aft) return null
  const beforeById = new Map(bef.map(entry => [entry.id as string, entry]))
  const afterById = new Map(aft.map(entry => [entry.id as string, entry]))
  const next: Rec[] = []
  for (const entry of cur) {
    const id = entry.id as string
    const b = beforeById.get(id), a = afterById.get(id)
    if (a && !b) continue                          // door de actie toegevoegd
    next.push(a && b && !same(a, b) ? revertFields(entry, b, a) : entry)
  }
  const present = new Set(next.map(entry => entry.id as string))
  bef.forEach((entry, index) => {
    const id = entry.id as string
    if (afterById.has(id) || present.has(id)) return // niet door de actie verwijderd
    next.splice(Math.min(index, next.length), 0, entry)
    present.add(id)
  })
  const survivingAfter = aft.filter(entry => beforeById.has(entry.id as string)).map(entry => entry.id as string)
  const survivingBefore = bef.filter(entry => afterById.has(entry.id as string)).map(entry => entry.id as string)
  if (!same(survivingBefore, survivingAfter)) return restoreOrder(next as Array<Rec & { id: string }>, survivingBefore)
  return next
}

/** Herstelt de onderlinge volgorde van `ids` (zoals in `order`) zonder andere elementen te verplaatsen. */
function restoreOrder<T extends { id: string }>(list: T[], order: string[]): T[] {
  const wanted = order.filter(id => list.some(entry => entry.id === id))
  const moving = new Set(wanted)
  const byId = new Map(list.map(entry => [entry.id, entry]))
  let cursor = 0
  return list.map(entry => moving.has(entry.id) ? byId.get(wanted[cursor++])! : entry)
}

type Located = { groupId: string; index: number; item: BoardItem }
function locate(groups: BoardGroup[]): Map<string, Located> {
  const map = new Map<string, Located>()
  for (const group of groups) group.items.forEach((item, index) => {
    if (!map.has(item.id)) map.set(item.id, { groupId: group.id, index, item })
  })
  return map
}

/**
 * Ongedaan maken zonder het werk van collega's terug te zetten.
 *
 * Eerder schreef 'ongedaan maken' de hele agenda van vóór de actie terug —
 * inclusief de oude waarden van alles wat een collega sindsdien had
 * gewijzigd. Deze functie neemt de actuele staat (`current`) en draait
 * daarin uitsluitend terug wat de actie zelf veranderde: het verschil
 * tussen `before` (vlak vóór de actie) en `after` (vlak erna).
 */
export function revertBoardChange(current: BoardGroup[], before: BoardGroup[], after: BoardGroup[]): BoardGroup[] {
  const beforeGroups = new Map(before.map(group => [group.id, group]))
  const afterGroups = new Map(after.map(group => [group.id, group]))
  const beforeItems = locate(before)
  const afterItems = locate(after)

  let groups: BoardGroup[] = current.map(group => ({ ...group, items: [...group.items] }))

  // Groepen die de actie verwijderde komen terug (items volgen hieronder).
  before.forEach((group, index) => {
    if (afterGroups.has(group.id) || groups.some(g => g.id === group.id)) return
    groups.splice(Math.min(index, groups.length), 0, { ...group, items: [] })
  })
  // Naam, kleur, ingeklapt: alleen wat de actie wijzigde.
  groups = groups.map(group => {
    const b = beforeGroups.get(group.id), a = afterGroups.get(group.id)
    if (!b || !a) return group
    const next = { ...group }
    for (const key of ['name', 'color', 'collapsed'] as const) {
      if (!same(b[key], a[key])) (next as Rec)[key] = b[key]
    }
    return next
  })

  const find = (id: string) => {
    for (const group of groups) {
      const index = group.items.findIndex(item => item.id === id)
      if (index >= 0) return { group, index }
    }
    return null
  }
  const place = (item: BoardItem, where: Located) => {
    const target = groups.find(group => group.id === where.groupId)
    if (!target) return false
    target.items.splice(Math.min(where.index, target.items.length), 0, item)
    return true
  }

  for (const id of new Set([...beforeItems.keys(), ...afterItems.keys()])) {
    const b = beforeItems.get(id), a = afterItems.get(id)
    const at = find(id)
    if (a && !b) {                                  // door de actie toegevoegd
      if (at) at.group.items.splice(at.index, 1)
      continue
    }
    if (b && !a) {                                  // door de actie verwijderd
      if (!at) place(b.item, b)
      continue
    }
    if (!a || !b || !at) continue
    if (!same(a.item, b.item)) {
      at.group.items[at.index] = revertFields(at.group.items[at.index] as unknown as Rec, b.item as unknown as Rec, a.item as unknown as Rec) as unknown as BoardItem
    }
    if (a.groupId !== b.groupId && at.group.id !== b.groupId && groups.some(group => group.id === b.groupId)) {
      const [item] = at.group.items.splice(at.index, 1)
      place(item, b)
    }
  }

  // Volgorde binnen een groep: alleen herstellen als de actie die wijzigde.
  groups = groups.map(group => {
    const b = beforeGroups.get(group.id), a = afterGroups.get(group.id)
    if (!b || !a) return group
    const inAfter = new Set(a.items.map(item => item.id))
    const inBefore = new Set(b.items.map(item => item.id))
    const beforeOrder = b.items.map(item => item.id).filter(id => inAfter.has(id))
    const afterOrder = a.items.map(item => item.id).filter(id => inBefore.has(id))
    if (beforeOrder.join('\n') === afterOrder.join('\n')) return group
    return { ...group, items: restoreOrder(group.items, beforeOrder) }
  })

  // Groepen die de actie toevoegde verdwijnen weer, tenzij er intussen
  // iets in staat dat niet van deze actie is.
  groups = groups.filter(group => beforeGroups.has(group.id) || !afterGroups.has(group.id) || group.items.length > 0)

  // Groepsvolgorde: idem.
  const beforeOrder = before.map(group => group.id).filter(id => afterGroups.has(id))
  const afterOrder = after.map(group => group.id).filter(id => beforeGroups.has(id))
  if (beforeOrder.join('\n') !== afterOrder.join('\n')) groups = restoreOrder(groups, beforeOrder)

  return groups
}
