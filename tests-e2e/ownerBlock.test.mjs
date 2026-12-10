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
      await slider.locator('[data-owner-edge="end"]').hover()
    }
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-nederland'))[0].items[0])
    await open()
    const box = await slider.boundingBox()
    const body = slider.locator('..')
    const title = await body.getByText(item.name, { exact: true }).boundingBox()
    assert.ok(title.y + title.height <= box.y, 'de persoonlijke strook bedekt de titel niet')
    const heightButton = page.getByRole('button', { name: 'Balkhoogte aanpassen' })
    const heightBefore = await heightButton.innerText()
    await heightButton.click({ position: { x: 5, y: 12 } })
    const lower = page.getByRole('button', { name: 'Balkhoogte verlagen' })
    await lower.waitFor()
    assert.equal(await heightButton.innerText(), heightBefore)
    assert.ok((await lower.boundingBox()).width >= 32)
    await page.keyboard.press('Escape')
    assert.equal(await lower.isVisible(), false)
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
  } finally { await browser.close() }
})
