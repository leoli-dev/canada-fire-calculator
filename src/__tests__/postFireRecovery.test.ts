// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_INPUTS } from '../store'
import { refreshCanonicalFromLegacy } from '../engine/migration'
import { recordCanonicalBudgets, disableCanonicalProjection } from '../forms/canonicalProjectionCommands'
import { selectDeterministicResult } from '../deterministicResult'
import type { Inputs } from '../engine'

afterEach(() => { localStorage.clear(); vi.resetModules() })
const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 60, fireAge: 60, lifeExpectancy: 65, inflation: 0, fees: 0,
  retirementSpending: 50000, annualSavings: 0, balances: { tfsa: 60000, rrsp: 0, nonReg: 0 }, nonRegBook: 0,
  returns: { tfsa: 0, rrsp: 0, nonReg: 0 }, cppAnnualAt65: 0, oasAnnualAt65: 0, strategy: 'tfsaFirst' }
const expense = { id: 'original_expense', name: 'Obligation', owner: 'self' as const, annualAmount: 200000,
  schedule: { mode: 'list' as const, ages: [60] } }
function selected(legacy: Inputs) {
  const plan = refreshCanonicalFromLegacy(null, legacy)
  plan.deterministicProjection = { mode: 'canonical', provenance: { origin: 'user', sourceYear: 2026 }, spending: {
    workingSpending: { status: 'known', value: 0 }, retirementSpending: { status: 'known', value: 50000 } } }
  return plan
}
async function hydrate(state: Record<string, unknown>) {
  const original = JSON.stringify({ version: 11, state })
  localStorage.setItem('fire-inputs', original)
  vi.resetModules()
  return { ...await import('../store'), original }
}

it.each(['current', 'scenario'] as const)('protects %s divergence from disabling Advanced, edits, budget recording and Scenario A mutations', async where => {
  const canonical = selected(inputs)
  canonical.legacyProjection.postFireExpenses = [expense]
  const state = where === 'current' ? { inputs, canonical }
    : { inputs, canonical: selected(inputs), scenarioA: inputs, scenarioACanonical: canonical }
  const { useStore, getStorageReadOnlyReason, original } = await hydrate(state)
  expect(getStorageReadOnlyReason()).toBe('corrupt')
  const unchanged = () => expect(localStorage.getItem('fire-inputs')).toBe(original)
  unchanged()
  // Even attempted commits through normal store actions must not overwrite recovery bytes.
  const attempted = { ...useStore.getState(), inputs, canonical }
  useStore.getState().commitPlan(disableCanonicalProjection(attempted)!)
  unchanged()
  useStore.getState().set({ strategy: 'rrspFirst' })
  unchanged()
  useStore.getState().commitPlan(recordCanonicalBudgets(attempted, { working: 0, retired: 50000, mortgageExcluded: false }, 2026))
  unchanged()
  useStore.setState({ scenarioA: inputs, scenarioACanonical: canonical })
  useStore.getState().restoreScenarioA()
  useStore.getState().set({ retirementSpending: 40000 })
  useStore.getState().saveScenarioA()
  unchanged()
  expect(JSON.parse(localStorage.getItem('fire-inputs')!).state[where === 'current' ? 'canonical' : 'scenarioACanonical']
    .legacyProjection.postFireExpenses).toEqual([expense])
})

it('keeps matching cash flows when turning Advanced off, editing, recording budgets and restoring Scenario A', async () => {
  const cash = { ...inputs, postFireExpenses: [expense] }
  const canonical = selected(cash)
  const { useStore, getStorageReadOnlyReason } = await hydrate({ inputs: cash, canonical, scenarioA: cash, scenarioACanonical: canonical })
  expect(getStorageReadOnlyReason()).toBeNull()
  const state = useStore.getState()
  expect(selectDeterministicResult(state.inputs, state.canonical, { nonRegAbsent: false })).toMatchObject({ status: 'blocked' })
  state.commitPlan(disableCanonicalProjection(state)!)
  let saved = useStore.getState()
  expect(saved.inputs.postFireExpenses).toEqual([expense])
  expect(saved.canonical!.legacyProjection.postFireExpenses).toEqual([expense])
  const result = selectDeterministicResult(saved.inputs, saved.canonical, { nonRegAbsent: false })
  expect(result.route === 'legacy' && result.result!.rows[0].shortfall).toBeCloseTo(190000, 2)
  saved.set({ strategy: 'rrspFirst' })
  saved = useStore.getState()
  saved.commitPlan(recordCanonicalBudgets(saved, { working: 0, retired: 50000, mortgageExcluded: false }, 2026))
  useStore.getState().saveScenarioA()
  useStore.getState().set({ postFireExpenses: [] })
  useStore.getState().restoreScenarioA()
  expect(useStore.getState().inputs.postFireExpenses).toEqual([expense])
  expect(JSON.parse(localStorage.getItem('fire-inputs')!).state.canonical.legacyProjection.postFireExpenses).toEqual([expense])
})

it('admits semantic equivalence and absent versus empty lists in both copies', async () => {
  const cash = { ...inputs, postFireExpenses: [expense] }
  const canonical = selected(cash)
  canonical.legacyProjection.postFireExpenses = [{ schedule: { mode: 'list', ages: [60, 60] }, annualAmount: 200000,
    owner: 'self', name: 'Obligation', id: 'original_expense', ignored: 'import metadata' } as typeof expense]
  const scenarioACanonical = selected({ ...inputs, postFireIncomes: [], postFireExpenses: [] })
  const { useStore, getStorageReadOnlyReason } = await hydrate({ inputs: cash, canonical, scenarioA: inputs, scenarioACanonical })
  expect(getStorageReadOnlyReason()).toBeNull()
  useStore.getState().set({ strategy: 'rrspFirst' })
  expect(useStore.getState().inputs.postFireExpenses).toEqual([expense])
  useStore.getState().restoreScenarioA()
  useStore.getState().set({ retirementSpending: 45000 })
  expect(getStorageReadOnlyReason()).toBeNull()
  expect(JSON.parse(localStorage.getItem('fire-inputs')!).state.inputs.retirementSpending).toBe(45000)
})

it.each(['inputsOnly', 'amountChanged'] as const)('rejects true %s disagreement before either copy can win', async kind => {
  const cash = { ...inputs, postFireExpenses: [expense] }
  const canonical = selected(kind === 'inputsOnly' ? inputs : { ...cash, postFireExpenses: [{ ...expense, annualAmount: 1 }] })
  const { getStorageReadOnlyReason, useStore, original } = await hydrate({ inputs: cash, canonical })
  expect(getStorageReadOnlyReason()).toBe('corrupt')
  useStore.getState().set({ strategy: 'rrspFirst' })
  expect(localStorage.getItem('fire-inputs')).toBe(original)
})
