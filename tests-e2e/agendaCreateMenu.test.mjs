import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { findChromium, gotoBoard, openPage, reasonToSkip } from './harness.mjs'

const skip = await reasonToSkip()
for (const mobile of [false, true]) test('agenda plusmenu: drie acties op ' + (mobile ? 'mobiel' : 'desktop'), { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await openPage(browser, { mobile })
    await gotoBoard(page)
    const plus = page.getByRole('button', { name: 'Toevoegen aan agenda', exact: true })
    const menu = page.getByRole('group', { name: 'Toevoegen aan agenda' })
    assert.equal(await menu.isVisible(), false)
    assert.equal(await page.getByRole('button', { name: /^(Item aanmaken|\+?\s*Nieuwe groep)$/ }).count(), 0)
    await plus.click()
    assert.deepEqual(await menu.getByRole('button').allTextContents(), ['Nieuw item', 'Item met subitems', 'Nieuwe groep'])
    await page.keyboard.press('Escape')
    assert.equal(await menu.isVisible(), false)
    await plus.click()
    await menu.getByRole('button', { name: 'Nieuw item', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Nieuw item' })
    await dialog.getByLabel('Naam', { exact: true }).fill('Los agendapunt')
    await dialog.getByRole('button', { name: 'Aanmaken', exact: true }).click()
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items.some(i => i.name === 'Los agendapunt' && !i.subitems?.length))
    await plus.click()
    await menu.getByRole('button', { name: 'Item met subitems' }).click()
    const planner = page.getByRole('dialog', { name: 'Item aanmaken' })
    await planner.getByLabel('Naam van de klus').fill('Agendapunt met stappen')
    await planner.getByLabel('Deadline', { exact: true }).fill('15-03-2027')
    await planner.getByLabel('Deadline', { exact: true }).press('Enter')
    await planner.getByRole('button', { name: 'Zet de stappen uit' }).click()
    await planner.getByRole('button', { name: 'Aanmaken', exact: true }).click()
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items.some(i => i.name === 'Agendapunt met stappen' && i.subitems?.length > 0))
    await plus.click()
    await menu.getByRole('button', { name: 'Nieuwe groep' }).click()
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('yoko-board-yoko')).some(g => g.name === 'Nieuwe groep'))
  } finally { await browser.close() }
})
