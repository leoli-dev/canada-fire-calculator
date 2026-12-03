// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_INPUTS, useStore } from '../../store'
import { runProjection, type Inputs } from '../../engine'
import { IncomeChart } from '../IncomeChart'
import { setLanguage } from '../../i18n'
vi.mock('recharts', async importOriginal => ({ ...await importOriginal<typeof import('recharts')>(), ResponsiveContainer: () => null }))

afterEach(() => { cleanup(); useStore.getState().setDisplayMode('real') })
const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 65, inflation: .021,
  annualSavings: 0, partner: null, retirementSpending: 50000, balances: { tfsa: 1e6, rrsp: 0, nonReg: 0 }, postFireIncomes: [], postFireExpenses: [] }

it('switches the shared money basis from the income chart heading', async () => {
  await setLanguage('en')
  render(<IncomeChart result={runProjection(inputs)} fireAge={55} basis={{ inflation: .021, currentAge: 41 }} />)
  const group = screen.getByTestId('income-chart-basis')
  const today = screen.getByRole('button', { name: "Today's dollars" })
  const nominal = screen.getByRole('button', { name: 'With inflation' })
  expect(group.getAttribute('aria-label')).toBe('Amount display for Retirement income by source')
  expect(today.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.chart-currency')?.textContent).toContain("today's dollars")

  await userEvent.click(nominal)
  expect(useStore.getState().displayMode).toBe('nominal')
  expect(nominal.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.chart-currency')?.textContent).toContain('2.1% annual inflation')
})

it('states the configured inflation rate in the reader locale', async () => {
  await setLanguage('fr')
  useStore.getState().setDisplayMode('nominal')
  render(<IncomeChart result={runProjection(inputs)} fireAge={55} basis={{ inflation: .0725, currentAge: 41 }} />)
  expect(document.querySelector('.chart-currency')?.textContent?.replace(/\s/g, ' ')).toContain('7,25 % par an')
})
