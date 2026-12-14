import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, boardFixture, findChromium, openPage, reasonToSkip } from './harness.mjs'

for (const mobile of [false,true]) test('Home: elke dag klapt apart in en uit op '+(mobile?'mobiel':'desktop'), {skip:await reasonToSkip()??false},async()=>{
  const browser=await chromium.launch({executablePath:findChromium()})
  try {
    const board=boardFixture()
    for (const [index,item] of board[0].items.entries()) {
      item.startDate=item.endDate=index?'2026-12-09':'2026-12-07'
    }
    board[0].items.push({...board[0].items[1],id:'i3',name:'Derde item',startDate:'2026-12-10',endDate:'2026-12-10'})
    const page=await openPage(browser,{board,mobile})
    await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'))
    await page.goto(BASE_URL,{waitUntil:'networkidle'})
    const day = label => page.locator('details').filter({has:page.locator(':scope > summary').filter({hasText:label})})
    const monday=day(/maandag/i), today=day(/woensdag/i), tomorrow=day(/donderdag/i)
    await monday.locator('summary').waitFor({timeout:4000})
    assert.match(await monday.locator('summary').textContent(),/8u/i)
    assert.equal(await monday.locator('ul').isVisible(),false)
    assert.ok(await today.locator('ul').isVisible())
    assert.ok(await tomorrow.locator('ul').isVisible())
    await monday.locator('summary').click()
    await today.locator('summary').click()
    assert.ok(await monday.locator('ul').isVisible())
    assert.equal(await today.locator('ul').isVisible(),false)
    assert.match(await today.locator('summary').textContent(),/4u/i)
    assert.ok(await tomorrow.locator('ul').isVisible())
    await tomorrow.locator('summary').press('Enter')
    assert.equal(await tomorrow.locator('ul').isVisible(),false)
    await tomorrow.locator('summary').click()
    assert.ok(await tomorrow.locator('ul').isVisible())
    await page.reload({waitUntil:'networkidle'})
    assert.ok(await monday.locator('ul').isVisible())
    assert.equal(await today.locator('ul').isVisible(),false)
    await today.locator('summary').press('Enter')
    assert.ok(await today.locator('ul').isVisible())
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
