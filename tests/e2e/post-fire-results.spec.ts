import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { showProfessionalResults } from './fixtures/professional'

const evidence = '/tmp/prod-12-d-evidence'
async function seed(page: Page, guided = false) {
  await page.goto('/')
  await page.evaluate(async guided => {
    localStorage.clear()
    const { useStore, DEFAULT_INPUTS } = await import('/src/store.ts')
    const { QUESTION_CATALOG } = await import('/src/guided/questionCatalog.ts')
    const state = useStore.getState()
    const income = { id: 'survival', name: 'Sun Life survival benefit', owner: 'self' as const, annualAmount: 6000,
      taxable: false, indexedToInflation: false, schedule: { mode: 'range' as const, fromAge: 60, toAge: 80, everyYears: 4 } }
    state.set({ ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 90, partner: null,
      fhsa: null, lockedRetirement: null, postFireIncomes: guided ? [] : [income, { ...income, id: 'rent', name: 'Parking rent',
        annualAmount: 3600, indexedToInflation: true, taxable: true, schedule: { mode: 'range', fromAge: 55, toAge: 75, everyYears: 1 } }],
      postFireExpenses: [{ ...income, id: 'premium', name: 'SUN PAR premium', annualAmount: 8400,
        schedule: { mode: 'range', fromAge: 55, toAge: 64, everyYears: 1 } },
        { ...income, id: 'car', name: 'Car replacement', annualAmount: 30000, schedule: { mode: 'list', ages: [60, 70, 80] } }] })
    useStore.setState({ entryMode: guided ? 'guided' : 'professional', guidedView: 'questionnaire', draftByField: {}, questionAnswers: {}, answerMeta: {} })
    for (const page of QUESTION_CATALOG) {
      if (page.optional) continue
      state.markAnswers([...page.fieldBindings], 'confirmed'); state.setQuestionAnswer(page.id, 'no')
    }
    state.setQuestionAnswer('invest.mix', 'balanced'); state.setQuestionAnswer('invest.strategy', 'meltdownPaced')
    state.setQuestionAnswer('housing.other.rentals', 'no'); state.setQuestionAnswer('housing.other.debts', 'no')
    state.setBudgetChoice({ kind: 'migratedBasis', basis: 'legacy' })
    state.setBudgetChoice({ kind: 'debtIncluded', value: true }); state.setBudgetChoice({ kind: 'taxBenefitIncluded', value: true })
  }, guided)
  if (!guided) await showProfessionalResults(page)
}

async function incomePoint(page: Page, age = 60) {
  const chart = page.locator('#results-income .chart-card').first()
  await chart.locator('.recharts-wrapper').hover({ position: await chart.locator('.recharts-wrapper').evaluate((element, age) => {
    const axis = element.querySelector('.recharts-xAxis .recharts-cartesian-axis-line')!
    const bounds = element.getBoundingClientRect()
    const x1 = Number(axis.getAttribute('x1')), x2 = Number(axis.getAttribute('x2'))
    return { x: x1 + (age - 55) / 35 * (x2 - x1), y: Math.min(100, bounds.height / 2) }
  }, age) })
  return chart.locator('.chart-tooltip')
}

