import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const home = source('../app/page.tsx')
const todos = source('../app/todos/page.tsx')

test('de kop van Overbelast blijft één regel: titel, week, percentage', () => {
  const card = home.slice(home.indexOf('overload: ('), home.indexOf('overload: (') + 3500)
  assert.match(card, /title="Vorige week"/)
  assert.match(card, /title="Volgende week"/)
  // Deze week in woorden, andere weken als datumbereik — geen tweede
  // datumlabel ernaast dat over drie regels brak.
  assert.match(card, /\{weekOffset === 0 \? 'Deze week' : weekRangeLabel\}/)
  assert.doesNotMatch(card, /fontWeight: 500, color: 'var\(--text-muted\)' \}\}>\{weekRangeLabel\}/)
  // Het urentotaal zit in de tooltip; het percentage blijft in beeld.
  assert.match(card, /title=\{`\$\{teamKpis\.totalHours\} van \$\{teamKpis\.totalCap\} uur ingepland`\}/)
  assert.doesNotMatch(card, /\{teamKpis\.totalHours\}\/\{teamKpis\.totalCap\}u/)
  assert.match(card, /whiteSpace: 'nowrap'/)
})

test('beide kaarten volgen dezelfde weekkeuze', () => {
  // weekStartTeam stond vast op de huidige week; de To do's-kaart schoof
  // wel mee met de pijlen en liep dus uit de pas.
  assert.match(home, /monday\.setDate\(monday\.getDate\(\) \+ weekOffset \* 7\)\n\s+return monday/)
  assert.ok(home.includes('const monday = new Date(weekStartTeam)'))
  assert.ok(home.includes('const weekRangeLabel = weekRange(4)'))
  assert.ok(home.includes('const firstDay=calendarDay(weekStartTeam)'))
  assert.ok(home.includes("Deadlines {weekOffset===0?'deze week':weekRange(6)}"))
})

test('je kunt de week van een collega bekijken, maar niet afvinken', () => {
  assert.match(home, /const \[viewMemberId, setViewMemberId\] = useState<string>\(''\)/)
  assert.match(home, /const shownWeekMemberId = viewMemberId \|\| memberId/)
  assert.match(home, /const contribs = memberContributions\(allProjects, shownMemberId, week/)
  assert.match(home, /readOnly=\{shownWeekMemberId !== memberId\}/)
  assert.match(home, /disabled=\{readOnly\}/)
  // De capaciteit hoort bij de getoonde persoon, niet bij jou.
  assert.match(home, /const capMemberId = viewMemberId \|\| memberId/)
})

test('een groep aanklikken toont alleen die groep, shift zet erbij', () => {
  assert.match(todos, /if \(event\.shiftKey \|\| event\.metaKey \|\| event\.ctrlKey\) \{ toggleTeamGroupFilter\(group\.id\); return \}/)
  assert.match(todos, /updateTeamGroupFilter\(\[group\.id\]\)/)
  // Nog een keer op de enige actieve groep = weer alles.
  assert.match(todos, /if \(selected && selectedTeamGroupSet\.size === 1\) \{\n\s+updateTeamGroupFilter\(teamFilterOptions\.map\(option => option\.id\)\)/)
})
