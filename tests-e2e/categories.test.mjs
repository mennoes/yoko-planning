import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

test('Categorieën: onafhankelijk inklappen, onthouden en weer openen', {skip:await reasonToSkip() ?? false},async()=>{
  const browser=await chromium.launch({executablePath:findChromium()})
  try {
    for (const mobile of [false,true]) {
      const page=await openPage(browser,{mobile})
      if (!mobile) await page.setViewportSize({width:2560,height:1440})
      page.setDefaultTimeout(7500)
      await page.goto(BASE_URL,{waitUntil:'networkidle'})
      const card=page.getByRole('region',{name:'Deadlines',exact:true})
      const body=card.locator(':scope > div').nth(1)
      const toggle=card.getByRole('button',{name:/Deadlines (in|uit)klappen/})
      await body.waitFor()
      if (!mobile) {
        const main=await page.locator('main').boundingBox()
        const pages=await page.getByRole('button',{name:"Pagina's inklappen"}).locator('../../..').boundingBox()
        assert.ok(pages.x-main.x<=40 && pages.width<=740,'Pagina’s blijft in de linkerkolom naast het menu')
      }
      if (mobile) await toggle.tap()
      else await toggle.click()
      assert.equal(await body.isVisible(),false)
      assert.equal(await page.getByRole('button',{name:'Overbelast inklappen'}).getAttribute('aria-expanded'),'true')
      await page.reload({waitUntil:'networkidle'})
      assert.equal(await toggle.getAttribute('aria-expanded'),'false')
      assert.equal(await body.isVisible(),false)
      await toggle.press('Enter')
      await body.waitFor()
      await page.goto(BASE_URL+'/todos',{waitUntil:'networkidle'})
      const projects=page.getByRole('button',{name:'Lopende projecten inklappen'})
      await projects.click()
      assert.equal(await page.getByRole('button',{name:'Start volgende week inklappen'}).isVisible(),true)
      await page.close()
    }
  } finally { await browser.close() }
})
