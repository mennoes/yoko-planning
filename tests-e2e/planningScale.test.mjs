import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('schaal direct scrollen, slepen en na herladen behouden', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await openPage(browser)
    await page.goto(BASE_URL + '/planning', { waitUntil: 'networkidle' })
    const height = page.getByRole('slider', { name: 'Balkhoogte', exact: true })
    const width = page.getByRole('slider', { name: 'Kolombreedte', exact: true })
    const widthBefore = await width.inputValue()
    await height.hover()
    await page.mouse.wheel(0, -96)
    await page.waitForFunction(() => localStorage.getItem('planning-row-zoom') === '85')
    assert.equal(await width.inputValue(), widthBefore)
    await height.press('ArrowLeft')
    assert.equal(await height.inputValue(), '80')
    const box = await width.boundingBox()
    await page.mouse.move(box.x + 7, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    assert.equal(await width.inputValue(), '550')
    await page.reload({ waitUntil: 'networkidle' })
    assert.equal(await width.inputValue(), '550')
    assert.equal(await height.inputValue(), '80')
    await width.press('Home')
    assert.equal(await width.inputValue(), '50')
    await width.hover()
    await page.mouse.wheel(0, -96)
    await page.waitForFunction(() => localStorage.getItem('planning-colW-zoom') === '65')
    assert.equal(await height.inputValue(), '80')
  } finally { await browser.close() }
})
