import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { chooseLanguage, chooseMode } from './fixtures/app-bar'
import { prepareProfessionalTarget, showProfessionalResults } from './fixtures/professional'

const evidence = '/tmp/prod-12-b-evidence'
const saved = (page: import('@playwright/test').Page) => page.evaluate(() => JSON.parse(localStorage.getItem('fire-inputs')!).state)
async function start(page: import('@playwright/test').Page) {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await (await prepareProfessionalTarget(page.getByRole('textbox', { name: 'Current age', exact: true, includeHidden: true }))).fill('41')
  await (await prepareProfessionalTarget(page.getByRole('textbox', { name: 'Target FIRE age', exact: true, includeHidden: true }))).fill('55')
  const group = page.locator('[data-group="postFire"]')
  await (await prepareProfessionalTarget(group.getByRole('button', { name: 'Add income', exact: true, includeHidden: true }))).click()
  return group
}

test('Professional adds, validates, cancels, searches dynamic names, and deletes without reusing IDs', async ({ page }, info) => {
  const group = await start(page)
  expect(await page.locator('.professional-group').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.group))).toEqual(['profile', 'saving', 'accounts', 'housing', 'benefits', 'postFire', 'tax', 'advanced'])
  const card = group.locator('.post-fire-item').first()
  const name = card.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toBeFocused()
  await name.fill('Survival benefit')
  await card.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('6000')
  await card.getByRole('spinbutton', { name: /From age/ }).fill('60')
  await card.getByRole('spinbutton', { name: /To age/ }).fill('80')
  await card.getByRole('spinbutton', { name: /Every/ }).fill('4')
  await expect(card.locator('.post-fire-preview')).toContainText('6 times')
  const beforeMeta = (await saved(page)).answerMeta
  await card.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Edit Survival benefit', exact: true })).toBeFocused()
  if (info.project.name === 'desktop') {
    mkdirSync(evidence, { recursive: true })
    await page.screenshot({ path: `${evidence}/professional-desktop-collapsed.png` })
  }
  const firstId = (await saved(page)).inputs.postFireIncomes[0].id
  await page.getByRole('searchbox').fill('Survival benefit')
  await expect(group).toBeVisible()
  await expect(group).toHaveAttribute('open', '')
  await card.getByRole('button', { name: 'Survival benefit', exact: true }).click()
  await expect(name).toBeVisible()
  await page.getByRole('searchbox').fill('')
  await name.fill('Changed name')
  await card.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Survival benefit', exact: true })).toBeVisible()
  expect((await saved(page)).answerMeta).toEqual(beforeMeta)
  if (info.project.name === 'desktop') {
    await page.locator('.results-column').evaluate(element => { element.scrollTop = 600 })
    await card.getByRole('button', { name: 'Survival benefit', exact: true }).click()
    await name.fill('Survival benefit revised')
    await expect(page.locator('.summary .verdict')).toBeInViewport()
    mkdirSync(evidence, { recursive: true })
    await group.evaluate(element => (() => { const pane = element.closest<HTMLElement>(".professional-input-pane")!; pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top - (parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0); window.scrollTo(0, 0) })())
    await page.screenshot({ path: `${evidence}/professional-desktop-en.png` })
  }
  page.once('dialog', dialog => dialog.accept())
  await card.getByRole('button', { name: /Remove Survival benefit/ }).click()
  await group.getByRole('button', { name: 'Add income', exact: true }).click()
  expect((await saved(page)).inputs.postFireIncomes[0].id).not.toBe(firstId)
  await expect(group.locator('.post-fire-item')).toHaveCount(1)
})

