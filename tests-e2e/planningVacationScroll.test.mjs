import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

const skip = await reasonToSkip()

test('een vakantiebalk blijft volledig zichtbaar zonder werk in beeld', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const monday = new Date()
    monday.setHours(12, 0, 0, 0)
    monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
    const date = offset => {
      const d = new Date(monday)
      d.setDate(d.getDate() + offset)
      return d.toISOString().slice(0, 10)
    }
    const item = (id, name, end) => ({
      id, name, ownerIds: ['menno'], status: 'Working on it', estHours: 8,
      startDate: date(0), endDate: date(end), subitems: [],
    })
    const page = await openPage(browser, { board: [
      { id: 'projects', name: 'Projecten', color: '#579bfc', items: [item('only-work', 'Laatste werkbalk', 4)] },
      { id: 'leave', name: 'Vrij', color: '#5fa06e', items: [item('holiday', 'Vakantie test', 32)] },
    ] })
    await page.goto(BASE_URL + '/planning')
    const member = page.locator('[data-member-id="menno"]')
    await member.getByTitle('Uitvouwen').first().click()
    const timeline = page.getByTestId('planning-timeline-menno')
    const vacation = timeline.getByTitle(/Vakantie test/)
    const work = timeline.getByText('Laatste werkbalk', { exact: true })
    await work.waitFor({ timeout: 8000 })
    await vacation.waitFor({ timeout: 8000 })

    // Scroll voorbij de eerste week van het verlof; de werkbalk eindigt daar.
    const grid = page.getByTestId('planning-grid-scroll')
    const nameMask = page.getByTestId('planning-name-mask-menno')
    const [initialBar, mask, gridBox] = await Promise.all([vacation.boundingBox(), nameMask.boundingBox(), grid.boundingBox()])
    assert.ok(initialBar && mask && gridBox)
    await grid.evaluate((element, distance) => { element.scrollLeft += distance },
      initialBar.x + initialBar.width / 2 - (gridBox.x + mask.width))
    await work.waitFor({ state: 'detached', timeout: 8000 })
    await page.waitForTimeout(500) // Laat de hoogteovergang uitdoven.
    assert.equal(await vacation.count(), 1, JSON.stringify({
      initialBar, gridBox, mask, scrollLeft: await grid.evaluate(element => element.scrollLeft),
    }))
    const [bar, row] = await Promise.all([vacation.boundingBox(), timeline.boundingBox()])
    assert.ok(bar && row && bar.height >= 20, 'vakantie heeft een leesbare balk')
    assert.ok(bar.y + bar.height <= row.y + row.height + 1,
      `vakantiebalk van ${bar.height}px mag niet worden afgeknipt door de rij van ${row.height}px`)

    await grid.evaluate(element => { element.scrollLeft += 850 })
    await vacation.waitFor({ state: 'detached', timeout: 8000 })
    await page.waitForFunction(() => {
      const row = document.querySelector('[data-testid="planning-timeline-menno"]')
      return !row || row.getBoundingClientRect().height <= 12
    }, null, { timeout: 6000 })
  } finally {
    await browser.close()
  }
})
