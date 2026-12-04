/** Inclusive ISO calendar dates, counted without time zones or DST. */
export function weekdays(start: string, end: string): number {
  const first = Date.parse(start), last = Date.parse(end)
  const length = (last - first) / 86400000 + 1
  if (!Number.isInteger(length) || length <= 0) return 0
  let count = Math.floor(length / 7) * 5
  const weekday = new Date(first).getUTCDay()
  for (let i = 0; i < length % 7; i++) {
    const day = (weekday + i) % 7
    if (day !== 0 && day !== 6) count++
  }
  return count
}

export function hoursInSelectedRange(start: string | null, end: string | null, hours: number, from: string, until: string): number {
  if (!start || !(hours > 0)) return 0
  const final = end || start
  const total = weekdays(start, final)
  if (!total) return 0
  const overlap = weekdays(from && from > start ? from : start, until && until < final ? until : final)
  return hours * overlap / total
}
