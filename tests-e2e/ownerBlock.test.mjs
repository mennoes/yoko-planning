import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { findChromium, reasonToSkip, BASE_URL } from './harness.mjs'

for (const owners of [2, 3]) test(`gedeeld met ${owners} personen: hele item verplaatsen en eigen periode aanpassen`, { skip: await reasonToSkip() ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    page.setDefaultTimeout(12000)
    await page.clock.setFixedTime(new Date('2026-12-08T11:53:00+01:00'))
    const item = { id: 'p', name: 'UvNL S05 E13 (Pesticiden)', ownerIds: ['anne-fleur', 'menno'], status: '',
      estHours: 24, ownerHours: { menno: 12, 'anne-fleur': 12 }, startDate: '2026-12-15', endDate: '2026-12-24', subitems: [] }
    if (owners === 3) {
      item.ownerIds.push('vincent')
      item.ownerHours.vincent = 8
      item.estHours += 8
    }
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
      await slider.locator('[data-owner-edge="end"]').hover()
    }
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-nederland'))[0].items[0])
    await open()
    const box = await slider.boundingBox()
    const body = slider.locator('..')
    const title = await body.getByText(item.name, { exact: true }).boundingBox()
    const track = await body.boundingBox()
    assert.equal(box.height, track.height)
    assert.ok(title.y >= box.y - 1 && title.y + title.height <= box.y + box.height + 1)
    assert.equal(await slider.innerText(), '')
    const drag = async (target, days) => {
      await target.hover()
      const rect = await target.boundingBox()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + days * box.width / 8, y, { steps: 12 })
      await page.mouse.up()
    }
    assert.equal(await slider.getAttribute('aria-valuemax'), '0') // volle acht werkdagen, ook bij 50%
    await drag(slider, 1.6)
    const moved = await saved()
    assert.equal(moved.startDate, '2026-12-17')
    assert.equal(moved.endDate, '2026-12-26')
    assert.deepEqual(moved.ownerHours, item.ownerHours)
    assert.deepEqual(moved.ownerIds, item.ownerIds)
    assert.equal(moved.ownerWorkPeriods, undefined)
    await drag(slider, -1.6)
    assert.deepEqual(await saved(), item)
    const trim = async (side, delta) => {
      await slider.hover()
      await drag(page.getByTitle('Sleep om de ' + side + 'datum van het hele item te wijzigen'), delta)
    }
    await trim('eind', -1.6)
    assert.deepEqual(await saved(), { ...item, endDate: '2026-12-22' })
    await trim('start', 0.8)
    assert.deepEqual(await saved(), { ...item, startDate: '2026-12-16', endDate: '2026-12-22' })
    await trim('start', -0.8)
    await trim('eind', 1.6)
    assert.deepEqual(await saved(), item)
    await drag(slider.locator('[data-owner-edge="end"]'), -4)
    assert.deepEqual(await saved(), { ...item, ownerWorkPeriods: { menno: { start: 0, span: 4 } } })
    const short = await slider.boundingBox()
    assert.ok(short.height > box.height)
    assert.ok(Math.abs(short.width * 2 - box.width) < 3)
    await drag(slider, 4)
    assert.deepEqual(await saved(), { ...item, ownerWorkPeriods: { menno: { start: 4, span: 4 } } })
    await open()
    assert.equal(await slider.getAttribute('aria-valuenow'), '4')
    await drag(slider.locator('[data-owner-edge="start"]'), -2)
    assert.deepEqual(await saved(), { ...item, ownerWorkPeriods: { menno: { start: 2, span: 6 } } })
    await slider.press('Delete')
    assert.deepEqual((await saved()).ownerWorkPeriods, {})
    assert.equal(await slider.getAttribute('aria-valuemax'), '0')
    await slider.click()
    await page.getByText('+ Toewijzen', { exact: true }).click({ timeout: 3000 })
    await page.waitForFunction(() => document.activeElement?.placeholder === 'Zoek iemand…', null, { timeout: 3000 })
    for (const name of ['odette', 'kars']) {
      await page.keyboard.type(name)
      await page.keyboard.press('Enter')
      assert.ok((await saved()).ownerIds.includes(name))
    }
    await page.keyboard.press('Escape')
    assert.ok(await page.getByText('+ Toewijzen', { exact: true }).isVisible())
  } finally { await browser.close() }
})
