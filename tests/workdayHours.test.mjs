import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
const exports = {}
runInNewContext(ts.transpileModule(readFileSync(new URL('../lib/workdayHours.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports})
const hours = exports.hoursInSelectedRange
test('24u vrijdag t/m dinsdag telt als 8/0/0/8/8, ook per week of weekendfilter', () => {
  const period = (from, to) => hours('2026-12-04','2026-12-08',24,from,to)
  const days = ['04','05','06','07','08'].map(n=>'2026-12-'+n)
  assert.deepEqual(days.map(d=>period(d,d)), [8,0,0,8,8])
  assert.equal(period(days[1],days[2]),0)
  assert.equal(period('',days[2]),8)
  assert.equal(period(days[3],''),16)
  assert.equal(period('',''),24)
})
test('weekend-only spans, partial months, DST and invalid overlaps', () => {
  assert.equal(hours('2026-12-05','2026-12-06',4,'',''),0)
  assert.equal(hours('2026-10-30','2026-11-03',24,'2026-11-01','2026-11-30'),16)
  assert.equal(hours('2026-10-23','2026-10-27',24,'2026-10-24','2026-10-25'),0)
  assert.equal(hours('2026-12-04',null,4,'2026-12-05',''),0)
})
