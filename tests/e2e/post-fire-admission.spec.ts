import { expect, test, type Page } from '@playwright/test'
import { prepareProfessionalTarget, showProfessionalResults } from './fixtures/professional'
import { readFileSync } from 'node:fs'

async function seed(page: Page, options: { partner?: boolean; amount?: number } = {}) {
  await page.goto('/')
  await page.evaluate(async options => {
    localStorage.clear()
    const { DEFAULT_INPUTS, DEFAULT_PARTNER } = await import('/src/store.ts')
    const { refreshCanonicalFromLegacy } = await import('/src/engine/migration.ts')
    const item = { id: 'old_contract_id', name: 'Contract', owner: 'self' as const, annualAmount: options.amount ?? 20000,
      taxable: false, indexedToInflation: false, schedule: { mode: 'list' as const, ages: [60, 61] } }
    const inputs = { ...DEFAULT_INPUTS, currentAge: 60, fireAge: 60, lifeExpectancy: 65,
      inflation: 0, fees: 0, annualSavings: 0, retirementSpending: 50000,
      balances: { tfsa: 1e6, rrsp: 0, nonReg: 0 }, nonRegBook: 0, strategy: 'tfsaFirst' as const,
      cppAnnualAt65: 0, oasAnnualAt65: 0, returns: { tfsa: 0, rrsp: 0, nonReg: 0 },
      partner: options.partner ? { ...DEFAULT_PARTNER, currentAge: 59, cppAnnualAt65: 0, oasAnnualAt65: 0 } : null,
      postFireIncomes: options.partner ? [] : [item],
      postFireExpenses: [{ ...item, id: 'old_expense_id', owner: options.partner ? 'partner' as const : 'self' as const, annualAmount: options.amount === 0 ? 0 : 10000 }] }
    const canonical = refreshCanonicalFromLegacy(null, inputs)
    localStorage.setItem('fire-inputs', JSON.stringify({ version: 11, state: {
      inputs, canonical, entryMode: 'professional', inputRevision: 0, resultRevision: null,
    } }))
  }, options)
  await page.reload()
}

