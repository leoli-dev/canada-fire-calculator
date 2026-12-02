import { expect, test, type Page } from '@playwright/test'
import { showProfessionalResults, prepareProfessionalTarget } from './fixtures/professional'

test.beforeEach(async ({ page }, info) => {
  if (info.project.name === 'desktop') await page.setViewportSize({ width:1280,height:800 })
})

async function seed(page: Page, language = 'en', cents = false) {
  await page.goto('/')
  await page.evaluate(async ({ language, cents }) => {
    localStorage.clear()
    const { DEFAULT_INPUTS, useStore } = await import('/src/store.ts')
    const { setLanguage } = await import('/src/i18n/index.ts')
    await setLanguage(language)
    const income = { id: 'shared.old', name: 'Sun Life survival benefit', owner: 'self' as const, annualAmount: cents ? 6000.25 : 6000,
      taxable: false, indexedToInflation: false, schedule: { mode: 'range' as const, fromAge: 60, toAge: 80, everyYears: 4 } }
    useStore.getState().set({ ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 90,
      partner: null, fhsa: null, lockedRetirement: null, postFireIncomes: [income,
        { ...income, id: 'rent', name: 'Parking rent', annualAmount: 3600, taxable: true, indexedToInflation: true,
          schedule: { mode: 'range', fromAge: 55, toAge: 75, everyYears: 1 } }],
      postFireExpenses: [{ ...income, name: 'SUN PAR premium', annualAmount: 8400,
        schedule: { mode: 'range', fromAge: 55, toAge: 64, everyYears: 1 } },
        { ...income, id: 'car', name: 'Car replacement', annualAmount: 30000, schedule: { mode: 'list', ages: [60,70,80] } }] })
    useStore.setState({ entryMode: 'professional', displayMode: 'nominal' })
  }, { language, cents })
  await showProfessionalResults(page)
}

test('31: collapsed details, recorded nominal amount, occurrence explanation and first expense jump', async ({ page }, info) => {
  await seed(page)
  const opener = page.locator('#results-overview').getByRole('button', { name: 'Annual financial details' })
  await (await prepareProfessionalTarget(opener)).click()
  const dialog = page.locator('.annual-sheet-dialog')
  const group = dialog.getByRole('button', { name: /Extra income after FIRE details/ }).filter({ visible: true })
  await expect(group).toHaveAttribute('aria-expanded', 'false')
  await group.click()
  await dialog.getByRole('combobox', { name: 'Jump to year' }).selectOption('2045')
  const inspect = dialog.getByRole('button', { name: /Inspect row: Sun Life survival benefit.*2045/ }).filter({ visible: true })
  await inspect.click()
  const detail = dialog.locator('.annual-sheet-detail').filter({ visible: true })
  await expect(detail).toContainText('Occurrence 1 of 6')
  await expect(detail).toContainText('Today’s money')
  await expect(detail.getByRole('heading')).toContainText('6,000.00')
  await page.screenshot({ path: info.outputPath('annual-nominal-details.png'), fullPage: false, animations: 'disabled' })
  await detail.getByRole('button', { name: 'Hide details' }).click()
  await dialog.getByRole('button', { name: 'First extra expense (2040)' }).click()
  await expect(dialog.getByRole('combobox', { name: 'Jump to year' })).toHaveValue('2040')
  await expect(dialog.getByRole('button', { name: /Extra expenses after FIRE details/ }).filter({ visible: true })).toHaveAttribute('aria-expanded','true')
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
})

