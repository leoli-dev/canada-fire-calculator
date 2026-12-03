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
    useStore.setState({ entryMode: 'professional' })
  }, { language, cents })
  await showProfessionalResults(page)
}

async function expectVisibleFocus(target: import('@playwright/test').Locator) {
  await expect(target).toBeFocused()
  await expect(target).toBeInViewport()
  await expect.poll(() => target.evaluate(element => {
    const box = element.getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return hit === element || !!hit && element.contains(hit)
  })).toBe(true)
}

for (const language of ['en', 'fr']) for (const kind of ['income', 'expense']) for (const {startPhone, keepResults, width, phoneTable} of [
  {startPhone:false,keepResults:false,width:844,phoneTable:false}, {startPhone:false,keepResults:true,width:844,phoneTable:false},
  {startPhone:true,keepResults:true,width:844,phoneTable:false}, {startPhone:true,keepResults:true,width:1280,phoneTable:false},
  {startPhone:true,keepResults:true,width:844,phoneTable:true}, {startPhone:true,keepResults:true,width:1280,phoneTable:true},
]) {
  test(`timeline rotation returns visible row and opener in ${language}, ${kind}, start phone ${startPhone}, desktop ${width}, Results selected ${keepResults}, phone Table reinspection ${phoneTable}`, async ({page}, info) => {
    const phone = {width:390,height:844}, landscape = {width,height:width === 844 ? 390 : 800}
    const name = kind === 'income' ? 'Sun Life survival benefit' : 'SUN PAR premium'
    const year = kind === 'income' ? '2045' : '2040'
    await page.setViewportSize(startPhone ? phone : landscape)
    await seed(page, language, true)
    if (!startPhone && keepResults) {
      await page.setViewportSize(phone)
      await showProfessionalResults(page)
      await page.setViewportSize(landscape)
    }
    const timeline = page.locator(`.post-fire-timeline-row.${kind}`).first().getByRole('button')
    await timeline.scrollIntoViewIfNeeded()
    await timeline.focus()
    await page.keyboard.press('Enter')
    const dialog = page.locator('.annual-sheet-dialog')
    const detail = dialog.locator('.annual-sheet-detail:visible')
    await expect(detail).toBeFocused()
    if (phoneTable) {
      await page.keyboard.press('Escape')
      await dialog.getByRole('button', {name:language === 'en' ? 'Table' : 'Tableau',exact:true}).click()
      const inspect = dialog.getByRole('button', {name:new RegExp(`${name}.*${year}`)}).filter({visible:true})
      await inspect.focus()
      await page.keyboard.press('Enter')
      await expect(detail).toBeFocused()
    }
    const port = dialog.locator('.annual-sheet-scroll')
    const scroll = () => port.evaluate(element => [element.scrollLeft, element.scrollTop])
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await page.setViewportSize(startPhone ? landscape : phone)
    await expect(detail.getByRole('heading')).toContainText(name)
    await expect(detail.getByRole('heading')).toContainText(year)
    await expectVisibleFocus(detail.getByRole('button', {name:language === 'en' ? 'Hide details' : 'Masquer les détails'}))
    if (startPhone) {
      // Assert before Hide details: viewport membership alone misses cells
      // obscured by the sticky row or calendar headers.
      const selected = dialog.locator('.annual-sheet-selected')
      await expect(selected).toHaveCount(1)
      await expect.poll(() => selected.evaluate(element => {
        const cell = element.getBoundingClientRect()
        const port = element.closest('.annual-sheet-scroll')!
        const bounds = port.getBoundingClientRect()
        const row = element.parentElement!.querySelector('th')!.getBoundingClientRect()
        const header = port.querySelector('thead th')!.getBoundingClientRect()
        const hit = document.elementFromPoint(cell.x + cell.width / 2, cell.y + cell.height / 2)
        return cell.left >= row.right - 1 && cell.right <= bounds.left + port.clientWidth + 1
          && cell.top >= header.bottom - 1 && cell.bottom <= bounds.top + port.clientHeight + 1
          && !!hit && element.contains(hit)
      })).toBe(true)
      const headers = await selected.evaluate(element => element.getAttribute('headers')!.split(/\s+/).map(id => document.getElementById(id)!.textContent))
      expect(headers).toEqual([expect.stringContaining(name), year])
      await page.screenshot({path:info.outputPath(`rotation-${language}-${kind}-${width}-${phoneTable ? 'table' : 'year'}-inspector.png`),animations:'disabled'})
      const revealedScroll = await scroll()
      await page.setViewportSize(landscape)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect(await scroll()).toEqual(revealedScroll)
      const hide = detail.getByRole('button', {name:language === 'en' ? 'Hide details' : 'Masquer les détails'})
      await hide.focus()
      await page.keyboard.press('Enter')
    } else await page.keyboard.press('Escape')
    const target = startPhone ? dialog.getByRole('button', {name:new RegExp(`${name}.*${year}`)}).filter({visible:true}) : dialog.locator('.annual-year-row').filter({hasText:name})
    await expectVisibleFocus(target)
    await expect(dialog.getByRole('combobox').filter({visible:true})).toHaveValue(year)
    if (startPhone) {
      // The selected calendar column remains revealed beside the sticky row.
      await expect(dialog.getByRole('columnheader', {name:year,exact:true})).toBeInViewport()
    }
    await page.screenshot({path:info.outputPath(`rotation-${language}-${startPhone}-row.png`),animations:'disabled'})
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expectVisibleFocus(target)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    // Desktop to phone can hide Results because landscape has no active pane.
    const returnTarget = await timeline.isVisible() ? timeline : page.locator('#phone-results-tab')
    if (keepResults) await expect(timeline).toBeVisible()
    else await expect(timeline).toBeHidden()
    await expectVisibleFocus(returnTarget)
    await page.screenshot({path:info.outputPath(`rotation-${language}-${kind}-${width}-${startPhone}-${phoneTable}-return.png`),animations:'disabled'})
    await page.keyboard.press('Enter')
    if (returnTarget === timeline) {
      await expect(dialog.locator('.annual-sheet-detail:visible').getByRole('heading')).toContainText(name)
      await expect(dialog.locator('.annual-sheet-detail:visible').getByRole('heading')).toContainText(year)
    } else await expect(timeline).toBeVisible()
  })
}

