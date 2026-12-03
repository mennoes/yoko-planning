import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, gotoBoard, openPage, reasonToSkip } from './harness.mjs'

const skip = await reasonToSkip()

test('Home blijft vrij toegankelijk; alleen eigen open wijzigingen waarschuwen bij verlaten', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const external = 'https://leave-warning.test/'
    for (const ownEdit of [false, true]) {
      const page = await openPage(browser, {
        storage: { 'yoko-board-vlaanderen-dirty': 'oude-opslagpoging' },
      })
      await gotoBoard(page)
      const dialogs = []
      page.on('dialog', async dialog => {
        dialogs.push(dialog.type())
        await dialog.accept()
      })
      if (ownEdit) {
        await page.getByRole('button', { name: 'Toevoegen aan agenda' }).click()
        await page.getByRole('button', { name: 'Nieuwe groep', exact: true }).click()
        assert.ok(await page.evaluate(() => localStorage.getItem('yoko-board-yoko-dirty')))
      }
      await page.getByRole('link', { name: 'Home', exact: true }).first().click()
      await page.waitForURL(new URL('/', BASE_URL).href)
      assert.deepEqual(dialogs, [], 'geen waarschuwing bij interne navigatie')

      await page.route(external, route => route.fulfill({ body: '<title>Buiten Yoko</title>' }))
      await page.evaluate(url => {
        const link = document.createElement('a')
        link.href = url
        link.textContent = 'Verlaat Yoko'
        link.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:white;color:black'
        document.body.append(link)
      }, external)
      await page.getByRole('link', { name: 'Verlaat Yoko' }).click()
      await page.waitForURL(external)
      assert.deepEqual(dialogs, ownEdit ? ['beforeunload'] : [])
      await page.close()
    }
  } finally {
    await browser.close()
  }
})
