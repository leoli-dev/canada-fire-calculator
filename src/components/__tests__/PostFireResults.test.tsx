// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { DEFAULT_INPUTS, DEFAULT_PARTNER } from '../../store'
import { runProjection, type Inputs, type PostFireIncome } from '../../engine'
import { incomeChartData, postFireDisplayAmount, postFireTimeline } from '../../postFireResults'
import { PostFireCashFlowsCard } from '../PostFireCashFlowsCard'
import { IncomeChart } from '../IncomeChart'
const BASIS = { inflation: .021, currentAge: 41 }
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
  render(<><PostFireCashFlowsCard result={result} inputs={plan} /><IncomeChart result={result} fireAge={55} basis={BASIS} /></>)
  expect(screen.getByRole('table', { hidden: true }).textContent).toContain('60, 64')
  expect(document.querySelectorAll('.post-fire-timeline-marker')).toHaveLength(2)
  expect(document.querySelector('[data-series="postFireIncome"]')).toBeNull()
})

it('keeps fractional actual flows and positive tax attribution visible', () => {
  const plan = { ...inputs, pension: { annualAmount: 120000, startAge: 55, indexation: 1, bridgeAnnual: 0 }, postFireIncomes: [{ ...item, annualAmount: .2, taxable: true }], postFireExpenses: [{ ...item, annualAmount: .1 }] }
  const result = project(plan)
  const point = incomeChartData(result).find(row => row.age === 60)!
  expect(point.postFireIncome).toBeGreaterThan(0)
  expect(point.postFireExpense).toBeLessThan(0)
  render(<><IncomeChart result={result} fireAge={55} basis={BASIS} /><TaxChart result={result} inputs={plan} /></>)
  expect(document.querySelectorAll('[data-series="postFireIncome"]')).toHaveLength(2)
  expect(document.querySelector('[data-series="postFireExpense"]')).toBeTruthy()
})

it('does not advertise a tax area for a taxable payment covered by credits', () => {
  const plan = { ...inputs, postFireIncomes: [{ ...item, annualAmount: .35, taxable: true }] }
  const result = project(plan)
  expect(result.rows.some(row => row.taxableBySource.postFireIncome > 0)).toBe(true)
  expect(result.rows.every(row => row.taxBySource.postFireIncome === 0)).toBe(true)
  render(<TaxChart result={result} inputs={plan} />)
  expect(document.querySelector('[data-series="postFireIncome"]')).toBeNull()
})

it('keeps cents in fractional timeline totals and whole dollars compact', async () => {
  await setLanguage('en')
  const plan = { ...inputs, inflation: 0, postFireIncomes: [{ ...item, annualAmount: .25 }], postFireExpenses: [{ ...item, annualAmount: 1000 }] }
  render(<PostFireCashFlowsCard result={project(plan)} inputs={plan} />)
  const table = screen.getByRole('table', { hidden: true })
  expect(table.textContent).toContain('CA$0.50')
  expect(table.textContent).toContain('CA$2,000')
  expect(table.textContent).not.toContain('2,000.00')
})

it('retains the engine household year and the owner age for partner timeline marks', async () => {
  await setLanguage('en')
  const plan = { ...inputs, partner: { ...DEFAULT_PARTNER, currentAge: 38 },
    postFireIncomes: [{ ...item, owner: 'partner' as const, schedule: { mode: 'list' as const, ages: [57, 61] } }] }
  const result = project(plan)
  const timeline = postFireTimeline(result, plan)[0]
  expect(timeline.occurrences.map(value => value.age)).toEqual([60, 64])
  render(<PostFireCashFlowsCard result={result} inputs={plan} />)
  expect(document.querySelectorAll('.post-fire-timeline-marker')).toHaveLength(2)
  expect(screen.getByRole('table', { hidden: true }).textContent).toContain('57, 61')
})

it.each([
  ['en', 1, '1 item', '1 time ·', 'in 1 year.'],
  ['en', 2, '2 items', '2 times ·', 'in 2 years.'],
  ['fr', 1, '1 élément', '1 fois ·', 'pendant 1 année.'],
  ['fr', 2, '2 éléments', '2 fois ·', 'pendant 2 années.'],
  ['zh', 1, '共 1 笔', '1 次 ·', '共 1 年。'],
  ['zh', 2, '共 2 笔', '2 次 ·', '共 2 年。'],
] as const)('localizes new D counts in %s with %i occurrences', async (language, count, heading, total, summary) => {
  await setLanguage(language)
  const plan = { ...inputs, postFireIncomes: Array.from({ length: count }, (_, index) => ({ ...item, id: `count${index}`,
    schedule: { mode: 'list' as const, ages: count === 1 ? [60] : [60, 64] } })) }
  const result = project(plan)
  const { container } = render(<><PostFireCashFlowsCard result={result} inputs={plan} /><IncomeChart result={result} fireAge={55} basis={BASIS} /></>)
  expect(container.querySelector('.post-fire-results .chart-heading > span')?.textContent).toBe(heading)
  expect(container.querySelector('.post-fire-timeline-total')?.textContent).toContain(total)
  expect(container.textContent).toContain(summary)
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
