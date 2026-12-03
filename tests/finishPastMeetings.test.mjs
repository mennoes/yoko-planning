import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as archive from '../lib/googleMeetingArchive.ts'

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
test('only authenticated daily maintenance performs the historical sweep, never a user calendar refresh', () => {
  const route = read('app/api/maintenance/prune/route.ts')
  assert.match(route, /if \(auth !== `Bearer \$\{secret\}`\)/)
  assert.match(route, /finishedMeetings: secret \? await finishPastMeetingsOnSync\(supabaseAdmin\) : null/)
  assert.doesNotMatch(read('app/api/google/sync/route.ts'), /finishPastMeetings/)
})

function load(source, deps) {
  const exports = {}
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  runInNewContext(code, { exports, require: name => deps[name] })
  return exports
}
const workloadCategory = load(read('lib/workloadCategory.ts'), { './supabase': {}, './sync': {} })
const birthday = read('lib/workload.ts').split('export function isBirthdayReminder')[1].split('\n}\n')[0]
const workload = load(`export function isBirthdayReminder${birthday}\n}`, {})
const { pastMeetingChanges, logMeetingCompletion, finishPastMeetings } = load(read('lib/finishPastMeetings.ts'), {
  './googleMeetingArchive': archive, './workloadCategory': workloadCategory, './workload': workload,
  './systemItemActivity': { logSystemItemActivity: async () => "Could not find the 'meta' column of 'activity' in the schema cache" },
})
const cutoff = archive.googleMeetingArchiveCutoff(new Date('2026-12-03T11:00:00Z'))
const parent = { id: 'm', board_id: 'yoko', name: 'Weekstart', source: 'google', status: '', end_date: '2026-11-29' }
const occurrence = { id: 's', name: 'Weekstart', source: 'google', endDate: '2026-11-29', estHours: 0.5 }
const check = (row, categories = new Map(), group = 'Meetings & doorlopend') => pastMeetingChanges(row, cutoff, categories, group)

test('AF check in!: finish the imported December 1 occurrence, not the ongoing series', () => {
  const sourceItemId = 'it_g_32hcsvc4tkc8st6c6oav0eiatp@google.com_5ce62307'
  const past = { id: `si_history_${sourceItemId}`, sourceItemId, name: 'AF check in!',
    startDate: '2026-12-01', endDate: '2026-12-01', status: 'Working on...', estHours: 1 }
  const future = { id: 'si_g_future', name: past.name, startDate: '2026-12-08', status: '' }
  const series = { ...parent, name: past.name, status: 'Doorlopend', end_date: '2027-01-26', subitems: [past, future] }
  const { patch, closeParent } = check(series)
  assert.equal(closeParent, false)
  assert.deepEqual(Object.keys(patch), ['subitems'])
  assert.deepEqual({ ...patch.subitems[0] }, { ...past, status: 'Done' })
  assert.equal(patch.subitems[1], future)
  assert.equal(archive.isPastGoogleMeeting(past, cutoff), true)
  assert.equal(archive.isPastGoogleMeeting({ ...series, endDate: series.end_date }, cutoff), false)
  assert.deepEqual(Object.keys(check({ ...series, ...patch }).patch), [])
  for (const exclude of [{ endDate: '2026-12-02' }, { statusOverride: 'active' }, { status: 'Stuck' },
    { source: 'manual' }, { sourceItemId: 'it_g_different' }, { sourceItemId: undefined },
    { id: 'si_history_manual1', sourceItemId: 'manual1' }]) {
    const sub = { ...past, ...exclude }
    assert.equal(check({ ...series, subitems: [sub, future] }).changedSubs.length, 0)
    assert.equal(archive.isPastGoogleMeeting(sub, cutoff), false)
  }
})

test('legacy series use dated calendar child IDs without closing manual or future occurrences', () => {
  const legacy = { ...parent, id: 'it_g_legacy', name: 'Facturen check (2×)', source: null, end_date: null }
  const sub = { id: 'si_g_event', name: 'vr 2 jul', endDate: '2026-07-02' }
  const result = check({ ...legacy, subitems: [sub] })
  assert.equal(result.closeParent, true)
  assert.equal(result.patch.subitems[0].status, 'Done')
  for (const keep of [{ ...sub, id: 'manual' }, { ...sub, source: 'manual' }, { ...sub, statusOverride: 'active' },
    { ...sub, status: 'Done', endDate: '2027-01-13' }, { ...sub, endDate: null }]) {
    assert.equal(check({ ...legacy, subitems: [sub, keep] }).closeParent, false)
  }
  assert.equal(check({ ...legacy, extra: { datesOverride: true }, subitems: [sub] }).closeParent, false)
})

test('meetings close from the second calendar day after their end or fallback start date', () => {
  assert.equal(check(parent).patch.status, 'Done')
  assert.equal(check({ ...parent, end_date: '2026-12-01' }).closeParent, true)
  assert.equal(check({ ...parent, end_date: null, start_date: '2026-12-01' }).closeParent, true)
  assert.equal(check({ ...parent, start_date: '2026-12-01', end_date: '2026-12-02' }).closeParent, false)
  assert.equal(check({ ...parent, end_date: null }).closeParent, false)
  assert.equal(check({ ...parent, status: 'Done' }).closeParent, false)
})