test('case 28: guided taxable and tax-free items retain main-result details when hidden and money mode changes', async ({ page }, info) => {
  await seed(page, true)
  await page.evaluate(() => { location.hash = '#/guided/income/income.postFire' })
  await page.getByRole('radio', { name: 'Yes', exact: true }).click()
  const first = page.locator('.post-fire-item').first()
  await first.getByRole('textbox', { name: 'Name', exact: true }).fill('Fixed tax-free benefit')
  await first.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('6000')
  await first.getByRole('checkbox', { name: 'Count as taxable income' }).uncheck()
  await first.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Add income', exact: true }).click()
  const second = page.locator('.post-fire-item').last()
  await second.getByRole('textbox', { name: 'Name', exact: true }).fill('Taxable rent')
  await second.getByRole('textbox', { name: 'Amount per year (nominal)', exact: true }).fill('3600')
  await second.getByRole('button', { name: 'Done', exact: true }).click()
  await page.evaluate(() => { location.hash = '#/guided/review' })
  await page.getByRole('button', { name: 'Generate my results', exact: true }).click()
  await page.locator('.results-navigation [href="#results-income"]').click()
  const chart = page.locator('#results-income .chart-card').first()
  await expect(chart.locator('[data-series="postFireIncome"]')).toBeVisible()
  await expect(chart.locator('[data-series="postFireExpense"]')).toBeVisible()
  const tooltip = await incomePoint(page)
  await expect(tooltip).toContainText('Fixed tax-free benefit')
  await expect(tooltip).toContainText('Taxable rent')
  const real = await tooltip.innerText()
  await chart.locator('[data-series="postFireIncome"]').click()
  await incomePoint(page)
  await expect.poll(() => tooltip.innerText()).toBe(real)
  await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().setDisplayMode('nominal') })
  await incomePoint(page)
  await expect(tooltip).toContainText('6,000')
  await expect(tooltip).toContainText('3,600')
  const nominal = await tooltip.innerText()
  expect(nominal).not.toBe(real)
  for (const button of await chart.locator('.chart-legend button').all()) if (await button.getAttribute('aria-pressed') === 'true') await button.click()
  await incomePoint(page)
  await expect.poll(() => tooltip.innerText()).toBe(nominal)
  await page.locator('.results-navigation [href="#results-tax"]').click()
  const tax = page.locator('#results-tax .chart-card').filter({ has: page.locator('.chart-legend') })
  const plot = tax.locator('.recharts-wrapper')
  await plot.hover({ position: { x: 120, y: 100 } })
  const before = await tax.locator('.chart-tooltip').innerText()
  expect(before).toContain('Extra income after FIRE')
  for (const button of await tax.locator('.chart-legend button').all()) await button.click()
  await plot.hover({ position: { x: 120, y: 100 } })
  await expect.poll(() => tax.locator('.chart-tooltip').innerText()).toBe(before)
  mkdirSync(evidence, { recursive: true })
  await page.screenshot({ path: `${evidence}/case28-${info.project.name}.png` })
})

