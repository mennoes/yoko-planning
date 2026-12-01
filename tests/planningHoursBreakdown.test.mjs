import test from 'node:test'
import assert from 'node:assert/strict'
import { groupPlanningHours, nestPlanningHours } from '../lib/planningHoursBreakdown.ts'

test('work and meetings are sorted separately but share one scale and retain all hours', () => {
  const contributions = [
    { hours: 0.5, group: 'meeting' }, { hours: 24, group: 'work' },
    { hours: 1.5, group: 'meeting' }, { hours: 0.5, group: 'meeting' },
  ]
  const groups = groupPlanningHours(contributions, row => row.group)
  assert.deepEqual(groups.map(group => group.key), ['work', 'meeting'])
  assert.deepEqual(groups[1].rows.map(row => row.contribution.hours), [1.5, 0.5, 0.5])
  assert.equal(groups[0].rows[0].percent, 100)
  assert.equal(groups[1].rows[0].percent, 6.25)
  assert.equal(groups.flatMap(group => group.rows).reduce((sum, row) => sum + row.contribution.hours, 0), 26.5)
  assert.equal(contributions[0].hours, 0.5)
})

test('nonadjacent subitems share one parent header without adding hours', () => {
  const hearst = { id: 'yoko__hearst', name: 'Hearst' }
  const otherHearst = { id: 'nl__hearst', name: 'Hearst' }
  const rows = [
    { id: 'style', hours: 12, parent: hearst },
    { id: 'standalone', hours: 10 },
    { id: 'motion', hours: 6, parent: hearst },
    { id: 'another-sub', hours: 2, parent: otherHearst },
    { id: hearst.id, hours: 1 },
  ]
  const grouped = nestPlanningHours(rows, row => row)
  assert.deepEqual(grouped.map(item => item.id), [hearst.id, 'standalone', otherHearst.id])
  assert.deepEqual(grouped[0].rows.map(row => row.id), ['style', 'motion', hearst.id])
  assert.equal(grouped[0].parent, hearst)
  assert.equal(grouped.flatMap(group => group.rows).reduce((sum, row) => sum + row.hours, 0), 31)
})
