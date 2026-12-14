import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const page = source('../app/todos/page.tsx')
const weekly = source('../components/MemberWeeklyTodos.tsx')

test('de kop "To do’s" staat niet bij elke collega opnieuw', () => {
  // De pagina heet al To do's en de naam van de persoon staat er direct
  // boven; in de smalle kolomweergave is die kop pure herhaling.
  assert.match(weekly, /\{!compact && \(/)
  assert.match(weekly, /uit Agenda &amp; Planning/)
  assert.doesNotMatch(weekly, /compact \? <>Agenda \+ Planning<\/>/)
})

test('de algemene rij telt zijn eigen kolommen en blijft op één regel', () => {
  // Stond op het AANTAL PERSONEN: meer secties dan personen betekende een
  // tweede regel. Nu bepaalt het aantal secties de kolommen.
  assert.match(page, /const generalCols = Math\.max\(1, general\.length\)/)
  assert.match(page, /repeat\(\$\{generalCols\}, minmax\(\$\{COL_MIN\}px, 1fr\)\)/)
  assert.match(page, /const COL_MIN = 250/)
  // Past 't niet, dan scroll je horizontaal in plaats van te wrappen.
  assert.match(page, /overflowX: 'auto' as const/)
})

test('één compacte kop zonder icoon of sectiebeheer', () => {
  assert.doesNotMatch(page, /IconCheckList|Nieuwe sectie|addSection|editOrder|data-todos-page-menu/)
  assert.match(page, /weeks.header[\s\S]*?!isMobile && <h1>To do&apos;s<\/h1>[\s\S]*?\{weekNav\}/)
})

test('kaarten naast elkaar krijgen een compacte kop', () => {
  assert.match(page, /compact\?: boolean/)
  assert.match(page, /padding: compact \? '8px 12px 7px' : '13px 16px 11px'/)
  assert.match(page, /fontSize: compact \? 12\.5 : 18/)
  assert.match(page, /<TodoCard section=\{additions\} isMember=\{true\} compact/)
  assert.match(page, /<TodoCard key=\{s\.id\} section=\{s\} isMember=\{false\} onUpdate=\{updateSection\} compact/)
})

test('de weekbalk blijft scrolbaar met maximaal drie weken in beeld', () => {
  const css = source('../app/todos/weeks.module.css')
  assert.ok(css.includes('overflow-x: auto'))
  assert.ok(css.includes('calc((100% - 8px) / 3)'))
  assert.ok(css.includes('flex-basis: 100%'))
})

test('mobiel: dezelfde herhaling weg als naast elkaar', () => {
  assert.match(page, /<MemberWeeklyTodos compact memberId=\{section\.id\}/)
  assert.match(page, /<TodoCard section=\{additions\} isMember=\{true\} compact/)
  assert.doesNotMatch(page, /<h2 style=\{\{ fontSize: 16 \}\}>Persoonlijk<\/h2>/)
  // Het kopje 'Groepen' boven de groepsknoppen is nu overal weg, niet
  // alleen op mobiel: de knoppen zeggen zelf al wat ze zijn, en ze staan
  // inmiddels op dezelfde regel als de weekkiezer.
  assert.doesNotMatch(page, />Groepen<\/span>/)
})

test('een kaart met vaste titel heeft geen losse emoji', () => {
  assert.match(page, /\) : displayTitle \? \(/)
})

test('één week-bucket van deze week heeft geen label nodig', () => {
  assert.match(page, /const hideLabel = weekBuckets\.length === 1 && weeksFromThis\(bucket\.iso\) <= 0/)
  assert.match(page, /display: hideLabel \? 'none' : 'flex'/)
})

test('de weekkiezer boven de projecten bedient ook alle persoonlijke lijsten', () => {
  const overview = page.indexOf('<TodoTeamProjects weekOffset={weekOffset} folds={projectFolds}>')
  assert.ok(overview > 0)
  assert.equal(page.slice(0, overview).match(/\{weekNav\}/g)?.length, 1)
  assert.doesNotMatch(page.slice(overview), /\{weekNav\}/)
  assert.match(page, /personalBase\.length > 0 && \([\s\S]{0,400}?\{teamGroupPicker\}/)
})
