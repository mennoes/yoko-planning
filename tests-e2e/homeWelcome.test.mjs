import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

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