for (const locale of [
  {language:'en', exclusion:'Excluded from taxable income and OAS recovery, GIS and CCB income tests. Different taxable withdrawals may indirectly change modeled benefit eligibility, payment amounts or recovery.', assumption:'Shows the amount recorded by the main projection for this calendar year.', amount:'10,000.00'},
  {language:'fr', exclusion:'Exclu du revenu imposable et des tests de revenu pour la récupération de la SV, le SRG et l’ACE. Des retraits imposables différents peuvent modifier indirectement l’admissibilité, les montants des prestations ou la récupération dans le modèle.', assumption:'Affiche le montant enregistré par la projection principale pour cette année civile.', amount:'10 000,00'},
  {language:'zh', exclusion:'不计入应税收入及 OAS 回收、GIS 和 CCB 的收入审查。应税提款变化可能间接影响模型中的福利资格、发放金额或回收额。', assumption:'显示主投影为该日历年记录的金额。', amount:'10,000.00'},
]) for (const variant of [{spending:35000,payment:10000,rrsp:28726,gis:0},{spending:29000,payment:4000,rrsp:18302.55,gis:2404.27}]) test(`${variant.spending}: tax-free item explains indirect benefit effects from the genuine projection in ${locale.language}`, async ({page},info) => {
  await page.goto('/')
  const proof = await page.evaluate(async ({language,variant}) => {
    localStorage.clear()
    const {DEFAULT_INPUTS,useStore} = await import('/src/store.ts')
    const {setLanguage} = await import('/src/i18n/index.ts')
    const {assertLegacyInputs} = await import('/src/engine/modelValidation.ts')
    const {validateInputs} = await import('/src/engine/validate.ts')
    const {runProjection} = await import('/src/engine/index.ts')
    const base = {...DEFAULT_INPUTS,currentAge:70,fireAge:70,lifeExpectancy:71,annualSavings:0,
      retirementSpending:variant.spending,savingsSplit:{tfsa:1,rrsp:0,nonReg:0},balances:{tfsa:0,rrsp:500000,nonReg:0},
      nonRegBook:0,strategy:'rrspFirst' as const,cppAnnualAt65:0,oasAnnualAt65:8900,
      partner:null,fhsa:null,lockedRetirement:null,postFireIncomes:[],postFireExpenses:[]}
    const inputs = {...base,postFireIncomes:[{id:'tax-free',name:'Tax-free contract',owner:'self' as const,annualAmount:variant.payment,
      taxable:false,indexedToInflation:false,schedule:{mode:'list' as const,ages:[70]}}]}
    for (const plan of [base,inputs]) {
      assertLegacyInputs(plan)
      const errors = validateInputs(plan).filter(issue => issue.severity === 'error')
      if (errors.length) throw Error(JSON.stringify(errors))
    }
    const control = runProjection(base,undefined,undefined,{captureAnnualDetails:true}).rows[0]
    const item = runProjection(inputs,undefined,undefined,{captureAnnualDetails:true}).rows[0]
    await setLanguage(language)
    useStore.getState().set(inputs)
    useStore.setState({entryMode:'professional'})
    return {control,item}
  },{language:locale.language,variant})
  expect(proof.control.withdrawals.rrsp).toBeCloseTo(variant.rrsp,2)
  expect(proof.control.gis).toBeCloseTo(variant.gis,2)
  expect(proof.item.withdrawals.rrsp).toBeCloseTo(7684.80,2)
  expect(proof.item.gis).toBeCloseTo(8415.20,2)
  expect(proof.item.postFireIncomeTaxable).toBe(0)
  expect(proof.item.netCash).toBeCloseTo(variant.spending,2)
  for (const row of [proof.control,proof.item]) {
    expect(row.oas).toBe(8900)
    expect(row.ccb).toBe(0)
    expect(row.postFireIncomeTaxable).toBe(0)
    expect(row.netCash).toBeCloseTo(variant.spending,2)
    if (variant.spending === 29000) expect(row.gis).toBeGreaterThan(0)
  }
  await showProfessionalResults(page)
  const timeline = page.locator('.post-fire-timeline-row.income').getByRole('button')
  await (await prepareProfessionalTarget(timeline)).click()
  const detail = page.locator('.annual-sheet-detail:visible')
  await expect(detail.getByRole('heading')).toContainText(variant.payment === 10000 ? locale.amount : locale.language === 'fr' ? '4 000,00' : '4,000.00')
  await expect(detail).toContainText(locale.exclusion)
  await expect(detail).toContainText(locale.assumption)
  await page.screenshot({path:info.outputPath(`tax-free-benefit-${locale.language}.png`),animations:'disabled'})
})

