import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, boardFixture, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('Home: alleen verstreken dagen klappen in, met behoud van uren', {skip:await reasonToSkip()??false},async()=>{
  const browser=await chromium.launch({executablePath:findChromium()})
  try {
    const board=boardFixture()
    for (const [index,item] of board[0].items.entries()) {
      item.startDate=item.endDate=index?'2026-12-09':'2026-12-07'
    }
    const page=await openPage(browser,{board})
    await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'))
    await page.goto(BASE_URL,{waitUntil:'networkidle'})
    const day=page.locator('details').filter({has:page.locator('summary').filter({hasText:/maandag/i})})
    const toggle=day.locator('summary')
    await toggle.waitFor({timeout:4000})
    assert.match(await toggle.textContent(),/8u/i)
    assert.equal(await day.locator('ul').isVisible(),false)
    assert.equal(await page.locator('summary').filter({hasText:/woensdag/i}).count(),0)
    await toggle.click()
    assert.ok(await day.locator('ul').isVisible())
    await toggle.press('Enter')
    assert.equal(await day.locator('ul').isVisible(),false)
  } finally {await browser.close()}
})

for (const mobile of [true,false]) test('Home: weekbericht opent in twee stappen op '+(mobile?'mobiel':'desktop'),{skip:await reasonToSkip()??false},async()=>{
  const browser=await chromium.launch({executablePath:findChromium()})
  try {
    const page=await openPage(browser,{mobile})
    await page.goto(BASE_URL,{waitUntil:'networkidle'})
    const card=page.getByTestId('week-summary')
    const first=card.locator(':scope > summary')
    const next=card.getByText('Volgende week',{exact:true})
    await first.waitFor({timeout:5000})
    assert.match(await first.innerText(),/^Deze week/)
    assert.ok((await first.locator('span > span').innerText()).trim().length>0)
    assert.ok((await card.boundingBox()).height<=100)
    assert.equal(await next.isVisible(),false)
    await first.click()
    assert.ok(await next.isVisible())
    const current=await card.innerText()
    await next.click()
    assert.notEqual(await card.innerText(),current)
    await first.click()
    await first.click()
    assert.equal(await card.innerText(),current)
    for (const theme of ['dark','light']) {
      await page.evaluate(t=>{document.documentElement.dataset.theme=t},theme)
      for (const label of [first.locator('strong'),next]) {
        await label.dblclick({position:{x:16,y:10}})
        assert.equal(await page.evaluate(()=>window.getSelection().toString().trim()),'')
        assert.equal(await label.evaluate(el=>getComputedStyle(el).color),'rgb(26, 26, 26)')
      }
    }
  } finally {await browser.close()}
})
