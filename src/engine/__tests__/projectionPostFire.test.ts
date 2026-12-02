import { describe, expect, it } from 'vitest'
import { DEFAULT_INPUTS, DEFAULT_PARTNER } from '../../store'
import { runProjection } from '../projection'
import { migratePersistedPlan } from '../migration'
import { findEarliestFireAge, maxSustainableSpending, requiredFireAssets } from '../solvers'
import { runMonteCarlo } from '../monteCarlo'
import { selectDeterministicResult } from '../../deterministicResult'
import { canonicalStopText } from '../../canonicalAnnualSheet'
import { evaluateCanonicalCandidates } from '../../canonicalPlanning'
import { runCanonicalMonteCarloTrial } from '../../canonicalMonteCarlo'
import { integratedHeldHomeEstateFixture } from './fixtures/annualIntegratedHeldHomeEstate'
import type { Inputs, PostFireIncome } from '../types'

const base: Inputs = { ...DEFAULT_INPUTS, currentAge: 60, fireAge: 60, lifeExpectancy: 70,
  inflation: 0, fees: 0, annualSavings: 0, savingsSplit: { tfsa: 1, rrsp: 0, nonReg: 0 }, retirementSpending: 50000, strategy: 'tfsaFirst',
  balances: { tfsa: 2e6, rrsp: 0, nonReg: 0 }, nonRegBook: 0,
  returns: { tfsa: 0, rrsp: 0, nonReg: 0 },
  cppAnnualAt65: 0, oasAnnualAt65: 0, partner: null }
const item = (patch: Partial<PostFireIncome> = {}): PostFireIncome => ({ id: 'pfi_12345678', name: 'Contract',
  owner: 'self', annualAmount: 20000, schedule: { mode: 'range', fromAge: 60, toAge: 70, everyYears: 1 },
  indexedToInflation: false, taxable: true, ...patch })
const first = (inputs: Inputs) => runProjection(inputs, undefined, undefined, { captureAnnualDetails: true }).rows[0]
const totalDraw = (row: ReturnType<typeof first>) => Object.values(row.withdrawals).reduce((a, b) => a + b, 0)

