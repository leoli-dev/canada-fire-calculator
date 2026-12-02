import { describe, expect, it } from 'vitest'
import { DEFAULT_INPUTS, DEFAULT_PARTNER, useStore } from '../../store'
import { assertCanonicalPlan, assertLegacyInputs } from '../modelValidation'
import { migratePersistedPlan, refreshCanonicalFromLegacy } from '../migration'
import { createPostFireExpense, createPostFireIncome, defaultPostFireSchedule, occurrenceIndices,
  postFireYear, scheduledAges, validatePostFireCashFlows } from '../postFireCashFlows'
import { nominalFactor } from '../capitalGains'
import type { Inputs, PostFireIncome, PostFireSchedule } from '../types'
import { stepForField } from '../../guidedSections'

export const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 90, inflation: .021 }
export const income = (patch: Partial<PostFireIncome> = {}): PostFireIncome => ({
  id: 'pfi_12345678', name: 'Contract', owner: 'self', annualAmount: 6000,
  schedule: { mode: 'range', fromAge: 60, toAge: 80, everyYears: 4 },
  indexedToInflation: false, taxable: true, ...patch,
})

describe('post FIRE schedules and currency', () => {
  it.each([[60, 80, 4, [60, 64, 68, 72, 76, 80]], [60, 81, 4, [60, 64, 68, 72, 76, 80]],
    [55, 55, 1, [55]], [55, 105, 50, [55, 105]]] as const)('expands %s to %s every %s', (fromAge, toAge, everyYears, ages) => {
    expect(scheduledAges({ mode: 'range', fromAge, toAge, everyYears })).toEqual(ages)
  })
  it('deduplicates and sorts lists and tolerates invalid range steps without looping', () => {
    expect(scheduledAges({ mode: 'list', ages: [70, 60, 70, 65] })).toEqual([60, 65, 70])
    expect(scheduledAges({ mode: 'range', fromAge: 60, toAge: 90, everyYears: 0 })).toEqual([])
  })
  it('maps a partner’s age on the primary timeline and returns outside ages separately', () => {
    const plan = { ...inputs, partner: { ...DEFAULT_PARTNER, currentAge: 39 } }
    expect(defaultPostFireSchedule(plan, 'partner')).toEqual({ mode: 'range', fromAge: 53, toAge: 63, everyYears: 1 })
    expect(occurrenceIndices(income({ owner: 'partner', schedule: { mode: 'list', ages: [52, 53, 88, 89] } }), plan))
      .toEqual({ indices: [14, 49], outOfWindow: [52, 89] })
  })
  it('uses t from current age for nominal amounts and keeps indexed real income constant', () => {
    const fixed = postFireYear({ ...inputs, postFireIncomes: [income()] }, 19)
    expect(fixed.incomeCash).toBeCloseTo(4042.612837010687, 8)
    expect(fixed.items[0]).toMatchObject({ nominal: 6000, occurrence: 1, occurrences: 6 })
    expect(fixed.incomeCash * nominalFactor(.021, 19)).toBeCloseTo(6000, 9)
    const indexed = postFireYear({ ...inputs, postFireIncomes: [income({ indexedToInflation: true, annualAmount: 3600 })] }, 19)
    expect(indexed.incomeCash).toBe(3600)
    expect(indexed.items[0].nominal).toBeCloseTo(3600 * 1.021 ** 19, 8)
  })
  it('centralizes defaults with unique IDs and clamps the default ending age to the horizon', () => {
    const a = createPostFireIncome(inputs, 'Income 1'), b = createPostFireIncome(inputs, 'Income 2')
    expect(a).toMatchObject({ owner: 'self', annualAmount: 0, indexedToInflation: false, taxable: true })
    expect(a.id).toMatch(/^pfi_[a-z0-9]{8}$/)
    expect(b.id).not.toBe(a.id)
    expect(createPostFireExpense({ ...inputs, fireAge: 85 }, 'Expense 1')).toMatchObject({
      id: expect.stringMatching(/^pfe_[a-z0-9]{8}$/), schedule: { fromAge: 85, toAge: 90 },
    })
  })
  it('retains exact contract nominal amounts despite division rounding', () => {
    const result = postFireYear({ ...inputs, postFireIncomes: [income({ schedule: { mode: 'list', ages: [56] } })] }, 15)
    expect(result.items[0].nominal).toBe(6000)
    const oneYear = postFireYear({ ...inputs, currentAge: 55, postFireIncomes: [income({ schedule: { mode: 'list', ages: [56] } })] }, 1)
    expect(oneYear.items[0].nominal).toBe(6000)
  })
  it('validates actual scheduled payments rather than an unused ending age', () => {
    const plan = { ...inputs, lifeExpectancy: 80, postFireIncomes: [income({ schedule: { mode: 'range', fromAge: 60, toAge: 81, everyYears: 4 } })] }
    expect(validatePostFireCashFlows(plan)).toEqual([])
    expect(postFireYear(plan, 39).incomeCash).toBeGreaterThan(0)
    expect(validatePostFireCashFlows({ ...plan, postFireIncomes: [income({ schedule: { mode: 'list', ages: [81] } })] }))
      .toContainEqual({ field: 'postFireIncomes.0.schedule.ages', key: 'valPostFireAfterHorizon', severity: 'error', params: { age: 81, maxAge: 80, context: 'self' } })
  })
})

