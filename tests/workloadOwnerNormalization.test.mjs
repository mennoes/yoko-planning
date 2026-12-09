import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// Reproduceer de Nederlandse wintertijdwissel onafhankelijk van de timezone
// van de machine waarop de tests draaien.
process.env.TZ = 'Europe/Amsterdam'

const source = readFileSync(new URL('../lib/workload.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const itemHoursSource = readFileSync(new URL('../lib/itemHours.ts', import.meta.url), 'utf8')
const itemHoursJs = ts.transpileModule(itemHoursSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const itemHours = {}
runInNewContext(itemHoursJs, { exports: itemHours })
const exports = {}
runInNewContext(js, { exports, URL, require(id) {
  if (id === './boardsRegistry') return { getBoardColor: () => '#000' }
  if (id === './workloadCategory') return { isVrijItem: () => false, effectiveCategory: () => 'maken', loadCategoryOverrides: () => ({}) }
  if (id === './freeCapacity') return { blockedHoursForWorkdays: days => days * 8 }
  if (id === './recurringMeetingWindow') return { visibleRecurringSubitems: (_source, rows) => rows }
  if (id === './itemHours') return itemHours
  throw new Error(`Unexpected dependency ${id}`)
} })

test('duplicate and unassigned owners cannot change a project hour split', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'project', name: 'Project', ownerIds: ['menno', 'unassigned', 'menno'], status: '',
    startDate: '2026-10-12', endDate: '2026-10-16', estHours: 40,
  }] }]
  const project = exports.groupsToProjects('yoko', groups)[0]
  assert.equal(JSON.stringify(project.ownerIds), JSON.stringify(['menno']))
  assert.equal(project.completionParentItemId, 'project')
  assert.equal(exports.projectHoursInWeek(project, 'menno', new Date('2026-10-12T12:00:00')), 40)
})

test('dated subitems carry their stable completion target without an agenda lookup', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'parent', name: 'Parent', ownerIds: ['menno', 'odette'], status: '',
    startDate: null, endDate: null, estHours: 8,
    subitems: [{ id: 'stable-sub', name: 'Sub', ownerIds: ['menno', 'odette'], status: '', startDate: '2026-10-12', endDate: '2026-10-13', estHours: 8 }],
  }] }]
  const project = exports.groupsToProjects('yoko', groups)[0]
  assert.equal(project.completionParentItemId, 'parent')
  assert.equal(project.completionSubitemId, 'stable-sub')
})

test('an item color overrides its group color and is inherited by dated subitems', () => {
  const groups = [{ id: 'work', name: 'Werk', color: '#579bfc', items: [{
    id: 'parent', name: 'Parent', color: '#e2445c', ownerIds: ['menno'], status: '',
    startDate: null, endDate: null, estHours: 8,
    subitems: [{ id: 'sub', name: 'Sub', ownerIds: ['menno'], status: '', startDate: '2026-10-12', endDate: '2026-10-13', estHours: 8 }],
  }] }]
  const project = exports.groupsToProjects('yoko', groups)[0]
  assert.equal(project.color, '#e2445c')
  assert.equal(project.parentProject.color, '#e2445c')
})

test('items without their own color keep the group color', () => {
  const groups = [{ id: 'work', name: 'Werk', color: '#579bfc', items: [{
    id: 'project', name: 'Project', ownerIds: ['menno'], status: '',
    startDate: '2026-10-12', endDate: '2026-10-13', estHours: 8,
  }] }]
  assert.equal(exports.groupsToProjects('yoko', groups)[0].color, '#579bfc')
})

test('parent rollup is not added again on top of dated subitems', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'parent', name: 'Project', ownerIds: ['menno'], status: '',
    startDate: '2026-10-12', endDate: '2026-10-16', estHours: 88,
    subitems: [
      { id: 'a', name: 'A', ownerIds: ['menno'], status: '', startDate: '2026-10-12', endDate: '2026-10-14', estHours: 80 },
      { id: 'b', name: 'B', ownerIds: ['menno'], status: '', startDate: '2026-10-15', endDate: '2026-10-16', estHours: 8 },
    ],
  }] }]
  const projects = exports.groupsToProjects('yoko', groups)
  assert.equal(projects.length, 2)
  assert.equal(projects.reduce((sum, project) => sum + project.estHours, 0), 88)
})

