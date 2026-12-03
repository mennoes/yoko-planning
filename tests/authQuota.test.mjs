import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

test('a full phone reads its persisted login, retains a rotated session through refresh, and respects logout', () => {
  const saved = new Map([['auth', 'previous']]), tab = new Map()
  const storage = (m, full) => ({
    getItem: k => m.get(k) ?? null, removeItem: k => m.delete(k),
    setItem(k, v) { if (full) throw Error('quota'); m.set(k, v) },
  })
  const window = { localStorage: storage(saved, true), sessionStorage: storage(tab, false) }
  const source = readFileSync(new URL('../lib/authStorage.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const refresh = () => { const exports = {}; runInNewContext(code, { exports, window }); return exports.browserAuthStorage() }
  let adapter = refresh()
  assert.equal(adapter.getItem('auth'), 'previous')
  adapter.setItem('auth', 'rotated')
  adapter = refresh()
  assert.equal(adapter.getItem('auth'), 'rotated')
  saved.set('auth', 'other-session')
  assert.equal(adapter.getItem('auth'), 'other-session')
  adapter.setItem('auth', 'newer')
  adapter.removeItem('auth')
  assert.equal(refresh().getItem('auth'), null)
  assert.equal(tab.size, 0)
})
