import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const planning = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')
const styles = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8')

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
  assert.match(planning, /onBreakdown\(\{ member, col, anchor: event\.currentTarget \}\)/)
  assert.match(planning, /onOpenItem=\{project => \{ setHoursSelection\(null\); openDetail\(project\) \}\}/)
})

test('meetings use compact clickable rows without parent headings or bars', () => {
  const compact = planning.match(/key === 'meeting' \? rows\.map([\s\S]*?) : projects\.map/)?.[1]
  assert.ok(compact)
  assert.match(compact, /itemRow\(project, hours\)/)
  assert.doesNotMatch(compact, /parent|comparison|agendaName/)
  assert.match(styles, /\.planning-hours-section--meeting \.planning-hours-label \{.*text-overflow: ellipsis/)
})

test('hours popover uses a capacity summary and clickable, nested project rows without underlines', () => {
  const popover = planning.split('function WorkloadBreakdown')[1].split('const WorkloadCell')[0]
  assert.match(popover, /planning-hours-capacity[\s\S]*planning-hours-meter/)
  assert.match(popover, /itemRow\(parent \?\? [\s\S]*planning-hours-children[\s\S]*itemRow\(project, hours,/)
  assert.match(popover, /aria-haspopup="dialog" onClick=\{\(\) => onOpenItem\(project\)\}/)
  assert.match(styles, /\.planning-hours-row \{[^}]*text-decoration: none/)
})
