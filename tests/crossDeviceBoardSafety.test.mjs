import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const store = readFileSync(new URL('../lib/boardStore.ts', import.meta.url), 'utf8')
const shell = readFileSync(new URL('../components/AppShell.tsx', import.meta.url), 'utf8')
const table = readFileSync(new URL('../components/BoardTable.tsx', import.meta.url), 'utf8')
const planning = readFileSync(new URL('../app/planning/page.tsx', import.meta.url), 'utf8')

test('een apparaat zonder remote baseline overschrijft geen bestaande online rijen', () => {
  assert.match(store, /if \(!localStorage\.getItem\(pulledKey\(boardName\)\)\)/)
  assert.match(store, /if \(!stored\) return !baselineSerialized\.has\(id\)/)
  assert.match(store, /return !stored\.deleted_at && !movedAway\.has\(id\) && baselineSerialized\.has\(id\)/)
})

test('een mislukte pull start nooit een blinde push van de lokale cache', () => {
  assert.doesNotMatch(shell, /if \(!ok\)[\s\S]{0,300}pushBoardToRemote/)
  assert.match(shell, /await pullBoardFromRemote\(b\)/)
})

test('subitem-status en timelines worden na opslaan teruggelezen en bevestigd', () => {
  assert.match(store, /notes, subitems, extra/)
  assert.match(store, /'notes', 'subitems'/)
})

test('sluiten waarschuwt alleen voor nog niet bevestigde wijzigingen uit deze tab', async () => {
  assert.match(shell, /addEventListener\('beforeunload', warnForPendingBoardSave\)/)
  assert.match(shell, /if \(!hasPendingUserBoardEdits\(\)\) return/)
  assert.match(shell, /event\.returnValue = ''/)
  const code = store.slice(store.indexOf('const localUserEdits'), store.indexOf('// ─── Remote sync'))
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const data = new Map([['yoko-board-yoko-dirty', 'old'], ['yoko-board-yoko', '[]']])
  const key = board => `yoko-board-${board}`
  let time = 100
  let confirm = false
  const api = {}
  runInNewContext(js, {
    exports: api, Date: { now: () => time++ },
    key, dirtyKey: board => key(board) + '-dirty', pulledKey: board => key(board) + '-pulled',
    dirtySessionKey: board => key(board) + '-dirty-session',
    localStorage: {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: key => data.delete(key),
    },
    lastLocalWriteAt: {}, currentTabBoard: () => null, emitBoardSaveStatus() {},
    window: { dispatchEvent() {} }, CustomEvent: class {},
    pushBoardToRemote: async () => confirm,
  })
  assert.equal(api.hasPendingUserBoardEdits(), false, 'oude lokale retry telt niet')
  api.saveGroups('yoko', [{ id: 'auto' }], { background: true })
  assert.equal(api.hasPendingUserBoardEdits(), false, 'automatische wijziging telt niet')
  api.saveGroups('yoko', [{ id: 'auto' }])
  assert.equal(api.hasPendingUserBoardEdits(), false, 'dezelfde inhoud opslaan telt niet als edit')
  api.saveGroups('yoko', [{ id: 'manual' }])
  assert.equal(api.hasPendingUserBoardEdits(), true)
  api.saveGroups('yoko', [{ id: 'manual' }, { id: 'auto' }], { background: true })
  assert.equal(api.hasPendingUserBoardEdits(), true, 'automatisering mag een actieve eigen edit niet maskeren')
  confirm = true
  api.saveGroups('yoko', [{ id: 'manual' }, { id: 'auto' }])
  await Promise.resolve()
  assert.equal(api.hasPendingUserBoardEdits(), false, 'online bevestigd')
  data.set('yoko-board-yoko-dirty', 'other-tab')
  assert.equal(api.hasPendingUserBoardEdits(), false, 'wijziging in andere tab telt niet')
})

test('ook een Done-wijziging op een subitem komt in de herstelgeschiedenis', () => {
  assert.match(table, /if \(before\.status !== after\.status\)/)
  assert.match(table, /field: 'status', boardId, itemName: `\$\{parent\.name\} › \$\{before\.name\}`/)
  assert.match(table, /before: before\.status, after: after\.status/)
})

test('een dirty cache uit een vorige mobiele sessie kan nieuwere remote velden niet terugzetten', () => {
  assert.match(store, /function dirtySessionKey\(boardName: string\)/)
  assert.match(store, /sessionStorage\.setItem\(dirtySessionKey\(boardName\), dirtyAt\)/)
  assert.match(store, /preferRemoteConflicts: !dirtyFromCurrentSession/)
  assert.match(store, /const remoteWinsConflicts = preferRemoteConflicts/)
})

test('Planning toont geen lokale cache voordat een geforceerde online refresh klaar is', () => {
  assert.match(planning, /initialBoardSyncDone/)
  assert.match(planning, /pullBoardFromRemote\(name, \{ force: true \}\)/)
  assert.match(planning, /Planning bijwerken…/)
  assert.match(planning, /addEventListener\('pageshow', onPageShow\)/)
  assert.match(store, /if \(!force && typeof signature === 'string'/)
})
