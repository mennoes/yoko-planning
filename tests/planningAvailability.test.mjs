import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

function load(file) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  runInNewContext(js, { exports })
  return exports
}

test('vrij blocks eight hours per visible workday, including zero-hour calendar items', () => {
  const { blockedHoursForWorkdays } = load('../lib/freeCapacity.ts')
  assert.equal(blockedHoursForWorkdays(0), 0)
  assert.equal(blockedHoursForWorkdays(1), 8)
  assert.equal(blockedHoursForWorkdays(5), 40)
  assert.equal(blockedHoursForWorkdays(10), 80)
})

test('technical start-date records can never become planning members', () => {
  const { isTeamMetadataId } = load('../lib/teamMemberIdentity.ts')
  assert.equal(isTeamMetadataId('__team_start_date__:l'), true)
  assert.equal(isTeamMetadataId('__team_start_date__:j'), true)
  assert.equal(isTeamMetadataId('loeta'), false)
})

test('volledig verlof vereist dekking op alle vijf afzonderlijke werkdagen', () => {
  const { isFullLeaveWeek } = load('../lib/freeCapacity.ts')
  const mon = new Date('2026-12-07T12:00:00')
  const leave = (startDate, endDate, hours) => ({ isVrij: true, hours, project: { startDate, endDate } })
  const two = leave('2026-12-07', '2026-12-08', 16)
  const three = leave('2026-12-09', '2026-12-11', 24)
  assert.equal(isFullLeaveWeek(mon, 40, [two, three]), true)
  assert.equal(isFullLeaveWeek(mon, 32, [two, two, two]), false)
  assert.equal(isFullLeaveWeek(mon, 40, [leave('2026-12-07', '2026-12-11', 5)]), true)
  const friday = leave('2026-12-11', '2026-12-11', 8)
  Object.assign(friday.project, { startTime: '09:00', endTime: '12:00' })
  assert.equal(isFullLeaveWeek(mon, 40, [leave('2026-12-07', '2026-12-10', 32), friday]), false)
  assert.equal(isFullLeaveWeek(mon, 32, [leave('2026-12-07', '2026-12-11', 32)]), true)
})

test('gedeelde vakantie over de jaarwisseling kleurt de hele werkweek groen, zonder extra uren', () => {
  const { isFullLeaveWeek, vrijHoursForOverlap } = load('../lib/freeCapacity.ts')
  const mon = new Date('2026-12-28T12:00:00')
  const hours = vrijHoursForOverlap({ overlapWorkdays: 5, totalWorkdays: 5, ownHours: 25.5, allowOwnHours: true })
  const vacation = { isVrij: true, hours, project: { startDate: '2026-12-28', endDate: '2027-01-03' } }
  const meeting = { isVrij: false, hours: 0.5, project: { startDate: '2026-12-30', endDate: '2026-12-30' } }
  assert.equal(isFullLeaveWeek(mon, 40, [vacation, meeting]), true)
  assert.equal(vacation.hours + meeting.hours, 26)
  assert.equal(isFullLeaveWeek(new Date('2027-01-04T12:00:00'), 40, [vacation]), false)
})

test('desktop sidebar has a persistent compact mode and keeps primary navigation accessible', () => {
  const source = readFileSync(new URL('../components/Sidebar.tsx', import.meta.url), 'utf8')
  assert.match(source, /COLLAPSED_SIDEBAR_W = 68/)
  assert.match(source, /sidebar-collapsed/)
  assert.match(source, /aria-label="Menu inklappen"/)
  assert.match(source, /aria-label="Menu uitklappen"/)
  assert.match(source, /mainNav\.map/)
})

test('planning and shared workload totals both use blocked vrij hours', () => {
  const planning = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')
  const workload = readFileSync(new URL('../lib/workload.ts', import.meta.url), 'utf8')
  // Beide kanten rekenen vrij via dezelfde helper: standaard de hele
  // werkdag, en wie er zelf uren op zet krijgt die uren terug.
  assert.match(planning, /if \(isVrij\) return vrijHoursForOverlap\(\{/)
  assert.match(workload, /if \(isVrij\) return vrijHoursForOverlap\(\{/)
  assert.match(planning, /allowOwnHours: project\.source !== 'google'/)
  assert.match(workload, /allowOwnHours: project\.source !== 'google'/)
  assert.match(planning, /const totalWork = countWorkdaysMs\(pS\.getTime\(\), pE\.getTime\(\)\)/)
  assert.match(planning, /const overlapWork = countWorkdaysMs\(oS\.getTime\(\), oE\.getTime\(\)\)/)
  assert.doesNotMatch(planning, /if \(isVrijDayForMember\(memberId, d\)\) continue/)
})

test('profielfoto-metadata kan nooit als teamlid verschijnen', () => {
  // De foto-API bewaart elke foto als rij `__team_photo__:<lid>` met naam
  // 'Profielfoto'. Die stond eerder gewoon tussen de teamleden op Home.
  const { isTeamMetadataId } = load('../lib/teamMemberIdentity.ts')
  assert.equal(isTeamMetadataId('__team_photo__:menno'), true)
  assert.equal(isTeamMetadataId('__team_group__:producers'), true)
  assert.equal(isTeamMetadataId('menno'), false)
  assert.equal(isTeamMetadataId('anne-fleur'), false)
})
