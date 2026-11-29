import test from 'node:test'
import assert from 'node:assert/strict'
import { placePlanningBars } from '../lib/planningBarLayout.ts'

test('historical project bars do not obscure other projects, even when a longer bar crosses today', () => {
  const bars = [
    { id: 'past-short', start: 0, end: 70, height: 16 },
    { id: 'future-short', start: 100, end: 120, height: 27 },
    { id: 'past-long', start: 0, end: 80, height: 22 },
    { id: 'across-today', start: 0, end: 180, height: 30 },
  ]
  const { tops, bottom } = placePlanningBars(bars, 4)
  assert.equal(tops.get('past-short'), 4)
  assert.equal(tops.get('future-short'), 4)
  assert.equal(tops.get('past-long'), 24)
  assert.equal(tops.get('across-today'), 50)
  assert.equal(bottom, 80)
})
