import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')

test('planning detail opens directly beside the clicked workload circle', () => {
  assert.match(source, /const POP_GAP = 14/)
  assert.match(source, /const rightOf = anchor\.x \+ POP_GAP/)
  assert.match(source, /if \(rightOf \+ POP_W \+ MARGIN <= vw\) popLeft = rightOf/)
  assert.doesNotMatch(source, /const POP_OFFSET = 120/)
})
