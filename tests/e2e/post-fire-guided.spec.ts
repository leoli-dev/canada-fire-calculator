import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { chooseLanguage, chooseMode } from './fixtures/app-bar'
import { prepareProfessionalTarget } from './fixtures/professional'

const evidence = '/tmp/prod-12-c-evidence'
const read = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('fire-inputs')!).state)
async function goto(page: Page, id: string) {
  await page.evaluate(id => { window.location.hash = id === 'review' ? '#/guided/review' : `#/guided/${id.startsWith('income') ? 'income' : 'spending'}/${id}` }, id)
  if (id !== 'review') await expect(page.locator('.question-page')).toHaveAttribute('data-page-id', id)
  else await expect(page.locator('.answer-review')).toBeVisible()
}
async function seed(page: Page) {
  await page.goto('/')
  await page.evaluate(async () => {
    const { useStore, DEFAULT_INPUTS } = await import('/src/store.ts')
    const { QUESTION_CATALOG } = await import('/src/guided/questionCatalog.ts')
    const state = useStore.getState()
    state.set({ ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 90, partner: null, fhsa: null, lockedRetirement: null, postFireIncomes: [], postFireExpenses: [] })
    useStore.setState({ entryMode: 'guided', guidedView: 'questionnaire', draftByField: {}, questionAnswers: {}, answerMeta: {} })
    for (const page of QUESTION_CATALOG) {
      if (page.optional) continue
      state.markAnswers([...page.fieldBindings], 'confirmed')
      state.setQuestionAnswer(page.id, 'no')
    }
    state.setQuestionAnswer('invest.mix', 'balanced'); state.setQuestionAnswer('invest.strategy', 'meltdownPaced')
    state.setQuestionAnswer('housing.other.rentals', 'no'); state.setQuestionAnswer('housing.other.debts', 'no')
    state.setBudgetChoice({ kind: 'migratedBasis', basis: 'legacy' })
    state.setBudgetChoice({ kind: 'debtIncluded', value: true }); state.setBudgetChoice({ kind: 'taxBenefitIncluded', value: true })
  })
  await goto(page, 'spending.postFire')
}
async function add(page: Page, kind: 'income' | 'expense') {
  await goto(page, kind === 'income' ? 'income.postFire' : 'spending.postFire')
  await page.getByRole('radio', { name: 'Yes', exact: true }).click()
  const card = page.locator('.post-fire-item').last()
  await expect(card).toHaveClass(/editing/)
  await expect(card.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused()
  return card
}

test('optional unanswered lists allow Generate; affirmative pre-FIRE chips block Review until repair', async ({ page }) => {
  await seed(page)
  await goto(page, 'review')
  await expect(page.getByRole('button', { name: 'Generate my results', exact: true })).toBeEnabled()
  const card = await add(page, 'expense')
  await card.getByRole('textbox', { name: 'Name', exact: true }).fill('Car replacement')
  await card.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('30000')
  await card.getByRole('button', { name: 'List ages', exact: true }).click()
  while (await card.getByRole('button', { name: /^Remove age/ }).count()) await card.getByRole('button', { name: /^Remove age/ }).first().click()
  await card.getByRole('textbox', { name: 'Add ages', exact: true }).fill('52 60 70 ')
  await expect(card.getByRole('button', { name: 'Done', exact: true })).toBeDisabled()
  await goto(page, 'review')
  await expect(page.getByTestId('review-postFireExpenses')).toContainText('Needs changes')
  await expect(page.getByRole('button', { name: 'Generate my results', exact: true })).toBeDisabled()
  await page.getByTestId('review-postFireExpenses').getByRole('button').click()
  await card.getByRole('button', { name: 'Car replacement', exact: true }).click()
  await card.getByRole('button', { name: 'Remove age 52', exact: true }).click()
  await card.getByRole('button', { name: 'Done', exact: true }).click()
  await goto(page, 'review')
  await expect(page.getByTestId('review-postFireExpenses')).toContainText('confirmed')
  await page.getByRole('button', { name: 'Generate my results', exact: true }).click()
  await expect(page.locator('.results-intro')).toBeVisible()
})

test('No cancel protects both lists, accept clears one, unsure preserves values and status through reload', async ({ page }) => {
  await seed(page)
  for (const kind of ['expense', 'income'] as const) {
    const card = await add(page, kind)
    await card.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('6000')
    await card.getByRole('button', { name: 'Done', exact: true }).click()
    const id = kind === 'income' ? 'income.postFire' : 'spending.postFire'
    await goto(page, id)
    const before = await read(page)
    page.once('dialog', dialog => dialog.dismiss())
    await page.getByRole('radio', { name: 'No', exact: true }).check().catch(() => {})
    expect((await read(page)).inputs).toEqual(before.inputs)
    await page.getByRole('radio', { name: 'Not sure', exact: true }).check()
    await goto(page, 'review')
    const field = kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'
    expect((await read(page)).answerMeta[field].status).toBe('unknown')
    await expect(page.getByTestId(`review-${field}`)).toContainText('unknown')
    await page.getByTestId(`review-${field}`).getByRole('button').click()
    expect((await read(page)).questionAnswers[id]).toBe('unknown')
    expect((await read(page)).answerMeta[field].status).toBe('unknown')
    await page.reload()
    await goto(page, id)
    page.once('dialog', dialog => dialog.accept())
    await page.getByRole('radio', { name: 'No', exact: true }).check()
    expect((await read(page)).inputs[field]).toEqual([])
    expect((await read(page)).answerMeta[field].status).toBe('notApplicable')
  }
})

test('Professional deletion prunes a Guided invalid draft before reload and Generate', async ({ page }) => {
  await seed(page)
  const card = await add(page, 'income')
  await card.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('6000')
  await card.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('')
  await chooseMode(page, 'professional')
  const remove = page.locator('[data-group="postFire"]').getByRole('button', { name: 'Remove Extra income 1', exact: true, includeHidden: true })
  page.once('dialog', dialog => dialog.accept())
  await (await prepareProfessionalTarget(remove)).click()
  expect(Object.keys((await read(page)).draftByField).some(key => key.startsWith('postFireIncomes.'))).toBe(false)
  await chooseMode(page, 'guided')
  await page.reload()
  await goto(page, 'review')
  await expect(page.getByRole('button', { name: 'Generate my results', exact: true })).toBeEnabled()
})

test('whole-age clock errors mark affected Review rows and repair restores Generate', async ({ page }) => {
  await seed(page)
  await add(page, 'income')
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState()
    state.set({ currentAge: 41.5 })
  })
  await goto(page, 'review')
  await expect(page.getByTestId('review-postFireIncomes')).toContainText('Needs changes')
  await expect(page.getByRole('button', { name: 'Generate my results', exact: true })).toBeDisabled()
  await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().set({ currentAge: 41 }) })
  await expect(page.getByRole('button', { name: 'Generate my results', exact: true })).toBeEnabled()
})

