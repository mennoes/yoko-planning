import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('weekdeadlines: aanwijzen, toetsenbord en tik tonen dezelfde items als de teller', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    for (const mobile of [false, true]) {
      const board = [{ id: 'g', name: 'Producties', items: [
        ['Later', '2026-12-13'], ['Eerder', '2026-12-07'], ['Volgende week', '2026-12-14'],
      ].map(([name, deadline]) => ({ id: name, name, deadline, ownerIds: [], subitems: [] })) }]
      const page = await openPage(browser, { board, mobile })
      await page.clock.setFixedTime(new Date('2026-12-10T12:00:00+01:00'))
      await page.goto(BASE_URL + '/planning', { waitUntil: 'networkidle' })
      const badge = page.getByRole('button', { name: '2 deadlines', exact: true })
      const card = page.getByRole('region', { name: 'Deadlines deze week' })
      if (mobile) await badge.tap()
      else await badge.hover()
      await card.waitFor()
      assert.deepEqual(await card.locator('li strong').allTextContents(), ['Eerder', 'Later'])
      assert.deepEqual(await card.locator('time').evaluateAll(nodes => nodes.map(n => n.dateTime)), ['2026-12-07','2026-12-13'])
      assert.equal(await card.locator('small').first().textContent(), 'yoko')
      assert.equal(await page.getByText(/^Deze week:.*%/).count(), 0)
      if (mobile) {
        await badge.tap()
      } else {
        await card.hover()
        await page.mouse.move(1,1)
        await card.waitFor({ state: 'hidden' })
        await page.keyboard.press('Tab')
        await badge.focus()
        await card.waitFor()
        await page.keyboard.press('Escape')
      }
      await card.waitFor({ state: 'hidden' })
      await page.close()
    }
  } finally { await browser.close() }
})
