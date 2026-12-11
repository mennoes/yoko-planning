// Same local PostgREST configuration as crossDeviceOnline.test.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage } from './harness.mjs'

test('Activiteit opent het originele afgeronde item zonder metadata of schrijfacties', {
  skip: process.env.E2E_FIXTURE_SYNC !== '1', timeout: 90000,
}, async () => {
  assert.equal(new URL(BASE_URL).hostname, '127.0.0.1')
  const browser = await chromium.launch({ executablePath: findChromium() })
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated' }
  const name = 'Winterproject thumbs 4x'
  const board = { id: 'vlaanderen', name: 'Vlaanderen', position: 0 }
  const group = { id: 'g1', board_id: board.id, name: 'Lopende projecten', collapsed: true, position: 0 }
  const date = '2024-11-25'
  const row = { id: 'original', board_id: board.id, group_id: group.id, name, status: 'Done', owner_ids: ['menno'],
    start_date: date, end_date: date, est_hours: 8, position: 0, subitems: [], extra: { expiryNotifiedAt: date }, updated_at: date + 'T10:00:00Z' }
  const other = { ...row, id: 'other', name: 'FTI', status: '', position: 1,
    subitems: [{ id: 'new', name: 'Winterproject 4 thumbs', status: '', ownerIds: ['odette'], startDate: date, endDate: date }] }
  const events = ['zette status', 'wijzigde de timeline', 'zette status', 'maakte dit item aan'].map((action, id) =>
    ({ id: String(id), target: 'board_item:original', action, user_id: user.id, ts: row.updated_at, detail: null }))
  const recent = Array.from({ length: 199 }, (_, i) => ({ ...events[0], id: 'foreign-' + i, target: 'board_item:elsewhere' }))
  try {
    for (const mobile of [false, true]) {
      const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_at: Math.floor(Date.now()/1000)+3600, user }
      const page = await openPage(browser, { mobile, storage: { 'sb-127-auth-token': JSON.stringify(session) } })
      const writes = []
      page.setDefaultTimeout(12000)
      await page.route('**/*', route => {
        const req = route.request(), url = new URL(req.url())
        if (url.origin === new URL(BASE_URL).origin) return url.pathname.startsWith('/api/')
          ? route.fulfill({ json: { ok: true } }) : route.continue()
        if (url.origin !== 'http://127.0.0.1:54399') return route.abort()
        const table = url.pathname.split('/').pop()
        if (['board_items', 'board_groups'].includes(table) && !['GET', 'HEAD'].includes(req.method())) writes.push(table)
        const data = ({
          user, boards: [board], board_groups: [group], planning_sync_signature: '1',
          board_items: url.searchParams.get('deleted_at') === 'not.is.null' ? [] : [row, other],
          profiles: [{ user_id: user.id, member_id: 'menno', name: 'Menno' }],
          activity: url.searchParams.get('target')?.includes('board_item:original') ? events : [...recent, events[0]],
        })[table] ?? []
        return route.fulfill({ json: req.headers().accept?.includes('pgrst.object') && Array.isArray(data) ? data[0] ?? null : data })
      })
      await page.goto(BASE_URL + '/projects/vlaanderen')
      await page.locator('[data-group-id="g1"]').waitFor()
      if (!mobile) {
        const search = page.getByPlaceholder('Zoeken…').filter({ visible: true }).first()
        await search.fill('winterproject')
        await page.locator('[data-item-id="original"]').waitFor()
        await page.getByText('Winterproject 4 thumbs', { exact: true }).first().waitFor()
        await search.fill('ander zoekwoord')
        await page.locator('[data-item-id="original"]').waitFor({ state: 'detached' })
      }
      for (const idx of [0, 3]) {
        if (mobile) await page.getByTitle('Meer acties', { exact: true }).click()
        await page.getByRole('button', { name: 'Activiteit', exact: true }).click()
        const links = page.getByRole('button', { name, exact: true })
        await links.nth(3).waitFor()
        assert.equal(await links.count(), 4)
        assert.equal(await page.getByText('(naamloos)').count(), 0)
        if (idx === 0) await links.first().click()
        else await links.nth(idx).press('Enter')
        await page.getByRole('heading', { name, exact: true }).waitFor()
        assert.match(await page.getByTestId('item-detail-summary').innerText(), /Done/)
        assert.deepEqual(writes, [])
        await page.getByTitle('Sluiten (Esc)', { exact: true }).click()
        await page.locator('[data-item-id="original"]').waitFor({ state: 'detached' })
      }
      await page.goto(BASE_URL + '/projects/vlaanderen?drawer=original')
      await page.getByRole('heading', { name, exact: true }).waitFor()
      assert.deepEqual(writes, [])
      await page.close()
    }
  } finally { await browser.close() }
})
