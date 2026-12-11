import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { BASE_URL, findChromium, openPage, reasonToSkip } from './harness.mjs'

const skip = await reasonToSkip()
const ideas = ['inspiratie', 'tussendoor', 'inspiratie'].map((category, i) => ({
  id: 'note-' + i, title: 'Voorstel ' + i, category, body: '', goal: '', color: '#fff0a8',
  status: 'open', createdAt: '2026-12-01', updatedAt: '2026-12-01',
}))
const fixture = { 'yoko-ideas-v1': JSON.stringify(ideas) }

test('filter neemt geen canvasruimte in en verwijderen vraagt eerst om bevestiging', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    for (const mobile of [false, true]) {
      const page = await openPage(browser, { storage: fixture, mobile })
      page.setDefaultTimeout(7000)
      await page.goto(BASE_URL + '/ideas', { waitUntil: 'networkidle' })
      const filter = page.getByRole('button', { name: 'Filter', exact: true })
      const panel = page.getByRole('region', { name: 'Ideeën filteren' })
      const cards = page.locator('[data-idea-id]')
      await cards.first().waitFor()
      assert.equal(await panel.count(), 0)
      assert.equal(await cards.getByRole('button', { name: /^Verwijder Voorstel/ }).count(), ideas.length)
      const canvas = page.getByTestId('ideas-canvas')
      const before = await canvas.boundingBox()
      if (process.env.POPUP_PREVIEW) await page.screenshot({ path: process.env.POPUP_PREVIEW + (mobile ? '/ideas-mobile.png' : '/ideas-desktop.png') })
      assert.ok(before.height > page.viewportSize().height * .75)
      assert.ok(before.y + before.height <= page.viewportSize().height)
      assert.ok((await filter.boundingBox()).x < (await page.getByRole('button', { name: /Verras me/ }).boundingBox()).x)
      await filter.click()
      await panel.waitFor()
      assert.deepEqual(await canvas.boundingBox(), before)
      await panel.getByRole('combobox', { name: 'Categorie' }).selectOption('tussendoor')
      assert.equal(await cards.count(), 1)
      await panel.getByRole('combobox', { name: 'Status' }).selectOption('done')
      assert.equal(await cards.count(), 0)
      await panel.getByRole('button', { name: 'Wis filters' }).click()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert.equal(await cards.count(), 3)
      const remove = page.getByRole('button', { name: 'Verwijder Voorstel 0' })
      for (const confirm of [false, true]) {
        const [dialog] = await Promise.all([
          page.waitForEvent('dialog').then(async dialog => {
            if (confirm) await dialog.accept()
            else await dialog.dismiss()
            return dialog
          }),
          remove.click(),
        ])
        assert.match(dialog.message(), /Voorstel 0/)
        assert.deepEqual(await cards.evaluateAll(els => els.map(el => el.dataset.ideaId).sort()),
          confirm ? ['note-1', 'note-2'] : ['note-0', 'note-1', 'note-2'])
      }
      await page.close()
    }
  } finally { await browser.close() }
})

test('Reacties blijven per idee en tonen de auteurs na herladen', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await openPage(browser, { storage: fixture })
    page.setDefaultTimeout(8000)
    await page.goto(BASE_URL + '/ideas')
    await page.getByRole('button', { name: 'Reacties op Voorstel 0 (0)' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Je reactie').fill('Goed idee!')
    await dialog.getByText('Plaats reactie').click()
    await dialog.getByText('Goed idee!').waitFor()
    await page.reload()
    await page.getByRole('button', { name: 'Reacties op Voorstel 0 (1)' }).click()
    await dialog.getByText('Menno', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Reacties op Voorstel 1 (0)' }).click()
    assert.equal(await dialog.getByText('Goed idee!').count(), 0)
    const comments = await page.evaluate(() => localStorage.getItem('yoko-comments'))
    const other = await openPage(browser, { mobile: true, storage: { ...fixture, 'yoko-comments': comments,
      'yoko-profile': JSON.stringify({ name: 'Odette', memberId: 'odette', color: '#ff9933' }) } })
    other.setDefaultTimeout(8000)
    await other.goto(BASE_URL + '/ideas')
    await other.getByRole('button', { name: 'Reacties op Voorstel 0 (1)' }).click()
    await other.getByLabel('Je reactie').fill('Ik doe mee')
    await other.getByText('Plaats reactie').click()
    for (const name of ['Menno', 'Odette']) await other.getByRole('dialog').getByText(name, { exact: true }).waitFor()
  } finally { await browser.close() }
})

test('Sleep de hele categorie onafhankelijk en onthoud de positie', { skip: skip ?? false }, async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    const page = await openPage(browser, { storage: fixture })
    page.setDefaultTimeout(8000)
    await page.goto(BASE_URL + '/ideas')
    const grip = page.getByRole('button', { name: 'Categorie Inspiratie verplaatsen' })
    await grip.waitFor()
    const locations = () => page.locator('[data-idea-id]').evaluateAll(nodes => Object.fromEntries(
      nodes.map(node => [node.dataset.ideaId, Math.round(node.getBoundingClientRect().y)])))
    const before = await locations()
    const { x, y } = await grip.boundingBox()
    await page.mouse.move(x + 30, y + 10)
    await page.mouse.down()
    await page.mouse.move(x + 30, y + 100, { steps: 5 })
    await page.mouse.up()
    const after = await locations()
    assert.deepEqual(after, { 'note-0': before['note-0'] + 90, 'note-1': before['note-1'], 'note-2': before['note-2'] + 90 })
    await page.reload()
    await grip.waitFor()
    assert.deepEqual(await locations(), after)
  } finally { await browser.close() }
})
