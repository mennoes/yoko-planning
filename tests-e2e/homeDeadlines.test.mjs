import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip, boardFixture } from './harness.mjs'

test('Home: weekkeuze, daglabels en doorklikken op hoofd- en subdeadlines', {skip:await reasonToSkip() ?? false},async()=>{
  const browser=await chromium.launch({executablePath:findChromium()})
  try {
    for(const mobile of [false,true]){
      const board=boardFixture()
      const [parent,other]=board[0].items
      parent.deadline='2026-12-10'
      other.subitems=[{id:'sub1',name:'Montage',ownerIds:[],status:'Working on it',deadline:'2026-12-11'}]
      board[0].items.push(...Array.from({length:8},(_,i)=>({...parent,id:'extra'+i,name:'Maandag '+i,deadline:'2026-12-07',status:'Done'})),
        {...parent,id:'next',name:'Volgende productie',deadline:'2026-12-14'})
      const page=await openPage(browser,{board,mobile})
      page.setDefaultTimeout(6000)
      await page.clock.install({time:new Date(2026,11,10,21)})
      await page.goto(BASE_URL,{waitUntil:'networkidle'})
      const card=page.getByRole('region',{name:'Deadlines',exact:true})
      const dates=card.locator('time')
      await dates.first().waitFor()
      assert.deepEqual(await dates.allTextContents(),[...Array(8).fill('Afgerond'),'vandaag','morgen'])
      for(const name of ['Montage',parent.name]){
        const row=card.getByRole('button',{name:new RegExp(name)})
        if(mobile)await row.tap()
        else await row.click()
        await page.getByRole('heading',{name,exact:true}).waitFor()
        await page.getByTitle('Sluiten (Esc)',{exact:true}).first().click()
      }
      await page.clock.fastForward(3*3600000)
      await card.getByText('1d te laat',{exact:true}).waitFor()
      assert.equal(await dates.last().textContent(),'vandaag')
      await page.getByTitle('Volgende week',{exact:true}).first().click()
      await card.getByText('Volgende productie',{exact:true}).waitFor()
      assert.equal(await dates.count(),1)
      await page.close()
    }
  }finally{await browser.close()}
})