test('blank and nonnumeric drafts do not corrupt persisted plans and cannot finish', async ({ page }) => {
  const group = await start(page)
  const card = group.locator('.post-fire-item')
  const amount = card.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true })
  await amount.fill('6000')
  await amount.fill('')
  await expect(card.getByRole('button', { name: 'Done', exact: true })).toBeDisabled()
  expect((await saved(page)).inputs.postFireIncomes[0].annualAmount).toBe(6000)
  await page.reload()
  await (await prepareProfessionalTarget(card.getByRole('button', { name: 'Extra income 1', exact: true, includeHidden: true }))).click()
  await expect(amount).toHaveValue('6,000')
  const from = card.getByRole('spinbutton', { name: /From age/ })
  await from.fill('')
  await expect(card.getByRole('button', { name: 'Done', exact: true })).toBeDisabled()
  expect(Number.isFinite((await saved(page)).inputs.postFireIncomes[0].schedule.fromAge)).toBe(true)
  await page.reload()
  await (await prepareProfessionalTarget(card.getByRole('button', { name: 'Extra income 1', exact: true, includeHidden: true }))).click()
  await card.getByRole('button', { name: 'List ages', exact: true }).click()
  await card.getByRole('textbox', { name: 'Add ages' }).fill('oops')
  await card.getByRole('textbox', { name: 'Add ages' }).press('Enter')
  await expect(card.getByRole('button', { name: 'Done', exact: true })).toBeDisabled()
  expect((await saved(page)).inputs.postFireIncomes[0].schedule.ages.every(Number.isFinite)).toBe(true)
  await page.reload()
  await expect(page.locator('.professional-layout')).toBeVisible()
  await expect(page.locator('.storage-recovery')).toHaveCount(0)
})

test('retained removed partner item is correctable and colon IDs retain the one-open gate', async ({ page }) => {
  const group = await start(page)
  const snapshot = await saved(page)
  const first = snapshot.inputs.postFireIncomes[0]
  first.id = 'old:contract'; first.owner = 'partner'
  snapshot.inputs.partner = null
  snapshot.inputs.postFireIncomes.push({ ...first, id: 'second', owner: 'self', name: 'Second contract' })
  snapshot.canonical.legacyProjection = snapshot.inputs
  await page.evaluate(state => localStorage.setItem('fire-inputs', JSON.stringify({ state, version: 11 })), snapshot)
  await page.reload()
  const card = group.locator('.post-fire-item').first()
  await (await prepareProfessionalTarget(card.getByRole('button', { name: 'Extra income 1', exact: true, includeHidden: true }))).click()
  await expect(card.getByRole('group', { name: 'Belongs to', exact: true })).toBeVisible()
  await card.getByRole('button', { name: 'You', exact: true }).click()
  await expect(card.getByRole('group', { name: 'Belongs to', exact: true })).toHaveCount(0)
  await card.getByRole('textbox', { name: 'Name', exact: true }).fill('')
  await group.getByRole('button', { name: 'Second contract', exact: true }).click()
  await expect(card.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused()
  await expect(group.locator('.post-fire-item.editing')).toHaveCount(1)
  await card.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect((await saved(page)).inputs.postFireIncomes[0].owner).toBe('partner')
})

test('French constrained Professional editor and Advanced notice remain usable', async ({ page }, info) => {
  const group = await start(page)
  await chooseLanguage(page, 'FR')
  const card = group.locator('.post-fire-item')
  await (await prepareProfessionalTarget(card.getByRole('textbox', { name: 'Nom', exact: true, includeHidden: true }))).fill('Prestation de survie')
  await expect(card.getByRole('textbox', { name: 'Nom', exact: true })).toBeFocused()
  await expect(card.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  const switchGap = await card.locator('.post-fire-toggle').first().evaluate(label => {
    const input = label.querySelector('input')!, text = label.querySelector('span')!
    return text.getBoundingClientRect().left - input.getBoundingClientRect().right
  })
  expect(switchGap).toBeGreaterThanOrEqual(8)
  for (const input of await card.locator('.post-fire-unit input').all()) expect(await input.evaluate(element => parseFloat(getComputedStyle(element).paddingRight))).toBeGreaterThanOrEqual(40)
  const pane = page.locator('.professional-input-pane')
  expect(await pane.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  if (info.project.name === 'mobile-320') {
    for (const input of await card.locator('input:not([type="checkbox"])').all()) expect(await input.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16)
    for (const button of await card.locator('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  mkdirSync(evidence, { recursive: true })
  await group.evaluate(element => (() => { const pane = element.closest<HTMLElement>(".professional-input-pane")!; pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top - (parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0); window.scrollTo(0, 0) })())
  await page.screenshot({ path: `${evidence}/professional-${info.project.name}-fr.png` })
  await card.getByRole("button", { name: "Terminer", exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${evidence}/professional-${info.project.name}-fr-bottom.png` })
  const advanced = page.locator('[data-group="advanced"]')
  await (await prepareProfessionalTarget(advanced.getByTestId('post-fire-canonical-notice'))).scrollIntoViewIfNeeded()
  await expect(advanced.getByTestId('post-fire-canonical-notice')).toContainText('Si vous l’activez')
  expect((await saved(page)).canonical.deterministicProjection).toBeUndefined()
  await showProfessionalResults(page)
})
