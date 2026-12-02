import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { findChromium, reasonToSkip, BASE_URL, openPage } from './harness.mjs'

const skip = await reasonToSkip()

test('urenpopup groepeert werk en meetings en opent het aangeklikte subitem', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const monday = new Date()
    monday.setHours(12, 0, 0, 0)
    monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
    const day = monday.toISOString().slice(0, 10)
    const item = (id, name, estHours) => ({
      id, name, estHours, status: 'Working on it', ownerIds: ['menno'], startDate: day, endDate: day,
    })
    const page = await openPage(browser, { board: [{ id: 'g1', name: 'Projecten', color: '#579bfc', items: [
      { ...item('p', 'Testproductie', 8), subitems: [item('s', 'Animatie uitwerken', 8)] },
      item('q', 'Tweede productie', 4),
      item('m', 'Weekstart', 0.5),
    ] }] })
    page.setDefaultTimeout(8000)
    await page.goto(BASE_URL + '/planning')
    await page.locator('[data-member-id="menno"]').getByTitle('Toon uren per item').first().click()
    const popup = page.locator('.planning-hours:popover-open')
    const project = popup.locator('.planning-hours-project').filter({ hasText: 'Testproductie' })
    const child = project.locator('.planning-hours-children').getByRole('button', { name: /Animatie uitwerken/ })
    const meeting = popup.locator('.planning-hours-section--meeting').getByRole('button', { name: /Weekstart/ })
    assert.equal(await child.isVisible(), true)
    assert.equal(await meeting.isVisible(), true)
    assert.equal(await meeting.locator('.planning-hours-comparison').count(), 0)
    assert.equal(await child.evaluate(element => getComputedStyle(element).textDecorationLine), 'none')
    if (process.env.YOKO_HOURS_SCREENSHOT) await popup.screenshot({ path: process.env.YOKO_HOURS_SCREENSHOT })
    await child.click()
    await popup.waitFor({ state: 'hidden' })
    await page.getByTitle('Klik om de naam te wijzigen').filter({ hasText: 'Animatie uitwerken' }).waitFor()
  } finally {
    await browser.close()
  }
})
