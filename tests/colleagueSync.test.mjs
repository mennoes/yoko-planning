import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const store = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
const planning = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')

function realtimeApi(now) {
  const start = store.indexOf('type BoardChannel =')
  const end = store.indexOf('// ─── Move one item to another board')
  const code = ts.transpileModule(store.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const timers = []
  const removed = []
  const pulls = []
  let created = 0
  const supabase = {
    channel(name) {
      created += 1
      const channel = { name, on: () => channel, subscribe: () => channel }
      return channel
    },
    removeChannel(channel) { removed.push(channel.name) },
  }
  const exports = {}
  runInNewContext(code + '\nexports.schedulePull = schedulePull', {
    exports, supabase, window: {},
    Date: { now: () => now.value },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    pullBoardFromRemote: board => { pulls.push(board); return Promise.resolve(true) },
  })
  return { ...exports, timers, removed, pulls, created: () => created }
}

test('het realtime-kanaal van een agenda blijft open tot de laatste afnemer stopt', () => {
  const api = realtimeApi({ value: 0 })
  const stopShell = api.subscribeRemoteBoard('yoko')
  const stopPlanning = api.subscribeRemoteBoard('yoko')
  assert.equal(api.created(), 1)

  stopPlanning()
  stopPlanning()
  assert.deepEqual(api.removed, [], 'wegnavigeren van Planning mag het gedeelde kanaal niet sluiten')

  stopShell()
  assert.deepEqual(api.removed, ['board:yoko'])
})

test('een collega-wijziging vlak na een eigen edit wordt uitgesteld, niet overgeslagen', () => {
  const now = { value: 10_000 }
  const api = realtimeApi(now)
  api.markBoardLocalWrite('yoko')
  now.value += 500
  api.schedulePull('yoko')
  api.timers.shift().fn()
  assert.deepEqual(api.pulls, [])
  assert.equal(api.timers.length, 1, 'de pull staat opnieuw ingepland')
  assert.ok(api.timers[0].ms >= 2500)

  now.value += api.timers[0].ms
  api.timers.shift().fn()
  assert.deepEqual(api.pulls, ['yoko'])
})

test('na een herverbinding en na een bevestigde save wordt de agenda bijgelezen', () => {
  assert.match(store, /if \(status === 'SUBSCRIBED'\) schedulePull\(boardName\)/)
  assert.match(store, /emitBoardSaveStatus\(\{ boardName, state: 'saved' \}\)\r?\n\s+(\/\/.*\r?\n\s+)*schedulePull\(boardName\)/)
  assert.match(store, /schedulePull\(boardName, LOCAL_WRITE_LOCK_MS\)\r?\n\s+return false/)
})

test('een item-save schrijft alleen zelf gewijzigde groepen en schuift de baseline op', () => {
  assert.match(store, /\.filter\(row => baselineGroups\.get\(row\.id\) !== JSON\.stringify\(\[row\.name, row\.color, row\.collapsed, row\.position\]\)\)/)
  assert.match(store, /if \(ok && raw && localStorage\.getItem\(key\(boardName\)\) !== null\) \{\r?\n\s+localStorage\.setItem\(pulledKey\(boardName\), raw\)/)
})

test('Planning slaat nooit de mogelijk verouderde React-state van een agenda op', () => {
  // Elke save vertrekt van de actuele opgeslagen staat (latestGroups/loadGroups).
  assert.doesNotMatch(planning, /= \(allGroups\[boardName\] \?\? \[\]\)\.map\(/)
  assert.doesNotMatch(planning, /const (before|groupsBefore|cur) = allGroups\[/)
  assert.match(planning, /__yokoRefreshSkipped = true/)
  assert.match(planning, /if \(detailProject === null\) resumeBoardRefresh\(\)/)
  assert.match(planning, /project\.completionSubitemId \?\? parentIn\(rendered\)/)
})
