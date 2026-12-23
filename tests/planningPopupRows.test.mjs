import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const planning = source('../app/planning/page.tsx')
const board = source('../components/BoardTable.tsx')
const registry = source('../lib/boardsRegistry.ts')

test('sorteren op timeline gebruikt dezelfde datum als de kolom toont', () => {
  // Liep dit uit elkaar, dan stond een rij op een onnavolgbare plek: je
  // zag 21 okt staan terwijl er op een heel andere datum gesorteerd werd.
  // Allebei via itemDatums is de enige manier om dat vast te houden; de
  // regel zelf staat in tests/itemDatums.test.mjs.
  const sortBlok = board.slice(board.indexOf("if (dKey === 'startDate' || dKey === 'endDate')"))
  assert.match(sortBlok.slice(0, 300), /itemDatums\(item\)/)
  assert.doesNotMatch(board, /if \(!v && \(dKey === 'startDate' \|\| dKey === 'endDate'\)\)/)
})

test('een agenda hernoemen gaat rechtstreeks naar de database', () => {
  // De API-route was de enige weg en weigert zonder profiel-rij of als
  // de agenda nog geen rij in 'boards' had — in beide gevallen sprong de
  // naam terug. Nu eerst zelf schrijven, route als laatste redmiddel.
  assert.match(registry, /\.update\(withStamp\(\{ name: clean \}\)\)/)
  assert.doesNotMatch(registry.split('export async function renameBoard')[1].split('export function onBoardsRegistryUpdate')[0], /\.upsert\(|\.insert\(|createBoard\(/)
  assert.match(registry, /export async function renameBoard\(boardId: string, name: string\): Promise<string \| null>/)
})

test('het itemvenster toont alleen nog wat we gebruiken', () => {
  assert.doesNotMatch(planning, /<Row label="Categorie">/)
  assert.doesNotMatch(planning, /<Row label="Contactpersoon">/)
  assert.match(planning, /<Row label="Bestanden">/)
  assert.match(planning, /<LinksRow links=\{links\}/)
  assert.doesNotMatch(planning, /<Row label="Journaal">/)
  assert.doesNotMatch(planning, /<Row label="Notes">/)
  assert.match(planning, /<ItemComments .*itemId=\{rawItem.id\} .*notes=\{rawItem.notes\}/)
  // Eigen status staat er nog, direct onder de projectstatus.
  assert.match(planning, /<PersonalCompletionSection/)
})

test('beide statussen volgen de timeline en de owners staan voor hun verdeling', () => {
  const fields = ['<DetailField label="Est Time">', '<DetailField label="Timeline">', '<DetailField label="Deadline">',
    '<DetailField label="Status">', '<PersonalCompletionSection', '<Row label="Owner">', '<Row label="Verdeling">',
    '<ItemLocation boardId=']
  assert.match(source('../components/ItemLocation.tsx'), /<DetailField label="Bord">[\s\S]*?<DetailField label="Groep">/)
  let position = -1
  for (const field of fields) {
    const next = planning.indexOf(field)
    assert.ok(next > position, field)
    position = next
  }
})

test('de titel in het venster is te hernoemen', () => {
  assert.match(planning, /title="Klik om de naam te wijzigen"/)
  assert.match(planning, /if \(next && next !== project\.name\) commit\(\{ name: next \}\)/)
})

test('losse sleutels overleven de commit-keten', () => {
  // commit bouwde een vast object; naam en eigen kolommen vielen eruit.
  assert.match(planning, /const HANDLED = new Set\(\[/)
  assert.match(planning, /for \(const \[key, value\] of Object\.entries\(patch\)\) \{\n\s+if \(HANDLED\.has\(key\)\) continue\n\s+extra\[key\] = value/)
})
