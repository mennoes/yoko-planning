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
    // Grabbing at the far right must not seek to maximum; identical travel
    // changes the value equally from either edge, even outside the control.
    for (const control of [height, width]) {
      const before = Number(await control.inputValue())
      const box = await control.boundingBox()
      for (const offset of [2, box.width - 2]) {
        const x = box.x + offset, y = box.y + box.height / 2
        await page.mouse.click(x, y)
        assert.equal(Number(await control.inputValue()), before)
        await page.mouse.down()
        assert.equal(Number(await control.inputValue()), before)
        await page.mouse.move(x + 24, y, { steps: 4 })
        assert.equal(Number(await control.inputValue()), before + 30)
        await page.mouse.move(x, y)
        assert.equal(Number(await control.inputValue()), before)
        await page.mouse.up()
        await page.mouse.move(x + 24, y)
        assert.equal(Number(await control.inputValue()), before)
      }
    }
    await width.press('End')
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
