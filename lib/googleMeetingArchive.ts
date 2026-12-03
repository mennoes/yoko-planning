const amsterdamDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' })
export function googleMeetingArchiveCutoff(now: Date): string {
  const [y, m, d] = amsterdamDay.format(now).split('-').map(Number)
  // Inclusive: a Monday meeting becomes eligible on Wednesday in Amsterdam.
  return new Date(Date.UTC(y, m - 1, d - 2)).toISOString().slice(0, 10)
}

export function isOldGoogleMeetingDate(end: string | null | undefined, cutoff: string): boolean {
  return !!end && /^\d{4}-\d{2}-\d{2}$/.test(end) && end <= cutoff
}

type Meeting = {
  id?: string
  sourceItemId?: string
  googleSeriesId?: string
  datesOverride?: boolean
  source?: string
  status?: string
  statusOverride?: string
  startDate?: string | null
  endDate?: string | null
}

// Older imports stored calendar occurrence IDs, but not yet a source field.
// Never infer provenance merely from an imported parent: it can also have
// hand-created child tasks. An explicit manual source wins.
export function isCalendarOccurrence(entry: Meeting): boolean {
  if (entry.source) return entry.source === 'google'
  if (entry.googleSeriesId || entry.id?.startsWith('si_g_')) return true
  // historicalSubitemsForRow used both IDs but omitted source. An ordinary
  // nested task can also carry sourceItemId, so require the exact import pair.
  const original = entry.sourceItemId
  return typeof original === 'string' && /^(?:it_g_|gcal_).+/.test(original)
    && entry.id === `si_history_${original}`
}

// Archive for display only. Do not edit the status, date, placement or hours.
export function isPastGoogleMeeting(item: Meeting & { subitems?: Meeting[] }, cutoff: string): boolean {
  if (!isCalendarOccurrence(item) || item.statusOverride === 'active' || item.status === 'Stuck') return false
  const children = item.subitems ?? []
  const end = item.endDate ?? item.startDate
  if (!isOldGoogleMeetingDate(end, cutoff) && (end || item.datesOverride || !children.length)) return false
  return children.every(sub => sub && sub.statusOverride !== 'active' && sub.status !== 'Stuck'
    && isOldGoogleMeetingDate(sub.endDate ?? sub.startDate, cutoff)
    && (sub.status === 'Done' || isCalendarOccurrence(sub)))
}
