import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as archive from '../lib/googleMeetingArchive.ts'

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
test('scheduled maintenance and calendar sync do not automatically complete meetings during the pause', () => {
  for (const route of ['app/api/google/sync/route.ts', 'app/api/maintenance/prune/route.ts']) {
    assert.doesNotMatch(read(route), /finishPastMeetings/)
    assert.match(read(route), /finishedMeetings: null/)
  }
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
const { pastMeetingChanges, logMeetingCompletion } = load(read('lib/finishPastMeetings.ts'), {
  './googleMeetingArchive': archive, './workloadCategory': workloadCategory, './workload': workload,
  './systemItemActivity': { logSystemItemActivity: async () => "Could not find the 'meta' column of 'activity' in the schema cache" },
})
const cutoff = archive.googleMeetingArchiveCutoff(new Date('2026-12-03T11:00:00Z'))
const parent = { id: 'm', board_id: 'yoko', name: 'Weekstart', source: 'google', status: '', end_date: '2026-11-29' }
const occurrence = { id: 's', name: 'Weekstart', source: 'google', endDate: '2026-11-29', estHours: 0.5 }
const check = (row, categories = new Map(), group = 'Meetings & doorlopend') => pastMeetingChanges(row, cutoff, categories, group)

test('only meetings older than three full days are closed', () => {
  assert.equal(check(parent).patch.status, 'Done')
  assert.equal(check({ ...parent, end_date: '2026-11-30' }).closeParent, false)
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

test('manual meeting classification, leave and explicit overrides are respected', () => {
  assert.equal(check({ ...parent, source: 'manual' }).closeParent, true)
  assert.equal(check({ ...parent, source: 'manual', name: 'Brainstorm' }, new Map([['yoko__m', 'meeting']])).closeParent, true)
  assert.equal(check({ ...parent, name: 'Michel jarig!' }).closeParent, false)
  assert.equal(check(parent, new Map(), 'Vrij').closeParent, false)
  assert.equal(check({ ...parent, status: 'Stuck' }).closeParent, false)
  assert.equal(check({ ...parent, extra: { statusOverride: 'active' } }).closeParent, false)
  assert.equal(check({ ...parent, source: 'manual', extra: { autoFinishedMeetingDate: parent.end_date } }).closeParent, false)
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
