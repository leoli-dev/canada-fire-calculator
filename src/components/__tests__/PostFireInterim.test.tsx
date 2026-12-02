import { refreshCanonicalFromLegacy } from '../../engine/migration'
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { DEFAULT_INPUTS, useStore } from '../../store'
import { runProjection, type Inputs, type PostFireIncome } from '../../engine'
import { IncomeChart } from '../IncomeChart'
const BASIS = { inflation: .021, currentAge: 41 }
import { TaxChart } from '../TaxChart'
import { YearTable } from '../YearTable'
import { ScenarioCard } from '../ScenarioCard'
import { setLanguage } from '../../i18n'
import { incomeChartData } from '../../postFireResults'
vi.mock('recharts', async importOriginal => ({ ...await importOriginal<typeof import('recharts')>(), ResponsiveContainer: () => null }))

const original = useStore.getState()
afterEach(async () => { cleanup(); useStore.setState(original, true); await setLanguage('en') })
const item: PostFireIncome = { id: 'old_id', name: 'Contract', owner: 'self', annualAmount: 20000,
  indexedToInflation: false, taxable: false, schedule: { mode: 'list', ages: [60] } }
const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 60, fireAge: 60, lifeExpectancy: 60, inflation: 0, fees: 0,
  annualSavings: 0, retirementSpending: 50000, cppAnnualAt65: 0, oasAnnualAt65: 0,
  balances: { tfsa: 100000, rrsp: 0, nonReg: 0 }, nonRegBook: 0, strategy: 'tfsaFirst', returns: { tfsa: 0, rrsp: 0, nonReg: 0 } }

it.each(['en', 'fr', 'zh'])('renders reconciled result breakdowns in %s', async language => {
  await setLanguage(language)
  const cash = { ...inputs, postFireIncomes: [item], postFireExpenses: [{ ...item, annualAmount: 10000 }] }
  const result = runProjection(cash)
  render(<><IncomeChart result={result} fireAge={60} basis={BASIS} /><TaxChart result={runProjection({ ...cash, postFireIncomes: [{ ...item, taxable: true }] })} inputs={cash} /><YearTable result={result} inputs={cash} /></>)
  for (const surface of ['income', 'tax', 'annual']) expect(screen.queryByTestId(`post-fire-pending-${surface}`)).toBeNull()
  expect(screen.getByRole('table', { hidden: true })).toBeTruthy()
  expect(document.querySelector('[data-series="postFireIncome"]')).toBeTruthy()
  expect(document.querySelector('[data-series="postFireExpense"]')).toBeTruthy()
})

it('retains zero amount annual tables and item free behavior', () => {
  const cash = { ...inputs, postFireIncomes: [{ ...item, annualAmount: 0 }] }
  render(<YearTable result={runProjection(cash)} inputs={cash} />)
  expect(screen.getByRole('table', { hidden: true })).toBeTruthy()
  expect(screen.queryByTestId('post-fire-pending-annual')).toBeNull()
})

it('renders expense-only surplus without labelling all pension cash as spending demand', () => {
  const cash = { ...inputs, pension: { annualAmount: 100000, startAge: 60, indexation: 1, bridgeAnnual: 0 },
    postFireExpenses: [{ ...item, annualAmount: 10000 }] }
  const result = runProjection(cash, undefined, undefined, { captureAnnualDetails: true })
  expect(result.rows[0].annualDetails!.spendingTarget).toBe(60000)
  const before = runProjection({ ...cash, postFireExpenses: [] }, undefined, undefined, { captureAnnualDetails: true }).rows[0]
  expect(result.rows[0].tax).toBe(before.tax)
  expect(result.rows[0].annualDetails!.spendingTarget! + result.rows[0].tax - (before.annualDetails!.spendingTarget! + before.tax)).toBeCloseTo(10000, 6)
  expect(result.rows[0].annualDetails!.spendingTarget! + result.rows[0].tax).toBeLessThan(100000)
  expect(result.rows[0].netCash).toBeGreaterThan(60000)
  render(<IncomeChart result={result} fireAge={60} basis={BASIS} />)
  expect(screen.queryByTestId('post-fire-pending-income')).toBeNull()
  expect(incomeChartData(result)[0].need).toBe(Math.round(60000 + result.rows[0].tax))
})

it('compares actual Scenario A outcomes and final net worth for valid extra cash flows', () => {
  const cash = { ...inputs, postFireIncomes: [item], postFireExpenses: [{ ...item, annualAmount: 10000 }] }
  useStore.setState({ inputs: cash, canonical: refreshCanonicalFromLegacy(null, cash), scenarioA: inputs, scenarioACanonical: refreshCanonicalFromLegacy(null, inputs) })
  render(<ScenarioCard />)
  const table = screen.getByRole('table', { hidden: true })
  expect(table.textContent).toContain('60,000')
  expect(table.textContent).toContain('50,000')
  expect(screen.queryByTestId('post-fire-pending-comparison')).toBeNull()
})

it('withholds an invalid saved Scenario A instead of projecting an omitted expense', () => {
  const bad = { ...inputs, partner: { currentAge: 59.5, cppStartAge: 65, cppAnnualAt65: 0, oasStartAge: 65, oasAnnualAt65: 0 },
    postFireExpenses: [{ ...item, owner: 'partner' as const }] }
  useStore.setState({ inputs, canonical: null, scenarioA: bad, scenarioACanonical: null })
  render(<ScenarioCard />)
  expect(screen.getByTestId('post-fire-pending-comparison')).toBeTruthy()
  expect(screen.queryByRole('table', { hidden: true })).toBeNull()
})
