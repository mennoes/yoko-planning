import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('maandnaam centreert op het zichtbare deel na horizontaal scrollen', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await openPage(browser)
    await page.clock.setFixedTime(new Date('2026-12-10T12:00:00+01:00'))
    await page.goto(BASE_URL + '/planning', { waitUntil: 'networkidle' })
    const grid = page.getByTestId('planning-grid-scroll')
    const dec = page.locator('[data-month-boundary="2026-12"]')
    const jan = page.locator('[data-month-boundary="2027-01"]')
    const label = page.locator('[data-month-label="2026-12"]')
    const inset = await dec.evaluate(el => parseFloat(el.parentElement.style.left))
    for (const cut of [0, 100]) {
      await grid.evaluate((el, x) => { el.scrollLeft = x }, await dec.evaluate(el => parseFloat(el.style.left)) + cut)
      await page.waitForFunction(({ inset }) => {
        const grid = document.querySelector('[data-testid="planning-grid-scroll"]')
        const label = document.querySelector('[data-month-label="2026-12"]')
        if (!label || !grid) return false
        const rect = label.getBoundingClientRect()
        return Math.abs(rect.left - grid.getBoundingClientRect().left - inset) <= 2
      }, { inset })
      assert.equal(await label.count(), 1)
      const box = await label.boundingBox()
      assert.ok(Math.abs(box.x + box.width - (await jan.boundingBox()).x) <= 2)
      const janHeader = await page.locator('[data-month-week-start="2027-01-04"]').boundingBox()
      assert.ok(Math.abs(janHeader.x - (await jan.boundingBox()).x) < 1, 'maandlijn valt op de linker weekrand van 4 januari')
      assert.equal(await jan.evaluate(el => getComputedStyle(el).pointerEvents), 'none')
    }
  } finally { await browser.close() }
})
