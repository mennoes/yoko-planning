import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, reasonToSkip } from './harness.mjs'

test('Itorium: oude en nieuwe link behouden dezelfde groepen en toegangscode', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await browser.newPage()
    const requests = []
    await page.route('**/api/share/**', route => {
      requests.push(new URL(route.request().url()))
      return route.fulfill({ json: { ok: true, groups: [] } })
    })
    for (const slug of ['dienjaar', 'itorium']) {
      await page.goto(BASE_URL + '/share/' + slug + '?groups=b%2Ca&token=example')
      await page.getByRole('heading', { name: 'Itorium', exact: true }).waitFor()
      assert.equal(new URL(page.url()).pathname, '/share/itorium')
      const request = requests.at(-1)
      assert.equal(request.pathname, '/api/share/dienjaar')
      assert.equal(request.searchParams.get('groups'), 'b,a')
      assert.equal(request.searchParams.get('token'), 'example')
    }
    assert.equal(requests.length, 2)
  } finally { await browser.close() }
})