test('mobile disclosure and glossary calculate the fixed nominal example from current inflation', async ({ page }) => {
  await seed(page)
  await page.locator('.question-help summary').click()
  await expect(page.locator('.question-help')).toContainText('2,668')
  await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().set({ inflation: 0 }) })
  await page.locator('.question-help').getByRole('button', { name: 'Fixed nominal amount', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('CA$6,000')
  await expect(page.getByRole('dialog')).not.toContainText('2,668')
})

test('invalid drafts survive navigation, block switching and Generate, and restore safely by plan epoch', async ({ page }) => {
  await seed(page)
  const card = await add(page, 'income')
  const amount = page.locator('.post-fire-item').first().getByRole('textbox', { name: 'Amount per year (nominal)', exact: true })
  await amount.fill('6000')
  await card.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Add income', exact: true }).click()
  await page.locator('.post-fire-item').last().getByRole('button', { name: 'Done', exact: true }).click()
  await page.locator('.post-fire-item').first().getByRole('button', { name: 'Extra income 1', exact: true }).click()
  await amount.fill('')
  await page.locator('.post-fire-item').last().getByRole('button', { name: 'Extra income 2', exact: true }).click()
  await expect(amount).toBeFocused()
  await expect(page.locator('.post-fire-item.editing')).toHaveCount(1)
  await goto(page, 'review')
  await expect(page.getByRole('button', { name: 'Generate my results', exact: true })).toBeDisabled()
  await page.getByTestId('review-postFireIncomes').getByRole('button').click()
  await expect(amount).toHaveValue('')
  await amount.fill('7000')
  await page.locator('.post-fire-item').first().getByRole('button', { name: 'Done', exact: true }).click()
  await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().saveScenarioA() })
  await page.locator('.post-fire-item').first().getByRole('button', { name: 'Extra income 1', exact: true }).click()
  await amount.fill('9000')
  await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().restoreScenarioA() })
  await page.locator('.post-fire-item').first().getByRole('button', { name: 'Extra income 1', exact: true }).click()
  await amount.fill('8000')
  await page.locator('.post-fire-item').first().getByRole('button', { name: 'Cancel', exact: true }).click()
  expect((await read(page)).inputs.postFireIncomes[0].annualAmount).toBe(7000)
  expect((await read(page)).canonical.legacyProjection.postFireIncomes).toEqual((await read(page)).inputs.postFireIncomes)
})

