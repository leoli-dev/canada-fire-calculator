// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { DEFAULT_INPUTS } from '../../store'
import { runProjection, type Inputs, type PostFireIncome } from '../../engine'
import { incomeChartData, postFireDisplayAmount, postFireTimeline } from '../../postFireResults'
import { PostFireCashFlowsCard } from '../PostFireCashFlowsCard'
import { IncomeChart } from '../IncomeChart'
import { TaxChart } from '../TaxChart'
import { YearTable } from '../YearTable'
import { setLanguage } from '../../i18n'
vi.mock('recharts', async importOriginal => ({ ...await importOriginal<typeof import('recharts')>(), ResponsiveContainer: () => null }))

afterEach(cleanup)
const item: PostFireIncome = { id: 'contract', name: 'Contract', owner: 'self', annualAmount: 6000,
  indexedToInflation: false, taxable: false, schedule: { mode: 'list', ages: [60, 64] } }
const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 65,
  inflation: .021, annualSavings: 0, partner: null, retirementSpending: 50000, balances: { tfsa: 1e6, rrsp: 0, nonReg: 0 }, postFireIncomes: [], postFireExpenses: [] }
const project = (plan: Inputs) => runProjection(plan, undefined, undefined, { captureAnnualDetails: true })

it.each(['income', 'expense', 'taxable', 'surplus', 'shortage'] as const)('reconciles %s main-result demand and source total', kind => {
  const plan = { ...inputs, postFireIncomes: kind === 'income' || kind === 'taxable' ? [{ ...item, taxable: kind === 'taxable' }] : [],
    postFireExpenses: kind === 'income' || kind === 'taxable' ? [] : [item],
    ...(kind === 'surplus' ? { pension: { annualAmount: 100000, startAge: 55, indexation: 1, bridgeAnnual: 0 } } : {}),
    ...(kind === 'shortage' ? { balances: { tfsa: 0, rrsp: 0, nonReg: 0 } } : {}) }
  const result = project(plan)
  const data = incomeChartData(result)
  for (const row of result.rows.filter(row => row.phase !== 'accumulation')) {
    const point = data.find(point => point.age === row.age)!
    expect(point.need).toBe(Math.round(row.annualDetails!.spendingTarget! + row.tax))
    expect(point.total).toBe(Math.round(row.withdrawals.tfsa + row.withdrawals.rrsp + row.withdrawals.nonReg + row.cpp + row.oas + row.gis + row.ccb + row.rent + row.extraIncome + row.pension + row.postFireIncome))
  }
  if (kind === 'surplus') expect(result.rows.find(row => row.age === 60)!.netCash).toBeGreaterThan(50000)
  if (kind === 'shortage') expect(data.some(point => point.shortfall > 0)).toBe(true)
})

it('preserves legacy demand for item-free plans', () => {
  const result = project({ ...inputs, pension: { annualAmount: 100000, startAge: 55, indexation: 1, bridgeAnnual: 0 } })
  result.rows.filter(row => row.phase !== 'accumulation').forEach((row, index) => expect(incomeChartData(result)[index].need).toBe(Math.round(row.netCash + row.shortfall + row.tax)))
})

it('uses exact captured nominal amounts per occurrence and timeline total', () => {
  const result = project({ ...inputs, postFireIncomes: [item] })
  const row = result.rows.find(row => row.age === 60)!, detail = row.annualDetails!, occurrence = detail.postFire[0]
  expect(postFireDisplayAmount(occurrence, detail, detail.factor)).toBe(6000)
  expect(postFireDisplayAmount(occurrence, detail, detail.factor + Number.EPSILON)).toBe(6000)
  expect(postFireDisplayAmount({ ...occurrence, nominal: NaN }, detail, detail.factor)).toBeCloseTo(occurrence.real * detail.factor, 9)
  expect(postFireDisplayAmount(occurrence, detail, 1)).toBeCloseTo(4042.6, 0)
  expect(postFireTimeline(result, { ...inputs, postFireIncomes: [item] })[0].nominal).toBe(12000)
})

it('keeps zero entries accessible without advertising positive series or expense notes', async () => {
  await setLanguage('en')
  const plan = { ...inputs, postFireIncomes: [{ ...item, annualAmount: 0 }] }
  const result = project(plan)
  render(<><PostFireCashFlowsCard result={result} inputs={plan} /><IncomeChart result={result} fireAge={55} /></>)
  expect(screen.getByRole('table', { hidden: true }).textContent).toContain('60, 64')
  expect(document.querySelectorAll('.post-fire-timeline-marker')).toHaveLength(2)
  expect(document.querySelector('[data-series="postFireIncome"]')).toBeNull()
})

it('keeps fractional actual flows and tax attribution visible', () => {
  const plan = { ...inputs, postFireIncomes: [{ ...item, annualAmount: .2, taxable: true }], postFireExpenses: [{ ...item, annualAmount: .1 }] }
  const result = project(plan)
  const point = incomeChartData(result).find(row => row.age === 60)!
  expect(point.postFireIncome).toBeGreaterThan(0)
  expect(point.postFireExpense).toBeLessThan(0)
  render(<><IncomeChart result={result} fireAge={55} /><TaxChart result={result} inputs={plan} /></>)
  expect(document.querySelectorAll('[data-series="postFireIncome"]')).toHaveLength(2)
  expect(document.querySelector('[data-series="postFireExpense"]')).toBeTruthy()
})

it('offers E the captured first year and stable item row destination', async () => {
  await setLanguage('en')
  const plan = { ...inputs, postFireIncomes: [item] }
  const open = vi.fn()
  render(<PostFireCashFlowsCard result={project(plan)} inputs={plan} onOpenAnnual={open} />)
  screen.getByRole('button', { name: 'View Contract in annual details' }).click()
  expect(open).toHaveBeenCalledWith({ year: 2045, rowId: 'postFireIncome.contract' })
})

it('preserves Barista income beside both new legacy table columns', async () => {
  await setLanguage('en')
  const plan = { ...inputs, currentAge: 60, fireAge: 60, lifeExpectancy: 60, postFireIncomes: [{ ...item, schedule: { mode: 'list' as const, ages: [60] } }],
    postFireExpenses: [{ ...item, annualAmount: 800, schedule: { mode: 'list' as const, ages: [60] } }],
    extraIncome: { annual: 2000, fromAge: 60, toAge: 60 } }
  const result = project(plan)
  render(<YearTable result={result} inputs={plan} />)
  const table = screen.getByRole('table', { hidden: true })
  const headers = [...table.querySelectorAll('thead th')].map(cell => cell.textContent)
  const extra = headers.indexOf('Side income')
  expect(headers.slice(extra, extra + 3)).toEqual(['Side income', 'Extra income after FIRE', 'Extra expenses after FIRE'])
  const cells = table.querySelectorAll('tbody tr:first-child td')
  expect(cells[extra].textContent).toContain('2,000')
  expect(cells[extra + 1].textContent).toContain('6,000')
  expect(cells[extra + 2].textContent).toContain('800')
})