describe('semantic validation', () => {
  it.each([
    [{ name: ' ' }, 'valPostFireNameEmpty', '.name'],
    [{ name: 'x'.repeat(61) }, 'valPostFireNameLong', '.name'],
    [{ annualAmount: -1 }, 'valNegative', '.annualAmount'],
    [{ annualAmount: Infinity }, 'valNegative', '.annualAmount'],
    [{ owner: 'partner' }, 'valPostFireOwnerMissing', '.owner'],
    [{ schedule: { mode: 'range', fromAge: 60, toAge: 80, everyYears: 51 } }, 'valPostFireStep', '.schedule.everyYears'],
    [{ schedule: { mode: 'range', fromAge: 80, toAge: 60, everyYears: 1 } }, 'valExtraToBeforeFrom', '.schedule.toAge'],
    [{ schedule: { mode: 'list', ages: [] } }, 'valPostFireListEmpty', '.schedule.ages'],
    [{ schedule: { mode: 'list', ages: [60.5] } }, 'valPostFireAgeInteger', '.schedule.ages'],
    [{ schedule: { mode: 'range', fromAge: 60, toAge: 80.5, everyYears: 1 } }, 'valPostFireAgeInteger', '.schedule.toAge'],
    [{ schedule: { mode: 'list', ages: [54] } }, 'valPostFireBeforeFire', '.schedule.ages'],
    [{ schedule: { mode: 'list', ages: [91] } }, 'valPostFireAfterHorizon', '.schedule.ages'],
    [{ schedule: { mode: 'list', ages: Array(61).fill(60) } }, 'valPostFireTooMany', '.schedule.ages'],
  ] as [Partial<PostFireIncome>, string, string][])('reports %j as %s at its field', (patch, key, suffix) => {
    expect(validatePostFireCashFlows({ ...inputs, postFireIncomes: [income(patch)] }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ key, field: `postFireIncomes.0${suffix}`, severity: 'error' })]))
  })
  it('warns for zero without blocking, warns for no occurrences, and enforces 20 per kind', () => {
    const zero = validatePostFireCashFlows({ ...inputs, postFireIncomes: [income({ annualAmount: 0 })] })
    expect(zero).toEqual([{ key: 'valPostFireZero', field: 'postFireIncomes.0.annualAmount', severity: 'warning' }])
    expect(validatePostFireCashFlows({ ...inputs, postFireExpenses: [income({ schedule: { mode: 'list', ages: [1] } })] }))
      .toContainEqual({ key: 'valPostFireNoOccurrence', field: 'postFireExpenses.0.schedule', severity: 'warning' })
    for (const field of ['postFireIncomes', 'postFireExpenses'] as const) {
      expect(validatePostFireCashFlows({ ...inputs, [field]: Array.from({ length: 21 }, (_, i) => income({ id: `${i}` })) }))
        .toContainEqual({ key: 'valPostFireTooMany', field, severity: 'error' })
    }
  })
  it('retains partner items on partner removal and revalidates when the partner returns', () => {
    const partner = { ...DEFAULT_PARTNER, currentAge: 39 }
    const item = income({ owner: 'partner' })
    useStore.setState({ inputs: { ...inputs, partner, postFireIncomes: [item] }, canonical: null })
    useStore.getState().set({ partner: null })
    expect(useStore.getState().inputs.postFireIncomes).toEqual([item])
    expect(validatePostFireCashFlows(useStore.getState().inputs).some(x => x.key === 'valPostFireOwnerMissing')).toBe(true)
    expect(validatePostFireCashFlows({ ...useStore.getState().inputs, partner }).some(x => x.key === 'valPostFireOwnerMissing')).toBe(false)
  })
  it('provides owner specific boundary ages and validation step routing', () => {
    const plan = { ...inputs, partner: { ...DEFAULT_PARTNER, currentAge: 39 },
      postFireIncomes: [income({ owner: 'partner', schedule: { mode: 'list', ages: [52, 89] } })] }
    expect(validatePostFireCashFlows(plan)).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'valPostFireBeforeFire', params: { age: 52, fireAge: 53, context: 'partner' } }),
      expect.objectContaining({ key: 'valPostFireAfterHorizon', params: { age: 89, maxAge: 88, context: 'partner' } }),
    ]))
    expect(stepForField('postFireIncomes.0.schedule.ages')).toBe(6)
    expect(stepForField('postFireExpenses.0.annualAmount')).toBe(5)
  })
})

describe('optional persisted and imported shapes', () => {
  it('round trips old v11 and new optional fields without changing incomeSources', () => {
    const old = migratePersistedPlan({ inputs }, 10, 2026)
    const roundtrip = JSON.parse(JSON.stringify(old))
    expect(() => assertCanonicalPlan(roundtrip)).not.toThrow()
    expect(roundtrip.legacyProjection.postFireIncomes).toBeUndefined()
    const added = refreshCanonicalFromLegacy(old, { ...inputs, postFireIncomes: [income()], postFireExpenses: [income({ id: 'expense' })] })
    expect(added.incomeSources).toEqual(old.incomeSources)
    const imported = JSON.parse(JSON.stringify(added))
    expect(() => assertCanonicalPlan(imported)).not.toThrow()
    expect(imported.legacyProjection).toEqual(added.legacyProjection)
  })
  it.each([{ annualAmount: 'x' }, { schedule: { mode: 'weird' } }, { taxable: null },
    { owner: 'child' }, { schedule: { mode: 'list', ages: ['60'] } }, { schedule: null }])('rejects malformed JSON %j', patch => {
    const unsafe = { ...inputs, postFireIncomes: [{ ...income(), ...patch }] }
    expect(() => assertLegacyInputs(unsafe)).toThrow(/postFireIncomes/)
  })
  it('keeps semantic errors structurally readable, including a removed partner', () => {
    expect(() => assertLegacyInputs({ ...inputs, postFireIncomes: [income({ owner: 'partner', annualAmount: -1,
      schedule: { mode: 'range', fromAge: 80, toAge: 60, everyYears: 0 } as PostFireSchedule })] })).not.toThrow()
  })
})