test('subitems without dates use the parent timeline without duplicating its rollup', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'parent', name: 'Project', ownerIds: ['menno'], status: '',
    startDate: '2026-10-12', endDate: '2026-10-16', estHours: 40,
    subitems: [
      { id: 'a', name: 'A', ownerIds: ['menno'], status: '', estHours: 12 },
      { id: 'b', name: 'B', ownerIds: ['menno'], status: '', estHours: 8 },
    ],
  }] }]
  const projects = exports.groupsToProjects('yoko', groups)
  assert.equal(projects.length, 1)
  assert.equal(projects[0].estHours, 20)
  assert.equal(exports.projectHoursInWeek(projects[0], 'menno', new Date('2026-10-12T12:00:00')), 20)
})

test('parent hours remain available when subitems are only zero-hour placeholders', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'parent', name: 'Project', ownerIds: ['menno'], status: '',
    startDate: '2026-10-12', endDate: '2026-10-16', estHours: 40,
    subitems: [{ id: 'placeholder', name: 'Later', ownerIds: ['menno'], status: '', estHours: 0 }],
  }] }]
  const projects = exports.groupsToProjects('yoko', groups)
  assert.equal(projects.length, 1)
  assert.equal(projects[0].estHours, 40)
})

test('stale owner hours are scaled to the current item total', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'experience', name: 'Experience', ownerIds: ['take'], status: '',
    startDate: '2026-10-19', endDate: '2026-11-06', estHours: 56,
    ownerHours: { take: 88 },
  }] }]
  const project = exports.groupsToProjects('pnp', groups)[0]
  assert.equal(project.estHours, 56)
  assert.equal(project.ownerHours.take, 56)
})

test('stale dated-subitem distribution cannot inflate its workload', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'parent', name: 'Parent', ownerIds: ['take', 'menno'], status: '',
    startDate: null, endDate: null, estHours: 0,
    subitems: [{
      id: 'sub', name: 'Sub', ownerIds: ['take', 'menno'], status: '',
      startDate: '2026-10-19', endDate: '2026-10-23', estHours: 24,
      ownerHours: { take: 24, menno: 24 },
    }],
  }] }]
  const project = exports.groupsToProjects('pnp', groups)[0]
  assert.equal(Object.values(project.ownerHours).reduce((sum, hours) => sum + hours, 0), 24)
  assert.equal(project.ownerHours.take, 12)
  assert.equal(project.ownerHours.menno, 12)
})

test('a missing share for one of multiple owners falls back to an equal distribution', () => {
  const groups = [{ id: 'work', name: 'Werk', items: [{
    id: 'shared', name: 'Gedeeld project', ownerIds: ['take', 'ander'], status: '',
    startDate: '2026-10-19', endDate: '2026-10-23', estHours: 24,
    ownerHours: { take: 24, ander: 0 },
  }] }]
  const project = exports.groupsToProjects('pnp', groups)[0]
  assert.equal(project.ownerHours.take, 12)
  assert.equal(project.ownerHours.ander, 12)
})

test('winter time does not inflate hours across adjacent weeks', () => {
  const project = {
    id: 'wintertijd', name: 'Experience', board: 'pnp', ownerIds: ['take'],
    startDate: '2026-10-15', endDate: '2026-10-29', estHours: 56,
    ownerHours: { take: 56 }, status: 'active',
  }
  const weeks = ['2026-10-12', '2026-10-19', '2026-10-26']
  const total = weeks.reduce((sum, start) =>
    sum + exports.projectHoursInWeek(project, 'take', new Date(`${start}T00:00:00`)), 0)
  // Elke week wordt op één decimaal afgerond; 56,1 is hooguit die 0,1
  // presentatieronding. De oude 24-uursloop kwam hier foutief op 61,6 uit.
  assert.equal(total, 56.1)
})

test('planning carries separate child and parent deadlines without changing effort', () => {
 const projects=exports.groupsToProjects('yoko',[{id:'g',name:'Werk',items:[{id:'p',name:'Project',ownerIds:['menno'],status:'',estHours:8,deadline:'2026-11-30',subitems:[{id:'s',name:'Script',ownerIds:['menno'],status:'',estHours:8,startDate:'2026-11-10',endDate:'2026-11-12',deadline:'2026-11-13'}]}]}])
 assert.equal(projects.length,1)
 assert.equal(projects[0].deadline,'2026-11-13')
 assert.equal(projects[0].parentDeadline,'2026-11-30')
 assert.equal(projects[0].parentProjectId,'yoko__p')
 assert.equal(projects[0].estHours,8)
})

const shared = { id: 'p', name: 'UvNL S05 E13', ownerIds: ['menno', 'odette'], status: 'Working on...',
  startDate: '2026-12-07', endDate: '2026-12-18', estHours: 40, ownerDayOffsets: { menno: 5 } }

