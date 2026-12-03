import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { googleMeetingArchiveCutoff, isOldGoogleMeetingDate, isPastGoogleMeeting } from '../lib/googleMeetingArchive.ts'

const cutoff = googleMeetingArchiveCutoff(new Date('2026-12-02T23:15:00Z'))
const meeting = { source: 'google', status: '', startDate: '2026-08-20', endDate: '2026-08-20', estHours: 2 }

test('calendar archive uses Amsterdam dates and gives meetings three full days', () => {
  assert.equal(cutoff, '2026-11-30')
  assert.equal(isOldGoogleMeetingDate('2026-11-29', cutoff), true)
  assert.equal(isOldGoogleMeetingDate('2026-11-30', cutoff), false)
  assert.equal(isOldGoogleMeetingDate('2026-12-04', cutoff), false)
})

test('past Google meetings go to the visual archive without changing hours or status', () => {
  assert.equal(isPastGoogleMeeting(meeting, cutoff), true)
  assert.equal(meeting.estHours, 2)
  assert.equal(meeting.status, '')
  assert.equal(isPastGoogleMeeting({ ...meeting, source: 'manual' }, cutoff), false)
  assert.equal(isPastGoogleMeeting({ ...meeting, statusOverride: 'active' }, cutoff), false)
  assert.equal(isPastGoogleMeeting({ ...meeting, status: 'Stuck' }, cutoff), false)
})

test('an active recurring occurrence or unfinished manual child keeps its parent visible', () => {
  assert.equal(isPastGoogleMeeting({ ...meeting, subitems: [meeting] }, cutoff), true)
  assert.equal(isPastGoogleMeeting({ ...meeting, subitems: [{ ...meeting, endDate: '2026-12-04' }] }, cutoff), false)
  assert.equal(isPastGoogleMeeting({ ...meeting, subitems: [{ source: 'manual', status: '' }] }, cutoff), false)
  const legacy = { id: 'si_g_x', endDate: '2026-07-02' }
  assert.equal(isPastGoogleMeeting({ source: 'google', name: 'Facturen check', subitems: [legacy] }, cutoff), true)
  assert.equal(isPastGoogleMeeting({ ...meeting, subitems: [{ ...legacy, status: 'Done', endDate: '2026-12-07' }] }, cutoff), false)
  assert.equal(isPastGoogleMeeting({ source: 'google', datesOverride: true, subitems: [legacy] }, cutoff), false)
})

test('history-only events are skipped before routing and normal sync no longer rewrites whole groups', () => {
  const sync = readFileSync(new URL('../lib/googleSync.ts', import.meta.url), 'utf8')
  const candidateLoop = sync.split('for (const [groupKey, instances] of groupedByRec) {')[1]
  assert.match(candidateLoop, /^\s*const historyOnly = instances.every[\s\S]+if \(historyOnly\) continue\s+const routingEvents/)
  const group = sync.split('async function ensureMeetingsGroup(')[1].split(/\r?\n}\r?\n/)[0]
  assert.match(group, /\.eq\('board_id', boardId\)\.is\('deleted_at', null\)/)
  assert.doesNotMatch(group, /\.update\(/)
  assert.doesNotMatch(sync, /cleanupLegacyOpkomend|await routeLegacyOmdenkenItems\(admin\)/)
})
