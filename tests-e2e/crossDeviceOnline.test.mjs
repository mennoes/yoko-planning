// Opt-in: use two isolated Chrome profiles and the real app + Supabase client.
// The only database is an in-memory PostgREST fixture. No production credentials.
// NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=local-fixture-key npm run dev -- --port 3277
// E2E_FIXTURE_SYNC=1 E2E_BASE_URL=http://127.0.0.1:3277 node --test tests-e2e/crossDeviceOnline.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium } from './harness.mjs'

for (const quota of [false, true]) test('desktop saves Done; mobile Home and menu reload with ' + (quota ? 'full' : 'available') + ' storage', {
  skip: process.env.E2E_FIXTURE_SYNC !== '1', timeout: 90000,
}, async () => {
  assert.equal(new URL(BASE_URL).hostname, '127.0.0.1')
  const chrome = await chromium.launch({ executablePath: findChromium() })
  const quotaErrors = []
  const iso = date => date.toISOString().slice(0, 10)
  const monday = new Date()
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.invalid' }
  const profile = { memberId: 'menno', name: 'Menno', color: '#579bfc' }
  const boards = [{ id: 'yoko', name: 'Testagenda', position: 0, columns: [
    { key: 'status', label: 'Status', type: 'status', width: 140 },
    { key: 'timeline', label: 'Tijdlijn', type: 'daterange', width: 170 },
  ] }, { id: 'pnp', name: 'U Studio', columns: [], position: 1 }]
  const groups = [{ id: 'g1', board_id: 'yoko', name: 'Projecten', position: 0, collapsed: false }]
  let version = 1
  let allowMobileWrite = false
  const row = { id: 'test-1', board_id: 'yoko', group_id: 'g1', name: 'Apparaattest', status: 'Working on...',
    start_date: iso(monday), end_date: iso(monday), owner_ids: ['menno', 'odette'], est_hours: 2, position: 0,
    subitems: [], extra: { expiryNotifiedAt: '2026-01-01' }, updated_at: '2026-01-01T10:00:00Z' }
  async function device(mobile) {
    const ctx = await chrome.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1450, height: 1000 }, isMobile: mobile, hasTouch: mobile })
    const page = await ctx.newPage()
    if (process.env.E2E_DEBUG) {
      page.on('pageerror', err => console.error(err.stack || err.message))
    }
    page.on('pageerror', err => { if (/storage full|QuotaExceededError/i.test(String(err))) quotaErrors.push(String(err)) })
    await ctx.addInitScript(({ user, profile, full }) => {
      localStorage.setItem('sb-127-auth-token', JSON.stringify({ access_token: 'fixture-token', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_at: Math.floor(Date.now()/1000)+3600, user }))
      localStorage.setItem('yoko-profile', JSON.stringify(profile))
      if (full) {
        localStorage.setItem('yoko-boards-registry', JSON.stringify([{id:'pnp', name:'PnP', columns:[]}, {id:'yoko',name:'yoko',columns:[]}]))
        localStorage.setItem('yoko-board-yoko', JSON.stringify([{id:'g1',name:'Projecten',items:[]}]))
        const put = Storage.prototype.setItem
        Storage.prototype.setItem = function(key, value) {
          if (this === localStorage && String(value).length > (this.getItem(key)?.length ?? 0))
            throw new DOMException('Storage full: ' + key, 'QuotaExceededError')
          return put.call(this, key, value)
        }
      }
    }, { user, profile, full: mobile && quota })
    await ctx.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url())
      if (url.origin === new URL(BASE_URL).origin && !url.pathname.startsWith('/api/')) return route.continue()
      if (url.origin === new URL(BASE_URL).origin) return route.fulfill({ json: { ok: true, moved: 0 } })
      if (url.origin !== 'http://127.0.0.1:54399') return route.abort()
      const table = url.pathname.split('/').pop()
      const one = req.headers().accept?.includes('pgrst.object')
      let data = []
      if (table === 'planning_sync_signature') data = String(version)
      else if (table === 'boards') {
        if (url.searchParams.get('select')?.split(',').includes('columns'))
          return route.fulfill({ status: 400, json: { code:'42703', message:'column boards.columns does not exist' } })
        data = boards.map(({ id, name, position }) => ({ id, name, position }))
      }
      else if (table === 'board_groups') data = url.searchParams.get('board_id') === 'eq.pnp' ? [] : groups
      else if (table === 'board_items') {
        if (req.method() === 'PATCH') {
          assert.ok(!mobile || allowMobileWrite, 'opening the phone must never write the agenda')
          assert.equal(url.searchParams.get('id'), 'eq.test-1')
          assert.equal(url.searchParams.get('updated_at'), 'eq.' + row.updated_at)
          Object.assign(row, req.postDataJSON(), { updated_at: new Date().toISOString() })
          version++
        }
        data = url.searchParams.get('board_id') === 'eq.pnp' ? [] : [{ ...row, row_version: String(version) }]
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
    const newTimeline = (await desktopRow.locator('[data-date-range-cell]').innerText()).trim()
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
    if (!quota) await phone.waitForFunction(([start,end]) => {
      const item = JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items[0]
      return item.startDate === start && item.endDate === end
    }, [row.start_date,row.end_date])
    await phone.getByRole('button', {name:'Menu openen'}).click()
    const menu = phone.getByRole('complementary', {name:'Mobiel menu'})
    await menu.getByText("Agenda's", {exact:true}).click()
    await menu.getByText('U Studio', {exact:true}).waitFor()
    assert.equal(await menu.getByText('PnP', {exact:true}).count(), 0)
    if (quota) {
      // The old disk cache is deliberately still there, but not the source of the UI.
      assert.equal(await phone.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items.length), 0)
      await phone.goto(BASE_URL + '/projects/yoko')
      const finished = phone.getByText(/^Afgerond \(1\)$/i)
      if (!(await phone.locator('[data-item-id="test-1"]').isVisible())) await finished.click()
      const dates = phone.locator('[data-item-id="test-1"] [data-date-range-cell]')
      await dates.waitFor()
      assert.equal((await dates.innerText()).trim(), newTimeline)
      allowMobileWrite = true
      await dates.click()
      await phone.getByRole('button', { name: 'Volgende maand', exact: true }).click()
      await phone.waitForFunction(([selector, previous]) => {
        const label = document.querySelector(selector)?.textContent?.trim()
        return !!label && label !== previous
      }, ['[data-item-id="test-1"] [data-date-range-cell]', newTimeline])
      assert.ok(version >= 4, 'the edit was written online despite the full local store')
      assert.equal(await phone.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items.length), 0)
    }
    assert.ok(version >= 3)
    // The phone still has the previous board and agenda list on disk.
    // Once retired online, a deep link must resolve to "not found".
    boards.length = 0
    await phone.goto(BASE_URL + '/projects/yoko')
    await phone.getByRole('heading', { name: 'Bord niet gevonden' }).waitFor()
    if (!quota) assert.deepEqual(await phone.evaluate(() => JSON.parse(localStorage.getItem('yoko-boards-registry'))), [])
    assert.deepEqual(quotaErrors, [])
  } catch (error) {
    if (process.env.E2E_DEBUG) for (const ctx of chrome.contexts()) {
      for (const page of ctx.pages()) console.error(page.url(), (await page.locator('body').innerText()).slice(0, 900))
    }
    throw error
  } finally { await chrome.close() }
})