test('werkperiode volgt werkdagen, niet het urenpercentage', () => {
  const p = { ...shared, ownerDayOffsets: undefined, ownerHours: { menno: 12, odette: 28 } }
  const full = exports.ownerBlock(p, 'menno', 0)
  assert.equal(full.span, 10)
  assert.equal(exports.ownerBlock(shared, 'menno').span, 5) // oude expliciete plaatsing
  const period = exports.adjustOwnerBlock(full, 'resize-start', 7)
  assert.deepEqual({ ...period }, { start: 7, span: 3 })
  const placed = { ...p, ownerWorkPeriods: { menno: period } }
  const block = exports.ownerBlock(placed, 'menno')
  assert.equal(block.startDate, '2026-12-16')
  for (const [member, expected] of [['menno', [0,12]], ['odette', [14,14]]]) {
    assert.deepEqual([7,14].map(day => exports.projectHoursInWeek(placed, member, new Date(2026, 11, day))), expected)
  }
  assert.deepEqual({ ...exports.adjustOwnerBlock(block, 'resize-end', -100) }, { start: 7, span: 1 })
  assert.equal(exports.blockHours(block, new Date(2026, 11, 12), new Date(2026, 11, 13)), 0)
  assert.equal(exports.ownerBlock({ ...placed, ownerHours: {menno: 3, odette: 37} }, 'menno').span, 3)
})

test('persoonlijk blok verplaatst uren in Home, de KPI en de dag- en weekbollen, niet bij de collega', () => {
  const planning = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')
  const calc = planning.slice(planning.indexOf('function countWorkdaysMs('), planning.indexOf('// groupsToProjects is gedeeld'))
  const api = runInNewContext(ts.transpileModule(calc, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText +
    '\n;({ hoursInRange, contributionsPerCell })', { ...exports })
  const team = shared.ownerIds.map(id => ({ id }))
  const columns = (count, step) => Array.from({ length: count }, (_, n) => ({
    key: String(n), rangeStart: new Date(2026, 11, 7 + n * step),
    rangeEnd: new Date(2026, 11, 7 + (n + 1) * step - 1, 23, 59, 59, 999),
  }))
  for (const row of [shared, { ...shared, id: 'parent', ownerDayOffsets: undefined, subitems: [shared] }]) {
    const projects = exports.groupsToProjects('nederland', [{ name: 'Producties', items: [row] }])
    assert.equal(projects.length, 1)
    const [p] = projects
    const weeks = columns(2, 7)
    const hours = (cols, member) => {
      const cells = api.contributionsPerCell(team, cols, projects, {})
      return cols.map(col => cells.get(member + '\u0000' + col.key)?.[0].hours ?? 0)
    }
    for (const [member, expected] of [['menno', [0, 20]], ['odette', [10, 10]]]) {
      assert.deepEqual(hours(weeks, member), expected)
      assert.deepEqual(weeks.map(w => api.hoursInRange(p, member, w.rangeStart, w.rangeEnd)), expected)
      assert.deepEqual(weeks.map(w => exports.memberTotalHours(projects, member, w.rangeStart)), expected)
    }
    assert.deepEqual(hours(columns(14, 1), 'menno'), [0,0,0,0,0,0,0,4,4,4,4,4,0,0])
    assert.equal(exports.memberContributions(projects, 'menno', weeks[1].rangeStart)[0].project.startDate, '2026-12-14')
    assert.equal(p.startDate, '2026-12-07')
  }
})

test('een ongelijk aandeel blijft binnen de werkweek en houdt alle tienden van uren', () => {
  const p = { ...shared, estHours: 30, ownerHours: { menno: 10, odette: 20 } }
  const block = exports.ownerBlock(p, 'menno', 100)
  assert.equal(block.endDate, '2026-12-18')
  assert.equal(exports.snapOwnerOffset(100, block.max), block.max)
  assert.equal(exports.ownerBlock(p, 'menno', -1).startDate, '2026-12-07')
  const days = Array.from({ length: 14 }, (_, n) => new Date(2026, 11, 7 + n))
  assert.equal(days.reduce((sum, d) => sum + Math.round(10 * exports.blockHours(block, d, d)), 0), 100)
  assert.equal(exports.ownerBlock(p, 'odette'), null)
  assert.equal(exports.ownerBlock({ ...p, source: 'google' }, 'menno'), null)
  assert.equal(exports.ownerBlock(p, 'menno', 0, 'vrij'), null)
  assert.equal(exports.ownerBlock(p, 'menno', 0, 'meeting'), null)
})
