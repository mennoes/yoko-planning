import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('schaal direct scrollen, slepen en na herladen behouden', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await openPage(browser)
    await page.addInitScript(() => sessionStorage.setItem('planning-expanded-members', JSON.stringify(['menno'])))
    await page.goto(BASE_URL + '/planning', { waitUntil: 'networkidle' })
    const height = page.getByRole('slider', { name: 'Balkhoogte', exact: true })
    const width = page.getByRole('slider', { name: 'Kolombreedte', exact: true })
    const widthBefore = await width.inputValue()
    for (const control of [height, width]) {
      const label = await control.getAttribute('aria-label')
      const before = Number(await control.inputValue())
      await page.getByRole('button', { name: label + ' vergroten' }).click()
      assert.equal(Number(await control.inputValue()), before + 10)
      await page.getByRole('button', { name: label + ' verkleinen' }).click()
      assert.equal(Number(await control.inputValue()), before)
    }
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
      const dimension = control === height ? 'height' : 'width'
      const target = control === height ? page.getByTestId('planning-timeline-menno') : page.locator('[data-month-week-start]').first()
      const originalSize = (await target.boundingBox())[dimension]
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
          await page.waitForFunction(([name, n]) => document.querySelector('input[aria-label="' + name + '"]').value === String(n),
            [await control.getAttribute('aria-label'), before + delta])
          assert.equal(Number(await control.inputValue()), before + delta)
          assert.equal(await page.evaluate(key => Number(localStorage.getItem(key)), key), before)
        }
        assert.ok((await target.boundingBox())[dimension] > originalSize, dimension + ' changes before release')
        await page.mouse.move(x, y)
        await page.waitForFunction(([name, n]) => document.querySelector('input[aria-label="' + name + '"]').value === String(n),
          [await control.getAttribute('aria-label'), before])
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
    // Sample every DOM commit, before the next scroll event can mask a stale clip.
    await grid.evaluate(el => {
      window.scaleDrift = 0
      window.scaleObserver = new MutationObserver(() => {
        const clip = parseFloat(el.style.getPropertyValue('--planner-scroll-left'))
        window.scaleDrift = Math.max(window.scaleDrift, Math.abs(el.scrollLeft - clip))
      })
      window.scaleObserver.observe(el, { subtree: true, attributes: true, attributeFilter: ['style'] })
    })
    await page.mouse.down()
    await page.mouse.move(box.x + 22, box.y + 10, {steps: 12})
    await page.waitForFunction(() => document.querySelector('input[aria-label="Kolombreedte"]').value === '117')
    assert.ok((await col.boundingBox()).width > colWidth)
    const drift = await page.evaluate(() => {
      window.scaleObserver.disconnect()
      return window.scaleDrift
    })
    assert.ok(drift <= 1, 'timeline clip drift while dragging: ' + drift)
    await page.mouse.up()
    await page.waitForFunction(() => localStorage.getItem('planning-colW-zoom') === '117')
    const newWidth = (await col.boundingBox()).width
    assert.ok(newWidth > colWidth)
    assert.ok(Math.abs((await grid.evaluate(el => el.scrollLeft)) - anchor * newWidth) <= 1)
    await width.press('End')
    assert.ok(await page.getByRole('button', { name: 'Kolombreedte vergroten' }).isDisabled())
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
    const touch = await page.context().newCDPSession(page)
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    for (const [slider, name, key] of [[height, 'Balkhoogte', 'planning-row-zoom'], [width, 'Kolombreedte', 'planning-colW-zoom']]) {
      const start = Number(await slider.inputValue())
      const rect = await slider.boundingBox()
      const point = { x: Math.round(rect.x + 4), y: Math.round(rect.y + rect.height / 2) }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, x: point.x + 30 }] })
      await page.waitForFunction(([label, n]) => Number(document.querySelector('input[aria-label="' + label + '"]').value) === n, [name, start + 30])
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForFunction(([key, n]) => Number(localStorage.getItem(key)) === n, [key, start + 30])
    }
  } finally { await browser.close() }
})
