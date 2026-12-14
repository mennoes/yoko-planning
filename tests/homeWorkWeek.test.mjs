import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../lib/homeWorkWeek.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText
const exports = {}
runInNewContext(js, { exports })

test('Friday off closes the workweek Thursday at 18:00', () => {
  assert.equal(exports.isWorkWeekFinished(new Date('2026-11-26T17:59:00'), [5]), false)
  assert.equal(exports.isWorkWeekFinished(new Date('2026-11-26T18:00:00'), [5]), true)
  assert.equal(exports.isWorkWeekFinished(new Date('2026-11-27T09:00:00'), [5]), true)
})

test('Thursday evening is not the end when Friday is a workday', () => {
  assert.equal(exports.isWorkWeekFinished(new Date('2026-11-26T20:00:00'), []), false)
})

test('weekend closes a regular Monday to Friday workweek', () => {
  assert.equal(exports.isWorkWeekFinished(new Date('2026-11-28T09:00:00'), []), true)
})

test('a day off midweek does not end the workweek early', () => {
  assert.equal(exports.isWorkWeekFinished(new Date('2026-11-25T20:00:00'), [3]), false)
})

const monday = Date.parse('2026-12-14') / 86400000
const project = { startDate: '2026-12-14', endDate: '2026-12-16', done: false }
const clockAt = iso => exports.homeTodoClock(new Date(iso))
const evening = clockAt('2026-12-14T16:30:00Z')
const day = (item, clock = evening, category = 'maken', week = monday) =>
  exports.homeTodoDay(item, category, week, clock)

test('open work moves at 17:30 Amsterdam and stays on Tuesday after midnight', () => {
  const before = clockAt('2026-12-14T16:29:59.999Z')
  assert.equal(before.delay, 1)
  assert.equal(day(project, before), 0)
  assert.equal(day(project), 1)
  assert.equal(day(project, evening, 'overhead'), 1)
  assert.equal(day(project, clockAt('2026-12-14T23:00:00Z')), 1)
  assert.equal(day(project, clockAt('2026-12-15T16:30:00Z')), 2)
  assert.equal(day(project, clockAt('2026-12-16T16:30:00Z')), 2)
  assert.equal(clockAt('2026-06-15T15:29:59Z').afterCutoff, false)
  assert.equal(clockAt('2026-06-15T15:30:00Z').afterCutoff, true)
})

test('personal end dates, one-day tasks, future work, checked tasks and appointments stay put', () => {
  assert.equal(day({...project, endDate: project.startDate}), 0)
  assert.equal(day({...project, startDate: '2026-12-15'}), 1)
  assert.equal(day({...project, done: true}), 0)
  assert.equal(day(project, evening, 'meeting'), 0)
  assert.equal(day(project, evening, 'vrij'), 0)
})

test('work crossing a weekend stays in the correct week and appears on Monday next week', () => {
  const item = {...project, endDate: '2026-12-23'}
  const friday = clockAt('2026-12-18T16:30:00Z')
  assert.equal(day(item, friday), 4)
  assert.equal(day(item, friday, 'maken', monday + 7), 0)
})
