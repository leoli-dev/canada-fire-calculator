import { expect, test, type Locator } from '@playwright/test'
import { chooseLanguage, chooseMode } from './fixtures/app-bar'
import { showProfessionalResults } from './fixtures/professional'

const topTick = (card: Locator) => card.locator('.recharts-yAxis .recharts-cartesian-axis-tick-value').last().textContent()

test('each chart basis toggle only rescales its own card without changing sibling charts or app bar', async ({ page }, info) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await showProfessionalResults(page)
  await expect(page.locator('.app-display-basis')).toHaveCount(0)

  const balances = page.locator('.chart-card', { has: page.getByTestId('balances-chart-basis') })
  const income = page.locator('.chart-card', { has: page.getByTestId('income-chart-basis') })
  const tax = page.locator('.chart-card', { has: page.getByTestId('tax-chart-basis') })

  await balances.scrollIntoViewIfNeeded()
  await expect(balances.locator('.recharts-yAxis')).toBeVisible()
  const balancesRealTop = await topTick(balances)

  await tax.scrollIntoViewIfNeeded()
  await expect(tax.locator('.recharts-yAxis')).toBeVisible()
  const taxRealTop = await topTick(tax)

  const incomeToggle = income.getByTestId('income-chart-basis')
  const incomeNominal = incomeToggle.getByRole('button', { name: 'With inflation', exact: true })
  await incomeNominal.scrollIntoViewIfNeeded()
  await expect(income.locator('.recharts-yAxis')).toBeVisible()
  const incomeRealTop = await topTick(income)
  const before = await page.locator('#results').evaluate(element => element.scrollTop)

  await incomeNominal.click()
  await expect(incomeNominal).toHaveAttribute('aria-pressed', 'true')
  await expect(income.locator('.chart-currency')).toContainText('annual inflation')
  await expect.poll(() => topTick(income)).not.toBe(incomeRealTop)
  if (info.project.name === 'desktop') {
    expect(Math.abs(await page.locator('#results').evaluate(element => element.scrollTop) - before)).toBeLessThanOrEqual(2)
    await expect(incomeNominal).toBeInViewport()
  }

  // Sibling charts stay in Today's dollars with unchanged Y-axis ticks.
  await expect(balances.getByTestId('balances-chart-basis').getByRole('button', { name: "Today's dollars", exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(balances.locator('.chart-currency')).toContainText("today's dollars")
  expect(await topTick(balances)).toBe(balancesRealTop)
  await expect(tax.getByTestId('tax-chart-basis').getByRole('button', { name: "Today's dollars", exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(tax.locator('.chart-currency')).toContainText("today's dollars")
  expect(await topTick(tax)).toBe(taxRealTop)

  await incomeToggle.getByRole('button', { name: "Today's dollars", exact: true }).press('Enter')
  await expect.poll(() => topTick(income)).toBe(incomeRealTop)
  await expect(page.locator('.nominal-note')).toHaveCount(0)
})

test('balances, tax, Monte Carlo, and annual sheet toggles rescale independently', async ({ page }, info) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await showProfessionalResults(page)

  const balances = page.locator('.chart-card', { has: page.getByTestId('balances-chart-basis') })
  const income = page.locator('.chart-card', { has: page.getByTestId('income-chart-basis') })
  const tax = page.locator('.chart-card', { has: page.getByTestId('tax-chart-basis') })
  const mc = page.locator('.chart-card', { has: page.getByRole('heading', { name: 'Monte Carlo', exact: false }) })

  // ProjectionChart toggles independently from IncomeChart.
  await balances.scrollIntoViewIfNeeded()
  await expect(balances.locator('.recharts-yAxis')).toBeVisible()
  const balancesRealTop = await topTick(balances)
  await balances.getByTestId('balances-chart-basis').getByRole('button', { name: 'With inflation', exact: true }).click()
  await expect.poll(() => topTick(balances)).not.toBe(balancesRealTop)
  await expect(balances.locator('.chart-currency')).toContainText('annual inflation')
  await expect(income.getByTestId('income-chart-basis').getByRole('button', { name: "Today's dollars", exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(income.locator('.chart-currency')).toContainText("today's dollars")

  // TaxChart toggles independently.
  await tax.scrollIntoViewIfNeeded()
  await expect(tax.getByTestId('tax-chart-basis')).toHaveAttribute('aria-label', 'Amount display for Tax composition by source')
  await expect(tax.locator('.recharts-yAxis')).toBeVisible()
  const taxRealTop = await topTick(tax)
  await tax.getByTestId('tax-chart-basis').getByRole('button', { name: 'With inflation', exact: true }).click()
  await expect.poll(() => topTick(tax)).not.toBe(taxRealTop)
  await expect(tax.locator('.chart-currency')).toContainText('annual inflation')

  // MonteCarloCard renders mc-chart-basis after Run and rescales independently.
  await mc.scrollIntoViewIfNeeded()
  await expect(mc.getByTestId('mc-chart-basis')).toHaveCount(0)
  await mc.getByRole('button', { name: /Run/ }).click()
  await expect(mc.getByTestId('mc-chart-basis')).toBeVisible({ timeout: 30_000 })
  await expect(mc.getByTestId('mc-basis-note')).toContainText("today's dollars")
  await expect(mc.locator('.recharts-yAxis')).toBeVisible()
  const mcRealTop = await topTick(mc)
  await mc.getByTestId('mc-chart-basis').getByRole('button', { name: 'With inflation', exact: true }).click()
  await expect(mc.getByTestId('mc-basis-note')).toContainText('annual inflation')
  await expect.poll(() => topTick(mc)).not.toBe(mcRealTop)

  // Resetting TaxChart does not alter Monte Carlo.
  await tax.scrollIntoViewIfNeeded()
  await tax.getByTestId('tax-chart-basis').getByRole('button', { name: "Today's dollars", exact: true }).click()
  await expect(tax.locator('.chart-currency')).toContainText("today's dollars")
  await expect(mc.getByTestId('mc-basis-note')).toContainText('annual inflation')

  // AnnualSheetDialog toggles locally without affecting external charts.
  await page.locator('#results-overview').scrollIntoViewIfNeeded()
  await page.locator('#results-overview').getByRole('button', { name: 'Annual financial details' }).click()
  const dialog = page.locator('.annual-sheet-dialog')
  await expect(dialog).toBeVisible()
  const sheetBasis = dialog.getByTestId('annual-sheet-basis')
  await expect(sheetBasis.getByRole('button', { name: "Today's dollars", exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('.annual-sheet-scope')).toContainText('Base-year CAD')
  const futureYear = await dialog.getByRole('combobox', { name: 'Jump to year' }).locator('option').nth(10).textContent()
  await dialog.getByRole('combobox', { name: 'Jump to year' }).selectOption(futureYear!)
  const cell = info.project.name === 'desktop'
    ? dialog.locator(`.annual-sheet-table td[headers$="-year-${futureYear}"]`).filter({ hasText: 'CA$' }).first()
    : dialog.locator('.annual-year-row .annual-year-value').filter({ hasText: 'CA$' }).first()
  const realCell = await cell.textContent()
  await sheetBasis.getByRole('button', { name: 'With inflation', exact: true }).click()
  await expect(sheetBasis.getByRole('button', { name: 'With inflation', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('.annual-sheet-scope')).toContainText('Nominal CAD')
  await expect.poll(() => cell.textContent()).not.toBe(realCell)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(income.locator('.chart-currency')).toContainText("today's dollars")
  await expect(tax.locator('.chart-currency')).toContainText("today's dollars")
})

test('persisted nominal displayMode never forces legacy charts or annual sheet out of today’s dollars', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    useStore.setState({ displayMode: 'nominal' })
  })
  await page.reload()
  await chooseMode(page, 'professional')
  await showProfessionalResults(page)

  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fire-inputs')!).state.displayMode)).toBe('nominal')

  for (const testId of ['balances-chart-basis', 'income-chart-basis', 'tax-chart-basis']) {
    const basis = page.getByTestId(testId)
    await basis.scrollIntoViewIfNeeded()
    await expect(basis.getByRole('button', { name: "Today's dollars", exact: true })).toHaveAttribute('aria-pressed', 'true')
  }

  await page.locator('#results-overview').scrollIntoViewIfNeeded()
  await page.locator('#results-overview').getByRole('button', { name: 'Annual financial details' }).click()
  const dialog = page.locator('.annual-sheet-dialog')
  await expect(dialog.getByTestId('annual-sheet-basis').getByRole('button', { name: "Today's dollars", exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('.annual-sheet-scope')).toContainText('Base-year CAD')
})

test('French 320px keeps every chart and dialog basis toggle inside its container without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/')
  await chooseMode(page, 'professional')
  await chooseLanguage(page, 'FR')
  await showProfessionalResults(page)

  const mc = page.locator('.chart-card', { has: page.getByRole('heading', { name: 'Monte-Carlo', exact: false }) })
  await mc.scrollIntoViewIfNeeded()
  await mc.getByRole('button', { name: /Lancer/ }).click()
  await expect(mc.getByTestId('mc-chart-basis')).toBeVisible({ timeout: 30_000 })

  for (const [containerSelector, testId] of [
    ['.chart-heading', 'balances-chart-basis'],
    ['.chart-heading', 'income-chart-basis'],
    ['.chart-heading', 'tax-chart-basis'],
    ['.card-head', 'mc-chart-basis'],
  ] as const) {
    const container = page.locator(containerSelector, { has: page.getByTestId(testId) })
    await container.scrollIntoViewIfNeeded()
    const box = await container.evaluate(element => {
      const control = element.querySelector('.chart-basis')!.getBoundingClientRect()
      const own = element.getBoundingClientRect()
      return { left: control.left - own.left, right: own.right - control.right, overflow: element.scrollWidth - element.clientWidth }
    })
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeGreaterThanOrEqual(0)
    expect(box.overflow).toBeLessThanOrEqual(0)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.locator('#results-overview').scrollIntoViewIfNeeded()
  await page.locator('#results-overview').getByRole('button', { name: 'Détails financiers annuels' }).click()
  const dialog = page.locator('.annual-sheet-dialog')
  await expect(dialog.getByTestId('annual-sheet-basis')).toBeVisible()
  const dialogBox = await dialog.locator('.annual-sheet-controls').evaluate(element => {
    const control = element.querySelector('.chart-basis')!.getBoundingClientRect()
    const own = element.getBoundingClientRect()
    return {
      left: control.left - own.left,
      right: own.right - control.right,
      overflow: element.scrollWidth - element.clientWidth,
      viewportOverflow: document.documentElement.scrollWidth - innerWidth,
    }
  })
  expect(dialogBox.left).toBeGreaterThanOrEqual(0)
  expect(dialogBox.right).toBeGreaterThanOrEqual(0)
  expect(dialogBox.overflow).toBeLessThanOrEqual(0)
  expect(dialogBox.viewportOverflow).toBeLessThanOrEqual(0)
})

test('every chart places the basis toggle on the heading right edge and the legend on its own row below', async ({ page }, info) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await showProfessionalResults(page)

  for (const testId of ['balances-chart-basis', 'income-chart-basis', 'tax-chart-basis'] as const) {
    const card = page.locator('.chart-card', { has: page.getByTestId(testId) })
    await card.scrollIntoViewIfNeeded()
    const layout = await card.evaluate(element => {
      const heading = element.querySelector('.chart-heading')!.getBoundingClientRect()
      const basis = element.querySelector('.chart-basis')!.getBoundingClientRect()
      const legend = element.querySelector('.chart-legend')!.getBoundingClientRect()
      return {
        rightGap: heading.right - basis.right,
        legendBelowHeading: legend.top - heading.bottom,
        legendLeftGap: legend.left - heading.left,
      }
    })
    if (info.project.name === 'desktop') {
      expect(layout.rightGap).toBeLessThanOrEqual(2)
    }
    expect(layout.legendBelowHeading).toBeGreaterThanOrEqual(-1)
    expect(Math.abs(layout.legendLeftGap)).toBeLessThanOrEqual(2)
  }
})
