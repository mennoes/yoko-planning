import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, reasonToSkip } from './harness.mjs'

// Run against an auth-enabled test build configured for this fake instance.
const backend = 'https://yoko-auth-test.invalid'
const skip = process.env.YOKO_TEST_AUTH_STARTUP === '1' ? await reasonToSkip() : 'vereist een lokale build met de nep-authserver'

test('een bevestigde sessie toont de planner terwijl de profielquery nog wacht', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await browser.newPage()
    const user = { id: 'auth-startup-test-user', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }
    const expires_at = Math.floor(Date.now() / 1000) + 3600
    const tokenBody = Buffer.from(JSON.stringify({ sub: user.id, exp: expires_at })).toString('base64url')
    await page.addInitScript(session => {
      localStorage.setItem('sb-yoko-auth-test-auth-token', JSON.stringify(session))
    }, { user, access_token: `eyJhbGciOiJIUzI1NiJ9.${tokenBody}.test`, refresh_token: 'test', token_type: 'bearer', expires_at })

    let profileRequested = false
    await page.route(`${backend}/**`, async route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/rest/v1/profiles' && url.searchParams.has('user_id')) {
        profileRequested = true
        return // Houd uitsluitend de persoonlijke profielquery tegen.
      }
      const body = url.pathname === '/auth/v1/user' ? user : []
      await route.fulfill({ json: body })
    })
    await page.route('**/api/**', route => route.fulfill({ json: {} }))
    await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('link', { name: 'Planning', exact: true }).first().waitFor({ timeout: 8000 })
    assert.ok(profileRequested, 'de planner kwam in beeld terwijl het profiel nog werd geladen')
  } finally {
    await browser.close()
  }
})

test('zonder sessie blijft de planner beschermd en verschijnt Inloggen', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await browser.newPage()
    await page.route(`${backend}/**`, route => route.fulfill({ json: [] }))
    await page.goto(BASE_URL + '/planning', { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Welkom terug' }).waitFor({ timeout: 8000 })
    assert.equal(new URL(page.url()).searchParams.get('next'), '/planning')
  } finally {
    await browser.close()
  }
})
