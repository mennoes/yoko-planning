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
