import test from 'node:test'
import assert from 'node:assert/strict'
import { planningBarInk } from '../lib/planningBarContrast.ts'

test('light planning bars get black labels and dark bars retain white labels', () => {
  for (const color of ['#D8B62E', '#ffcb00', '#facc15', '#fff']) assert.equal(planningBarInk(color), '#000')
  for (const color of ['#235078', '#313', '#121212']) assert.equal(planningBarInk(color), '#fff')
})
