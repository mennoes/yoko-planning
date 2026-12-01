import test from 'node:test'
import assert from 'node:assert/strict'
import { planningBarInk } from '../lib/planningBarContrast.ts'

test('only genuinely light planning bars get black labels', () => {
  for (const color of ['#D8B62E', '#ffcb00', '#facc15', '#00c875', '#9aadbd', '#fff']) {
    assert.equal(planningBarInk(color), '#000')
  }
})

test('red, purple and blue planning bars retain white labels', () => {
  for (const color of ['#e2445c', '#bb3354', '#9c7ee8', '#579bfc', '#235078', '#313', '#121212']) {
    assert.equal(planningBarInk(color), '#fff')
  }
})
