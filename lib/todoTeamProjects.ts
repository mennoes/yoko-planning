import type { BoardGroup } from './boards'
import { itemDatums } from './itemDatums'
import { isCalendarOccurrence } from './googleMeetingArchive'
import { isDoneGroupName } from './groupMove'
import { effectiveCategory, isVrijGroup, type WorkloadCategory } from './workloadCategory'
import { isBirthdayReminder } from './workload'

type Task = { id: string; name: string; owners: string[] }
export type TeamProjectRow = Task & { board: string; agenda: string; start: string | null; end: string | null; color: string; tasks: Task[] }
const assigned = (ids: string[] = []) => ids.filter(id => id && id !== 'unassigned')
const active = (task: {status?: string}) => /^working on|^bezig$/i.test(task.status ?? '')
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
      const {startDate: start, endDate: end} = period
      const current = start && end ? start <= today && today <= end : [item, ...open].some(active)
      if (!current && !(start && start >= monday && start < until)) continue
      const from = current ? today : monday
      const to = current ? monday : until
      const parent = assigned(item.ownerIds)
      const tasks = open.filter(s => {
        const first = s.startDate || s.endDate || s.deadline
        const last = s.endDate || s.startDate || s.deadline
        return (current && active(s)) || (first && last && first < to && last >= from)
      }).map(s => {
        const ids = assigned(s.ownerIds)
        return {id: s.id, name: s.name, owners: ids.length ? ids : parent}
      })
      const owners = [...new Set([...parent, ...tasks.flatMap(s => s.owners)])]
      lists[current ? 'current' : 'next'].push({board: board.id, agenda: board.name, id: item.id,
        name: item.name, start, end, owners, color: item.color || group.color, tasks})
    }
  }
  const byName = (a: TeamProjectRow, b: TeamProjectRow) => a.agenda.localeCompare(b.agenda, 'nl') || a.name.localeCompare(b.name, 'nl')
  lists.current.sort(byName)
  lists.next.sort((a,b) => a.start!.localeCompare(b.start!) || byName(a,b))
  return lists
}
