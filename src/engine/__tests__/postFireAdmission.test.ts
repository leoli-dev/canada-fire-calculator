import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_INPUTS, DEFAULT_PARTNER, useStore } from '../../store'
import { refreshCanonicalFromLegacy } from '../migration'
import { validateInputs } from '../validate'
import { createPostFireIncome, postFireSkipped, validatePostFireCashFlows } from '../postFireCashFlows'
import { selectDeterministicResult } from '../../deterministicResult'
import { evaluateCanonicalCandidates } from '../../canonicalPlanning'
import { runCanonicalMonteCarlo, runCanonicalMonteCarloTrial } from '../../canonicalMonteCarlo'
import { CANONICAL_MC_VERSION } from '../../canonicalMcProtocol'
import { runMonteCarlo } from '../monteCarlo'
import { runProjection } from '../projection'
import { requiredFireAssets } from '../solvers'
import { legacyAnnualSheet } from '../../legacyAnnualSheet'
import { integratedHeldHomeEstateFixture } from './fixtures/annualIntegratedHeldHomeEstate'
import { incomeTax } from '../tax'
import { oasAfterClawback, benefitIncomeBasis, basisAnnualAmount } from '../benefits'
import { sideIncomeDeductions } from '../payroll'
import type { Inputs, PostFireIncome } from '../types'

const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 60, fireAge: 60, lifeExpectancy: 65,
  inflation: 0, fees: 0, annualSavings: 0, retirementSpending: 50000,
  balances: { tfsa: 1e6, rrsp: 0, nonReg: 0 }, nonRegBook: 0,
  cppAnnualAt65: 0, oasAnnualAt65: 0, returns: { tfsa: 0, rrsp: 0, nonReg: 0 }, strategy: 'tfsaFirst' }
const item: PostFireIncome = { id: 'old_saved_id', name: 'Contract', owner: 'self', annualAmount: 20000,
  taxable: false, indexedToInflation: false, schedule: { mode: 'list', ages: [60] } }
const selectedPlan = () => {
  const { plan, spending } = integratedHeldHomeEstateFixture()
  plan.deterministicProjection = { mode: 'canonical' as const, spending, provenance: { origin: 'user' as const, sourceYear: 2026 } }
  return plan
}

