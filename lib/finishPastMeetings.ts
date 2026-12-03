import type { SupabaseClient } from '@supabase/supabase-js'
import { googleMeetingArchiveCutoff, isCalendarOccurrence, isOldGoogleMeetingDate } from './googleMeetingArchive'
import { effectiveCategory, isVrijGroup, type WorkloadCategory } from './workloadCategory'
import { isBirthdayReminder } from './workload'
import { logSystemItemActivity, type SystemItemActivity } from './systemItemActivity'

type Sub = {
  id?: string
  sourceItemId?: string
  name?: string
  source?: string
  googleSeriesId?: string
  status?: string
  statusOverride?: string
  autoFinishedMeetingDate?: string
  startDate?: string | null
  endDate?: string | null
  estHours?: number
}

type Row = {
  id: string
  board_id: string
  group_id: string | null
  name: string
  source: string | null
  external_id: string | null
  status: string | null
  updated_at: string
  start_date: string | null
  end_date: string | null
  est_hours: number | null
  extra: (Record<string, unknown> & { statusOverride?: string; autoFinishedMeetingDate?: string }) | null
  subitems: Sub[] | null
}

export function pastMeetingChanges(row: Row, cutoff: string, categories: ReadonlyMap<string, WorkloadCategory>, groupName?: string) {
  const projectId = `${row.board_id}__${row.id}`
  const source = row.source === 'google' || !!row.external_id || /(^|_)it_g_|^gcal_/i.test(row.id) ? 'google' : undefined
  const isMeeting = (entry: Sub, id: string) => {
    const name = entry.name ?? ''
    return !isVrijGroup(groupName) && !isBirthdayReminder(name)
      && effectiveCategory({ name, source: entry.source, hours: Number(entry.estHours) || 0 }, categories.get(id)) === 'meeting'
  }
  const canFinish = (entry: Sub) => entry.statusOverride !== 'active'
    && !['Done', 'Stuck'].includes((entry.status ?? '').trim())
    && (!entry.autoFinishedMeetingDate || entry.autoFinishedMeetingDate !== (entry.endDate ?? entry.startDate))
    && isOldGoogleMeetingDate(entry.endDate ?? entry.startDate, cutoff)
  const excludedSeries = source === 'google' && !isMeeting({ name: row.name, source }, projectId)
  const subs = Array.isArray(row.subitems) ? row.subitems : []
  const changedSubs: Sub[] = []
  const subitems = subs.map((sub, index) => {
    if (!sub || !canFinish(sub)) return sub
    const subSource = isCalendarOccurrence(sub) ? 'google' : sub.source
    // Historic Google children are often named only 'wo 3 jun'. Never
    // classify such a vacation/birthday occurrence as a meeting by its ID.
    if (subSource === 'google' && excludedSeries) return sub
    if (!isMeeting({ ...sub, source: subSource }, `${projectId}__si${index}`)) return sub
    changedSubs.push(sub)
    return { ...sub, status: 'Done', ...(subSource !== 'google' ? { autoFinishedMeetingDate: sub.endDate ?? sub.startDate } : {}) }
  })

  // Some legacy series have dates only on the children; infer a date only
  // for their roll-up. Undated, future or deliberately active children veto
  // completion of the parent below. Never fill in a cleared timeline.
  const seriesEnd = source && !row.extra?.datesOverride && subs.length
    ? subs.reduce((last, sub) => { const end = sub?.endDate ?? sub?.startDate ?? ''; return end > last ? end : last }, '')
    : null
  const parent: Sub = { name: row.name, source, status: row.status ?? undefined, statusOverride: row.extra?.statusOverride,
    autoFinishedMeetingDate: row.extra?.autoFinishedMeetingDate,
    startDate: row.start_date, endDate: row.end_date ?? row.start_date ?? seriesEnd, estHours: Number(row.est_hours) || 0 }
  const closeParent = canFinish(parent) && isMeeting(parent, projectId)
    && subitems.every(sub => sub?.status === 'Done' && sub.statusOverride !== 'active' && isOldGoogleMeetingDate(sub.endDate ?? sub.startDate, cutoff))

  return {
    patch: {
      ...(closeParent ? { status: 'Done' } : {}),
      ...(closeParent && !source ? { extra: { ...row.extra, autoFinishedMeetingDate: row.end_date ?? row.start_date } } : {}),
      ...(changedSubs.length ? { subitems } : {}),
    },
    closeParent, changedSubs,
  }
}

let meetingActivityHasMeta = true
export async function logMeetingCompletion(admin: SupabaseClient, entry: SystemItemActivity) {
  if (meetingActivityHasMeta) {
    const error = await logSystemItemActivity(admin, entry)
    if (!error) return null
    if (!/column.*meta|meta.*schema cache/i.test(error)) return error
    meetingActivityHasMeta = false
  }
  // Oudere installaties hebben geen activity.meta. Een lege user_id
  // verschijnt in Activiteit als ‘Yoko automatisch’; houd de rest leesbaar.
  const { error } = await admin.from('activity').insert({
    user_id: null,
    action: entry.action,
    target: `board_item:${entry.itemId}`,
    detail: entry.detail ?? null,
  })
  return error?.message ?? null
}

