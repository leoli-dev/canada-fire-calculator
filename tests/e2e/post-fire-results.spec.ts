import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { showProfessionalResults } from './fixtures/professional'

const evidence = '/tmp/prod-12-d-fix-evidence'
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
    return { x: x1 + (age - 54.5) / 36 * (x2 - x1), y: Math.min(100, bounds.height / 2) }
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
  await expect(page.locator('.post-fire-totals')).toContainText('107,261.64')
  const tooltip = await incomePoint(page)
  await expect(tooltip).toContainText('4,042.61')
  await page.waitForTimeout(1600) // Wait for the existing Recharts area entrance before reference screenshots.
  mkdirSync(evidence, { recursive: true })
  const geometry = await page.locator('#results-income .recharts-wrapper').evaluate(element => {
    const axis = element.querySelector('.recharts-xAxis .recharts-cartesian-axis-line')!
    const perYear = (Number(axis.getAttribute('x2')) - Number(axis.getAttribute('x1'))) / 36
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

for (const years of [1, 2, 3, 36]) test(`endpoint expenses stay inside the plot at true ages across ${years} years`, async ({ page }, info) => {
  if (info.project.name === 'mobile-320') await page.setViewportSize({ width: 320, height: 1400 })
  await seed(page)
  const amounts = await page.evaluate(async years => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState(), last = 60 + years - 1
    state.set({ currentAge: 58, fireAge: 60, lifeExpectancy: last, postFireIncomes: [], postFireExpenses: [{
      id: 'ends', name: 'Endpoint expense', owner: 'self', annualAmount: 55000,
      schedule: { mode: 'list', ages: [...new Set([60, last])] } }] })
    const { runProjection } = await import('/src/engine/index.ts')
    const result = runProjection(useStore.getState().inputs)
    return result.rows.filter(row => row.phase !== 'accumulation').map(row => row.postFireExpense)
  }, years)
  await page.locator('.results-navigation [href="#results-income"]').click()
  const plot = page.locator('#results-income .recharts-wrapper')
  await expect(plot.locator('.recharts-bar-rectangle path').first()).toBeVisible()
  await page.waitForTimeout(1700)
  const geometry = await plot.evaluate(element => {
    const axis = element.querySelector('.recharts-xAxis .recharts-cartesian-axis-line')!
    const yAxis = element.querySelector('.recharts-yAxis .recharts-cartesian-axis-line')!
    const zero = [...element.querySelectorAll('.recharts-reference-line line')].find(line => line.getAttribute('y1') === line.getAttribute('y2'))!
    return { x1: Number(axis.getAttribute('x1')), x2: Number(axis.getAttribute('x2')),
      bottom: Number(yAxis.getAttribute('y2')), zero: Number(zero.getAttribute('y1')),
      bars: [...element.querySelectorAll('.recharts-bar-rectangle path')].map(bar => ({ x: Number(bar.getAttribute('x')), width: Number(bar.getAttribute('width')), y: Number(bar.getAttribute('y')), height: Number(bar.getAttribute('height')) })),
      ticks: [...element.querySelectorAll('.recharts-yAxis .recharts-cartesian-axis-tick')].map(tick => ({ y: Number(tick.querySelector('text')?.getAttribute('y')), text: tick.textContent })) }
  })
  const perYear = (geometry.x2 - geometry.x1) / years
  expect(geometry.bars).toHaveLength(years === 1 ? 1 : 2)
  for (const [index, bar] of geometry.bars.entries()) {
    const ageIndex = index === 0 ? 0 : years - 1
    expect(bar.x).toBeGreaterThanOrEqual(geometry.x1)
    expect(bar.x + bar.width).toBeLessThanOrEqual(geometry.x2)
    expect(bar.width / perYear).toBeCloseTo(.62, 5)
    expect(bar.x + bar.width / 2).toBeCloseTo(geometry.x1 + (ageIndex + .5) * perYear, 4)
    const age = 60 + ageIndex
    await plot.hover({ position: { x: geometry.x1 + (ageIndex + .5) * perYear, y: 80 } })
    await expect(plot.locator('.chart-tooltip > p').first()).toHaveText(String(age))
    await expect(plot.locator('.chart-tooltip')).toContainText('Endpoint expense')
  }
  const peak = Math.max(...amounts), expectedLower = Math.floor(-peak * 1.15 / 1000) * 1000
  const firstBar = geometry.bars[0]
  const pixelsPerDollar = Math.abs(firstBar.height) / amounts[0]
  const visibleLower = -(geometry.bottom - geometry.zero) / pixelsPerDollar
  expect(visibleLower).toBeCloseTo(expectedLower, 1)
  expect(Math.abs(visibleLower) / peak).toBeLessThan(1.18)
  expect(geometry.ticks.some(tick => tick.text?.includes('$0'))).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  mkdirSync(evidence, { recursive: true })
  writeFileSync(`${evidence}/endpoint-${years}-${info.project.name}.json`, JSON.stringify({ geometry, expectedLower, visibleLower, perYear }, null, 2))
  await page.mouse.move(0, 0)
  await page.locator('#results-income').screenshot({ path: `${evidence}/endpoint-${years}-${info.project.name}.png` })
})

for (const last of [61, 62, 86, 90]) test(`dense timeline keeps every occurrence separate with terminal age ${last}`, async ({ page }, info) => {
  await seed(page)
  await page.setViewportSize({ width: 320, height: 1000 })
  await page.evaluate(async last => {
    const { useStore } = await import('/src/store.ts')
    const { setLanguage } = await import('/src/i18n/index.ts')
    useStore.getState().set({ currentAge: 41, fireAge: 55, lifeExpectancy: last, postFireExpenses: [], postFireIncomes: [{
      id: 'annual', name: 'Location de place de stationnement', owner: 'self', annualAmount: 3600, taxable: true, indexedToInflation: false,
      schedule: { mode: 'range', fromAge: 55, toAge: last, everyYears: 1 } }] })
    await setLanguage('fr')
  }, last)
  await showProfessionalResults(page)
  await page.locator('.results-navigation [href="#results-income"]').click()
  const card = page.locator('.post-fire-results')
  await expect(card.locator('.post-fire-timeline-marker')).toHaveCount(last - 54)
  const geometry = await card.evaluate(element => {
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width } }
    return { markers: [...element.querySelectorAll('.post-fire-timeline-marker')].map(box),
      labels: [...element.querySelectorAll('.post-fire-timeline-axis span')].map(el => ({ ...box(el), text: el.textContent })),
      name: box(element.querySelector('.post-fire-timeline-name')!), total: box(element.querySelector('.post-fire-timeline-total')!),
      track: box(element.querySelector('.post-fire-timeline-track')!) }
  })
  for (let index = 1; index < geometry.markers.length; index++) expect(geometry.markers[index].left - geometry.markers[index - 1].right).toBeGreaterThan(1)
  const spacing = geometry.track.width * 584 / 600 / (last - 55)
  for (const marker of geometry.markers) expect(marker.width).toBeCloseTo(Math.min(8, spacing - 1.5), 1)
  for (let index = 1; index < geometry.labels.length; index++) expect(geometry.labels[index].left - geometry.labels[index - 1].right).toBeGreaterThan(3)
  expect(geometry.labels.at(-1)?.text).toBe(String(last))
  expect(geometry.total.top).toBeGreaterThanOrEqual(geometry.name.bottom)
  for (const [index, marker] of geometry.markers.entries()) expect(marker.left + marker.width / 2).toBeCloseTo(geometry.track.left + geometry.track.width * (8 + index / (last - 55) * 584) / 600, 1)
  await expect(card.getByRole('table', { includeHidden: true })).toContainText(Array.from({ length: last - 54 }, (_, i) => i + 55).join(', '))
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.waitForTimeout(1700)
  mkdirSync(evidence, { recursive: true })
  writeFileSync(`${evidence}/timeline-${last}-${info.project.name}.json`, JSON.stringify(geometry, null, 2))
  await card.screenshot({ path: `${evidence}/timeline-${last}-${info.project.name}.png` })
})