describe('post FIRE entry admission', () => {
  it('blocks a fractional FIRE age before snapshot rebasing can drop the age 61 expense', () => {
    const cash = { ...inputs, fireAge: 60.5, postFireExpenses: [{ ...item, annualAmount: 200000, schedule: { mode: 'list' as const, ages: [61] } }] }
    expect(validateInputs(cash)).toContainEqual({ field: 'fireAge', key: 'valPostFireClock', severity: 'error' })
    expect(requiredFireAssets(cash)).toMatchObject({ status: 'invalid', reason: 'fireAge' })
    expect(selectDeterministicResult(cash, null, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: null })
    const corrected = { ...cash, fireAge: 61 }
    expect(validateInputs(corrected).filter(issue => issue.severity === 'error')).toEqual([])
    expect(requiredFireAssets(corrected)).toMatchObject({ status: 'solved', value: expect.closeTo(450000, 1) })
    // No cash flow clock requirement is imposed on older item-free plans.
    const without = { ...inputs, fireAge: 60.5 }
    expect(validateInputs(without).some(issue => issue.key === 'valPostFireClock')).toBe(false)
    expect(requiredFireAssets(without)).toMatchObject({ status: 'solved', value: expect.closeTo(250000, 1) })
  })
  it('rejects an indexed nominal overflow from a structurally valid import without limiting finite nominal values', () => {
    const cash = { ...inputs, lifeExpectancy: 105, inflation: 1e25,
      postFireIncomes: [{ ...item, indexedToInflation: true, schedule: { mode: 'list' as const, ages: [105] } }] }
    const expected = { field: 'postFireIncomes.0.annualAmount', key: 'valPostFireNominal', severity: 'error' }
    expect(validateInputs(cash)).toContainEqual(expected)
    expect(selectDeterministicResult(cash, null, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: null, validationIssues: [expected] })
    expect(() => runMonteCarlo(cash, 1)).toThrow('valPostFireNominal')
    const finite = { ...cash, inflation: 1e5 }
    expect(validatePostFireCashFlows(finite)).toEqual([])
    const nominal = runProjection(finite, undefined, undefined, { captureAnnualDetails: true }).rows.at(-1)!.annualDetails!.postFire[0].nominal
    expect(Number.isFinite(nominal)).toBe(true)
    expect(nominal).toBeGreaterThan(Number.MAX_SAFE_INTEGER)
  })
  it('blocks an edited fractional partner clock and restores the accepted expense when corrected', () => {
    const original = useStore.getState()
    try {
      useStore.setState({ inputs: { ...inputs, partner: { ...DEFAULT_PARTNER, currentAge: 59 },
        postFireExpenses: [{ ...item, owner: 'partner' }] }, canonical: null })
      useStore.getState().set({ partner: { ...useStore.getState().inputs.partner!, currentAge: 59.5 } })
      const state = useStore.getState()
      expect(validateInputs(state.inputs)).toContainEqual({ field: 'partner.currentAge', key: 'valPostFireClock', severity: 'error' })
      expect(selectDeterministicResult(state.inputs, state.canonical, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: null })
      expect(() => runMonteCarlo(state.inputs, 1)).toThrow('valPostFireClock')
      useStore.getState().set({ partner: { ...state.inputs.partner!, currentAge: 59 } })
      expect(validateInputs(useStore.getState().inputs).some(issue => issue.key === 'valPostFireClock')).toBe(false)
      expect(runProjection(useStore.getState().inputs).rows[1].postFireExpense).toBe(20000)
    } finally { useStore.setState(original, true) }
  })
  it('requires a whole primary clock only for plans with recorded cash flows', () => {
    expect(validateInputs({ ...inputs, currentAge: 59.5 }).some(issue => issue.key === 'valPostFireClock')).toBe(false)
    expect(validateInputs({ ...inputs, currentAge: 59.5, postFireIncomes: [item] }))
      .toContainEqual({ field: 'currentAge', key: 'valPostFireClock', severity: 'error' })
  })
  it('rejects extreme finite amounts before selector or Monte Carlo can overflow, including property validation', () => {
    const huge = { ...inputs, postFireIncomes: [{ ...item, annualAmount: Number.MAX_VALUE }, { ...item, id: 'other', annualAmount: Number.MAX_VALUE }],
      principalResidence: { value: 0, appreciation: 0, sellAtAge: 60 } }
    expect(validateInputs(huge).filter(issue => issue.key === 'valPostFireAmountMax')).toHaveLength(2)
    expect(selectDeterministicResult(huge, null, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: null })
    expect(() => runMonteCarlo(huge, 1)).toThrow('valPostFireAmountMax')
    expect(validatePostFireCashFlows({ ...inputs, inflation: -.999999, postFireIncomes: [{ ...item, schedule: { mode: 'list', ages: [65] } }] }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ key: 'valPostFireAnnualLimit', severity: 'error' })]))
  })
  it.each(['postFireIncomes', 'postFireExpenses'] as const)('refuses canonical %s from either hydrated copy and keeps the original refusal for a later candidate', field => {
    const plan = selectedPlan(), legacy = structuredClone(plan.legacyProjection)
    const recorded = { ...item, schedule: { mode: 'list' as const, ages: [legacy.fireAge] } }
    plan.legacyProjection[field] = [recorded]
    const refusal = { status: 'blocked', coverage: null, issues: [{ code: 'unsupported', detail: 'post-fire-cash-flows-not-wired' }] }
    expect(selectDeterministicResult(legacy, plan, { nonRegAbsent: false })).toMatchObject(refusal)
    expect(runCanonicalMonteCarloTrial(legacy, plan, { nonRegAbsent: false })).toMatchObject(refusal)
    const candidates = evaluateCanonicalCandidates(legacy, plan, { nonRegAbsent: false }, [
      { retirementAge: legacy.fireAge + 1, retirementSpending: legacy.retirementSpending },
      { retirementAge: NaN, retirementSpending: 0 },
    ])
    expect(candidates[0]).toMatchObject({ status: 'unsupported', result: refusal })
    expect(candidates[1]).toMatchObject({ status: 'invalid', reason: 'candidate-invalid' })
    expect(evaluateCanonicalCandidates(plan.legacyProjection, plan, { nonRegAbsent: false }, [
      { retirementAge: legacy.fireAge + 1, retirementSpending: legacy.retirementSpending },
    ])[0]).toMatchObject({ status: 'unsupported', result: refusal })
    const batch = runCanonicalMonteCarlo({ requestId: 'cash-flows', sourceId: 'current', inputRevision: 0, ruleVersion: CANONICAL_MC_VERSION,
      seed: 1, trials: 2, inputs: legacy, plan, evidence: { nonRegAbsent: false },
      volatilityByAccount: Object.fromEntries(plan.accounts.map(account => [account.id, 0])) })
    expect(batch.counts.blocked).toBe(2)
    expect(batch.successRate).toBeNull()
    expect(batch.bands).toEqual([])
    delete plan.deterministicProjection
    expect(selectDeterministicResult(legacy, plan, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: null,
      validationIssues: [expect.objectContaining({ key: 'valPostFireCopies' })] })
  })
  it('preserves original schedule validation before canonical refusal and later candidate changes', () => {
    const plan = selectedPlan(), legacy = plan.legacyProjection
    legacy.postFireExpenses = [{ ...item, schedule: { mode: 'list', ages: [legacy.fireAge - 1] } }]
    const result = evaluateCanonicalCandidates(legacy, plan, { nonRegAbsent: false }, [{ retirementAge: legacy.fireAge + 1, retirementSpending: 0 }])[0]
    expect(result).toMatchObject({ status: 'invalid', result: { status: 'invalid', validationIssues: [expect.objectContaining({ key: 'valPostFireBeforeFire' })] } })
  })
  it('keeps cross-kind identity scoped without rejecting existing saved IDs', () => {
    const cash = { ...inputs, postFireIncomes: [{ ...item, schedule: { mode: 'list' as const, ages: [65] } }], postFireExpenses: [item] }
    expect(postFireSkipped(cash, 61)).toEqual([{ kind: 'expense', id: item.id, ages: [60] }])
    const canonical = refreshCanonicalFromLegacy(null, cash)
    expect(selectDeterministicResult(cash, canonical, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: expect.anything() })
  })
  it('accepts equivalent saved values despite key order, ignored metadata and occurrence list order', () => {
    const cash = { ...inputs, postFireIncomes: [item] }
    const canonical = refreshCanonicalFromLegacy(null, cash)
    canonical.legacyProjection.postFireIncomes = [{ schedule: { mode: 'list', ages: [60, 60] }, taxable: false,
      indexedToInflation: false, annualAmount: 20000, owner: 'self', name: 'Contract', id: item.id,
      ignoredMetadata: 'old importer' } as PostFireIncome]
    expect(selectDeterministicResult(cash, canonical, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: expect.anything() })
    canonical.legacyProjection.postFireIncomes[0].annualAmount++
    expect(selectDeterministicResult(cash, canonical, { nonRegAbsent: false })).toMatchObject({ route: 'legacy', result: null,
      validationIssues: [expect.objectContaining({ key: 'valPostFireCopies' })] })
  })
  it('retries a generated ID collision against current items and uses the pfi base36 format', () => {
    const random = vi.spyOn(crypto, 'getRandomValues')
    random.mockImplementationOnce(array => { (array as Uint8Array).fill(0); return array })
    random.mockImplementationOnce(array => { (array as Uint8Array).fill(1); return array })
    try { expect(createPostFireIncome({ ...inputs, postFireIncomes: [{ ...item, id: 'pfi_00000000' }] }, 'New').id).toBe('pfi_11111111') }
    finally { random.mockRestore() }
  })
})