test('31: collapsed details, recorded nominal amount, occurrence explanation and first expense jump', async ({ page }, info) => {
  await seed(page)
  const opener = page.locator('#results-overview').getByRole('button', { name: 'Annual financial details' })
  await (await prepareProfessionalTarget(opener)).click()
  const dialog = page.locator('.annual-sheet-dialog')
  await expect(dialog.getByTestId('annual-sheet-basis').getByRole('button', { name: "Today's dollars", exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByTestId('annual-sheet-basis').getByRole('button', { name: 'With inflation', exact: true }).click()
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
  await expect(detail.getByRole('heading')).toContainText(language === 'en' ? '4,042.78' : '4 042,78')
  await expect(detail).toContainText(language === 'en' ? '6,000.25' : '6 000,25')
  await expect(detail).toBeFocused()
  expect(await detail.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: info.outputPath(`annual-${language}-timeline-detail.png`), fullPage: false, animations: 'disabled' })
  if (info.project.name.startsWith('mobile')) {
    await page.keyboard.press('Escape')
    const row = dialog.locator('.annual-year-row').filter({ hasText: 'Sun Life survival benefit' })
    await expect(row).toBeFocused()
    await expect(row).toBeInViewport()
    await expect(row).toContainText(language === 'en' ? '4,042.78' : '4 042,78')
    await page.screenshot({ path: info.outputPath(`annual-${language}-year-view.png`), fullPage: false, animations: 'disabled' })
  } else {
    await expect(dialog.locator('.annual-sheet-selected')).toBeInViewport()
    await expect(dialog.locator('.annual-sheet-selected')).toContainText(language === 'en' ? '4,042.78' : '4 042,78')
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
  await expect(detail.getByRole('heading')).toContainText('4 042,78')
  await expect(detail).toContainText('6 000,25')
  await expect(detail.locator('dt').filter({hasText:/^Moment$/}).locator('+ dd')).toHaveText('En cours d’année')
  for (const element of [detail,detail.getByRole('heading')]) {
    expect(await element.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  }
  await page.screenshot({path:info.outputPath('long-fr-detail.png'),animations:'disabled'})
  if (info.project.name.startsWith('mobile')) {
    await page.keyboard.press('Escape')
    const yearRow = dialog.locator('.annual-year-row').filter({hasText:name})
    await expect(yearRow).toBeFocused()
    await expect(yearRow).toContainText('4 042,78')
    expect(await yearRow.evaluate(node => {
      const token=node.getAttribute('aria-describedby')!
      return !/\s/.test(token) && [...document.querySelectorAll('[id]')].filter(element => element.id===token).length===1
        && document.getElementById(token)===node.lastElementChild
    })).toBe(true)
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

test('expense shortcut clears the previous income inspection and retains visible keyboard focus', async ({page},info) => {
  await seed(page)
  await page.evaluate(async () => {
    const {useStore}=await import('/src/store.ts')
    const state=useStore.getState(), item=state.inputs.postFireExpenses![0]
    state.set({postFireExpenses:[{...item,id:'zero',name:'Early zero',annualAmount:0},
      {...item,id:'positive',schedule:{mode:'list',ages:[57]}}]})
  })
  const timeline=page.locator('.post-fire-timeline-row.income').first().getByRole('button')
  await (await prepareProfessionalTarget(timeline)).focus()
  await page.keyboard.press('Enter')
  const dialog=page.locator('.annual-sheet-dialog'), detail=dialog.locator('.annual-sheet-detail:visible')
  await expect(detail.getByRole('heading')).toContainText('2045')
  await expect(detail).toBeFocused()
  const phone=info.project.name.startsWith('mobile')
  // The nested phone detail traps focus until dismissed; desktop controls stay available.
  if (phone) await page.keyboard.press('Escape')
  const shortcut=dialog.getByRole('button',{name:'First extra expense (2042)'})
  await shortcut.focus()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('combobox',{name:'Jump to year'})).toHaveValue('2042')
  await expect(detail).toHaveCount(0)
  await expect(dialog.locator('.annual-sheet-selected')).toHaveCount(0)
  await expect(dialog.getByRole('button',{name:/Extra expenses after FIRE details/}).filter({visible:true})).toHaveAttribute('aria-expanded','true')
  await expect(shortcut).toBeFocused()
  expect(await shortcut.evaluate(node=>{
    const r=node.getBoundingClientRect(), hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
    return r.width>0 && r.height>0 && node.contains(hit)
  })).toBe(true)
  await page.screenshot({path:info.outputPath('shortcut-cleared-visible-focus.png'),animations:'disabled'})
  const inspect=dialog.getByRole('button',{name:/Inspect row: SUN PAR premium.*2042/}).filter({visible:true})
  await expect(inspect).toBeInViewport()
  await inspect.focus()
  await page.keyboard.press('Enter')
  await expect(detail.getByRole('heading')).toContainText('SUN PAR premium')
  await expect(detail.getByRole('heading')).toContainText('2042')
  if (phone) await page.keyboard.press('Escape')
  else { await detail.getByRole('button',{name:'Hide details'}).focus(); await page.keyboard.press('Enter') }
  await expect(inspect).toBeFocused()
  await expect(inspect).toBeInViewport()
  await page.screenshot({path:info.outputPath('shortcut-next-inspect-return.png'),animations:'disabled'})
  await page.keyboard.press('Escape')
  await expect(timeline).toBeFocused()
})

test('funded purchase keeps imported item explanation sources equivalent to control', async ({page},info) => {
  await seed(page)
  const proof=await page.evaluate(async()=>{
    const {useStore}=await import('/src/store.ts')
    const {assertLegacyInputs}=await import('/src/engine/modelValidation.ts')
    const {validateInputs}=await import('/src/engine/validate.ts')
    const {runProjection}=await import('/src/engine/index.ts')
    const {legacyAnnualSheet}=await import('/src/legacyAnnualSheet.ts')
    const state=useStore.getState(), item=state.inputs.postFireIncomes![0]
    const inputs={...state.inputs,principalResidence:{mode:'planned' as const,buyAtAge:60,price:200000,downPayment:200000,
      appreciation:.02,netHoldingCostChange:0,annualMortgagePayment:0,mortgageYears:0,hbp:false,sellAtAge:null},
      postFireIncomes:[{...item,id:'purchase:60.withdrawalTax',name:'Imported annuity'},{...item,id:'control',name:'Imported annuity'}]}
    assertLegacyInputs(inputs)
    const errors=validateInputs(inputs).filter(issue=>issue.severity==='error')
    if(errors.length) throw Error(JSON.stringify(errors))
    state.set(inputs)
    const result=runProjection(inputs,undefined,undefined,{captureAnnualDetails:true})
    const d=result.rows.find(row=>row.age===60)!.annualDetails!
    const model=legacyAnnualSheet(result,inputs,{scenarioId:'test',revision:1})
    return {funding:d.funding.map(f=>f.eventId),
      imported:model.resolveExplanation!(`${d.year}:postFireIncome.purchase:60.withdrawalTax`),
      control:model.resolveExplanation!(`${d.year}:postFireIncome.control`),
      legacy:model.resolveExplanation!(`${d.year}:funding.purchase:60.withdrawalTax`)}
  })
  expect(proof.funding).toContain('purchase:60')
  expect(proof.imported).toEqual({...proof.control,sources:[{...proof.control!.sources![0],id:'postFireIncome.purchase:60.withdrawalTax'}]})
  expect(proof.imported!.sources).toHaveLength(1)
  expect(proof.imported!.rulePackage).toBeUndefined()
  expect(proof.imported!.taxYear).toBeUndefined()
  expect(proof.imported!.limitations).toEqual([])
  expect(proof.legacy!.sources).toContainEqual(expect.objectContaining({id:'purchase:60',granularity:'event'}))
  expect(proof.legacy!.rulePackage).toBeTruthy()
  const timeline=page.locator('.post-fire-timeline-row.income').first().getByRole('button')
  await (await prepareProfessionalTarget(timeline)).click()
  const detail=page.locator('.annual-sheet-detail:visible')
  await expect(detail).toContainText('Sources: Imported annuity · You · Not taxable (Year)')
  await expect(detail).not.toContainText('Rule package:')
  await expect(detail).not.toContainText('Principal residence (Event)')
  await page.screenshot({path:info.outputPath('opaque-item-sources.png'),animations:'disabled'})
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
