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

test('the French toggle fits inside the chart heading', async ({ page }) => {
  await page.goto('/')
  await chooseMode(page, 'professional')
  await chooseLanguage(page, 'FR')
  await showProfessionalResults(page)
  const heading = page.locator('.chart-heading', { has: page.getByTestId('income-chart-basis') })
  await heading.scrollIntoViewIfNeeded()
  const box = await heading.evaluate(element => {
    const control = element.querySelector('.chart-basis')!.getBoundingClientRect()
    const own = element.getBoundingClientRect()
    return { left: control.left - own.left, right: own.right - control.right, overflow: element.scrollWidth - element.clientWidth }
  })
  expect(box.left).toBeGreaterThanOrEqual(0)
  expect(box.right).toBeGreaterThanOrEqual(0)
  expect(box.overflow).toBeLessThanOrEqual(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