describe('interim breakdown safety', () => {
  it('keeps simultaneous ordinary amounts and OAS recovery on each legal recipient', () => {
    const planInputs: Inputs = { ...inputs, currentAge: 66, fireAge: 66, lifeExpectancy: 66,
      cppAnnualAt65: 80000, oasAnnualAt65: 8900,
      partner: { ...DEFAULT_PARTNER, currentAge: 66, cppAnnualAt65: 80000, oasAnnualAt65: 8900 } }
    const plan = refreshCanonicalFromLegacy(null, planInputs)
    plan.accounts.forEach(account => { account.ownerId = plan.people[0].id; account.taxableOwnerShares = { status: 'known', shares: { [plan.people[0].id]: 1 } } })
    plan.migration = { ...plan.migration, sourcePersistVersion: 11, ownershipNeedsConfirmation: false, ageBasisNeedsConfirmation: false, savingsBasisNeedsConfirmation: false }
    plan.taxProfile = { spouseSupported: { status: 'known', value: false }, pensionSplit: null }
    const self = { ...item, taxable: true, annualAmount: 30000, schedule: { mode: 'list' as const, ages: [66] } }
    const partner = { ...self, id: 'other', owner: 'partner' as const, annualAmount: 10000 }
    const project = (postFireIncomes: PostFireIncome[]) => runProjection({ ...planInputs, postFireIncomes }, undefined, plan).rows[0]
    const before = project([]), own = project([self]), spouse = project([partner]), both = project([self, partner])
    const selfId = plan.people.find(p => p.role === 'self')!.id, partnerId = plan.people.find(p => p.role === 'partner')!.id
    expect(both.taxCapability).toBe('person')
    expect(own.byPersonTax![partnerId]).toEqual(before.byPersonTax![partnerId])
    expect(spouse.byPersonTax![selfId]).toEqual(before.byPersonTax![selfId])
    expect(both.byPersonTax![selfId]).toEqual(own.byPersonTax![selfId])
    expect(both.byPersonTax![partnerId]).toEqual(spouse.byPersonTax![partnerId])
    expect(both.oas).toBeCloseTo(oasAfterClawback(8900, 110000) + oasAfterClawback(8900, 90000), 6)
    expect(both.byPersonTax![selfId].taxableIncome).toBeCloseTo(110000 + oasAfterClawback(8900, 110000), 6)
    expect(both.byPersonTax![partnerId].taxableIncome).toBeCloseTo(90000 + oasAfterClawback(8900, 90000), 6)
  })
  it('retains Barista payroll and only its GIS work exemption with other income present', () => {
    const planInputs: Inputs = { ...inputs, currentAge: 66, fireAge: 66, lifeExpectancy: 66,
      oasAnnualAt65: 8900, extraIncome: { annual: 10000, fromAge: 66, toAge: 66, kind: 'employment' } }
    const payroll = sideIncomeDeductions(10000, 'employment', 'ON', 66)
    const add = { ...item, taxable: true, annualAmount: 2000, schedule: { mode: 'list' as const, ages: [66] } }
    const row = runProjection({ ...planInputs, postFireIncomes: [add] }, undefined, undefined, { captureAnnualDetails: true }).rows[0]
    expect(row.annualDetails!.cash!.payroll).toBe(payroll.contributions)
    expect(row.taxableBySource.extraIncome).toBe(10000 - payroll.taxDeduction)
    expect(row.taxableBySource.postFireIncome).toBe(2000)
    expect(row.gis).toBeCloseTo(basisAnnualAmount(benefitIncomeBasis([true], [66], 12000 - payroll.taxDeduction, { workIncome: [10000] })), 6)
    expect(row.tax).toBeCloseTo(incomeTax(12000 - payroll.taxDeduction + row.oas, 'ON', { age: 66,
      payrollCredit: payroll.creditAmount, employmentAmount: payroll.employmentAmount, pensionIncome: 0 }), 6)
    expect(row.withdrawals.tfsa).toBeCloseTo(50000 - (10000 + 2000 + row.oas + row.gis - payroll.contributions - row.tax), 2)
  })
  it.each([20000, 100000])('keeps true settlement for income %s and withholds unreconciled annual adapter exports', annualAmount => {
    const cash = { ...inputs, postFireIncomes: [{ ...item, annualAmount }], postFireExpenses: [{ ...item, annualAmount: annualAmount === 20000 ? 10000 : 0 }] }
    const result = runProjection(cash, undefined, undefined, { captureAnnualDetails: true }), row = result.rows[0]
    expect(row.annualDetails!.spendingTarget).toBe(annualAmount === 20000 ? 60000 : 50000)
    expect(row.withdrawals.tfsa).toBeCloseTo(annualAmount === 20000 ? 40000 : 0, 2)
    expect(row.netCash).toBeCloseTo(annualAmount === 20000 ? 60000 : 100000, 2)
    expect(legacyAnnualSheet(result, cash, { scenarioId: 'test', revision: 0 })).toMatchObject({ rows: [], years: [], jumps: [] })
  })
  it('keeps annual detail access for item free and zero amount plans', () => {
    const cash = { ...inputs, postFireIncomes: [{ ...item, annualAmount: 0 }] }
    for (const plan of [inputs, cash]) expect(legacyAnnualSheet(runProjection(plan, undefined, undefined, { captureAnnualDetails: true }), plan,
      { scenarioId: 'test', revision: 0 }).rows.length).toBeGreaterThan(0)
  })
  it.each(['purchase', 'sale'] as const)('quotes year start %s RRSP tax on top of post FIRE other income', event => {
    const plan: Inputs = { ...inputs, lifeExpectancy: 60, balances: { tfsa: 0, rrsp: 1e6, nonReg: 0 }, retirementSpending: 0,
      postFireIncomes: [{ ...item, taxable: true, annualAmount: 50000 }],
      principalResidence: event === 'purchase'
        ? { mode: 'planned', buyAtAge: 60, price: 100000, downPayment: 100000, appreciation: 0, netHoldingCostChange: 0, sellAtAge: null, hbp: false }
        : { value: 100000, appreciation: 0, sellAtAge: 60, mortgage: { balance: 200000, annualPayment: 20000, yearsRemaining: 10 } } }
    const row = runProjection(plan, undefined, undefined, { captureAnnualDetails: true }).rows[0]
    const funding = row.annualDetails!.funding[0].allocation
    const draw = funding.grossWithdrawals.rrsp
    expect(draw).toBeGreaterThan(100000)
    expect(funding.withdrawalTax).toBeCloseTo(incomeTax(50000 + draw, 'ON', { age: 60 }) - incomeTax(50000, 'ON', { age: 60 }), 2)
    expect(draw - funding.withdrawalTax).toBeCloseTo(100000, 2)
  })
})
