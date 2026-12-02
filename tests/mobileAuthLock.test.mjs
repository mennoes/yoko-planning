import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const profile = readFileSync(new URL('../components/ProfileContext.tsx', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('mobile auth uses a Supabase release with stale-lock recovery', () => {
  const version = pkg.dependencies['@supabase/supabase-js']
  assert.equal(version, '^2.120.0')
})

test('profile loading leaves the SIGNED_IN callback before querying Supabase', () => {
  assert.match(profile, /window\.setTimeout\(\(\) => \{ void loadFromSupabase\(session\.user\.id\) \}, 0\)/)
})