test('reference results timeline, bar geometry, actual and nominal values, and narrow French', async ({ page }, info) => {
  await seed(page)
  await page.locator('.results-navigation [href="#results-income"]').click()
  await expect(page.locator('.post-fire-totals')).toContainText('95,503')
  await expect(page.locator('.post-fire-totals')).toContainText('107,262')
  const tooltip = await incomePoint(page)
  await expect(tooltip).toContainText('4,043')
  await page.waitForTimeout(1600) // Wait for the existing Recharts area entrance before reference screenshots.
  mkdirSync(evidence, { recursive: true })
  const geometry = await page.locator('#results-income .recharts-wrapper').evaluate(element => {
    const axis = element.querySelector('.recharts-xAxis .recharts-cartesian-axis-line')!
    const perYear = (Number(axis.getAttribute('x2')) - Number(axis.getAttribute('x1'))) / 35
    const bars = [...element.querySelectorAll('.recharts-bar-rectangle path')].map(bar => ({ x: Number(bar.getAttribute('x')), width: Number(bar.getAttribute('width')) }))
    return { perYear, bars: bars.filter(bar => bar.width > 0) }
  })
  expect(geometry.bars.length).toBeGreaterThan(0)
  for (const bar of geometry.bars) expect(bar.width / geometry.perYear).toBeCloseTo(.62, 1)
  expect(geometry.bars[1].x - geometry.bars[0].x).toBeCloseTo(geometry.perYear, 1)
  writeFileSync(`${evidence}/geometry-${info.project.name}.json`, JSON.stringify(geometry, null, 2))
  await page.locator('#results-income').screenshot({ path: `${evidence}/results-${info.project.name}-real-en.png` })
  await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().setDisplayMode('nominal') })
  await incomePoint(page)
  await expect(tooltip).toContainText('6,000')
  await page.locator('#results-income').screenshot({ path: `${evidence}/results-${info.project.name}-nominal-en.png` })
  await page.setViewportSize({ width: 320, height: 1400 })
  await page.evaluate(async () => { const { setLanguage } = await import('/src/i18n/index.ts'); await setLanguage('fr') })
  await showProfessionalResults(page)
  await page.locator('.results-navigation [href="#results-income"]').click()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await page.locator('.post-fire-results').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  const timeline = await page.locator('.post-fire-results').evaluate(element => {
    const track = element.querySelector('.post-fire-timeline-track')!.getBoundingClientRect()
    const axis = element.querySelector('.post-fire-timeline-axis > div')!.getBoundingClientRect()
    const marker = element.querySelector('.post-fire-timeline-marker')!.getBoundingClientRect()
    const pane = element.closest('#results')!
    pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top - 80
    return { trackLeft: track.left, axisLeft: axis.left, trackWidth: track.width, axisWidth: axis.width, markerWidth: marker.width,
      firstCenter: marker.left + marker.width / 2, expectedCenter: track.left + track.width * (8 + 5 / 35 * 584) / 600 }
  })
  expect(timeline.trackLeft).toBeCloseTo(timeline.axisLeft, 1)
  expect(timeline.trackWidth).toBeCloseTo(timeline.axisWidth, 1)
  expect(timeline.firstCenter).toBeCloseTo(timeline.expectedCenter, 1)
  expect(timeline.markerWidth).toBe(8)
  writeFileSync(`${evidence}/timeline-geometry-${info.project.name}.json`, JSON.stringify(timeline, null, 2))
  await page.locator('.post-fire-results').screenshot({ path: `${evidence}/timeline-320-fr-${info.project.name}.png` })
  if (info.project.name === 'desktop') {
    await page.setViewportSize({ width: 1280, height: 1100 })
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store.ts')
      const state = useStore.getState()
      useStore.setState({ entryMode: 'guided', guidedView: 'results', resultRevision: state.inputRevision, displayMode: 'real' })
      const { setLanguage } = await import('/src/i18n/index.ts'); await setLanguage('zh')
      location.hash = '#/guided/results'
    })
    await page.locator('.results-navigation [href="#results-income"]').click()
    await page.waitForTimeout(1600)
    await page.screenshot({ path: `${evidence}/results-reference-1280-zh.png` })
  }
})

test('one-year horizon keeps an expense bar centered at the actual year and a readable timeline', async ({ page }) => {
  await seed(page)
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState()
    state.set({ currentAge: 60, fireAge: 60, lifeExpectancy: 60, postFireIncomes: [], postFireExpenses: [{
      id: 'once', name: 'One payment', owner: 'self', annualAmount: 1000, schedule: { mode: 'list', ages: [60] } }] })
  })
  await page.locator('.results-navigation [href="#results-income"]').click()
  await expect(page.locator('#results-income .recharts-bar-rectangle path').first()).toBeVisible()
  const geometry = await page.locator('#results-income .recharts-wrapper').evaluate(element => {
    const axis = element.querySelector('.recharts-xAxis .recharts-cartesian-axis-line')!
    const x1 = Number(axis.getAttribute('x1')), x2 = Number(axis.getAttribute('x2'))
    const bar = element.querySelector('.recharts-bar-rectangle path')!
    return { width: Number(bar.getAttribute('width')), center: Number(bar.getAttribute('x')) + Number(bar.getAttribute('width')) / 2, x1, x2 }
  })
  expect(geometry.width / (geometry.x2 - geometry.x1)).toBeCloseTo(.62, 1)
  expect(Math.abs(geometry.center - (geometry.x1 + geometry.x2) / 2)).toBeLessThan(1)
})
