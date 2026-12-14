// ISO weekday: 1 = maandag, ... 7 = zondag.
export function isoWeekday(date: Date): number {
  const day = date.getDay()
  return day === 0 ? 7 : day
}

/** Sluit de werkweek af na de laatste ingestelde werkdag om 18:00. */
export function isWorkWeekFinished(now: Date, daysOff: number[], endHour = 18): boolean {
  const off = new Set(daysOff)
  const workingDays = [1, 2, 3, 4, 5].filter(day => !off.has(day))
  if (workingDays.length === 0) return false

  const lastWorkingDay = workingDays[workingDays.length - 1]
  const currentDay = isoWeekday(now)
  return currentDay > lastWorkingDay
    || (currentDay === lastWorkingDay && now.getHours() >= endHour)
}

const amsterdam = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const cutoff = 17 * 60 + 30

/** Dagnummers zijn kalenderdagen, onafhankelijk van de lengte van een zomertijdnacht. */
export function homeTodoClock(now: Date) {
  const parts = Object.fromEntries(amsterdam.formatToParts(now).map(p => [p.type, p.value]))
  const today = Date.UTC(+parts.year, +parts.month - 1, +parts.day) / 86400000
  const minutes = +parts.hour * 60 + +parts.minute
  const afterCutoff = minutes >= cutoff
  // Op de dagen van de klokwissel opnieuw bepalen zodra de nacht voorbij is.
  const wakeMinute = minutes < 240 ? 240 : afterCutoff ? 1440 : cutoff
  const delay = (wakeMinute - minutes) * 60000 - now.getSeconds() * 1000 - now.getMilliseconds()
  return { today, afterCutoff, delay }
}

/** Eén vermelding per getoonde week, binnen de persoonlijke projectperiode. */
export function homeTodoDay(
  item: { startDate: string | null; endDate: string | null; done: boolean },
  category: string, monday: number, clock: ReturnType<typeof homeTodoClock>,
): number {
  const start = item.startDate ? Date.parse(item.startDate) / 86400000 : monday
  const end = item.endDate ? Date.parse(item.endDate) / 86400000 : start
  const work = category === 'maken' || category === 'overhead'
  const first = Math.max(start, monday)
  const last = Math.min(end, monday + 6)
  let day = Math.max(first, Math.min(clock.today, last))
  if (work && start < end && !item.done) {
    // De weekkaart houdt het urentotaal van deze week. Werk dat doorloopt
    // naar volgende week staat daar op maandag, nooit op de vorige maandag.
    const lastWorkday = Math.min(last, monday + 4)
    if (clock.afterCutoff && day === clock.today && day < lastWorkday) day++
    if (first <= lastWorkday) day = Math.min(day, lastWorkday)
  }
  return day - monday
}
