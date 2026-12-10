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
    assert.equal(await height.inputValue(), '84')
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
        const key = control === height ? 'planning-row-zoom' : 'planning-colW-zoom'
        for (const delta of [1, 2, 8, 24]) {
          await page.mouse.move(x + delta, y)
          assert.equal(Number(await control.inputValue()), before + delta)
          assert.equal(await page.evaluate(key => Number(localStorage.getItem(key)), key), before)
        }
        await page.mouse.move(x, y)
        assert.equal(Number(await control.inputValue()), before)
        await page.mouse.up()
        await page.mouse.move(x + 24, y)
        assert.equal(Number(await control.inputValue()), before)
      }
    }
    const grid = page.getByTestId('planning-grid-scroll')
    const col = page.locator('[data-month-week-start]').first()
    const colWidth = (await col.boundingBox()).width
    await grid.evaluate((el, width) => { el.scrollLeft = width * 5.37 }, colWidth)
    const anchor = (await grid.evaluate(el => el.scrollLeft)) / colWidth
    const box = await width.boundingBox()
    await page.mouse.move(box.x + 5, box.y + 10)
    await page.mouse.down()
    await page.mouse.move(box.x + 22, box.y + 10, {steps: 12})
    assert.equal((await col.boundingBox()).width, colWidth)
    await page.mouse.up()
    await page.waitForFunction(() => localStorage.getItem('planning-colW-zoom') === '117')
    const newWidth = (await col.boundingBox()).width
    assert.ok(newWidth > colWidth)
    assert.ok(Math.abs((await grid.evaluate(el => el.scrollLeft)) - anchor * newWidth) <= 1)
    await width.press('End')
    assert.equal(await width.inputValue(), '550')
    await page.reload({ waitUntil: 'networkidle' })
    assert.equal(await width.inputValue(), '550')
    assert.equal(await height.inputValue(), '84')
    await width.press('Home')
    assert.equal(await width.inputValue(), '50')
    await width.hover()
    await page.mouse.wheel(0, -96)
    await page.waitForFunction(() => localStorage.getItem('planning-colW-zoom') === '65')
    assert.equal(await height.inputValue(), '84')
  } finally { await browser.close() }
})