describe('post FIRE projection settlement', () => {
  it('keeps every field identical with absent, empty or zero amount items, including annual details', () => {
    const plan = { ...base, currentAge: 55 }
    for (const captureAnnualDetails of [false, true]) {
      const original = runProjection(plan, undefined, undefined, { captureAnnualDetails })
      expect(runProjection({ ...plan, postFireIncomes: [], postFireExpenses: [] }, undefined, undefined, { captureAnnualDetails })).toEqual(original)
      expect(runProjection({ ...plan, postFireIncomes: [item({ annualAmount: 0 })], postFireExpenses: [item({ annualAmount: 0 })] },
        undefined, undefined, { captureAnnualDetails })).toEqual(original)
    }
  })
  it('uses tax free income as cash and reduces withdrawals by its full amount', () => {
    const before = first(base), after = first({ ...base, postFireIncomes: [item({ taxable: false })] })
    expect(after.netCash).toBeCloseTo(before.netCash, 2)
    expect(after.tax).toBe(before.tax)
    expect(totalDraw(before) - totalDraw(after)).toBeCloseTo(20000, 2)
    expect(after.postFireIncomeTaxable).toBe(0)
    expect(after.postFireIncome).toBe(20000)
  })
  it('taxes ordinary income without payroll deductions and reconciles tax allocation', () => {
    const taxable = first({ ...base, postFireIncomes: [item()] })
    const exempt = first({ ...base, postFireIncomes: [item({ taxable: false })] })
    expect(taxable.taxablePerPerson - exempt.taxablePerPerson).toBeCloseTo(20000, 6)
    expect(taxable.tax).toBeGreaterThan(exempt.tax)
    expect(totalDraw(taxable) - totalDraw(exempt)).toBeCloseTo(taxable.tax - exempt.tax, 2)
    expect(taxable.annualDetails!.cash!.payroll).toBe(0)
    expect(taxable.taxBySource.postFireIncome).toBe(taxable.tax)
    expect(Object.values(taxable.taxBySource).reduce((a, b) => a + b, 0)).toBeCloseTo(taxable.tax, 8)
  })
  it('reduces OAS only for taxable income at the recovery threshold', () => {
    const plan = { ...base, currentAge: 66, fireAge: 66, cppAnnualAt65: 80000, oasAnnualAt65: 8900 }
    const add = item({ schedule: { mode: 'list', ages: [66] } })
    const before = first(plan)
    expect(first({ ...plan, postFireIncomes: [add] }).oas).toBeLessThan(before.oas)
    expect(first({ ...plan, postFireIncomes: [{ ...add, taxable: false }] }).oas).toBe(before.oas)
  })
  it('counts other income fully for household GIS while preserving the Barista work exemption', () => {
    const plan = { ...base, currentAge: 70, fireAge: 70, lifeExpectancy: 70, retirementSpending: 50000,
      oasAnnualAt65: 8900, partner: { ...DEFAULT_PARTNER, currentAge: 70, oasAnnualAt65: 8900, cppAnnualAt65: 0 } }
    const add = item({ annualAmount: 10000, schedule: { mode: 'list', ages: [70] } })
    const before = first(plan)
    const after = first({ ...plan, postFireIncomes: [add] })
    expect(after.gis).toBeLessThan(before.gis)
    expect(first({ ...plan, postFireIncomes: [{ ...add, taxable: false }] }).gis).toBe(before.gis)
    expect(first({ ...plan, extraIncome: { annual: 10000, fromAge: 70, toAge: 70, kind: 'employment' } }).gis).toBeGreaterThan(after.gis)
  })
  it('reduces CCB for taxable income and leaves it unchanged for tax free income', () => {
    const plan = { ...base, children: [{ age: 3 }] }
    const add = item({ annualAmount: 60000 })
    const before = first(plan)
    expect(first({ ...plan, postFireIncomes: [add] }).ccb).toBeLessThan(before.ccb)
    expect(first({ ...plan, postFireIncomes: [{ ...add, taxable: false }] }).ccb).toBe(before.ccb)
  })
  it('attributes partner income to the partner in the person tax path', () => {
    const inputs = { ...base, lifeExpectancy: 60, partner: { ...DEFAULT_PARTNER, currentAge: 58, cppAnnualAt65: 0, oasAnnualAt65: 0 } }
    const plan = migratePersistedPlan({ inputs }, 10, 2026)
    plan.accounts.forEach(account => {
      account.ownerId = plan.people[0].id
      account.taxableOwnerShares = { status: 'known', shares: { [plan.people[0].id]: 1 } }
    })
    plan.taxProfile = { spouseSupported: { status: 'known', value: false }, pensionSplit: null }
    plan.migration = { ...plan.migration, sourcePersistVersion: 11, ownershipNeedsConfirmation: false, ageBasisNeedsConfirmation: false, savingsBasisNeedsConfirmation: false }
    const before = runProjection(inputs, undefined, plan).rows[0]
    const after = runProjection({ ...inputs, postFireIncomes: [item({ owner: 'partner', schedule: { mode: 'list', ages: [58] } })] }, undefined, plan).rows[0]
    const self = plan.people.find(p => p.role === 'self')!.id, partner = plan.people.find(p => p.role === 'partner')!.id
    expect(after.taxCapability, JSON.stringify(runProjection(inputs, undefined, plan).taxCapability)).toBe('person')
    expect(after.byPersonTax![self].taxableIncome).toBe(before.byPersonTax![self].taxableIncome)
    expect(after.byPersonTax![partner].taxableIncome - before.byPersonTax![partner].taxableIncome).toBe(20000)
    expect(after.tax).toBeGreaterThan(before.tax)
    expect(after.gis).toBe(0)
  })
  it('adds nominal expenses to targets, gross withdrawals, tax and eventual shortfalls', () => {
    const plan = { ...base, strategy: 'rrspFirst' as const, balances: { tfsa: 0, nonReg: 0, rrsp: 2e6 }, inflation: .021 }
    const before = first(plan), after = first({ ...plan, postFireExpenses: [item()] })
    expect(after.annualDetails!.spendingTarget! - before.annualDetails!.spendingTarget!).toBe(20000)
    expect(after.annualDetails!.cash!.postFireExpense).toBe(20000)
    expect(totalDraw(after) - totalDraw(before)).toBeGreaterThan(20000)
    expect(after.tax).toBeGreaterThan(before.tax)
    const poor = { ...base, balances: { tfsa: 55000, rrsp: 0, nonReg: 0 } }
    expect(runProjection({ ...poor, postFireExpenses: [item()] }).depletedAge).toBeLessThan(runProjection(poor).depletedAge!)
    expect(first({ ...poor, postFireExpenses: [item()] }).shortfall).toBeCloseTo(15000, 2)
  })
  it('leaves accumulation years identical and records occurrence details only when requested', () => {
    const inputs = { ...base, currentAge: 55 }
    const before = runProjection(inputs), after = runProjection({ ...inputs, postFireIncomes: [item()], postFireExpenses: [item({ id: 'expense' })] })
    expect(after.rows.slice(0, 5)).toEqual(before.rows.slice(0, 5))
    expect(after.rows.every(row => !row.annualDetails)).toBe(true)
    const detail = first({ ...base, postFireIncomes: [item()], postFireExpenses: [item({ id: 'expense' })] }).annualDetails!
    expect(detail.postFire).toHaveLength(2)
    expect(detail.postFire[0]).toMatchObject({ id: 'pfi_12345678', kind: 'income', nominal: 20000, real: 20000, occurrence: 1, occurrences: 11 })
  })
  it('reduces bracket capped meltdown RRSP draws by committed taxable income', () => {
    const plan = { ...base, strategy: 'meltdownPaced' as const, retirementSpending: 90000,
      balances: { tfsa: 2e6, nonReg: 0, rrsp: 2e6 } }
    const before = first(plan), after = first({ ...plan, postFireIncomes: [item()] })
    expect(before.withdrawals.rrsp - after.withdrawals.rrsp).toBeCloseTo(20000, 2)
  })
})