test('editing the partner clock cannot silently remove a saved obligation', async ({ page }) => {
  await seed(page, { partner: true })
  const age = page.getByRole('textbox', { name: /^Partner's current age/ })
  await (await prepareProfessionalTarget(age, page.getByRole('textbox', { name: /^Partner's current age/, includeHidden: true }))).fill('59.5')
  await age.press('Tab')
  await expect(page.getByTestId('post-fire-validation')).toContainText('Enter a whole number for this age')
  await expect(page.locator('.results-column')).toHaveCount(0)
  await age.fill('59')
  await age.press('Tab')
  await showProfessionalResults(page)
  await expect(page.locator('.results-column')).toBeVisible()
  await expect(page.getByTestId('post-fire-pending-income')).toHaveCount(0)
  await expect(page.locator('#results-income .recharts-wrapper')).toBeVisible()
})

test('the app renders reconciled charts and retains the detailed annual admission guard', async ({ page }) => {
  await seed(page)
  await showProfessionalResults(page)
  await expect(page.locator('.summary')).toBeVisible()
  await expect(page.getByTestId('post-fire-pending-income')).toHaveCount(0)
  await expect(page.locator('#results-income .recharts-wrapper')).toBeVisible()
  await expect(page.getByTestId('post-fire-pending-tax')).toHaveCount(0)
  await expect(page.locator('#results-tax .recharts-wrapper')).toBeVisible()
  await expect(page.getByTestId('post-fire-pending-annual').first()).toBeVisible()
  await expect(page.locator('#results-balances .recharts-wrapper')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Annual financial details', includeHidden: true })).toHaveCount(0)
  await expect(page.locator('.year-table')).toHaveCount(1)
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState()
    const { runProjection } = await import('/src/engine/projection.ts')
    const row = runProjection(state.inputs).rows[0]
    if (Math.abs(row.withdrawals.tfsa - 40000) > .01 || Math.abs(row.netCash - 60000) > .01) throw new Error('settlement mismatch')
  })
})

test('zero amount entries retain ordinary annual table and chart access', async ({ page }) => {
  await seed(page, { amount: 0 })
  await showProfessionalResults(page)
  await expect(page.getByTestId('post-fire-pending-income')).toHaveCount(0)
  await expect(page.getByTestId('post-fire-pending-annual')).toHaveCount(0)
  await expect(page.locator('#results-income .recharts-wrapper')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Annual financial details', includeHidden: true }).first()).toBeAttached()
})

async function reviewedPlan(page: Page, mode: 'current' | 'scenario' | 'matching' | 'fractional' | 'nominal' | 'surplus') {
  await seed(page, { amount: 0 })
  const original = await page.evaluate(async mode => {
    const { refreshCanonicalFromLegacy } = await import('/src/engine/migration.ts')
    const stored = JSON.parse(localStorage.getItem('fire-inputs')!)
    const inputs = { ...stored.state.inputs, postFireIncomes: [], postFireExpenses: [], balances: { tfsa: 60000, rrsp: 0, nonReg: 0 } }
    const expense = { id: 'reviewed_obligation', name: 'Obligation', owner: 'self', annualAmount: 200000, schedule: { mode: 'list', ages: [60] } }
    if (mode === 'matching' || mode === 'current') inputs.postFireExpenses = [expense]
    if (mode === 'fractional') {
      inputs.fireAge = 60.5
      inputs.balances.tfsa = 1000000
      inputs.postFireExpenses = [{ ...expense, schedule: { mode: 'list', ages: [61] } }]
    }
    if (mode === 'nominal') {
      inputs.lifeExpectancy = 105
      inputs.inflation = 1e25
      inputs.postFireIncomes = [{ ...expense, taxable: false, indexedToInflation: true, annualAmount: 20000, schedule: { mode: 'list', ages: [105] } }]
    }
    if (mode === 'surplus') {
      inputs.pension = { annualAmount: 100000, startAge: 60, indexation: 1, bridgeAnnual: 0 }
      inputs.postFireExpenses = [{ ...expense, annualAmount: 10000 }]
    }
    const canonical = refreshCanonicalFromLegacy(null, inputs)
    if (mode === 'matching' || mode === 'current' || mode === 'scenario') canonical.deterministicProjection = {
      mode: 'canonical', provenance: { origin: 'user', sourceYear: 2026 }, spending: {
        workingSpending: { status: 'known', value: 0 }, retirementSpending: { status: 'known', value: 50000 } } }
    if (mode === 'current') inputs.postFireExpenses = []
    const state = { ...stored.state, inputs, canonical }
    if (mode === 'scenario') {
      state.scenarioA = structuredClone(inputs)
      state.scenarioACanonical = structuredClone(canonical)
      state.scenarioACanonical.legacyProjection.postFireExpenses = [expense]
    }
    const original = JSON.stringify({ version: 11, state })
    localStorage.setItem('fire-inputs', original)
    return original
  }, mode)
  await page.reload()
  return original
}

for (const where of ['current', 'scenario'] as const) test(`${where} cash flow disagreement preserves recovery bytes through attempted edits`, async ({ page }) => {
  const original = await reviewedPlan(page, where)
  await expect(page.getByText('Saved plan could not be read safely. The original storage has not been replaced.')).toBeVisible()
  await expect(page.getByTestId('canonical-disable')).toHaveCount(0)
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const { disableCanonicalProjection, recordCanonicalBudgets } = await import('/src/forms/canonicalProjectionCommands.ts')
    const recorded = JSON.parse(localStorage.getItem('fire-inputs')!).state
    const canonical = recorded.scenarioACanonical ?? recorded.canonical
    const inputs = recorded.scenarioA ?? recorded.inputs
    const attempt = { ...useStore.getState(), inputs, canonical }
    useStore.getState().commitPlan(disableCanonicalProjection(attempt)!)
    useStore.getState().set({ strategy: 'rrspFirst' })
    useStore.getState().commitPlan(recordCanonicalBudgets(attempt, { working: 0, retired: 50000, mortgageExcluded: false }, 2026))
    useStore.setState({ scenarioA: inputs, scenarioACanonical: canonical })
    useStore.getState().restoreScenarioA()
    useStore.getState().set({ retirementSpending: 45000 })
    useStore.getState().saveScenarioA()
  })
  expect(await page.evaluate(() => localStorage.getItem('fire-inputs'))).toBe(original)
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download original saved plan' }).click()
  const file = await downloaded
  expect(readFileSync((await file.path())!, 'utf8')).toBe(original)
})

test('turning off matching Advanced data retains the obligation and its real shortfall', async ({ page }) => {
  await reviewedPlan(page, 'matching')
  const disable = page.getByTestId('canonical-disable')
  await (await prepareProfessionalTarget(disable)).click()
  await showProfessionalResults(page)
  await expect(page.getByTestId('canonical-results')).toHaveCount(0)
  await expect(page.locator('.summary')).toBeVisible()
  const result = await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const { runProjection } = await import('/src/engine/projection.ts')
    const saved = useStore.getState()
    return { shortfall: runProjection(saved.inputs).rows[0].shortfall, amount: saved.canonical!.legacyProjection.postFireExpenses![0].annualAmount }
  })
  expect(result.amount).toBe(200000)
  expect(result.shortfall).toBeCloseTo(190000, 2)
  await page.reload()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fire-inputs')!).state.inputs.postFireExpenses[0].annualAmount)).toBe(200000)
})

test('a fractional saved FIRE age blocks calculation and correcting it restores the full FIRE number', async ({ page }) => {
  await reviewedPlan(page, 'fractional')
  await expect(page.getByTestId('post-fire-validation')).toContainText('Enter a whole number for this age')
  const age = page.getByRole('textbox', { name: /^Target FIRE age/ })
  await (await prepareProfessionalTarget(age, page.getByRole('textbox', { name: /^Target FIRE age/, includeHidden: true }))).fill('61')
  await age.press('Tab')
  await showProfessionalResults(page)
  await expect(page.locator('.summary')).toBeVisible()
  await (await prepareProfessionalTarget(page.getByRole('tab', { name: "What's my FIRE number?" }), page.getByRole('tab', { name: "What's my FIRE number?", includeHidden: true }))).click()
  await expect(page.locator('.summary')).toContainText('450,000')
})

test('an imported indexed nominal overflow is handled before a result is projected', async ({ page }) => {
  await reviewedPlan(page, 'nominal')
  await expect(page.getByTestId('post-fire-validation')).toContainText('cannot be represented in nominal dollars')
  await expect(page.locator('.results-column')).toHaveCount(0)
})

test('expense-only surplus renders reconciled demand while preserving balances', async ({ page }) => {
  await reviewedPlan(page, 'surplus')
  await showProfessionalResults(page)
  await expect(page.getByTestId('post-fire-pending-income')).toHaveCount(0)
  await expect(page.locator('#results-income .recharts-wrapper')).toBeVisible()
  await expect(page.locator('#results-balances .recharts-wrapper')).toBeVisible()
})
