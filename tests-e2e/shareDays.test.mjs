import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, reasonToSkip } from './harness.mjs'

const skip = await reasonToSkip()
for (const width of [390, 1280]) test('gedeelde werkdagen volgen de zichtbare uren op ' + width + 'px', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    await page.clock.setFixedTime(new Date('2026-12-03T12:00:00Z'))
    const groups = [8, 4].map((hours, i) => ({
      id: 'g' + i, name: 'Groep ' + i, color: '#555', items: [{
        id: 'i' + i, name: 'Werk ' + i, startDate: '2026-12-03', endDate: '2026-12-03',
        estHours: hours, ownerIds: [], status: 'Done', subitems: [],
      }],
    }))
    await page.route('**/api/share/test*', route => route.fulfill({ json: { ok: true, groups } }))
    await page.goto(BASE_URL + '/share/test')
    const work = page.getByRole('region', { name: 'Urenverantwoording' })
    const currentMonth = page.locator('button[aria-pressed="true"]').filter({ hasText: 'Deze maand' })
    await currentMonth.getByText('1,5 dagen', { exact: true }).waitFor()
    await work.getByText('1,5 dagen', { exact: true }).waitFor()
    assert.deepEqual(await work.getByRole('row').locator('small').allTextContents(), ['1 dag', '0,5 dag'])
    await page.getByText('Alle groepen', { exact: true }).click()
    await page.getByRole('checkbox', { name: /Groep 1/ }).uncheck()
    await currentMonth.getByText('1 dag', { exact: true }).waitFor()
    assert.equal(await work.getByText('1 dag', { exact: true }).count(), 2)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  } finally { await browser.close() }
})
