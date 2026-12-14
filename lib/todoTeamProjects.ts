import type { BoardGroup } from './boards'
import { itemDatums } from './itemDatums'
import { isCalendarOccurrence } from './googleMeetingArchive'
import { isDoneGroupName } from './groupMove'
import { effectiveCategory, isVrijGroup, type WorkloadCategory } from './workloadCategory'
import { isBirthdayReminder } from './workload'

type Task = { status: string; id: string; name: string; owners: string[]; deadline: string | null; start: string | null; end: string | null }
export type TeamProjectRow = Task & { board: string; agenda: string; color: string; tasks: Task[]; firstDeadline: string | null }
const assigned = (ids: string[] = []) => ids.filter(id => id && id !== 'unassigned')
const active = (task: {status?: string}) => /^working on|^bezig$/i.test(task.status ?? '')
export type TeamProjectLists = { periods: Record<'current' | 'next', [string, string]>; today: string; current: TeamProjectRow[]; next: TeamProjectRow[] }

const ideaSections = new Set(['ideeen', 'socials', 'sales', 'lange termijn', 'kansen', 'sales en lange termijn', 'sales en kansen'])
export function isIdeaTodoSection(section: { id: string; title: string }) {
  const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' en ').replace(/[^a-z0-9]+/g, ' ').trim()
  return ideaSections.has(normalize(section.title)) || ideaSections.has(normalize(section.id))
}

export function teamProjectLists(boards: { id: string; name: string; groups: BoardGroup[] }[], today: string, overrides: Record<string, WorkloadCategory>, weekOffset = 0): TeamProjectLists {
  const day = new Date(today + 'T12:00:00Z')
  day.setUTCDate(day.getUTCDate() + 1 - (day.getUTCDay() || 7) + weekOffset * 7)
  const dateAt = (offset: number) => {
    const date = new Date(day)
    date.setUTCDate(day.getUTCDate() + offset)
    return date.toISOString().slice(0, 10)
  }
  const selected = dateAt(0)
  const selectedEnd = dateAt(4)
  const monday = dateAt(7)
  const nextEnd = dateAt(11)
  const lists: TeamProjectLists = {
    today, current: [], next: [],
    periods: { current: [selected, selectedEnd], next: [monday, nextEnd] },
  }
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
      const current = start && end ? start <= selectedEnd && end >= selected : weekOffset === 0 && [item, ...open].some(active)
      if (!current && !(start && end && start > selectedEnd && start <= nextEnd && end >= monday)) continue
      const from = current ? selected : monday
      const to = current ? selectedEnd : nextEnd
      const parent = assigned(item.ownerIds)
      const tasks = open.filter(s => {
        const first = s.startDate || s.endDate
        const last = s.endDate || s.startDate
        if (first && last) return first <= to && last >= from
        return (current && weekOffset === 0 && active(s)) || (s.deadline && s.deadline >= from && s.deadline <= to)
      }).map(s => {
        const ids = assigned(s.ownerIds)
        return {id: s.id, status: s.status ?? '', name: s.name, owners: ids.length ? ids : parent,
          deadline: s.deadline || null, start: s.startDate, end: s.endDate}
      })
      const owners = [...new Set([...parent, ...tasks.flatMap(s => s.owners)])]
      const firstDeadline = [item.deadline, ...tasks.map(s => s.deadline)].filter(Boolean).sort()[0] || null
      lists[current ? 'current' : 'next'].push({board: board.id, agenda: board.name, id: item.id,
        name: item.name, status: item.status ?? '', start, end, deadline: item.deadline, firstDeadline, owners, color: item.color || group.color, tasks})
    }
  }
  const byName = (a: TeamProjectRow, b: TeamProjectRow) => a.agenda.localeCompare(b.agenda, 'nl') || a.name.localeCompare(b.name, 'nl')
  lists.current.sort((a,b) => (a.firstDeadline || '9999-12-31').localeCompare(b.firstDeadline || '9999-12-31')
    || (a.end || '9999-12-31').localeCompare(b.end || '9999-12-31') || byName(a,b))
  lists.next.sort((a,b) => a.start!.localeCompare(b.start!) || byName(a,b))
  return lists
}
