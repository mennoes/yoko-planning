import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const planning = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')

test('planning workload circles use larger view presets', () => {
  assert.match(planning, /return \{ cs: 90, or: 41, hh: 116, av: 58 \}/)
  assert.match(planning, /return\s+\{ cs: 58, or: 26, hh:\s+78, av: 44 \}/)
})

test('workload fill emphasizes the difference between quiet and busy weeks', () => {
  assert.match(planning, /Math\.pow\(ratio, 0\.78\)/)
  assert.match(planning, /Math\.min\(0\.14, \(pct - 1\) \* 0\.16\)/)
  assert.doesNotMatch(planning, /Math\.sqrt\(ratio\)/)
})

test('the cell and its item breakdown use the same contributions and total', () => {
  assert.match(planning, /contributions=\{contributionsFor\(hoursSelection\.member\.id, hoursSelection\.col\)\}/)
  assert.match(planning, /const total = contributionTotal\(contributions\)/)
  assert.match(planning, /const total\s*= contributionTotal\(contribs\)/)
  assert.match(planning, /popover="auto"/)
  assert.match(planning, /onBreakdown\?\.\(event\.currentTarget\)/)
  assert.match(planning, /onOpenItem=\{project => \{ setHoursSelection\(null\); openDetail\(project\) \}\}/)
})

test('meetings use compact clickable rows without parent headings or bars', () => {
  const compact = planning.match(/key === 'meeting' \? rows\.map([\s\S]*?) : nestPlanningHours/)?.[1]
  assert.ok(compact)
  assert.match(compact, /itemLink\(project, project\.name, 'compact'\)/)
  assert.match(compact, /format\(hours\)/)
  assert.doesNotMatch(compact, /parent|percent|agendaName/)
  assert.match(planning, /variant === 'compact' \? \{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'/)
})
