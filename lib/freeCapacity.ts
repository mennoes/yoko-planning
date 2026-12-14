/** Vrij blokkeert beschikbaarheid, onafhankelijk van eventueel ontbrekende
 * estHours op een agenda-item. */
export const FREE_DAY_HOURS = 8

/** Alleen de kleur: toets iedere werkdag apart, niet alleen het weektotaal.
 * Een dubbel verlofitem op maandag mag een ontbrekende vrijdag niet vullen. */
export function isFullLeaveWeek(monday: Date, weeklyCapacity: number, rows: readonly {
  isVrij: boolean; hours: number; project: { startDate: string | null; endDate: string | null; startTime?: string | null; endTime?: string | null }
}[]): boolean {
  if (!rows.some(r => r.isVrij)) return false
  const days = Array.from({ length: 5 }, (_, i) => {
    const d = new Date(monday)
    d.setDate(d.getDate() + i)
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
  })
  const coverage = [0, 0, 0, 0, 0]
  for (const { isVrij, hours, project: p } of rows) {
    if (!isVrij || !p.startDate || !p.endDate) continue
    const hits = days.map((d, i) => d >= p.startDate! && d <= p.endDate! ? i : -1).filter(i => i >= 0)
    if (!hits.length) continue
    // Zonder tijden geldt de hele dag, ook als het verlof over meerdere
    // personen is verdeeld. De uren in de bol zelf blijven ongewijzigd.
    let perDay = !p.startTime && !p.endTime ? FREE_DAY_HOURS : hours / hits.length
    if (p.startDate === p.endDate && p.startTime && p.endTime) {
      const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
      perDay = Math.min(perDay, Math.max(0, minutes(p.endTime) - minutes(p.startTime)) / 60)
    }
    for (const i of hits) coverage[i] += perDay
  }
  const needed = weeklyCapacity > 0 ? Math.min(FREE_DAY_HOURS, weeklyCapacity / 5) : FREE_DAY_HOURS
  return coverage.every(h => h + 0.00001 >= needed)
}

export function blockedHoursForWorkdays(workdays: number): number {
  return Math.max(0, workdays) * FREE_DAY_HOURS
}

/**
 * Hoeveel uur blokkeert een vrij-item in dit stuk van de periode?
 *
 * Standaard een hele werkdag per dag. Een vakantie is geen klus met een
 * urenschatting, en Google-items hebben vaak 0 uur staan — die zouden
 * anders helemaal uit de werkdruk verdwijnen.
 *
 * Maar staat er op een eigen item wél een aantal uren, dan telt dát.
 * Anders typ je in de popup een ander getal en verandert er niets aan de
 * bol: precies de verwarring waar dit voor is. Die uren gelden per
 * persoon, niet gedeeld door het aantal mensen — twee mensen die samen
 * een dag reizen zijn allebei die dag weg.
 *
 * Een nieuw item krijgt automatisch werkdagen × 8 uur, dus zonder
 * ingreep komt er hetzelfde getal uit als voorheen.
 */
export function vrijHoursForOverlap(options: {
  /** Werkdagen in het zichtbare stuk (week, dag, maand). */
  overlapWorkdays: number
  /** Werkdagen in de hele periode van het item. */
  totalWorkdays: number
  /** De uren die op dit item staan voor deze persoon, 0 als er niets staat. */
  ownHours: number
  /** Google blijft op de hele dag: die uren komen uit de afspraakduur en
   *  zijn geen keuze van de gebruiker. */
  allowOwnHours: boolean
}): number {
  const { overlapWorkdays, totalWorkdays, ownHours, allowOwnHours } = options
  if (!allowOwnHours || !(ownHours > 0) || totalWorkdays <= 0) {
    return blockedHoursForWorkdays(overlapWorkdays)
  }
  return Math.round((overlapWorkdays / totalWorkdays) * ownHours * 10) / 10
}
