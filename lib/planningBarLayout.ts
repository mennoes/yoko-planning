type VisibleBar = { id: string; start: number; end: number; height: number }

/** Pack the actual visible rectangles, in rendering priority order. */
export function placePlanningBars(bars: VisibleBar[], gap: number) {
  const placed: (VisibleBar & { top: number; bottom: number })[] = []
  const tops = new Map<string, number>()
  let bottom = 0
  for (const bar of bars) {
    const blockers = placed
      .filter(other => other.start < bar.end && bar.start < other.end)
      .sort((a, b) => a.top - b.top)
    let top = gap
    for (const blocker of blockers) {
      if (top + bar.height + gap <= blocker.top) break
      top = Math.max(top, blocker.bottom + gap)
    }
    const barBottom = top + bar.height
    placed.push({ ...bar, top, bottom: barBottom })
    tops.set(bar.id, top)
    bottom = Math.max(bottom, barBottom)
  }
  return { tops, bottom }
}
