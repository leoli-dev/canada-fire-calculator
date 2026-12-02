import { expect, test, type Page } from '@playwright/test'
import { prepareProfessionalTarget, showProfessionalResults } from './fixtures/professional'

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

test('the interim app guards misleading breakdowns while retaining the headline and balances', async ({ page }) => {
  await seed(page)
  await showProfessionalResults(page)
  await expect(page.locator('.summary')).toBeVisible()
  await expect(page.getByTestId('post-fire-pending-income')).toBeVisible()
  await expect(page.getByTestId('post-fire-pending-tax')).toHaveCount(0)
  await expect(page.locator('#results-tax .recharts-wrapper')).toBeVisible()
  await expect(page.getByTestId('post-fire-pending-annual').first()).toBeVisible()
  await expect(page.locator('#results-balances .recharts-wrapper')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Annual financial details', includeHidden: true })).toHaveCount(0)
  await expect(page.locator('.year-table')).toHaveCount(0)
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
