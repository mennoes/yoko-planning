import type { SupabaseClient } from '@supabase/supabase-js'
import { googleMeetingArchiveCutoff, isOldGoogleMeetingDate } from './googleMeetingArchive'
import { effectiveCategory, isVrijGroup, type WorkloadCategory } from './workloadCategory'
import { isBirthdayReminder } from './workload'
import { logSystemItemActivity, type SystemItemActivity } from './systemItemActivity'

type Sub = {
  id?: string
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
  const source = row.source === 'google' || !!row.external_id ? 'google' : undefined
  const isMeeting = (entry: Sub, id: string) => {
    const name = entry.name ?? ''
    return !isVrijGroup(groupName) && !isBirthdayReminder(name)
      && effectiveCategory({ name, source: entry.source, hours: Number(entry.estHours) || 0 }, categories.get(id)) === 'meeting'
  }
  const canFinish = (entry: Sub) => entry.statusOverride !== 'active'
    && !['Done', 'Stuck'].includes((entry.status ?? '').trim())
    && (!entry.autoFinishedMeetingDate || entry.autoFinishedMeetingDate !== (entry.endDate ?? entry.startDate))
    && isOldGoogleMeetingDate(entry.endDate ?? entry.startDate, cutoff)
  const subs = Array.isArray(row.subitems) ? row.subitems : []
  const changedSubs: Sub[] = []
  const subitems = subs.map((sub, index) => {
    if (!sub || !canFinish(sub)) return sub
    const subSource = sub.source ?? (sub.googleSeriesId ? 'google' : undefined)
    if (!isMeeting({ ...sub, source: subSource }, `${projectId}__si${index}`)) return sub
    changedSubs.push(sub)
    return { ...sub, status: 'Done', ...(subSource !== 'google' ? { autoFinishedMeetingDate: sub.endDate ?? sub.startDate } : {}) }
  })

  const parent: Sub = { name: row.name, source, status: row.status ?? undefined, statusOverride: row.extra?.statusOverride,
    autoFinishedMeetingDate: row.extra?.autoFinishedMeetingDate,
    startDate: row.start_date, endDate: row.end_date, estHours: Number(row.est_hours) || 0 }
  const closeParent = canFinish(parent) && isMeeting(parent, projectId)
    && subitems.every(sub => sub?.status === 'Done' && isOldGoogleMeetingDate(sub.endDate ?? sub.startDate, cutoff))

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
  const [{ data: overrides, error: categoryError }, { data: groups, error: groupError }] = await Promise.all([
    admin.from('workload_categories').select('item_id, category'),
    admin.from('board_groups').select('id, name').is('deleted_at', null),
  ])
  if (categoryError || groupError) throw new Error(categoryError?.message ?? groupError?.message)
  const categories = new Map<string, WorkloadCategory>((overrides ?? []).map(row => [row.item_id, row.category]))
  const groupNames = new Map<string, string>((groups ?? []).map(row => [row.id, row.name]))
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
      if (!row.updated_at || !row.board_id || (row.group_id && !groupNames.has(row.group_id))) return
      const { patch, closeParent, changedSubs } = pastMeetingChanges(row, cutoff, categories, groupNames.get(row.group_id ?? ''))
      if (!closeParent && !changedSubs.length) return
      // Onlangs door een collega aangepast? Nooit een oude snapshot
      // terugschrijven; de volgende sweep beslist opnieuw.
      const result = await admin.from('board_items').update(patch).eq('id', row.id)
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
          detail: `${entry.name ?? row.name}: ${entry.status || '—'} → Done (meer dan drie dagen voorbij)`,
        })
        if (error) console.error('[past-meetings] activity:', error)
      }
    }
    // De historische inhaalronde kan veel rijen raken. Houd de
    // gelijktijdigheid begrensd, ook bij een volle pagina.
    for (let offset = 0; offset < rows.length; offset += 8) {
      await Promise.all(rows.slice(offset, offset + 8).map(finishRow))
    }
    if (rows.length < 300) break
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
