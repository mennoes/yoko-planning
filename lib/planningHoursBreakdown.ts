type HoursGroup = 'work' | 'meeting' | 'free'

/** Split the existing contributions without changing hours or rolling up items. */
export function groupPlanningHours<T extends { hours: number }>(
  contributions: readonly T[], groupFor: (contribution: T) => HoursGroup,
) {
  const grouped: Record<HoursGroup, T[]> = { work: [], meeting: [], free: [] }
  let maxHours = 0
  for (const contribution of contributions) {
    grouped[groupFor(contribution)].push(contribution)
    maxHours = Math.max(maxHours, contribution.hours)
  }
  const order: readonly HoursGroup[] = ['work', 'meeting', 'free']
  return order.filter(key => grouped[key].length > 0).map(key => ({
    key,
    rows: grouped[key].sort((a, b) => b.hours - a.hours).map(contribution => ({
      contribution,
      percent: maxHours > 0 ? (contribution.hours / maxHours) * 100 : 0,
    })),
  }))
}

/** Place every contribution once under its actual parent, never by title. */
export function nestPlanningHours<T, P extends { id: string }>(
  rows: readonly T[], projectFor: (row: T) => { id: string; parent?: P },
) {
  const groups = new Map<string, { id: string; parent?: P; rows: T[] }>()
  for (const row of rows) {
    const project = projectFor(row)
    const id = project.parent?.id ?? project.id
    let group = groups.get(id)
    if (!group) {
      group = { id, rows: [] }
      groups.set(id, group)
    }
    if (project.parent) group.parent = project.parent
    group.rows.push(row)
  }
  return [...groups.values()]
}
