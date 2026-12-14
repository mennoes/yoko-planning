import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { planningBarInk } from '../lib/planningBarContrast.ts'

const planning = fs.readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')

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

test('planning labels apply the chosen ink and shadow to the actual text spans', () => {
  assert.match(planning, /const barTextShadow = ink === '#fff'/)
  assert.match(planning, /const titleInk = ownTrack \? 'var\(--text-primary\)' : ink/)
  assert.match(planning, /<span style=\{\{ color: titleInk, textShadow: ownTrack \? 'none' : barTextShadow, overflow:/)
  assert.match(planning, /fontWeight: 650, color: ink/)
})

test('the planning bar around Mijn deel uses the same 75% project colour for fill and border', () => {
  assert.ok(planning.includes('const ownTrackFill = ownTrack ? `color-mix(in srgb, ${color} 75%, var(--bg-card))`'))
  assert.ok(planning.includes('background: ownTrackFill ?? multiOwnerGradient ?? color'))
  assert.ok(planning.includes('1px solid ${ownTrackFill ?? color}'))
  assert.match(planning, /aria-label={`Mijn deel van [\s\S]{1,950}background: color, color: ink/)
})
