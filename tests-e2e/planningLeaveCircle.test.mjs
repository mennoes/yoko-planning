import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('verlof kleurt alleen de eigen urenbol groen, ook boven capaciteit', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const item = (id, name, startDate, endDate, estHours, owner = 'menno') => ({
      id, name, startDate, endDate, estHours, ownerIds: [owner], status: 'Working on it', subitems: [],
    })
    const page = await openPage(browser, { board: [
      { id: 'vrij', name: 'Vrij', color: '#3db883', items: [
        item('leave', 'Reis', '2026-12-07', '2026-12-11', 0),
        item('partial', 'Reis', '2026-12-14', '2026-12-15', 0),
        item('one', 'Verlof', '2026-12-07', '2026-12-07', 0, 'odette'),
      ] },
      { id: 'work', name: 'Producties', color: '#579bfc', items: [
        item('mixed', 'Ontwerp', '2026-12-07', '2026-12-11', 7),
        item('busy', 'Montage', '2026-12-14', '2026-12-18', 45),
        item('other', 'Film', '2026-12-07', '2026-12-11', 4, 'odette'),
      ] },
    ] })
    await page.clock.setFixedTime(new Date('2026-12-10T12:00:00+01:00'))
    await page.goto(BASE_URL + '/planning')
    const cell = (owner, hours) => page.locator('[data-member-id="' + owner + '"]')
      .getByRole('button', { name: hours + 'u · toon uren per item', exact: true }).locator('..')
    const fill = c => c.locator('svg circle').last().getAttribute('fill')
    assert.equal(await fill(cell('menno', 47)), '#32a578')
    assert.equal(await fill(cell('menno', 61)), '#e2445c')
    assert.equal(await fill(cell('odette', 12)), '#579bfc')
    const hours = cell('menno', 47).getByRole('button', { name: /toon uren/ })
    assert.equal(await hours.evaluate(el => getComputedStyle(el).textDecorationLine), 'underline')
    assert.equal(await page.locator('[data-member-id="menno"]').getByText(/\du\/w/).count(), 0)
  } finally { await browser.close() }
})
