import { describe, expect, it } from 'vitest'
import { DEFAULT_INPUTS, DEFAULT_PARTNER } from '../store'
import { runProjection, type Inputs, type PostFireIncome } from '../engine'
import { annualSheetDisplayValue, annualSheetText, type AnnualSheetRow } from '../annualSheet'
import { legacyAnnualSheet } from '../legacyAnnualSheet'
import { postFireTimeline } from '../postFireResults'

const income: PostFireIncome = { id: 'legacy.shared', name: 'Survival benefit', owner: 'self', annualAmount: 6000,
  taxable: false, indexedToInflation: false, schedule: { mode: 'range', fromAge: 60, toAge: 80, everyYears: 4 } }
const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 90, inflation: .021,
  postFireIncomes: [income, { ...income, id: 'rent', name: 'Parking', annualAmount: 3600, taxable: true, indexedToInflation: true,
    schedule: { mode: 'range', fromAge: 55, toAge: 75, everyYears: 1 } }],
  postFireExpenses: [{ ...income, name: 'Premium', annualAmount: 8400, schedule: { mode: 'range', fromAge: 55, toAge: 64, everyYears: 1 } }] }
function setup(plan = inputs) {
  const result = runProjection(plan, undefined, undefined, { captureAnnualDetails: true })
  const model = legacyAnnualSheet(result, plan, { scenarioId: 'current', revision: 1 })
  const flatten = (rows: AnnualSheetRow[]): AnnualSheetRow[] => rows.flatMap(row => [row, ...flatten(row.children ?? [])])
  const rows = flatten(model.rows)
  const row = (id: string) => rows.find(row => row.id === id)!
  const at = (age: number) => result.rows.find(row => row.age === age)!.annualDetails!.year
  const explanation = (id: string, age: number) => model.resolveExplanation!(`${at(age)}:${id}`)!
  return { result, model, row, at, explanation }
}
describe('PROD-12 E recorded annual cash flows', () => {
  it('19: keeps exact recorded nominal contracts, native real values, zero off-years and working N/A', () => {
    const { model, row, at, result } = setup()
    const child = row('postFireIncome.legacy.shared')
    for (const age of [60,64,68,72,76,80]) {
      const year = at(age), column = model.years.find(value => value.year === year)!
      expect(annualSheetDisplayValue(child.cells![year], column, 'nominal')).toBe(6000)
      expect(annualSheetDisplayValue(child.cells![year], column, 'real')).toBe(result.rows.find(value => value.age === age)!.annualDetails!.postFire.find(value => value.kind === 'income' && value.id === income.id)!.real)
    }
    expect(child.cells![at(59)]).toMatchObject({ value: 0, status: 'estimated' })
    expect(child.cells![at(41)]).toMatchObject({ value: null, status: 'not-applicable' })
    expect(annualSheetText(child.cells![at(60)].nativeBasis!, 'en')).toContain('fixed amount')
    expect(row('postFireExpense.legacy.shared').cells![at(60)].value).toBe(8400)
    expect(row('postFireIncome.rent').cells![at(60)].value).toBeCloseTo(3600 * (1.021 ** 19), 8)
  })
  it('20: reconciles target, net cash and taxable aggregate to recorded formula parts', () => {
    const { result, at, row, explanation } = setup()
    for (const record of result.rows.filter(value => value.phase !== 'accumulation')) {
      for (const id of ['target', 'netCash', 'postFireIncome', 'postFireIncomeTaxable', 'postFireExpenseTarget']) {
        const formula = explanation(id, record.age).formula!
        expect(formula.reduce((sum, value) => sum + value.value * (value.direction === 'add' ? 1 : -1), 0)).toBeCloseTo(row(id).cells![at(record.age)].value!, 6)
      }
    }
    expect(explanation('netCash',60).formula!.map(value => annualSheetText(value.label,'en'))).toContain('Extra income after FIRE')
    expect(explanation('postFireIncomeTaxable',60).formula).toHaveLength(1)
    expect(annualSheetText(explanation('postFireIncomeTaxable',60).summary!, 'en')).toContain('recorded owner')
  })
  it('21: includes ownership, tax status, occurrence count, clocks, timing and funding explanation', () => {
    const { model, at, row, explanation } = setup()
    expect(annualSheetText(row('postFireIncome.legacy.shared').label,'en')).toBe('Survival benefit · You · Not taxable')
    expect(model.rows.find(row => row.id === 'group:postFireIncome')?.initiallyExpanded).toBe(false)
    expect(model.jumps!.find(jump => jump.id === 'post-fire-expense')).toMatchObject({ year: at(55), rowId: 'postFireExpense.legacy.shared' })
    for (const lang of ['en','fr','zh']) expect(annualSheetText(explanation('postFireIncome.legacy.shared',60).summary!,lang)).toMatch(/6[\s,. ]?000/)
    expect(annualSheetText(explanation('postFireIncome.legacy.shared',60).summary!,'en')).toContain('Occurrence 1 of 6')
    expect(annualSheetText(explanation('postFireIncome.legacy.shared',61).summary!,'en')).toContain('No scheduled occurrence')
    expect(annualSheetText(explanation('postFireExpense.legacy.shared',60).summary!,'en')).toContain('spending shortfall')
  })
  it('uses captured nominal and real facts even when multiplying real by factor would round differently', () => {
    const result = runProjection(inputs, undefined, undefined, { captureAnnualDetails: true })
    const record = result.rows.find(row => row.age === 60)!
    const value = record.annualDetails!.postFire.find(value => value.kind === 'income' && value.id === income.id)!
    value.nominal = 6000.000000001
    const model = legacyAnnualSheet(result, inputs, { scenarioId:'a',revision:1 })
    const cell = model.rows.find(row => row.id === 'group:postFireIncome')!.children![0].cells![record.annualDetails!.year]
    expect(cell.value).toBe(value.nominal)
    expect(cell.realValue).toBe(value.real)
  })
  it('keeps zero partner schedules distinct from off-years with the engine primary-age mapping', () => {
    const plan: Inputs = { ...inputs, partner: { ...DEFAULT_PARTNER, currentAge:39 }, postFireIncomes: [{ ...income,
      owner:'partner',annualAmount:0,schedule:{mode:'list',ages:[58,62]} }], postFireExpenses:[] }
    const { result, at, row, explanation, model } = setup(plan)
    expect(postFireTimeline(result,plan)[0].occurrences.map(value => [value.age,value.occurrence,value.occurrences])).toEqual([[60,1,2],[64,2,2]])
    expect(annualSheetText(explanation('postFireIncome.legacy.shared',60).summary!,'en')).toContain('Occurrence 1 of 2')
    expect(annualSheetText(explanation('postFireIncome.legacy.shared',60).summary!,'en')).toContain('Age 58; primary age 60')
    expect(annualSheetText(explanation('postFireIncome.legacy.shared',61).summary!,'en')).toContain('No scheduled occurrence')
    expect(row('postFireIncome.legacy.shared').cells![at(60)].value).toBe(0)
    expect(model.jumps!.some(jump => jump.id === 'post-fire-expense')).toBe(false)
  })
  it('omits the global shortcut for all-zero expenses while retaining their exact scheduled metadata', () => {
    const plan = { ...inputs, postFireIncomes:[],postFireExpenses:[{ ...income,annualAmount:0 }] }
    const { model, at, row, explanation } = setup(plan)
    expect(model.jumps!.find(jump => jump.id === 'post-fire-expense')).toBeUndefined()
    expect(row('postFireExpense.legacy.shared').cells![at(60)]).toMatchObject({value:0, realValue:0, timing:'during-year'})
    expect(annualSheetText(explanation('postFireExpense.legacy.shared',60).summary!, 'en')).toContain('Occurrence 1 of 6')
    expect(setup({ ...inputs,postFireIncomes:[],postFireExpenses:[] }).model.rows.some(row => row.id.includes('postFire'))).toBe(false)
  })
  it('jumps to the earliest positive captured expense after a scheduled zero', () => {
    const { model, at } = setup({ ...inputs, postFireExpenses:[
      { ...income,id:'zero',annualAmount:0,schedule:{mode:'list',ages:[55]} },
      { ...income,id:'later',schedule:{mode:'list',ages:[59]} },
      { ...income,id:'first',schedule:{mode:'list',ages:[57]} },
    ] })
    expect(model.jumps!.find(jump => jump.id === 'post-fire-expense')).toMatchObject({year:at(57),rowId:'postFireExpense.first'})
  })
  it('keeps accepted imported account-stage suffixes during-year and uses annual singular grammar', () => {
    const item = { ...income,id:'valid legacy.change.property-sale',schedule:{mode:'range' as const,fromAge:60,toAge:64,everyYears:1} }
    const { at, row, explanation } = setup({...inputs,postFireIncomes:[item]})
    expect(row(`postFireIncome.${item.id}`).cells![at(60)]).toMatchObject({timing:'during-year',value:6000})
    for (const key of ['tfsa','rrsp','nonReg','fhsa','locked','property']) {
      expect(row(`${key}.change.property-sale`).cells![at(60)].timing).toBe('opening')
      expect(row(`${key}.change.opening-transfers-purchase`).cells![at(60)].timing).toBe('opening')
    }
    expect(annualSheetText(explanation(`postFireIncome.${item.id}`,60).summary!,'en')).toContain('every year')
    expect(annualSheetText(explanation(`postFireIncome.${item.id}`,60).summary!,'fr')).toContain('chaque année')
  })
})
