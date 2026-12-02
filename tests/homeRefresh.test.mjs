import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const home = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8')

test('Home has a direct reload button outside of its desktop-only actions', () => {
  const greeting = home.split('{/* ── Greeting ── */}')[1].split('{/* ── Yellow week summary card ── */}')[0]
  assert.match(greeting.split('{!isMobile &&')[0], /aria-label="Home vernieuwen"[\s\S]*?onClick=\{\(\) => window\.location\.reload\(\)\}/)
})