test('fractional item and allocated tax details keep cents; credits suppress only the actual tax area', async ({ page }, info) => {
  await seed(page)
  const expectedTax = await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    useStore.getState().set({ currentAge: 60, fireAge: 60, lifeExpectancy: 61, inflation: 0, postFireIncomes: [{ id: 'tiny', name: 'Fractional income', owner: 'self', annualAmount: .25, taxable: true, indexedToInflation: false, schedule: { mode: 'list', ages: [60] } }],
      postFireExpenses: [{ id: 'tiny', name: 'Fractional expense', owner: 'self', annualAmount: .35, schedule: { mode: 'list', ages: [60] } }], pension: { annualAmount: 120000, startAge: 60, indexation: 1, bridgeAnnual: 0 } })
    const { runProjection } = await import('/src/engine/index.ts')
    return runProjection(useStore.getState().inputs).rows[0].taxBySource.postFireIncome.toFixed(2)
  })
  await page.locator('.results-navigation [href="#results-income"]').click()
  const plot = page.locator('#results-income .recharts-wrapper')
  await plot.hover({ position: { x: 58 + (await plot.evaluate(el => el.clientWidth) - 66) * .25, y: 80 } })
  await expect(plot.locator('.chart-tooltip')).toContainText('CA$0.25')
  await expect(plot.locator('.chart-tooltip')).toContainText('CA$0.35')
  await expect(plot.locator('.chart-tooltip')).not.toContainText('120,000.00')
  await expect(page.locator('.post-fire-results')).toContainText('CA$0.25')
  await expect(page.locator('.post-fire-results')).toContainText('CA$0.35')
  await page.waitForTimeout(1700)
  mkdirSync(evidence, { recursive: true })
  writeFileSync(`${evidence}/fractional-income-${info.project.name}.txt`, await plot.locator('.chart-tooltip').innerText())
  await page.screenshot({ path: `${evidence}/fractional-income-${info.project.name}.png` })
  await page.locator('.results-navigation [href="#results-tax"]').click()
  const tax = page.locator('#results-tax .chart-card').filter({ has: page.locator('.chart-legend') })
  await expect(tax.locator('[data-series="postFireIncome"]')).toBeVisible()
  await tax.locator('.recharts-wrapper').hover({ position: { x: 58, y: 80 } })
  await expect(tax.locator('.chart-tooltip')).toContainText(`Tax CA$${expectedTax}`)
  await page.waitForTimeout(1700)
  writeFileSync(`${evidence}/fractional-tax-${info.project.name}.txt`, await tax.locator('.chart-tooltip').innerText())
  await page.screenshot({ path: `${evidence}/fractional-tax-${info.project.name}.png` })
  await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().set({ pension: null, retirementSpending: 5000, balances: { tfsa: 500000, rrsp: 0, nonReg: 0 } }) })
  await expect(tax.locator('[data-series="postFireIncome"]')).toHaveCount(0)
  await tax.locator('.recharts-wrapper').hover({ position: { x: 58, y: 80 } })
  const detail = tax.locator('.chart-tooltip p').filter({ hasText: 'Extra income after FIRE' })
  await expect(detail).toContainText('CA$0.25')
  await expect(detail).not.toContainText('→')
})

