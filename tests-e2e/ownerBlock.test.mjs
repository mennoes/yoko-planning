import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { findChromium, reasonToSkip, BASE_URL } from './harness.mjs'

test('sleep alleen het lichte deel, bewaar het na herladen en herstel met Delete', { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    page.setDefaultTimeout(12000)
    await page.clock.setFixedTime(new Date('2026-12-08T11:53:00+01:00'))
    const item = { id: 'p', name: 'UvNL S05 E13 (Pesticiden)', ownerIds: ['anne-fleur', 'menno'], status: '',
      estHours: 24, ownerHours: { menno: 12, 'anne-fleur': 12 }, startDate: '2026-12-15', endDate: '2026-12-24', subitems: [] }
    await page.goto(BASE_URL + '/login', { waitUntil: 'domcontentloaded' })
    await page.evaluate(item => {
      sessionStorage.setItem('planning-expanded-members', JSON.stringify(['menno']))
      localStorage.setItem('yoko-profile', JSON.stringify({ memberId: 'menno', name: 'Menno' }))
      localStorage.setItem('yoko-board-nederland', JSON.stringify([{ id: 'g', name: 'Producties', color: '#9b80e8', items: [item] }]))
    }, item)
    const slider = page.getByRole('slider', { name: 'Mijn deel van ' + item.name })
    async function open() {
      await page.goto(BASE_URL + '/planning', { waitUntil: 'networkidle' })
      await slider.waitFor()
      await slider.locator('[data-owner-grip]').hover()
    }
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-nederland'))[0].items[0])
    await open()
    const box = await slider.boundingBox()
    const x = box.x + box.width, y = box.y + box.height / 2
    assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-owner-grip]'), [x, y]))
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + box.width, y, { steps: 10 })
    await page.mouse.up()
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('yoko-board-nederland'))[0].items[0].ownerDayOffsets?.menno === 4)
    assert.deepEqual(await saved(), { ...item, ownerDayOffsets: { menno: 4 } })
    await open()
    assert.equal(await slider.getAttribute('aria-valuenow'), '4')
    const right = await slider.boundingBox()
    assert.ok(Math.abs(right.x - x) < 2)
    await page.mouse.move(right.x - 3, right.y + right.height / 2)
    await page.mouse.down()
    await page.mouse.move(right.x - right.width / 2, right.y + right.height / 2, { steps: 10 })
    await page.mouse.up()
    assert.deepEqual(await saved(), { ...item, ownerDayOffsets: { menno: 2 } })
    await slider.press('Delete')
    assert.deepEqual((await saved()).ownerDayOffsets, {})
  } finally { await browser.close() }
})
