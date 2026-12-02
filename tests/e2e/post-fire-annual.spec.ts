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

for (const locale of [
  { language:'en', name:'Coverage and limitations', reason:'The canonical ledger does not support extra cash flows after FIRE yet.' },
  { language:'fr', name:'Couverture et limites', reason:'Le registre canonique ne prend pas encore en charge les flux après FIRE.' },
  { language:'zh', name:'覆盖范围及限制', reason:'规范账本暂不支持 FIRE 后额外收支。' },
]) test(`34: Advanced refusal appears in named Coverage in ${locale.language}`, async ({ page },info) => {
  await seed(page, locale.language)
  const refusal = await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts')
    const state = useStore.getState()
    const { refreshCanonicalFromLegacy } = await import('/src/engine/migration.ts')
    const canonical = refreshCanonicalFromLegacy(null,state.inputs)
    canonical.deterministicProjection = { mode:'canonical', provenance:{origin:'user',sourceYear:2026},spending:{
      workingSpending:{status:'known',value:0},retirementSpending:{status:'known',value:50000} } }
    useStore.setState({canonical})
    const {selectDeterministicResult}=await import('/src/deterministicResult.ts')
    return selectDeterministicResult(state.inputs,canonical,{nonRegAbsent:false})
  })
  expect(refusal).toMatchObject({route:'canonical',status:'blocked',coverage:null,
    issues:[{code:'unsupported',detail:'post-fire-cash-flows-not-wired'}]})
  const coverage = page.getByTestId('canonical-coverage')
  await expect(coverage).toHaveAccessibleName(locale.name)
  await coverage.locator('summary').click()
  await expect(coverage).toContainText(locale.reason)
  await expect(coverage.getByText(locale.reason,{exact:true})).toBeVisible()
  await expect(page.getByTestId('canonical-results').getByRole('alert')).toContainText(locale.reason)
  await expect(page.getByTestId('canonical-coverage-table')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Annual financial details',includeHidden:true})).toHaveCount(0)
  await page.screenshot({path:info.outputPath(`stopped-coverage-${locale.language}.png`),animations:'disabled'})
})

test('accepted imported IDs and 58-character French names retain readable money, headers and inspection focus', async ({page}, info) => {
  await seed(page,'fr',true)
  const name = 'W'.repeat(58)
  await page.evaluate(async name => {
    const {useStore} = await import('/src/store.ts')
    const {assertLegacyInputs} = await import('/src/engine/modelValidation.ts')
    const {validateInputs} = await import('/src/engine/validate.ts')
    const state = useStore.getState()
    const item = state.inputs.postFireIncomes![0]
    const inputs = {...state.inputs,postFireIncomes:[
      {...item,id:'valid legacy.change.property-sale',name},
      {...item,id:'valid-legacy.change.property-sale',name:'Distinct imported ID'},
    ]}
    assertLegacyInputs(inputs)
    if (validateInputs(inputs).some(issue => issue.field.startsWith('postFire'))) throw Error('Rejected regression fixture')
    state.set(inputs)
  },name)
  const timeline = page.locator('.post-fire-timeline-row.income').first().getByRole('button')
  await (await prepareProfessionalTarget(timeline)).focus()
  await page.keyboard.press('Enter')
  const dialog = page.locator('.annual-sheet-dialog')
  const detail = dialog.locator('.annual-sheet-detail:visible')
  await expect(detail).toBeFocused()
  await expect(detail.getByRole('heading')).toContainText(name)
  await expect(detail.getByRole('heading')).toContainText('6 000,25')
  await expect(detail.locator('dt').filter({hasText:/^Moment$/}).locator('+ dd')).toHaveText('En cours d’année')
  for (const element of [detail,detail.getByRole('heading')]) {
    expect(await element.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  }
  await page.screenshot({path:info.outputPath('long-fr-detail.png'),animations:'disabled'})
  if (info.project.name.startsWith('mobile')) {
    await page.keyboard.press('Escape')
    const yearRow = dialog.locator('.annual-year-row').filter({hasText:name})
    await expect(yearRow).toBeFocused()
    await expect(yearRow).toContainText('6 000,25')
    expect(await yearRow.evaluate(node => {
      const label=node.firstElementChild!, amount=node.lastElementChild!
      return label.scrollWidth <= label.clientWidth + 1 && label.getBoundingClientRect().right <= amount.getBoundingClientRect().left
    })).toBe(true)
    await page.screenshot({path:info.outputPath('long-fr-year.png'),animations:'disabled'})
    await dialog.locator('.annual-sheet-view button').last().click()
  } else await detail.getByRole('button').click()
  const header = dialog.getByRole('rowheader',{name:new RegExp(name)})
  const inspect = header.getByRole('button')
  await inspect.click()
  await expect(detail).toBeFocused()
  const associations = await dialog.locator('td[headers]').evaluateAll(cells => cells.every(cell => {
    const tokens=cell.getAttribute('headers')!.split(/\s+/)
    return tokens.length===2 && tokens.every(token => document.querySelectorAll(`[id="${token}"]`).length===1)
      && document.getElementById(tokens[0])===cell.parentElement!.querySelector('th')
  }))
  expect(associations).toBe(true)
  if (info.project.name.startsWith('mobile')) await page.keyboard.press('Escape')
  else await detail.getByRole('button').click()
  await expect(inspect).toBeFocused()
  await page.screenshot({path:info.outputPath('long-fr-table-return.png'),animations:'disabled'})
  await page.keyboard.press('Escape')
  await expect(timeline).toBeFocused()
})

test('global expense shortcut skips scheduled zero while item timeline retains its exact zero metadata', async ({page},info) => {
  await seed(page)
  await page.evaluate(async () => {
    const {useStore}=await import('/src/store.ts')
    const state=useStore.getState(), item=state.inputs.postFireExpenses![0]
    state.set({postFireExpenses:[{...item,id:'zero',name:'Early zero',annualAmount:0},
      {...item,id:'positive',schedule:{mode:'list',ages:[57]}}]})
  })
  const zeroTimeline=page.locator('.post-fire-timeline-row.expense').filter({hasText:'Early zero'}).getByRole('button')
  await (await prepareProfessionalTarget(zeroTimeline)).click()
  const dialog=page.locator('.annual-sheet-dialog'), detail=dialog.locator('.annual-sheet-detail:visible')
  await expect(detail.getByRole('heading')).toContainText('0.00')
  await expect(detail).toContainText('Occurrence 1 of 10')
  await detail.getByRole('button',{name:'Hide details'}).click()
  await expect(dialog.getByRole('button',{name:'First extra expense (2040)'})).toHaveCount(0)
  await dialog.getByRole('button',{name:'First extra expense (2042)'}).click()
  await expect(dialog.getByRole('combobox',{name:'Jump to year'})).toHaveValue('2042')
  await page.screenshot({path:info.outputPath('first-positive-expense.png'),animations:'disabled'})
  await page.keyboard.press('Escape')
  await page.evaluate(async () => {
    const {useStore}=await import('/src/store.ts')
    const state=useStore.getState()
    state.set({postFireExpenses:state.inputs.postFireExpenses!.map(item=>({...item,annualAmount:0}))})
  })
  await (await prepareProfessionalTarget(zeroTimeline)).click()
  await detail.getByRole('button',{name:'Hide details'}).click()
  await expect(dialog.getByRole('button',{name:/First extra expense/})).toHaveCount(0)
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
