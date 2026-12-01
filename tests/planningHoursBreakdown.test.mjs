import test from 'node:test'
import assert from 'node:assert/strict'
import { groupPlanningHours } from '../lib/planningHoursBreakdown.ts'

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
