// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_INPUTS } from '../store'
import { refreshCanonicalFromLegacy } from '../engine/migration'
import { integratedHeldHomeEstateFixture } from '../engine/__tests__/fixtures/annualIntegratedHeldHomeEstate'

afterEach(() => { localStorage.clear(); vi.resetModules() })

async function hydrate(inputs: unknown) {
  const original = JSON.stringify({ version: 11, state: { inputs, canonical: null } })
  localStorage.setItem('fire-inputs', original)
  vi.resetModules()
  const store = await import('../store')
  return { ...store, original }
}
const income = { id: 'pfi_12345678', name: 'Contract', owner: 'self', annualAmount: 6000,
  indexedToInflation: false, taxable: true, schedule: { mode: 'list', ages: [60] } }

describe('v11 post FIRE hydration', () => {
  it('restores older Scenario A without optional choices from its saved facts, never the current scenario', async () => {
    localStorage.setItem('fire-inputs', JSON.stringify({ version: 11, state: {
      inputs: { ...DEFAULT_INPUTS, postFireIncomes: [] }, canonical: null,
      scenarioA: { ...DEFAULT_INPUTS, postFireIncomes: [income] },
      scenarioAAnswerMeta: { postFireIncomes: { status: 'unknown', origin: 'user', updatedAt: 'saved' } },
      questionAnswers: { 'income.postFire': 'no', 'spending.postFire': 'yes' },
      draftByField: { 'postFireExpenses.other.annualAmount': '' },
    } }))
    vi.resetModules()
    const { useStore, getStorageReadOnlyReason } = await import('../store')
    expect(getStorageReadOnlyReason()).toBeNull()
    useStore.getState().restoreScenarioA()
    expect(useStore.getState().questionAnswers).toEqual({ 'income.postFire': 'unknown' })
    expect(useStore.getState().inputs.postFireIncomes).toEqual([income])
    expect(useStore.getState().draftByField).toEqual({})
    expect(JSON.parse(localStorage.getItem('fire-inputs')!).version).toBe(11)
  })
  it('refuses canonical entries present only in the canonical copy after actual v11 hydration', async () => {
    const { plan, spending } = integratedHeldHomeEstateFixture()
    plan.deterministicProjection = { mode: 'canonical', spending, provenance: { origin: 'user', sourceYear: 2026 } }
    const inputs = structuredClone(plan.legacyProjection)
    plan.legacyProjection.postFireExpenses = [{ ...income, owner: 'self', schedule: { mode: 'list', ages: [inputs.fireAge] } }]
    const original = JSON.stringify({ version: 11, state: { inputs, canonical: plan } })
    localStorage.setItem('fire-inputs', original)
    vi.resetModules()
    const { useStore, getStorageReadOnlyReason } = await import('../store')
    expect(getStorageReadOnlyReason()).toBe('corrupt')
    useStore.getState().set({ strategy: 'rrspFirst' })
    expect(localStorage.getItem('fire-inputs')).toBe(original)
  })
  it('reads old v11 and preserves optional lists through storage and Scenario A without a version bump', async () => {
    const { useStore, getStorageReadOnlyReason } = await hydrate(DEFAULT_INPUTS)
    expect(getStorageReadOnlyReason()).toBeNull()
    expect(useStore.getState().inputs.postFireIncomes).toBeUndefined()
    useStore.getState().set({ postFireIncomes: [{ ...income, owner: 'self', schedule: { mode: 'list', ages: [60] } }],
      postFireExpenses: [{ id: 'pfe_12345678', name: 'Cost', owner: 'self', annualAmount: 3000, schedule: { mode: 'list', ages: [61] } }] })
    useStore.getState().saveScenarioA()
    const saved = JSON.parse(localStorage.getItem('fire-inputs')!)
    expect(saved.version).toBe(11)
    expect(saved.state.inputs.postFireIncomes).toEqual([income])
    expect(saved.state.scenarioA.postFireExpenses).toEqual(saved.state.inputs.postFireExpenses)
    useStore.getState().set({ postFireIncomes: [] })
    useStore.getState().restoreScenarioA()
    expect(useStore.getState().inputs.postFireIncomes).toEqual([income])
    const bytes = localStorage.getItem('fire-inputs')!
    vi.resetModules()
    const reloaded = await import('../store')
    expect(reloaded.getStorageReadOnlyReason()).toBeNull()
    expect(reloaded.useStore.getState().inputs.postFireIncomes).toEqual([income])
    expect(JSON.parse(bytes).state.inputs).toEqual(reloaded.useStore.getState().inputs)
  })
  it.each([{ annualAmount: 'x' }, { schedule: { mode: 'weird' } }])('keeps malformed imported bytes read only: %j', async patch => {
    const { useStore, getStorageReadOnlyReason, original } = await hydrate({ ...DEFAULT_INPUTS, postFireIncomes: [{ ...income, ...patch }] })
    expect(getStorageReadOnlyReason()).toBe('corrupt')
    useStore.getState().set({ annualSavings: 12345 })
    expect(localStorage.getItem('fire-inputs')).toBe(original)
  })
  it('validates the optional lists in the canonical legacy snapshot as well', async () => {
    const canonical = refreshCanonicalFromLegacy(null, DEFAULT_INPUTS)
    const malformed = { ...canonical, legacyProjection: { ...DEFAULT_INPUTS, postFireExpenses: [{ ...income, annualAmount: 'x' }] } }
    const original = JSON.stringify({ version: 11, state: { inputs: DEFAULT_INPUTS, canonical: malformed } })
    localStorage.setItem('fire-inputs', original)
    vi.resetModules()
    const { useStore, getStorageReadOnlyReason } = await import('../store')
    expect(getStorageReadOnlyReason()).toBe('corrupt')
    useStore.getState().set({ annualSavings: 12345 })
    expect(localStorage.getItem('fire-inputs')).toBe(original)
  })
})
