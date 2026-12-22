import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

class Element extends EventTarget {
  style = {}
  scrollTop = 0
  closest() { return null }
}
const exports = {}
const source = readFileSync(new URL('../lib/itemSwipe.ts', import.meta.url), 'utf8')
runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
  { exports, Element, AbortController, window: { matchMedia: () => ({ matches: true }) } })

function gesture({ header = false, scroll = 0, dy = 60, dx = 0, ms = 500, cancel = false } = {}) {
  const sheet = new Element()
  const top = new Element()
  top.parentElement = sheet
  top.contains = () => header
  const content = new Element()
  content.parentElement = sheet
  content.scrollTop = scroll
  const target = new Element()
  target.parentElement = header ? top : content
  let closed = 0
  const cleanup = exports.bindItemSwipe(top, () => closed++)
  function send(type, time, y) {
    const event = new Event(type, { cancelable: true })
    Object.defineProperty(event, 'target', { value: target })
    const point = { clientX: time ? dx : 0, clientY: y }
    Object.defineProperty(event, 'timeStamp', { value: time })
    Object.assign(event, { touches: [point], changedTouches: [point], pointerType: 'touch', detail: 1 })
    sheet.dispatchEvent(event)
    return event.defaultPrevented
  }
  send('touchstart', 0, 0)
  const captured = send('touchmove', ms / 2, dy)
  top.dispatchEvent(Object.assign(new Event('pointercancel'), { pointerType: 'touch' }))
  send(cancel ? 'touchcancel' : 'touchend', ms, dy)
  const blockedClick = send('click', ms, dy)
  cleanup()
  return { closed, captured, blockedClick }
}

test('mobile item: swipe from header or top of body survives parallel pointer cancellation', () => {
  assert.equal(gesture({ header: true, scroll: 90 }).closed, 1)
  assert.equal(gesture({ dy: 32, ms: 65 }).closed, 1)
  assert.equal(gesture().closed, 1)
})
test('mobile item: leave normal scroll, sideways gestures and title taps alone', () => {
  for (const input of [{ scroll: 90 }, { dy: -75 }, { dx: 120 }, { header: true, dy: 0 }]) {
    assert.deepEqual(gesture(input), { closed: 0, captured: false, blockedClick: false })
  }
})
test('mobile item: short or cancelled drags spring back without activating the title', () => {
  for (const input of [{ dy: 19 }, { cancel: true }]) {
    assert.deepEqual(gesture(input), { closed: 0, captured: true, blockedClick: true })
  }
})