for (const [language, annualCopy, note] of [
  ['en', 'The detailed annual sheet and its export', 'may increase withdrawals'],
  ['fr', 'La feuille annuelle détaillée et son export', 'peuvent augmenter les retraits'],
  ['zh', '详细年度报表及其导出', '可能增加'],
]) test(`interim copy scopes the annual guard while the legacy table remains available in ${language}`, async ({ page }) => {
  await seed(page)
  await page.evaluate(async language => { const { setLanguage } = await import('/src/i18n/index.ts'); await setLanguage(language) }, language)
  await showProfessionalResults(page)
  await page.locator('.results-navigation [href="#results-overview"]').click()
  await expect(page.getByTestId('post-fire-pending-annual')).toContainText(annualCopy)
  await expect(page.locator('.annual-sheet-dialog')).toHaveCount(0)
  await expect(page.locator('.results-navigation button')).toHaveCount(0)
  await page.locator('.results-navigation [href="#results-income"]').click()
  await expect(page.locator('#results-income .hint').filter({ hasText: note })).toBeVisible()
  await expect(page.locator('.post-fire-timeline-open')).toHaveCount(0)
  await page.locator('.results-navigation [href="#results-tax"]').click()
  const disclosure = page.locator('#results-tax details').filter({ has: page.locator('.year-table') })
  await disclosure.locator('summary').click()
  await expect(disclosure.locator('.year-table')).toBeVisible()
})

test('expense-free charts retain the legacy age domain and zero floor', async ({ page }) => {
  await seed(page)
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    useStore.getState().set({ currentAge: 58, fireAge: 60, lifeExpectancy: 62, postFireIncomes: [], postFireExpenses: [] })
  })
  await page.locator('.results-navigation [href="#results-income"]').click()
  const chart = page.locator('#results-income .chart-card').first()
  const axes = await chart.evaluate(element => {
    const axis = element.querySelector('.recharts-xAxis .recharts-cartesian-axis-line')!
    const ticks = [...element.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick text')].map(text => ({ age: Number(text.textContent), x: Number(text.getAttribute('x')) }))
    const yTicks = [...element.querySelectorAll('.recharts-yAxis .recharts-cartesian-axis-tick text')].map(text => text.textContent)
    return { x1: Number(axis.getAttribute('x1')), x2: Number(axis.getAttribute('x2')), ticks, yTicks }
  })
  expect(axes.ticks[0]).toEqual({ age: 60, x: axes.x1 })
  expect(axes.ticks.at(-1)).toEqual({ age: 62, x: axes.x2 })
  expect(axes.yTicks[0]).toBe('$0')
  await expect(chart.locator('[data-series="postFireExpense"]')).toHaveCount(0)
  await expect(page.locator('.post-fire-results')).toHaveCount(0)
})