test('only old meeting occurrences close and a future occurrence keeps its parent open', () => {
  const future = { ...occurrence, id: 'future', endDate: '2026-12-10', status: 'Done' }
  const work = { ...occurrence, id: 'work', source: 'manual', name: 'Animatie uitwerken' }
  const result = check({ ...parent, subitems: [occurrence, future, work] })
  assert.equal(result.closeParent, false)
  assert.equal(result.changedSubs.length, 1)
  assert.equal(result.patch.subitems[0].status, 'Done')
  assert.equal(result.patch.subitems[0].estHours, 0.5)
  assert.equal(result.patch.subitems[1], future)
  assert.equal(result.patch.subitems[2], work)
  assert.equal(check({ ...parent, subitems: [occurrence] }).closeParent, true)
})

test('Home never reminds Menno about a meeting he has checked off even if its team status is active', () => {
  const home = read('app/page.tsx')
  const impl = home.slice(home.indexOf('function projectDoneFor('), home.indexOf('\ntype SectionId'))
  const { projectDoneFor } = load(`import { loadPersonalCompletion, completionTargetForProject } from 'states'\nexport ${impl}`, {
    states: {
      loadPersonalCompletion: (target, userId) => ({ done: userId === 'menno' && target.subitemId === 'marije' }),
      completionTargetForProject: () => null,
    },
  })
  const project = { board: 'yoko', id: 'yoko__meeting__si4', completionParentItemId: 'meeting', completionSubitemId: 'marije', status: 'working' }
  assert.equal(projectDoneFor(project, 'menno'), true)
  assert.equal(projectDoneFor(project, 'odette'), false)
  assert.match(home, /done: projectDoneFor\(c.project, shownMemberId/)
  assert.match(home, /behindSchedule = memberId[\s\S]*?\.filter\(p => !projectDoneFor\(p, memberId\)\)/)
})

test('manual meeting classification, leave and explicit overrides are respected', () => {
  assert.equal(check({ ...parent, source: 'manual' }).closeParent, true)
  assert.equal(check({ ...parent, source: 'manual', name: 'Brainstorm' }, new Map([['yoko__m', 'meeting']])).closeParent, true)
  assert.equal(check({ ...parent, name: 'Michel jarig!' }).closeParent, false)
  assert.equal(check({ ...parent, name: 'Michel jarig!', subitems: [occurrence] }).changedSubs.length, 0)
  assert.equal(check({ ...parent, subitems: [occurrence] }, new Map([['yoko__m', 'vrij']])).changedSubs.length, 0)
  assert.equal(check(parent, new Map(), 'Vrij').closeParent, false)
  assert.equal(check({ ...parent, status: 'Stuck' }).closeParent, false)
  assert.equal(check({ ...parent, extra: { statusOverride: 'active' } }).closeParent, false)
  assert.equal(check({ ...parent, source: 'manual', extra: { autoFinishedMeetingDate: parent.end_date } }).closeParent, false)
})

test('a capped database scan skips inactive agendas, preserved Vrij overrides and concurrent changes', async () => {
  const rows = ['a','b','c','d'].map(id => ({
    ...parent, id, group_id: 'g', updated_at: 'revision1', source: 'manual', status: 'Working on...',
  }))
  const tables = {
    boards: [{ id: 'yoko' }],
    board_groups: [{ id: 'g', name: 'Meetings', board_id: 'yoko' }, { id: 'gone', name: 'Meetings', board_id: 'retired' }],
    workload_categories: [{ item_id: 'yoko__a', category: 'meeting' }, { item_id: 'yoko__d', category: 'vrij' }],
    board_items: [rows[0], { ...rows[1], board_id: 'retired', group_id: 'gone' }, ...rows.slice(2)],
  }
  const attempts = [], logs = []
  const db = { from(table) {
    let order, gt, fields = {}, changed
    return {
      select() { return this }, order(k) { order = k; return this }, limit() { return this },
      is() { return this }, eq(k, v) { fields[k] = v; return this }, gt(k, v) { gt = v; return this },
      update(p) { changed = p; return this },
      async maybeSingle() {
        assert.deepEqual(fields, { id: fields.id, board_id: 'yoko', group_id: 'g', updated_at: 'revision1' })
        assert.equal(changed.status, 'Done')
        attempts.push(fields.id)
        // A colleague edited row c after the SELECT.
        return { data: fields.id === 'c' ? null : { id: fields.id } }
      },
      async insert(entry) { logs.push(entry); return {} },
      then(resolve) { resolve({ data: tables[table].filter(r => !gt || r[order] > gt).slice(0, 1) }) },
    }
  } }
  const result = await finishPastMeetings(db, new Date('2026-12-03T11:00:00Z'))
  assert.deepEqual(attempts, ['a', 'c'])
  assert.equal(result.items, 1)
  assert.equal(result.conflicts, 1)
  assert.equal(logs.length, 1)
})

test('legacy production still records meeting completion without activity metadata', async () => {
  let inserted
  const admin = { from(table) {
    assert.equal(table, 'activity')
    return { async insert(row) { inserted = row; return { error: null } } }
  } }
  const result = await logMeetingCompletion(admin, {
    itemId: 'm', boardId: 'yoko', itemName: 'Weekstart', action: 'wijzigde status', detail: 'Weekstart → Done',
  })
  assert.equal(result, null)
  assert.equal(inserted.user_id, null)
  assert.equal(inserted.target, 'board_item:m')
  assert.equal(inserted.detail, 'Weekstart → Done')
  assert.equal('meta' in inserted, false)
})
