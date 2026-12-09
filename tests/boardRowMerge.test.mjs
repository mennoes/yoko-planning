import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const exports = {}
const code = ts.transpileModule(readFileSync(new URL('../lib/boardRowMerge.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
runInNewContext(code, { exports })
const { mergeBoardRowAgainstRemote } = exports

test('gelijktijdige wijzigingen bewaren de werkperiode per eigenaar op item en subitem', () => {
  const row = ownerWorkPeriods => ({ extra: { ownerWorkPeriods }, subitems: [{ id: 's', ownerWorkPeriods }] })
  const menno = { start: 2, span: 4 }, odette = { start: 0, span: 8 }
  const merged = mergeBoardRowAgainstRemote(row({ menno }), row(undefined), row({ odette }), true)
  for (const target of [merged.extra, merged.subitems[0]]) assert.deepEqual({ ...target.ownerWorkPeriods }, { menno, odette })
})

test('gelijktijdige persoonlijke blokken blijven op hoofd- en subitem allebei staan', () => {
  const row = ownerDayOffsets => ({ extra: { ownerDayOffsets }, subitems: [{ id: 's', ownerDayOffsets }] })
  const merged = mergeBoardRowAgainstRemote(row({ menno: 0 }), row(undefined), row({ odette: 5 }), true)
  for (const target of [merged.extra, merged.subitems[0]]) {
    assert.deepEqual({ ...target.ownerDayOffsets }, { menno: 0, odette: 5 })
  }
})

test('een oude statusbewerking brengt een online verwijderd subitem niet terug', () => {
  const entry = { id: 'a', status: '', startDate: '2026-12-01' }
  const baseline = { subitems: [entry] }
  const local = { subitems: [{ ...entry, status: 'Done' }] }
  const remote = { subitems: [] }
  assert.equal(mergeBoardRowAgainstRemote(local, baseline, remote).subitems.length, 0)
})

test('een positie-edit uit een oude tab zet geen nieuwere remote timeline terug', () => {
  const baseline = { id: 'ad', position: 1, name: 'Ad Alliance case videos', start_date: '2026-11-01', end_date: '2026-11-30', notes: null, extra: {} }
  const local = { ...baseline, position: 4 }
  const remote = { ...baseline, start_date: '2027-01-11', end_date: '2027-01-29' }

  const merged = mergeBoardRowAgainstRemote(local, baseline, remote)

  assert.equal(merged.position, 4)
  assert.equal(merged.start_date, '2027-01-11')
  assert.equal(merged.end_date, '2027-01-29')
})

test('de eigen timeline-edit blijft staan terwijl een remote notitie behouden blijft', () => {
  const baseline = { id: 'ad', position: 1, start_date: '2026-11-01', end_date: '2026-11-30', notes: null, extra: { datesOverride: false, remoteOnly: 'oud' } }
  const local = { ...baseline, start_date: '2027-01-11', end_date: '2027-01-29', extra: { datesOverride: true, remoteOnly: 'oud' } }
  const remote = { ...baseline, notes: 'Nieuw vanuit een andere tab', extra: { datesOverride: false, remoteOnly: 'nieuw' } }

  const merged = mergeBoardRowAgainstRemote(local, baseline, remote)

  assert.equal(merged.start_date, '2027-01-11')
  assert.equal(merged.end_date, '2027-01-29')
  assert.equal(merged.notes, 'Nieuw vanuit een andere tab')
  assert.equal(JSON.stringify(merged.extra), JSON.stringify({ datesOverride: true, remoteOnly: 'nieuw' }))
})

test('een latere remote edit wint wanneer beide apparaten dezelfde velden wijzigden', () => {
  const baseline = { id: 'ad', status: 'Working on...', start_date: '2026-11-01', end_date: '2026-11-30', extra: { datesOverride: false } }
  const staleLaptop = { ...baseline, status: '', start_date: '2026-10-01', end_date: '2026-10-31', extra: { datesOverride: true } }
  const laterWorkPc = { ...baseline, status: 'Done', start_date: '2026-12-01', end_date: '2026-12-12', extra: { datesOverride: true } }

  const merged = mergeBoardRowAgainstRemote(staleLaptop, baseline, laterWorkPc, true)

  assert.equal(merged.status, 'Done')
  assert.equal(merged.start_date, '2026-12-01')
  assert.equal(merged.end_date, '2026-12-12')
  assert.equal(merged.extra.datesOverride, true)
})

test('twee collega\'s die elk een ander subitem aanpassen behouden allebei hun wijziging', () => {
  const sub = (id, status, startDate) => ({ id, name: id, status, startDate, endDate: startDate, ownerIds: [] })
  const baseline = { id: 'ad', subitems: [sub('a', '', '2026-12-01'), sub('b', '', '2026-12-02')], extra: {} }
  const local = { ...baseline, subitems: [sub('a', '', '2026-12-01'), sub('b', '', '2026-12-09')] }
  const remote = { ...baseline, subitems: [sub('a', 'Done', '2026-12-01'), sub('b', '', '2026-12-02')] }

  const merged = mergeBoardRowAgainstRemote(local, baseline, remote)

  assert.equal(merged.subitems.find(s => s.id === 'a').status, 'Done')
  assert.equal(merged.subitems.find(s => s.id === 'b').startDate, '2026-12-09')
})

test('een door een collega toegevoegd subitem overleeft een lokale subitem-edit, een lokaal verwijderd subitem blijft weg', () => {
  const sub = (id, name = id) => ({ id, name, status: '', startDate: null, endDate: null, ownerIds: [] })
  const baseline = { id: 'ad', subitems: [sub('a'), sub('b')], extra: {} }
  const local = { ...baseline, subitems: [sub('a', 'hernoemd')] }
  const remote = { ...baseline, subitems: [sub('a'), sub('b'), sub('c')] }

  const merged = mergeBoardRowAgainstRemote(local, baseline, remote)

  assert.equal(merged.subitems.map(s => s.id).join(','), 'a,c')
  assert.equal(merged.subitems[0].name, 'hernoemd')
})

test('een andere sleutelvolgorde uit JSONB telt niet als wijziging van een collega', () => {
  const baseline = { id: 'ad', subitems: [{ id: 'a', name: 'Edit', status: '', startDate: '2026-12-01' }], extra: {} }
  const local = { ...baseline, subitems: [{ id: 'a', name: 'Edit', status: 'Done', startDate: '2026-12-01' }] }
  const remote = { ...baseline, subitems: [{ startDate: '2026-12-01', status: '', name: 'Edit', id: 'a' }] }

  // remoteWinsConflicts: online wint alleen bij een échte wijziging aan beide kanten.
  const merged = mergeBoardRowAgainstRemote(local, baseline, remote, true)

  assert.equal(merged.subitems[0].status, 'Done')
})

test('bij voorrang voor online wint de collega alleen op het subitem-veld dat beide wijzigden', () => {
  const baseline = { id: 'ad', subitems: [{ id: 'a', name: 'Edit', status: '', estHours: 2 }], extra: {} }
  const local = { ...baseline, subitems: [{ id: 'a', name: 'Edit', status: 'Stuck', estHours: 6 }] }
  const remote = { ...baseline, subitems: [{ id: 'a', name: 'Edit', status: 'Done', estHours: 2 }] }

  const merged = mergeBoardRowAgainstRemote(local, baseline, remote, true)

  assert.equal(merged.subitems[0].status, 'Done')
  assert.equal(merged.subitems[0].estHours, 6)
})