for (const language of ['en','fr']) test(`timeline destination, cents, mobile focus return and overflow in ${language}`, async ({ page }, info) => {
  await seed(page, language, true)
  const timeline = page.locator('.post-fire-timeline-open').first()
  await (await prepareProfessionalTarget(timeline)).scrollIntoViewIfNeeded()
  const scroll = await page.locator('#results').evaluate(element => element.scrollTop)
  const hash = new URL(page.url()).hash
  await timeline.click()
  const dialog = page.locator('.annual-sheet-dialog')
  const detail = dialog.locator('.annual-sheet-detail').filter({ visible: true })
  await expect(detail).toContainText(language === 'en' ? 'Occurrence 1 of 6' : 'Versement 1 sur 6')
  await expect(detail.getByRole('heading')).toContainText(language === 'en' ? '6,000.25' : '6 000,25')
  await expect(detail).toBeFocused()
  expect(await detail.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: info.outputPath(`annual-${language}-timeline-detail.png`), fullPage: false, animations: 'disabled' })
  if (info.project.name.startsWith('mobile')) {
    await page.keyboard.press('Escape')
    const row = dialog.locator('.annual-year-row').filter({ hasText: 'Sun Life survival benefit' })
    await expect(row).toBeFocused()
    await expect(row).toBeInViewport()
    await expect(row).toContainText(language === 'en' ? '6,000.25' : '6 000,25')
    await page.screenshot({ path: info.outputPath(`annual-${language}-year-view.png`), fullPage: false, animations: 'disabled' })
  } else {
    await expect(dialog.locator('.annual-sheet-selected')).toBeInViewport()
    await expect(dialog.locator('.annual-sheet-selected')).toContainText(language === 'en' ? '6,000.25' : '6 000,25')
  }
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(timeline).toBeFocused()
  await expect(timeline).toBeInViewport()
  expect(await page.locator('#results').evaluate(element => element.scrollTop)).toBe(scroll)
  expect(new URL(page.url()).hash).toBe(hash)
})

test('34: Advanced refuses post-FIRE cash flows with the canonical coverage reason', async ({ page }) => {
  await seed(page)
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState()
    const { refreshCanonicalFromLegacy } = await import('/src/engine/migration.ts')
    const canonical = refreshCanonicalFromLegacy(null,state.inputs)
    canonical.deterministicProjection = { mode:'canonical', provenance:{origin:'user',sourceYear:2026},spending:{
      workingSpending:{status:'known',value:0},retirementSpending:{status:'known',value:50000} } }
    useStore.setState({canonical})
  })
  await expect(page.getByTestId('canonical-results')).toContainText('The canonical ledger does not support extra cash flows after FIRE yet.')
  await expect(page.getByTestId('canonical-coverage-table')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Annual financial details',includeHidden:true})).toHaveCount(0)
})

test('real display and restored Scenario A retain kind identity and zero partner occurrence schedules', async ({ page }, info) => {
  await seed(page)
  if (info.project.name.startsWith('mobile')) await page.setViewportSize({ width:390,height:844 })
  await page.evaluate(async () => {
    const { useStore, DEFAULT_PARTNER } = await import('/src/store.ts')
    const state = useStore.getState()
    const income = { ...state.inputs.postFireIncomes![0], owner:'partner' as const,
      annualAmount:0, schedule:{ mode:'list' as const, ages:[58,62] } }
    state.set({partner:{ ...DEFAULT_PARTNER,currentAge:39 },postFireIncomes:[income],postFireExpenses:[{...income,name:'Zero premium'}]})
    state.saveScenarioA()
    state.set({postFireIncomes:[],postFireExpenses:[]})
    state.restoreScenarioA()
    state.setDisplayMode('real')
  })
  await (await prepareProfessionalTarget(page.locator('.post-fire-timeline-open').last())).click()
  const dialog = page.locator('.annual-sheet-dialog')
  const detail = dialog.locator('.annual-sheet-detail').filter({visible:true})
  await expect(detail).toContainText('Zero premium')
  await expect(detail).toContainText('Occurrence 1 of 2')
  await expect(detail).toContainText('Age 58; primary age 60')
  await expect(detail).toContainText('Recorded value in today’s money')
  await detail.getByRole('button',{name:'Hide details'}).click()
  await dialog.getByRole('combobox',{name:'Jump to year'}).selectOption('2046')
  await dialog.getByRole('button',{name:/Inspect row: Zero premium.*2046/}).filter({visible:true}).click()
  await expect(detail).toContainText('No scheduled occurrence this year')
  await page.screenshot({path:info.outputPath('annual-real-zero-partner.png'),animations:'disabled'})
  if (info.project.name.startsWith('mobile')) await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState()
    state.set({partner:null, postFireExpenses:[],postFireIncomes:[{...state.inputs.postFireIncomes![0],owner:'self',annualAmount:6000,
      schedule:{mode:'range',fromAge:60,toAge:80,everyYears:4}}]})
  })
  await (await prepareProfessionalTarget(page.locator('.post-fire-timeline-open').first())).click()
  await expect(detail.getByRole('heading')).toContainText('4,042.61')
  await expect(detail).toContainText('≈ CA$6,000.00 ÷ 1.4842')
  await page.screenshot({path:info.outputPath('annual-real-390.png'),animations:'disabled'})
})
