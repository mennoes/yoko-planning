// Opt-in: use two isolated Chrome profiles and the real app + Supabase client.
// The only database is an in-memory PostgREST fixture. No production credentials.
// NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=local-fixture-key npm run dev -- --port 3277
// E2E_FIXTURE_SYNC=1 E2E_BASE_URL=http://127.0.0.1:3277 node --test tests-e2e/crossDeviceOnline.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium } from './harness.mjs'

test('desktop saves Done; refreshing a sleeping mobile Home updates the actual checkbox and timeline', {
  skip: process.env.E2E_FIXTURE_SYNC !== '1', timeout: 90000,
}, async () => {
  assert.equal(new URL(BASE_URL).hostname, '127.0.0.1')
  const chrome = await chromium.launch({ executablePath: findChromium() })
  const iso = date => date.toISOString().slice(0, 10)
  const monday = new Date()
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.invalid' }
  const profile = { memberId: 'menno', name: 'Menno', color: '#579bfc' }
  const boards = [{ id: 'yoko', name: 'Testagenda', position: 0, columns: [
    { key: 'status', label: 'Status', type: 'status', width: 140 },
    { key: 'timeline', label: 'Tijdlijn', type: 'daterange', width: 170 },
  ] }]
  const groups = [{ id: 'g1', board_id: 'yoko', name: 'Projecten', position: 0, collapsed: false }]
  let version = 1
  const row = { id: 'test-1', board_id: 'yoko', group_id: 'g1', name: 'Apparaattest', status: 'Working on...',
    start_date: iso(monday), end_date: iso(monday), owner_ids: ['menno', 'odette'], est_hours: 2, position: 0,
    subitems: [], extra: { expiryNotifiedAt: '2026-01-01' }, updated_at: '2026-01-01T10:00:00Z' }
  async function device(mobile) {
    const ctx = await chrome.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1450, height: 1000 }, isMobile: mobile, hasTouch: mobile })
    const page = await ctx.newPage()
    await ctx.addInitScript(({ user, profile }) => {
      localStorage.setItem('sb-127-auth-token', JSON.stringify({ access_token: 'fixture-token', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_at: Math.floor(Date.now()/1000)+3600, user }))
      localStorage.setItem('yoko-profile', JSON.stringify(profile))
    }, { user, profile })
    await ctx.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url())
      if (url.origin === new URL(BASE_URL).origin && !url.pathname.startsWith('/api/')) return route.continue()
      if (url.origin === new URL(BASE_URL).origin) return route.fulfill({ json: { ok: true, moved: 0 } })
      if (url.origin !== 'http://127.0.0.1:54399') return route.abort()
      const table = url.pathname.split('/').pop()
      const one = req.headers().accept?.includes('pgrst.object')
      let data = []
      if (table === 'planning_sync_signature') data = String(version)
      else if (table === 'boards') data = boards
      else if (table === 'board_groups') data = groups
      else if (table === 'board_items') {
        if (req.method() === 'PATCH') {
          assert.equal(mobile, false, 'opening the phone must never write the agenda')
          assert.equal(url.searchParams.get('id'), 'eq.test-1')
          assert.equal(url.searchParams.get('updated_at'), 'eq.' + row.updated_at)
          Object.assign(row, req.postDataJSON(), { updated_at: new Date().toISOString() })
          version++
        }
        data = [{ ...row, row_version: String(version) }]
      } else if (table === 'profiles') data = [{ user_id: user.id, member_id: 'menno', ...profile }]
      else if (table === 'user') data = user
      return route.fulfill({ json: one && Array.isArray(data) ? data[0] ?? null : data })
    })
    await page.goto(BASE_URL + (mobile ? '/' : '/projects/yoko'))
    return page
  }
  try {
    const desktop = await device(false), phone = await device(true)
    const homeRow = phone.locator('[data-workload-row]').filter({ hasText: 'Apparaattest' })
    await homeRow.waitFor({ timeout: 25000 })
    assert.equal(await homeRow.getByRole('checkbox').isChecked(), false)
    const desktopRow = desktop.locator('[data-item-id="test-1"]')
    await desktopRow.locator('[data-date-range-cell]').click()
    await desktop.getByRole('button', { name: 'Deze maand', exact: true }).click()
    await desktop.waitForFunction(() => !localStorage.getItem('yoko-board-yoko-dirty'))
    assert.notEqual(row.start_date, row.end_date)
    await desktop.keyboard.press('Escape')
    await desktop.locator('h1').first().click()
    await desktopRow.getByText('Working on...', { exact: true }).click()
    desktop.on('dialog', d => d.accept())
    await desktop.getByRole('button', { name: 'Voor iedereen afronden' }).first().click()
    await desktop.waitForFunction(() => !localStorage.getItem('yoko-board-yoko-dirty'))
    assert.equal(row.status, 'Done')
    await phone.reload()
    await phone.waitForFunction(() => document.querySelector('[data-workload-row] input:checked') !== null)
    assert.equal(await homeRow.getByRole('checkbox').isChecked(), true)
    await phone.waitForFunction(([start,end]) => {
      const item = JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items[0]
      return item.startDate === start && item.endDate === end
    }, [row.start_date,row.end_date])
    assert.ok(version >= 3)
    // The phone still has the previous board and agenda list on disk.
    // Once retired online, a deep link must resolve to "not found".
    boards.length = 0
    await phone.goto(BASE_URL + '/projects/yoko')
    await phone.getByRole('heading', { name: 'Bord niet gevonden' }).waitFor()
    assert.deepEqual(await phone.evaluate(() => JSON.parse(localStorage.getItem('yoko-boards-registry'))), [])
  } finally { await chrome.close() }
})
