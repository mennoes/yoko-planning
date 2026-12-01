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
