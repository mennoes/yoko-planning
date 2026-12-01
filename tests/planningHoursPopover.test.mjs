import test from 'node:test'
import assert from 'node:assert/strict'
import { positionHoursPopover } from '../lib/planningHoursPopover.ts'

test('opens right of the number and flips left at the viewport edge', () => {
  assert.deepEqual(positionHoursPopover({ left: 350, right: 390, top: 100, bottom: 116 }, 352, 240, 1200, 800), { left: 398, top: 100 })
  assert.deepEqual(positionHoursPopover({ left: 1130, right: 1170, top: 700, bottom: 716 }, 352, 240, 1200, 800), { left: 770, top: 552 })
})

test('fits below or above the number on narrow screens', () => {
  assert.deepEqual(positionHoursPopover({ left: 180, right: 215, top: 200, bottom: 216 }, 352, 240, 390, 800), { left: 30, top: 224 })
  assert.deepEqual(positionHoursPopover({ left: 180, right: 215, top: 650, bottom: 666 }, 352, 240, 390, 800), { left: 30, top: 402 })
})
