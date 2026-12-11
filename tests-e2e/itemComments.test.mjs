import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, boardFixture, findChromium, openPage, reasonToSkip } from './harness.mjs'

const skip = await reasonToSkip() ?? false
const createdAt = '2026-11-25T10:00:00Z'
const reply = { id: 'r1', author: 'Odette', authorId: 'odette', body: 'Al besproken', createdAt }
const threads = [{ id: 't1', contextId: 'board-item:i1', thread: [reply], quote: '', resolved: false, createdAt }]
const storage = { 'yoko-comments': JSON.stringify(threads) }

test('beschrijving en reacties staan bij elkaar, zonder duplicaten of wijzigingen bij openen', { skip }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    for (const mobile of [false, true]) {
      const board = boardFixture()
      board[0].items[0].notes = mobile ? reply.body : 'Briefing van het team'
      const page = await openPage(browser, { board, storage, mobile })
      await page.goto(BASE_URL + '/projects/yoko?drawer=i1', { waitUntil: 'networkidle' })
      const section = page.getByRole('region', { name: 'Opmerkingen' })
      await section.getByText('Odette', { exact: true }).waitFor()
      assert.equal(await section.getByText(reply.body, { exact: true }).count(), 1)
      assert.equal(await section.locator('textarea').count(), 1)
      assert.equal(await page.getByText('Beschrijving', { exact: true }).count(), 0)
      assert.equal(await page.evaluate(() => localStorage.getItem('yoko-comments')), storage['yoko-comments'])
      assert.match(await section.innerText(), mobile ? /1 opmerking\b/ : /2 opmerkingen/)
      if (!mobile) {
        await section.getByText('Briefing van het team').waitFor()
        await section.getByText('Bewerken').click()
        await section.getByLabel('Vastgezette opmerking').fill('Aangepaste briefing')
        await section.getByText('Opslaan').click()
        await section.getByText('Aangepaste briefing').waitFor()
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('yoko-board-yoko'))[0].items[0].notes), 'Aangepaste briefing')
      }
      await page.close()
    }
  } finally { await browser.close() }
})

test('opmerkingen van een subitem blijven apart van het hoofditem', { skip }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const board = boardFixture()
    const parent = board[0].items[0]
    parent.subitems = [{ ...parent, id: 's1', name: 'Onderdeel', notes: 'Alleen voor dit onderdeel' }]
    const page = await openPage(browser, { board, storage })
    await page.goto(BASE_URL + '/projects/yoko?drawer=i1&subitem=s1', { waitUntil: 'networkidle' })
    const section = page.getByRole('region', { name: 'Opmerkingen' })
    await section.getByText('Alleen voor dit onderdeel').waitFor()
    assert.equal(await section.getByText(reply.body).count(), 0)
    await section.locator('textarea').fill('Klaar voor review')
    await section.getByText('Plaats opmerking').click()
    await section.getByText('Klaar voor review', { exact: true }).waitFor()
    const comments = await page.evaluate(() => JSON.parse(localStorage.getItem('yoko-comments')))
    assert.equal(comments.find(c => c.contextId === 'board-item:s1').thread[0].body, 'Klaar voor review')
    assert.deepEqual(comments.find(c => c.contextId === 'board-item:i1'), threads[0])
  } finally { await browser.close() }
})

test('Planning en Agenda openen dezelfde opmerkingen', { skip }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const board = boardFixture()
    board[0].items[0].notes = 'Briefing van het team'
    const page = await openPage(browser, { board, storage })
    await page.goto(BASE_URL + '/planning', { waitUntil: 'networkidle' })
    await page.getByText('Menno', { exact: true }).last().click()
    await page.getByText('Eerste item', { exact: false }).first().click()
    const section = page.getByRole('region', { name: 'Opmerkingen' })
    await section.getByText(reply.body).waitFor()
    await section.getByText('Briefing van het team').waitFor()
    await section.locator('textarea').fill('Via Planning')
    await section.getByText('Plaats opmerking').click()
    const saved = await page.evaluate(() => localStorage.getItem('yoko-comments'))
    const agenda = await openPage(browser, { board, storage: { 'yoko-comments': saved } })
    await agenda.goto(BASE_URL + '/projects/yoko?drawer=i1', { waitUntil: 'networkidle' })
    await agenda.getByRole('region', { name: 'Opmerkingen' }).getByText('Via Planning', { exact: true }).waitFor()
  } finally { await browser.close() }
})
