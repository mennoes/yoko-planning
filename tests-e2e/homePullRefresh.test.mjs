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
    async function drag(dx,dy,y=125){
      await touch('touchStart',200,y)
      for(let i=1;i<=8;i++)await touch('touchMove',200+dx*i/8,y+dy*i/8)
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
    // Fixture without Dropbox: model the nested, scrollable Stories video area.
    const stories=page.getByRole('region',{name:'Show! Dont tell'})
    const videoY=await stories.evaluate(el=>{
      const feed=document.createElement('div')
      feed.style.cssText='height:160px;overflow-y:auto'
      const video=document.createElement('button')
      video.style.cssText='display:block;width:100%;height:800px'
      feed.append(video)
      el.prepend(feed)
      feed.scrollTop=350
      return Math.round(feed.getBoundingClientRect().top+50)
    })
    await drag(0,125,videoY)
    assert.equal(await ready.isVisible(),false)
    await touch('touchCancel')
    await stories.evaluate(el=>{el.firstElementChild.scrollTop=0})
    await drag(0,125,videoY)
    await ready.waitFor({timeout:3000})
    assert.equal(navigations,0)
    await Promise.all([page.waitForNavigation({timeout:10000}),touch('touchEnd')])
    assert.equal(navigations,1)
    const desktop=await openPage(browser)
    await desktop.goto(BASE_URL,{waitUntil:'networkidle'})
    await desktop.getByRole('button',{name:'Meer acties',exact:true}).first().click()
    await Promise.all([desktop.waitForNavigation({timeout:10000}),
      desktop.getByRole('button',{name:'Pagina vernieuwen'}).click()])
    assert.equal(await desktop.evaluate(()=>performance.getEntriesByType('navigation')[0].type),'reload')
  } finally {await browser.close()}
})