describe('post FIRE planning entry points', () => {
  it('preserves the original real currency anchor when the FIRE assets solver rebases current age', () => {
    const inputs = { ...base, currentAge: 50, fireAge: 60, lifeExpectancy: 62, inflation: .02, retirementSpending: 10000 }
    const expense = item({ annualAmount: 6000, schedule: { mode: 'range', fromAge: 60, toAge: 62, everyYears: 1 } })
    const before = requiredFireAssets(inputs)
    const cost = [10, 11, 12].reduce((sum, t) => sum + 6000 / 1.02 ** t, 0)
    const withExpense = requiredFireAssets({ ...inputs, postFireExpenses: [expense] })
    const withIncome = requiredFireAssets({ ...inputs, postFireIncomes: [{ ...expense, taxable: false }] })
    const indexed = requiredFireAssets({ ...inputs, postFireIncomes: [{ ...expense, taxable: false, indexedToInflation: true }] })
    expect([before.status, withExpense.status, withIncome.status, indexed.status]).toEqual(Array(4).fill('solved'))
    expect(withExpense.value! - before.value!).toBeCloseTo(cost, 2)
    expect(before.value! - withIncome.value!).toBeCloseTo(cost, 2)
    expect(before.value! - indexed.value!).toBeCloseTo(18000, 2)
    expect(expense.annualAmount).toBe(6000)
  })
  it('skips occurrences before a later solved FIRE age and reports the omitted owner ages', () => {
    const inputs = { ...base, currentAge: 55, fireAge: 55, lifeExpectancy: 62, annualSavings: 10000,
      balances: { tfsa: 0, rrsp: 0, nonReg: 0 }, retirementSpending: 10000,
      postFireIncomes: [item({ annualAmount: 0, schedule: { mode: 'range' as const, fromAge: 55, toAge: 62, everyYears: 1 } })] }
    const solved = findEarliestFireAge(inputs)
    expect(solved).toMatchObject({ status: 'solved', value: 59, postFireSkipped: [{ id: 'pfi_12345678', ages: [55, 56, 57, 58] }] })
    expect(findEarliestFireAge({ ...inputs, balances: { tfsa: 2e6, rrsp: 0, nonReg: 0 } }).postFireSkipped).toBeUndefined()
    // A positive expense in newly working years is skipped rather than charged against savings.
    const expense = { ...inputs, postFireIncomes: [], postFireExpenses: [item({ schedule: { mode: 'list' as const, ages: [55, 56, 57] } })] }
    expect(runProjection({ ...expense, fireAge: 59 }).rows.slice(0, 4).every(row => row.postFireExpense === 0)).toBe(true)
    expect(findEarliestFireAge(expense)).toMatchObject({ status: 'solved', value: 59, postFireSkipped: [{ id: 'pfi_12345678', ages: [55, 56, 57] }] })
    expect(findEarliestFireAge({ ...inputs, currentAge: 52, balances: { tfsa: 2e6, rrsp: 0, nonReg: 0 } }))
      .toMatchObject({ status: 'solved', value: 52 })
  })
  it('lowers sustainable living costs while continuing to pay the extra expenses', () => {
    const before = maxSustainableSpending(base)
    const after = maxSustainableSpending({ ...base, postFireExpenses: [item()] })
    expect(before.status).toBe('solved')
    expect(after.status).toBe('solved')
    expect(after.value!).toBeLessThan(before.value!)
    expect(maxSustainableSpending({ ...base, postFireExpenses: [item({ annualAmount: 0 })] })).toEqual(before)
  })
  it('uses the same deterministic extra expenses for seeded Monte Carlo paths', () => {
    const seeded = () => { let s = 12345; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32 } }
    const baseline = runMonteCarlo(base, 40, seeded())
    const expensive = runMonteCarlo({ ...base, postFireExpenses: [item({ annualAmount: 1e6 })] }, 40, seeded())
    expect(expensive.successRate).toBeLessThan(baseline.successRate)
    expect(expensive.bands[0].p50).toBeLessThan(baseline.bands[0].p50)
  })
  it.each(['postFireIncomes', 'postFireExpenses'] as const)('explicitly blocks canonical %s including zero items and restores after removal', field => {
    const { plan, spending } = integratedHeldHomeEstateFixture()
    plan.deterministicProjection = { mode: 'canonical', spending, provenance: { origin: 'user', sourceYear: 2026 } }
    const inputs = plan.legacyProjection
    const original = selectDeterministicResult(inputs, plan, { nonRegAbsent: false })
    const entry = item({ annualAmount: 0, schedule: { mode: 'list', ages: [inputs.fireAge] } })
    const blocked = selectDeterministicResult({ ...inputs, [field]: [entry] }, plan, { nonRegAbsent: false })
    expect(blocked).toMatchObject({ status: 'blocked', coverage: null, issues: [{ code: 'unsupported', detail: 'post-fire-cash-flows-not-wired' }] })
    expect(canonicalStopText({ code: 'unsupported', detail: 'post-fire-cash-flows-not-wired' })).toMatchObject({ en: expect.stringContaining('extra cash flows after FIRE'), fr: expect.stringContaining('flux après FIRE'), zh: expect.stringContaining('FIRE 后额外收支') })
    expect(selectDeterministicResult({ ...inputs, [field]: [] }, plan, { nonRegAbsent: false })).toEqual(original)
    const withItems = { ...inputs, [field]: [entry] }
    expect(runCanonicalMonteCarloTrial(withItems, plan, { nonRegAbsent: false })).toEqual(blocked)
    expect(evaluateCanonicalCandidates(withItems, plan, { nonRegAbsent: false }, [{ retirementAge: inputs.fireAge, retirementSpending: inputs.retirementSpending }])[0])
      .toMatchObject({ status: 'unsupported', result: { status: 'blocked', issues: [{ detail: 'post-fire-cash-flows-not-wired' }] } })
  })
  it('rejects invalid schedules and malformed numeric inputs in solver preflight', () => {
    expect(findEarliestFireAge({ ...base, postFireIncomes: [item({ schedule: { mode: 'list', ages: [59] } })] }).status).toBe('invalid')
    expect(findEarliestFireAge({ ...base, postFireIncomes: [item({ annualAmount: NaN })] }).status).toBe('invalid')
  })
})
