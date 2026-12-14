import type { BoardGroup } from './boards'
import { itemDatums } from './itemDatums'
import { isCalendarOccurrence } from './googleMeetingArchive'
import { isDoneGroupName } from './groupMove'
import { effectiveCategory, isVrijGroup, type WorkloadCategory } from './workloadCategory'
import { isBirthdayReminder } from './workload'

export type TeamProjectRow = { board: string; agenda: string; id: string; name: string; start: string | null; end: string | null; owners: string[]; color: string }
export type TeamProjectLists = { current: TeamProjectRow[]; next: TeamProjectRow[] }

const ideaSections = new Set(['ideeen', 'socials', 'sales', 'lange termijn', 'kansen', 'sales en lange termijn', 'sales en kansen'])
export function isIdeaTodoSection(section: { id: string; title: string }) {
  const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' en ').replace(/[^a-z0-9]+/g, ' ').trim()
  return ideaSections.has(normalize(section.title)) || ideaSections.has(normalize(section.id))
}

export function teamProjectLists(boards: { id: string; name: string; groups: BoardGroup[] }[], today: string, overrides: Record<string, WorkloadCategory>): TeamProjectLists {
  const lists: TeamProjectLists = { current: [], next: [] }
  const day = new Date(today + 'T12:00:00Z')
  day.setUTCDate(day.getUTCDate() + 8 - (day.getUTCDay() || 7))
  const monday = day.toISOString().slice(0, 10)
  day.setUTCDate(day.getUTCDate() + 7)
  const until = day.toISOString().slice(0, 10)
  for (const board of boards) for (const group of board.groups) {
    if (isDoneGroupName(group.name) || /^(afgerond|archief|meetings?)\b/i.test(group.name.trim()) || isVrijGroup(group.name)) continue
    for (const item of group.items) {
      if (!item.name || item.status === 'Done' || isCalendarOccurrence(item) || isBirthdayReminder(item.name)) continue
      const key = board.id + '__' + item.id
      const category = effectiveCategory({ name: item.name, hours: item.estHours, source: item.source }, overrides[key])
      if (category === 'meeting' || category === 'vrij') continue
      const work = (item.subitems ?? []).filter((s, i) => {
        const c = effectiveCategory({ name: s.name, hours: s.estHours, source: s.source }, overrides[key + '__si' + i])
        return !isCalendarOccurrence(s) && !isBirthdayReminder(s.name ?? '') && c !== 'meeting' && c !== 'vrij'
      })
      const open = work.filter(s => s.status !== 'Done')
      const period = itemDatums({ ...item, subitems: open })
      const owners = [...new Set([item, ...open].flatMap(task => task.ownerIds ?? []).filter(Boolean))]
      const row = { board: board.id, agenda: board.name, id: item.id, name: item.name, start: period.startDate, end: period.endDate, owners, color: item.color || group.color }
      if (row.start && row.end) {
        if (row.start <= today && today <= row.end) lists.current.push(row)
        else if (row.start >= monday && row.start < until) lists.next.push(row)
      } else if ([item, ...work].some(s => /^working on|^bezig$/i.test(s.status ?? ''))) lists.current.push(row)
    }
  }
  const byName = (a: TeamProjectRow, b: TeamProjectRow) => a.agenda.localeCompare(b.agenda, 'nl') || a.name.localeCompare(b.name, 'nl')
  lists.current.sort(byName)
  lists.next.sort((a,b) => a.start!.localeCompare(b.start!) || byName(a,b))
  return lists
}
