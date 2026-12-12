import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const home = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8')

test('Home keeps mobile pull-to-refresh without a reload button in the greeting', () => {
  const greeting = home.split('{/* ── Greeting ── */}')[1].split('{/* ── Yellow week summary card ── */}')[0]
  assert.doesNotMatch(greeting, /Home vernieuwen|IconRefresh/)
  assert.match(home, /isMobile && <HomePullRefresh \/>/)
})
