import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// De belangrijkste databelofte van deze app: een bord opslaan voegt toe en
// werkt bij, maar verwijdert nooit iets dat toevallig niet in de lokale
// staat zit. Zonder die belofte zou één tab met een gefilterde of nog niet
// volledig geladen lijst de rest van het bord kunnen wissen — en dat is
// precies de angst bij elke wijziging aan de laadkant (bv. het weghalen
// van de seed-fallback).
//
// Dit is bewust een controle op de code zelf: de enige manier om het
// gedrag écht uit te lokken is een echte database, en dan test je of
// Supabase doet wat Supabase doet. Wat hier telt is dat er geen
// verwijder-aanroep bijkomt die niet aan een expliciete gebruikersactie
// hangt.
const store = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')

/** Alle `.delete()`-aanroepen met de functie waarin ze staan. */
function deleteCalls() {
  const regels = store.split('\n')
  const uit = []
  let huidige = '(top-level)'
  regels.forEach((regel, i) => {
    const fn = /^(?:export )?(?:async )?function (\w+)/.exec(regel)
    if (fn) huidige = fn[1]
    if (regel.includes('.delete()')) uit.push({ functie: huidige, regel: i + 1, tekst: regel.trim() })
  })
  return uit
}

// Functies die mogen verwijderen, met waarom.
const TOEGESTAAN = {
  purgeTrashItem:             'papierbak legen — expliciete gebruikersactie',
}

test('opslaan verwijdert nooit items die niet in de lokale staat zitten', () => {
  // De twee expliciete opmerkingen in de code zijn de afspraak; als iemand
  // ze weghaalt moet deze test opvallen.
  assert.match(store, /GEEN reconcile-deletie meer op basis van baseline-diff/)
  assert.match(store, /OOK GEEN automatische reconcile-deletie van groepen meer/)

  // En de code moet 'm ook nakomen: geen enkele delete binnen de save-weg.
  const snapshotStart = store.indexOf('async function pushBoardSnapshot')
  assert.ok(snapshotStart > 0, 'pushBoardSnapshot bestaat nog')
  const snapshotEnd = store.slice(snapshotStart).search(/\r?\n}\r?\n/)
  const snapshot = store.slice(snapshotStart, snapshotStart + snapshotEnd)
  assert.doesNotMatch(snapshot, /\.delete\(\)/, 'pushBoardSnapshot verwijdert niets')
})

test('alleen expliciet legen van de papierbak mag rijen permanent verwijderen', () => {
  for (const call of deleteCalls()) {
    assert.ok(
      call.functie in TOEGESTAAN,
      `Nieuwe .delete() in ${call.functie}() op regel ${call.regel}: ${call.tekst}\n` +
      'Permanent verwijderen hoort alleen bij een expliciete gebruikersactie.',
    )
  }
})

test('openen en toevoegen verwijderen nooit een item dat op een ander apparaat wordt benoemd', () => {
  const table = readFileSync(new URL('../components/BoardTable.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(table, /purgeNieuwItemPlaceholders|hardDeleteItems|routeOmdenkenNow/)
  assert.match(store, /\.not\('deleted_at', 'is', null\)\.select\('id'\)/)
  const pull = store.slice(store.indexOf('async function refreshBoard'), store.indexOf('const STANDARD_FIELDS'))
  assert.match(pull, /g\.items\.filter\(i => !isEmptyNieuwItem\(i\) \|\| inProgressNewItems\.has\(i\.id\)\)/)
  assert.doesNotMatch(pull, /\.from\('board_items'\)\.delete\(/)
})

test('een tijdelijk naamloos item met een status, datum, subitem of aangepaste kolom blijft zichtbaar', () => {
  const helper = store.slice(store.indexOf('function isEmptyNieuwItem'), store.indexOf('// In-progress'))
  const code = ts.transpileModule(helper, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const isEmpty = runInNewContext(code + '\n;isEmptyNieuwItem')
  const draft = { id: 'm', name: 'Nieuw item', startDate: null, estHours: 0, ownerIds: [], createdAt: '2026-12-03' }
  assert.equal(isEmpty(draft), true)
  for (const patch of [{ status: 'Done' }, { startDate: '2026-12-04' }, { subitems: [{ name: 'V1' }] }, { eigenKolom: 'tekst' }]) {
    assert.equal(isEmpty({ ...draft, ...patch }), false)
  }
})
