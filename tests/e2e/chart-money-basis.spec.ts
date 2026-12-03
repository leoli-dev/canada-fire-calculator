import { expect, test, type Locator } from '@playwright/test'
import { chooseLanguage, chooseMode } from './fixtures/app-bar'
import { showProfessionalResults } from './fixtures/professional'

const topTick = (card: Locator) => card.locator('.recharts-yAxis .recharts-cartesian-axis-tick-value').last().textContent()

test('the income chart basis toggle drives the shared money basis without moving the results pane', async ({ page }, info) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await showProfessionalResults(page)
  const card = page.locator('.chart-card', { has: page.getByTestId('income-chart-basis') })
  const toggle = card.getByTestId('income-chart-basis')
  const nominal = toggle.getByRole('button', { name: 'With inflation', exact: true })
  await card.scrollIntoViewIfNeeded()
  await expect(card.locator('.recharts-yAxis')).toBeVisible()
  const realTop = await topTick(card)
  const before = await page.locator('#results').evaluate(element => element.scrollTop)

  await nominal.click()
  await expect(nominal).toHaveAttribute('aria-pressed', 'true')
  await expect(card.locator('.chart-currency')).toContainText('annual inflation')
  await expect.poll(() => topTick(card)).not.toBe(realTop)
  if (info.project.name === 'desktop') {
    // The app bar switch shows the same basis, and the reader stays at the chart.
    await expect(page.locator('.app-display-basis').getByRole('button', { name: 'Nominal', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(Math.abs(await page.locator('#results').evaluate(element => element.scrollTop) - before)).toBeLessThanOrEqual(2)
    await expect(nominal).toBeInViewport()
  }

  await toggle.getByRole('button', { name: "Today's dollars", exact: true }).press('Enter')
  await expect.poll(() => topTick(card)).toBe(realTop)
})

test('the balances chart has the same toggle and keeps both charts on one basis', async ({ page }) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await showProfessionalResults(page)
  const balances = page.locator('.chart-card', { has: page.getByTestId('balances-chart-basis') })
  const income = page.locator('.chart-card', { has: page.getByTestId('income-chart-basis') })
  await balances.scrollIntoViewIfNeeded()
  await expect(balances.locator('.recharts-yAxis')).toBeVisible()
  const realTop = await topTick(balances)
  await expect(balances.locator('.chart-currency')).toContainText("today's dollars")

  await balances.getByRole('button', { name: 'With inflation', exact: true }).click()
  await expect.poll(() => topTick(balances)).not.toBe(realTop)
  await expect(balances.locator('.chart-currency')).toContainText('annual inflation')
  await expect(income.getByRole('button', { name: 'With inflation', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(income.locator('.chart-currency')).toContainText('annual inflation')
  // The basis is stated inside each card; no loose note sits between the cards.
  await expect(page.locator('.nominal-note')).toHaveCount(0)
})

test('the tax chart toggle rescales it, and Monte Carlo states the basis it plots', async ({ page }) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await showProfessionalResults(page)
  const tax = page.locator('.chart-card', { has: page.getByTestId('tax-chart-basis') })
  await tax.scrollIntoViewIfNeeded()
  await expect(tax.getByTestId('tax-chart-basis')).toHaveAttribute('aria-label', 'Amount display for Tax composition by source')
  await expect(tax.locator('.recharts-yAxis')).toBeVisible()
  const realTop = await topTick(tax)
  await tax.getByRole('button', { name: 'With inflation', exact: true }).click()
  await expect.poll(() => topTick(tax)).not.toBe(realTop)
  await expect(tax.locator('.chart-currency')).toContainText('annual inflation')

  const mc = page.locator('.chart-card', { has: page.getByRole('heading', { name: 'Monte Carlo', exact: false }) })
  await mc.scrollIntoViewIfNeeded()
  await mc.getByRole('button', { name: /Run/ }).click()
  await expect(mc.getByTestId('mc-basis-note')).toContainText('annual inflation', { timeout: 30_000 })
  await tax.getByRole('button', { name: "Today's dollars", exact: true }).click()
  await expect(mc.getByTestId('mc-basis-note')).toContainText("today's dollars")
})

test('the French toggle fits inside the chart heading', async ({ page }) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await chooseLanguage(page, 'FR')
  await showProfessionalResults(page)
  for (const testId of ['balances-chart-basis', 'income-chart-basis', 'tax-chart-basis']) {
  const heading = page.locator('.chart-heading', { has: page.getByTestId(testId) })
  await heading.scrollIntoViewIfNeeded()
  const box = await heading.evaluate(element => {
    const control = element.querySelector('.chart-basis')!.getBoundingClientRect()
    const own = element.getBoundingClientRect()
    return { left: control.left - own.left, right: own.right - control.right, overflow: element.scrollWidth - element.clientWidth }
  })
  expect(box.left).toBeGreaterThanOrEqual(0)
  expect(box.right).toBeGreaterThanOrEqual(0)
  expect(box.overflow).toBeLessThanOrEqual(0)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
