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
  useStore.getState().setDisplayMode('real')
  render(<IncomeChart result={runProjection(inputs)} fireAge={55} inflation={.021} />)
  const group = screen.getByTestId('income-chart-basis')
  const today = screen.getByRole('button', { name: "Today's dollars" })
  const nominal = screen.getByRole('button', { name: 'With inflation' })
  expect(group.getAttribute('aria-label')).toBe('Amount display')
  expect(today.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.chart-currency')?.textContent).toContain("today's purchasing power")

  await userEvent.click(nominal)
  expect(useStore.getState().displayMode).toBe('nominal')
  expect(nominal.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.chart-currency')?.textContent).toContain('2.1% inflation')
})
