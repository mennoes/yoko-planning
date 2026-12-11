import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, boardFixture, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('subitems: één regel, actief eerst, sorteren en groepen onafhankelijk inklappen', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const board = boardFixture()
    const item = board[0].items[0]
    item.name = 'FTI'
    item.subitems = [
      { ...item, id: 'a', name: 'Oplevering', status: 'Not started', startDate: null, endDate: null },
      { ...item, id: 'b', name: 'Storyboard', status: 'Done', startDate: '2026-11-20', endDate: '2026-11-23' },
      { ...item, id: 'c', name: 'Montage en uitgebreide feedbackronde', status: 'Stuck', ownerIds: ['menno', 'vincent', 'odette'], startDate: '2026-11-27', endDate: '2026-12-01' },
      { ...item, id: 'd', name: 'FTI visuals', status: 'Working on...', startDate: '2026-12-10', endDate: '2026-12-15' },
    ]
    for (const mobile of [false, true]) {
      const page = await openPage(browser, { board, mobile, storage: { theme: 'dark', 'yoko-item-detail-breedte': '618' } })
      page.setDefaultTimeout(6000)
      await page.goto(BASE_URL + '/projects/yoko?drawer=i1', { waitUntil: 'networkidle' })
      const dialog = page.getByRole('dialog', { name: 'Itemdetails' })
      const group = dialog.getByTestId('item-detail-subitems')
      await group.waitFor()
      const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items[0].subitems)
      const before = await saved()
      const ids = () => group.locator('[data-subitem-id]:visible').evaluateAll(rows => rows.map(row => row.dataset.subitemId))
      assert.deepEqual(await ids(), ['d', 'c', 'a'])
      if (process.env.POPUP_PREVIEW) await group.screenshot({ path: process.env.POPUP_PREVIEW + (mobile ? '/mobile.png' : '/desktop.png') })
      assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth))
      for (const row of await group.locator('[data-subitem-id]:visible').all()) {
        assert.ok(await row.evaluate(el => {
          const middle = el.getBoundingClientRect().top + el.offsetHeight / 2
          return [...el.children].every(child => {
            const rect = child.getBoundingClientRect()
            return rect.top <= middle && rect.bottom >= middle
          })
        }))
      }
      const sort = group.getByRole('button', { name: /^Tijdlijn [↕↑↓]/ })
      await sort.click()
      assert.deepEqual(await ids(), ['c', 'd', 'a'])
      await sort.click()
      assert.deepEqual(await ids(), ['d', 'c', 'a'])
      await group.getByRole('button', { name: 'Actief eerst' }).click()
      await group.locator('summary').filter({ hasText: 'Afgerond' }).click()
      assert.deepEqual(await ids(), ['d', 'c', 'a', 'b'])
      const draft = dialog.getByRole('region', { name: 'Opmerkingen' }).locator('textarea')
      await draft.fill('Concept')
      for (const name of ['Planning', 'Team & uren', 'Subitems', 'Bestanden', 'Opmerkingen', 'Activiteit']) {
        const heading = dialog.locator('summary').filter({ hasText: name })
        await heading.click()
        assert.equal(await heading.evaluate(el => el.parentElement.open), false)
        if (name !== 'Subitems') assert.equal(await group.isVisible(), true)
        await heading.click()
      }
      assert.equal(await draft.inputValue(), 'Concept')
      assert.deepEqual(await ids(), ['d', 'c', 'a', 'b'])
      assert.deepEqual(await saved(), before)
      await group.getByRole('button', { name: /Tijdlijn van FTI visuals/ }).click()
      await page.getByText('Wissen', { exact: true }).last().click()
      assert.deepEqual((await saved()).map(sub => sub.startDate), [null, '2026-11-20', '2026-11-27', null])
      await group.getByRole('button', { name: /Tijdlijn van FTI visuals/ }).click()
      await page.keyboard.press('Escape')
      await group.getByRole('button', { name: /Status van FTI visuals/ }).click()
      await page.getByRole('button', { name: 'Done', exact: true }).last().click()
      assert.deepEqual(await ids(), ['c', 'a', 'b', 'd'])
      assert.deepEqual((await saved()).map(sub => [sub.id, sub.status]), [['a', 'Not started'], ['b', 'Done'], ['c', 'Stuck'], ['d', 'Done']])
      await page.close()
    }
  } finally { await browser.close() }
})
