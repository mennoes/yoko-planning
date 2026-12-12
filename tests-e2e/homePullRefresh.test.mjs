import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('Home refreshes on release only after a deliberate downward pull at the top', {skip:await reasonToSkip() ?? false}, async()=>{
  const browser=await chromium.launch({executablePath:findChromium()})
  try {
    const page=await openPage(browser,{mobile:true})
    await page.goto(BASE_URL,{waitUntil:'networkidle'})
    const main=page.locator('main')
    await main.locator('h1').first().waitFor()
    assert.equal(await page.getByRole('button',{name:'Home vernieuwen'}).count(),0)
    const cdp=await page.context().newCDPSession(page)
    const touch=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x===undefined?[]:[{x,y}]})
    async function drag(dx,dy){
      await touch('touchStart',200,125)
      for(let i=1;i<=8;i++)await touch('touchMove',200+dx*i/8,125+dy*i/8)
    }
    const ready=page.getByText('Laat los om te vernieuwen')
    let navigations=0
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++})
    for(const [x,y] of [[-120,15],[0,38]]){
      await drag(x,y)
      assert.equal(await ready.isVisible(),false)
      await touch('touchEnd')
    }
    await main.evaluate(el=>{el.scrollTop=300})
    await drag(0,120)
    assert.equal(await ready.isVisible(),false)
    // Let the scroll settle before releasing, so Chromium doesn't start a fling.
    await page.waitForTimeout(200)
    await touch('touchEnd')
    await main.evaluate(el=>{el.scrollTop=0})
    await drag(0,125)
    await ready.waitFor({timeout:3000})
    await touch('touchCancel')
    await ready.waitFor({state:'hidden',timeout:3000})
    await drag(0,125)
    await ready.waitFor({timeout:3000})
    assert.equal(navigations,0)
    await Promise.all([page.waitForNavigation({timeout:10000}),touch('touchEnd')])
    assert.equal(navigations,1)
  } finally {await browser.close()}
})
