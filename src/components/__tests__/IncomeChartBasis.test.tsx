// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_INPUTS, useStore } from '../../store'
import { runProjection, type Inputs } from '../../engine'
import { IncomeChart } from '../IncomeChart'
import { ProjectionChart } from '../ProjectionChart'
import { setLanguage } from '../../i18n'
vi.mock('recharts', async importOriginal => ({ ...await importOriginal<typeof import('recharts')>(), ResponsiveContainer: () => null }))

afterEach(() => { cleanup(); useStore.getState().setDisplayMode('real') })
const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 65, inflation: .021,
  annualSavings: 0, partner: null, retirementSpending: 50000, balances: { tfsa: 1e6, rrsp: 0, nonReg: 0 }, postFireIncomes: [], postFireExpenses: [] }

it('updates only the income chart local basis without altering the store or sibling charts', async () => {
  await setLanguage('en')
  const result = runProjection(inputs)
  render(
    <>
      <ProjectionChart result={result} fireAge={55} pensionAge={65} basis={{ inflation: .021, currentAge: 41 }} />
      <IncomeChart result={result} fireAge={55} basis={{ inflation: .021, currentAge: 41 }} />
    </>,
  )
  const balancesGroup = screen.getByTestId('balances-chart-basis')
  const incomeGroup = screen.getByTestId('income-chart-basis')
  const balancesCard = balancesGroup.closest('.chart-card')!
  const incomeCard = incomeGroup.closest('.chart-card')!
  const today = within(incomeGroup).getByRole('button', { name: "Today's dollars" })
  const nominal = within(incomeGroup).getByRole('button', { name: 'With inflation' })

  expect(incomeGroup.getAttribute('aria-label')).toBe('Amount display for Retirement income by source')
  expect(today.getAttribute('aria-pressed')).toBe('true')
  expect(incomeCard.querySelector('.chart-currency')?.textContent).toContain("today's dollars")
  expect(balancesCard.querySelector('.chart-currency')?.textContent).toContain("today's dollars")

  await userEvent.click(nominal)
  expect(useStore.getState().displayMode).toBe('real')
  expect(nominal.getAttribute('aria-pressed')).toBe('true')
  expect(incomeCard.querySelector('.chart-currency')?.textContent).toContain('2.1% annual inflation')

  expect(within(balancesGroup).getByRole('button', { name: "Today's dollars" }).getAttribute('aria-pressed')).toBe('true')
  expect(balancesCard.querySelector('.chart-currency')?.textContent).toContain("today's dollars")
})

it('states the configured inflation rate in the reader locale when switched locally', async () => {
  await setLanguage('fr')
  render(<IncomeChart result={runProjection(inputs)} fireAge={55} basis={{ inflation: .0725, currentAge: 41 }} />)
  await userEvent.click(within(screen.getByTestId('income-chart-basis')).getByRole('button', { name: 'Avec inflation' }))
  expect(document.querySelector('.chart-currency')?.textContent?.replace(/\s/g, ' ')).toContain('7,25 % par an')
})
