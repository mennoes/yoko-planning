import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, boardFixture, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('urenverdeling bij een gedeeld subitem past op desktop en mobiel', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const board = boardFixture()
    board.push({ id: 'target', name: 'Nieuwe groep', color: '#579bfc', items: [] })
    const item = board[0].items[0]
    Object.assign(item, { name: 'VOORLOPERS', ownerIds: ['menno', 'vincent'], status: '', estHours: 32, ownerHours: { menno: 6.2, vincent: 25.8 } })
    item.subitems = [{ ...item, id: 's1', name: 'Intro en outro' }]
    for (const mobile of [false, true]) {
      const page = await openPage(browser, { board, mobile, storage: { theme: 'dark', 'yoko-item-detail-breedte': '618' } })
      await page.goto(BASE_URL + '/projects/yoko?drawer=i1&subitem=s1', { waitUntil: 'networkidle' })
      const summary = page.getByTestId('item-detail-summary')
      await summary.waitFor({ timeout: 8000 })
      if (process.env.POPUP_PREVIEW) {
        await summary.screenshot({ path: process.env.POPUP_PREVIEW + (mobile ? '/uren-mobiel.png' : '/uren-desktop.png') })
      }
      const pie = summary.getByTestId('compact-owner-distribution').locator('svg').first()
      assert.equal((await pie.boundingBox()).width, mobile ? 116 : 156)
      assert.ok(await summary.evaluate(el => el.scrollWidth <= el.clientWidth))
      const hours = summary.getByLabel('Uren voor Menno')
      await hours.fill('10')
      await hours.blur()
      assert.equal(await summary.getByLabel('Uren voor Vincent').inputValue(), '22')
      for (const labels of [['Est Time', 'Timeline', 'Deadline'], ['Status', 'Jouw status'], ['Bord', 'Groep']]) {
        const boxes = await Promise.all(labels.map(text => summary.getByText(text, { exact: true }).boundingBox()))
        assert.ok(boxes.every(box => Math.abs(box.y - boxes[0].y) < 2), labels.join(' / '))
      }
      const group = summary.getByLabel('Verplaats naar groep')
      page.once('dialog', dialog => dialog.dismiss())
      await group.selectOption('target')
      assert.equal(await group.inputValue(), board[0].id)
      page.once('dialog', dialog => dialog.accept())
      await group.selectOption('target')
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-yoko')))
      const moved = saved.find(g => g.id === 'target').items[0]
      assert.equal(moved.id, item.id)
      assert.equal(moved.subitems[0].id, 's1')
      assert.equal(saved.flatMap(g => g.items).filter(i => i.id === item.id).length, 1)
      await page.close()
    }
  } finally { await browser.close() }
})