export async function finishPastMeetings(admin: SupabaseClient, now = new Date()) {
  const cutoff = googleMeetingArchiveCutoff(now)
  // Classifications and live groups must be complete before writing even
  // one status: an omitted 'Vrij' override must never become a meeting.
  async function allReferences(table: string, fields: string, key: string, activeOnly = false) {
    const records: Record<string, string>[] = []
    let after: string | undefined
    for (;;) {
      let query = admin.from(table).select(fields).order(key).limit(300)
      if (activeOnly) query = query.is('deleted_at', null)
      if (after) query = query.gt(key, after)
      const { data, error } = await query
      if (error || !data) throw new Error(error?.message ?? 'Onvolledige meetingcontrole')
      if (!data.length) return records
      const page = data as unknown as Record<string, string>[]
      records.push(...page)
      after = page[page.length - 1][key]
    }
  }
  const [overrides, groups, boards] = await Promise.all([
    allReferences('workload_categories', 'item_id,category', 'item_id'),
    allReferences('board_groups', 'id,board_id,name', 'id', true),
    allReferences('boards', 'id', 'id'),
  ])
  const categories = new Map<string, WorkloadCategory>(overrides.map(r => [r.item_id, r.category as WorkloadCategory]))
  const activeBoards = new Set(boards.map(r => r.id))
  const activeGroups = new Map(groups.map(r => [r.id, r]))
  let items = 0, subitems = 0, conflicts = 0
  let lastId: string | undefined
  for (;;) {
    const scan = admin.from('board_items')
      .select('id, board_id, group_id, name, source, external_id, status, updated_at, start_date, end_date, est_hours, extra, subitems')
      .is('deleted_at', null).order('id').limit(300)
    const { data, error } = await (lastId ? scan.gt('id', lastId) : scan)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as Row[]
    if (!rows.length) break
    const finishRow = async (row: Row) => {
      const group = activeGroups.get(row.group_id ?? '')
      if (!row.updated_at || !activeBoards.has(row.board_id) || !group || group.board_id !== row.board_id) return
      const { patch, closeParent, changedSubs } = pastMeetingChanges(row, cutoff, categories, group.name)
      if (!closeParent && !changedSubs.length) return
      // Onlangs door een collega aangepast? Nooit een oude snapshot
      // terugschrijven; de volgende sweep beslist opnieuw.
      const result = await admin.from('board_items').update(patch).eq('id', row.id)
        .eq('board_id', row.board_id).eq('group_id', group.id)
        .eq('updated_at', row.updated_at).is('deleted_at', null).select('id').maybeSingle()
      if (result.error) throw new Error(result.error.message)
      if (!result.data) { conflicts++; return }
      if (closeParent) items++
      subitems += changedSubs.length
      const changes = [...(closeParent ? [{ name: row.name, status: row.status, isSub: false }] : []),
        ...changedSubs.map(sub => ({ ...sub, isSub: true }))]
      for (const entry of changes) {
        const error = await logMeetingCompletion(admin, {
          itemId: row.id, boardId: row.board_id, itemName: entry.name ?? row.name,
          action: entry.isSub ? 'rondde subitem automatisch af' : 'wijzigde status',
          ...(entry.isSub ? {} : { field: 'status', before: entry.status ?? '', after: 'Done' }),
          source: 'past_meetings',
          detail: `${entry.name ?? row.name}: ${entry.status || '—'} → Done (minstens twee kalenderdagen voorbij)`,
        })
        if (error) console.error('[past-meetings] activity:', error)
      }
    }
    // De historische inhaalronde kan veel rijen raken. Houd de
    // gelijktijdigheid begrensd, ook bij een volle pagina.
    for (let offset = 0; offset < rows.length; offset += 8) {
      await Promise.all(rows.slice(offset, offset + 8).map(finishRow))
    }
    // PostgREST can impose a smaller limit than requested. Only an empty
    // page is EOF. Keyset paging remains stable as statuses are updated.
    lastId = rows[rows.length - 1].id
  }
  return { items, subitems, conflicts }
}

let lastSweep = 0
let sweep: ReturnType<typeof finishPastMeetings> | undefined

// Hergebruik de toch al geplande synchronisatie, zonder bij iedere open
// tab de volledige agenda opnieuw uit te lezen.
export async function finishPastMeetingsOnSync(admin: SupabaseClient) {
  if (sweep) return sweep
  if (Date.now() - lastSweep < 60 * 60 * 1000) return null
  sweep = finishPastMeetings(admin)
  try {
    const result = await sweep
    lastSweep = Date.now()
    return result
  } finally { sweep = undefined }
}
