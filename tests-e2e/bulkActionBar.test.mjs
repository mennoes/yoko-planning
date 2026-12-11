import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { boardFixture, findChromium, gotoBoard, openPage, reasonToSkip } from './harness.mjs'

test('selectiebalk blijft één regel met bereikbare acties en open menu’s', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const board = boardFixture()
    board[0].items[0].ownerIds = ['menno', 'vincent']
    for (const mobile of [false, true]) {
      const page = await openPage(browser, { board, mobile })
      page.setDefaultTimeout(6000)
      await gotoBoard(page)
      await page.locator('[data-item-id="i1"]').getByRole('checkbox').first().check()
      const bar = page.getByRole('group', { name: 'Selectieacties' })
      await bar.waitFor()
      const clear = bar.getByRole('button', { name: 'Selectie wissen' })
      const rect = await bar.boundingBox()
      assert.ok(rect.height < 70 && rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width)
      if (process.env.POPUP_PREVIEW) await bar.screenshot({ path: process.env.POPUP_PREVIEW + (mobile ? '/bar-mobile.png' : '/bar-desktop.png') })
      for (const button of await bar.getByRole('button').all()) {
        const box = await button.boundingBox()
        assert.ok(Math.abs((box.y + box.height / 2) - (rect.y + rect.height / 2)) < 9)
        if (!mobile) assert.ok(box.x >= rect.x && box.x + box.width <= rect.x + rect.width)
      }
      const clearX = (await clear.boundingBox()).x
      await bar.getByRole('button', { name: 'Timeline…' }).click()
      await page.getByRole('button', { name: 'Startdatum kiezen', exact: true }).click()
      await page.getByRole('dialog', { name: 'Datum kiezen' }).waitFor()
      await page.keyboard.press('Escape')
      await bar.getByRole('button', { name: 'Verplaats…' }).click()
      const menu = page.getByText('Naar agenda', { exact: true })
      await menu.waitFor()
      const bounds = await menu.boundingBox()
      assert.ok(bounds.y < rect.y && bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width)
      await page.keyboard.press('Escape')
      const remove = bar.getByRole('button', { name: 'Verwijder', exact: true })
      await remove.scrollIntoViewIfNeeded()
      await remove.click({ trial: true })
      assert.equal((await clear.boundingBox()).x, clearX)
      await clear.click()
      await bar.waitFor({ state: 'hidden' })
      await page.close()
    }
  } finally { await browser.close() }
})
