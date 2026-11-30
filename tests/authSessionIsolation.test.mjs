import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const profileContext = readFileSync(new URL('../components/ProfileContext.tsx', import.meta.url), 'utf8')
const deviceRoute = readFileSync(new URL('../app/api/auth/device/route.ts', import.meta.url), 'utf8')

test('uitloggen op één apparaat trekt andere actieve sessies niet in', () => {
  assert.match(profileContext, /supabase\.auth\.signOut\(\{ scope: 'local' \}\)/)
  assert.doesNotMatch(profileContext, /supabase\.auth\.signOut\(\)/)
})

test('een buitenlandse locatie leidt alleen tot een loginmelding en nooit tot uitloggen', () => {
  assert.match(deviceRoute, /x-vercel-ip-country/)
  assert.doesNotMatch(deviceRoute, /signOut|deleteUser|ban_duration/)
})