test('persisted Guided and Professional edits share items and preserve Professional answerMeta semantics', async ({ page }) => {
  await seed(page)
  const card = await add(page, 'income')
  await card.getByRole('textbox', { name: 'Name', exact: true }).fill('Survival benefit')
  await card.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('6000')
  await card.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Add income', exact: true }).click()
  await page.locator('.post-fire-item').last().getByRole('textbox', { name: 'Name', exact: true }).fill('Rent')
  await page.locator('.post-fire-item').last().getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('3600')
  await page.locator('.post-fire-item').last().getByRole('button', { name: 'Done', exact: true }).click()
  await goto(page, 'income.postFire')
  await page.getByRole('radio', { name: 'Not sure', exact: true }).check()
  const before = await read(page)
  await chooseMode(page, 'professional')
  const professional = page.locator('[data-group="postFire"]')
  await (await prepareProfessionalTarget(professional.getByRole('button', { name: 'Survival benefit', exact: true, includeHidden: true }))).click()
  await professional.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('6500')
  expect((await read(page)).answerMeta).toEqual(before.answerMeta)
  await chooseMode(page, 'guided')
  await goto(page, 'income.postFire')
  await expect(page.getByRole('radio', { name: 'Yes', exact: true })).toBeChecked()
  await page.reload()
  await goto(page, 'income.postFire.items')
  await page.getByRole('button', { name: 'Survival benefit', exact: true }).click()
  await expect(page.locator('.post-fire-item').first().getByRole('textbox', { name: 'Amount per year (nominal)', exact: true })).toHaveValue('6,500')
  expect((await read(page)).inputs.postFireIncomes).toHaveLength(2)
})

test('reference pages, review, and 390/320 localized cards remain readable with touch targets', async ({ page }, info) => {
  await seed(page)
  const shotEvidence = `${evidence}/${info.project.name}`
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState()
    const income = { id: 'reference_income', name: 'Sun Life survival benefit', owner: 'self' as const, annualAmount: 6000, taxable: false, indexedToInflation: false, schedule: { mode: 'range' as const, fromAge: 60, toAge: 80, everyYears: 4 } }
    state.editGuidedPostFire('income', [income, { ...income, id: 'rent', name: 'Parking rent', annualAmount: 3600, indexedToInflation: true, taxable: true, schedule: { mode: 'range', fromAge: 55, toAge: 75, everyYears: 1 } }])
    state.editGuidedPostFire('expense', [{ ...income, id: 'premium', name: 'SUN PAR premium', annualAmount: 8400, schedule: { mode: 'range', fromAge: 55, toAge: 64, everyYears: 1 } }, { ...income, id: 'car', name: 'Car replacement', annualAmount: 30000, schedule: { mode: 'list', ages: [52, 60, 70, 80] } }])
  })
  mkdirSync(shotEvidence, { recursive: true })
  if (info.project.name === 'desktop') {
    for (const kind of ['income', 'spending']) {
      await goto(page, `${kind}.postFire.items`)
      await page.locator('.post-fire-item').last().getByRole('button').first().click()
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })); await page.screenshot({ path: `${shotEvidence}/guided-${kind}-desktop-en.png`, fullPage: true })
    }
    await goto(page, 'review')
    await expect(page.getByTestId('review-postFireIncomes')).toContainText('95,503')
    await expect(page.getByTestId('review-postFireExpenses')).toContainText('107,262')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })); await page.screenshot({ path: `${shotEvidence}/review-desktop-en.png`, fullPage: true })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await goto(page, 'income.postFire.items')
  await page.locator('.post-fire-item').last().getByRole('button').first().click()
  expect(await page.locator('.post-fire-item.editing').getByRole('switch').evaluate(node => ({ width: getComputedStyle(node, '::before').width, height: getComputedStyle(node, '::before').height, content: getComputedStyle(node, '::before').content }))).toEqual({ width: '36px', height: '20px', content: '""' })
  const sizes = await page.locator('.post-fire-item.editing input:not([type="checkbox"]), .post-fire-item button').evaluateAll(nodes => nodes.map(node => ({ height: node.getBoundingClientRect().height, font: parseFloat(getComputedStyle(node).fontSize) })))
  expect(sizes.every(size => size.height >= 44)).toBe(true)
  expect(await page.locator('.post-fire-item.editing input:not([type=checkbox])').evaluateAll(nodes => nodes.every(node => parseFloat(getComputedStyle(node).fontSize) >= 16))).toBe(true)
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })); await page.screenshot({ path: `${shotEvidence}/guided-income-390-en.png`, fullPage: true })
  await chooseLanguage(page, 'FR')
  await page.setViewportSize({ width: 320, height: 740 })
  for (const id of ['income.postFire.items', 'spending.postFire.items', 'review']) {
    await goto(page, id)
    if (id !== 'review') await page.locator('.post-fire-item').last().getByRole('button').first().click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })); await page.screenshot({ path: `${shotEvidence}/${id}-320-fr.png`, fullPage: true })
  }
  await chooseLanguage(page, '中文')
  await goto(page, 'income.postFire.items')
  await page.locator('.post-fire-item').last().getByRole('button').first().click()
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })); await page.screenshot({ path: `${shotEvidence}/guided-income-320-zh.png`, fullPage: true })
  expect(await page.locator('.question-page').innerText()).not.toContain('postFire.')
  await goto(page, 'review')
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })); await page.screenshot({ path: `${shotEvidence}/review-320-zh.png`, fullPage: true })
})
