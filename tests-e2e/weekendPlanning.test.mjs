import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, gotoBoard, openPage, reasonToSkip } from './harness.mjs'

const skip = await reasonToSkip()
test('gedeelde agenda: weekendfilter heeft geen uren, vrijdag tot dinsdag behoudt 24 uur', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await browser.newPage()
    await page.route('**/api/share/test*', r => r.fulfill({ json: { ok: true, groups: [{id:'g', name:'Werk', items:[{
      id:'p', name:'Proef', estHours:24, startDate:'2026-12-04', endDate:'2026-12-08', ownerIds:[], subitems:[],
    }]}] } }))
    await page.goto(BASE_URL + '/share/test')
    await page.getByRole('button',{name:'Eigen range'}).click()
    async function set(label,value) {
      const field=page.getByRole('textbox',{name:label,exact:true})
      await field.fill(value); await field.press('Enter')
    }
    const work=page.getByRole('region',{name:'Urenverantwoording'})
    await set('Van','05-12-2026'); await set('Tot','06-12-2026')
    await work.getByText('0u',{exact:true}).waitFor()
    assert.equal(await work.getByText('Proef',{exact:true}).count(),0)
    await set('Van','04-12-2026'); await set('Tot','08-12-2026')
    await work.getByText('Proef',{exact:true}).waitFor()
    assert.equal(await work.getByText('24u',{exact:true}).count(),2)
  } finally { await browser.close() }
})

test('deadline: kalender en tekst waarschuwen en behouden de zelfgekozen werkdag', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await openPage(browser)
    await gotoBoard(page)
    await page.getByRole('button',{name:'Toevoegen aan agenda',exact:true}).click()
    await page.getByRole('button',{name:'Nieuw item',exact:true}).click()
    const field=page.getByRole('textbox',{name:'Deadline',exact:true})
    await field.fill('04-12-2026'); await field.press('Enter')
    await field.fill('05-12-2026'); await field.press('Enter')
    await page.getByText(/Deze deadline valt in het weekend/).waitFor()
    assert.equal(await field.inputValue(),'04-12-2026')
    await page.getByRole('button',{name:'Deadline kiezen'}).click()
    await page.getByRole('button',{name:'6 december 2026',exact:true}).click()
    assert.equal(await field.inputValue(),'04-12-2026')
    await field.fill('07-12-2026'); await field.press('Enter')
    assert.equal(await field.inputValue(),'07-12-2026')
  } finally { await browser.close() }
})
