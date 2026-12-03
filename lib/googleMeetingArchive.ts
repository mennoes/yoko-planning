export function googleMeetingArchiveCutoff(now: Date): string {
  const [y, m, d] = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 3)).toISOString().slice(0, 10)
}

export function isOldGoogleMeetingDate(end: string | null | undefined, cutoff: string): boolean {
  return !!end && /^\d{4}-\d{2}-\d{2}$/.test(end) && end < cutoff
}

type Meeting = {
  source?: string
  status?: string
  statusOverride?: string
  startDate?: string | null
  endDate?: string | null
}

// Archive for display only. Do not edit the status, date, placement or hours.
export function isPastGoogleMeeting(item: Meeting & { subitems?: Meeting[] }, cutoff: string): boolean {
  const isOld = (entry: Meeting) => entry.source === 'google' &&
    entry.statusOverride !== 'active' && entry.status !== 'Stuck' &&
    isOldGoogleMeetingDate(entry.endDate ?? entry.startDate, cutoff)
  return isOld(item) && (item.subitems ?? []).every(sub =>
    sub.statusOverride !== 'active' && (sub.status === 'Done' || isOld(sub)))
}
