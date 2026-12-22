import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const home = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8')

test('Home keeps mobile pull-to-refresh without a reload button in the greeting', () => {
  const greeting = home.split('{/* ── Greeting ── */}')[1].split('{/* ── Yellow week summary card ── */}')[0]
  assert.doesNotMatch(greeting, /Home vernieuwen|IconRefresh/)
  const shell = readFileSync(new URL('../components/AppShell.tsx', import.meta.url), 'utf8')
  assert.match(shell, /<main ref=\{mainRef\}[\s\S]*isMobile \? <MobilePullRefresh key=\{pathname\}/)
  assert.doesNotMatch(home, /<MobilePullRefresh|<HomePullRefresh/)
})

class Element extends EventTarget {
  scrollTop = 0
  closest() { return this.dialog }
}
const exports = {}
const source = readFileSync(new URL('../lib/pullRefresh.ts', import.meta.url), 'utf8')
runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
  { exports, Element, AbortController, getComputedStyle: node => node })

function pull({ top = 0, target = {}, moves = [[0, 85]], cancel = false } = {}) {
  const main = new Element()
  main.scrollTop = top
  const child = Object.assign(new Element(), { parentElement: main }, target)
  let reloads = 0
  const progress = []
  const cleanup = exports.bindPullRefresh(main, px => progress.push(px), () => reloads++)
  function send(type, x, y) {
    const e = new Event(type, { cancelable: true })
    Object.defineProperty(e, 'target', { value: child })
    e.touches = x === undefined ? [] : [{clientX: x, clientY: y}]
    main.dispatchEvent(e)
  }
  send('touchstart', 0, 0)
  for (const [x, y] of moves) send('touchmove', x, y)
  assert.equal(reloads, 0)
  send(cancel ? 'touchcancel' : 'touchend')
  cleanup()
  assert.equal(progress.at(-1) ?? 0, 0)
  return reloads
}

test('pulling at the top refreshes once on release, including a feed at its top', () => {
  assert.equal(pull(), 1)
  assert.equal(pull({target: {overflowY: 'auto'}, moves: [[2, 8], [10, 70]]}), 1)
})
test('scrolling, horizontal gestures, popups and cancelled pulls never reload', () => {
  for (const options of [{top: 80}, {target: {overflowY: 'auto', scrollTop: 40}},
    {target: {dialog: true}}, {target: {position: 'fixed'}}, {target: {touchAction: 'none'}},
    {moves: [[45, 4], [50, 90]]}, {moves: [[0, 90], [0, 18]]}, {cancel: true}]) {
    assert.equal(pull(options), 0)
  }
})
